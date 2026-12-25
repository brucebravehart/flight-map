// The state all parts of the workflow share.
//
// Every flight goes through the stages plan, brief, preflight, fly, log. Many flights can be planned or wait for their
// debriefing, but only one can be flown at a time.
//
// Flight record:
// { id, status: 'planned'|'flying'|'done', stage: the stage reached while planned, closed: true after the debriefing, created,
//   offBlock: ISO time, aircraftId, altitude (ft, for the waypoints without their own), variation (deg, east positive)|null for the one of the place,
//   route: [{ name, lng, lat, fieldId?, label?, remark?, frequency? (MHz), altitude? (ft) }], localMinutes: time in the air if it starts and ends at the same place, alternate: waypoint|null,
//   manualWind: { dir, speed }|null, legWinds: { key, winds, loaded }, highestGround: { key, value (ft) }, fuelOnBoard (l),
//   loads: { station index: kg }, persons, surface and runwayEnds: { departure, destination }, briefing, checks: { name: ISO time }, accepted: { point: ISO time },
//   checklists: { list index: [item index] }, activeLeg, direct: { from, to }|null,
//   inactive: { day, keys }|null, areas that the pilot has marked as not active, see flight/activity.js,
//   leastClearance: { key, value (ft), d (NM from the start) } above the ground,
//   phases: see flight/phases.js, radii: { departure, arrival, approach } (NM), phase: detected in flight, chosenPhase: { id, during },
//   reminders: see flight/reminders.js, turnBack: ISO time|null, cost: { fees, other, sharing }, previous: id of the flight before, expectedFuel (l), isSimulation,
//   times: { offBlock, takeoff, landing, onBlock }, landings, fuelUsed, notes, lessons }

import { AirfieldDirectory } from './airfields.js';

const OPEN_KEY = 'flighttrack_open_flight'; // Until the app is closed, to come back from the settings
const PILOT_KEY = 'flighttrack_pilot';

export const app = {
    storage: null,
    map: null, // MapManager
    fields: new AirfieldDirectory(),
    airspaces: [], // With the active areas of NOTAM and the DABS
    notices: [], // See flight/notam.js
    points: [], // Reporting points
    ownPoints: [], // Places saved by the pilot, see flight/places.js
    fieldNotes: new Map(),
    circuit: null, // Of the approach chart, shown near the airfield, see flight/places.js
    aircraft: [],
    logbook: [],
    flight: null, // The one shown in the panel and on the map
    active: null, // The one being flown
    stage: null, // The stage shown in the panel, kept while it is closed
    isRouting: false, // Plan shows the route and the map
    alert: null, // The warning that is shown in flight: { text, isSerious }, with the event 'alert'
    gps: null, // Latest state of the GpsTracker
    // Set by app.js
    showList: () => {},
    showFlight: () => {},
    showStage: () => {},
    newFlight: () => {},
    closePanel: () => {},
    simulate: () => {}
};

export const STAGES = [
    { id: 'plan', name: 'Plan', about: 'route, altitude and fuel' }, { id: 'brief', name: 'Brief', about: 'weather and official information' },
    { id: 'preflight', name: 'Preflight', about: 'aircraft, load and you' }, { id: 'fly', name: 'Fly' }, { id: 'log', name: 'Debrief', about: 'times, review and logbook' }
];

// 'flight' after every change of a flight, 'data' after airfields or airspaces were loaded, 'charts' when the list of
// PDF charts changes, 'tasks' when something else decides whether the next stage is open
export const events = new EventTarget();
export const emit = (name) => events.dispatchEvent(new Event(name));

export const getAircraft = (flight = app.flight) => app.aircraft.find(a => a.id === flight?.aircraftId) || null;
export const getPilot = () => JSON.parse(localStorage.getItem(PILOT_KEY) || '{}');
export const savePilot = (pilot) => localStorage.setItem(PILOT_KEY, JSON.stringify(pilot));

export async function loadContext() {
    const { storage } = app;
    const [aircraft, airspaces, logbook] = await Promise.all(['aircraft', 'airspaces', 'logbook'].map(s => storage.getAll(s)));
    Object.assign(app, { aircraft, airspaces, logbook });
    await app.fields.load(storage);
    // A simulation ends with the app
    const copies = (await storage.getAll('flights')).filter(f => f.isSimulation);
    for (const copy of copies) await deleteFlight(copy);
    const flights = await getFlights();
    const flying = flights.filter(f => f.status === 'flying').sort((a, b) => b.created.localeCompare(a.created));
    app.active = flying.shift() || null;
    for (const flight of flying) await storage.put('flights', Object.assign(flight, { status: 'done' })); // Only one can be flown
    const open = sessionStorage.getItem(OPEN_KEY);
    const id = copies.find(copy => copy.id === open)?.original || open;
    app.flight = app.active || flights.find(f => f.id === id) || null;
    emit('data');
    emit('flight');
}

// Only if the pilot has entered one
function readVariation() {
    const saved = localStorage.getItem('flighttrack_variation');
    return saved === null || saved === '' ? null : Number(saved);
}

