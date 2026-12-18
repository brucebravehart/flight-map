// Reads scale and coordinates printed on Swiss visual approach charts.
// These charts are drawn to scale on the Swiss grid (LV95) with grid north up,
// so the scale plus one known position is enough to place the whole page.

import { fromSwissGrid, gridPosition, toSwissGrid } from './../../../chartGeometry.js';

const MAX_TICK_ERROR = 2; // Points on paper. A chart drawn to true north or another scale exceeds this.
const METERS_PER_DEGREE = 111200;
// Some charts print latitude and longitude in the old Swiss datum CH1903, about 165 m away from GPS coordinates
const MAX_DATUM_SHIFT = 250;

/**
 * @returns {Promise<object|null>} null if this is not a Swiss chart that can be calculated. Otherwise
 *   scale: the printed scale, size: [width, height] of the page in meters,
 *   verified: true if the printed latitudes and longitudes confirm scale and direction
 *   grid: the placement, or null if the chart prints no usable Swiss grid reference
 */
export async function detectSwissChart(page) {
    if (page.rotate % 360 !== 0) return null;
    const viewport = page.getViewport({ scale: 1 });
    const texts = (await page.getTextContent()).items.map(({ str, width, transform }) => {
        const [x, y] = viewport.convertToViewportPoint(transform[4], transform[5]);
        return { str: str.trim(), x, y, width };
    });

    if (!texts.some(({ str }) => /swisstopo|skyguide/i.test(str))) return null;
    const scales = new Set(texts.map(({ str }) => str.match(/^1\s?:\s?(\d{2,3})[\s'’](\d{3})$/)).filter(Boolean).map(m => Number(m[1] + m[2])));
    if (scales.size !== 1) return null;

    const [scale] = scales;
    const metersPerPoint = (scale * 0.0254) / 72;
    const size = [viewport.width * metersPerPoint, viewport.height * metersPerPoint];
    const toPage = (x, y) => [x / viewport.width, y / viewport.height];

    const ticks = findTicks(texts).map(tick => ({ ...tick, page: toPage(tick.x, tick.y) }));
    if (['lng', 'lat'].some(axis => new Set(ticks.filter(t => t.axis === axis).map(t => t.value)).size < 2)) {
        return { scale, size, verified: false, grid: null };
    }
    const tickGrid = solveGrid(ticks, size);
    // The printed coordinates contradict the assumed grid or scale, so don't calculate anything with them
    if (tickErrors(ticks, tickGrid).some(([, meters]) => Math.abs(meters) > MAX_TICK_ERROR * metersPerPoint)) return null;

    // The ticks don't tell which datum they use, so only the Swiss grid reference gives the exact position
    const corner = findGridCorner(texts, await findRectangles(page, viewport));
    if (!corner) return { scale, size, verified: true, grid: null };
    const [x, y] = toPage(corner.x, corner.y);
    const origin = [corner.easting - x * size[0], corner.northing + y * size[1]];
    if (Math.hypot(origin[0] - tickGrid.origin[0], origin[1] - tickGrid.origin[1]) > MAX_DATUM_SHIFT) return null;
    return { scale, size, verified: true, grid: { origin, size } };
}

// The bottom left corner of the map frame, labelled with its Swiss grid reference ("2 702 000" and "1 222 000")
function findGridCorner(texts, rectangles) {
    const labels = (pattern) => texts.filter(t => pattern.test(t.str));
    const eastings = labels(/^2 \d{3} \d{3}$/);
    const northings = labels(/^1 \d{3} \d{3}$/);
    if (eastings.length !== 1 || northings.length !== 1) return null;

    const toNumber = ({ str }) => Number(str.replaceAll(' ', ''));
    for (const [x1, y1, x2, y2] of rectangles) {
        const [x, y] = [Math.min(x1, x2), Math.max(y1, y2)];
        const isNear = (distance) => distance > 0 && distance < 10;
        if (isNear(eastings[0].x - x) && isNear(y - northings[0].y)) {
            return { x, y, easting: toNumber(eastings[0]), northing: toNumber(northings[0]) };
        }
    }
    return null;
}

// Labels are split around the tick: "008° | 52’" along the top and bottom, "47°" above "14’" on the sides
function findTicks(texts) {
    const ticks = [];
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

// Large rectangles drawn on the page, as [x1, y1, x2, y2]
async function findRectangles(page, viewport) {
    const { OPS, Util } = pdfjsLib;
    const { fnArray, argsArray } = await page.getOperatorList();
    const argumentCount = {
        [OPS.moveTo]: 2, [OPS.lineTo]: 2, [OPS.curveTo]: 6, [OPS.curveTo2]: 4, [OPS.curveTo3]: 4, [OPS.closePath]: 0, [OPS.rectangle]: 4
    };
    const stack = [];
    const found = [];
    let matrix = [1, 0, 0, 1, 0, 0];
    fnArray.forEach((fn, i) => {
        const args = argsArray[i];
        if (fn === OPS.save) stack.push(matrix);
        else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) matrix = stack.pop() || matrix;
        else if (fn === OPS.transform) matrix = Util.transform(matrix, args);
        else if (fn === OPS.paintFormXObjectBegin) {
            stack.push(matrix);
            if (args[0]) matrix = Util.transform(matrix, args[0]);
        } else if (fn === OPS.constructPath) {
            const [ops, values] = args;
            let k = 0;
            for (const op of ops) {
                if (op === OPS.rectangle) {
                    const [x, y, w, h] = values.slice(k, k + 4);
                    const corner = (px, py) => viewport.convertToViewportPoint(...Util.applyTransform([px, py], matrix));
                    const rect = [...corner(x, y), ...corner(x + w, y + h)];
                    if (Math.abs(rect[2] - rect[0]) > 150 && Math.abs(rect[3] - rect[1]) > 150) found.push(rect);
                }
                k += argumentCount[op] ?? 0;
            }
        }
    });
    return found;
}
