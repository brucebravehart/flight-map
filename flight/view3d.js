// View from behind the aircraft with real terrain, the route as a row of gates, obstacles and airspaces nearby.
// Drawing it needs much more power than the flat map, so it only runs when the pilot switches it on.

import { describeAirspace, isActive, toAltitude } from './airspaces.js';
import { app, getAircraft, getField } from './context.js';
import { addAirspace, createAircraftMesh, Lines, Solids, toColor } from './mesh.js';
import { bearing, destination, distance, FEET, isInside, samplePath, turn } from './nav.js';
import { loadObstacles } from './obstacles.js';
import { getPlannedAltitude } from './performance.js';
import { Scene3d } from './scene3d.js';
import { getElevation } from './terrain.js';
import { AIRSPACE_COLORS } from './../mapManager.js';
import { h } from './../ui.js';

const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const METERS = 1852; // per NM
const GATE_STEP = 0.5; // NM
const GATE_RANGE = 10; // NM ahead of the aircraft
const GATE = { width: 320, height: 110 }; // m
const OBSTACLE_RANGE = 6; // NM
const AIRSPACE_RANGE = 15; // NM
const AIRSPACE_ABOVE = 5000; // ft, higher floors don't matter yet
const MOVED = 1.5; // NM until the surroundings are collected again
const MAX_LABELS = 5;
const DISTANCE_KEY = 'flighttrack_3d_distance';
const DISTANCE = { min: 120, max: 6000, usual: 450 }; // m between the camera and the aircraft
const RAD = Math.PI / 180;

let isOn = false;
let scene = null;
let labels = null; // Element with the names of the airspaces
let shown = null; // Position that is drawn now: { lng, lat, altitude (m), direction }
let movement = null; // Between two positions: { from, to, start, duration }
let frame = null;
let surroundings = null; // { key, position, rings } for obstacles and airspaces
let isBuilding = false;
let chase = Math.min(DISTANCE.max, Math.max(DISTANCE.min, Number(localStorage.getItem(DISTANCE_KEY)) || DISTANCE.usual));

export const is3d = () => isOn;

export async function set3d(wanted) {
    const { map } = app.map;
    if (wanted === isOn || !app.map.isReady) return;
    isOn = wanted;
    if (isOn) {
        if (!scene) {
            map.addSource('view3d-terrain', { type: 'raster-dem', tiles: [TERRAIN], encoding: 'terrarium', tileSize: 256, maxzoom: 11 });
            scene = new Scene3d(placeLabels);
            labels = h('div', { class: 'space-labels' });
            map.getContainer().append(labels);
            // The height of the ground is only known once its tile is there
            map.on('sourcedata', ({ sourceId, tile }) => { if (isOn && tile && sourceId === 'view3d-terrain') requestFrame(); });
            map.on('resize', () => { if (isOn) requestFrame(); });
            setupGestures(map.getCanvasContainer());
        }
        map.setMaxPitch(85);
        map.addLayer(scene);
        map.setTerrain({ source: 'view3d-terrain', exaggeration: 1 });
        surroundings = shown = movement = null;
        app.map.set3d(true, changeDistance);
        await update3d();
    } else {
        cancelAnimationFrame(frame);
        frame = null;
        map.removeLayer(scene.id);
        map.setTerrain(null);
        labels.replaceChildren();
        app.map.set3d(false);
        map.setMaxPitch(60);
    }
}

// --- Camera ---

// Closer (factor below 1) or further away
function changeDistance(factor) {
    chase = Math.min(DISTANCE.max, Math.max(DISTANCE.min, chase * factor));
    localStorage.setItem(DISTANCE_KEY, String(Math.round(chase)));
    requestFrame();
}

// Two fingers or the wheel change the distance. The gestures of the flat map would move the camera away from the aircraft.
function setupGestures(element) {
    const spread = ({ touches: [a, b] }) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    let last = null;
    element.addEventListener('wheel', (e) => {
        if (!isOn) return;
        e.preventDefault();
        changeDistance(Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * 0.002));
    }, { passive: false });
    element.addEventListener('touchstart', (e) => { last = e.touches.length === 2 ? spread(e) : null; }, { passive: true });
    element.addEventListener('touchmove', (e) => {
        if (!isOn || e.touches.length !== 2 || !last) return;
        e.preventDefault();
        const now = spread(e);
        changeDistance(last / Math.max(1, now));
        last = now;
    }, { passive: false });
    element.addEventListener('touchend', () => { last = null; }, { passive: true });
}

function requestFrame() {
    frame ??= requestAnimationFrame(drawFrame);
}

