// Stage 1: route, times, fuel, terrain and airspaces

import { createAircraftPicture } from './../aircraftPicture.js';
import { button, confirmDialog, createProgressBar, downloadFile, field, h, selectField, setCodeInput, toast } from './../ui.js';
import { createInactiveTest } from './activity.js';
import { findCrossings, formatLimits } from './airspaces.js';
import { describeNavaid, longestRunway } from './airfields.js';
import { computePlan, describeUnknownAirspaces, getAltitudeProfile, getProfileKey, getRouteKey, getVariation, getWindKey } from './calculations.js';
import { createAltitudeCard, createReturnCard, useOneAltitude } from './advice.js';
import {
    addToRoute, app, createFlight, deleteFlight, emitData, events, getAircraft, getField, getLabel, getRouteName, setRoute, toWaypoint, updateFlight
} from './context.js';
import { downloadFlightData, isDownloading } from './flightData.js';
import { hasNeighbours } from './neighbours.js';
import { joinNotices } from './notam.js';
import { findOnRoute, loadObstacles, OBSTACLE_NAMES } from './obstacles.js';
import { searchPlaces, searchPoints } from './places.js';
import { createRoutesCard } from './routes.js';
import { distance, formatClock, formatDirection, formatDuration, parsePosition } from './nav.js';
import { getInformationAlong } from './official.js';
import { createPhaseEditor } from './phaseEditor.js';
import { createSideViewCard, findLeastClearance } from './sideView.js';
import { createReadyCard } from './prepare.js';
import { createReminderCard } from './reminders.js';
import { createTasksCard } from './tasks.js';
import { getAltitudes, getLegAltitudes } from './performance.js';
import { changeRoute, offerUndo } from './undo.js';
import { getProfile } from './terrain.js';
import { t } from './../translate.js';
import { format, formatNumber, toUnit, unitField, unitOf } from './../units.js';
import { fetchForecast, formatWind } from './weather.js';

const $ = (id) => document.getElementById(id);
const DOUBLE_TAP = 600; // ms
let lastRemoved = 0;

const AIRSPACE_MARGIN = 300; // ft
let profile = { key: null, samples: null }; // Also "loading", the promise of the samples

/**
 * First part of Plan: the route, next to the map
 */
export function renderRouteEditor(root, signal) {
    const data = h('div');
    const route = h('div', { class: 'card' });
    const summary = h('div');
    const picture = h('div', { class: 'stack' });
    root.append(data, route, summary, picture, createRoutesCard());
    const refresh = () => {
        renderRoute(route);
        const plan = computePlan();
        const isPlanned = app.flight.route.length > 1;
        summary.replaceChildren(...(isPlanned ? [h('div', { class: 'card' },
            h('div', { class: 'value-row' }, h('span', {}, 'Distance'), h('b', {}, format('distance', plan.distance))),
            plan.minutes && h('div', { class: 'value-row' }, h('span', {}, 'Time'), h('b', {}, formatDuration(plan.minutes))))] : []));
        loadWinds();
        showProfile();
        loadProfile(() => !signal.aborted && showProfile());
    };
    // What the altitudes mean, while they are set. The split view shows the same, but larger.
    const showProfile = () => {
        const isShown = app.flight.route.length > 1 && distance(app.flight.route[0], app.flight.route[1]) > 0.1 && $('split-panel').hidden;
        picture.replaceChildren(...(isShown ? [createSideViewCard(profile.samples, { width: 340, height: 230 })] : []));
    };
    const refreshData = () => {
        data.replaceChildren(...(app.fields.isEmpty ? [createDataCard()] : []));
        refresh();
    };
    refreshData();
    events.addEventListener('flight', refresh, { signal });
    events.addEventListener('data', refreshData, { signal });
    events.addEventListener('split', showProfile, { signal });
}

/**
 * Second part of Plan: everything that doesn't need the map
 */
