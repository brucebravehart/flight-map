// Reads what is printed on a chart, so that it can be placed without any help.
// Swiss visual approach and area charts are drawn to scale on the Swiss grid (LV95) with grid north up, so the scale
// plus one known position is enough. Airfield sheets have no grid, but their runway is drawn to scale.

import { fromSwissGrid, gridPosition, toSwissGrid } from './../../../chartGeometry.js';
import { readPaths } from './../../../chartPaths.js';

const MAX_TICK_ERROR = 2; // Points on paper. A chart drawn to true north or another scale exceeds this.
const MAX_LABEL_ERROR = 4; // For one label in ten, some are not printed exactly at their tick
const METERS_PER_DEGREE = 111200;
// Some charts print latitude and longitude in the old Swiss datum CH1903, about 165 m away from GPS coordinates
const MAX_DATUM_SHIFT = 250;
const DARK = 90; // Brightest part of the color, of 255
const MIN_PATHS = 200; // A page of text has about 50, a drawing of an airfield more than 400

/**
 * @returns {Promise<object>}
 *   idents: four letters that may be the airfield, the most frequent first
 *   position: [lng, lat] of the aerodrome reference point, or null
 *   swiss: null if this is not a chart on the Swiss grid, otherwise the result of detectSwissChart
 *   runway: null, or { length (m), ends: [{ number, page: [x, y] }, ...] } of the longest runway drawn to scale
 *   drawing: null, or { metersPerPoint, turn: degrees that the map is turned to the left on the page } of an airfield sheet
 *   airports: codes with four letters in the head of the page. Some are other words, like ATIS.
 */
export async function readChart(page) {
    const viewport = page.getViewport({ scale: 1 });
    const texts = await readTexts(page, viewport);
    const counts = new Map();
    for (const { str } of texts) for (const ident of str.match(/\b[A-Z]{4}\b/g) || []) counts.set(ident, (counts.get(ident) || 0) + 1);
    const result = {
        idents: [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a)), position: findPosition(texts), swiss: null, runway: null, drawing: null,
        airports: [...new Set(texts.filter(t => /^[A-Z]{4}$/.test(t.str) && t.y < viewport.height * 0.16).sort((a, b) => b.size - a.size).map(t => t.str))]
    };

    const scales = new Set(findScales(texts).map(s => s.scale));
    if (!texts.some(({ str }) => /swisstopo|skyguide/i.test(str)) || page.rotate % 360) return result;
    const paths = await readPaths(page);
    if (!scales.size && paths.length < MIN_PATHS) return result;
    const shapes = findShapes(paths);
    // A detail of the airfield can have a scale of its own. Only the one of the map fits the printed coordinates.
    const charts = [...scales].map(scale => detectSwissChart(texts, shapes, scale, viewport)).filter(Boolean);
    result.swiss = charts.find(c => c.verified) || (scales.size === 1 && charts[0]) || null;
    if (result.swiss || scales.size > 1) return result;
    const bars = findBars(paths);
    const metersPerPoint = scales.size ? ([...scales][0] * 0.0254) / 72 : findScale(bars, readDimensions(texts));
    if (!metersPerPoint) return result;
    result.drawing = { metersPerPoint, turn: findTurn(texts) };
    result.runway = findRunway(texts, bars, result.drawing, viewport);
    return result;
}