// The position comes once a second. In between the aircraft moves evenly, about one second behind.
function drawFrame(now) {
    frame = null;
    if (!isOn || !movement) return;
    const { from, to, start, duration } = movement;
    const share = duration ? Math.min(1, Math.max(0, (now - start) / duration)) : 1;
    const mix = (name) => from[name] + (to[name] - from[name]) * share;
    shown = { lng: mix('lng'), lat: mix('lat'), altitude: mix('altitude'), direction: from.direction + turn(from.direction, to.direction) * share };
    // Always the same size on the screen, at least its real one
    scene.place('aircraft', { ...shown, size: Math.max(1, chase / 110) });
    scene.place('pole', { ...shown, size: 1 });
    if (app.map.following) placeCamera(shown);
    else app.map.map.triggerRepaint();
    if (share < 1) requestFrame();
}

/**
 * The map can only look at a point on the ground. So the camera is put behind and above the aircraft, and the map gets
 * the point where its line of sight meets the ground.
 */
function placeCamera({ lng, lat, altitude, direction }) {
    const { map } = app.map;
    const ground = (p) => map.queryTerrainElevation([p.lng, p.lat]) + map.transform.elevation;
    // From further away also from higher up
    let down = (17 + 14 * (Math.log(chase / DISTANCE.min) / Math.log(DISTANCE.max / DISTANCE.min))) * RAD;
    const back = chase * Math.cos(down);
    const camera = destination({ lng, lat }, direction + 180, back / METERS);
    const height = Math.max(altitude + chase * Math.sin(down), ground(camera) + 40);
    down = Math.atan2(height - altitude, back);
    // The aircraft is a little below the middle. The map cuts off what is much closer than the ground in the middle,
    // so from high up the camera has to look down more.
    const above = Math.max(30, height - ground({ lng, lat }));
    const aim = Math.min(75 * RAD, Math.max(6 * RAD, down - 8 * RAD, Math.asin(Math.min(0.96, above / (45 * chase)))));
    const at = (way) => destination(camera, direction, way / METERS);
    const isBelow = (way) => height - way * Math.tan(aim) <= ground(at(way));
    let [near, far] = [0, 100];
    while (far < 90000 && !isBelow(far)) [near, far] = [far, far * 1.15 + 50];
    for (let i = 0; i < 12; i++) {
        const middle = (near + far) / 2;
        if (isBelow(middle)) far = middle;
        else near = middle;
    }
    const target = at(far);
    map.jumpTo(map.calculateCameraOptionsFromTo([camera.lng, camera.lat], height, [target.lng, target.lat], ground(target)));
}

// --- Content ---

/**
 * Follows the aircraft. Called with every position while the view is on, and after a layer was switched.
 */
export async function update3d() {
    if (!isOn || document.hidden) return;
    const { fix, track, status } = app.gps || {};
    if (!fix) return;
    const ground = await getElevation(fix);
    if (!isOn) return;
    const isLive = status === 'live' || status === 'inaccurate';
    const hasAltitude = fix.altitude !== null;
    const altitude = hasAltitude ? Math.max(fix.altitude, (ground ?? -1000) / FEET + 1.5) : (ground ?? 1500) / FEET + 300;
    const to = { lng: fix.lng, lat: fix.lat, altitude, direction: track ?? shown?.direction ?? 0 };
    const isNear = shown && distance(shown, to) < 3;
    const now = performance.now();
    movement = { from: isNear ? shown : to, to, start: now, duration: isNear ? Math.min(1500, Math.max(300, now - (movement?.start ?? now))) : 0 };
    // Without an altitude it isn't known where the aircraft is, so it isn't drawn
    const look = !hasAltitude ? 'none' : isLive ? 'live' : 'old';
    if (look !== scene.look) {
        scene.look = look;
        const colors = look === 'live' ? ['#f5f7f9', '#c2187a'] : ['#8b949c', '#6b747c'];
        scene.set('aircraft', look === 'none' ? [] : createAircraftMesh(...colors.map(c => toColor(c))), fix);
        // Down to the ground, to see above which place it is
        const pole = new Lines();
        pole.add([0, 0, -6000], [0, 0, -3], toColor(colors[1], 0.7), 1.5);
        scene.set('pole', look === 'none' ? [] : pole.data, fix, { isLine: true, isTransparent: true });
    }
    requestFrame();
    if (isBuilding) return;
    isBuilding = true;
    try {
        buildGates(fix);
        await buildSurroundings(fix);
        chooseLabels(fix, to);
    } finally {
        isBuilding = false;
    }
}

