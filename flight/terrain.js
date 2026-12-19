// Terrain elevation from the public "Terrain Tiles" on AWS (height coded in the color of PNG tiles)

import { toMercator } from './../chartGeometry.js';
import { destination, FEET, samplePath } from './nav.js';

const URL_BASE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const TERRAIN_ZOOM = 10; // About 100 m per pixel in the Alps
export const TERRAIN_MIN_ZOOM = 7; // Only for the shading of the map
const SIZE = 256;
const MAX_TILES = 150; // 128 kB each, enough for the surroundings of a long route
const tiles = new Map(); // "x/y" -> Promise of the heights in feet, null if not available

export const terrainUrl = (x, y, zoom = TERRAIN_ZOOM) => `${URL_BASE}/${zoom}/${x}/${y}.png`;

function getTile(x, y) {
    const key = `${x}/${y}`;
    if (!tiles.has(key)) {
        if (tiles.size >= MAX_TILES) tiles.delete(tiles.keys().next().value);
        const tile = loadTile(x, y);
        tile.then(heights => { if (!heights) tiles.delete(key); }); // Try again next time
        tiles.set(key, tile);
    }
    return tiles.get(key);
}

async function loadTile(x, y) {
    try {
        const response = await fetch(terrainUrl(x, y));
        if (!response.ok) return null;
        // The colors are numbers, so nothing may correct them
        const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = SIZE;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, SIZE, SIZE).data;
        const heights = new Int16Array(SIZE * SIZE);
        for (let i = 0, k = 0; i < heights.length; i++, k += 4) {
            heights[i] = Math.round((pixels[k] * 256 + pixels[k + 1] + pixels[k + 2] / 256 - 32768) * FEET);
        }
        return heights;
    } catch {
        return null;
    }
}

/**
 * @returns {Promise<number|null>} Elevation in feet, null if unknown
 */
export async function getElevation({ lng, lat }) {
    const [x, y] = toMercator([lng, lat]).map(v => v * 2 ** TERRAIN_ZOOM);
    const heights = await getTile(Math.floor(x), Math.floor(y));
    return heights ? heights[Math.floor((y % 1) * SIZE) * SIZE + Math.floor((x % 1) * SIZE)] : null;
}

// Reads tiles [[x, y], ...] into memory, so nothing has to be decoded in flight
export async function prepareTerrain(list) {
    for (const [x, y] of list.slice(0, MAX_TILES)) await getTile(x, y);
}

/**
 * Highest ground in a corridor along the route
 * @returns {Promise<Array>} Samples of the route with "ground" in feet, null where unknown
 */
export async function getProfile(route, { step = 0.25, halfWidth = 0.5 } = {}) {
    const samples = samplePath(route, step);
    const offsets = [-1, -0.5, 0, 0.5, 1].map(f => f * halfWidth);
    return Promise.all(samples.map(async (sample) => {
        const heights = await Promise.all(offsets.map(o => getElevation(destination(sample, sample.direction + 90, o))));
        const known = heights.filter(height => height !== null);
        return { ...sample, ground: known.length ? Math.max(...known) : null };
    }));
}
