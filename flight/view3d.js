// View with real terrain, free to move and turn, or from behind the aircraft while it follows. With the route as a row of gates, obstacles and airspaces nearby.
// Drawing it needs much more power than the flat map, so it only runs when the pilot switches it on.

import { getActiveSpaces } from './activity.js';
import { describeAirspace, isActive, toAltitude } from './airspaces.js';
import { app, events, getAircraft, getField } from './context.js';
import { addAirspace, createAircraftMesh, Lines, Solids, toColor } from './mesh.js';
import { bearing, destination, distance, FEET, isInside, samplePath, turn } from './nav.js';
import { loadObstacles } from './obstacles.js';
import { getAltitudes, getLevels, getPlannedAltitude, getTopAltitude } from './performance.js';
import { Scene3d } from './scene3d.js';
import { getLiftedCircuit } from './places.js';
import { getElevation } from './terrain.js';
import { AIRSPACE_COLORS } from './../mapManager.js';
import { toMercator } from './../chartGeometry.js';
import { h } from './../ui.js';
import { format, formatPointLimits, onUnitsChange } from './../units.js';

const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const METERS = 1852; // per NM
const POLE_STEP = 0.5; // NM between the lines from the circuit to the ground
const ROUTE_STEP = 0.5; // NM, short enough for climbs and descents
const GATE_STEP = 0.5; // NM
const GATE_RANGE = 10; // NM ahead of the aircraft
const GATE = { width: 320, height: 110 }; // m
const OBSTACLE_RANGE = 6; // NM
const AIRSPACE_RANGE = 15; // NM
const POINT_RANGE = 12; // NM
const POINT_HEIGHT = 300; // m above the ground, where no altitude is known
const POINT_SIZE = 70; // m
const AIRSPACE_ABOVE = 5000; // ft, higher floors don't matter yet
const MOVED = 1.5; // NM until the surroundings are collected again
const MAX_LABELS = 5;
const DISTANCE_KEY = 'flighttrack_3d_distance';
const DISTANCE = { min: 120, max: 6000, usual: 450 }; // m between the camera and the aircraft
const TWIST = 10; // Degrees, or pixels up and down, until two fingers mean more than zooming
const PACE = { min: 10, max: 30, pixels: 2.5 }; // Pictures per second, and how far things may jump between two of them
const GROUND_PICTURES = 40; // MapLibre 4.5 keeps 30
const NAMES_INTERVAL = 250; // ms, choosing the names of the map that fit is slow
const RAD = Math.PI / 180;

