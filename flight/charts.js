// Small SVG charts for the panels. One value axis per chart.

import { perFrame } from './../ui.js';

const SPACE = { left: 44, right: 10, top: 10, bottom: 22 };
const SECTION_HEIGHT = 22;
const svg = (tag, attributes = {}, text) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    if (text !== undefined) element.textContent = text;
    return element;
};

function getTicks(min, max, count) {
    const rough = (max - min) / count;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 5, 10].map(f => f * power).find(s => s >= rough);
    const ticks = [];
    for (let t = Math.ceil(min / step) * step; t <= max + step / 1e6; t += step) ticks.push(Number(t.toPrecision(12)));
    return ticks;
}

/**
 * @param {object} options
 *   series: [{ points: [[x, y|null], ...], kind: 'line'|'area'|'envelope', className }]
 *   bands: [{ points: [[x, lower, upper], ...], color, label }], lines: upright ones [{ x, label }]
 *   width: of the drawing, ticksX: instead of the automatic ones
 *   sections: parts of the way, named above the chart [{ from, to, label, id }], see setSection()
 *   markers: [{ x, y, label }]
 *   describe(x): text for the spot under the finger, hint: text before that
 */
export function createChart({ title, series, markers = [], bands = [], lines = [], sections = [], width: WIDTH = 340, height = 150, yMin, yMax, ticksX, describe, hint = '', formatX = String, formatY = String, onSelect }) {
    const MARGIN = { ...SPACE, top: SPACE.top + (sections.length ? SECTION_HEIGHT : 0) };
    const all = [...series.flatMap(s => s.points), ...markers.map(m => [m.x, m.y])].filter(([, y]) => y !== null);
    const xs = all.map(p => p[0]);
    const ys = all.map(p => p[1]);
    const isEnvelope = series.some(s => s.kind === 'envelope');
    const range = (values, pad, low) => {
        const min = low ?? Math.min(...values);
        const max = Math.max(...values);
        const space = (max - min || 1) * pad;
        return [low ?? min - space, max + space];
    };
    const [x0, x1] = range(xs, isEnvelope ? 0.1 : 0);
    const [y0, y1] = yMax === undefined ? range(ys, 0.1, yMin) : [yMin ?? 0, yMax];
    const px = (x) => MARGIN.left + ((x - x0) / (x1 - x0)) * (WIDTH - MARGIN.left - MARGIN.right);
    const py = (y) => height - MARGIN.bottom - ((y - y0) / (y1 - y0)) * (height - MARGIN.top - MARGIN.bottom);

    const root = svg('svg', { viewBox: `0 0 ${WIDTH} ${height}`, role: 'img', 'aria-label': title });
    for (const y of getTicks(y0, y1, height > 200 ? 5 : 3)) {
        root.append(
            svg('line', { class: 'grid', x1: MARGIN.left, x2: WIDTH - MARGIN.right, y1: py(y), y2: py(y) }),
            svg('text', { x: MARGIN.left - 6, y: py(y) + 4, 'text-anchor': 'end' }, formatY(y))
        );
    }
    for (const x of ticksX || getTicks(x0, x1, 4)) {
        root.append(svg('text', { x: Math.min(px(x), WIDTH - 16), y: height - 5, 'text-anchor': 'middle' }, formatX(x)));
    }
    const parts = sections.map(({ from, to, label, id }) => {
        const [left, right] = [px(from), px(to)];
        const part = svg('g', { class: 'section' });
        part.append(svg('rect', { x: left + 1, y: 2, width: Math.max(1, right - left - 2), height: SECTION_HEIGHT - 2, rx: 4 }));
        if (right - left > label.length * 6.6 + 6) part.append(svg('text', { x: (left + right) / 2, y: SECTION_HEIGHT - 6, 'text-anchor': 'middle' }, label));
        if (from > x0) part.append(svg('line', { x1: left, x2: left, y1: SECTION_HEIGHT, y2: height - MARGIN.bottom }));
        root.append(part);
        return { id, part };
    });
    const clamp = (y) => py(Math.min(y1, Math.max(y0, y)));
    for (const { points, color } of bands) {
        const edge = [...points.map(([x, , upper]) => [x, upper]), ...points.toReversed().map(([x, lower]) => [x, lower])];
        root.append(svg('path', { class: 'band', fill: color, stroke: color, d: `M${edge.map(([x, y]) => `${px(x).toFixed(1)} ${clamp(y).toFixed(1)}`).join('L')}Z` }));
    }
    for (const { points, kind = 'line', className = '' } of series) {
        // Unknown values leave a gap
        const runs = points.reduce((list, p) => {
            if (p[1] === null) list.push([]);
            else list.at(-1).push(p);
            return list;
        }, [[]]).filter(run => run.length);
        for (const run of runs) {
            const path = `M${run.map(([x, y]) => `${px(x).toFixed(1)} ${py(y).toFixed(1)}`).join('L')}`;
            const end = kind === 'envelope' ? 'Z' : kind === 'area' ? `L${px(run.at(-1)[0])} ${py(y0)}L${px(run[0][0])} ${py(y0)}Z` : '';
            root.append(svg('path', { class: `${kind} ${className}`.trim(), d: path + end }));
        }
    }
    // Names only where there is space for them
    const taken = [];
    const place = (x, y, text, anchor) => {
        const size = text.length * 7;
        const left = anchor === 'end' ? x - size : anchor === 'middle' ? x - size / 2 : x;
        const box = [left, y - 11, left + size, y + 3];
        if (left < MARGIN.left || box[2] > WIDTH || taken.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) return;
        taken.push(box);
        root.append(svg('text', { class: 'label', x, y, 'text-anchor': anchor }, text));
    };
    for (const { x, label } of lines) {
        const isRight = px(x) > WIDTH * 0.8;
        root.append(svg('line', { class: 'upright', x1: px(x), x2: px(x), y1: MARGIN.top, y2: height - MARGIN.bottom }));
        place(px(x) + (isRight ? -4 : 4), MARGIN.top + 10, label, isRight ? 'end' : 'start');
    }
    for (const { points, label } of bands) {
        const [left, right] = [px(points[0][0]), px(points.at(-1)[0])];
        const middle = points[Math.floor(points.length / 2)];
        const [top, bottom] = [clamp(middle[2]), clamp(middle[1])];
        if (label && right - left > label.length * 7 && bottom - top > 14) place((left + right) / 2, Math.min(bottom - 4, (top + bottom) / 2 + 4), label, 'middle');
    }
    for (const { x, y, label } of markers) {
        const isRight = px(x) > WIDTH * 0.6;
        root.append(
            svg('circle', { class: 'marker', cx: px(x), cy: py(y), r: 5 }),
            svg('text', { class: 'label', x: px(x) + (isRight ? -9 : 9), y: py(y) + 4, 'text-anchor': isRight ? 'end' : 'start' }, label)
        );
    }

    const figure = document.createElement('figure');
    figure.className = 'chart';
    const caption = document.createElement('figcaption');
    caption.textContent = hint;
    figure.append(root, caption);

    figure.setSection = (current) => parts.forEach(({ id, part }) => part.classList.toggle('current', id === current));

    // The aircraft, moved without drawing the chart again. Hidden while it is unknown.
    let aircraft = null;
    figure.setPosition = (x, y) => {
        if (!aircraft) {
            if (x === null) return;
            aircraft = svg('g', { class: 'aircraft' });
            aircraft.append(svg('line', { y1: MARGIN.top, y2: height - MARGIN.bottom }), svg('circle', { r: 7 }));
            root.append(aircraft);
        }
        aircraft.setAttribute('visibility', x === null ? 'hidden' : 'visible');
        if (x === null) return;
        aircraft.setAttribute('transform', `translate(${px(x).toFixed(1)} 0)`);
        aircraft.lastChild.setAttribute('cy', clamp(y).toFixed(1));
    };

    if (describe) {
        const cursor = svg('line', { class: 'cursor', y1: MARGIN.top, y2: height - MARGIN.bottom, visibility: 'hidden' });
        root.append(cursor);
        figure.select = (x) => {
            cursor.setAttribute('x1', px(x));
            cursor.setAttribute('x2', px(x));
            cursor.setAttribute('visibility', 'visible');
            caption.textContent = describe(x);
        };
        const show = perFrame((clientX) => {
            const box = root.getBoundingClientRect();
            const share = (((clientX - box.left) / box.width) * WIDTH - MARGIN.left) / (WIDTH - MARGIN.left - MARGIN.right);
            const x = x0 + Math.min(1, Math.max(0, share)) * (x1 - x0);
            figure.select(x);
            onSelect?.(x);
        });
        root.addEventListener('pointerdown', event => show(event.clientX));
        // Follows a dragged finger or pen and a hovering mouse or pen
        root.addEventListener('pointermove', event => show(event.clientX));
    }
    return figure;
}
