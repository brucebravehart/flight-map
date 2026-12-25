// Phases while flying: which one it is, and what belongs to it (frequencies, charts, notes, checklist).
// Everything is suggested from the route. Only what the pilot changes is stored, in flight.phases[id]:
// { frequencies: [{ name, mhz }], charts: [chart id], icao, glider, notes, checklist: index|-1 }

import { getChartCorners } from './../chartGeometry.js';
import { app, getAircraft, getField } from './context.js';
import { distance, isInside, samplePath } from './nav.js';
import { getInformationAlong, RADIO } from './official.js';

// OurAirports has many spellings for the type of a frequency
const KINDS = [
    ['ATIS', /^ATIS/i], ['DEL', /^(DEL|CLD|CLR)/i], ['GND', /^(GND|GRN|GROUND|RMP|APRON)/i], ['TWR', /^(TWR|TOWER)/i],
    ['APP', /^(APP|APCH|ARR|A\/D|RAD\/APP|TERMINAL)/i], ['DEP', /^DEP/i], ['FIS', /^FIS/i],
    ['RADIO', RADIO]
];
const kindOf = ({ type }) => KINDS.find(([, pattern]) => pattern.test(type))?.[0] ?? null;
const CONTACT = ['TWR', 'RADIO'];
export const FLIGHT_PHASES = [
    { id: 'taxi', name: 'Before take-off', end: 'departure', types: ['ATIS', 'DEL', 'GND', ...CONTACT], checklist: /before take-?off|run-?up/i },
    { id: 'departure', name: 'Departure', end: 'departure', types: [...CONTACT, 'DEP', 'APP'], checklist: /^departure|after take-?off|climb/i },
    { id: 'cruise', name: 'En route', checklist: /cruise|en.?route/i },
    { id: 'arrival', name: 'Arrival', end: 'destination', types: ['ATIS', 'APP', ...CONTACT], checklist: /before landing|^approach|arrival/i },
    { id: 'approach', name: 'Landing', end: 'destination', types: CONTACT, checklist: /^landing/i },
    { id: 'parking', name: 'After landing', end: 'destination', types: ['GND', ...CONTACT], checklist: /after landing|parking|shut.?down/i }
];
const ORDER = FLIGHT_PHASES.map(p => p.id);
const KIND_NAMES = { DEL: 'Delivery', GND: 'Ground', TWR: 'Tower', APP: 'Approach', DEP: 'Departure', FIS: 'Information' };
export const RADII = { departure: 5, arrival: 12, approach: 4 }; // NM around the airfield
const LOW = 2500; // ft above the airfield
const CIRCUIT_TIME = 240000; // After this time near the airfield it is a flight in the circuit

/**
 * The phases in the air along the route, with the same distances from both airfields as in flight
 * @param {Array} samples - See getProfile() in terrain.js
 * @returns {Array} [{ id, name, from, to }] in NM from the start
 */
export function getPhaseSections(flight, samples) {
    const [start, end] = [flight.route[0], flight.route.at(-1)];
    const radii = getRadii(flight);
    const total = samples.at(-1).d;
    const isAway = (place, radius) => (s) => distance(s, place) > radius;
    const departure = samples.find(isAway(start, radii.departure))?.d ?? 0;
    // The last time the route comes this close
    const from = (radius) => Math.max(departure, samples.findLast(isAway(end, radius))?.d ?? 0);
    const borders = [0, departure, from(radii.arrival), from(radii.approach), total];
    return ['departure', 'cruise', 'arrival', 'approach'].map((id, i) => ({ id, name: getPhase(id).name, from: borders[i], to: borders[i + 1] })).filter(p => p.to - p.from > 0.1);
}

export const getPhase = (id) => FLIGHT_PHASES.find(p => p.id === id);
const sameField = (a, b) => Boolean(a && b) && distance(a, b) < 1;

