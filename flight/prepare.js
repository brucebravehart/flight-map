// Loads everything for the flight while still on the ground. In flight, nothing has to be downloaded or converted:
// - maps along the route, stored by the service worker
// - terrain for the height and the warnings, ready in memory
// - PDF charts, converted to images
// - the weather

import { getBriefing } from './weather.js';
import { button, createProgressBar, h } from './../ui.js';
import { loadBriefing } from './brief.js';
import { app, emit, events, updateFlight } from './context.js';
import { samplePath } from './nav.js';
import { prepareTerrain, TERRAIN_ZOOM } from './terrain.js';
import { getTiles, getTileUrls, storeTiles } from './tiles.js';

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
    if (change.maps) emit('tasks');
}

// Points to load the surroundings of: the route with the alternate, or the own position
function getArea() {
    if (!app.flight) return null;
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

// Where maps can be stored, the flight should not start without them
export function areMapsMissing() {
    const area = getArea();
    if (!area || !navigator.serviceWorker?.controller) return false;
    return app.flight.stored?.key !== area.key && !(state.key === area.key && state.maps === 'stored');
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
    const current = state = { key: area.key, maps: 'running', progress: null }; // Unknown until the first map arrives
    setState({});
    navigator.storage?.persist?.(); // Asks the browser not to clear the stored maps

    const briefing = getBriefing(flight);
    if (flight.route.length > 1 && navigator.onLine && !(briefing && Date.now() - Date.parse(briefing.loaded) < WEATHER_AGE)) loadBriefing();
    await Promise.all([loadTerrain(), app.map.prepareCharts()]);

    if (!navigator.serviceWorker?.controller) return state === current && setState({ maps: 'impossible' });
    const { stored } = flight;
    const isStored = stored?.key === area.key && Date.now() - Date.parse(stored.time) < MAX_AGE;
    const missing = isStored ? 0 : await storeTiles(getTileUrls(area, app.map.getBaseTileUrl(), app.map.getChartTileUrls(Object.values(flight.phases || {}).some(p => p?.glider))), {
        isCurrent: () => state === current, onProgress: progress => setState({ progress })
    });
    if (state !== current) return; // The route has changed meanwhile
    setState({ maps: missing ? 'incomplete' : 'stored', missing });
    if (!missing && !isStored) updateFlight({ stored: { key: area.key, time: new Date().toISOString() } }, flight);
}

/**
 * Shows what is ready for the flight
 * @param {boolean} starts - Starts loading by itself, otherwise with a button
 */
export function createReadyCard(signal, starts) {
    const card = h('div', { class: 'card ready-card', role: 'status', 'data-place': 'ready' });
    const render = () => {
        const area = getArea();
        const { stored } = app.flight;
        const briefing = getBriefing(app.flight);
        const isCurrent = state.key === area?.key;
        const maps = isCurrent && state.maps !== 'none' ? state.maps : stored && stored.key === area?.key ? 'stored' : 'none';
        const row = (name, value, isOpen) => h('div', { class: 'value-row' }, h('span', {}, name), h('b', { class: isOpen ? '' : 'ok-text' }, value));
        const age = briefing ? Math.round((Date.now() - Date.parse(briefing.loaded)) / 60000) : null;
        const load = (label, className = '') => button(label, { className, iconName: 'download', onClick: () => prepareFlight({ retry: true }) });
        card.replaceChildren(h('h3', {}, 'Ready without a connection'), ...(area ? [
            row('Maps and terrain', {
                none: 'Not loaded', running: `Loading ${state.progress ?? 0} %`, stored: 'Loaded', incomplete: `${state.missing} parts missing`, impossible: 'Only with a connection'
            }[maps], maps !== 'stored'),
            ...(maps === 'running' ? [createProgressBar(state.progress)] : []),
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
