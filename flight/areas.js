// Maps that the pilot stores on purpose, for example around an airfield. Each area has its own cache, so browsing the map
// never pushes it out. The official charts are only offered around airfields: their terms of use ask for moderate use.

import { fillTemplate, getOfficialUrl, getSwissMapUrl, getTileKey, getTileUrls, OFFICIAL_CHARTS, storeTiles, SWISS_MAPS } from './tiles.js';

const KEY = 'flighttrack_areas';
const HOME_KEY = 'flighttrack_home';
const CACHE_PREFIX = 'flight-tracker-area-'; // Also in sw.js
const MAP_INDEX = 'https://tiles.openfreemap.org/planet';
export const DEFAULT_RADIUS = 20; // NM

// bytes: average of a tile in Switzerland, measured in December 2026
export const AREA_CHARTS = {
    icao: { name: 'ICAO chart', url: getOfficialUrl(OFFICIAL_CHARTS.icao), bytes: 94000 },
    glider: { name: 'Glider chart', url: getOfficialUrl(OFFICIAL_CHARTS.glider), bytes: 90000 },
    topo: { name: 'Topographic map', url: getSwissMapUrl(SWISS_MAPS.topo), bytes: 23000 }
};
const BASE_BYTES = 110000;
const TERRAIN_BYTES = 147000;

// Base map and terrain of the whole country
export const SWITZERLAND = { id: 'switzerland', name: 'Switzerland', radius: 8, charts: [] };
const COUNTRY = { west: 5.95, east: 10.5, south: 45.8, north: 47.8, step: 0.25 };

function getPoints(area) {
    if (area.id !== SWITZERLAND.id) return [area];
    const points = [];
    for (let lng = COUNTRY.west; lng <= COUNTRY.east; lng += COUNTRY.step) {
        for (let lat = COUNTRY.south; lat <= COUNTRY.north; lat += COUNTRY.step / 2) points.push({ lng, lat });
    }
    return points;
}

function listUrls(area, base) {
    const way = getPoints(area);
    return getTileUrls({ way, ends: area.id === SWITZERLAND.id ? [] : way, width: area.radius }, fillTemplate(base), area.charts.map(id => fillTemplate(AREA_CHARTS[id].url)));
}

/**
 * @returns {number} bytes, about. Counts the tiles without loading anything.
 */
export function estimateArea(area) {
    const charts = Object.values(AREA_CHARTS).map(({ url, bytes }) => [url.split('{')[0], bytes]);
    return listUrls(area, 'base/{z}/{x}/{y}').reduce((sum, url) => sum + (url.startsWith('base/') ? BASE_BYTES
        : charts.find(([start]) => url.startsWith(start))?.[1] ?? TERRAIN_BYTES), 0);
}

export const getAreas = () => JSON.parse(localStorage.getItem(KEY) || '[]');
export const getAreaCache = (id) => CACHE_PREFIX + id;
const save = (area) => localStorage.setItem(KEY, JSON.stringify([...getAreas().filter(a => a.id !== area.id), area].sort((a, b) => a.name.localeCompare(b.name))));

/**
 * Loads the maps of an area. What is already there is only loaded again with isUpdate.
 * @param {object} area - { id, name, lng, lat, radius (NM), charts: keys of AREA_CHARTS }
 * @param {object} settings - Also isCurrent and onProgress of storeTiles()
 * @returns {Promise<number>} how many parts are missing
 */
export async function storeArea(area, { isUpdate = false, ...settings } = {}) {
    const response = await fetch(MAP_INDEX);
    if (!response.ok) throw new Error(`Map index: ${response.status}`);
    const { tiles } = await response.json();
    const keep = getAreaCache(area.id);
    // Listed from the beginning, so a download that is interrupted can be continued or deleted
    save({ ...area, stored: getAreas().find(a => a.id === area.id)?.stored || null, isComplete: false });
    const there = new Set(isUpdate ? [] : (await (await caches.open(keep)).keys()).map(r => r.url));
    const missing = await storeTiles(listUrls(area, tiles[0]).filter(url => !there.has(getTileKey(url))), { ...settings, keep });
    if (!missing && (settings.isCurrent?.() ?? true)) save({ ...area, stored: new Date().toISOString(), isComplete: true });
    return missing;
}

export async function removeArea(id) {
    await caches.delete(getAreaCache(id));
    localStorage.setItem(KEY, JSON.stringify(getAreas().filter(a => a.id !== id)));
    forgetHome(home => home.ident === id);
}

// The setup then shows that the maps of the home airfield are missing
export function forgetHome(isGone) {
    const home = JSON.parse(localStorage.getItem(HOME_KEY) || 'null');
    if (!home?.stored || !isGone(home)) return;
    delete home.stored;
    localStorage.setItem(HOME_KEY, JSON.stringify(home));
}
