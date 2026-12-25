// Handwritten notes with a pen (Apple Pencil, S Pen and others) or a finger.
// Stroke: [x, y, pressure 0..100, x, y, pressure, ...], positions in screen pixels at the time of writing.

import { perFrame } from './../ui.js';

const COLOR = '#f2f5f8';
const ERASE_RADIUS = 14; // px
const MIN_STEP = 1; // px, closer positions don't change the line
const PEN_BUTTONS = 2 | 32; // Side button and eraser end

const lineWidth = (pressure) => 1.2 + pressure * 0.025;

// Small enough that everything is visible, but never enlarged
function getFit(strokes, width, height) {
    let [right, bottom] = [1, 1];
    for (const s of strokes) {
        for (let i = 0; i < s.length; i += 3) {
            right = Math.max(right, s[i] + 4);
            bottom = Math.max(bottom, s[i + 1] + 4);
        }
    }
    return Math.min(1, width / right, height / bottom);
}

// Draws a stroke from the position with index "from" on, so a growing line only costs its new part
function drawStroke(ctx, stroke, from = 0) {
    const count = stroke.length / 3;
    if (count === 1) {
        ctx.beginPath();
        ctx.arc(stroke[0], stroke[1], lineWidth(stroke[2]) / 2 + 0.4, 0, 2 * Math.PI);
        ctx.fill();
    }
    for (let i = Math.max(1, from); i < count; i++) {
        const k = i * 3;
        ctx.lineWidth = lineWidth(stroke[k + 2]);
        ctx.beginPath();
        ctx.moveTo(stroke[k - 3], stroke[k - 2]);
        ctx.lineTo(stroke[k], stroke[k + 1]);
        ctx.stroke();
    }
}

function prepare(canvas, width, height, scale) {
    const ratio = Math.min(window.devicePixelRatio, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio * scale, 0, 0, ratio * scale, 0, 0);
    ctx.strokeStyle = ctx.fillStyle = COLOR;
    ctx.lineCap = 'round';
    return ctx;
}

// Finished notes as a picture, for the debriefing
export function createInkImage(strokes, width = 320, color = COLOR) {
    const canvas = document.createElement('canvas');
    canvas.className = 'ink-image';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Handwritten notes');
    const scale = getFit(strokes, width, Infinity);
    let bottom = 0;
    for (const s of strokes) for (let i = 1; i < s.length; i += 3) bottom = Math.max(bottom, s[i]);
    const ctx = prepare(canvas, width, (bottom + 8) * scale, scale);
    ctx.strokeStyle = ctx.fillStyle = color;
    canvas.style.width = `${width}px`;
    strokes.forEach(s => drawStroke(ctx, s));
    return canvas;
}

/**
 * @param {number[]} s - Positions with pressure: [x, y, pressure, ...]
 */
export function isNearStroke(s, x, y, radius) {
    for (let i = 0; i < s.length; i += 3) {
        const [ax, ay] = [s[Math.max(0, i - 3)], s[Math.max(0, i - 3) + 1]];
        const [dx, dy] = [s[i] - ax, s[i + 1] - ay];
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - ax - t * dx, y - ay - t * dy) < radius) return true;
    }
    return false;
}

export class InkPad {
    /**
     * @param {HTMLCanvasElement} canvas
     * @param {object} events - onChange() after every finished change, onPen() when a pen is used for the first time
     */
    constructor(canvas, events) {
        this.canvas = canvas;
        this.events = events;
        this.strokes = [];
        this.history = []; // Earlier versions of "strokes" for undo
        this.allowsFinger = true; // Switched off with the first pen, so a resting hand doesn't write
        this.isErasing = false;
        this.hasPen = false;
        this.active = null; // { pointerId, stroke, drawn, erases }
        this.scale = 1;
        this.drawSoon = perFrame(() => this._drawNew());

        canvas.addEventListener('pointerdown', e => this._start(e));
        canvas.addEventListener('pointermove', e => this._move(e));
        canvas.addEventListener('pointerup', e => this._end(e));
        canvas.addEventListener('pointercancel', e => this._end(e));
        canvas.addEventListener('contextmenu', e => e.preventDefault()); // Long press and side button of the pen
        // Keeps iPadOS from scrolling, selecting or starting Scribble while writing
        for (const name of ['touchstart', 'touchmove']) canvas.addEventListener(name, e => e.preventDefault(), { passive: false });
        new ResizeObserver(() => this.redraw()).observe(canvas);
    }

