// Terrain elevation from the public "Terrain Tiles" on AWS (height coded in the color of PNG tiles)

import { toMercator } from './../chartGeometry.js';
import { destination, FEET, samplePath } from './nav.js';

const URL_BASE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const TERRAIN_ZOOM = 10; // About 100 m per pixel in the Alps
const SIZE = 256;
const MAX_TILES = 60;
const tiles = new Map(); // "x/y" -> Promise of the pixels, null if not available

export const terrainUrl = (x, y) => `${URL_BASE}/${TERRAIN_ZOOM}/${x}/${y}.png`;

function getTile(x, y) {
    const key = `${x}/${y}`;
    if (!tiles.has(key)) {
        if (tiles.size >= MAX_TILES) tiles.delete(tiles.keys().next().value);
        const tile = loadTile(x, y);
        tile.then(pixels => { if (!pixels) tiles.delete(key); }); // Try again next time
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
        return context.getImageData(0, 0, SIZE, SIZE).data;
    } catch {
        return null;
    }
}

/**
 * @returns {Promise<number|null>} Elevation in feet, null if unknown
 */
export async function getElevation({ lng, lat }) {
    const [x, y] = toMercator([lng, lat]).map(v => v * 2 ** TERRAIN_ZOOM);
    const pixels = await getTile(Math.floor(x), Math.floor(y));
    if (!pixels) return null;
    const i = (Math.floor((y % 1) * SIZE) * SIZE + Math.floor((x % 1) * SIZE)) * 4;
    return (pixels[i] * 256 + pixels[i + 1] + pixels[i + 2] / 256 - 32768) * FEET;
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
