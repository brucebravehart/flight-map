// What belongs to a place: own notes about airfields, own points, the circuit, webcams, reporting points, search for towns

import { getBriefing, getReports } from './weather.js';
import { button, confirmDialog, field, h, selectField, toast } from './../ui.js';
import { options } from './../options.js';
import { liftCircuit, selectCircuit } from './circuits.js';
import { app, emit, events, getAircraft, getField, updateFlight } from './context.js';
import { loadPointNames } from './neighbours.js';
import { distance, formatDirection, samplePath } from './nav.js';
import { chooseRunway } from './performance.js';
import { getCurrentPhase, getEnd } from './phases.js';
import { format, formatPointLimits, unitField } from './../units.js';

const WEBCAMS = new URL('./../data/webcams.json', import.meta.url);
const CIRCUIT_DISTANCE = 1.2; // NM from the airfield to the closest line of its circuit

// --- Own notes ---

// { id: ident, text, fee, fuel, circuitSide, circuitAltitude (ft) }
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
            selectField('Circuit', note.circuitSide || '', [['', 'Not entered'], ['left', 'Left'], ['right', 'Right']], v => save({ circuitSide: v || null })),
            unitField('Circuit altitude', 'altitude', note.circuitAltitude ?? null, v => save({ circuitAltitude: v }))));
}

// --- Own points ---

// { id, name, remark, lng, lat }
export async function loadOwnPoints() {
    app.ownPoints = await app.storage.getAll('own_points');
    app.map.setOwnPoints(app.ownPoints);
}

export const ownToWaypoint = ({ name, remark, lng, lat }) => ({ name, lng, lat, ...(remark && { remark }) });

// A changed place has its new name in the open flight too
async function renameInRoute(before, { name, remark }) {
    const { flight } = app;
    const isSame = (w) => w && !w.fieldId && w.name === before.name && distance(w, before) < 0.01;
    if (!before.id || flight?.status === 'done' || !flight?.route.some(isSame)) return;
    const change = (w) => (isSame(w) ? { ...w, name, remark } : w);
    await updateFlight({ route: flight.route.map(change), reminders: (flight.reminders || []).map(r => ({ ...r, place: change(r.place) })) }, flight);
}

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
        else run(() => app.storage.put('own_points', { id: point.id, name: point.name, remark: point.remark, lng: point.lng, lat: point.lat }).then(() => {
            if (!app.map.extras.own) app.map.setExtra('own', true); // Otherwise it seems to be lost
            return renameInRoute(place, point);
        }), 'Place saved');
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
 * The circuits of an airfield as they are printed on its approach chart. Most of them in Switzerland are not standard, so
 * without a chart there is none.
 * @returns {{ chart: string, lines: { points: number[][], altitude: number|null }[], arrows }|null}
 */
export function findCircuit(airfield, charts = app.map?.charts || []) {
    const found = !airfield ? [] : charts.filter(({ circuits }) => circuits?.lines.some(
        ({ points }) => points.some(([lng, lat]) => distance(airfield, { lng, lat }) < CIRCUIT_DISTANCE)));
    const chart = found.find(c => c.config?.airport === airfield.ident) || found.find(c => c.title.toUpperCase().includes(airfield.ident)) || found[0];
    const flight = app.active || app.flight;
    return chart ? { chart: chart.title, ...selectCircuit(chart.circuits, flight ? getAircraft(flight) : null) } : null;
}

const KINDS = { single: 'single engine', multi: 'multi engine' };
const toLabel = ({ altitude, kind }) => [format('altitude', altitude), KINDS[kind]].filter(Boolean).join('\n');

// Puts a circuit on the map, the 3D view draws it at its height
function drawCircuit(airfield, circuit) {
    app.shownCircuit = circuit && { airfield, circuit };
    app.map.setCircuit(circuit && { ...circuit, lines: circuit.lines.map(l => ({ ...l, label: l.altitude && toLabel(l) })) });
    emit('circuit');
}

function getRunwayInUse(flight, airfield) {
    const wind = findWind(flight, airfield);
    return (wind && chooseRunway(airfield, wind)?.ident) || null;
}

/**
 * @param {object} circuit - See findCircuit()
 * @returns {object} See liftCircuit(), each line with a label
 */
