// What belongs to a place: own notes about airfields, own points, the circuit, webcams, reporting points, search for towns

import { button, confirmDialog, field, h, selectField, toast } from './../ui.js';
import { options } from './../options.js';
import { app, emit, events, getAircraft, getField } from './context.js';
import { loadPointNames } from './neighbours.js';
import { distance, formatDirection, samplePath } from './nav.js';
import { chooseRunway, getCircuit } from './performance.js';
import { getCurrentPhase, getEnd } from './phases.js';
import { format, unitField } from './../units.js';

const WEBCAMS = new URL('./../data/webcams.json', import.meta.url);
const CIRCUIT_HEIGHT = 1000; // ft, the usual height if nothing else is known

// --- Own notes ---

// { id: ident, text, fee, fuel, circuitSide, circuitHeight (ft) }
export const getNote = (ident) => app.fieldNotes?.get(ident) || null;

export async function loadNotes() {
    app.fieldNotes = new Map((await app.storage.getAll('field_notes')).map(n => [n.id, n]));
}

async function saveNote(ident, change) {
    const note = { id: ident, ...getNote(ident), ...change };
    app.fieldNotes.set(ident, note);
    await app.storage.put('field_notes', note);
    emit('notes');
}

/**
 * Form with the own notes, closed unless there is something in it
 */
export function createNoteForm(airfield) {
    const note = getNote(airfield.ident) || {};
    const hasNote = Boolean(note.text || note.fee);
    const save = (change) => saveNote(airfield.ident, change).catch((err) => { console.error(err); toast('Not saved.', { type: 'error' }); });
    return h('details', { open: hasNote, class: 'field-note' }, h('summary', {}, 'My notes'),
        h('label', { class: 'field' }, h('span', {}, 'Fuel, restaurant, noise rules, parking'),
            h('textarea', { rows: 3, value: note.text || '', onchange: e => save({ text: e.target.value.trim() }) })),
        h('div', { class: 'fields' },
            field('Landing fee', note.fee, v => save({ fee: v }), { type: 'number' }),
            selectField('Circuit', note.circuitSide || '', [['', 'Left, not checked'], ['left', 'Left'], ['right', 'Right']], v => save({ circuitSide: v || null })),
            unitField('Circuit altitude', 'altitude', note.circuitAltitude ?? null, v => save({ circuitAltitude: v }))));
}

// --- Own points ---

// { id, name, remark, lng, lat }
export async function loadOwnPoints() {
    app.ownPoints = await app.storage.getAll('own_points');
    app.map.setOwnPoints(app.ownPoints);
}

export const ownToWaypoint = ({ name, remark, lng, lat }) => ({ name, lng, lat, ...(remark && { remark }) });

/**
 * Saves a place, or changes a saved one
 * @param {object} place - { lng, lat } and what is already known
 */
export function openOwnPoint(place) {
    const point = { id: `own-${Date.now()}`, name: '', remark: '', ...place };
    const error = h('p', { class: 'error-text', role: 'alert' });
    const run = async (action, text) => {
        try {
            await action();
            await loadOwnPoints();
            dialog.close();
            toast(text);
        } catch (err) {
            console.error(err);
            toast('Not saved.', { type: 'error' });
        }
    };
    const save = () => {
        if (!point.name) error.textContent = 'Enter a name.';
        else run(() => app.storage.put('own_points', { id: point.id, name: point.name, remark: point.remark, lng: point.lng, lat: point.lat }), 'Place saved');
    };
    const remove = async () => {
        if (await confirmDialog({ title: 'Delete this place?', text: point.name, confirm: 'Delete', danger: true })) run(() => app.storage.remove('own_points', point.id), 'Place deleted');
    };
    const dialog = h('dialog', { class: 'confirm' },
        h('h2', {}, place.id ? 'Change this place' : 'Save this place'),
        h('div', { class: 'stack' },
            field('Name', point.name, (v) => { point.name = v.trim(); }, { maxLength: 24 }),
            field('Remark', point.remark, (v) => { point.remark = v.trim(); }, { maxLength: 200 })), error,
        h('div', { class: 'button-row' }, place.id && button('Delete', { className: 'danger', onClick: remove }),
            button('Cancel', { onClick: () => dialog.close() }), button('Save', { className: 'primary', onClick: save })));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}

