// Reads the circuits that are drawn on a Swiss visual approach chart. The PDF holds them as lines, so nothing has to be
// recognized in a picture: on these charts only the circuits are solid, dark and about 2 points wide.
// Dashed lines (routes of helicopters, circuits for special conditions) are left out.
// Where the legend says so, violet lines are for aircraft with one engine and the dark ones for those with several.

import { fromMercator, getChartCorners, toMercator } from './chartGeometry.js';
import { findMapFrame } from './settings/overlays/edit/chartDetection.js';

export const CIRCUIT_VERSION = 4; // Higher when the reader changes, then all charts are read again

const WIDTH = [1.6, 2.4]; // Points on paper. Other arrows are thinner, the frames and roads are wider or have a color.
const DARK = 90; // Brightest part of the color, of 255
const MIN_PIECE = 8; // Points, shorter strokes are symbols
const MIN_CIRCUIT = 40; // At least one line has to be this long, otherwise there is no circuit
const ARROW = [3, 22]; // Size of an arrowhead
const LONG_ARROW = 60; // Violet arrowheads can be one shape with the last curve
const ARROW_GAP = 7; // Points from the end of a line to its arrowhead
const LABEL_DISTANCE = 9; // Points from the middle of an altitude to its line
const LABEL_TURN = 15; // Degrees, altitudes are written along the line
const CURVE_STEPS = 8;

/**
 * @param {object} page - Of pdf.js
 * @returns {Promise<{ lines: { points: number[][], altitude: number|null, kind: 'single'|'multi'|null }[], arrows: number[][][], arrowKinds: Array, altitude: number|null }|null>}
 *   Places are fractions of the page, altitudes in ft. The altitude of the whole circuit comes from the legend. null if there is no circuit on this page.
 */
export async function readCircuits(page) {
    const { items } = await page.getTextContent();
    const text = items.map(i => i.str).join(' ');
    if (!/VISUAL APPROACH CHART/i.test(text) || !/skyguide/i.test(text)) return null;
    const viewport = page.getViewport({ scale: 1 });
    const { strokes, fills } = await findPaths(page, viewport, /Single-engine airplanes/i.test(text));
    const frame = await findMapFrame(page);
    const lines = strokes.flatMap(({ points, kind }) => (frame ? clipLine(points, frame) : [points]).map(part => ({ points: part, altitude: null, kind })))
        .filter(({ points }) => getSize(points) >= MIN_PIECE);
    if (!lines.some(({ points }) => getSize(points) >= MIN_CIRCUIT)) return null;

    for (const { str, transform, width, fontName } of items) {
        if (!/^\s*\d{4,5}\s*$/.test(str) || !isBoldItalic(page, fontName)) continue;
        // The middle of the number, its position is the lower left corner
        const angle = Math.atan2(transform[1], transform[0]);
        const height = Math.hypot(transform[2], transform[3]) * 0.35;
        const at = viewport.convertToViewportPoint(
            transform[4] + (width / 2) * Math.cos(angle) - height * Math.sin(angle), transform[5] + (width / 2) * Math.sin(angle) + height * Math.cos(angle));
        const nearest = lines.map(line => ({ line, ...findNearest(line.points, at) })).sort((a, b) => a.distance - b.distance)[0];
        const off = Math.abs((((nearest.angle + angle) * 180) / Math.PI + 450) % 180 - 90); // The page counts downwards
        if (nearest.distance <= LABEL_DISTANCE && off <= LABEL_TURN) nearest.line.altitude = Number(str);
    }
    const isAtEnd = (points) => lines.some(line => [line.points[0], line.points.at(-1)].some(end => points.some(p => Math.hypot(p[0] - end[0], p[1] - end[1]) < ARROW_GAP)));
    const arrows = fills.filter(({ points, kind }) => points.length >= 3 && getSize(points) >= ARROW[0] && getSize(points) <= (kind === 'single' ? LONG_ARROW : ARROW[1]) && isAtEnd(points));
    const toPage = ([x, y]) => [x / viewport.width, y / viewport.height].map(v => Number(v.toFixed(5)));
    return { lines: lines.map(l => ({ ...l, points: l.points.map(toPage) })), arrows: arrows.map(({ points }) => points.map(toPage)), arrowKinds: arrows.map(a => a.kind), altitude: findLegend(page, items) };
}

