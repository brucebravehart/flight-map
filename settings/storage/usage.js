// How much space everything takes. Browsers only tell the total of all apps on the same address, so this adds up the records
// and samples the map tiles. The numbers are close, but not exact.

import { getAreaCache, getAreas } from './../../flight/areas.js';

const SAMPLE = 40; // Tiles that are measured for each kind of map
export const SEEN_CACHES = ['flight-tracker-tiles', 'flight-tracker-charts'];

// Data of the pilot
export const OWN_DATA = [
    { name: 'Charts', text: 'Your PDF charts with their positions on the map', stores: ['pdf_charts', 'chart_images', 'chart_facts', 'chart_configs', 'chart_marks'], count: 'pdf_charts', backup: 'Only the positions and your drawings are in the backup', href: '../documents/' },
    { name: 'Photos', text: 'Delete them in the debriefing of the flight.', stores: ['photos'], count: 'photos', backup: 'Not in the backup' },
    { name: 'Documents', text: 'Licence, medical and papers of the aircraft. Delete them in Preflight.', stores: ['papers'], count: 'papers', backup: 'Not in the backup' },
    { name: 'Flights and logbook', text: 'Plans, recorded tracks, handwriting, logbook entries and endorsements', stores: ['flights', 'tracks', 'ink', 'logbook', 'endorsements'], count: 'flights', backup: 'In the backup' },
    { name: 'Aircraft, routes, people and places', text: 'Also your notes about airfields', stores: ['aircraft', 'routes', 'passengers', 'own_points', 'field_notes'], backup: 'In the backup' },
    { name: 'NOTAM and DABS', text: 'What you added for your flights', stores: ['notices'], count: 'notices', backup: 'Not in the backup' }
];

/**
 * @returns {number} bytes of a record, about
 */
export function measure(value) {
    if (value === null || value === undefined) return 1;
    if (typeof value === 'string') return value.length + 2;
    if (typeof value !== 'object') return 8;
    if (value instanceof Blob) return value.size;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;
    if (Array.isArray(value)) return value.reduce((sum, v) => sum + measure(v), 0);
    return Object.entries(value).reduce((sum, [key, v]) => sum + key.length + 2 + measure(v), 0);
}

export function formatSize(bytes) {
    if (bytes < 1e6) return `${Math.ceil(bytes / 1000)} kB`;
    const [value, unit] = bytes < 1e9 ? [bytes / 1e6, 'MB'] : [bytes / 1e9, 'GB'];
    return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

const KINDS = [
    ['ICAO chart', /luftfahrtkarten-icao/], ['Glider chart', /segelflugkarte/], ['Topographic map', /pixelkarte/], ['Aerial photo', /swissimage/],
    ['Terrain', /elevation-tiles/], ['Base map', /./]
];
export const getKind = (url) => KINDS.find(([, pattern]) => pattern.test(url))[0];

const getSize = async (cache, request) => (await (await cache.match(request))?.blob())?.size ?? 0;
const add = (list) => list.reduce((a, b) => a + b, 0);

/**
 * @returns {Promise<Map<string, number>>} bytes of each kind of map
 */
export async function measureTiles(name) {
    const sizes = new Map();
    if (!await globalThis.caches?.has(name)) return sizes;
    const cache = await caches.open(name);
    const kinds = new Map();
    for (const request of await cache.keys()) {
        const kind = getKind(request.url);
        if (!kinds.has(kind)) kinds.set(kind, []);
        kinds.get(kind).push(request);
    }
    for (const [kind, requests] of kinds) {
        const count = Math.min(SAMPLE, requests.length);
        const sample = Array.from({ length: count }, (_, i) => requests[Math.floor((i * requests.length) / count)]);
        sizes.set(kind, (add(await Promise.all(sample.map(r => getSize(cache, r)))) / count) * requests.length);
    }
    return sizes;
}

async function measureApp() {
    const names = (await globalThis.caches?.keys() || []).filter(name => /^flight-tracker-(map|[\d.]+)$/.test(name));
    let bytes = 0;
    for (const name of names) {
        const cache = await caches.open(name);
        bytes += add(await Promise.all((await cache.keys()).map(r => getSize(cache, r))));
    }
    return bytes;
}

/**
 * @returns {Promise<object>} { total, stores: { name: { count, bytes } }, seen: [[kind, bytes]], areas: { id: bytes }, app, free, isPersistent }
 */
export async function measureAll(storage, storeNames) {
    const stores = {};
    // One after the other, tracks and airfields together need a lot of memory
    for (const name of storeNames) {
        const records = await storage.getAll(name);
        stores[name] = { count: records.length, bytes: measure(records) };
    }
    const areas = {};
    for (const { id } of getAreas()) areas[id] = add([...(await measureTiles(getAreaCache(id))).values()]);
    const seen = (await Promise.all(SEEN_CACHES.map(measureTiles))).flatMap(sizes => [...sizes]).sort((a, b) => b[1] - a[1]);
    const app = await measureApp();
    const estimate = await navigator.storage?.estimate?.().catch(() => null);
    const isPersistent = await navigator.storage?.persisted?.().catch(() => false) || false;
    const total = add(Object.values(stores).map(s => s.bytes)) + add(Object.values(areas)) + add(seen.map(([, bytes]) => bytes)) + app;
    return { total, stores, seen, areas, app, free: estimate?.quota ? Math.max(0, estimate.quota - estimate.usage) : null, isPersistent };
}