export function renderPlan(root, signal) {
    const results = h('div', { class: 'stack' });
    const alternate = h('div', { class: 'wide', 'data-place': 'alternate' });
    const picture = h('div');
    const variation = h('p', { class: 'secondary-text small' });
    const { flight } = app;

    const wind = flight.manualWind || {};
    const setWind = (change) => {
        Object.assign(wind, change);
        const isSet = wind.dir != null && wind.speed != null;
        if (isSet || flight.manualWind) updateFlight({ manualWind: isSet ? { ...wind } : null });
    };
    const altitudes = h('span', { class: 'grow' });
    const start = h('p', { class: 'secondary-text small wide' });
    const offBlock = field('Departure, off-block (UTC)', flight.offBlock.slice(0, 16), (value) => {
        if (value) updateFlight({ offBlock: new Date(`${value}Z`).toISOString() });
    }, { type: 'datetime-local', 'data-place': 'offBlock' });

    root.append(
        createTasksCard('plan', signal),
        h('div', { class: 'card fields' },
            h('div', { class: 'wide' }, offBlock, start),
            app.aircraft.length
                ? h('div', { class: 'wide row aircraft-choice', 'data-place': 'aircraft' }, picture, selectField('Aircraft', flight.aircraftId, app.aircraft.map(a => [a.id, a.registration]), (id) => {
                    localStorage.setItem('flighttrack_last_aircraft', id);
                    // Fuel and load belong to the aircraft
                    const { aircraftId, loads, fuelOnBoard } = app.flight;
                    updateFlight({ aircraftId: id, loads: {}, fuelOnBoard: null });
                    if (fuelOnBoard !== null || Object.keys(loads).length) offerUndo('Another aircraft: enter fuel and load again.', () => {
                        if (flight.isDeleted || flight.status !== 'planned') return;
                        localStorage.setItem('flighttrack_last_aircraft', aircraftId);
                        const select = root.querySelector('.aircraft-choice select');
                        if (select) select.value = aircraftId;
                        updateFlight({ aircraftId, loads, fuelOnBoard }, flight).then(() => {
                            if (app.flight === flight && app.stage !== 'plan') app.showStage(app.stage); // Its fields show the values from before
                        });
                    });
                }))
                : h('a', { class: 'btn primary', href: './settings/aircraft/?new', 'data-place': 'aircraft' }, 'Add your aircraft'),
            h('div', { class: 'wide row', 'data-place': 'altitude' }, altitudes, button('Change', { onClick: () => app.showStage('plan', true) })),
            alternate,
            h('details', { class: 'wide' },
                h('summary', {}, 'Wind and variation'),
                h('p', { class: 'secondary-text small' }, 'The forecast wind is loaded automatically. Enter your own wind to replace it.'),
                h('div', { class: 'fields' },
                    field('Wind from', wind.dir, dir => setWind({ dir }), { type: 'number', unit: '°T', max: 360 }),
                    unitField('Wind speed', 'speed', wind.speed, speed => setWind({ speed })),
                    field('Variation, east positive', flight.variation, (v) => {
                        if (v === null) localStorage.removeItem('flighttrack_variation');
                        else localStorage.setItem('flighttrack_variation', v);
                        updateFlight({ variation: v });
                    }, { type: 'number', unit: '°', min: -180, max: 180, placeholder: 'Automatic' })
                ), variation)),
        createPhaseEditor(signal), createReminderCard(() => flight, signal), createAltitudeCard(), results, createReadyCard(signal, false),
        h('div', { class: 'button-row' }, button('Plan the next leg', { iconName: 'plus', onClick: planNextLeg }), button('Try in the simulator', { iconName: 'plane', onClick: () => app.simulate() })),
        button('Delete this flight', {
            className: 'danger', iconName: 'trash', onClick: async () => {
                if (!await confirmDialog({ title: 'Delete this flight?', text: getRouteName(app.flight), confirm: 'Delete', danger: true })) return;
                await deleteFlight(app.flight);
                app.showList();
            }
        })
    );

    const refresh = () => {
        renderAlternate(alternate);
        start.textContent = t(describeStart(flight));
        altitudes.replaceChildren(h('b', {}, 'Altitudes'), h('small', { class: 'secondary-text altitude-list' }, describeAltitudes(flight)));
        variation.textContent = describeVariation(flight);
        picture.replaceChildren(...(getAircraft() ? [createAircraftPicture(getAircraft())] : []));
        renderResults(results);
        loadWinds();
        loadProfile(() => !signal.aborted && renderResults(results));
    };
    loadObstacles().then(() => !signal.aborted && renderResults(results)).catch(err => console.warn(err));
    refresh();
    events.addEventListener('flight', refresh, { signal });
    events.addEventListener('data', refresh, { signal });
}

function describeAltitudes(flight) {
    const altitudes = getAltitudes(flight);
    return flight.route.length > 1 ? flight.route.slice(1).map((w, i) => `${getLabel(w)} ${format('altitude', altitudes[i + 1])}`).join(', ') : 'Needs a route.';
}

