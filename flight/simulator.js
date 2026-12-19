// Flies the planned route with a made-up position, for learning and testing. It works on a copy of the flight, which is
// deleted at the end: no logbook, no landings, no track. The screen always says that it is a simulation.

import { button, h, toast } from './../ui.js';
import { app, getAircraft, getField } from './context.js';
import { bearing, destination, distance, FEET, normalize, turn } from './nav.js';
import { getCircuit, getCruise, getLimits } from './performance.js';

const STEP = 1000; // ms
const SPEEDS = [1, 5, 20];
const KNOTS = 1.94384;
let timer = null;
let state = null;

export const isSimulating = () => Boolean(state);

const FINAL = 2; // NM, length of the final approach

/**
 * The longest runway, in the direction that fits the course, from its beginning to its end
 */
function findRunway(waypoint, course) {
    const ways = (getField(waypoint)?.runways || []).flatMap(({ ends, length }) => {
        const [a, b] = ends;
        return Number.isFinite(a?.lng) && Number.isFinite(b?.lng) ? [{ length: length || 0, ends: Math.abs(turn(bearing(a, b), course)) <= 90 ? [a, b] : [b, a] }] : [];
    });
    return ways.sort((a, b) => b.length - a.length)[0]?.ends || null;
}

/**
 * The whole way: along the runway, the route and the runway of the destination
 */
function createWay(flight) {
    const start = flight.route[0];
    const end = flight.route.at(-1);
    const middle = flight.route.slice(1, -1);
    if (distance(start, end) < 0.1 && !middle.length) {
        // Around the airfield
        const field = getField(start);
        const runway = field?.runways.find(r => r.ends[0]?.heading != null);
        const [a, b] = runway?.ends || [];
        const center = Number.isFinite(a?.lng) && Number.isFinite(b?.lng) ? { lng: (a.lng + b.lng) / 2, lat: (a.lat + b.lat) / 2 } : start;
        const { line } = getCircuit(center, runway?.ends[0].heading ?? 0, runway?.length || 800);
        return line.map(([lng, lat]) => ({ lng, lat }));
    }
    const departure = findRunway(start, bearing(start, middle[0] || end));
    const arrival = findRunway(end, bearing(middle.at(-1) || start, end));
    let landing = [end];
    if (arrival) {
        const course = bearing(...arrival);
        landing = [destination(arrival[0], normalize(course + 180), FINAL), destination(arrival[0], course, 0.2)];
    }
    return [...(departure || [start]), ...middle, ...landing];
}

/**
 * @param {Function} onState - Gets the same state as from the GpsTracker
 */
export function startSimulation(flight, onState) {
    const way = createWay(flight);
    const aircraft = getAircraft(flight);
    const cruise = getCruise(aircraft, flight.altitude).tas || 100;
    const elevation = (w) => getField(w)?.elevation ?? 1500;
    state = {
        way, leg: 1, position: { ...way[0] }, track: bearing(way[0], way[1]), speed: 0, cruise,
        altitude: elevation(flight.route[0]), from: elevation(flight.route[0]), to: elevation(flight.route.at(-1)), target: flight.altitude, limits: getLimits(flight.route),
        factor: 5, time: Date.now(), wait: 4, onState
    };
    emitState();
    timer = setInterval(() => { if (!document.hidden) step(); }, STEP);
}

function step() {
    const s = state;
    if (!s) return;
    // Small steps, so turns and waypoints also fit at 20 times the speed
    for (let i = 0; i < s.factor; i++) move(s, STEP / 1000);
    emitState();
}

function move(s, seconds) {
    s.time += seconds * 1000;
    if (s.wait > 0) { // Standing at the beginning
        s.wait -= seconds;
        return;
    }
    const target = s.way[s.leg];
    const left = s.way.slice(s.leg).reduce((sum, w, i) => sum + (i ? distance(s.way[s.leg + i - 1], w) : distance(s.position, w)), 0);
    if (!target || s.isDone) {
        s.speed = Math.max(0, s.speed - 4 * seconds);
        return;
    }
    const isAirborne = s.altitude > (left < 1 ? s.to : s.from) + 5 || s.hasFlown;
    // Descends at about 5 degrees, so that it arrives at the height of the runway
    const allowed = s.to + Math.max(0, left - 0.15) * 550;
    const planned = s.limits.reduce((altitude, { min, max, waypoint }) => {
        const away = distance(s.position, waypoint);
        const lower = max === null ? altitude : Math.min(altitude, max + away * 400);
        return min === null ? lower : Math.max(lower, min - away * 300);
    }, s.target);
    const wanted = Math.min(Math.max(planned, s.from + 800), allowed);
    const rate = s.speed > 55 ? Math.max(-1000, Math.min(800, (wanted - s.altitude) * 6)) : 0;
    s.altitude += (rate / 60) * seconds;
    if (s.altitude > s.from + 100) s.hasFlown = true;
    const wantedSpeed = !isAirborne ? 65 : left < 2 ? 65 : left < 5 ? 85 : s.cruise;
    s.speed += Math.max(-3, Math.min(3, wantedSpeed - s.speed)) * seconds;
    const course = bearing(s.position, target);
    const rest = distance(s.position, target);
    const change = turn(s.track, course);
    s.track = normalize(s.track + Math.max(-6 * seconds, Math.min(6 * seconds, change)));
    const d = (s.speed / 3600) * seconds;
    if (rest <= Math.max(d, s.leg < s.way.length - 1 ? 0.15 : 0.02)) {
        s.leg++;
        if (s.leg >= s.way.length) {
            s.isDone = true;
            s.altitude = s.to;
        }
    }
    Object.assign(s.position, destination(s.position, s.track, d));
}

function emitState() {
    const { position, altitude, speed, track, onState, time } = state;
    const fix = { ...position, accuracy: 5, altitude: altitude / FEET, speed: speed / KNOTS, time };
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
                    state.factor = factor;
                    element.parentNode.querySelectorAll('.btn').forEach(b => b.setAttribute('aria-pressed', String(b === element)));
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
