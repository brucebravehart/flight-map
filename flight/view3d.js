// View from behind the aircraft with real terrain, the route as a row of gates, obstacles and airspaces nearby.
// Drawing it needs much more power than the flat map, so it only runs when the pilot switches it on.

import { app } from './context.js';
import { bearing, destination, distance, FEET, normalize, samplePath } from './nav.js';
import { loadObstacles } from './obstacles.js';
import { getElevation } from './terrain.js';

const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const GATES = 14; // Ahead of the aircraft
const GATE_STEP = 0.7; // NM
const RANGE = 6; // NM, for obstacles
const PITCH = 68;
const LAYERS = ['view3d-gates', 'view3d-obstacles', 'view3d-aircraft'];
let isOn = false;
let lastBuilt = null;
let isBuilding = false;

export const is3d = () => isOn;

export async function set3d(wanted) {
    const { map } = app.map;
    if (wanted === isOn || !app.map.isReady) return;
    isOn = wanted;
    if (isOn) {
        if (!map.getSource('view3d-terrain')) {
            map.addSource('view3d-terrain', { type: 'raster-dem', tiles: [TERRAIN], encoding: 'terrarium', tileSize: 256, maxzoom: 11 });
            map.addSource('view3d', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
            const layer = (id, kind, color, opacity) => map.addLayer({
                id, type: 'fill-extrusion', source: 'view3d', filter: ['==', ['get', 'kind'], kind],
                paint: { 'fill-extrusion-color': color, 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-opacity': opacity }
            });
            layer(LAYERS[0], 'gate', '#c2187a', 0.55);
            layer(LAYERS[1], 'obstacle', '#d02818', 0.9);
            layer(LAYERS[2], 'aircraft', '#f2f5f7', 1);
        }
        LAYERS.forEach(id => map.setLayoutProperty(id, 'visibility', 'visible'));
        map.setTerrain({ source: 'view3d-terrain', exaggeration: 1 });
        loadObstacles().catch(() => { });
        lastBuilt = null;
        app.map.set3d(true);
        await update3d();
    } else {
        map.setTerrain(null);
        LAYERS.forEach(id => map.setLayoutProperty(id, 'visibility', 'none'));
        app.map.set3d(false);
    }
}

// Rectangle of the given size in NM across and along a direction
function box(center, direction, across, along) {
    const at = (a, b) => {
        const side = destination(center, direction + 90, a);
        const p = destination(side, direction, b);
        return [p.lng, p.lat];
    };
    return [at(-across, -along), at(across, -along), at(across, along), at(-across, along), at(-across, -along)];
}

const solid = (ring, kind, base, top) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { kind, base: Math.max(0, base), top: Math.max(0, top) } });

// A frame to fly through: two posts and two bars, at the planned altitude. Heights are above the ground there.
async function createGate(position, direction, altitude) {
    const ground = await getElevation(position);
    if (ground === null) return [];
    const [half, height] = [0.09, 350];
    const low = (altitude - height / 2 - ground) / FEET;
    const high = (altitude + height / 2 - ground) / FEET;
    if (high < 20) return [];
    const bar = 12;
    const post = (side) => solid(box(destination(position, direction + 90, side * half), direction, 0.006, 0.004), 'gate', low, high);
    return [post(-1), post(1), solid(box(position, direction, half, 0.004), 'gate', low, low + bar), solid(box(position, direction, half, 0.004), 'gate', high - bar, high)];
}

function getPathAhead(fix) {
    const { route, direct, activeLeg } = app.active || app.flight || { route: [] };
    const target = direct ? direct.to : route[activeLeg];
    if (!target) return [];
    return [fix, target, ...(direct ? [] : route.slice(activeLeg + 1))];
}

/**
 * Follows the aircraft. Called with every position while the view is on.
 */
export async function update3d() {
    if (!isOn || document.hidden) return;
    const { map } = app.map;
    const { fix, track } = app.gps || {};
    if (!fix) return;
    const direction = track ?? lastBuilt?.direction ?? 0;
    const altitude = fix.altitude === null ? null : fix.altitude * FEET;
    const speed = fix.speed || 0;
    // Far enough back to see the aircraft, and looking ahead
    const ahead = destination(fix, direction, 0.35);
    map.easeTo({ center: [ahead.lng, ahead.lat], bearing: direction, pitch: PITCH, zoom: 13.2, duration: speed > 5 ? 900 : 0, easing: t => t });
    if (isBuilding) return;
    isBuilding = true;
    try {
        const features = [];
        const planned = (app.active || app.flight)?.altitude;
        const way = planned ? getPathAhead(fix) : [];
        if (way.length > 1) {
            const gates = samplePath(way, GATE_STEP).filter(p => p.d > 0.4).slice(0, GATES);
            features.push(...(await Promise.all(gates.map(p => createGate(p, p.direction, planned)))).flat());
        }
        const { obstacles } = await loadObstacles().catch(() => ({ obstacles: [] }));
        for (const [kind, height, , line] of obstacles) {
            const [lng, lat] = line[0];
            if (Math.abs(lat - fix.lat) > RANGE / 60 || Math.abs(lng - fix.lng) > RANGE / 40) continue;
            line.forEach((p, i) => {
                const position = { lng: p[0], lat: p[1] };
                features.push(solid(box(position, 0, 0.004, 0.004), 'obstacle', 0, height / FEET));
                const next = line[i + 1];
                if (!next) return;
                const end = { lng: next[0], lat: next[1] };
                const middle = { lng: (p[0] + next[0]) / 2, lat: (p[1] + next[1]) / 2 };
                features.push(solid(box(middle, bearing(position, end), 0.0015, distance(position, end) / 2), 'obstacle', Math.max(0, height / FEET - 6), height / FEET));
            });
            if (kind === 'line' && features.length > 1500) break;
        }
        const ground = await getElevation(fix);
        if (altitude !== null && ground !== null) {
            const height = Math.max(3, (altitude - ground) / FEET);
            features.push(solid(box(fix, direction, 0.004, 0.022), 'aircraft', height, height + 8), solid(box(destination(fix, direction, 0.004), direction, 0.026, 0.004), 'aircraft', height + 2, height + 6),
                solid(box(destination(fix, normalize(direction + 180), 0.02), direction, 0.01, 0.003), 'aircraft', height + 4, height + 8));
        }
        lastBuilt = { direction };
        map.getSource('view3d')?.setData({ type: 'FeatureCollection', features });
    } finally {
        isBuilding = false;
    }
}