/**
 * @param {object} circuits - See readCircuits()
 * @param {object} config - Placement of the chart
 * @returns {object} The same with [lng, lat]
 */
export function placeCircuits({ lines, arrows, arrowKinds = [], altitude = null }, config, aspect) {
    const [a, b, c, d] = getChartCorners(config, aspect).map(toMercator);
    const place = ([x, y]) => fromMercator([0, 1].map(k => (1 - y) * ((1 - x) * a[k] + x * b[k]) + y * ((1 - x) * d[k] + x * c[k])));
    return { lines: lines.map(l => ({ ...l, points: l.points.map(place) })), arrows: arrows.map(points => points.map(place)), arrowKinds, altitude };
}

// "AD CIRCUITS: 2500"
function findLegend(page, items) {
    const label = items.find(({ str }) => /^\s*AD CIRCUITS?\s*:?\s*$/i.test(str));
    const beside = label && items.filter(({ str, transform: [, , , , x, y], fontName }) => /^\s*\d{4,5}\s*$/.test(str) && isBoldItalic(page, fontName)
        && x > label.transform[4] && x < label.transform[4] + 120 && Math.abs(y - label.transform[5]) < 10).sort((a, b) => a.transform[4] - b.transform[4])[0];
    return beside ? Number(beside.str) : null;
}

/**
 * The parts of a line inside of the map. Arrows in the legend and lines that go on below the edge don't belong to it.
 * @param {number[]} frame - [left, top, right, bottom]
 * @returns {number[][][]}
 */
export function clipLine(points, [left, top, right, bottom]) {
    const parts = [];
    for (let i = 1; i < points.length; i++) {
        const [[x, y], [u, v]] = [points[i - 1], points[i]];
        let [from, to] = [0, 1];
        for (const [step, room] of [[x - u, x - left], [u - x, right - x], [y - v, y - top], [v - y, bottom - y]]) {
            if (step < 0) from = Math.max(from, room / step);
            else if (step > 0) to = Math.min(to, room / step);
            else if (room < 0) to = -1;
        }
        if (from > to) continue;
        const at = (share) => [x + share * (u - x), y + share * (v - y)];
        if (from > 0 || !parts.length || parts.at(-1).isCut) parts.push(Object.assign([at(from)], { isCut: false }));
        parts.at(-1).push(at(to));
        parts.at(-1).isCut = to < 1;
    }
    return parts.map(part => [...part]);
}

function getSize(points) {
    const [xs, ys] = [points.map(p => p[0]), points.map(p => p[1])];
    return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

function isBoldItalic(page, fontName) {
    try {
        return /(bold|black|heavy).*(oblique|italic)/i.test(page.commonObjs.get(fontName).name);
    } catch {
        return false; // Unknown font
    }
}

// Distance from a line, and its direction there
function findNearest(points, [x, y]) {
    let best = { distance: Infinity, angle: 0 };
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const length = dx * dx + dy * dy;
        const share = length ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / length)) : 0;
        const distance = Math.hypot(a[0] + share * dx - x, a[1] + share * dy - y);
        if (distance < best.distance) best = { distance, angle: Math.atan2(dy, dx) };
    }
    return best;
}

/**
 * The dark lines of the right width, and the small dark areas
 * @param {boolean} hasKinds - Whether violet lines are circuits too
 * @returns {Promise<{ strokes: { points: number[][], kind }[], fills: { points: number[][], kind }[] }>}
 */
