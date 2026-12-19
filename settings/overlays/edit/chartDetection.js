// Reads what is printed on a chart, so that it can be placed without any help.
// Swiss visual approach and area charts are drawn to scale on the Swiss grid (LV95) with grid north up, so the scale
// plus one known position is enough. Airfield sheets have no grid, but their runway is drawn to scale.

import { fromSwissGrid, gridPosition, toSwissGrid } from './../../../chartGeometry.js';

const MAX_TICK_ERROR = 2; // Points on paper. A chart drawn to true north or another scale exceeds this.
const MAX_LABEL_ERROR = 4; // For one label in ten, some are not printed exactly at their tick
const METERS_PER_DEGREE = 111200;
// Some charts print latitude and longitude in the old Swiss datum CH1903, about 165 m away from GPS coordinates
const MAX_DATUM_SHIFT = 250;

/**
 * @returns {Promise<object>}
 *   idents: four letters that may be the airfield, the most frequent first
 *   position: [lng, lat] of the aerodrome reference point, or null
 *   swiss: null if this is not a chart on the Swiss grid, otherwise the result of detectSwissChart
 *   runway: null, or { length (m), ends: [{ number, page: [x, y] }, ...] } of the longest runway drawn to scale
 */
export async function readChart(page) {
    const viewport = page.getViewport({ scale: 1 });
    const texts = await readTexts(page, viewport);
    const counts = new Map();
    for (const { str } of texts) for (const ident of str.match(/\b[A-Z]{4}\b/g) || []) counts.set(ident, (counts.get(ident) || 0) + 1);
    const result = { idents: [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a)), position: findPosition(texts), swiss: null, runway: null };

    const scales = new Set(texts.map(({ str }) => str.match(/^1\s?:\s?(\d{1,3})[\s'’]?(\d{3})$/)).filter(Boolean).map(m => Number(m[1] + m[2])));
    if (!texts.some(({ str }) => /swisstopo|skyguide/i.test(str)) || !scales.size) return result;
    const shapes = await findShapes(page, viewport);
    // A detail of the airfield can have a scale of its own. Only the one of the map fits the printed coordinates.
    const charts = page.rotate % 360 ? [] : [...scales].map(scale => detectSwissChart(texts, shapes, scale, viewport)).filter(Boolean);
    result.swiss = charts.find(c => c.verified) || (scales.size === 1 && charts[0]) || null;
    if (!result.swiss && scales.size === 1) result.runway = findRunway(texts, shapes, [...scales][0], viewport);
    return result;
}

async function readTexts(page, viewport) {
    const seen = new Set();
    return (await page.getTextContent()).items.map(({ str, width, transform }) => {
        const [x, y] = viewport.convertToViewportPoint(transform[4], transform[5]);
        return { str: str.trim(), x, y, width };
    }).filter(({ str, x, y }) => {
        // Labels with an outline are printed twice on the same spot
        const key = `${str} ${Math.round(x)} ${Math.round(y)}`;
        return str && !seen.has(key) && seen.add(key);
    });
}

/**
 * The map on a Swiss chart, without the legend beside it
 * @returns {Promise<number[]|null>} [left, top, right, bottom] in points from the upper left corner of the page
 */
export async function findMapFrame(page) {
    const viewport = page.getViewport({ scale: 1 });
    return findGridCorner(await readTexts(page, viewport), await findShapes(page, viewport))?.frame ?? null;
}

/**
 * @returns {object|null} null if the chart can't be calculated. Otherwise
 *   scale: the printed scale, size: [width, height] of the page in meters,
 *   verified: true if the printed coordinates confirm scale and direction
 *   grid: the placement, or null if the chart prints no usable Swiss grid reference
 */
function detectSwissChart(texts, shapes, scale, viewport) {
    const metersPerPoint = (scale * 0.0254) / 72;
    const size = [viewport.width * metersPerPoint, viewport.height * metersPerPoint];
    const toPage = (x, y) => [x / viewport.width, y / viewport.height];

    const ticks = findTicks(texts).map(tick => ({ ...tick, page: toPage(tick.x, tick.y) }));
    const counts = ['lng', 'lat'].map(axis => new Set(ticks.filter(t => t.axis === axis).map(t => t.value)).size);
    if (Math.min(...counts) === 0) return null;
    const tickGrid = solveGrid(ticks, size);
    // The printed coordinates contradict the assumed grid or scale, so don't calculate anything with them
    const errors = tickErrors(ticks, tickGrid).map(([, meters]) => Math.abs(meters) / metersPerPoint);
    if (errors.some(e => e > MAX_LABEL_ERROR) || errors.filter(e => e > MAX_TICK_ERROR).length > errors.length / 10) return null;

    // The ticks don't tell which datum they use, so only the Swiss grid reference gives the exact position
    const corner = findGridCorner(texts, shapes);
    // A single tick on each side doesn't confirm the scale, but together with the corner it does
    if (!corner) return { scale, size, verified: Math.min(...counts) > 1, grid: null };
    const [x, y] = toPage(corner.x, corner.y);
    const origin = [corner.easting - x * size[0], corner.northing + y * size[1]];
    if (Math.hypot(origin[0] - tickGrid.origin[0], origin[1] - tickGrid.origin[1]) > MAX_DATUM_SHIFT) return null;
    return { scale, size, verified: true, grid: { origin, size } };
}

// "47° 12’ 17” N / 008° 52’ 03” E" next to "ARP", the nearest one if there are several
function findPosition(texts) {
    const places = texts.flatMap(({ str, x, y }) => {
        const m = str.match(/^(\d{2})°\s*(\d{2})\D\s*(\d{2}(?:\.\d+)?)\D+N\D+(\d{3})°\s*(\d{2})\D\s*(\d{2}(?:\.\d+)?)\D+E$/);
        if (!m) return [];
        const [, a, b, c, d, e, f] = m.map(Number);
        return [{ x, y, place: [d + e / 60 + f / 3600, a + b / 60 + c / 3600] }];
    });
    const mark = texts.find(({ str }) => /^ARP\b/.test(str));
    if (!mark) return null;
    const away = (p) => Math.hypot(p.x - mark.x, p.y - mark.y);
    return places.sort((a, b) => away(a) - away(b))[0]?.place ?? null;
}

// --- Runway of an airfield sheet ---

/**
 * A dark bar that is as long and wide as one of the printed runway dimensions, with the runway numbers on it.
 * Enlarged details of the same runway don't fit the scale.
 */
function findRunway(texts, shapes, scale, viewport) {
    const metersPerPoint = (scale * 0.0254) / 72;
    const dimensions = texts.map(({ str }) => str.match(/\b(\d{3,4})\s?x\s?(\d{2})\b/)).filter(Boolean).map(m => [Number(m[1]), Number(m[2])]);
    const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const found = [];
    for (const { points: [a, b, c, d], isDark } of shapes) {
        if (!isDark) continue;
        const isLong = gap(a, b) > gap(b, c);
        const [start, end] = isLong ? [middle(a, d), middle(b, c)] : [middle(a, b), middle(c, d)];
        const length = gap(start, end);
        const width = isLong ? gap(b, c) : gap(a, b);
        const fits = dimensions.some(([l, w]) => Math.abs((length * metersPerPoint) / l - 1) < 0.02 && Math.abs((width * metersPerPoint) / w - 1) < 0.2);
        if (!fits) continue;
        const [ux, uy] = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
        const numbers = texts.filter(t => /^(0[1-9]|[12]\d|3[0-6])$/.test(t.str)).flatMap(({ str, x, y }) => {
            const [px, py] = [x - start[0], y - start[1]];
            const along = px * ux + py * uy;
            return Math.abs(px * uy - py * ux) < width && along > 0 && along < length ? [{ number: Number(str), along }] : [];
        }).sort((p, q) => p.along - q.along);
        const [first, last] = [numbers[0], numbers.at(-1)];
        if (!first || Math.abs(first.number - last.number) !== 18) continue;
        found.push({
            length: length * metersPerPoint,
            ends: [[first, start], [last, end]].map(([{ number }, [x, y]]) => ({ number, page: [x / viewport.width, y / viewport.height] }))
        });
    }
    return found.sort((a, b) => b.length - a.length)[0] || null;
}

// Plane coordinates in meters around a position, good enough for an airfield
function toPlane([lng0, lat0]) {
    const stretch = Math.cos((lat0 * Math.PI) / 180);
    return ([lng, lat]) => [(lng - lng0) * METERS_PER_DEGREE * stretch, (lat - lat0) * METERS_PER_DEGREE];
}

/**
 * Runways of the base map are cut at the borders of the map tiles. Puts the parts together again.
 * @param {number[][][]} lines - [lng, lat] each
 * @returns {number[][][]} [end, end] of each runway
 */
export function mergeRunways(lines) {
    const runways = [];
    for (const line of lines) {
        let ends = [line[0], line.at(-1)];
        const plane = toPlane(ends[0]);
        const isSame = (other) => {
            const [a, b, c, d] = [...ends, ...other].map(plane);
            const [x, y, u, v] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
            const [long, otherLong] = [Math.hypot(x, y), Math.hypot(u, v)];
            if (!long || !otherLong) return false;
            const side = (p) => Math.abs(p[0] * y - p[1] * x) / long;
            return Math.abs(x * v - y * u) / (long * otherLong) < 0.035 && side(c) < 10 && side(d) < 10;
        };
        for (let i = runways.findIndex(isSame); i >= 0; i = runways.findIndex(isSame)) {
            const all = [...ends, ...runways.splice(i, 1)[0]];
            const away = (a, b) => { const [p, q] = [plane(a), plane(b)]; return Math.hypot(p[0] - q[0], p[1] - q[1]); };
            let best = 0;
            for (const a of all) for (const b of all) if (away(a, b) > best) [best, ends] = [away(a, b), [a, b]];
        }
        runways.push(ends);
    }
    return runways;
}

/**
 * Finds the runway of the chart among the real ones near the airfield
 * @param {number[][][]} candidates - [end, end] of each runway
 * @returns {{page: number[], map: number[]}[]|null} Both ends as landmarks
 */
export function matchRunway({ length, ends }, candidates, position) {
    const plane = toPlane(position);
    const matches = candidates.flatMap((line) => {
        const [a, b] = line.map(plane);
        const real = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (Math.abs(real / length - 1) > 0.04 || Math.hypot(a[0] + b[0], a[1] + b[1]) / 2 > 1500) return [];
        // Runway 06 starts where the other end is in direction 060, numbers are magnetic and rounded
        const direction = (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
        const off = (number) => Math.abs(((direction - number * 10 + 540) % 360) - 180);
        const [start, end] = off(ends[0].number) < off(ends[1].number) ? line : [line[1], line[0]];
        if (Math.min(...ends.map(e => off(e.number))) > 20) return [];
        return [{ error: Math.abs(real / length - 1), points: [{ page: ends[0].page, map: start }, { page: ends[1].page, map: end }] }];
    });
    return matches.sort((a, b) => a.error - b.error)[0]?.points ?? null;
}

// --- Swiss grid ---

// The bottom left corner of the map frame, labelled with its Swiss grid reference ("2 702 000" and "1 222 000")
function findGridCorner(texts, shapes) {
    const labels = (pattern) => texts.filter(t => pattern.test(t.str));
    const eastings = labels(/^2 \d{3} \d{3}$/);
    const northings = labels(/^1 \d{3} \d{3}$/);
    if (eastings.length !== 1 || northings.length !== 1) return null;

    const toNumber = ({ str }) => Number(str.replaceAll(' ', ''));
    const found = [];
    for (const { points } of shapes) {
        const [xs, ys] = [points.map(p => p[0]), points.map(p => p[1])];
        const [x, y] = [Math.min(...xs), Math.max(...ys)];
        const isUpright = points.every((p, i) => { const q = points[(i + 1) % 4]; return Math.min(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) < 0.5; });
        if (!isUpright || Math.max(...xs) - x < 150 || y - Math.min(...ys) < 150) continue;
        const isNear = (distance) => distance > 0 && distance < 10;
        if (isNear(eastings[0].x - x) && isNear(y - northings[0].y)) {
            found.push({ x, y, easting: toNumber(eastings[0]), northing: toNumber(northings[0]), frame: [x, Math.min(...ys), Math.max(...xs), y] });
        }
    }
    // The frame around map and legend can have the same corner
    const size = ({ frame: [left, top, right, bottom] }) => (right - left) * (bottom - top);
    return found.sort((a, b) => size(a) - size(b))[0] ?? null;
}

// Labels are split around the tick: "008° | 52’" along the top and bottom, "47°" above "14’" on the sides
function findTicks(texts) {
    const ticks = [];
    // Around a tick in one piece: "007° 30’"
    for (const { str, x, y, width } of texts) {
        const m = str.match(/^(\d{3})°\s+(\d{2})[’'′]$/);
        if (m) ticks.push({ axis: 'lng', value: Number(m[1]) + Number(m[2]) / 60, x: x + width * 0.59, y });
    }
    for (const degrees of texts.filter(t => /^\d{2,3}°$/.test(t.str))) {
        for (const minutes of texts.filter(t => /^\d{2}[’'′]$/.test(t.str))) {
            const value = parseInt(degrees.str, 10) + parseInt(minutes.str, 10) / 60;
            const gap = minutes.x - (degrees.x + degrees.width);
            const drop = minutes.y - degrees.y;
            if (Math.abs(drop) < 1 && gap > 0 && gap < 10) {
                ticks.push({ axis: 'lng', value, x: minutes.x - gap / 2, y: degrees.y });
            } else if (Math.abs(minutes.x - degrees.x) < 2 && drop > 5 && drop < 11) {
                // Text positions are baselines, so the middle of the gap is nearer to the upper one
                ticks.push({ axis: 'lat', value, x: degrees.x, y: degrees.y + drop / 4 });
            }
        }
    }
    return ticks;
}

function tickErrors(ticks, grid) {
    return ticks.map(({ axis, value, page }) => {
        const [lng, lat] = fromSwissGrid(gridPosition(grid, page));
        return axis === 'lng'
            ? [axis, (value - lng) * METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180)]
            : [axis, (value - lat) * METERS_PER_DEGREE];
    });
}

// Shifts the page until the printed ticks fit best
function solveGrid(ticks, size) {
    const mean = (axis, get) => {
        const list = ticks.filter(t => t.axis === axis).map(get);
        return list.reduce((sum, v) => sum + v, 0) / list.length;
    };
    const [e, n] = toSwissGrid([mean('lng', t => t.value), mean('lat', t => t.value)]);
    const grid = { size, origin: [e - mean('lng', t => t.page[0]) * size[0], n + mean('lat', t => t.page[1]) * size[1]] };

    for (let i = 0; i < 8; i++) {
        const errors = tickErrors(ticks, grid);
        ['lng', 'lat'].forEach((axis, k) => {
            const list = errors.filter(error => error[0] === axis).map(error => error[1]);
            grid.origin[k] += list.reduce((sum, v) => sum + v, 0) / list.length;
        });
    }
    return grid;
}

/**
 * Everything on the page with four corners and straight sides
 * @returns {Promise<{ points: number[][], isDark: boolean }[]>} isDark if it is filled with a dark color
 */
async function findShapes(page, viewport) {
    const { OPS, Util } = pdfjsLib;
    const { fnArray, argsArray } = await page.getOperatorList();
    const argumentCount = {
        [OPS.moveTo]: 2, [OPS.lineTo]: 2, [OPS.curveTo]: 6, [OPS.curveTo2]: 4, [OPS.curveTo3]: 4, [OPS.closePath]: 0, [OPS.rectangle]: 4
    };
    const fills = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const stack = [];
    const found = [];
    let state = { matrix: [1, 0, 0, 1, 0, 0], color: [0, 0, 0] };
    const transform = (matrix) => { state = { ...state, matrix: Util.transform(state.matrix, matrix) }; };
    fnArray.forEach((fn, i) => {
        const args = argsArray[i];
        if (fn === OPS.save) stack.push(state);
        else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) state = stack.pop() || state;
        else if (fn === OPS.transform) transform(args);
        else if (fn === OPS.setFillRGBColor) state = { ...state, color: Array.from(args) };
        else if (fn === OPS.paintFormXObjectBegin) {
            stack.push(state);
            if (args[0]) transform(args[0]);
        } else if (fn === OPS.constructPath) {
            const [ops, values] = args;
            const isDark = fills.has(fnArray[i + 1]) && Math.max(...state.color) < 90;
            const corner = (x, y) => viewport.convertToViewportPoint(...Util.applyTransform([x, y], state.matrix));
            const add = (points) => {
                const [first, last] = [points[0], points.at(-1)];
                if (points.length === 5 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.1) points.pop();
                if (points.length === 4) found.push({ points, isDark });
            };
            let k = 0;
            let line = [];
            for (const op of ops) {
                const numbers = values.slice(k, k + argumentCount[op]);
                if (op === OPS.rectangle) {
                    const [x, y, w, h] = numbers;
                    add([corner(x, y), corner(x + w, y), corner(x + w, y + h), corner(x, y + h)]);
                } else if (op === OPS.moveTo) {
                    add(line);
                    line = [corner(...numbers)];
                } else if (op === OPS.lineTo) line.push(corner(...numbers));
                else if (op !== OPS.closePath) line = []; // Curves
                k += argumentCount[op] ?? 0;
            }
            add(line);
        }
    });
    return found;
}