    setStrokes(strokes) {
        this.strokes = strokes;
        this.history = [];
        this.redraw();
    }

    // For changes that can be taken back
    _replace(strokes) {
        this.history.push(this.strokes);
        if (this.history.length > 50) this.history.shift();
        this.strokes = strokes;
    }

    undo() {
        if (!this.history.length) return;
        this.strokes = this.history.pop();
        this.redraw();
        this.events.onChange();
    }

    clear() {
        this._replace([]);
        this.redraw();
        this.events.onChange();
    }

    redraw() {
        const { clientWidth, clientHeight } = this.canvas;
        if (!clientWidth || !clientHeight) return; // Not visible, drawn again once it is
        this.scale = getFit(this.strokes, clientWidth, clientHeight);
        this.ctx = prepare(this.canvas, clientWidth, clientHeight, this.scale);
        this.strokes.forEach(s => drawStroke(this.ctx, s));
        if (this.active) this.active.drawn = 0;
    }

    _start(event) {
        if (event.pointerType === 'pen') {
            if (!this.hasPen) {
                this.hasPen = true;
                this.allowsFinger = false;
                this.events.onPen();
            }
            // The hand often touches the screen just before the pen
            if (this.active?.pointerType === 'touch') this._cancel();
        } else if (event.pointerType === 'touch' && !this.allowsFinger) return;
        if (this.active || !this.ctx) return;
        this.canvas.setPointerCapture?.(event.pointerId);
        this.box = this.canvas.getBoundingClientRect();
        this.active = {
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            erases: this.isErasing || Boolean(event.pointerType === 'pen' && event.buttons & PEN_BUTTONS),
            before: this.strokes,
            stroke: [],
            drawn: 0
        };
        this._add(event);
        this.drawSoon();
    }

    _move(event) {
        if (event.pointerId !== this.active?.pointerId) return;
        // All positions since the last event, so fast lines stay round
        const positions = event.getCoalescedEvents?.() || [];
        (positions.length ? positions : [event]).forEach(e => this._add(e));
        this.drawSoon();
    }

    _add({ clientX, clientY, pressure, pointerType }) {
        const x = (clientX - this.box.left) / this.scale;
        const y = (clientY - this.box.top) / this.scale;
        if (this.active.erases) return this._erase(x, y);
        const { stroke } = this.active;
        const n = stroke.length;
        if (n && Math.hypot(x - stroke[n - 3], y - stroke[n - 2]) < MIN_STEP) return;
        // Only pens measure the pressure
        const force = pointerType === 'pen' && pressure > 0 ? pressure : 0.5;
        stroke.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(force * 100));
    }

    _erase(x, y) {
        const radius = ERASE_RADIUS / this.scale;
        const left = this.strokes.filter(s => !isNearStroke(s, x, y, radius));
        if (left.length === this.strokes.length) return;
        this.strokes = left;
        this.active.needsRedraw = true;
    }

    _drawNew() {
        const { active } = this;
        if (!active) return;
        if (active.needsRedraw) {
            active.needsRedraw = false;
            this.redraw();
        }
        if (active.erases) return;
        drawStroke(this.ctx, active.stroke, active.drawn);
        active.drawn = active.stroke.length / 3;
    }

    _end(event) {
        const { active } = this;
        if (event.pointerId !== active?.pointerId) return;
        this._drawNew();
        this.active = null;
        const after = active.erases ? this.strokes : [...active.before, active.stroke];
        if (active.erases && after === active.before) return; // Nothing was hit
        this.strokes = active.before;
        this._replace(after);
        this.events.onChange();
    }

    _cancel() {
        this.strokes = this.active.before;
        this.active = null;
        this.redraw();
    }
}