let isOn = false;
let scene = null;
let labels = null; // Element with the names of the airspaces
let shown = null; // Position that is drawn now: { lng, lat, altitude (m), direction }
let movement = null; // Between two positions: { from, to, start, duration }
let frame = null;
let drawn = 0; // Time of the last picture
let pace = PACE.max;
let pause = null; // Until the next picture is due
let away = 450; // m from the camera to the aircraft
let way3d = { key: null, labels: [] }; // The route in the air
let circuit3d = { key: null, labels: [] }; // The circuit in the air
let points3d = { key: null, labels: [] }; // The reporting points nearby
let spaceLabels = [];
let surroundings = null; // { key, position, rings } for obstacles and airspaces
let isBuilding = false;
let isHeld = false; // A finger is on the map, the camera has to wait for what it does
let isPlaced = false; // Whether the first view was chosen
let timer = null;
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
            // MapLibre 4.5 draws the ground again when a color or opacity begins to change, but not while it is changing
            map.on('render', () => { if (isOn && map.style.hasTransitions()) map.terrain?.sourceCache.freeRtt(); });
            map.on('move', () => { if (isOn && !app.map.following) placeAircraft(); });
            map.on('moveend', () => {
                // MapLibre 4.5 keeps the height of the ground frozen after some movements, the camera would then be at a wrong height
                if (isOn && map.terrain && map._elevationFreeze) map._finalizeElevation();
            });
            map.on('moveend', () => { if (isOn && !app.map.following) timer ??= setTimeout(showPlace, 250); });
            setupGestures(map.getCanvasContainer());
            const redraw = () => { if (isOn) Promise.all([buildRoute(), buildCircuit(), showPlace()]).catch(err => console.error(err)); };
            for (const name of ['flight', 'data', 'notes', 'circuit']) events.addEventListener(name, redraw);
            onUnitsChange(redraw);
        }
        isPlaced = isHeld = false;
        map.setMaxPitch(85);
        map.addLayer(scene);
        slowDownNames(map.style);
        map.setTerrain({ source: 'view3d-terrain', exaggeration: 1 });
        // A steep view needs up to 39 pieces of terrain. With fewer pictures than that, all are drawn again every time.
        // They are only created when they are needed, about 8 MB each.
        const pictures = map.painter.renderToTexture?.pool;
        if (pictures?._size < GROUND_PICTURES) pictures._size = GROUND_PICTURES;
        surroundings = shown = movement = null;
        way3d = { key: null, labels: [] };
        circuit3d = { key: null, labels: [] };
        points3d = { key: null, labels: [] };
        spaceLabels = [];
        const wasFollowing = app.map.following;
        app.map.set3d(true, changeDistance);
        Promise.all([buildRoute(), buildCircuit()]).catch(err => console.error(err));
        if (!wasFollowing || !app.gps?.fix) {
            isPlaced = true;
            map.jumpTo({ pitch: 60, zoom: Math.max(map.getZoom(), 10) });
        }
        await update3d();
    } else {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        clearTimeout(pause);
        frame = timer = pause = null;
        map.removeLayer(scene.id);
        map.setTerrain(null);
        delete map.style._updatePlacement;
        labels.replaceChildren();
        app.map.set3d(false);
        app.map.liftRoute(false);
        app.map.liftCircuit(false);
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

/**
 * Gestures that begin while the view follows the aircraft. Two fingers or the wheel change the distance. Moving, turning
 * and tilting end the following and begin with the aircraft in the middle. Without it, the map does all this itself.
 */
function setupGestures(element) {
    const { map } = app.map;
    let last = null; // { spread, angle, y } of two fingers, { x, y, isTurning } of one or the mouse
    let sum = null; // What the fingers did since they touched the screen
    const read = ({ touches: [a, b] }) => ({
        spread: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        angle: Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX) / RAD, y: (a.clientY + b.clientY) / 2
    });
    const turnMap = (angle, tilt, zoom = 0) => map.jumpTo({ bearing: map.getBearing() + angle, pitch: Math.max(0, map.getPitch() + tilt), zoom: map.getZoom() + zoom });
    const letGo = () => {
        isHeld = false;
        last = null;
        requestFrame();
    };

    element.addEventListener('wheel', (e) => {
        if (!isOn || !app.map.following) return;
        e.preventDefault();
        changeDistance(Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * 0.002));
    }, { passive: false });
    const begin = ({ clientX: x, clientY: y }, isTurning) => {
        last = { x, y, isTurning };
        isHeld = true;
    };
    const drag = ({ clientX, clientY }) => {
        const [x, y] = [clientX - last.x, clientY - last.y];
        if (app.map.following) {
            if (Math.hypot(x, y) < 10) return; // Only a tap
            leaveAircraft();
        }
        Object.assign(last, { x: clientX, y: clientY });
        if (last.isTurning) turnMap(x * 0.8, -y * 0.5);
        else map.panBy([-x, -y], { animate: false });
    };
    element.addEventListener('touchstart', (e) => {
        if (!isOn || !app.map.following) return;
        isHeld = false;
        last = null;
        sum = { angle: 0, y: 0 };
        if (e.touches.length === 1) begin(e.touches[0], false);
        else if (e.touches.length === 2) last = read(e);
    }, { passive: true });
    element.addEventListener('touchmove', (e) => {
        if (!isOn || !last) return;
        e.preventDefault();
        if (last.spread === undefined) return e.touches.length === 1 ? drag(e.touches[0]) : undefined;
        if (e.touches.length !== 2) return;
        const now = read(e);
        const [angle, y, ratio] = [turn(last.angle, now.angle), now.y - last.y, now.spread / last.spread];
        last = now;
        if (app.map.following) {
            sum.angle += angle;
            sum.y += y;
            if (Math.abs(sum.angle) < TWIST && Math.abs(sum.y) < TWIST * 3) return changeDistance(1 / ratio);
            leaveAircraft();
        }
        turnMap(-angle, -y * 0.5, Math.log2(ratio));
    }, { passive: false });
    for (const name of ['touchend', 'touchcancel']) element.addEventListener(name, (e) => { if (isOn && !e.touches.length) letGo(); }, { passive: true });

    element.addEventListener('mousedown', (e) => { if (isOn && app.map.following) begin(e, e.button === 2 || e.ctrlKey); });
    window.addEventListener('mousemove', (e) => { if (isOn && last?.isTurning !== undefined) drag(e); });
    window.addEventListener('mouseup', () => { if (isOn && (isHeld || last)) letGo(); });
    element.addEventListener('contextmenu', (e) => { if (isOn) e.preventDefault(); });
}