// All times are in UTC, but the pilot lives by the clock on the wall
function describeStart({ offBlock }) {
    const time = new Date(offBlock);
    if (!time.getTimezoneOffset()) return 'When you start to move, in UTC.';
    return `When you start to move. On your clock it is ${time.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`;
}

function describeVariation(flight) {
    if (flight.variation !== null) return 'Your variation is used for every leg. Leave the field empty to use the one of the place.';
    const [first] = flight.route;
    if (!first) return '';
    const { value, isKnown } = getVariation(flight, first);
    return isKnown ? `Variation by itself: ${value.toFixed(1)}° at ${getLabel(first)}, from the airfields around it. About half a degree accurate.`
        : `The variation of this place isn't known, ${value}° is used. Load or update the areas and points in the settings under Storage.`;
}

// A flight with several legs is a chain of flights. Each has its own fuel, load, weather and logbook entry.
async function planNextLeg() {
    const { flight } = app;
    if (flight.route.length < 2) return toast('Add a departure and a destination first.', { type: 'error' });
    const plan = computePlan();
    const start = (plan.arrival ? plan.arrival.getTime() : Date.parse(flight.offBlock) + 3600000) + 45 * 60000;
    const next = {
        ...createFlight(), offBlock: new Date(Math.ceil(start / 900000) * 900000).toISOString(), aircraftId: flight.aircraftId, altitude: getAltitudes(flight).at(-1), variation: flight.variation,
        route: [structuredClone(flight.route.at(-1))], loads: { ...flight.loads }, persons: flight.persons, previous: flight.id, expectedFuel: plan.fuel?.atLanding ?? null
    };
    await updateFlight({}, next);
    app.showFlight(next);
    toast(`Next leg from ${next.route[0].name}. Aircraft and load are taken over, choose the destination.`, { duration: 7000 });
}

export function createDataCard() {
    const status = h('p', { class: 'secondary-text', role: 'status' });
    const bar = createProgressBar(0);
    const run = async () => {
        load.hidden = true;
        bar.hidden = false;
        status.textContent = 'Downloading airfields and airspaces…';
        const isFirst = !isDownloading();
        try {
            const airspaces = await downloadFlightData(app.storage, app.fields, bar.set);
            if (!isFirst) return;
            app.airspaces = airspaces;
            await joinNotices();
            emitData();
            toast('Flight data is stored on this device');
        } catch (err) {
            if (isFirst) console.error(err);
            status.textContent = 'The download failed. Check your connection and try again.';
            load.hidden = false;
            bar.hidden = true;
            if (isFirst && !app.fields.isEmpty) emitData(); // The airfields arrived, the airspaces didn't
        }
    };
    const load = button('Download', { className: 'primary', iconName: 'download', onClick: run });
    status.textContent = 'Airfields and navaids of Europe, and Swiss control zones. About 20 MB, needed once and for updates.';
    bar.hidden = true;
    if (isDownloading()) run(); // Started before the panel was closed
    return h('div', { class: 'card' }, h('h3', {}, 'Load flight data'), status, bar, load);
}

// --- Route ---

