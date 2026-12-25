// Flies the planned route with a made-up position, for learning and testing. It works on a copy of the flight, which is
// deleted at the end: no logbook, no landings, no track. The screen always says that it is a simulation.

import { button, h, toast } from './../ui.js';
import { computePlan, getAltitudeProfile } from './calculations.js';
import { getCircuitSlopes, getRunwayEnds, orientLines } from './circuits.js';
import { app, getAircraft, getField } from './context.js';
import { bearing, destination, distance, FEET, normalize, turn } from './nav.js';
import { chooseRunway, getCruise, getTopAltitude } from './performance.js';
import { findCircuit, findWind, getNote } from './places.js';
import { getElevation } from './terrain.js';

const SPEEDS = [1, 5, 20];
const INTERVALS = { 1: 1000, 5: 500, 20: 250 }; // ms. Faster flights need more positions, or the track would cut the corners.
const KNOTS = 1.94384;
const SAMPLE = 0.02; // NM between the points of the path
const TURN = 0.12; // NM before and after a corner where the aircraft turns its nose
const GLIDE = 320; // ft per NM, 3 degrees
const STEEPEST = 500; // ft per NM between the runway and the planned altitude
const FINAL = 1.2; // NM
const ROLL = 0.12; // NM until the aircraft lifts off
const STOP = 0.25; // NM from the touchdown until it stands
const LANDING_SPEED = 62; // kt
let timer = null;
let state = null;

export const isSimulating = () => Boolean(state);

// --- The path ---

/**
 * The longest runway, in the direction that fits the course, from its beginning to its end
 */
function findRunway(waypoint, course) {
    const field = getField(waypoint);
    const ways = (field?.runways || []).flatMap((runway) => {
        const [a, b] = getRunwayEnds(field, runway) || [];
        return a ? [{ length: runway.length || 0, ends: Math.abs(turn(bearing(a, b), course)) <= 90 ? [a, b] : [b, a] }] : [];
    });
    return ways.sort((a, b) => b.length - a.length)[0]?.ends || null;
}

// Smooth way between two places with the direction at both ends
function createCurve(from, fromCourse, to, toCourse) {
    const reach = distance(from, to) * 0.4;
    const [a, b] = [destination(from, fromCourse, reach), destination(to, toCourse + 180, reach)];
    const steps = Math.max(8, Math.ceil(distance(from, to) / 0.05));
    return Array.from({ length: steps + 1 }, (_, i) => {
        const s = i / steps;
        const mix = (key) => (1 - s) ** 3 * from[key] + 3 * (1 - s) ** 2 * s * a[key] + 3 * (1 - s) * s ** 2 * b[key] + s ** 3 * to[key];
        return { lng: mix('lng'), lat: mix('lat') };
    });
}

/**
 * The planned route exactly as it is drawn. Only close to the runways the path leaves it, for the take-off and the landing.
 */
function followRoute(flight, from, to) {
    const { route } = flight;
    const { at, total } = getAltitudeProfile(flight);
    const legs = route.slice(1).map((w, i) => ({ from: route[i], to: w, length: distance(route[i], w), course: bearing(route[i], w) })).filter(l => l.length > 0.01);
    const place = (d) => {
        let left = d;
        for (const leg of legs) {
            if (left <= leg.length || leg === legs.at(-1)) return { ...destination(leg.from, leg.course, left), course: leg.course };
            left -= leg.length;
        }
        return null;
    };
    const departure = findRunway(route[0], legs[0].course);
    const arrival = findRunway(route.at(-1), legs.at(-1).course);
    // Where the route begins and ends to count. Further away only if the planned altitude can't be reached before.
    const reach = (usual, isAtEnd) => {
        const height = (d) => (isAtEnd ? at(total - d) - to : at(d) - from);
        const d = Math.min(usual, total * 0.3, legs.at(isAtEnd ? -1 : 0).length * 0.6);
        return height(d) / d > STEEPEST ? Math.min(total * 0.4, height(d) / STEEPEST) : d;
    };
    const join = reach(2.5, false);
    const leave = total - reach(3, true);

    const points = [];
    const add = (list, planned) => list.forEach((p) => {
        if (!points.length || distance(points.at(-1), p) > 0.0005) points.push({ lng: p.lng, lat: p.lat, d: planned ? p.d : null });
        else if (planned) points.at(-1).d = p.d; // The take-off ends where the plan begins
    });
    const [start, joined, left] = [route[0], place(join), place(leave)];
    if (departure) {
        const course = bearing(...departure);
        const away = destination(departure[1], course, Math.min(0.3, join * 0.15));
        add([departure[0], ...createCurve(away, course, joined, joined.course)]);
    } else add([start]);
    // Every waypoint is a point of the path, so no corner is cut
    let corner = 0;
    const corners = legs.map(l => ({ lng: l.to.lng, lat: l.to.lat, d: (corner += l.length) })).filter(c => c.d > join && c.d < leave);
    add([{ ...joined, d: join }, ...corners, { ...left, d: leave }], true);
    let touchdown = null;
    if (arrival) {
        const course = bearing(...arrival);
        const final = destination(arrival[0], course + 180, Math.min(FINAL, (total - leave) * 0.4));
        add([...createCurve(left, left.course, final, course), arrival[0]]);
        touchdown = destination(arrival[0], course, 0.05);
        add([touchdown, destination(touchdown, course, Math.min(STOP, distance(...arrival) * 0.8))]);
    } else {
        touchdown = route.at(-1);
        add([touchdown, destination(touchdown, left.course, STOP)]);
    }
    return { points, touchdown, altitudeAt: at };
}