export function getLiftedCircuit({ airfield, circuit }) {
    const flight = app.active || app.flight;
    const lifted = liftCircuit(circuit, airfield, flight ? getAircraft(flight) : null, getNote(airfield.ident)?.circuitAltitude ?? null, getRunwayInUse(flight, airfield));
    return { ...lifted, lines: lifted.lines.map(l => ({ ...l, label: toLabel(l) })) };
}

export function findWind(flight, airfield) {
    const briefing = getBriefing(flight);
    const report = getReports(briefing).find(m => m.ident === airfield.ident);
    if (report?.wind?.dir != null) return report.wind;
    const which = flight?.route.at(-1)?.name === airfield.ident ? 'destination' : flight?.route[0]?.name === airfield.ident ? 'departure' : null;
    return briefing?.places?.[which]?.surfaceWind || null;
}

export function describeCircuit({ chart, lines, altitude }) {
    const altitudes = [...new Set([...lines.map(l => l.altitude), altitude].filter(Boolean))].sort((a, b) => a - b).map(a => format('altitude', a));
    return `Circuit from the chart ${chart}${altitudes.length ? `, ${altitudes.join(' and ')}` : ''}`;
}

// Draws the circuit while arriving
let shown = null;
export function followCircuit() {
    const flight = app.active;
    const phase = flight && getCurrentPhase(flight);
    const airfield = phase && (['arrival', 'approach'].includes(phase) ? getField(getEnd(flight)) : phase === 'taxi' || phase === 'departure' ? getField(flight.route[0]) : null);
    const key = airfield ? JSON.stringify([airfield.ident, app.map.charts.map(c => [c.id, Boolean(c.circuits)]), format('altitude', 1000)]) : null;
    if (key === shown) return;
    shown = key;
    app.circuit = findCircuit(airfield);
    drawCircuit(airfield, app.circuit);
}

// On the ground, from the card of an airfield
export function showCircuit(airfield) {
    const circuit = findCircuit(airfield);
    if (!circuit) return;
    shown = null;
    drawCircuit(airfield, circuit);
    app.map.showPoints(circuit.lines.flatMap(l => l.points).map(([lng, lat]) => ({ lng, lat })), 14);
    toast(`${describeCircuit(circuit)}. Read the chart for its rules.`, { duration: 8000 });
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
    let points = await app.storage.getAll('points');
    loadPointNames(points, app.fields);
    // The charts of the pilot have the official ones. They replace all others of this airfield.
    for (const { ident, issue, points: official } of app.fields.facts.values()) {
        if (!official?.length) continue;
        const added = official.map(p => ({ ...p, id: `aip-${ident}-${p.ident}`, name: p.ident, field: ident, source: `AIP ${issue}` }));
        loadPointNames(added, app.fields);
        points = points.filter(p => p.field !== ident && !p.label.startsWith(`${ident} `)).concat(added);
    }
    app.points = points;
}

/**
 * "Compulsory reporting point, max 4500 ft"
 */
export function describePoint(point) {
    const kind = point.kind === 'inbound' ? 'Compulsory when arriving' : point.kind === 'request' ? 'Only on request' : point.isMandatory ? 'Compulsory reporting point' : 'Reporting point';
    return [kind, formatPointLimits(point)].filter(Boolean).join(', ');
}

export const pointToWaypoint = (p) => ({ name: p.label, lng: p.lng, lat: p.lat });

export function searchPoints(text, limit = 4) {
    const query = text.trim().toLowerCase();
    if (query.length < 2) return [];
    const own = app.ownPoints.filter(p => p.name.toLowerCase().includes(query)).slice(0, limit)
        .map(p => ({ ident: p.name, name: p.remark || 'My place', place: ownToWaypoint(p) }));
    return own.concat((app.points || []).filter(p => p.label.toLowerCase().startsWith(query) || p.name.toLowerCase().startsWith(query)).slice(0, limit)
        .map(p => ({ ...pointToWaypoint(p), ident: p.label, name: describePoint(p), point: p })));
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
for (const name of ['flight', 'charts']) events.addEventListener(name, () => { if (app.map) followCircuit(); });