function renderRoute(root) {
    const { route } = app.flight;
    const move = (from, to) => {
        const changed = route.toSpliced(from, 1);
        changeRoute(() => setRoute(changed.toSpliced(to, 0, route[from])));
    };
    const search = root.querySelector('.search') || createSearch();
    const rows = route.map((waypoint, i) => h('li', {},
        h('span', { class: 'grow' }, h('b', {}, getLabel(waypoint)), h('small', { class: 'secondary-text' }, [waypoint.label && waypoint.name, getField(waypoint)?.name || describeWaypoint(waypoint), describeDetails(waypoint)].filter(Boolean).join(', ')),
            i > 0 && createInformationLines(route[i - 1], waypoint)),
        button(`Details of ${getLabel(waypoint)}`, { className: 'quiet', iconName: 'notes', iconOnly: true, onClick: () => openWaypoint(i) }),
        i > 0 && button(`Move ${waypoint.name} up`, { className: 'quiet', iconName: 'up', iconOnly: true, onClick: () => move(i, i - 1) }),
        button(`Remove ${waypoint.name}`, { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => {
                // After the first tap the next point is under the finger
                if (Date.now() - lastRemoved < DOUBLE_TAP) return;
                lastRemoved = Date.now();
                changeRoute(() => setRoute(route.toSpliced(i, 1)), `${getLabel(waypoint)} removed`);
            } }),
        i > 0 && createAltitudeRow(waypoint, i)
    ));
    const list = h('ol', { class: 'route-list' }, rows);
    const isLocal = route.length === 2 && distance(route[0], route[1]) < 0.1;
    const local = route.length === 1 ? h('div', { class: 'button-row local' }, button('Only around this airfield', { onClick: () => setRoute([route[0], route[0]]) }))
        : isLocal && h('div', { class: 'local' }, field('Time in the air', app.flight.localMinutes, v => updateFlight({ localMinutes: v || null }), { type: 'number', unit: 'min', step: 1, max: 600 }));
    const tools = route.length > 1 && h('div', { class: 'button-row' },
        route.length > 2 && button('One altitude for all', { onClick: openOneAltitude }),
        button('Reverse', { onClick: () => changeRoute(() => setRoute(route.toReversed())) }),
        button('Show on map', { onClick: () => app.map.showPoints(route) }),
        h('p', { class: 'small secondary-text' }, 'On the map, hold a point or the line for a moment, then move it.'));
    const lead = root.querySelector('.route-lead') || h('p', { class: 'route-lead', role: 'status' });
    if (!search.isConnected) root.append(h('h3', {}, 'Route'), lead, search);
    // One question after the other
    const [question, placeholder] = [['Where do you start?', 'Departure airfield'], ['Where do you want to fly to?', 'Destination airfield']][route.length]
        || ['Add places on the way if you like, or continue below.', 'Airfield, place or coordinates'];
    lead.replaceChildren(t(question));
    search.querySelector('input').placeholder = t(placeholder);
    // The field or button in use is a new one now
    const { key } = root.contains(document.activeElement) ? document.activeElement.dataset : {};
    root.querySelectorAll('.route-list, .button-row, .local').forEach(e => e.remove());
    root.append(...[list, local, tools].filter(Boolean));
    if (key) root.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
}

// The altitude at which this point is passed. For the airfield at the end the one before the descent.
function createAltitudeRow(waypoint, index) {
    const { flight } = app;
    const isMetric = unitOf('altitude') === 'm';
    const value = getAltitudes(flight)[index];
    const set = (feet) => {
        const { minAltitude, maxAltitude, ...rest } = waypoint;
        updateFlight({ route: flight.route.with(index, { ...rest, altitude: feet }) }, flight);
    };
    // To the next full step
    const change = (direction, label) => {
        const step = isMetric ? 100 : 500;
        const shown = Math.round(toUnit('altitude', value));
        const next = direction > 0 ? (Math.floor(shown / step) + 1) * step : (Math.ceil(shown / step) - 1) * step;
        const element = button(label, { className: 'quiet', iconName: direction > 0 ? 'plus' : 'minus', iconOnly: true, onClick: () => set(next / toUnit('altitude', 1)) });
        element.disabled = next < step || next > (isMetric ? 6000 : 20000);
        element.dataset.key = `${direction}-${index}`;
        return element;
    };
    const input = unitField('Altitude', 'altitude', value, (v) => {
        // After the focus has moved on, the list is built again. Without a new value the old one stays.
        setTimeout(() => { if (v) set(v); else if (!input.querySelector('input').value) updateFlight({}, flight); });
    }, { step: isMetric ? 50 : 100, min: 100, max: isMetric ? 6000 : 20000, 'data-key': `altitude-${index}`, 'aria-label': `Altitude at ${getLabel(waypoint)}` });
    const isEnd = index === flight.route.length - 1 && waypoint.fieldId;
    // Too close to the departure for the climb, or to the destination for the descent
    const { at, levels } = getAltitudeProfile(flight);
    const planned = isEnd ? value : at(levels[index - 1].d);
    const note = Math.abs(planned - value) > 50 && h('small', { class: 'caution-text' }, `Not possible, about ${format('altitude', planned, { step: 100 })}`);
    return h('div', { class: 'altitude-row' }, h('span', { class: 'grow secondary-text' }, h('span', {}, isEnd ? 'Until the descent' : 'Altitude here', ` (${unitOf('altitude')})`), note),
        change(-1, `Lower at ${getLabel(waypoint)}`), input, change(1, `Higher at ${getLabel(waypoint)}`));
}