/**
 * Around the airfield on the circuit of the approach chart
 * @returns {object|null} null if there is none that begins and ends at the runway
 */
function followCircuit(flight, from) {
    const field = getField(flight.route[0]);
    const circuit = findCircuit(field);
    if (!circuit) return null;
    const usable = field.runways.map(r => ({ ...r, ends: getRunwayEnds(field, r) })).filter(r => r.ends);
    const wind = findWind(flight, field);
    const best = chooseRunway({ ...field, runways: usable }, wind);
    const ways = usable.flatMap(r => [r.ends, r.ends.toReversed()]);
    const found = ways.flatMap(([threshold, end]) => {
        const lines = joinCircuit(orientLines(circuit, field, getAircraft(flight), threshold.ident), end, threshold);
        if (!lines) return [];
        const course = bearing(threshold, end);
        const points = lines.flatMap(l => l.points);
        // The final has to lead to this runway, and not to its other end
        const isWrong = Math.abs(turn(course, bearing(points.at(-2), points.at(-1)))) > 60;
        return [{ threshold, end, course, lines, points, isWrong, isOther: Boolean(wind) && threshold.ident !== best?.ident, length: points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0) }];
    }).sort((a, b) => a.isWrong - b.isWrong || a.isOther - b.isOther || a.length - b.length);
    if (!found.length) return null;
    const { threshold, end, course, lines, points } = found[0];
    const touchdown = destination(threshold, course, 0.05);
    const altitude = lines.find(l => l.altitude)?.altitude ?? circuit.altitude ?? getNote(field.ident)?.circuitAltitude ?? from + 1000;
    // A wide turn if the circuit begins in another direction than the runway
    const [first, second] = points;
    const away = destination(end, course, 0.3);
    const start = Math.abs(turn(course, bearing(end, first))) > 45 ? createCurve(away, course, first, bearing(first, second)) : [];
    return {
        points: [threshold, end, ...start, ...points, threshold, touchdown, destination(touchdown, course, Math.min(STOP, distance(threshold, end) * 0.8))].map(({ lng, lat }) => ({ lng, lat, d: null })),
        touchdown, altitude
    };
}

const FIRST_GAP = 2.5; // NM from the runway to the first line, some charts draw the departure as another arrow
const TOUCH = 0.15; // NM between two lines that belong together
const LAST_GAP = 1.5; // NM to the runway, if an arrow points to it
const MAX_GAP = 1; // NM between two lines of a circuit, where the chart has an arrow or the number of the runway

/**
 * Puts the lines of a circuit in the order of the flight, from one place to another
 * @param {{ points: { lng, lat }[], altitude, isKnown }[]} lines - isKnown: only in this direction
 * @returns {Array|null} Lines in their direction of flight
 */
