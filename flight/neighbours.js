// Restricted, danger and prohibited areas, airspaces of the neighbouring countries and VFR reporting points and the
// declared distances of the runways and the magnetic variation, from open flightmaps. Made by volunteers and free to use: https://www.openflightmaps.org/about/
// Its license asks for two things: a way to report errors, and a notice that the data isn't certified.

import { getRunwayKey } from './airfields.js';
import { parseOpenAir } from './airspaces.js';
import { downloadFlightData, isDownloading, setPending } from './flightData.js';
import { FEET, isInside, samplePath } from './nav.js';
import { formatPointLimits } from './../units.js';

const BASE = 'https://snapshots.openflightmaps.org/live';
export const OFM_SOURCE = 'open flightmaps';
export const OFM_URL = 'https://www.openflightmaps.org/';
const FILES = ['lsas', 'lovv']; // Switzerland and Austria. Each also has a part of its neighbours, the other countries have none.
const FILES_KEY = 'flighttrack_neighbours_files';
const SIZES = { openair: 1, ofmx: 5 }; // About how much longer the second kind takes
const MAX_LOWER = 10000; // ft, higher airspaces don't matter for light aircraft
const TYPES = { R: 'R', D: 'D', P: 'P', Q: 'Q', C: 'TMA', A: 'TMA', CTR: 'CTR' }; // D is class D in this format, Q a danger area

const FIRST_CYCLE = Date.UTC(2026, 0, 22); // 2601
const CYCLE_LENGTH = 28 * 86400000;
const getCycleStart = (date) => FIRST_CYCLE + Math.floor((date - FIRST_CYCLE) / CYCLE_LENGTH) * CYCLE_LENGTH;
export const getCycleEnd = (date = new Date()) => new Date(getCycleStart(date) + CYCLE_LENGTH);

// Number of the AIRAC cycle, for example 2612. A new one begins every 28 days.
export function getCycle(date = new Date()) {
    const length = CYCLE_LENGTH;
    const start = getCycleStart(date);
    const year = new Date(start).getUTCFullYear();
    const number = Math.floor((start - Date.UTC(year, 0, 1)) / length) + 1;
    return `${String(year).slice(2)}${String(number).padStart(2, '0')}`;
}

/**
 * Reads files out of a ZIP archive
 * @param {Function} isWanted - (name) => boolean
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function unzip(buffer, isWanted) {
    const view = new DataView(buffer);
    let end = buffer.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('Not a ZIP file');
    const files = new Map();
    let at = view.getUint32(end + 16, true);
    for (let i = view.getUint16(end + 10, true); i > 0; i--) {
        const [method, size, nameLength] = [view.getUint16(at + 10, true), view.getUint32(at + 20, true), view.getUint16(at + 28, true)];
        const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
        const local = view.getUint32(at + 42, true);
        if (isWanted(name)) {
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const data = new Uint8Array(buffer, start, size);
            files.set(name, method === 0 ? data
                : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()));
        }
        at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return files;
}

async function download(kind, file, onProgress) {
    const response = await fetch(`${BASE}/${getCycle()}/${kind}/${file}/latest/${kind}_${file.slice(0, 2)}.zip`);
    if (!response.ok) throw new Error(`open flightmaps: ${response.status}`);
    const total = Number(response.headers.get('Content-Length')) || 0;
    const parts = [];
    let size = 0;
    for (const reader = response.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        size += value.length;
        if (total) onProgress(Math.min(1, size / total));
    }
    return new Blob(parts).arrayBuffer();
}

const inFeet = ({ value, unit }) => (unit === 'FL' ? value * 100 : value);
const middle = (ring) => {
    const [x, y] = [0, 1].map(k => ring.map(p => p[k])).map(v => (Math.min(...v) + Math.max(...v)) / 2);
    return { lng: x, lat: y };
};

/**
 * @param {Array} swiss - Control zones and areas that are already there from the federal office, they come first
 */