// Where the flight ends. After a diversion this is the chosen airfield.
export function getEnd(flight) {
    const { route, direct } = flight;
    const isDiverted = direct?.to.fieldId && !route.some(w => sameField(w, direct.to));
    return isDiverted ? direct.to : route.at(-1) || null;
}

export function getRadii(flight) {
    const radii = { ...RADII, ...flight.radii };
    const total = flight.route.slice(1).reduce((sum, w, i) => sum + distance(flight.route[i], w), 0);
    if (total < 1) return { ...radii, arrival: radii.departure }; // Around the airfield only
    // On short routes the surroundings of both airfields must not overlap
    return {
        departure: Math.min(radii.departure, total * 0.4), arrival: Math.min(radii.arrival, total * 0.5), approach: Math.min(radii.approach, total * 0.3)
    };
}

/**
 * @param {object} flight - flight.phase is the phase so far, it keeps the result from jumping back and forth
 * @param {{ position, altitude: number|null, time: number, isAirborne: boolean }} now - Altitude in ft
 * @returns {string} id of the phase
 */
export function detectPhase(flight, { position, altitude, time, isAirborne }) {
    const { times, route, activeLeg, direct } = flight;
    const old = flight.phase;
    if (!times.takeoff) return 'taxi';
    if (!isAirborne) return 'parking';
    const end = getEnd(flight);
    if (!end) return 'cruise';

    const radii = getRadii(flight);
    const start = route[0];
    const isRoundTrip = sameField(start, end);
    const fromStart = distance(position, start);
    const toEnd = distance(position, end);
    const hasLeft = ORDER.indexOf(old) > ORDER.indexOf('departure') && old !== 'parking';
    if (!hasLeft && fromStart < radii.departure && (isRoundTrip || fromStart < toEnd)) {
        return isRoundTrip && time - Date.parse(times.takeoff) > CIRCUIT_TIME ? 'approach' : 'departure';
    }
    // Leaving a phase needs a little more distance than entering it
    const isWithin = (name, ...phases) => toEnd < radii[name] * (phases.includes(old) ? 1.3 : 1);
    // A round trip passes near its end before the last leg begins
    const isEnding = !isRoundTrip || Boolean(direct) || activeLeg >= route.length - 1 || ['arrival', 'approach'].includes(old);
    const elevation = getField(end)?.elevation ?? null;
    const isLow = altitude === null || elevation === null || altitude < elevation + LOW;
    if (isEnding && isWithin('approach', 'approach') && (isLow || old === 'approach')) return 'approach';
    if (isEnding && isWithin('arrival', 'arrival', 'approach')) return 'arrival';
    return 'cruise';
}

// --- What belongs to a phase ---

const nameFrequency = (f) => KIND_NAMES[kindOf(f)] || f.type.toUpperCase();

// One frequency of each kind, in the order they are needed
function suggestFrequencies(airfield, kinds, hasFallback = true) {
    const all = airfield.frequencies.filter(f => f.mhz && f.mhz !== 121.5);
    const found = kinds.map(kind => all.find(f => kindOf(f) === kind)).filter(Boolean);
    return (found.length || !hasFallback ? found : all.slice(0, 1)).map(f => ({ name: `${airfield.ident} ${nameFrequency(f)}`, mhz: f.mhz }));
}

// Who to call at an airfield
export const getContact = (airfield) => suggestFrequencies(airfield, CONTACT)[0] || null;

/**
 * The flight information service along the route: Zurich, Geneva or Basel, in the order of the flight
 * @returns {Array} [{ name, mhz }]
 */
export function getInformationStations({ route }) {
    const all = route.length > 1 ? route.slice(1).flatMap((to, i) => getInformationAlong(route[i], to, distance(route[i], to))) : [];
    return [...new Map(all.map(({ name, mhz }) => [name, { name, mhz }])).values()];
}