// --- Towns, mountains and other places ---

const PLACES = 'https://api3.geo.admin.ch/rest/services/api/SearchServer';

/**
 * @param {object} answer - Of the search of swisstopo: "<i>Summit</i> <b>Rigi Kulm</b> (SZ) - Arth"
 * @returns {Array} { ident, name, place: { name, lng, lat } }
 */
export function parsePlaces({ results = [] }) {
    return results.flatMap(({ attrs }) => {
        const label = new DOMParser().parseFromString(attrs.label, 'text/html').body;
        const text = (selector) => label.querySelector(selector)?.textContent.trim() || '';
        const name = text('b') || label.textContent.trim();
        const rest = label.textContent.replace(text('i'), '').replace(name, '').replace(/^\s*(\([A-Z]{2}\))?[\s-]*(.*)$/s, '$2 $1').trim();
        if (!name || !Number.isFinite(attrs.lon) || !Number.isFinite(attrs.lat)) return [];
        return [{ ident: name, name: [text('i'), rest].filter(Boolean).join(', '), place: { name: name.slice(0, 24), lng: attrs.lon, lat: attrs.lat } }];
    });
}

// Only Switzerland, needs a connection
export async function searchPlaces(text, signal) {
    const params = new URLSearchParams({ searchText: text, type: 'locations', origins: 'gazetteer,gg25,zipcode', sr: 4326, limit: 6, lang: options.language });
    const response = await fetch(`${PLACES}?${params}`, { signal });
    if (!response.ok) throw new Error(`swisstopo: ${response.status}`);
    return parsePlaces(await response.json());
}

// --- Circuit ---

/**
 * Circuit at an airfield for the wind, as a suggestion
 * @returns {{ ident, side, altitude, isChecked, line, labels }|null}
 */
export function planCircuit(airfield, wind) {
    const end = airfield && chooseRunway(airfield, wind);
    if (!end || !end.runway.length) return null;
    const note = getNote(airfield.ident) || {};
    const side = note.circuitSide || 'left';
    const altitude = note.circuitAltitude ?? (airfield.elevation === null ? null : Math.ceil((airfield.elevation + CIRCUIT_HEIGHT) / 100) * 100);
    const center = getRunwayCenter(airfield, end.runway);
    return { ident: end.ident, heading: end.heading, side, altitude, isChecked: Boolean(note.circuitSide && note.circuitAltitude), ...getCircuit(center, end.heading, end.runway.length, side) };
}

// The ends are only known in newer data, otherwise the airfield itself has to do
function getRunwayCenter(airfield, runway) {
    const known = runway.ends.filter(e => e.lng !== undefined);
    return known.length === 2 ? { lng: (known[0].lng + known[1].lng) / 2, lat: (known[0].lat + known[1].lat) / 2 } : { lng: airfield.lng, lat: airfield.lat };
}

export function findWind(flight, airfield) {
    const report = flight?.briefing?.metars?.find(m => m.ident === airfield.ident);
    if (report?.wind?.dir != null) return report.wind;
    const which = flight?.route.at(-1)?.name === airfield.ident ? 'destination' : flight?.route[0]?.name === airfield.ident ? 'departure' : null;
    return flight?.briefing?.places?.[which]?.surfaceWind || null;
}

export const describeCircuit = (c) => `Circuit ${c.side} for runway ${c.ident}${c.altitude ? `, ${format('altitude', c.altitude)}` : ''}`;

// Draws the circuit while arriving
let shown = null;
export function followCircuit() {
    const flight = app.active;
    const phase = flight && getCurrentPhase(flight);
    const airfield = phase && (['arrival', 'approach'].includes(phase) ? getField(getEnd(flight)) : phase === 'taxi' || phase === 'departure' ? getField(flight.route[0]) : null);
    const key = airfield ? JSON.stringify([airfield.ident, getNote(airfield.ident), flight.briefing?.loaded]) : null;
    if (key === shown) return;
    shown = key;
    app.circuit = airfield ? planCircuit(airfield, findWind(flight, airfield)) : null;
    app.map.setCircuit(app.circuit);
}

