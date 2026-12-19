// Restricted, danger and prohibited areas, airspaces of the neighbouring countries and VFR reporting points, from
// open flightmaps. Made by volunteers and free to use: https://www.openflightmaps.org/about/
// Its license asks for two things: a way to report errors, and a notice that the data isn't certified.

import { parseOpenAir } from './airspaces.js';
import { isInside } from './nav.js';

const BASE = 'https://snapshots.openflightmaps.org/live';
export const OFM_SOURCE = 'open flightmaps';
export const OFM_URL = 'https://www.openflightmaps.org/';
const MAX_LOWER = 10000; // ft, higher airspaces don't matter for light aircraft
const TYPES = { R: 'R', D: 'D', P: 'P', Q: 'Q', C: 'TMA', A: 'TMA', CTR: 'CTR' }; // D is class D in this format, Q a danger area

// Number of the AIRAC cycle, for example 2612. A new one begins every 28 days.
export function getCycle(date = new Date()) {
    const first = Date.UTC(2026, 0, 22); // 2601
    const length = 28 * 86400000;
    const start = first + Math.floor((date - first) / length) * length;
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

async function download(kind, onProgress) {
    const response = await fetch(`${BASE}/${getCycle()}/${kind}/lsas/latest/${kind}_ls.zip`);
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
            const isKnown = swiss.some(s => s.polygons.some(p => isInside(center, p))) || /\bLS[A-Z]{2}\b/.test(space.name);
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
 * Downloads and stores everything
 * @param {Function} onProgress - Percent
 * @returns {Promise<{ spaces: number, points: number }>}
 */
export async function downloadNeighbours(storage, onProgress = () => { }) {
    const decode = (files) => new TextDecoder('windows-1252').decode([...files.values()][0] || new Uint8Array());
    const air = await unzip(await download('openair', p => onProgress(Math.floor(p * 20))), name => /embedded\/.*winpilot.*\.txt$/.test(name));
    const stored = await storage.getAll('airspaces');
    const spaces = selectAirspaces(parseOpenAir(decode(air), OFM_SOURCE), stored.filter(s => s.source === 'swiss'));
    const ofmx = await unzip(await download('ofmx', p => onProgress(20 + Math.floor(p * 65))), name => /embedded\/ofmx_ls(\.ofmx)?$/.test(name));
    onProgress(90);
    const points = parsePoints(new TextDecoder().decode([...ofmx.values()][0] || new Uint8Array()));
    if (!spaces.length || !points.length) throw new Error('The data of open flightmaps is incomplete');
    await storage.replaceAll('airspaces', [...stored.filter(s => s.source !== OFM_SOURCE), ...spaces]);
    await storage.replaceAll('points', points);
    localStorage.setItem('flighttrack_neighbours_date', new Date().toISOString());
    onProgress(100);
    return { spaces: spaces.length, points: points.length };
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
    features: points.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { id: p.id, ident: p.ident, isMandatory: p.isMandatory } }))
});
