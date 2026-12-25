// Drawing and highlighting on the pages of a chart, with a pen or a finger.
// Record in the store "chart_marks": { id: name of the PDF, pages: { number of the page: [stroke] } }
// Stroke: { tool: 'pen'|'marker', color, points: [x, y, pressure 0..100, ...] }, positions in thousandths of the page width,
// so they stay in their place on every screen.

import { perFrame } from './../ui.js';
import { isNearStroke } from './ink.js';

export const COLORS = [['red', '#d11f1f', 'Red'], ['blue', '#1552c4', 'Blue'], ['green', '#0c7a35', 'Green'], ['yellow', '#ffd400', 'Yellow']];
const PEN_BUTTONS = 2 | 32; // Side button and eraser end
const ERASE_RADIUS = 14; // Pixels on the screen
const MARKER_WIDTH = 22; // Thousandths of the page width
const MAX_WIDTH = 1600; // Pixels of the drawing

const colorOf = (name) => (COLORS.find(([id]) => id === name) || COLORS[0])[1];

function drawStroke(context, { tool, color, points }) {
    context.strokeStyle = context.fillStyle = colorOf(color);
    context.lineCap = context.lineJoin = 'round';
    if (tool === 'marker') {
        // One path, otherwise the parts would cover each other and get darker
        context.globalAlpha = 0.4;
        context.lineWidth = MARKER_WIDTH;
        context.beginPath();
        context.moveTo(points[0], points[1]);
        for (let i = 3; i < points.length; i += 3) context.lineTo(points[i], points[i + 1]);
        if (points.length === 3) context.lineTo(points[0] + 0.1, points[1]);
        context.stroke();
        context.globalAlpha = 1;
        return;
    }
    const width = (pressure) => 1.4 + pressure * 0.035;
    if (points.length === 3) {
        context.beginPath();
        context.arc(points[0], points[1], width(points[2]) / 2 + 0.4, 0, 2 * Math.PI);
        context.fill();
    }
    for (let i = 3; i < points.length; i += 3) {
        context.lineWidth = width(points[i + 2]);
        context.beginPath();
        context.moveTo(points[i - 3], points[i - 2]);
        context.lineTo(points[i], points[i + 1]);
        context.stroke();
    }
}

/**
 * The strokes of one page on a transparent canvas above it
 */
export class PageMarks {
    /**
     * @param {HTMLCanvasElement} canvas - As large as the page
     * @param {object} tools - Shared by all pages: { name: 'read'|'pen'|'marker'|'eraser', color, allowsFinger }
     * @param {object} events - onChange(before) after every finished change, onPen() with the first pen
     */
    constructor(canvas, strokes, tools, events) {
        Object.assign(this, { canvas, strokes, tools, events, active: null });
        this.drawSoon = perFrame(() => this.redraw());
        canvas.addEventListener('pointerdown', e => this._start(e));
        canvas.addEventListener('pointermove', e => this._move(e));
        for (const name of ['pointerup', 'pointercancel']) canvas.addEventListener(name, e => this._end(e));
        canvas.addEventListener('contextmenu', e => e.preventDefault());
        // The pen always draws. A finger only until a pen was used, afterwards it moves the page.
        for (const name of ['touchstart', 'touchmove']) {
            canvas.addEventListener(name, (e) => { if (this.active || (tools.allowsFinger && e.touches.length < 2)) e.preventDefault(); }, { passive: false });
        }
        this.redraw();
    }

    setStrokes(strokes) {
        this.strokes = strokes;
        this.redraw();
    }

    // The canvas only takes memory once there is something on it
    redraw() {
        const { canvas, active } = this;
        const all = active?.stroke ? [...this.strokes, active.stroke] : this.strokes;
        if (!all.length && !this.context) return;
        if (!this.context) {
            const { clientWidth, clientHeight } = canvas;
            if (!clientWidth) return;
            canvas.width = Math.min(MAX_WIDTH, Math.round(clientWidth * Math.min(window.devicePixelRatio, 2)));
            canvas.height = Math.round((canvas.width * clientHeight) / clientWidth);
            this.context = canvas.getContext('2d');
        }
        this.context.setTransform(1, 0, 0, 1, 0, 0);
        this.context.clearRect(0, 0, canvas.width, canvas.height);
        this.context.scale(canvas.width / 1000, canvas.width / 1000);
        all.forEach(stroke => drawStroke(this.context, stroke));
    }

    _start(event) {
        const { tools } = this;
        const isPen = event.pointerType === 'pen';
        if (tools.name === 'read' || (event.pointerType === 'mouse' && event.button)) return;
        if (isPen && tools.allowsFinger) {
            tools.allowsFinger = false;
            this.events.onPen();
        }
        if (isPen && this.active?.pointerType === 'touch') this._cancel(); // The hand often touches just before the pen
        if (this.active) {
            if (event.pointerType === 'touch') this._cancel(); // The second finger wants to move the page
            return;
        }
        if (event.pointerType === 'touch' && !tools.allowsFinger) return;
        try {
            this.canvas.setPointerCapture(event.pointerId);
        } catch { /* Already lifted */ }
        const erases = tools.name === 'eraser' || Boolean(isPen && event.buttons & PEN_BUTTONS);
        this.box = this.canvas.getBoundingClientRect();
        this.active = {
            pointerId: event.pointerId, pointerType: event.pointerType, before: this.strokes, erases,
            stroke: erases ? null : { tool: tools.name, color: tools.color, points: [] }
        };
        this._add(event);
    }

    _move(event) {
        if (event.pointerId !== this.active?.pointerId) return;
        const positions = event.getCoalescedEvents?.() || [];
        (positions.length ? positions : [event]).forEach(e => this._add(e));
    }

    _add({ clientX, clientY, pressure, pointerType }) {
        const scale = 1000 / this.box.width;
        const [x, y] = [(clientX - this.box.left) * scale, (clientY - this.box.top) * scale];
        const { erases, stroke } = this.active;
        if (erases) {
            const left = this.strokes.filter(s => !isNearStroke(s.points, x, y, ERASE_RADIUS * scale + (s.tool === 'marker' ? MARKER_WIDTH / 2 : 0)));
            if (left.length === this.strokes.length) return;
            this.strokes = left;
        } else {
            const { points } = stroke;
            const n = points.length;
            if (n && Math.hypot(x - points[n - 3], y - points[n - 2]) < scale) return;
            points.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round((pointerType === 'pen' && pressure > 0 ? pressure : 0.5) * 100));
        }
        this.drawSoon();
    }

    _end(event) {
        const { active } = this;
        if (event.pointerId !== active?.pointerId) return;
        this.active = null;
        if (active.stroke) this.strokes = [...active.before, active.stroke];
        this.redraw();
        if (this.strokes !== active.before) this.events.onChange(active.before);
    }

    _cancel() {
        this.strokes = this.active.before;
        this.active = null;
        this.redraw();
    }
}