export function selectAirspaces(spaces, swiss) {
    return spaces.flatMap((space) => {
        const type = TYPES[space.type];
        if (!type || inFeet(space.lower) >= MAX_LOWER) return [];
        const isControlled = ['TMA', 'CTR', 'D'].includes(type);
        const isRestricted = /^(LS[RDP]|[A-Z]{2} ?[RDP])\s?\d/.test(space.name);
        // In this format danger areas of some countries carry the letter of class D
        const kind = type === 'D' ? (isRestricted ? 'Q' : 'TMA') : type;
        if (isControlled && !isRestricted) {
            const center = middle(space.polygons[0]);
            // Swiss areas reach far into France and Italy, with other airspaces below them
            const isSameHeight = (s) => inFeet(s.lower) < inFeet(space.upper) && inFeet(s.upper) > inFeet(space.lower);
            const isKnown = swiss.some(s => isSameHeight(s) && s.polygons.some(p => isInside(center, p))) || /\bLS[A-Z]{2}\b/.test(space.name);
            if (isKnown) return [];
        }
        return [{ ...space, type: kind }];
    });
}

// Reporting points of the OFMX file. It is large, so only these records are read, without building a document.
export function parsePoints(text) {
    const points = new Map();
    const value = (record, tag) => record.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1] ?? '';
    const degrees = (t) => parseFloat(t) * (/[SW]$/.test(t) ? -1 : 1);
    for (const [record] of text.matchAll(/<Dpn>[\s\S]*?<\/Dpn>/g)) {
        const type = value(record, 'codeType');
        if (!/^VFR/.test(type) || type === 'VFR-HELI') continue;
        const id = record.match(/mid="([^"]+)"/)?.[1];
        const point = {
            id: `point-${id}`, ident: value(record, 'codeId') || value(record, 'txtName'), name: value(record, 'txtName'),
            lat: degrees(value(record, 'geoLat')), lng: degrees(value(record, 'geoLong')),
            field: record.match(/<AhpUidAssoc[\s\S]*?<codeId>([^<]+)</)?.[1] || null, isMandatory: type === 'VFR-MRP'
        };
        if (id && point.ident && Number.isFinite(point.lat) && Number.isFinite(point.lng)) points.set(point.id, point);
    }
    return [...points.values()];
}

/**
 * Declared distances of the runways, also from the OFMX file
 * @returns {Array} [{ id: 'LSZG', ends: { '06': { tora, lda } } }], in m
 */
export function parseDistances(text) {
    const fields = new Map();
    for (const [record] of text.matchAll(/<Rdd>[\s\S]*?<\/Rdd>/g)) {
        const value = (tag) => record.match(new RegExp(`.*<${tag}>([^<]*)</${tag}>`, 's'))?.[1] ?? ''; // The last one, the first designator is the whole runway
        const type = { TORA: 'tora', LDA: 'lda' }[value('codeType')];
        const length = Math.round(parseFloat(value('valDist')) / (value('uomDist') === 'FT' ? FEET : 1));
        if (!type || !Number.isFinite(length)) continue;
        const id = value('codeId');
        if (!fields.has(id)) fields.set(id, { id, ends: {} });
        const end = fields.get(id).ends[getRunwayKey(value('txtDesig'))] ||= {};
        end[type] = Math.min(end[type] ?? Infinity, length);
    }
    return [...fields.values()];
}

const MAX_VARIATION_AGE = 7; // Years, older values are too inaccurate

/**
 * Magnetic variation that was measured at airfields, also from the OFMX file. Many have a 0 without a year, which means
 * that nobody entered it.
 * @returns {Array} [{ id: 'LSZB', lng, lat, value (deg, east positive), year, change (deg per year)|null }]
 */
