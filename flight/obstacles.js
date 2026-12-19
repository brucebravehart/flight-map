// Power lines, cables, masts, cranes and wind turbines of Switzerland, 60 m or higher. The file comes from the
// obstacle data of the Federal Office of Civil Aviation, see tools/build_obstacles.py. It is part of the app.

import { distance, FEET, samplePath } from './nav.js';

const FILE = new URL('./../data/obstacles.json', import.meta.url);
export const OBSTACLE_NAMES = { line: 'Power line', cable: 'Cable', mast: 'Mast', crane: 'Crane', wind: 'Wind turbine' };
const CELL = 0.05; // Degrees, size of the search grid
const CORRIDOR = 0.25; // NM to both sides of the own track
const MARGIN = 300; // ft above the top

let data = null; // { date, obstacles, grid }
let loading = null;

export function loadObstacles() {
    loading ??= fetch(FILE).then(async (response) => {
        if (!response.ok) throw new Error(`Obstacles: ${response.status}`);
        const { date, obstacles } = await response.json();
        const grid = new Map();
        obstacles.forEach((obstacle) => {
            const cells = new Set();
            // Long spans cross several cells
            obstacle[3].forEach((p, i) => {
                const next = obstacle[3][i + 1] || p;
                const steps = Math.ceil(Math.max(Math.abs(next[0] - p[0]), Math.abs(next[1] - p[1])) / CELL) || 1;
                for (let k = 0; k <= steps; k++) cells.add(cellOf(p[0] + ((next[0] - p[0]) * k) / steps, p[1] + ((next[1] - p[1]) * k) / steps));
            });
            cells.forEach((key) => {
                if (!grid.has(key)) grid.set(key, []);
                grid.get(key).push(obstacle);
            });
        });
        return data = { date, obstacles, grid };
    }).catch((err) => {
        loading = null;
        throw err;
    });
    return loading;
}

const cellOf = (lng, lat) => `${Math.floor(lng / CELL)}/${Math.floor(lat / CELL)}`;

// Distance in NM from a point to a line of [lng, lat]
export function distanceToLine({ lng, lat }, line) {
    const scale = Math.cos((lat * Math.PI) / 180) * 60;
    const flat = line.map(([x, y]) => [(x - lng) * scale, (y - lat) * 60]);
    if (flat.length === 1) return Math.hypot(...flat[0]);
    let best = Infinity;
    for (let i = 1; i < flat.length; i++) {
        const [[x1, y1], [x2, y2]] = [flat[i - 1], flat[i]];
        const length = (x2 - x1) ** 2 + (y2 - y1) ** 2;
        const share = length ? Math.min(1, Math.max(0, -(x1 * (x2 - x1) + y1 * (y2 - y1)) / length)) : 0;
        best = Math.min(best, Math.hypot(x1 + share * (x2 - x1), y1 + share * (y2 - y1)));
    }
    return best;
}

function around({ lng, lat }, obstacles = data) {
    const found = new Set();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        obstacles.grid.get(cellOf(lng + dx * CELL, lat + dy * CELL))?.forEach(o => found.add(o));
    }
    return found;
}

/**
 * The first obstacle close to the way that reaches up to the aircraft
 * @param {Array} samples - { lng, lat, altitude, d } with the distance ahead
 * @returns {{ kind, height, top, d }|null}
 */
export function findObstacle(samples) {
    if (!data || !samples.length) return null;
    const near = new Set(samples.filter((s, i) => i % 4 === 0).flatMap(s => [...around(s)]));
    const high = [...near].filter(([, , top]) => top + MARGIN > samples[0].altitude);
    if (!high.length) return null;
    for (const s of samples) {
        for (const [kind, height, top, line] of high) if (distanceToLine(s, line) < CORRIDOR) return { kind, height, top, d: s.d };
    }
    return null;
}

/**
 * Obstacles near the route that reach close to the planned altitude. "top" includes the ground.
 */
export function findOnRoute(route, altitude) {
    if (!data || route.length < 2) return [];
    const found = new Map();
    for (const s of samplePath(route, 0.5)) {
        for (const o of around(s)) if (!found.has(o) && o[2] + 500 > altitude && distanceToLine(s, o[3]) < 0.5) found.set(o, { kind: o[0], height: o[1], top: o[2], d: s.d, at: o[3][0] });
    }
    return [...found.values()].sort((a, b) => a.d - b.d);
}

export const getObstacleDate = () => data?.date ?? null;

export function obstaclesToGeoJson({ obstacles }) {
    return {
        type: 'FeatureCollection',
        features: obstacles.map(([kind, height, top, line]) => ({
            type: 'Feature', geometry: line.length > 1 ? { type: 'LineString', coordinates: line } : { type: 'Point', coordinates: line[0] },
            properties: { kind, height, top, meters: Math.round(height / FEET) }
        }))
    };
}

export const isNear = (a, b, nm) => distance(a, b) < nm;
