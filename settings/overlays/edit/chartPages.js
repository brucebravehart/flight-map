// Finds all pages of a PDF that can be placed on the map. The sheets of an airfield often have a plan of the whole
// airfield first, and then enlarged ones of the parking areas. Those don't show a whole runway, but the same buildings:
// their corners are compared with those of the first plan.

import { readPaths } from './../../../chartPaths.js';
import { findScales, readChart, readTexts } from './chartDetection.js';

const MAX_PAGES = 40;
const MIN_SIDE = 4; // m, shorter sides are drawn differently on each plan
const MIN_PAIRS = 8; // Corners at the same place
const CLEAR = 1.4; // So many times more than anywhere else
const MIN_SHARE = 0.3; // Of the corners of the enlarged plan
const MIN_AREA = 250; // m², without the lines and symbols
const PART = /^(ACFT PRKG|SECTOR [A-Z -]+|CTR|RMZ|HELIPORT)$/;
const MIN_WALL = 12; // m, for the main direction of the buildings

/**
 * @param {object} pdf - Of pdf.js
 * @returns {Promise<object[]>} One for each page, or several if it has several plans:
 *   { page: number, clip: [left, top, right, bottom] as fractions of the page, null for all of it, part: what it shows|null,
 *   printed: see readChart(), width, height: in points, corners: in meters on the ground, directions: of the buildings, 0 to 90 degrees }
 */
export async function readPages(pdf, onProgress = () => { }) {
    const found = [];
    const count = Math.min(pdf.numPages, MAX_PAGES);
    for (let number = 1; number <= count; number++) {
        onProgress(number, count);
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({ scale: 1 });
        const printed = await readChart(page);
        const { drawing } = printed;
        const texts = drawing ? await readTexts(page) : [];
        const sectors = drawing ? findSectors(texts, await readPaths(page), viewport) : [];
        for (const clip of sectors.length > 1 ? sectors : [null]) {
            const [left, top, right, bottom] = (clip || [0, 0, 1, 1]).map((v, i) => v * (i % 2 ? viewport.height : viewport.width));
            const isInside = ({ x, y }) => x >= left && x <= right && y >= top && y <= bottom;
            found.push({
                page: number, clip, width: right - left, height: bottom - top,
                part: texts.filter(t => PART.test(t.str) && isInside(t)).sort((a, b) => b.size - a.size)[0]?.str ?? null,
                printed: clip ? { ...printed, runway: null } : printed,
                ...(drawing ? findCorners(await readPaths(page), drawing.metersPerPoint, [left, top, right, bottom]) : { corners: [], directions: [] })
            });
        }
    }
    return found;
}