export function parseVariations(text, now = new Date().getFullYear()) {
    const value = (record, tag) => record.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1] ?? '';
    const degrees = (t) => parseFloat(t) * (/[SW]$/.test(t) ? -1 : 1);
    return [...text.matchAll(/<Ahp>[\s\S]*?<\/Ahp>/g)].flatMap(([record]) => {
        const year = parseInt(value(record, 'dateMagVar'), 10);
        const found = {
            id: value(record, 'codeId'), lng: degrees(value(record, 'geoLong')), lat: degrees(value(record, 'geoLat')),
            value: parseFloat(value(record, 'valMagVar')), year, change: parseFloat(value(record, 'valMagVarChg')) / 60 || null // Minutes per year, 0 is unknown
        };
        return year >= now - MAX_VARIATION_AGE && year <= now && [found.lng, found.lat, found.value].every(Number.isFinite) ? [found] : [];
    });
}

/**
 * The files overlap. An airspace with the same name and limits in another file is the same one.
 * @param {Array[]} lists - The airspaces of each file
 */
export function mergeSpaces(lists) {
    const key = (s) => JSON.stringify([s.type, s.name, s.lower, s.upper]);
    const known = new Set();
    const merged = [];
    for (const list of lists) {
        const fresh = list.filter(s => !known.has(key(s))); // Within a file, two parts can have the same name
        fresh.forEach(s => known.add(key(s)));
        merged.push(...fresh);
    }
    return merged.map((space, i) => ({ ...space, id: `${OFM_SOURCE}-${i}` }));
}

/**
 * Downloads and stores everything, about 13 MB
 * @param {Function} onProgress - Percent
 * @returns {Promise<{ spaces: number, points: number }>}
 */
export async function downloadNeighbours(storage, onProgress = () => { }) {
    setPending('neighbours', true);
    const total = FILES.length * (SIZES.openair + SIZES.ofmx);
    let done = 0;
    const load = async (kind, file, isWanted) => {
        const buffer = await download(kind, file, share => onProgress(Math.floor(((done + share * SIZES[kind]) / total) * 95)));
        done += SIZES[kind];
        const [data] = (await unzip(buffer, isWanted)).values();
        return new TextDecoder().decode(data || new Uint8Array());
    };
    const lists = [];
    const points = new Map();
    const distances = new Map();
    const variations = new Map();
    // One after the other, the files are large once they are unpacked
    for (const file of FILES) {
        const spaces = parseOpenAir(await load('openair', file, name => /embedded\/.*winpilot.*\.txt$/.test(name)), OFM_SOURCE);
        const text = await load('ofmx', file, name => /embedded\/ofmx_[a-z]{2}(\.ofmx)?$/.test(name));
        const found = parsePoints(text);
        if (!spaces.length || !found.length) throw new Error(`The data of open flightmaps is incomplete: ${file}`);
        lists.push(spaces);
        found.forEach(p => points.set(p.id, p));
        parseDistances(text).forEach(d => distances.set(d.id, d));
        parseVariations(text).forEach(v => variations.set(v.id, v));
    }
    // The Swiss airspaces come first, so they have to be there to compare
    if (isDownloading()) await downloadFlightData(storage).catch(() => { });
    let count;
    await storage.update('airspaces', (stored) => {
        const spaces = selectAirspaces(mergeSpaces(lists), stored.filter(s => s.source === 'swiss'));
        count = spaces.length;
        return [...stored.filter(s => s.source !== OFM_SOURCE), ...spaces];
    });
    await storage.replaceAll('points', [...points.values()]);
    await storage.replaceAll('distances', [...distances.values()]);
    await storage.replaceAll('variations', [...variations.values()]);
    localStorage.setItem('flighttrack_neighbours_date', new Date().toISOString());
    localStorage.setItem(FILES_KEY, FILES.join());
    setPending('neighbours', false);
    onProgress(100);
    return { spaces: count, points: points.size };
}

// Also false after an update of the app that needs more files than were loaded
export const hasNeighbours = (airspaces) => localStorage.getItem(FILES_KEY) === FILES.join() && airspaces.some(s => s.source === OFM_SOURCE);