function openOneAltitude() {
    const isMetric = unitOf('altitude') === 'm';
    let altitude = Math.max(...getAltitudes(app.flight).slice(1));
    const dialog = h('dialog', { class: 'confirm' }, h('h2', {}, 'One altitude for all'),
        unitField('Altitude', 'altitude', altitude, (v) => { altitude = v; }, { step: isMetric ? 50 : 100, min: 100, max: isMetric ? 6000 : 20000 }),
        h('div', { class: 'button-row' }, button('Cancel', { onClick: () => dialog.close() }), button('Use', { className: 'primary', onClick: () => {
                if (!altitude || dialog.querySelector('.field-error')) return;
                dialog.close();
                useOneAltitude(altitude);
            } })));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}

function describeWaypoint({ name, lng, lat }) {
    const navaid = app.fields.all.find(f => f.kind === 'navaid' && f.ident === name && f.lng === lng && f.lat === lat);
    return navaid ? describeNavaid(navaid) : '';
}

// Who gives flight information on the way to a waypoint: "Geneva Information 126.350, after 12 NM Zurich Information 124.700"
export const describeInformation = (list = []) => list.map(({ name, mhz, d }) => `${d ? `after ${format('distance', d)} ` : ''}${name} ${mhz.toFixed(3)}`).join(', ');

function createInformationLines(from, to) {
    return getInformationAlong(from, to, distance(from, to)).map(part => h('small', { class: 'information' }, describeInformation([part])));
}

export const describeDetails = (w) => [
    w.frequency && w.frequency.toFixed(3), w.remark
].filter(Boolean).join(', ');

// Own name, remark and frequency of a waypoint
function openWaypoint(index) {
    const { flight } = app;
    const waypoint = flight.route[index];
    const { label, remark, frequency, ...base } = waypoint;
    const change = { label, remark, frequency };
    const save = () => {
        if (dialog.querySelector('.field-error')) return;
        dialog.close();
        const kept = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined && v !== null && v !== ''));
        updateFlight({ route: flight.route.with(index, { ...base, ...kept }) }, flight);
    };
    const dialog = h('dialog', { class: 'confirm' },
        h('h2', {}, getLabel(waypoint)),
        h('div', { class: 'fields' },
            field('Own name', label, (v) => { change.label = v.trim(); }, { maxLength: 24, placeholder: waypoint.name }),
            field('Frequency', frequency, (v) => { change.frequency = v; }, { type: 'number', unit: 'MHz', min: 108, max: 137 })),
        field('Remark', remark, (v) => { change.remark = v.trim(); }, { maxLength: 200 }),
        h('div', { class: 'button-row' }, button('Cancel', { onClick: () => dialog.close() }), button('Save', { className: 'primary', onClick: save })));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}

function createSearch() {
    const results = h('ul', { class: 'search-results' });
    const choose = (waypoint) => {
        input.value = '';
        results.replaceChildren();
        stopSearch();
        // Departure and destination are easy to see, a place on the way can end up anywhere
        const add = () => addToRoute(waypoint, distance);
        if (app.flight.route.length > 1) changeRoute(add, `${getLabel(waypoint)} added`);
        else add();
        app.map.showPoints(app.flight.route);
    };
    // Towns and mountains come from the internet, so only after a pause in typing
    let timer = null;
    let search = null;
    const stopSearch = () => {
        clearTimeout(timer);
        search?.abort();
    };
    const findPlaces = (text) => {
        timer = setTimeout(async () => {
            search = new AbortController();
            const { signal } = search;
            let hasFailed = false;
            const places = await searchPlaces(text, signal).catch(() => { hasFailed = true; return []; });
            if (signal.aborted) return;
            results.querySelector('.nothing')?.remove();
            results.append(...places.map(match => toRow(match)));
            if (hasFailed) say('Towns and mountains could not be searched.');
            else if (!results.children.length) say('Nothing found');
        }, 400);
    };
    const toRow = (match, isPosition) => h('li', {}, h('button', {
        type: 'button', class: match.place ? 'place' : '', onclick: () => choose(isPosition === true ? { name: 'WPT', lng: match.lng, lat: match.lat } : match.place ? match.place : match.point ? { name: match.point.label, lng: match.lng, lat: match.lat } : toWaypoint(match))
    }, h('b', {}, match.ident), h('span', {}, match.kind === 'navaid' ? describeNavaid(match) : match.name)));
    const say = (text) => results.append(h('li', { class: 'secondary-text nothing', role: 'status' }, text));
    const update = () => {
        stopSearch();
        const text = input.value.trim();
        const position = parsePosition(input.value);
        const matches = position
            ? [{ ident: 'Position', name: input.value.trim(), ...position }]
            : [...app.fields.search(input.value, 6, app.flight?.route.at(-1) ?? app.map?.aircraft ?? null), ...searchPoints(input.value)];
        results.replaceChildren(...matches.map(match => toRow(match, Boolean(position))));
        if (position || text.length < 2) return;
        if (text.length > 2 && navigator.onLine) {
            if (!matches.length) say('Searching places…');
            findPlaces(text);
        } else if (!matches.length) say(navigator.onLine ? 'Nothing found' : 'Nothing found. Towns and mountains need a connection.');
    };
    const input = h('input', {
        type: 'search', placeholder: 'Airfield, place or coordinates', autocomplete: 'off', oninput: update,
        onkeydown: (e) => { if (e.key === 'Enter') results.querySelector('button')?.click(); }
    });
    input.setAttribute('aria-label', 'Add to route');
    setCodeInput(input);
    return h('div', { class: 'search' }, input, results, h('p', { class: 'secondary-text small' }, 'Type a name or code, or tap the map.'));
}