export function createFlight() {
    const offBlock = new Date(Math.ceil((Date.now() + 1800000) / 1800000) * 1800000); // Next half hour
    return {
        id: `flight-${Date.now()}`,
        status: 'planned',
        stage: 'plan',
        created: new Date().toISOString(),
        offBlock: offBlock.toISOString(),
        aircraftId: localStorage.getItem('flighttrack_last_aircraft') || app.aircraft[0]?.id || null,
        altitude: 5500,
        variation: readVariation(),
        route: [],
        localMinutes: null,
        alternate: null,
        manualWind: null,
        legWinds: null,
        fuelOnBoard: null,
        loads: {},
        persons: 1,
        surface: {},
        runwayEnds: {},
        briefing: null,
        checks: {},
        accepted: {},
        checklists: {},
        phases: {},
        radii: {},
        reminders: [],
        activeLeg: 1,
        direct: null,
        times: {},
        landings: 0,
        fuelUsed: null,
        notes: '',
        lessons: ''
    };
}

// The same flight once more. What has to be fresh every time is left out: weather, checks, fuel, times and notes.
export function copyAsNew({ route, aircraftId, altitude, variation, alternate, loads, persons, phases, reminders }) {
    return { ...createFlight(), ...structuredClone({ route, aircraftId, altitude, variation: variation ?? null, alternate: alternate ?? null, loads: loads || {}, persons: persons || 1, phases: phases || {}, reminders: (reminders || []).map(r => ({ ...r, done: false })) }) };
}

/**
 * @returns {string} 'plan' | 'brief' | 'preflight' | 'fly' | 'log' | 'closed'
 */
export function getStage(flight) {
    if (flight.status === 'flying') return 'fly';
    if (flight.status === 'done') return flight.closed || app.logbook.some(e => e.id === flight.id) ? 'closed' : 'log';
    return flight.stage || 'plan';
}

// Every flight exists only once in memory. A download that finishes late must not overwrite newer changes.
const known = new Map();
function remember(flight) {
    if (!known.has(flight.id)) known.set(flight.id, flight);
    return known.get(flight.id);
}
export const getFlights = async () => (await app.storage.getAll('flights')).filter(f => !f.isSimulation).map(remember);

/**
 * Changes a flight and stores it
 */
export async function updateFlight(change = {}, flight = app.flight) {
    Object.assign(flight, change);
    known.set(flight.id, flight);
    emit('flight');
    if (!flight.isDeleted) await app.storage.put('flights', flight);
}

// null shows the normal map again, or the flight in the air
export function openFlight(flight) {
    app.flight = flight || app.active;
    if (app.flight) sessionStorage.setItem(OPEN_KEY, app.flight.id);
    else sessionStorage.removeItem(OPEN_KEY);
    emit('flight');
}

export async function deleteFlight(flight) {
    flight.isDeleted = true; // A download may still finish
    await Promise.all(['flights', 'tracks', 'ink'].map(store => app.storage.remove(store, flight.id)));
    await Promise.all(['tracks', 'photos'].map(store => app.storage.removeByPrefix(store, `${flight.id}#`)));
}

export function setRoute(route, activeLeg = 1) {
    return updateFlight({ route, activeLeg, direct: null });
}

// A new point on the way is flown at the altitude of the points around it
export function takeAltitude(waypoint, route, index) {
    const altitude = route[index]?.altitude ?? (index > 1 ? route[index - 1].altitude : undefined);
    if (altitude !== undefined) waypoint.altitude ??= altitude;
    return waypoint;
}

// Airfields become the new destination, other points go where they cause the smallest detour
export function addToRoute(waypoint, distance) {
    const { route, status } = app.flight;
    // In flight, the legs behind the aircraft don't change
    const next = status === 'flying' ? app.flight.activeLeg : 1;
    const hasDestination = route.length > 1 && route.at(-1).fieldId;
    if (waypoint.fieldId || !hasDestination) return setRoute([...route, takeAltitude({ ...waypoint }, route, route.length)], next);
    let best = { index: next, detour: Infinity };
    for (let i = next; i < route.length; i++) {
        const detour = distance(route[i - 1], waypoint) + distance(waypoint, route[i]) - distance(route[i - 1], route[i]);
        if (detour < best.detour) best = { index: i, detour };
    }
    return setRoute(route.toSpliced(best.index, 0, takeAltitude({ ...waypoint }, route, best.index)), next);
}

export const toWaypoint = (record) => ({
    name: record.ident, lng: record.lng, lat: record.lat, ...(record.kind === 'airfield' && { fieldId: record.id })
});
// "name" finds the airfield, "label" is the pilot's own name
export const getLabel = (waypoint) => waypoint.label || waypoint.name;
export const getField = (waypoint) => (waypoint?.fieldId && app.fields.byIdent.get(waypoint.name)) || null;
export const getRouteName = ({ route }) => (route.length ? [...new Set([route[0].name, route.at(-1).name])].join(' – ') : 'New flight');

export function emitData() {
    emit('data');
}