// --- Where the airspaces are known ---

// Rough border of Switzerland
const SWITZERLAND = [
    [5.96, 46.13], [6.12, 46.25], [6.06, 46.42], [6.43, 46.76], [6.45, 46.9], [6.7, 47.07], [6.94, 47.29], [6.99, 47.5], [7.2, 47.44], [7.55, 47.58],
    [7.8, 47.56], [8.22, 47.61], [8.42, 47.57], [8.42, 47.68], [8.57, 47.8], [8.73, 47.7], [9.17, 47.65], [9.56, 47.5], [9.65, 47.45], [9.53, 47.27],
    [9.48, 47.06], [9.88, 47.02], [10.39, 47], [10.47, 46.63], [10.25, 46.6], [10.05, 46.45], [10.15, 46.26], [9.95, 46.38], [9.5, 46.33], [9.25, 46.43],
    [9.2, 46.2], [9.02, 45.82], [8.8, 46.1], [8.47, 46.25], [8.45, 46.46], [8.1, 46.1], [7.87, 45.93], [7.55, 45.98], [7.1, 45.87], [6.8, 46.13],
    [6.8, 46.39], [6.5, 46.45], [6.3, 46.25], [6.1, 46.14]
];
// Where the files have the control zones of nearly all airports, found by comparing them with the list of airports in
// December 2026. Bolzano and České Budějovice are inside, but their zones are missing in the files.
// Outside are for example Hamburg, Luxembourg, Paris, Clermont-Ferrand, Grenoble, Nice, Rome and Warsaw.
const COVERED = [
    [4.7, 45.6], [5.6, 45.5], [6.6, 45.1], [6.8, 44.9], [6.9, 44.3], [7.6, 44.1], [8.2, 43.9], [8.8, 44.2], [9.8, 43.9], [10.1, 43.5], [11.4, 43.6],
    [12.3, 43.85], [12.8, 43.9], [13, 44.7], [14.2, 44.8], [14.8, 45.1], [16.4, 45.5], [16.6, 46.6], [17.3, 47.8], [17.4, 48.3], [18.3, 49.4],
    [18.3, 49.85], [16.5, 50.2], [16.2, 50.4], [14.9, 50.9], [14.8, 51.4], [14.5, 52.5], [13.9, 52.7], [9.8, 52.7], [7.2, 52.4], [6.9, 51.95],
    [6, 51.8], [6.15, 51.2], [6.2, 50.7], [6.4, 50.3], [6.5, 49.9], [6.4, 49.45], [5.8, 49.2], [5.4, 48.3], [4.9, 47.2], [4.6, 46.6]
];

/**
 * @param {Array} path - { lng, lat, name }
 * @param {boolean} isLoaded - Whether the neighbouring countries are stored
 * @returns {{ from: object, to: object }|null} The first leg with a part where no airspaces are known
 */
export function findUnknownLeg(path, isLoaded) {
    const area = isLoaded ? COVERED : SWITZERLAND;
    const sample = samplePath(path, 2).find(s => !isInside(s, area));
    return sample ? { from: path[sample.leg], to: path[sample.leg + 1] } : null;
}

// Many points are just called "E". With the airfield it is clear which one is meant.
export function namePoint(point, fields) {
    const field = point.field || fields.nearest(point, 1).find(n => n.distance < 12)?.airfield.ident;
    return point.ident.length < 4 && field ? `${field} ${point.ident}` : point.ident;
}

export function loadPointNames(points, fields) {
    for (const point of points) point.label = namePoint(point, fields);
}

export const pointsToGeoJson = (points) => ({
    type: 'FeatureCollection',
    features: points.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { id: p.id, ident: p.ident, isMandatory: p.isMandatory, limits: formatPointLimits(p) && `\n${formatPointLimits(p)}` } }))
});
