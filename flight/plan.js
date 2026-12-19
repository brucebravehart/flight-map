// Stage 1: route, times, fuel, terrain and airspaces

import { createAircraftPicture } from './../aircraftPicture.js';
import { button, confirmDialog, createProgressBar, field, h, selectField, setCodeInput, toast } from './../ui.js';
import { findCrossings, formatLimits } from './airspaces.js';
import { longestRunway } from './airfields.js';
import { computePlan, describeUnknownAirspaces, getRouteKey, getWindKey } from './calculations.js';
import { createAltitudeCard, createReturnCard } from './advice.js';
import { createChart } from './charts.js';
import {
    addToRoute, app, createFlight, deleteFlight, emitData, events, getAircraft, getField, getRouteName, setRoute, toWaypoint, updateFlight
} from './context.js';
import { downloadFlightData, isDownloading } from './flightData.js';
import { hasNeighbours } from './neighbours.js';
import { joinNotices } from './notam.js';
import { findOnRoute, loadObstacles, OBSTACLE_NAMES } from './obstacles.js';
import { searchPoints } from './places.js';
import { createRoutesCard } from './routes.js';
import { distance, formatClock, formatDirection, formatDuration, parsePosition } from './nav.js';
import { createPhaseEditor } from './phaseEditor.js';
import { createReadyCard } from './prepare.js';
import { createTasksCard } from './tasks.js';
import { getProfile } from './terrain.js';
import { format, formatNumber, toUnit, unitField, unitOf } from './../units.js';
import { fetchForecast, formatWind } from './weather.js';

let profile = { key: null, samples: null }; // Also "loading", the promise of the samples

/**
 * First part of Plan: the route, next to the map
 */
export function renderRouteEditor(root, signal) {
    const data = h('div');
    const route = h('div', { class: 'card' });
    const summary = h('div');
    root.append(data, route, summary, createRoutesCard());
    const refresh = () => {
        renderRoute(route);
        const plan = computePlan();
        const isPlanned = app.flight.route.length > 1;
        summary.replaceChildren(...(isPlanned ? [h('div', { class: 'card' },
            h('div', { class: 'value-row' }, h('span', {}, 'Distance'), h('b', {}, format('distance', plan.distance))),
            plan.minutes && h('div', { class: 'value-row' }, h('span', {}, 'Time'), h('b', {}, formatDuration(plan.minutes))))] : []));
        loadWinds();
    };
    const refreshData = () => {
        data.replaceChildren(...(app.fields.isEmpty ? [createDataCard()] : []));
        refresh();
    };
    refreshData();
    events.addEventListener('flight', refresh, { signal });
    events.addEventListener('data', refreshData, { signal });
}

/**
 * Second part of Plan: everything that doesn't need the map
 */