export function joinCircuit(lines, from, to) {
    const reverse = (line) => ({ ...line, points: line.points.toReversed() });
    const both = (line) => (line.isKnown ? [line] : [line, reverse(line)]);
    const getLength = ({ points }) => points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);
    const fits = (line) => distance(from, line.points[0]) < (line.isKnown ? FIRST_GAP : MAX_GAP) && distance(line.points.at(-1), to) < (line.isKnown ? LAST_GAP : MAX_GAP);
    // One line for everything. The shortest one is the inner circuit.
    const whole = lines.filter(l => getLength(l) > 2).sort((a, b) => getLength(a) - getLength(b)).flatMap(both).find(fits);
    if (whole) return [whole];
    const rest = new Set(lines.filter(l => getLength(l) > 0.5));
    const way = [];
    let position = from;
    while (rest.size) {
        const next = [...rest].flatMap(l => both(l).map(way => ({ line: l, way })))
            .map(o => ({ ...o, gap: distance(position, o.way.points[0]) })).sort((a, b) => a.gap - b.gap)[0];
        if (!next || next.gap > (!way.length && next.way.isKnown ? FIRST_GAP : MAX_GAP)) return null;
        way.push(next.way);
        rest.delete(next.line);
        position = next.way.points.at(-1);
        // Already close to the runway, but the next line may begin right here and lead closer
        const goesOn = [...rest].flatMap(both).some(l => distance(position, l.points[0]) < TOUCH && distance(l.points.at(-1), to) < distance(position, to));
        if (distance(position, to) < MAX_GAP / 2 && !goesOn) return way;
    }
    // The last piece of the final approach can be too short to be in the list
    return way.length && distance(position, to) < MAX_GAP ? way : null;
}

/**
 * The whole flight as a list of places, close together
 * @returns {Promise<Array|null>} [{ lng, lat, s (NM from the beginning), altitude, track, speed, isCorner }], null if
 *   there is no way to follow
 */
export async function createPath(flight) {
    const { route } = flight;
    const [from, to] = await Promise.all([route[0], route.at(-1)].map(async w => getField(w)?.elevation ?? await getElevation(w) ?? 1500));
    const isLocal = route.every(w => distance(w, route[0]) < 0.1);
    const way = isLocal ? followCircuit(flight, from) : followRoute(flight, from, to);
    return way && describePath(flight, way, from, to, isLocal);
}

function describePath(flight, { points, touchdown, altitudeAt, altitude: level }, from, to, isLocal) {
    const path = [];
    let s = 0;
    points.forEach((p, i) => {
        const before = points[i - 1];
        if (before) {
            const length = distance(before, p);
            const course = bearing(before, p);
            const isPlanned = before.d !== null && p.d !== null;
            for (let k = SAMPLE; k < length - SAMPLE / 2; k += SAMPLE) path.push({ ...destination(before, course, k), s: s + k, d: isPlanned ? before.d + k : null });
            s += length;
        }
        path.push({ ...p, s, isCorner: p.d !== null });
    });
    const total = s;
    const landing = path.reduce((best, p) => (p.s > total - 1 && distance(p, touchdown) < distance(best, touchdown) ? p : best), path.at(-1)).s;
    const first = path.find(p => p.d !== null);
    const last = path.findLast(p => p.d !== null);

    const aircraft = getAircraft(flight);
    const plan = computePlan(flight);
    const cruise = getCruise(aircraft, getTopAltitude(flight)).tas || 100;
    const climbSpeed = aircraft?.climbSpeed || 75;
    const circuit = getCircuitSlopes(aircraft);
    const ends = []; // Of the legs, with their ground speeds
    plan.legs.reduce((d, leg) => { ends.push([d + leg.distance, leg.groundSpeed || cruise]); return d + leg.distance; }, 0);
    const slope = last ? Math.max(GLIDE, (altitudeAt(last.d) - to) / Math.max(0.1, landing - last.s)) : GLIDE;

    let k = 0; // Both ends of the part that decides the direction
    let m = 0;
    return path.map((p) => {
        while (path[k].s < p.s - TURN) k++;
        while (m < path.length - 1 && path[m].s < p.s + TURN) m++;
        let altitude;
        if (p.s >= landing) altitude = to;
        else if (p.d !== null) altitude = altitudeAt(p.d);
        else if (first && p.s < first.s) altitude = from + (altitudeAt(first.d) - from) * Math.max(0, (p.s - ROLL) / (first.s - ROLL));
        else if (last) altitude = Math.min(altitudeAt(last.d), to + (landing - p.s) * slope);
        else altitude = Math.min(level, from + Math.max(0, p.s - ROLL) * circuit.up, to + (landing - p.s) * circuit.down);
        const left = landing - p.s;
        let speed;
        if (left <= 0) speed = LANDING_SPEED * Math.sqrt(Math.max(0, (total - p.s) / (total - landing)));
        else if (left < 1.5) speed = LANDING_SPEED;
        else if (isLocal || left < 5) speed = Math.min(85, cruise);
        else if (p.s < ROLL) speed = climbSpeed;
        else if (p.d === null || (plan.climb && p.d < plan.climb.distance)) speed = Math.min(climbSpeed, cruise);
        else speed = ends.find(([d]) => p.d <= d)?.[1] || cruise;
        return { lng: p.lng, lat: p.lat, s: p.s, altitude, speed, isCorner: p.isCorner, track: bearing(path[k], path[m]) };
    });
}