// Ends the following, with the aircraft in the middle
function leaveAircraft() {
    app.map.endFollowing();
    if (shown) placeOverview(shown, app.map.map.getBearing());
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
    // The last picture is always drawn, at the exact place
    const wait = 1000 / pace - 4 - (now - drawn);
    if (share < 1 && wait > 0) {
        pause ??= setTimeout(() => { pause = null; requestFrame(); }, wait);
        return;
    }
    drawn = now;
    movement.isDone = share === 1;
    const mix = (name) => from[name] + (to[name] - from[name]) * share;
    shown = { lng: mix('lng'), lat: mix('lat'), altitude: mix('altitude'), ground: to.ground, direction: from.direction + turn(from.direction, to.direction) * share };
    if (!isPlaced) {
        isPlaced = true;
        placeOverview(shown, shown.direction);
    }
    placeAircraft();
    if (app.map.following && !isHeld) placeCamera(shown);
    else app.map.map.triggerRepaint();
    if (share < 1) requestFrame();
}

/**
 * Every picture costs battery, so there are only as many as the eye needs: fewer from far away or at low speed
 * @param {number} speed - m/s
 * @param {number} turning - Degrees per second
 * @param {number} camera - m from the aircraft
 * @returns {number} Pictures per second
 */
export function getPace(speed, turning, camera) {
    const pixels = (speed / camera + turning * RAD) * 1000; // About 1000 pixels for one radian
    return Math.min(PACE.max, Math.max(PACE.min, pixels / PACE.pixels));
}

/**
 * MapLibre 4.5 chooses the names that fit again in every picture. While only the aircraft moves, a few times a second is
 * enough. Their places are still right in every picture, and the last one is complete.
 */
function slowDownNames(style) {
    const original = style._updatePlacement;
    if (typeof original !== 'function') return;
    style._updatePlacement = function (transform, showBoxes, fade, ...rest) {
        if (!movement || movement.isDone || app.map.map.isMoving()) return original.call(this, transform, showBoxes, fade, ...rest);
        original.call(this, transform, showBoxes, NAMES_INTERVAL, ...rest);
        return false; // It must not ask for more pictures
    };
}

// Always the same size on the screen, at least its real one
function placeAircraft() {
    if (!shown) return;
    away = chase;
    if (!app.map.following) {
        const { lngLat, altitude } = app.map.map.transform.getCameraPosition();
        away = Math.hypot(distance(lngLat, shown) * METERS, altitude - shown.altitude);
    }
    scene.place('aircraft', { ...shown, size: Math.max(1, away / 110) });
    scene.place('pole', { ...shown, size: 1 });
}