// Flight information, and the towers close to the route. They own the control zones.
let along = { key: null, frequencies: [] };
function suggestAlongRoute(flight) {
    const key = JSON.stringify([flight.route.map(w => [w.lng, w.lat]), app.fields.all.length]);
    if (along.key === key) return along.frequencies;
    const ends = [flight.route[0], flight.route.at(-1)];
    const found = new Map();
    for (const point of samplePath(flight.route, 5)) {
        for (const { airfield, distance: d } of app.fields.nearest(point, 3, f => f.frequencies.some(x => kindOf(x) === 'TWR'))) {
            if (d < 8 && !ends.some(w => w?.name === airfield.ident)) found.set(airfield.ident, airfield);
        }
    }
    const information = getInformationStations(flight);
    const list = [...information, ...ends.map(getField).filter(Boolean).flatMap(f => suggestFrequencies(f, ['FIS'], false)), ...[...found.values()].slice(0, 4).flatMap(f => suggestFrequencies(f, ['TWR']))];
    along = { key, frequencies: [...new Map(list.map(f => [f.mhz, f])).values()] };
    return along.frequencies;
}

/**
 * The charts of an airfield, and those of others on which it is. Of two pages of a PDF with the same area only the first.
 */
export function suggestCharts(waypoint, charts = app.map?.charts || []) {
    const corners = new Map(charts.map((chart) => {
        try {
            return [chart, getChartCorners(chart.config, chart.config.aspect ?? 0.7)]; // Most pages are upright, exact enough for this
        } catch {
            return [chart, null];
        }
    }));
    const isSame = (a, b) => a && b && a.every((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) < Math.hypot(a[0][0] - a[2][0], a[0][1] - a[2][1]) * 0.08);
    const found = charts.filter((chart) => {
        const { title, config } = chart;
        if (config.airport ? config.airport === waypoint.name : title.toUpperCase().includes(waypoint.name)) return true;
        return Boolean(corners.get(chart)) && isInside(waypoint, corners.get(chart));
    });
    const isRepeated = (chart) => found.some(o => o !== chart && o.config.pdf_name === chart.config.pdf_name && (o.config.page || 1) < (chart.config.page || 1) && isSame(corners.get(o), corners.get(chart)));
    return found.filter(chart => !isRepeated(chart)).map(c => c.id);
}

/**
 * @returns {{ waypoint, field, frequencies, charts, icao, glider, notes, checklist }} checklist is an index, -1 for none
 */
export function getPhaseSetup(flight, id) {
    const phase = getPhase(id);
    const planned = phase.end && (phase.end === 'departure' ? flight.route[0] : flight.route.at(-1));
    const waypoint = phase.end === 'destination' ? getEnd(flight) : planned;
    const field = getField(waypoint);
    // What was prepared for the planned destination doesn't fit another airfield
    const own = (waypoint === planned || sameField(waypoint, planned) ? flight.phases?.[id] : null) || {};
    const lists = getAircraft(flight)?.checklists || [];
    return {
        waypoint, field,
        frequencies: own.frequencies ?? (field ? suggestFrequencies(field, phase.types) : phase.end ? [] : suggestAlongRoute(flight)),
        charts: own.charts ?? (waypoint ? suggestCharts(waypoint) : []),
        icao: own.icao ?? false,
        glider: own.glider ?? false,
        notes: own.notes ?? '',
        checklist: own.checklist ?? lists.findIndex(l => phase.checklist.test(l.name))
    };
}

// The phase that counts now: the detected one, or the one chosen by hand until the next one is detected
export const getCurrentPhase = (flight) => (flight.chosenPhase?.during === flight.phase ? flight.chosenPhase.id : flight.phase) || 'taxi';

// Checklists that aren't part of a phase in flight have to be done before
export function getGroundChecklists(flight) {
    const used = ORDER.map(id => getPhaseSetup(flight, id).checklist);
    return (getAircraft(flight)?.checklists || []).map((list, index) => ({ ...list, index }))
        .filter(list => !used.includes(list.index) && list.items.length);
}
