// Reads the reporting points that are drawn on a Swiss approach or area chart: a dashed circle around the place with a
// triangle below it, the name beside it and often a box with the highest or lowest altitude.
// A dark triangle is a compulsory point, a half dark one is only compulsory inbound, and a white one only on request.

import { getBox, readPaths } from './chartPaths.js';
import { findMapFrame, readTexts } from './settings/overlays/edit/chartDetection.js';

const SIZE = [5.5, 11]; // Width of the triangle in points
const RADIUS = 0.71; // Of the circle, compared with the width of the triangle
const NAME_DISTANCE = 26; // Points from the middle of the circle to its name
const LIMIT_DISTANCE = 36; // and to the box with its altitude
const isDark = (color) => Math.max(...color) < 90;
const isBrown = ([r, g, b]) => r > 120 && r < 200 && g < 80 && b < 80; // Only for helicopters

/**
 * @param {object} page - Of pdf.js
 * @returns {Promise<object[]>} [{ ident, page: [x, y] as fractions, kind: 'compulsory'|'inbound'|'request', limits: [{ type: 'MAX'|'MNM', value (ft) }] }]
 */
export async function readPoints(page) {
    const frame = await findMapFrame(page);
    if (!frame) return [];
    const { width, height } = page.getViewport({ scale: 1 });
    const texts = await readTexts(page);
    const isInside = ([x, y]) => x > frame[0] && x < frame[2] && y > frame[1] && y < frame[3];
    const symbols = findSymbols(await readPaths(page)).filter(s => isInside(s.at));
    const limits = findLimits(texts);
    assign(symbols, 'name', findNames(texts).filter(n => isInside([n.x, n.y])), NAME_DISTANCE, (symbol, { text }) => symbol.isHelicopter === /^H[A-Z]$/.test(text));
    assign(symbols, 'limit', limits.filter(l => isInside([l.x, l.y])), LIMIT_DISTANCE);
    // Below the map one altitude can be for several points: "W N E2 S MNM 3000"
    const listed = limits.filter(l => !isInside([l.x, l.y])).flatMap(limit => texts
        .filter(t => isShort(t) && limit.x - t.x > 0 && limit.x - t.x < 45 && Math.abs(t.y - limit.y) < 9).map(t => ({ ident: t.str, limit })));
    return symbols.filter(s => s.name && !s.isHelicopter).map(({ at, kind, name, limit }) => {
        const { type, value } = limit || listed.find(l => l.ident === name.text)?.limit || {};
        return { ident: name.text, page: [at[0] / width, at[1] / height].map(v => Number(v.toFixed(5))), kind, limits: type ? [{ type, value }] : [] };
    });
}

// The closest pairs first, and everything belongs to one symbol only
function assign(symbols, name, items, most, isPossible = () => true) {
    const getGap = ([x, y], [left, top, right, bottom]) => Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));
    const pairs = symbols.flatMap(symbol => items.filter(item => isPossible(symbol, item)).map(item => ({ symbol, item, off: getGap(symbol.at, item.box) })));
    const taken = new Set();
    for (const { symbol, item } of pairs.filter(p => p.off < most).sort((a, b) => a.off - b.off)) {
        if (symbol[name] || taken.has(item)) continue;
        symbol[name] = item;
        taken.add(item);
    }
}

function findSymbols(paths) {
    const small = paths.map(p => ({ ...p, box: getBox(p.points) })).filter(({ box: [left, top, right, bottom] }) => right - left < 14 && bottom - top < 14);
    const symbols = [];
    for (const { points, box, isLine, isFill, stroke, hasCurves } of small) {
        const [left, top, right, bottom] = box;
        const size = right - left;
        if (!isLine || isFill || hasCurves || points.length !== 3 || size < SIZE[0] || size > SIZE[1] || Math.abs((bottom - top) / size - 0.83) > 0.08) continue;
        if (!isDark(stroke) && !isBrown(stroke)) continue;
        const tips = points.filter(p => p[1] < top + 0.5);
        if (tips.length !== 1 || Math.abs(tips[0][0] - (left + right) / 2) > 0.6) continue;
        const at = [tips[0][0], top - size * RADIUS];
        // The circle is one dashed line, or several arcs
        const isOnCircle = (p) => p.isLine && p.points.every(([x, y]) => Math.abs(Math.hypot(x - at[0], y - at[1]) / size - RADIUS) < 0.12);
        const circle = small.filter(isOnCircle);
        if (!circle.length) continue;
        const [l, t, r, b] = getBox(circle.flatMap(p => p.points));
        if (Math.min(r - l, b - t) < size * RADIUS * 1.6 || symbols.some(s => Math.hypot(s.at[0] - at[0], s.at[1] - at[1]) < 1)) continue;
        const isHelicopter = isBrown(stroke);
        const fills = small.filter(p => p.isFill && (isHelicopter ? isBrown : isDark)(p.fill) && p.box.every((v, i) => (i < 2 ? v > box[i] - 0.6 : v < box[i] + 0.6)));
        const widest = Math.max(0, ...fills.map(f => f.box[2] - f.box[0])) / size;
        symbols.push({ at, isHelicopter, kind: widest > 0.8 ? 'compulsory' : widest > 0.35 ? 'inbound' : 'request' });
    }
    return symbols;
}

const isShort = ({ str, size, angle }) => /^[A-Z]{1,2}\d?$/.test(str) && size > 6.5 && angle === 0;

// "E1", or a place in two lines like "ABM ALTREU"
function findNames(texts) {
    const toItem = ({ str, x, y, width, size }) => ({ text: str, x, y, size, box: [x, y - size * 0.72, x + width, y] });
    const long = texts.filter(t => /^[A-Z]{3,12}$/.test(t.str) && t.size > 8.5 && t.angle === 0 && !['MAX', 'MNM', 'MIN'].includes(t.str)).map(toItem);
    const joined = long.flatMap((a) => {
        const b = long.find(o => o.y > a.y && o.y - a.y < a.size * 1.4 && Math.abs(o.x - a.x) < 12);
        return b ? [{ ...a, text: `${a.text} ${b.text}`, box: [Math.min(a.box[0], b.box[0]), a.box[1], Math.max(a.box[2], b.box[2]), b.box[3]] }] : [];
    });
    // The single letters along an airspace are its class
    return [...texts.filter(t => isShort(t) && !/^([A-G]|NM)$/.test(t.str) || isShort(t) && t.str === 'E' && t.size > 9.5).map(toItem), ...joined];
}

function findLimits(texts) {
    return texts.flatMap((label) => {
        const [, type, value] = label.str.match(/^(MAX|MNM|MIN)(?: (\d{4,5}))?$/) || [];
        if (!type) return [];
        // The number stands below or beside it
        const isBelow = (n) => Math.abs(n.x - label.x) < 7 && n.y > label.y && n.y - label.y < label.size * 1.6;
        const isBeside = (n) => Math.abs(n.y - label.y) < 2 && n.x > label.x + label.width - 1 && n.x - label.x < label.width + 10;
        const numbers = value ? [label] : texts.filter(n => /^\d{4,5}$/.test(n.str) && n.angle === label.angle);
        const number = numbers.find(n => value || isBeside(n)) || numbers.find(isBelow);
        if (!number) return [];
        const { x, y, size, width } = label;
        return [{ type: type === 'MAX' ? 'MAX' : 'MNM', value: Number(value ?? number.str), x, y, box: [Math.min(x, number.x), y - size, Math.max(x + width, number.x + number.width), number.y] }];
    });
}