// Looks at the ground below the aircraft, from so far away that both can be seen. Turning then goes around the aircraft.
// The map itself doesn't know the height of the ground before its tile is there.
function placeOverview({ lng, lat, altitude, ground: known }, direction) {
    const { map } = app.map;
    const ground = known ?? map.queryTerrainElevation([lng, lat]) + map.transform.elevation;
    const away = Math.max(chase, 600, (altitude - ground) * 4);
    const camera = destination({ lng, lat }, direction + 180, (away * Math.sin(60 * RAD)) / METERS);
    map.jumpTo(map.calculateCameraOptionsFromTo([camera.lng, camera.lat], ground + away * Math.cos(60 * RAD), [lng, lat], ground));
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
    let aim = Math.min(75 * RAD, Math.max(6 * RAD, down - 8 * RAD, Math.asin(Math.min(0.96, above / (45 * chase)))));
    const at = (way) => destination(camera, direction, way / METERS);
    const isBelow = (way) => height - way * Math.tan(aim) <= ground(at(way));
    const findGround = () => {
        let [near, far] = [0, 100];
        while (far < 90000 && !isBelow(far)) [near, far] = [far, far * 1.15 + 50];
        for (let i = 0; i < 12; i++) {
            const middle = (near + far) / 2;
            if (isBelow(middle)) far = middle;
            else near = middle;
        }
        return far;
    };
    let far = findGround();
    // Where the ground falls away ahead it is further than expected, and the aircraft would be cut off
    for (let i = 0; i < 12 && far / Math.cos(aim) > 55 * chase && aim < 75 * RAD; i++) {
        aim *= 1.12;
        far = findGround();
    }
    const target = at(far);
    map.jumpTo(map.calculateCameraOptionsFromTo([camera.lng, camera.lat], height, [target.lng, target.lat], ground(target)));
}

// --- Content ---

/**
 * Moves the aircraft. Called with every position while the view is on, and after a layer was switched.
 */
export async function update3d() {
    if (!isOn || document.hidden) return;
    const { fix, track, status } = app.gps || {};
    if (!fix) return showPlace();
    const ground = await getElevation(fix);
    if (!isOn) return;
    const isLive = status === 'live' || status === 'inaccurate';
    const hasAltitude = fix.altitude !== null;
    const altitude = hasAltitude ? Math.max(fix.altitude, (ground ?? -1000) / FEET + 1.5) : (ground ?? 1500) / FEET + 300;
    const to = { lng: fix.lng, lat: fix.lat, altitude, direction: track ?? shown?.direction ?? 0, ground: ground === null ? null : ground / FEET };
    const isNear = shown && distance(shown, to) < 3;
    const now = performance.now();
    const turning = isNear ? Math.abs(turn(shown.direction, to.direction)) : 0;
    const way = isNear ? distance(shown, to) * METERS : 0;
    const isMoving = way > 1 || turning > 0.3 || (isNear && Math.abs(to.altitude - shown.altitude) > 1);
    const duration = isMoving ? Math.min(1500, Math.max(300, now - (movement?.start ?? now))) : 0;
    movement = { from: isNear ? shown : to, to, start: now, duration };
    if (isMoving) pace = getPace((way / duration) * 1000, (turning / duration) * 1000, away);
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
    await showPlace();
}

// What stands around the aircraft, or around the place the pilot looks at
async function showPlace() {
    clearTimeout(timer);
    timer = null;
    if (!isOn || document.hidden) return;
    if (isBuilding) {
        timer = setTimeout(showPlace, 250);
        return;
    }
    const { map, following } = app.map;
    const fix = app.gps?.fix;
    const altitude = fix?.altitude ?? (app.active || app.flight ? getTopAltitude(app.active || app.flight) : 5000) / FEET;
    const place = following && fix ? fix : { ...map.getCenter(), altitude, time: fix?.time ?? Date.now() };
    isBuilding = true;
    try {
        buildGates(fix || place);
        await Promise.all([buildSurroundings(place), buildPoints(place)]);
        if (!isOn) return;
        if (following && movement) chooseLabels(fix, movement.to);
        else {
            const camera = map.transform.getCameraPosition();
            chooseLabels(camera.lngLat, { altitude: camera.altitude, direction: map.getBearing() }, altitude);
        }
    } catch (err) {
        console.error(err);
    } finally {
        isBuilding = false;
    }
}

