// A small map that shows for which areas maps are stored. It looks at the tiles that are really there, so a download that
// was stopped halfway shows as a part.

import { getAreaCache, getAreas, SWITZERLAND } from './../../flight/areas.js';
import { TERRAIN_ZOOM } from './../../flight/terrain.js';
import { getTiles } from './../../flight/tiles.js';
import { fromMercator } from './../../chartGeometry.js';
import { h } from './../../ui.js';
import { getKind, SEEN_CACHES } from './usage.js';

// The most detailed zoom that is stored for a whole area
const ZOOM = 11;
const getZoom = (kind) => (kind === 'Terrain' ? TERRAIN_ZOOM : ZOOM);
const COUNTRY = [[5.9, 45.75], [10.55, 47.85]];
const COLORS = { stored: '#0b7a43', seen: '#3565b5', plan: '#c2187a' };
const FONT = ['Noto Sans Bold'];
const KINDS = ['Base map', 'ICAO chart', 'Glider chart', 'Topographic map', 'Aerial photo', 'Terrain'];

/**
 * @returns {Map<string, Set<string>>} 'x/y' of the stored tiles for each kind of map
 */
export function listTiles(urls, found = new Map()) {
    for (const url of urls) {
        const [, z, x, y] = url.match(/\/(\d+)\/(\d+)\/(\d+)\.\w+$/) || [];
        const kind = getKind(url);
        if (Number(z) !== getZoom(kind)) continue;
        if (!found.has(kind)) found.set(kind, new Set());
        found.get(kind).add(`${x}/${y}`);
    }
    return found;
}

/**
 * @param {Set<string>} tiles - 'x/y'
 * @returns {object[]} GeoJSON: one surface for each row of tiles, and the border around all of them
 */
export function toShapes(tiles, zoom, properties = {}) {
    const at = (x, y) => fromMercator([x / 2 ** zoom, y / 2 ** zoom]);
    const rows = new Map();
    const border = [];
    for (const key of tiles) {
        const [x, y] = key.split('/').map(Number);
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y).push(x);
        for (const [dx, dy, from, to] of [[0, -1, [0, 0], [1, 0]], [0, 1, [0, 1], [1, 1]], [-1, 0, [0, 0], [0, 1]], [1, 0, [1, 0], [1, 1]]]) {
            if (!tiles.has(`${x + dx}/${y + dy}`)) border.push([from, to].map(([a, b]) => at(x + a, y + b)));
        }
    }
    const surfaces = [];
    for (const [y, columns] of rows) {
        columns.sort((a, b) => a - b);
        for (let i = 0; i < columns.length; i++) {
            const start = columns[i];
            while (columns[i + 1] === columns[i] + 1) i++;
            const end = columns[i] + 1;
            surfaces.push([[at(start, y), at(end, y), at(end, y + 1), at(start, y + 1), at(start, y)]]);
        }
    }
    return [['MultiPolygon', surfaces], ['MultiLineString', border]].filter(([, list]) => list.length)
        .map(([type, coordinates]) => ({ type: 'Feature', geometry: { type, coordinates }, properties }));
}

const readCache = async (name, found) => (await globalThis.caches?.has(name) ? listTiles((await (await caches.open(name)).keys()).map(r => r.url), found) : found);

/**
 * Fills the card with the map
 * @returns {object} refresh() after something was stored or deleted, setPlan(area|null) for a download that is being chosen, show(area)
 */