// On the ground, from the card of an airfield
export function showCircuit(airfield) {
    const circuit = planCircuit(airfield, findWind(app.flight, airfield));
    if (!circuit) return toast('The runways of this airfield are unknown.', { type: 'error' });
    shown = null;
    app.map.setCircuit(circuit);
    app.map.showPoints(circuit.line.map(([lng, lat]) => ({ lng, lat })), 14);
    toast(`${describeCircuit(circuit)}. ${circuit.isChecked ? 'From your notes.' : 'A standard circuit, check the approach chart.'}`, { duration: 8000 });
}

// --- Webcams ---

let webcams = null;
export function loadWebcams() {
    webcams ??= fetch(WEBCAMS).then((response) => {
        if (!response.ok) throw new Error(`Webcams: ${response.status}`);
        return response.json();
    }).then(({ cams }) => cams.map(([name, lng, lat, url], i) => ({ id: i, name, lng, lat, url }))).catch((err) => {
        webcams = null;
        throw err;
    });
    return webcams;
}

export const webcamsToGeoJson = (cams) => ({
    type: 'FeatureCollection',
    features: cams.map(c => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lng, c.lat] }, properties: { id: c.id, name: c.name } }))
});

export function createWebcamCard() {
    const card = h('div', { class: 'card' }, h('h3', {}, 'Webcams along the route'));
    const { route } = app.flight;
    loadWebcams().then((cams) => {
        const way = samplePath(route, 2);
        const found = cams.map((c) => {
            const nearest = way.reduce((best, p) => { const d = distance(p, c); return d < best.off ? { off: d, d: p.d } : best; }, { off: Infinity, d: 0 });
            return { ...c, ...nearest };
        }).filter(c => c.off < 6).sort((a, b) => a.d - b.d).slice(0, 25);
        card.append(found.length ? h('ul', { class: 'leg-list' }, found.map(c => h('li', {},
            h('span', { class: 'grow' }, h('b', {}, c.name), h('small', { class: 'secondary-text' }, `After ${format('distance', c.d)}, ${format('distance', c.off)} beside the route`)),
            h('a', { class: 'btn', href: c.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open')))) : h('p', { class: 'secondary-text' }, 'None known within 6 NM of the route.'),
        h('p', { class: 'small secondary-text' }, 'From OpenStreetMap. Look at the time in the picture, some cameras are old or broken.'));
    }).catch((err) => {
        console.warn(err);
        card.append(h('p', { class: 'secondary-text' }, 'The list could not be loaded.'));
    });
    return card;
}

// --- Reporting points ---

export async function loadPoints() {
    const points = await app.storage.getAll('points');
    loadPointNames(points, app.fields);
    app.points = points;
}

export const pointToWaypoint = (p) => ({ name: p.label, lng: p.lng, lat: p.lat });

export function searchPoints(text, limit = 4) {
    const query = text.trim().toLowerCase();
    if (query.length < 2) return [];
    const own = app.ownPoints.filter(p => p.name.toLowerCase().includes(query)).slice(0, limit)
        .map(p => ({ ident: p.name, name: p.remark || 'My place', place: ownToWaypoint(p) }));
    return own.concat((app.points || []).filter(p => p.label.toLowerCase().startsWith(query) || p.name.toLowerCase().startsWith(query)).slice(0, limit)
        .map(p => ({ ...pointToWaypoint(p), ident: p.label, name: p.isMandatory ? 'Compulsory reporting point' : 'Reporting point', point: p })));
}

// "2 NM north of LSZB", for the radio and emergencies
export function describePosition(position) {
    const nearest = app.fields.nearest(position, 1)[0];
    if (!nearest) return null;
    const names = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    const { airfield, distance: d } = nearest;
    const direction = (Math.atan2((position.lng - airfield.lng) * Math.cos((airfield.lat * Math.PI) / 180), position.lat - airfield.lat) * 180) / Math.PI;
    const name = airfield.city || airfield.name;
    return d < 1 ? `overhead ${name}` : `${format('distance', d)} ${names[Math.round(((direction + 360) % 360) / 45) % 8]} of ${name}`;
}

export const getCallsign = (flight) => getAircraft(flight)?.registration || 'callsign';
export const headingText = (d) => `${formatDirection(d)}°`;
for (const name of ['flight', 'notes']) events.addEventListener(name, () => { if (app.map) followCircuit(); });