function renderAlternate(root) {
    const { route, alternate } = app.flight;
    const destination = route.at(-1);
    if (route.length < 2) return root.replaceChildren();
    const near = app.fields.nearest(destination, 8, f => f.ident !== destination.name && (longestRunway(f)?.length ?? 0) >= 400);
    const options = near.map(({ airfield, distance: d }) => [airfield.id, `${airfield.ident} ${airfield.name}, ${format('distance', d)}`]);
    if (alternate && !near.some(n => n.airfield.id === alternate.fieldId)) options.unshift([alternate.fieldId, alternate.name]);
    root.replaceChildren(selectField('Alternate', alternate?.fieldId, [['', 'None'], ...options], (id) => {
        const record = app.fields.all.find(f => f.id === id);
        updateFlight({ alternate: record ? toWaypoint(record) : null });
    }), h('p', { class: 'secondary-text small' }, 'Where you go if you can\'t land at the destination.'));
}

// --- Results ---

async function loadWinds() {
    const { flight } = app;
    const key = getWindKey(flight);
    if (flight.route.length < 2 || flight.manualWind || flight.legWinds?.key === key || loadWinds.pending === key) return;
    loadWinds.pending = key;
    try {
        const start = Date.parse(flight.offBlock);
        const altitudes = getLegAltitudes(flight);
        const points = flight.route.slice(1).map((to, i) => ({
            lng: (flight.route[i].lng + to.lng) / 2, lat: (flight.route[i].lat + to.lat) / 2, altitude: altitudes[i], time: new Date(start + 1800000)
        }));
        const forecasts = await fetchForecast(points, flight.altitude);
        const winds = forecasts.map(f => f?.wind || null);
        if (winds.every(Boolean) && getWindKey(flight) === key) {
            await updateFlight({ legWinds: { key, winds, loaded: new Date().toISOString() } }, flight);
        }
    } catch (err) {
        console.warn('No wind forecast:', err); // The results say that the wind is missing
        loadWinds.pending = null;
    }
}

async function loadProfile(onReady) {
    const { flight } = app;
    const { route } = flight;
    const key = getRouteKey(flight);
    if (profile.key === key && profile.samples) return storeClearance(flight);
    if (profile.key !== key) profile = { key, samples: null, loading: route.length > 1 ? getProfile(route) : null };
    if (!profile.loading) return;
    // Every open view waits for the same download
    const samples = await profile.loading;
    if (profile.key !== key) return;
    profile.samples = samples;
    const known = samples.filter(s => s.ground !== null);
    const highest = Math.round(Math.max(...known.map(s => s.ground)));
    // Kept with the flight for the open points
    if (known.length && (flight.highestGround?.value !== highest || flight.highestGround.key !== key)) updateFlight({ highestGround: { key, value: highest } }, flight);
    storeClearance(flight);
    onReady();
    if (samples.every(s => s.ground === null)) profile = { key: null, samples: null }; // Offline, try again later
}

