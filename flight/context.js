// The state all steps of the workflow share. Everything belongs to one current flight.
//
// Flight record:
// { id, status: 'planned'|'flying'|'done', created, offBlock: ISO time, aircraftId, altitude (ft), variation (deg, east positive),
//   route: [{ name, lng, lat, fieldId? }], alternate: waypoint|null, manualWind: { dir, speed }|null, legWinds: { key, winds, loaded },
//   highestGround: { key, value (ft) }, fuelOnBoard (l), loads: { station index: kg }, persons, surface: { departure, destination }, briefing, checks: { name: ISO time },
//   checklists: { list index: [item index] }, activeLeg, direct: { from, to }|null,
//   times: { offBlock, takeoff, landing, onBlock }, landings, fuelUsed, notes, lessons }

import { AirfieldDirectory } from './airfields.js';

const CURRENT_KEY = 'flighttrack_current_flight';
const PILOT_KEY = 'flighttrack_pilot';

export const app = {
    storage: null,
    map: null, // MapManager
    fields: new AirfieldDirectory(),
    airspaces: [],
    aircraft: [],
    logbook: [],
    flight: null,
    gps: null, // Latest state of the GpsTracker
    showPhase: () => {} // Set by app.js
};

// 'flight' after every change of the current flight, 'data' after airfields or airspaces were loaded
export const events = new EventTarget();
const emit = (name) => events.dispatchEvent(new Event(name));

export const getAircraft = (flight = app.flight) => app.aircraft.find(a => a.id === flight.aircraftId) || null;
export const getPilot = () => JSON.parse(localStorage.getItem(PILOT_KEY) || '{}');
export const savePilot = (pilot) => localStorage.setItem(PILOT_KEY, JSON.stringify(pilot));

export async function loadContext() {
    const { storage } = app;
    const [aircraft, airspaces, logbook] = await Promise.all(['aircraft', 'airspaces', 'logbook'].map(s => storage.getAll(s)));
    Object.assign(app, { aircraft, airspaces, logbook });
    await app.fields.load(storage);
    const id = localStorage.getItem(CURRENT_KEY);
    app.flight = (id && await storage.get('flights', id)) || createFlight();
    if (app.flight.status === 'done') app.flight = createFlight();
    emit('data');
    emit('flight');
}

export function createFlight() {
    const offBlock = new Date(Math.ceil((Date.now() + 1800000) / 1800000) * 1800000); // Next half hour
    return {
        id: `flight-${Date.now()}`,
        status: 'planned',
        created: new Date().toISOString(),
        offBlock: offBlock.toISOString(),
        aircraftId: localStorage.getItem('flighttrack_last_aircraft') || app.aircraft[0]?.id || null,
        altitude: 5500,
        variation: Number(localStorage.getItem('flighttrack_variation') ?? 3), // About right for Switzerland
        route: [],
        alternate: null,
        manualWind: null,
        legWinds: null,
        fuelOnBoard: null,
        loads: {},
        persons: 1,
        surface: {},
        briefing: null,
        checks: {},
        checklists: {},
        activeLeg: 1,
        direct: null,
        times: {},
        landings: 0,
        fuelUsed: null,
        notes: '',
        lessons: ''
    };
}

/**
 * Changes the current flight and stores it
 */
export async function updateFlight(change = {}) {
    Object.assign(app.flight, change);
    localStorage.setItem(CURRENT_KEY, app.flight.id);
    emit('flight');
    await app.storage.put('flights', app.flight);
}

export function openFlight(flight) {
    app.flight = flight;
    localStorage.setItem(CURRENT_KEY, flight.id);
    emit('flight');
}

export function setRoute(route) {
    return updateFlight({ route, activeLeg: 1, direct: null });
}

// Airfields become the new destination, other points go where they cause the smallest detour
export function addToRoute(waypoint, distance) {
    const { route } = app.flight;
    const hasDestination = route.length > 1 && route.at(-1).fieldId;
    if (waypoint.fieldId || !hasDestination) return setRoute([...route, waypoint]);
    let best = { index: 1, detour: Infinity };
    for (let i = 1; i < route.length; i++) {
        const detour = distance(route[i - 1], waypoint) + distance(waypoint, route[i]) - distance(route[i - 1], route[i]);
        if (detour < best.detour) best = { index: i, detour };
    }
    return setRoute(route.toSpliced(best.index, 0, waypoint));
}

export const toWaypoint = (record) => ({
    name: record.ident, lng: record.lng, lat: record.lat, ...(record.kind === 'airfield' && { fieldId: record.id })
});
export const getField = (waypoint) => (waypoint?.fieldId && app.fields.byIdent.get(waypoint.name)) || null;
export const getRouteName = ({ route }) => (route.length ? [...new Set([route[0].name, route.at(-1).name])].join(' – ') : 'New flight');

export function emitData() {
    emit('data');
}