export function createCoverage(card) {
    if (!globalThis.maplibregl) {
        card.hidden = true; // The page also works without it
        return { refresh() { }, setPlan() { }, show() { } };
    }
    let kind = 'Base map';
    let stored = new Map();
    let seen = new Map();
    let plan = null;
    let hasFitted = false;
    const choices = h('div', { class: 'button-row', role: 'group', 'aria-label': 'Kind of map' });
    const container = h('div', { class: 'coverage-map' });
    const note = h('p', { class: 'secondary-text', role: 'status' });
    const key = (name, text) => h('li', {}, h('i', { class: `swatch ${name}` }), h('span', {}, text));
    card.replaceChildren(h('h2', {}, 'Where you have maps'), choices, container, note,
        h('ul', { class: 'legend' }, key('stored', 'Downloaded, stays until you delete it'), key('seen', 'From flights and browsing, replaced over time'), key('plan', 'Chosen for the next download')));

    const map = new maplibregl.Map({
        container, style: 'https://tiles.openfreemap.org/styles/bright', bounds: COUNTRY, fitBoundsOptions: { padding: 10 },
        maxZoom: 10, minZoom: 4, // Closer tiles would only be loaded for this overview
        dragRotate: false, touchPitch: false, pitchWithRotate: false, fadeDuration: 0, pixelRatio: Math.min(window.devicePixelRatio, 2),
        cooperativeGestures: true, // One finger scrolls the page
        attributionControl: false // The credits are in the settings
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const empty = { type: 'FeatureCollection', features: [] };
    const isReady = new Promise(resolve => map.once('style.load', () => {
        for (const name of ['seen', 'stored', 'plan']) {
            map.addSource(name, { type: 'geojson', data: empty });
            if (name !== 'plan') {
                map.addLayer({ id: name, type: 'fill', source: name, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': COLORS[name], 'fill-opacity': name === 'stored' ? 0.4 : 0.22, 'fill-antialias': false } });
            }
            map.addLayer({
                id: `${name}-border`, type: 'line', source: name, filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'square' },
                paint: { 'line-color': COLORS[name], 'line-width': name === 'seen' ? 1 : 2.5, ...(name === 'plan' ? { 'line-dasharray': [1.5, 2] } : {}) }
            });
        }
        map.addSource('names', { type: 'geojson', data: empty });
        map.addLayer({
            id: 'names', type: 'symbol', source: 'names', layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 15, 'text-allow-overlap': true },
            paint: { 'text-color': '#0b1015', 'text-halo-color': '#ffffff', 'text-halo-width': 2 }
        });
        resolve();
    }));
    const set = (name, features) => isReady.then(() => map.getSource(name).setData({ type: 'FeatureCollection', features }));

    function draw() {
        const zoom = getZoom(kind);
        const [own, other] = [stored, seen].map(tiles => tiles.get(kind) || new Set());
        set('stored', toShapes(own, zoom));
        set('seen', toShapes(new Set([...other].filter(tile => !own.has(tile))), zoom));
        set('names', getAreas().filter(a => a.id !== SWITZERLAND.id).map(a => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [a.lng, a.lat] }, properties: { name: a.id } })));
        note.textContent = own.size || other.size ? '' : `${kind}: nothing is stored yet.`;
        note.hidden = !note.textContent;
        const kinds = KINDS.filter(k => k === 'Base map' || stored.get(k)?.size || seen.get(k)?.size);
        choices.hidden = kinds.length < 2;
        choices.replaceChildren(...kinds.map(k => h('button', { type: 'button', class: 'btn', 'aria-pressed': String(k === kind), onclick: () => { kind = k; draw(); } }, k)));
    }

    function show(area) {
        if (area.id === SWITZERLAND.id) return map.fitBounds(COUNTRY, { padding: 10, animate: false });
        // Whole tiles are loaded, that is more than the circle around the airfield
        const bounds = new maplibregl.LngLatBounds();
        for (const [x, y] of getTiles([area], ZOOM, area.radius)) for (const i of [0, 1]) bounds.extend(fromMercator([(x + i) / 2 ** ZOOM, (y + i) / 2 ** ZOOM]));
        map.fitBounds(bounds, { padding: 30, animate: false });
    }

    return {
        async refresh() {
            stored = new Map();
            for (const { id } of getAreas()) await readCache(getAreaCache(id), stored);
            seen = new Map();
            for (const name of SEEN_CACHES) await readCache(name, seen);
            if (!KINDS.some(k => k === kind && (stored.get(k)?.size || seen.get(k)?.size))) kind = 'Base map';
            draw();
            // Areas outside Switzerland have to be in view too
            const areas = getAreas().filter(a => a.id !== SWITZERLAND.id);
            if (hasFitted || !areas.length) return;
            hasFitted = true;
            const bounds = new maplibregl.LngLatBounds(...COUNTRY);
            areas.forEach(a => bounds.extend([a.lng, a.lat]));
            map.fitBounds(bounds, { padding: 10, animate: false });
        },
        setPlan(area) {
            const isSame = plan?.id === area?.id && plan?.radius === area?.radius;
            plan = area;
            set('plan', area ? toShapes(new Set(getTiles([area], ZOOM, area.radius).map(t => t.join('/'))), ZOOM) : []);
            if (area && !isSame) show(area);
        },
        show(area) {
            show(area);
            card.scrollIntoView({ block: 'start' });
        }
    };
}