// For the open points, which don't know the terrain
function storeClearance(flight) {
    const key = getProfileKey(flight);
    if ((flight.leastClearance?.key === key && flight.leastClearance.d !== undefined) || !profile.samples?.some(s => s.ground !== null)) return;
    const least = findLeastClearance(flight, profile.samples);
    updateFlight({ leastClearance: { key, value: least?.value ?? null, d: least?.d ?? null } }, flight);
}

function renderResults(root) {
    const { flight } = app;
    if (flight.route.length < 2) {
        return root.replaceChildren(h('p', { class: 'card secondary-text' }, 'Add a departure and a destination to see times, fuel, terrain and airspaces.'));
    }
    const plan = computePlan();
    const row = (label, value) => h('div', { class: 'value-row' }, h('span', {}, label), h('b', {}, value));
    const liters = (value) => format('fuel', value);
    const { fuel } = plan;
    const cards = [h('div', { class: 'card' },
        h('h3', {}, 'Flight'),
        row('Distance', format('distance', plan.distance)),
        plan.minutes ? row('Time', formatDuration(plan.minutes)) : h('p', { class: 'secondary-text' }, 'Choose an aircraft with a cruise speed to get times and fuel.'),
        plan.arrival && row('Arrival', `${formatClock(plan.arrival)} UTC`),
        plan.minutes && h('p', { class: 'small secondary-text' }, flight.manualWind ? `Your wind: ${formatWind(flight.manualWind)}`
            : plan.hasWind ? `Forecast wind of ${formatClock(flight.legWinds.loaded)} UTC` : 'Without wind, no forecast available for this time.',
        plan.climb ? `. With ${Math.round(plan.climb.minutes)} min of climb${plan.climb.descentDistance ? `, descent begins ${format('distance', plan.climb.descentDistance)} before the destination` : ''}${plan.climb.isShort ? '. The route is too short to reach this altitude' : ''}.` : '. Climb is not included, enter the climb of the aircraft for that.'))];
    if (fuel) {
        cards.push(h('div', { class: 'card' },
            h('h3', {}, 'Fuel'),
            row('Taxi and climb', liters(fuel.taxi)), row('Trip', liters(fuel.trip)), row('Contingency 5%', liters(fuel.contingency)),
            row(flight.alternate ? `Alternate ${flight.alternate.name}` : 'Alternate', liters(fuel.alternate)),
            row(`Final reserve ${fuel.reserveMinutes} min`, liters(fuel.reserve)),
            h('div', { class: 'value-row total' }, h('span', {}, 'Minimum'), h('b', {}, format('fuel', fuel.required, { round: Math.ceil })))));
    }
    if (plan.minutes) cards.push(createNavLog(plan));
    if (plan.minutes) cards.push(createReturnCard(plan));
    cards.push(createSideViewCard(profile.samples), createObstacleCard(), createAirspaceCard());
    cards.push(h('div', { class: 'button-row' },
        button('Print', { onClick: () => window.print() })));
    root.replaceChildren(...cards);
}

// The navigation log for a spreadsheet, in the units of the screen
export function toNavLogCsv(plan, flight = app.flight) {
    const { at } = getAltitudeProfile(flight);
    let flown = 0;
    const quote = (value) => `"${String(value).replaceAll('"', '""')}"`;
    const rows = [['From', 'To', 'Course °T', 'Heading °M', `Distance ${unitOf('distance')}`, 'Wind', `GS ${unitOf('speed')}`, 'Time', 'ETA UTC', `Altitude ${unitOf('altitude')}`, 'Frequency', 'Flight information', 'Remark'],
        ...plan.legs.map(leg => [getLabel(leg.from), getLabel(leg.to), formatDirection(leg.course), formatDirection(leg.magneticHeading), toUnit('distance', leg.distance).toFixed(1),
            leg.wind ? formatWind(leg.wind) : '', Math.round(toUnit('speed', leg.groundSpeed)), formatDuration(leg.minutes), formatClock(leg.eta),
            formatNumber('altitude', at(flown += leg.distance), { step: 100 }), leg.to.frequency?.toFixed(3) ?? '', describeInformation(leg.information), leg.to.remark ?? ''])];
    return `\ufeff${rows.map(row => row.map(quote).join(',')).join('\r\n')}`;
}