// Meters of the map projection, so that also what is far away stands at its place
const toLocal = (origin) => {
    const [x, y] = toMercator([origin.lng, origin.lat]);
    const meters = 2 * Math.PI * 6371008.8 * Math.cos(origin.lat * RAD);
    return ({ lng, lat }) => {
        const p = toMercator([lng, lat]);
        return [(p[0] - x) * meters, (p[1] - y) * meters];
    };
};

/**
 * Planned altitude on a way of getWay()
 * @returns {Function} (NM from its beginning) => ft
 */
function getWayAltitude(flight, { points, flown, end, isDirect, altitude }) {
    const total = samplePath(points, 100).at(-1).d;
    const aircraft = getAircraft(flight);
    const way = { from: getField(flight.route[0])?.elevation ?? null, to: getField(end)?.elevation ?? null };
    // A direct way keeps the altitude of the point it leads to
    const levels = isDirect ? getLevels({ route: [points[0], { ...points[1], altitude }, ...points.slice(2)], altitude: flight.altitude }) : getLevels(flight);
    if (isDirect) way.from = null;
    return d => getPlannedAltitude(aircraft, levels, { ...way, flown: flown + d, left: total - d });
}

/**
 * The whole route at its planned altitude, with a dashed line from each waypoint down to the ground. It only changes
 * with the plan, not while the aircraft moves.
 */
async function buildRoute() {
    const { flight } = app;
    const route = flight?.route || [];
    const length = route.slice(1).reduce((sum, w, i) => sum + distance(route[i], w), 0);
    const isLifted = Boolean(flight?.altitude) && length > 0.5;
    const isFlown = isLifted && flight === app.active;
    const { direct = null, activeLeg } = flight || {};
    const key = JSON.stringify(isLifted && [route, flight.altitude, direct, isFlown && activeLeg, getAircraft(flight), [route[0], route.at(-1), direct?.to].map(w => w && getField(w)?.elevation), format('altitude', 1000)]);
    if (key === way3d.key) return;
    const current = way3d = { key, labels: way3d.labels };
    app.map.liftRoute(isLifted);
    const lines = new Lines();
    const places = [];
    if (isLifted) {
        const blue = toColor('#1466c9');
        const magenta = toColor('#c2187a');
        const white = toColor('#ffffff', 0.85);
        const local = toLocal(route[0]);
        const getColor = (leg) => (isFlown && !direct && leg === activeLeg ? magenta : blue);
        const draw = (points, altitude, color) => {
            const corners = samplePath(points, ROUTE_STEP).map(p => ({ ...p, at: [...local(p), altitude(p.d) / FEET] }));
            // The light edge first, so it never covers the line
            for (const [getLine, width] of [[() => white, 7], [color, 4]]) corners.slice(1).forEach((p, i) => lines.add(corners[i].at, p.at, getLine(corners[i].leg + 1), width));
        };
        const whole = { points: route, flown: 0, end: route.at(-1) };
        const altitude = getWayAltitude(flight, whole);
        draw(route, altitude, getColor);
        let d = 0;
        route.forEach((w, i) => {
            if (i) d += distance(route[i - 1], w);
            places.push({ ...w, feet: altitude(d), color: getColor(i) });
        });
        if (direct) {
            const way = getWay(flight);
            const onWay = getWayAltitude(flight, way);
            draw([direct.from, direct.to], onWay, () => magenta);
            places.unshift({ ...direct.to, feet: onWay(distance(direct.from, direct.to)), color: magenta });
        }
        const grounds = await Promise.all(places.map(getElevation));
        if (!isOn || current !== way3d) return; // The plan has changed meanwhile
        places.forEach((place, i) => {
            const [x, y] = local(place);
            // Without the height of the ground it ends at sea level, the terrain covers the rest
            const ground = grounds[i] === null ? 0 : grounds[i] / FEET - 20;
            const top = place.feet / FEET;
            if (top <= ground) return;
            lines.add([x, y, ground], [x, y, top], white, 5, 0, true);
            lines.add([x, y, ground], [x, y, top], place.color, 2.5, 0, true);
        });
    }
    scene.set('route', lines.data, route[0] || { lng: 0, lat: 0 }, { isLine: true, isTransparent: true });
    current.labels = places.map((place) => {
        const element = h('span', { class: 'space-label way-label', hidden: true }, `${place.label || place.name}\n${format('altitude', Math.round(place.feet / 10) * 10)}`);
        element.place = { lng: place.lng, lat: place.lat, altitude: place.feet / FEET };
        return element;
    });
    showLabels();
}