export const findScales = (texts) => texts.flatMap((text) => {
    const m = text.str.match(/^1\s?:\s?(\d{1,3})[\s'’]?(\d{3})$/);
    return m ? [{ ...text, scale: Number(m[1] + m[2]) }] : [];
});

// Some maps are turned to fit on the page. Their scale is written along the map, otherwise most of the texts are.
function findTurn(texts) {
    const scale = findScales(texts)[0];
    if (scale) return scale.angle;
    const counts = new Map();
    for (const { str, angle } of texts) if (angle % 90 === 0) counts.set(angle, (counts.get(angle) || 0) + str.length);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

export async function readTexts(page, viewport = page.getViewport({ scale: 1 })) {
    const seen = new Set();
    return (await page.getTextContent()).items.map(({ str, width, transform }) => {
        const [x, y] = viewport.convertToViewportPoint(transform[4], transform[5]);
        const angle = (Math.round((Math.atan2(transform[1], transform[0]) * 180) / Math.PI) + 360) % 360;
        return { str: str.trim(), x, y, width, angle, size: Math.hypot(transform[2], transform[3]) };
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
    return findGridCorner(await readTexts(page, viewport), findShapes(await readPaths(page)))?.frame ?? null;
}

/**
 * @returns {object|null} null if the chart can't be calculated. Otherwise
 *   scale: the printed scale, size: [width, height] of the page in meters,
 *   verified: true if the printed coordinates confirm scale and direction
 *   grid: the placement, or null if the chart prints no usable Swiss grid reference
 *   ticks: the printed coordinates, [{ axis: 'lng'|'lat', value, page }]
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
    if (!corner) return { scale, size, verified: Math.min(...counts) > 1, grid: null, ticks };
    const [x, y] = toPage(corner.x, corner.y);
    const origin = [corner.easting - x * size[0], corner.northing + y * size[1]];
    // On some area charts the edge is not exactly at the printed reference. Latitude and longitude are right then.
    const shift = Math.hypot(origin[0] - tickGrid.origin[0], origin[1] - tickGrid.origin[1]);
    if (shift > MAX_DATUM_SHIFT + MAX_LABEL_ERROR * metersPerPoint) return null;
    if (shift > MAX_DATUM_SHIFT) return { scale, size, verified: true, grid: tickGrid, ticks };
    return { scale, size, verified: true, grid: { origin, size }, ticks };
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
 * Long dark areas that may be a runway
 * @returns {{ start: number[], end: number[], length: number, width: number }[]} In points on the page
 */
function findBars(paths) {
    const parts = paths.flatMap(({ points, hasCurves, isFill, fill }) => {
        if (!isFill || hasCurves || points.length < 4 || points.length > 12 || Math.max(...fill) >= DARK) return [];
        let [longest, direction] = [0, null];
        points.forEach(([x, y], i) => {
            const [u, v] = points[(i + 1) % points.length];
            const length = Math.hypot(u - x, v - y);
            if (length > longest) [longest, direction] = [length, [(u - x) / length, (v - y) / length]];
        });
        if (longest < 15) return [];
        const { along, across, area } = measure(points, direction);
        const length = Math.max(...along) - Math.min(...along);
        // Blast pads and turning areas make the outline wider, the area tells the width of the runway itself
        const width = area / length;
        return width > 2 && width < 30 && Math.max(...across) - Math.min(...across) < width * 2.6 ? [{ points, direction, length, width }] : [];
    });
    return parts.filter(part => part.length > part.width * 8).flatMap((part) => {
        // Displaced thresholds can be areas of their own, in line with the rest
        const others = parts.filter(p => p !== part && Math.abs(p.width / part.width - 1) < 0.3);
        const joined = [part];
        for (let next = part; next;) {
            const { start, end, length } = toBar(joined, part);
            const [dx, dy] = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
            next = others.find(({ points }) => {
                const along = points.map(([x, y]) => (x - start[0]) * dx + (y - start[1]) * dy);
                const isInLine = points.every(([x, y]) => Math.abs((x - start[0]) * dy - (y - start[1]) * dx) < part.width * 0.8);
                const [from, to] = [Math.min(...along), Math.max(...along)];
                return isInLine && ((from < -1 && to > -part.width) || (to > length + 1 && from < length + part.width));
            });
            if (next) joined.push(others.splice(others.indexOf(next), 1)[0]);
        }
        return joined.length > 1 ? [toBar([part], part), toBar(joined, part)] : [toBar(joined, part)];
    });
}

function measure(points, [dx, dy]) {
    const area = Math.abs(points.reduce((sum, [x, y], i) => {
        const [u, v] = points[(i + 1) % points.length];
        return sum + x * v - u * y;
    }, 0)) / 2;
    return { along: points.map(([x, y]) => x * dx + y * dy), across: points.map(([x, y]) => x * dy - y * dx), area };
}

function toBar(parts, { points, direction, width }) {
    const [dx, dy] = direction;
    const { along: places, across } = measure(points, direction);
    // The middle between the two long sides, whatever is added to one of them
    let [side, weight] = [0, 0];
    points.forEach((_, i) => {
        const k = (i + 1) % points.length;
        const length = Math.abs(places[k] - places[i]);
        side += ((across[i] + across[k]) / 2) * length;
        weight += length;
    });
    const middle = side / weight;
    const along = parts.flatMap(p => measure(p.points, direction).along);
    const [from, to] = [Math.min(...along), Math.max(...along)];
    const at = (a) => [a * dx + middle * dy, a * dy - middle * dx];
    return { start: at(from), end: at(to), length: to - from, width };
}

const readDimensions = (texts) => texts.map(({ str }) => str.match(/\b(\d{3,4})\s?x\s?(\d{2})\b/)).filter(Boolean).map(m => [Number(m[1]), Number(m[2])]);

// Without a printed scale, two runways that fit their lengths tell it
function findScale(bars, dimensions) {
    const lengths = [...new Set(dimensions.map(d => d[0]))];
    const options = bars.flatMap(bar => lengths.map(length => ({ length, scale: length / bar.length })));
    const count = ({ scale }) => new Set(options.filter(o => Math.abs(o.scale / scale - 1) < 0.01).map(o => o.length)).size;
    const best = options.map(o => ({ ...o, count: count(o) })).sort((a, b) => b.count - a.count)[0];
    return best?.count > 1 ? best.scale : null;
}

/**
 * A dark bar that is as long and wide as one of the printed runway dimensions. The numbers on it tell its direction,
 * otherwise north at the top of the map does. Enlarged details of the same runway don't fit the scale.
 */
function findRunway(texts, bars, { metersPerPoint, turn }, viewport) {
    const dimensions = readDimensions(texts);
    const found = [];
    for (const { start, end, length, width } of bars) {
        const fits = dimensions.some(([l, w]) => Math.abs((length * metersPerPoint) / l - 1) < 0.02 && Math.abs((width * metersPerPoint) / w - 1) < 0.25);
        if (!fits) continue;
        const [ux, uy] = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
        const numbers = texts.filter(t => /^(0[1-9]|[12]\d|3[0-6])$/.test(t.str)).flatMap(({ str, x, y }) => {
            const [px, py] = [x - start[0], y - start[1]];
            const along = px * ux + py * uy;
            return Math.abs(px * uy - py * ux) < width && along > 0 && along < length ? [{ number: Number(str), along }] : [];
        }).sort((p, q) => p.along - q.along);
        const isPair = numbers.length > 1 && Math.abs(numbers[0].number - numbers.at(-1).number) === 18;
        const heading = ((Math.atan2(ux, -uy) * 180) / Math.PI + turn + 360) % 360;
        const first = isPair ? numbers[0].number : Math.round(heading / 10) || 36;
        const last = first > 18 ? first - 18 : first + 18;
        found.push({
            length: length * metersPerPoint,
            ends: [[first, start], [last, end]].map(([number, [x, y]]) => ({ number, page: [x / viewport.width, y / viewport.height] }))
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
        const y = Math.max(...ys);
        const x = Math.min(...points.filter(p => y - p[1] < 0.5).map(p => p[0])); // Some maps are wider further up
        const isUpright = points.every((p, i) => { const q = points[(i + 1) % points.length]; return Math.min(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) < 0.5; });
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

// Everything on the page that can be the frame of a map
const findShapes = (paths) => paths.filter(p => p.points.length >= 4 && p.points.length <= 12 && !p.hasCurves);
