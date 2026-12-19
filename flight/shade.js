// Light and shadow of the mountains on the base map, with the light from the same side as on the ICAO chart.
// Each tile is calculated once from the stored terrain. After that it is a finished picture like any other map tile, so
// drawing the map doesn't calculate anything.

import { TERRAIN_ZOOM, TERRAIN_MIN_ZOOM, terrainUrl } from './terrain.js';

export const SHADE_ID = 'shade';
const waiting = new Map(); // id -> { resolve, reject }
let worker = null;
let count = 0;

function bake(z, x, y) {
    if (!worker) {
        worker = new Worker(new URL('./shadeWorker.js', import.meta.url));
        worker.onmessage = ({ data: { id, image, error } }) => {
            const { resolve, reject } = waiting.get(id);
            waiting.delete(id);
            if (image) resolve(image);
            else reject(new Error(error));
        };
        worker.onerror = (err) => {
            console.error('The shading does not work:', err.message);
            waiting.forEach(({ reject }) => reject(new Error('No shading')));
            waiting.clear();
        };
    }
    return new Promise((resolve, reject) => {
        const id = ++count;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ id, url: terrainUrl(x, y, z), z, y });
    });
}

/**
 * Adds the shading above the areas of the base map, and below its water, roads and names
 * @returns {boolean} false if this browser can't do it, the map then stays flat
 */
export function addShade(map) {
    if (!globalThis.Worker || !globalThis.OffscreenCanvas) return false;
    maplibregl.addProtocol(SHADE_ID, async ({ url }) => ({ data: await bake(...url.split('//')[1].split('/').map(Number)) }));
    map.addSource(SHADE_ID, { type: 'raster', tiles: [`${SHADE_ID}://{z}/{x}/{y}`], tileSize: 256, minzoom: TERRAIN_MIN_ZOOM, maxzoom: TERRAIN_ZOOM });
    const before = map.getStyle().layers.find(l => l.type === 'line')?.id;
    map.addLayer({ id: SHADE_ID, type: 'raster', source: SHADE_ID, paint: { 'raster-fade-duration': 0 } }, before);
    return true;
}
