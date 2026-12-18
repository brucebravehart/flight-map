// Loads everything for the flight while still on the ground. In flight, nothing has to be downloaded or converted:
// - maps along the route, stored by the service worker
// - terrain for the height and the warnings, ready in memory
// - PDF charts, converted to images
// - the weather

import { toMercator } from './../chartGeometry.js';
import { button, h } from './../ui.js';
import { loadBriefing } from './brief.js';
import { app, events, updateFlight } from './context.js';
import { samplePath } from './nav.js';
import { prepareTerrain, TERRAIN_ZOOM, terrainUrl } from './terrain.js';

const PARALLEL = 6;
const WIDTH = 8; // NM on both sides of the route
const LOCAL_WIDTH = 15; // NM around the airfield without a route
const MAX_AGE = 7 * 86400000; // Then the stored charts are refreshed
const WEATHER_AGE = 1800000;

const changes = new EventTarget();
// maps: 'none' | 'running' | 'stored' | 'incomplete' | 'impossible'
let state = { key: null, maps: 'none' };

function setState(change) {
    Object.assign(state, change);
    changes.dispatchEvent(new Event('change'));
}

// Points to load the surroundings of: the route with the alternate, or the own position
function getArea() {
    const { route, alternate } = app.flight;
    const fix = app.gps?.fix;
    const points = route.length ? [...route, ...(alternate ? [alternate] : [])] : fix ? [fix] : [];
    if (!points.length) return null;
    // The own position is rounded, so taxiing doesn't change the area
    const key = JSON.stringify(points.map(p => (route.length ? [p.lng, p.lat] : [p.lng.toFixed(1), p.lat.toFixed(1)])));
    const way = samplePath(points, 2);
    const isLocal = way.length < 2 || way.at(-1).d < 5;
    return { key, way: way.length ? way : points, ends: points, width: isLocal ? LOCAL_WIDTH : WIDTH };
}

function getTiles(points, zoom, width) {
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

function getUrls({ way, ends, width }) {
    const urls = new Set();
    const add = (points, zoom, distance, getUrl) => getTiles(points, zoom, distance).forEach(([x, y]) => urls.add(getUrl(zoom, x, y)));
    const base = app.map.getBaseTileUrl();
    for (let zoom = 5; base && zoom <= 14; zoom++) {
        if (zoom <= 11) add(way, zoom, width, base);
        else add(ends, zoom, 1, base);
    }
    for (const chart of app.map.getChartTileUrls()) {
        for (let zoom = 7; zoom <= 12; zoom++) add(way, zoom, width, chart);
    }
    add(way, TERRAIN_ZOOM, width, (zoom, x, y) => terrainUrl(x, y));
    return [...urls];
}

// Also after a restart in the air, where the stored tiles only have to be read again
export async function loadTerrain() {
    const area = getArea();
    return area ? prepareTerrain(getTiles(area.way, TERRAIN_ZOOM, area.width)) : true;
}

/**
 * Starts loading what is missing. Can be called at any time, the same area is only loaded once.
 */
export async function prepareFlight({ retry = false } = {}) {
    const { flight } = app;
    const area = getArea();
    if (!area || flight.status !== 'planned') return;
    if (state.key === area.key && state.maps !== 'none' && !(retry && state.maps === 'incomplete')) return;
    const current = state = { key: area.key, maps: 'running', progress: 0 };
    setState({});
    navigator.storage?.persist?.(); // Asks the browser not to clear the stored maps

    const { briefing } = flight;
    if (flight.route.length > 1 && navigator.onLine && !(briefing && Date.now() - Date.parse(briefing.loaded) < WEATHER_AGE)) loadBriefing();
    await Promise.all([loadTerrain(), app.map.prepareCharts()]);

    if (!navigator.serviceWorker?.controller) return state === current && setState({ maps: 'impossible' });
    const { stored } = app.flight;
    const isStored = stored?.key === area.key && Date.now() - Date.parse(stored.time) < MAX_AGE;
    const missing = isStored ? 0 : await storeTiles(getUrls(area), current);
    if (state !== current) return; // The route has changed meanwhile
    setState({ maps: missing ? 'incomplete' : 'stored', missing });
    if (!missing && !isStored && app.flight === flight) updateFlight({ stored: { key: area.key, time: new Date().toISOString() } });
}

async function storeTiles(urls, current) {
    const total = urls.length;
    let done = 0;
    let failed = 0;
    const work = async () => {
        while (urls.length && state === current) {
            try {
                const response = await fetch(urls.pop());
                // Outside Switzerland there is no ICAO chart (400, 404), that is not a failure
                if (response.status >= 500 || response.status === 429) failed++;
                await response.arrayBuffer();
            } catch {
                failed++;
            }
            done++;
            const progress = Math.floor((done / total) * 100);
            if (state === current && progress !== current.progress) setState({ progress });
        }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
    return failed;
}

/**
 * Shows what is ready for the flight
 * @param {boolean} starts - Starts loading by itself, otherwise with a button
 */
export function createReadyCard(signal, starts) {
    const card = h('div', { class: 'card ready-card', role: 'status' });
    const render = () => {
        const area = getArea();
        const { briefing, stored } = app.flight;
        const isCurrent = state.key === area?.key;
        const maps = isCurrent && state.maps !== 'none' ? state.maps : stored && stored.key === area?.key ? 'stored' : 'none';
        const row = (name, value, isOpen) => h('div', { class: 'value-row' }, h('span', {}, name), h('b', { class: isOpen ? '' : 'ok-text' }, value));
        const age = briefing ? Math.round((Date.now() - Date.parse(briefing.loaded)) / 60000) : null;
        const load = (label, className = '') => button(label, { className, iconName: 'download', onClick: () => prepareFlight({ retry: true }) });
        card.replaceChildren(h('h3', {}, 'Ready without a connection'), ...(area ? [
            row('Maps and terrain', {
                none: 'Not loaded', running: `Loading ${state.progress} %`, stored: 'Loaded', incomplete: `${state.missing} parts missing`, impossible: 'Only with a connection'
            }[maps], maps !== 'stored'),
            ...(app.flight.route.length > 1 ? [row('Weather', age === null ? 'Not loaded' : age < 2 ? 'Loaded just now' : `${age < 120 ? `${age} min` : `${Math.round(age / 60)} hours`} old`, age === null || age > 180)] : []),
            ...(maps === 'impossible' ? [h('p', { class: 'small secondary-text' }, 'This browser can\'t store maps. Install the app on the home screen.')] : []),
            ...(maps === 'incomplete' ? [load('Try again')] : []),
            ...(maps === 'none' && !starts ? [load('Load now')] : [])
        ] : [h('p', { class: 'secondary-text' }, 'Plan a route, then its maps are loaded.')]));
    };
    const refresh = () => {
        render();
        if (starts) prepareFlight();
    };
    changes.addEventListener('change', render, { signal });
    events.addEventListener('flight', refresh, { signal });
    refresh();
    return card;
}