const toLocal = (origin) => {
    const [x, y] = [METERS * 60 * Math.cos(origin.lat * RAD), METERS * 60];
    return ({ lng, lat }) => [(lng - origin.lng) * x, (origin.lat - lat) * y];
};

// Frames to fly through at the planned altitude. They stand still at fixed places of the route.
function buildGates(fix) {
    const current = app.active || app.flight;
    const lines = new Lines();
    const edge = new Lines(); // Visible on every color of the chart
    const way = current?.altitude ? getWay(current) : null;
    if (way) {
        const color = toColor('#d81b80');
        const white = toColor('#ffffff', 0.75);
        const local = toLocal(fix);
        const { points, flown, end } = way;
        const total = samplePath(points, 100).at(-1).d;
        // How far the aircraft is along the current leg
        const along = Math.max(0, distance(points[0], fix) * Math.cos(turn(bearing(points[0], points[1]), bearing(points[0], fix)) * RAD));
        const elevations = { from: getField(current.route[0])?.elevation ?? null, to: getField(end)?.elevation ?? null };
        for (let d = Math.max(GATE_STEP, Math.ceil((along - 0.3) / GATE_STEP) * GATE_STEP); d < Math.min(total, along + GATE_RANGE); d += GATE_STEP) {
            const p = pointOn(points, d);
            const altitude = getPlannedAltitude(getAircraft(current), current.altitude, { ...elevations, flown: flown + d, left: total - d }) / FEET;
            const [x, y] = local(p);
            const [dx, dy] = [(Math.cos(p.direction * RAD) * GATE.width) / 2, (Math.sin(p.direction * RAD) * GATE.width) / 2];
            const corner = (side, up) => [x + side * dx, y + side * dy, altitude + (up * GATE.height) / 2];
            const frame = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
            edge.loop(frame, white, 5, 10);
            lines.loop(frame, color, 2.5, 6);
        }
    }
    scene.set('gate-edges', edge.data, fix, { isLine: true, isTransparent: true });
    scene.set('gates', lines.data, fix, { isLine: true, isTransparent: true });
}

// The route from the beginning of the current leg. A direct-to leaves out what was before.
function getWay({ route, direct, activeLeg }) {
    if (direct) {
        const index = route.findIndex((w, i) => i > 0 && w.lng === direct.to.lng && w.lat === direct.to.lat);
        return { points: [direct.from, direct.to, ...(index > 0 ? route.slice(index + 1) : [])], flown: Infinity, end: index > 0 ? route.at(-1) : direct.to };
    }
    const leg = Math.max(1, activeLeg || 1);
    if (!route[leg]) return null;
    return { points: route.slice(leg - 1), flown: leg > 1 ? samplePath(route.slice(0, leg), 100).at(-1).d : 0, end: route.at(-1) };
}

function pointOn(points, d) {
    let left = d;
    for (let i = 1; i < points.length; i++) {
        const length = distance(points[i - 1], points[i]);
        const direction = bearing(points[i - 1], points[i]);
        if (left <= length || i === points.length - 1) return { ...destination(points[i - 1], direction, left), direction };
        left -= length;
    }
    return null;
}