/**
 * The circuit from an approach chart as a band from the ground up to its altitude, with its arrowheads. It climbs and
 * descends with the rates of the aircraft.
 */
async function buildCircuit() {
    const { shownCircuit } = app;
    const key = JSON.stringify(shownCircuit && [shownCircuit.airfield.ident, shownCircuit.circuit.chart, shownCircuit.circuit.lines.length, shownCircuit.airfield.elevation,
        getAircraft(app.active || app.flight || null), app.fieldNotes?.get(shownCircuit.airfield.ident)?.circuitAltitude, format('altitude', 1000)]);
    if (key === circuit3d.key) return;
    const current = circuit3d = { key, labels: circuit3d.labels };
    app.map.liftCircuit(Boolean(shownCircuit));
    const lines = new Lines();
    const band = new Solids();
    const heads = new Solids();
    const places = [];
    const origin = shownCircuit?.airfield || { lng: 0, lat: 0 };
    if (shownCircuit) {
        const local = toLocal(origin);
        const white = toColor('#ffffff', 0.85);
        const getColor = (kind, alpha) => toColor(kind === 'single' ? '#79518f' : '#0c5fa8', alpha);
        const lifted = getLiftedCircuit(shownCircuit);
        const grounds = await Promise.all(lifted.lines.map(l => Promise.all(l.points.map(getElevation))));
        if (!isOn || current !== circuit3d) return; // Another one was chosen meanwhile
        lifted.lines.forEach((line, i) => {
            const color = getColor(line.kind);
            const top = line.points.map(p => [...local(p), p.altitude / FEET]);
            // Without the height of the ground it ends at sea level, the terrain covers the rest
            const bottom = top.map(([x, y, z], k) => [x, y, Math.min(z, (grounds[i][k] ?? 0) / FEET - 20)]);
            let way = Infinity;
            top.forEach((p, k) => {
                if (k) {
                    way += distance(line.points[k - 1], line.points[k]);
                    band.quad(bottom[k - 1], bottom[k], p, top[k - 1], getColor(line.kind, 0.16));
                }
                if (way < POLE_STEP && k < top.length - 1) return;
                way = 0;
                lines.add(bottom[k], p, getColor(line.kind, 0.6), 1.5);
            });
            for (const [c, width] of [[white, 7], [color, 4]]) top.slice(1).forEach((p, k) => lines.add(top[k], p, c, width));
            // The name stands where the circuit is highest, in the middle of that part
            const highest = Math.max(...line.points.map(p => p.altitude));
            const level = line.points.filter(p => p.altitude > highest - 1);
            const isFirst = !lifted.lines.slice(0, i).some(l => l.altitude === line.altitude && l.kind === line.kind && l.points.length >= line.points.length);
            const isLast = !lifted.lines.slice(i + 1).some(l => l.altitude === line.altitude && l.kind === line.kind && l.points.length > line.points.length);
            if (isFirst && isLast) places.push({ ...level[Math.floor(level.length * (line.kind === 'multi' ? 0.25 : 0.5))], color, name: `${line.isAssumed ? 'About ' : ''}${line.label}` });
        });
        for (const arrow of lifted.arrows) {
            const at = (p) => [...local(p), arrow.altitude / FEET + 2];
            const ring = arrow.points.map(at);
            ring.forEach((p, i) => heads.triangle(at(arrow), p, ring[(i + 1) % ring.length], getColor(arrow.kind)));
        }
    }
    scene.set('circuit-band', band.data, origin, { isTransparent: true });
    scene.set('circuit-arrows', heads.data, origin);
    scene.set('circuit', lines.data, origin, { isLine: true, isTransparent: true });
    current.labels = places.map((place) => {
        const element = h('span', { class: 'space-label way-label', hidden: true }, place.name);
        element.place = { lng: place.lng, lat: place.lat, altitude: place.altitude / FEET };
        return element;
    });
    showLabels();
}

