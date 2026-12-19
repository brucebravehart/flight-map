// Addresses of the map tiles, and loading them in advance. The service worker stores every tile it loads.

import { toMercator } from './../chartGeometry.js';
import { TERRAIN_MIN_ZOOM, TERRAIN_ZOOM, terrainUrl } from './terrain.js';

const PARALLEL = 6;
// Official charts as map tiles, free to use with the source named
export const OFFICIAL_CHARTS = {
    icao: 'ch.bazl.luftfahrtkarten-icao',
    glider: 'ch.bazl.segelflugkarte'
};
export const getOfficialUrl = (layer) => `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.png`;
// Other maps of swisstopo for the main map, the upper one last
export const SWISS_MAPS = { topo: 'ch.swisstopo.pixelkarte-farbe', aerial: 'ch.swisstopo.swissimage' };
export const getSwissMapUrl = (layer) => getOfficialUrl(layer).replace(/png$/, 'jpeg');
export const fillTemplate = (template) => (z, x, y) => template.replace('{z}', z).replace('{x}', x).replace('{y}', y);

// The map provider puts a build date in the address, tiles are stored without it. The same as in sw.js.
export const getTileKey = (url) => url.replace(/(\/planet)\/[^/]+(?=(?:\/\d+){3}\.)/, '$1');

// width: NM around the points
export function getTiles(points, zoom, width) {
    const tiles = new Map();
    for (const { lng, lat } of points) {
        const dLat = width / 60;
        const dLng = dLat / Math.cos((lat * Math.PI) / 180);
        const [x0, y0] = toMercator([lng - dLng, lat + dLat]).map(v => Math.floor(v * 2 ** zoom));
        const [x1, y1] = toMercator([lng + dLng, lat - dLat]).map(v => Math.floor(v * 2 ** zoom));
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.set(`${x}/${y}`, [x, y]);
    }
    return [...tiles.values()];
}

/**
 * @param {{ way: object[], ends: object[], width: number }} area - Points along the way, and those that need more detail
 * @param {Function|null} base - (z, x, y) => address of the vector map
 * @param {Function[]} charts - The same for the charts
 */
export function getTileUrls({ way, ends, width }, base, charts) {
    const urls = new Set();
    const add = (points, zoom, distance, getUrl) => getTiles(points, zoom, distance).forEach(([x, y]) => urls.add(getUrl(zoom, x, y)));
    for (let zoom = 5; base && zoom <= 14; zoom++) {
        if (zoom <= 11) add(way, zoom, width, base);
        else add(ends, zoom, 1, base);
    }
    for (const chart of charts) {
        for (let zoom = 7; zoom <= 12; zoom++) add(way, zoom, width, chart);
    }
    // Heights for the warnings, and for the shading of the map
    for (let zoom = TERRAIN_MIN_ZOOM; zoom <= TERRAIN_ZOOM; zoom++) add(way, zoom, width, (z, x, y) => terrainUrl(x, y, z));
    return [...urls];
}

// The federal geoportal asks for moderate use
const OFFICIAL_INTERVAL = 150; // ms between two tiles

/**
 * @param {string} keep - Name of the cache for tiles that are stored on purpose. Without it, new tiles replace the oldest ones.
 * @returns {Promise<number>} how many are missing
 */
export async function storeTiles(urls, { isCurrent = () => true, onProgress = () => { }, keep = null } = {}) {
    let nextOfficial = 0;
    const waitForTurn = async (url) => {
        if (!keep || !url.includes('geo.admin.ch')) return;
        const wait = nextOfficial - Date.now();
        nextOfficial = Math.max(nextOfficial, Date.now()) + OFFICIAL_INTERVAL;
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    };
    let shown = 0;
    const total = urls.length;
    let done = 0;
    let failed = 0;
    const work = async () => {
        while (urls.length && isCurrent()) {
            try {
                const url = urls.pop();
                await waitForTurn(url);
                const response = await fetch(url, keep ? { headers: { 'X-Keep': keep } } : {});
                // Outside Switzerland there is no ICAO chart (400, 404), that is not a failure
                if (response.status >= 500 || response.status === 429) failed++;
                await response.arrayBuffer();
            } catch {
                failed++;
            }
            done++;
            const progress = Math.floor((done / total) * 100);
            if (isCurrent() && progress !== shown) onProgress(shown = progress);
        }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
    return failed;
}