export function renderPlan(root, signal) {
    const results = h('div', { class: 'stack' });
    const alternate = h('div', { class: 'wide' });
    const picture = h('div');
    const { flight } = app;

    const wind = flight.manualWind || {};
    const setWind = (change) => {
        Object.assign(wind, change);
        const isSet = wind.dir != null && wind.speed != null;
        if (isSet || flight.manualWind) updateFlight({ manualWind: isSet ? { ...wind } : null });
    };
    const offBlock = field('Off-block (UTC)', flight.offBlock.slice(0, 16), (value) => {
        if (value) updateFlight({ offBlock: new Date(`${value}Z`).toISOString() });
    }, { type: 'datetime-local' });

    root.append(
        createTasksCard('plan', signal),
        h('div', { class: 'card fields' },
            h('div', { class: 'wide' }, offBlock),
            app.aircraft.length
                ? h('div', { class: 'wide row aircraft-choice' }, picture, selectField('Aircraft', flight.aircraftId, app.aircraft.map(a => [a.id, a.registration]), (id) => {
                    localStorage.setItem('flighttrack_last_aircraft', id);
                    updateFlight({ aircraftId: id, loads: {} });
                }))
                : h('a', { class: 'btn primary', href: './settings/aircraft/' }, 'Add your aircraft'),
            unitField('Altitude', 'altitude', flight.altitude, v => updateFlight({ altitude: v || 0 }), { step: unitOf('altitude') === 'm' ? 50 : 100 }),
            alternate,
            h('details', { class: 'wide' },
                h('summary', {}, 'Wind and variation'),
                h('p', { class: 'secondary-text small' }, 'The forecast wind is loaded automatically. Enter your own wind to replace it.'),
                h('div', { class: 'fields' },
                    field('Wind from', wind.dir, dir => setWind({ dir }), { type: 'number', unit: '°T', max: 360 }),
                    unitField('Wind speed', 'speed', wind.speed, speed => setWind({ speed })),
                    field('Variation, east positive', flight.variation, (v) => {
                        localStorage.setItem('flighttrack_variation', v ?? 0);
                        updateFlight({ variation: v ?? 0 });
                    }, { type: 'number', unit: '°', min: -180 })
                ))),
        createPhaseEditor(signal), createAltitudeCard(), results, createReadyCard(signal, false),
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

// A flight with several legs is a chain of flights. Each has its own fuel, load, weather and logbook entry.
async function planNextLeg() {
    const { flight } = app;
    if (flight.route.length < 2) return toast('Add a departure and a destination first.', { type: 'error' });
    const plan = computePlan();
    const start = (plan.arrival ? plan.arrival.getTime() : Date.parse(flight.offBlock) + 3600000) + 45 * 60000;
    const next = {
        ...createFlight(), offBlock: new Date(Math.ceil(start / 900000) * 900000).toISOString(), aircraftId: flight.aircraftId, altitude: flight.altitude, variation: flight.variation,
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
        setRoute(changed.toSpliced(to, 0, route[from]));
    };
    const search = root.querySelector('.search') || createSearch();
    const rows = route.map((waypoint, i) => h('li', {},
        h('span', { class: 'grow' }, h('b', {}, waypoint.name), h('small', { class: 'secondary-text' }, getField(waypoint)?.name || '')),
        i > 0 && button(`Move ${waypoint.name} up`, { className: 'quiet', iconName: 'up', iconOnly: true, onClick: () => move(i, i - 1) }),
        button(`Remove ${waypoint.name}`, { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => setRoute(route.toSpliced(i, 1)) })
    ));
    const list = h('ol', { class: 'route-list' }, rows);
    const isLocal = route.length === 2 && distance(route[0], route[1]) < 0.1;
    const local = route.length === 1 ? h('div', { class: 'button-row local' }, button('Only around this airfield', { onClick: () => setRoute([route[0], route[0]]) }))
        : isLocal && h('div', { class: 'local' }, field('Time in the air', app.flight.localMinutes, v => updateFlight({ localMinutes: v || null }), { type: 'number', unit: 'min', step: 1, max: 600 }));
    const tools = route.length > 1 && h('div', { class: 'button-row' },
        button('Reverse', { onClick: () => setRoute(route.toReversed()) }),
        button('Show on map', { onClick: () => app.map.showPoints(route) }));
    if (!search.isConnected) root.append(h('h3', {}, 'Route'), search);
    root.querySelectorAll('.route-list, .button-row, .local').forEach(e => e.remove());
    root.append(...[list, local, tools].filter(Boolean));
}

function createSearch() {
    const results = h('ul', { class: 'search-results' });
    const choose = (waypoint) => {
        input.value = '';
        results.replaceChildren();
        addToRoute(waypoint, distance);
        app.map.showPoints(app.flight.route);
    };
    const update = () => {
        const position = parsePosition(input.value);
        const matches = position
            ? [{ ident: 'Position', name: input.value.trim(), ...position }]
            : [...app.fields.search(input.value), ...searchPoints(input.value)];
        results.replaceChildren(...matches.map(match => h('li', {}, h('button', {
            type: 'button', onclick: () => choose(position ? { name: 'WPT', ...position } : match.point ? { name: match.point.label, lng: match.lng, lat: match.lat } : toWaypoint(match))
        }, h('b', {}, match.ident), h('span', {}, match.name)))));
        if (!matches.length && input.value.trim().length > 1) results.replaceChildren(h('li', { class: 'secondary-text' }, 'Nothing found'));
    };
    const input = h('input', {
        type: 'search', placeholder: 'Airfield, navaid or coordinates', autocomplete: 'off', oninput: update,
        onkeydown: (e) => { if (e.key === 'Enter') results.querySelector('button')?.click(); }
    });
    input.setAttribute('aria-label', 'Add to route');
    setCodeInput(input);
    return h('div', { class: 'search' }, input, results, h('p', { class: 'secondary-text small' }, 'Or tap the map.'));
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
    }));
}

// --- Results ---