function showLabels() {
    labels.replaceChildren(...way3d.labels, ...circuit3d.labels, ...points3d.labels, ...spaceLabels);
    app.map.map.triggerRepaint();
}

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
        const { points } = way;
        const getAltitude = getWayAltitude(current, way);
        const total = samplePath(points, 100).at(-1).d;
        // How far the aircraft is along the current leg
        const along = Math.max(0, distance(points[0], fix) * Math.cos(turn(bearing(points[0], points[1]), bearing(points[0], fix)) * RAD));
        for (let d = Math.max(GATE_STEP, Math.ceil((along - 0.3) / GATE_STEP) * GATE_STEP); d < Math.min(total, along + GATE_RANGE); d += GATE_STEP) {
            const p = pointOn(points, d);
            const altitude = getAltitude(d) / FEET;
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
function getWay({ route, direct, activeLeg, altitude }) {
    if (direct) {
        const altitudes = getAltitudes({ route, altitude });
        const index = route.findIndex((w, i) => i > 0 && w.lng === direct.to.lng && w.lat === direct.to.lat);
        return { points: [direct.from, direct.to, ...(index > 0 ? route.slice(index + 1) : [])], flown: 0, isDirect: true, altitude: altitudes[index > 0 ? index : Math.max(1, activeLeg || 1)] ?? altitude, end: index > 0 ? route.at(-1) : direct.to };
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
    const spaces = !app.map.extras.airspaces ? [] : getActiveSpaces().filter(s => isActive(s, fix.time) && isNearby(s, fix) &&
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

/**
 * The reporting points nearby: a pole up to the printed altitude, with a pyramid that points down to the place.
 * Without an altitude the pyramid stands low above the ground.
 */
async function buildPoints(center) {
    const near = !app.map.extras.points ? [] : (app.points || []).filter(p => distance(p, center) < POINT_RANGE);
    const key = JSON.stringify([near.map(p => [p.id, p.lng, p.min, p.max]), format('altitude', 1000)]);
    if (key === points3d.key) return;
    const grounds = await Promise.all(near.map(getElevation));
    if (!isOn) return;
    const local = toLocal(center);
    const [poles, signs] = [new Lines(), new Solids()];
    const dark = toColor('#0b1015');
    const orange = toColor('#e07b00');
    const places = near.map((point, i) => {
        const [x, y] = local(point);
        const ground = (grounds[i] ?? 0) / FEET;
        const altitude = point.max ?? point.min;
        const top = altitude ? Math.max(altitude / FEET, ground + 50) : ground + POINT_HEIGHT;
        const color = point.isMandatory ? dark : orange;
        poles.add([x, y, ground - 20], [x, y, top], toColor('#ffffff', 0.85), 5);
        poles.add([x, y, ground - 20], [x, y, top], color, 2.5);
        const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => [x + dx * POINT_SIZE, y + dy * POINT_SIZE, top + POINT_SIZE * 1.6]);
        ring.forEach((p, k) => signs.triangle([x, y, top], p, ring[(k + 1) % 4], color.map((c, n) => (n < 3 ? Math.min(1, c + (k % 2) * 0.12) : c))));
        signs.quad(...ring, color);
        return { lng: point.lng, lat: point.lat, altitude: top + POINT_SIZE * 1.6, name: [point.label, formatPointLimits(point)].filter(Boolean).join('\n') };
    });
    scene.set('points', signs.data, center);
    scene.set('point-poles', poles.data, center, { isLine: true, isTransparent: true });
    points3d = {
        key, labels: places.map((place) => {
            const element = h('span', { class: 'space-label point-label', hidden: true }, place.name);
            element.place = place;
            return element;
        })
    };
    showLabels();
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
 * For each airspace ahead a place on its wall, the closest one in the direction of view. Inside of it there is none,
 * the warnings and the panel name it.
 * @param {number} level - Height of the names in m, as far as the airspace reaches
 */
function chooseLabels(fix, { altitude, direction }, level = altitude) {
    const found = (surroundings?.rings || []).flatMap(({ space, ring, color, lower, upper }) => {
        if (isInside(fix, ring.map(p => [p.lng, p.lat])) && altitude > lower(0) && altitude < upper(0)) return [];
        const places = samplePath([...ring, ring[0]], 0.4).map(p => ({ ...p, away: distance(fix, p), off: Math.abs(turn(direction, bearing(fix, p))) }));
        const best = places.filter(p => p.away > 0.5 && p.away < AIRSPACE_RANGE && p.off < 22).sort((a, b) => a.away - b.away)[0];
        if (!best) return [];
        const corner = Math.min(ring.length - 1, best.leg);
        return [{ space, color, ...best, altitude: Math.min(upper(corner), Math.max(lower(corner), level)) }];
    }).sort((a, b) => a.away - b.away);
    spaceLabels = found.slice(0, MAX_LABELS * 2).map((place) => {
        const element = h('span', { class: 'space-label', hidden: true }, describeAirspace(place.space));
        element.style.color = `rgb(${place.color.slice(0, 3).map(c => Math.round(c * 170)).join(' ')})`;
        element.place = place;
        return element;
    });
    showLabels();
}

function placeLabels() {
    const taken = [];
    const { clientWidth, clientHeight } = labels;
    // The waypoints come first, the closest ones before those behind them
    const order = (list) => list.map(element => ({ element, p: scene.project(element.place) })).sort((a, b) => (a.p?.distance ?? Infinity) - (b.p?.distance ?? Infinity));
    for (const { element, p } of [...order([...way3d.labels, ...circuit3d.labels]), ...order(points3d.labels)]) {
        element.hidden = !p || p.x < 0 || p.x > clientWidth || p.y < 40 || p.y > clientHeight || taken.some(q => Math.abs(q.x - p.x) < 90 && Math.abs(q.y - p.y + 26) < 40);
        if (element.hidden) continue;
        taken.push({ x: p.x, y: p.y - 26 });
        element.style.transform = `translate(-50%, -100%) translate(${Math.round(p.x)}px, ${Math.round(p.y - 8)}px)`;
    }
    const most = taken.length + MAX_LABELS;
    for (const element of spaceLabels) {
        const p = scene.project(element.place);
        const isFree = p && p.x > 60 && p.x < clientWidth - 60 && p.y > 20 && p.y < clientHeight - 20 &&
            taken.length < most && !taken.some(q => Math.abs(q.x - p.x) < 170 && Math.abs(q.y - p.y) < 44);
        element.hidden = !isFree;
        if (!isFree) continue;
        taken.push(p);
        element.style.transform = `translate(-50%, -50%) translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
    }
}