// --- The flight ---

/**
 * @param {Array} path - See createPath()
 * @param {Function} onState - Gets the same state as from the GpsTracker
 */
export function startSimulation(path, onState) {
    state = { path, index: 0, s: 0, speed: 0, factor: 5, time: Date.now(), wait: 4, onState };
    emitState();
    run();
}

function run() {
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden) step(); }, INTERVALS[state.factor]);
}

function step() {
    if (!state) return;
    // Small steps for the speed. The position at a waypoint is always reported, so the track has the same corners as the plan.
    const seconds = (state.factor * INTERVALS[state.factor]) / 1000;
    for (let left = seconds; left > 0; left -= 0.5) if (move(state, Math.min(0.5, left))) break;
    emitState();
}

/**
 * @returns {boolean} true if the aircraft has reached a waypoint
 */
export function move(s, seconds) {
    s.time += seconds * 1000;
    if (s.wait > 0) { // Standing at the beginning
        s.wait -= seconds;
        return false;
    }
    const { path } = s;
    const end = path.at(-1).s;
    if (s.s >= end) {
        s.speed = 0;
        return false;
    }
    // Braking is a part of the path, everything else takes its time
    const wanted = path[s.index].speed;
    s.speed = Math.max(4, s.speed + Math.max(-5, Math.min(3, wanted - s.speed)) * seconds);
    let next = s.s + (s.speed / 3600) * seconds;
    const corner = path.slice(s.index + 1, s.index + 12).find(p => p.isCorner && p.s > s.s && p.s <= next);
    if (corner) next = corner.s;
    s.s = Math.min(end, next);
    while (s.index < path.length - 2 && path[s.index + 1].s <= s.s) s.index++;
    if (s.s >= end) s.speed = 0;
    return Boolean(corner);
}

/**
 * Where the aircraft is on its path
 */
export function getPosition({ path, index, s }) {
    const [a, b] = [path[index], path[Math.min(index + 1, path.length - 1)]];
    const share = b.s > a.s ? Math.min(1, (s - a.s) / (b.s - a.s)) : 0;
    const mix = (key) => a[key] + (b[key] - a[key]) * share;
    return { lng: mix('lng'), lat: mix('lat'), altitude: mix('altitude'), track: normalize(a.track + turn(a.track, b.track) * share) };
}

function emitState() {
    const { speed, onState, time } = state;
    const { lng, lat, altitude, track } = getPosition(state);
    const fix = { lng, lat, accuracy: 5, altitude: altitude / FEET, speed: speed / KNOTS, time };
    onState({ status: 'live', age: 0, fix, track: speed > 3 ? track : null, trouble: 0 });
}

export function stopSimulation() {
    clearInterval(timer);
    timer = null;
    state = null;
}

// Always visible while it runs
export function createSimulationBar() {
    return h('div', { class: 'simulation-bar' }, h('b', {}, 'Simulation'),
        SPEEDS.map((factor) => {
            const element = button(`${factor}×`, {
                className: 'quiet', onClick: () => {
                    const all = [...element.parentNode.querySelectorAll('.btn')];
                    // Phones only have space for the current speed, a tap goes to the next one
                    const isAlone = all.every(b => b === element || !b.offsetWidth);
                    const chosen = isAlone ? (SPEEDS.indexOf(factor) + 1) % SPEEDS.length : SPEEDS.indexOf(factor);
                    state.factor = SPEEDS[chosen];
                    run();
                    all.forEach((b, i) => b.setAttribute('aria-pressed', String(i === chosen)));
                }
            });
            element.setAttribute('aria-pressed', String(factor === state?.factor));
            return element;
        }));
}

// The copy that is flown instead of the real flight
export function createCopy(flight) {
    return { ...structuredClone(flight), id: `simulation-${Date.now()}`, isSimulation: true, original: flight.id, checks: { ...flight.checks, filed: null } };
}

export const canSimulate = () => {
    if (app.active) toast('Another flight is in the air. End it first.', { type: 'error' });
    return !app.active;
};