async function loadWinds() {
    const { flight } = app;
    const key = getWindKey(flight);
    if (flight.route.length < 2 || flight.manualWind || flight.legWinds?.key === key || loadWinds.pending === key) return;
    loadWinds.pending = key;
    try {
        const start = Date.parse(flight.offBlock);
        const points = flight.route.slice(1).map((to, i) => ({
            lng: (flight.route[i].lng + to.lng) / 2, lat: (flight.route[i].lat + to.lat) / 2, time: new Date(start + 1800000)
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
    if (profile.key === key && profile.samples) return;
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
    onReady();
    if (samples.every(s => s.ground === null)) profile = { key: null, samples: null }; // Offline, try again later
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
    cards.push(createTerrainCard(), createObstacleCard(), createAirspaceCard());
    cards.push(h('div', { class: 'button-row' },
        button('Print', { onClick: () => window.print() })));
    root.replaceChildren(...cards);
}

function createNavLog(plan) {
    const cell = (text) => h('td', {}, text);
    return h('div', { class: 'card nav-log' },
        h('h3', {}, 'Legs'),
        h('table', {},
            h('thead', {}, h('tr', {}, ['To', 'MH', unitOf('distance'), `GS ${unitOf('speed')}`, 'Time', 'ETA'].map(t => h('th', { scope: 'col' }, t)))),
            h('tbody', {}, plan.legs.map(leg => h('tr', {},
                h('th', { scope: 'row' }, leg.to.name),
                cell(`${formatDirection(leg.magneticHeading)}°`), cell(formatNumber('distance', leg.distance)),
                cell(formatNumber('speed', leg.groundSpeed)), cell(formatDuration(leg.minutes)), cell(formatClock(leg.eta)))))));
}

function createTerrainCard() {
    const { altitude } = app.flight;
    const { samples } = profile;
    const card = h('div', { class: 'card' }, h('h3', {}, 'Terrain'));
    const known = samples?.filter(s => s.ground !== null) || [];
    if (!known.length) {
        card.append(h('p', { class: 'secondary-text' }, samples ? 'Terrain could not be loaded.' : 'Loading terrain…'));
        if (!samples) card.append(createProgressBar());
        return card;
    }
    const highest = known.reduce((a, b) => (b.ground > a.ground ? b : a));
    const clearance = altitude - highest.ground;
    const height = (value) => format('altitude', value, { step: 100 });
    card.append(
        h('p', { class: clearance < 1000 ? 'error-text' : '' }, clearance < 0
            ? `The planned altitude is below the highest ground (${height(highest.ground)}).`
            : `Highest ground ${height(highest.ground)}, clearance ${height(clearance)} at ${format('distance', highest.d)}.`),
        createChart({
            title: `Highest ground within 0.5 NM of the route and planned altitude in ${unitOf('altitude')}`,
            series: [
                { kind: 'area', points: samples.map(s => [toUnit('distance', s.d), s.ground === null ? null : toUnit('altitude', s.ground)]) },
                { points: [0, samples.at(-1).d].map(d => [toUnit('distance', d), toUnit('altitude', altitude)]) }
            ],
            yMin: 0,
            describe: (position) => {
                const x = position / toUnit('distance', 1);
                const s = samples.reduce((a, b) => (Math.abs(b.d - x) < Math.abs(a.d - x) ? b : a));
                return `${toUnit('distance', s.d).toFixed(1)} ${unitOf('distance')}: ground ${s.ground === null ? 'unknown' : `${height(s.ground)}, clearance ${height(altitude - s.ground)}`}`;
            },
            hint: 'Line: planned altitude. Area: ground. Tap for values.',
            formatX: x => `${x} ${unitOf('distance')}`
        }),
        known.length < samples.length && h('p', { class: 'error-text small' }, 'Parts of the terrain are unknown.') || '',
        h('p', { class: 'small secondary-text' }, 'Ground without obstacles and trees. Peaks can be higher than shown.')
    );
    return card;
}

function createObstacleCard() {
    const { route, altitude } = app.flight;
    const found = findOnRoute(route, altitude);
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
    const samples = profile.samples.map(s => ({ ...s, altitude: app.flight.altitude }));
    const crossings = findCrossings(app.airspaces, samples, app.flight.briefing?.qnh, Date.parse(app.flight.offBlock));
    // Climb and descent pass below the planned altitude, so the zones at both ends always count
    const ends = [samples[0], samples.at(-1)].flatMap(s => findCrossings(app.airspaces, [{ ...s, altitude: (s.ground ?? 0) + 500 }], app.flight.briefing?.qnh, Date.parse(app.flight.offBlock)));
    const spaces = [...new Map([...ends, ...crossings].map(c => [c.space.id, c.space])).values()];
    const unknown = describeUnknownAirspaces(app.flight);
    card.append(
        unknown && h('p', { class: 'error-text' }, `${unknown}. ${hasNeighbours(app.airspaces) ? 'There are no warnings for them. Use the official chart, or import an OpenAir file in the settings.' : 'There are no warnings for them. Load them in the settings under Flight data.'}`),
        spaces.length
            ? h('ul', { class: 'plain-list' }, spaces.map(s => h('li', {}, h('b', {}, s.name), h('span', { class: 'secondary-text' }, formatLimits(s)))))
            : h('p', {}, 'None of the loaded airspaces at this altitude.'),
        h('p', { class: 'small secondary-text' }, hasNeighbours(app.airspaces) ? 'CTR, TMA and FIZ of Switzerland, areas and nearby parts of the neighbouring countries from open flightmaps (not certified), and what you imported. Class C above is not included. Check the ICAO chart and the DABS.' : 'CTR, TMA and FIZ of Switzerland and imported files. Restricted areas and neighbouring countries can be loaded in the settings. Check the ICAO chart and the DABS.')
    );
    return card;
}