function createNavLog(plan) {
    const altitudes = getAltitudes(app.flight);
    const cell = (text) => h('td', {}, text);
    return h('div', { class: 'card nav-log' },
        h('h3', {}, 'Legs'),
        h('table', {},
            h('thead', {}, h('tr', {}, ['To', 'MH', unitOf('distance'), `GS ${unitOf('speed')}`, 'Time', 'ETA'].map(t => h('th', { scope: 'col' }, t)))),
            h('tbody', {}, plan.legs.map((leg, i) => h('tr', {},
                h('th', { scope: 'row' }, getLabel(leg.to), h('small', { class: 'leg-details' }, [format('altitude', altitudes[i + 1]), describeDetails(leg.to)].filter(Boolean).join(', ')),
                    leg.information?.length > 0 && h('small', { class: 'leg-details information' }, describeInformation(leg.information))),
                cell(`${formatDirection(leg.magneticHeading)}°`), cell(formatNumber('distance', leg.distance)),
                cell(formatNumber('speed', leg.groundSpeed)), cell(formatDuration(leg.minutes)), cell(formatClock(leg.eta)))))),
        button('Spreadsheet (CSV)', { iconName: 'download', onClick: () => downloadFile(`${getRouteName(app.flight)}.csv`, toNavLogCsv(plan), 'text/csv') }));
}

function createObstacleCard() {
    const found = findOnRoute(app.flight.route, getAltitudeProfile(app.flight).at);
    if (!found.length) return '';
    return h('div', { class: 'card' }, h('h3', {}, 'Obstacles near your altitude'),
        h('ul', { class: 'plain-list' }, found.slice(0, 12).map(o => h('li', {}, h('b', {}, `${OBSTACLE_NAMES[o.kind]}, top ${format('altitude', o.top)}`), h('span', { class: 'secondary-text' }, `After ${format('distance', o.d)}, ${format('altitude', o.height)} above ground`)))),
        found.length > 12 && h('p', {}, `And ${found.length - 12} more.`),
        h('p', { class: 'small secondary-text' }, 'Close to the route, only Switzerland and only obstacles of 60 m or more.'));
}

function createAirspaceCard() {
    const card = h('div', { class: 'card' }, h('h3', {}, 'Airspaces on the route'));
    if (!app.airspaces.length) {
        card.append(h('p', { class: 'secondary-text' }, 'No airspaces are loaded.'));
        return card;
    }
    if (!profile.samples) return card;
    const { at } = getAltitudeProfile(app.flight);
    const samples = profile.samples.map(s => ({ ...s, altitude: at(s.d) }));
    // Nobody flies exactly at the planned altitude, so what is just above or below counts as well
    const crossings = [0, -AIRSPACE_MARGIN, AIRSPACE_MARGIN].flatMap(m => findCrossings(app.airspaces, samples.map(s => ({ ...s, altitude: s.altitude + m })), app.flight.briefing?.qnh, Date.parse(app.flight.offBlock)));
    // Climb and descent are only estimates, so the zones at both ends always count
    const ends = [samples[0], samples.at(-1)].flatMap(s => findCrossings(app.airspaces, [{ ...s, altitude: (s.ground ?? 0) + 500 }], app.flight.briefing?.qnh, Date.parse(app.flight.offBlock)));
    const spaces = [...new Map([...ends, ...crossings].map(c => [c.space.id, c.space])).values()];
    const isOff = createInactiveTest(app.flight);
    const unknown = describeUnknownAirspaces(app.flight);
    card.append(
        unknown && h('p', { class: 'error-text' }, `${unknown}. ${hasNeighbours(app.airspaces) ? 'There are no warnings for them. Use the official chart, or import an OpenAir file in the settings under Storage.' : 'There are no warnings for them. Load them in the settings under Storage.'}`),
        spaces.length
            ? h('ul', { class: 'plain-list' }, spaces.map(s => h('li', {}, h('b', {}, s.name), h('span', { class: 'secondary-text' }, `${formatLimits(s)}${isOff(s) ? `, ${t('not active')}` : ''}`))))
            : h('p', {}, 'None of the loaded airspaces at the planned altitudes.'),
        h('p', { class: 'small secondary-text' }, hasNeighbours(app.airspaces) ? 'CTR, TMA and FIZ of Switzerland, areas and nearby parts of the neighbouring countries from open flightmaps (not certified), and what you imported. Class C above is not included. Check the ICAO chart and the DABS.' : 'CTR, TMA and FIZ of Switzerland and imported files. Restricted areas and neighbouring countries can be loaded in the settings. Check the ICAO chart and the DABS.')
    );
    return card;
}