// Obstacles and airspaces. They stay the same for a while, so they are only built again when something has changed.
async function buildSurroundings(fix) {
    const { obstacles } = await loadObstacles().catch(() => ({ obstacles: [] }));
    const altitude = (fix.altitude ?? 0) * FEET;
    const qnh = (app.active || app.flight)?.briefing?.qnh ?? undefined;
    const spaces = !app.map.extras.airspaces ? [] : app.airspaces.filter(s => isActive(s, fix.time) && isNearby(s, fix) &&
        toAltitude(s.lower, { ground: 0, qnh }, false) < altitude + AIRSPACE_ABOVE);
    const key = spaces.map(s => s.id).join('|');
    if (surroundings?.key === key && distance(surroundings.position, fix) < MOVED) return;

    const local = toLocal(fix);
    const solids = new Solids();
    const cables = new Lines();
    const red = toColor('#d02818');
    const near = obstacles.filter(([, , , line]) => line.some(([lng, lat]) => Math.abs(lat - fix.lat) < OBSTACLE_RANGE / 60 && Math.abs(lng - fix.lng) < OBSTACLE_RANGE / 40));
    await Promise.all(near.map(async ([, height, , line]) => {
        const grounds = await Promise.all(line.map(([lng, lat]) => getElevation({ lng, lat })));
        line.forEach(([lng, lat], i) => {
            if (grounds[i] === null) return;
            const [x, y] = local({ lng, lat });
            const top = (grounds[i] + height) / FEET;
            solids.box([x - 4, y - 4, grounds[i] / FEET - 20], [x + 4, y + 4, top], red);
            const next = line[i + 1];
            if (next && grounds[i + 1] !== null) cables.add([x, y, top - 3], [...local({ lng: next[0], lat: next[1] }), (grounds[i + 1] + height) / FEET - 3], red, 1.5);
        });
    }));

    const walls = new Solids();
    const edges = new Lines();
    const rings = [];
    for (const space of spaces) {
        for (const polygon of space.polygons) {
            const ring = thinOut(polygon);
            if (ring.length < 3) continue;
            // Limits above ground follow the terrain
            const grounds = [space.lower, space.upper].some(l => l.unit === 'AGL' && l.value) ? await Promise.all(ring.map(getElevation)) : [];
            const toHeight = (limit, isUpper) => (i) => (limit.unit === 'AGL' && !limit.value ? -50
                : Math.min(20000, toAltitude(limit, { ground: grounds[i] ?? null, qnh }, isUpper)) / FEET);
            const part = { space, ring, color: toColor(AIRSPACE_COLORS[space.type] || AIRSPACE_COLORS.other), lower: toHeight(space.lower, false), upper: toHeight(space.upper, true) };
            addAirspace(walls, edges, ring.map(local), part.lower, part.upper, part.color);
            rings.push(part);
        }
    }
    if (!isOn) return;
    scene.set('obstacles', solids.data, fix);
    scene.set('cables', cables.data, fix, { isLine: true });
    scene.set('airspaces', walls.data, fix, { isTransparent: true });
    scene.set('edges', edges.data, fix, { isLine: true, isTransparent: true });
    surroundings = { key, position: { lng: fix.lng, lat: fix.lat }, rings };
}

function isNearby(space, { lng, lat }) {
    const [x, y] = [AIRSPACE_RANGE / (60 * Math.cos(lat * RAD)), AIRSPACE_RANGE / 60];
    return space.polygons.some((polygon) => {
        const [lngs, lats] = [0, 1].map(i => polygon.map(p => p[i]));
        return Math.min(...lngs) < lng + x && Math.max(...lngs) > lng - x && Math.min(...lats) < lat + y && Math.max(...lats) > lat - y;
    });
}

// Corners without the closing one, and without those that are less than 60 m from the one before
function thinOut(polygon) {
    const ring = [];
    for (const [lng, lat] of polygon) if (!ring.length || distance(ring.at(-1), { lng, lat }) > 60 / METERS) ring.push({ lng, lat });
    while (ring.length > 1 && distance(ring[0], ring.at(-1)) < 60 / METERS) ring.pop();
    return ring;
}

// --- Names of the airspaces ---

/**
 * For each airspace ahead a place on its wall, the closest one in the direction of flight. Inside of it there is none,
 * the warnings and the panel name it.
 */
function chooseLabels(fix, { altitude, direction }) {
    const found = (surroundings?.rings || []).flatMap(({ space, ring, color, lower, upper }) => {
        if (isInside(fix, ring.map(p => [p.lng, p.lat])) && altitude > lower(0) && altitude < upper(0)) return [];
        const places = samplePath([...ring, ring[0]], 0.4).map(p => ({ ...p, away: distance(fix, p), off: Math.abs(turn(direction, bearing(fix, p))) }));
        const best = places.filter(p => p.away > 0.5 && p.away < AIRSPACE_RANGE && p.off < 22).sort((a, b) => a.away - b.away)[0];
        if (!best) return [];
        const corner = Math.min(ring.length - 1, best.leg);
        return [{ space, color, ...best, altitude: Math.min(upper(corner), Math.max(lower(corner), altitude)) }];
    }).sort((a, b) => a.away - b.away);
    labels.replaceChildren(...found.slice(0, MAX_LABELS * 2).map((place) => {
        const element = h('span', { class: 'space-label', hidden: true }, describeAirspace(place.space));
        element.style.color = `rgb(${place.color.slice(0, 3).map(c => Math.round(c * 170)).join(' ')})`;
        element.place = place;
        return element;
    }));
    app.map.map.triggerRepaint();
}

function placeLabels() {
    const taken = [];
    const { clientWidth, clientHeight } = labels;
    for (const element of labels.children) {
        const p = scene.project(element.place);
        const isFree = p && p.x > 60 && p.x < clientWidth - 60 && p.y > 20 && p.y < clientHeight - 20 &&
            taken.length < MAX_LABELS && !taken.some(q => Math.abs(q.x - p.x) < 170 && Math.abs(q.y - p.y) < 44);
        element.hidden = !isFree;
        if (!isFree) continue;
        taken.push(p);
        element.style.transform = `translate(-50%, -50%) translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
    }
}