async function findPaths(page, viewport, hasKinds) {
    const isViolet = ([r, g, b]) => hasKinds && r < 150 && r - g > 20 && b - g > 40;
    const { OPS, Util } = pdfjsLib;
    const { fnArray, argsArray } = await page.getOperatorList();
    const isStroke = new Set([OPS.stroke, OPS.closeStroke]);
    const isFill = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke]);
    const stack = [];
    const strokes = [];
    const fills = [];
    const seen = new Set(); // Everything above a transparent part is in the file several times
    let state = { matrix: [1, 0, 0, 1, 0, 0], stroke: [0, 0, 0], fill: [0, 0, 0], width: 1, isDashed: false };
    const set = (change) => { state = { ...state, ...change }; };
    fnArray.forEach((fn, i) => {
        const args = argsArray[i];
        if (fn === OPS.save) stack.push(state);
        else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) state = stack.pop() || state;
        else if (fn === OPS.transform) set({ matrix: Util.transform(state.matrix, args) });
        else if (fn === OPS.setStrokeRGBColor) set({ stroke: Array.from(args) });
        else if (fn === OPS.setFillRGBColor) set({ fill: Array.from(args) });
        else if (fn === OPS.setLineWidth) set({ width: args[0] });
        else if (fn === OPS.setDash) set({ isDashed: args[0].length > 0 });
        else if (fn === OPS.paintFormXObjectBegin) {
            stack.push(state);
            if (args[0]) set({ matrix: Util.transform(state.matrix, args[0]) });
        } else if (fn === OPS.constructPath) {
            const next = fnArray[i + 1];
            const width = state.width * Math.hypot(state.matrix[0], state.matrix[1]);
            const isLine = isStroke.has(next) && !state.isDashed && (Math.max(...state.stroke) < DARK || isViolet(state.stroke)) && width >= WIDTH[0] && width <= WIDTH[1];
            const isArea = isFill.has(next) && (Math.max(...state.fill) < DARK || isViolet(state.fill)) && args[0].length <= (isViolet(state.fill) ? 120 : 14);
            if (!isLine && !isArea) return;
            for (const points of readPath(args, OPS, (x, y) => viewport.convertToViewportPoint(...Util.applyTransform([x, y], state.matrix)))) {
                const key = `${isLine} ${points.map(p => p.map(Math.round)).join()}`;
                if (points.length < 2 || seen.has(key)) continue;
                seen.add(key);
                (isLine ? strokes : fills).push({ points, kind: !hasKinds ? null : isViolet(isLine ? state.stroke : state.fill) ? 'single' : 'multi' });
            }
        }
    });
    return { strokes, fills };
}

// The parts of a path as points, without rectangles
function readPath([operations, values], OPS, toPage) {
    const parts = [];
    let part = null;
    let last = null; // Before the conversion
    let k = 0;
    const take = (count) => { k += count; return values.slice(k - count, k); };
    const curve = (a, b, c, d, e, f) => {
        const [x, y] = last;
        for (let i = 1; i <= CURVE_STEPS; i++) {
            const t = i / CURVE_STEPS;
            const mix = (p, q, r, s) => (1 - t) ** 3 * p + 3 * (1 - t) ** 2 * t * q + 3 * (1 - t) * t ** 2 * r + t ** 3 * s;
            part.push(toPage(mix(x, a, c, e), mix(y, b, d, f)));
        }
        last = [e, f];
    };
    for (const operation of operations) {
        if (operation === OPS.moveTo) {
            last = take(2);
            part = [toPage(...last)];
            parts.push(part);
        } else if (operation === OPS.rectangle) {
            take(4);
            part = null;
        } else if (operation === OPS.lineTo) {
            last = take(2);
            part?.push(toPage(...last));
        } else if (operation === OPS.curveTo || operation === OPS.curveTo2 || operation === OPS.curveTo3) {
            const n = take(operation === OPS.curveTo ? 6 : 4);
            if (part) curve(...(operation === OPS.curveTo ? n : operation === OPS.curveTo2 ? [...last, ...n] : [...n, ...n.slice(2)]));
        } else if (operation === OPS.closePath && part) part.push(part[0]);
    }
    return parts;
}