// Several plans on one page are divided by lines from one side to the other, and each has its own scale
function findSectors(texts, paths, viewport) {
    const scales = findScales(texts);
    if (scales.length < 2) return [];
    const sides = paths.filter(p => !p.hasCurves && (p.isFill || p.isLine) && Math.max(...(p.isFill ? p.fill : p.stroke)) < 90).flatMap(({ points }) => points.flatMap((a, i) => {
        const b = points[(i + 1) % points.length];
        const k = [0, 1].find(axis => Math.abs(a[axis] - b[axis]) < 0.3 && Math.abs(a[1 - axis] - b[1 - axis]) > 100);
        if (k === undefined || a[k] <= 0 || a[k] >= [viewport.width, viewport.height][k]) return [];
        return [{ k, at: a[k], from: Math.min(a[1 - k], b[1 - k]), to: Math.max(a[1 - k], b[1 - k]) }];
    }));
    const getScales = ([left, top, right, bottom]) => scales.filter(({ x, y }) => x > left && x < right && y > top && y < bottom);
    const isAcross = (k, at, [from, to]) => {
        // The line can be drawn in several pieces
        let reached = from + 2;
        for (const side of sides.filter(s => s.k === k && Math.abs(s.at - at) < 1).sort((a, b) => a.from - b.from)) {
            if (side.from < reached + 2) reached = Math.max(reached, side.to);
        }
        return reached > to - 2;
    };
    const divide = (area) => {
        if (getScales(area).length < 2) return [area];
        for (const { k, at } of sides) {
            if (at < area[k] + 60 || at > area[k + 2] - 60 || !isAcross(k, at, [area[1 - k], area[3 - k]])) continue;
            const parts = [0, 1].map(i => area.map((v, n) => (n === (i ? k : k + 2) ? at : v)));
            if (parts.every(part => getScales(part).length)) return parts.flatMap(divide);
        }
        return [area];
    };
    const [xs, ys] = [0, 1].map(k => sides.filter(s => s.k === k && s.to - s.from > 300).map(s => s.at));
    if (!xs.length || !ys.length) return [];
    const parts = divide([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    if (!parts.every(part => getScales(part).length === 1)) return [];
    return parts.map(part => part.map((v, i) => v / (i % 2 ? viewport.height : viewport.width)));
}

// Corners of buildings, runways, aprons and taxiways in meters, from the upper left corner of the area
function findCorners(paths, metersPerPoint, [left, top, right, bottom]) {
    const seen = new Set();
    const corners = [];
    const walls = [];
    for (const { points, isFill, fill } of paths) {
        if (!isFill || points.length < 3 || points.length > 80 || Math.min(...fill) > 250) continue;
        const [area, width] = getSize(points);
        if (area * metersPerPoint ** 2 < MIN_AREA || width * metersPerPoint < 6) continue;
        points.forEach(([x, y], i) => {
            const [a, b] = [points.at(i - 1), points[(i + 1) % points.length]];
            const isInside = x > left + 3 && y > top + 3 && x < right - 3 && y < bottom - 3; // Without the frame
            const length = Math.hypot(b[0] - x, b[1] - y) * metersPerPoint;
            if (isInside && length > MIN_WALL) walls.push({ length, angle: ((Math.atan2(b[1] - y, b[0] - x) * 180) / Math.PI + 360) % 90 });
            if (Math.min(Math.hypot(x - a[0], y - a[1]), Math.hypot(b[0] - x, b[1] - y)) * metersPerPoint < MIN_SIDE) return;
            if (!isInside) return;
            const key = `${Math.round(x * 2)},${Math.round(y * 2)}`;
            if (seen.has(key)) return;
            seen.add(key);
            corners.push([(x - left) * metersPerPoint, (y - top) * metersPerPoint]);
        });
    }
    return { corners, directions: getDirections(walls) };
}

// Area, and width if it is a long one
function getSize(points) {
    let [area, around] = [0, 0];
    points.forEach(([x, y], i) => {
        const [u, v] = points[(i + 1) % points.length];
        area += (x * v - u * y) / 2;
        around += Math.hypot(u - x, v - y);
    });
    return [Math.abs(area), (Math.abs(area) * 2) / around];
}

// The two angles that most walls have, where 0 and 90 degrees are the same
function getDirections(walls) {
    const getOff = (angle, middle) => ((angle - middle + 135) % 90) - 45;
    const sum = (list, get) => list.reduce((total, w) => total + get(w), 0);
    const found = [];
    for (let rest = walls; found.length < 2 && rest.length;) {
        const near = (middle, most) => rest.filter(w => Math.abs(getOff(w.angle, middle)) < most);
        let best = { angle: 0, weight: 0 };
        for (let angle = 0; angle < 90; angle += 0.5) {
            const weight = sum(near(angle, 0.75), w => w.length);
            if (weight > best.weight) best = { angle, weight };
        }
        const list = near(best.angle, 1.2);
        found.push(best.angle + sum(list, w => w.length * getOff(w.angle, best.angle)) / sum(list, w => w.length));
        rest = rest.filter(w => Math.abs(getOff(w.angle, best.angle)) > 5);
    }
    return found;
}

/**
 * Finds where an enlarged plan is on the plan of the whole airfield
 * @param {object} overview - See readPages()
 * @param {object} detail
 * @param {number|null} known - Angle of another plan on the same page, they are turned in the same way
 * @returns {{ count: number, angle: number, place: Function, spots: number[][] }|null} place: from a position on the detail to the one on the overview, both as
 *   fractions. spots: corners that are on both, on the detail.
 */
export function matchPages(overview, detail, known = null) {
    const step = overview.printed.drawing.metersPerPoint; // One point on the overview
    if (Math.min(overview.corners.length, detail.corners.length) < MIN_PAIRS) return null;
    // The plans are turned to fit on the page: by quarters, or so that the buildings are parallel to its sides
    const bases = [0];
    for (const a of overview.directions) for (const b of detail.directions) if (bases.every(c => Math.abs(((a - b - c + 225) % 90) - 45) > 0.4)) bases.push(a - b);
    const angles = known !== null ? [known] : bases.flatMap(angle => [0, 90, 180, 270].map(quarter => angle + quarter));
    const options = angles.map((angle) => {
        const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
        const turn = ([x, y]) => [x * cos - y * sin, x * sin + y * cos];
        const turned = detail.corners.map(turn);
        const strong = findShifts(overview.corners, turned, step);
        return { angle, turn, turned, ...strong[0], strong };
    }).sort((a, b) => b.count - a.count);
    // Every good place exactly, then the one counts where most corners fit
    const places = [];
    for (const { angle, turn, turned, strong } of options) {
        for (const { i, j, count } of strong) {
            if (count < options[0].count * 0.6 || places.filter(p => p.angle === angle).length > 11) break;
            if (places.some(p => p.angle === angle && Math.hypot(p.i - i, p.j - j) < 3)) continue;
            places.push({ angle, turn, i, j, ...refine(overview.corners, turned, [i * step, j * step], step) });
        }
    }
    places.sort((a, b) => b.pairs.length - a.pairs.length);
    const [best] = places;
    if (!best || best.pairs.length < MIN_PAIRS || best.pairs.length < detail.corners.length * MIN_SHARE) return null;
    const middle = [detail.width / 2, detail.height / 2].map(v => v * detail.printed.drawing.metersPerPoint);
    const toMiddle = ({ move, turn }) => move(turn(middle));
    const other = places.find((p) => {
        const [[x, y], [u, v]] = [toMiddle(p), toMiddle(best)];
        return Math.hypot(x - u, y - v) > step * 4;
    });
    if (other && best.pairs.length < other.pairs.length * CLEAR) return null;
    const { pairs, move } = best;
    const [from, to] = [detail, overview].map(p => [p.width, p.height].map(v => v * p.printed.drawing.metersPerPoint));
    return {
        count: pairs.length, angle: best.angle,
        place: ([x, y]) => move(best.turn([x * from[0], y * from[1]])).map((v, i) => v / to[i]),
        spots: pairs.map(({ k }) => detail.corners[k].map((v, i) => Number((v / from[i]).toFixed(4))))
    };
}

// Each pair of corners votes for a shift between the two plans, in steps
function findShifts(corners, turned, step) {
    const [xs, ys] = [0, 1].map(k => [corners, turned].map(list => list.map(p => Math.round(p[k] / step))));
    const range = ([a, b]) => [a.reduce((m, v) => Math.min(m, v), Infinity) - b.reduce((m, v) => Math.max(m, v), -Infinity) - 2, a.reduce((m, v) => Math.max(m, v), -Infinity) - b.reduce((m, v) => Math.min(m, v), Infinity) + 2];
    const [[left, right], [top, bottom]] = [range(xs), range(ys)];
    const columns = right - left + 1;
    const votes = new Uint16Array(columns * (bottom - top + 1));
    for (let a = 0; a < corners.length; a++) {
        for (let b = 0; b < turned.length; b++) votes[(ys[0][a] - ys[1][b] - top) * columns + xs[0][a] - xs[1][b] - left]++;
    }
    const most = votes.reduce((m, v) => Math.max(m, v), 0);
    const found = [];
    votes.forEach((own, at) => {
        if (own < most * 0.4 || !own) return;
        let count = 0;
        for (const row of [at - columns, at, at + columns]) for (let k = row - 1; k <= row + 1; k++) count += votes[k] || 0;
        found.push({ i: (at % columns) + left, j: Math.floor(at / columns) + top, count });
    });
    return found.sort((a, b) => b.count - a.count).slice(0, 40);
}

// The exact position near a shift, with the corners that fit there. Each one can be used once.
function refine(corners, turned, [dx, dy], step) {
    let move = ([x, y]) => [x + dx, y + dy];
    let pairs = [];
    for (const tolerance of [1.8, 1.3, 0.9, 0.6]) {
        const near = turned.flatMap((from, k) => {
            const at = move(from);
            let best = { off: tolerance * step, to: null };
            for (const to of corners) {
                const off = Math.hypot(to[0] - at[0], to[1] - at[1]);
                if (off < best.off) best = { off, to };
            }
            return best.to ? [{ from, to: best.to, k, off: best.off }] : [];
        }).sort((a, b) => a.off - b.off);
        const used = new Set();
        pairs = near.filter(({ to }) => !used.has(to) && used.add(to));
        if (pairs.length < 4) return { pairs: [], move };
        move = fitPairs(pairs);
    }
    return { pairs, move };
}

// Both are drawn to scale, so they only differ in position, and slightly in size and direction
function fitPairs(pairs) {
    const mean = (name, i) => pairs.reduce((sum, p) => sum + p[name][i], 0) / pairs.length;
    const [fx, fy, tx, ty] = [mean('from', 0), mean('from', 1), mean('to', 0), mean('to', 1)];
    let [a, b, spread] = [0, 0, 0];
    for (const { from, to } of pairs) {
        const [x, y, u, v] = [from[0] - fx, from[1] - fy, to[0] - tx, to[1] - ty];
        a += x * u + y * v;
        b += x * v - y * u;
        spread += x * x + y * y;
    }
    [a, b] = spread ? [a / spread, b / spread] : [1, 0];
    if (Math.abs(Math.hypot(a, b) - 1) > 0.02) [a, b] = [1, 0];
    return ([x, y]) => [tx + a * (x - fx) - b * (y - fy), ty + b * (x - fx) + a * (y - fy)];
}
