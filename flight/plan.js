// Step 1: route, times, fuel, terrain and airspaces

import { button, confirmDialog, field, h, selectField, toast } from './../ui.js';
import { downloadSwissAirspaces, findCrossings, formatLimits } from './airspaces.js';
import { longestRunway } from './airfields.js';
import { computePlan, getRouteKey, getWindKey } from './calculations.js';
import { createChart } from './charts.js';
import {
    addToRoute, app, createFlight, emitData, events, getField, getRouteName, openFlight, setRoute, toWaypoint, updateFlight
} from './context.js';
import { distance, formatClock, formatDirection, formatDuration, parsePosition } from './nav.js';
import { createReadyCard } from './prepare.js';
import { getProfile } from './terrain.js';
import { format, formatNumber, toUnit, unitField, unitOf } from './../units.js';
import { fetchForecast, formatWind } from './weather.js';

let profile = { key: null, samples: null }; // Also "loading", the promise of the samples

export function renderPlan(root, signal) {
    const header = h('div');
    const route = h('div', { class: 'card' });
    const results = h('div', { class: 'stack' });
    const data = h('div');
    const alternate = h('div', { class: 'wide' });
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
        header, data, route,
        h('div', { class: 'card fields' },
            h('div', { class: 'wide' }, offBlock),
            app.aircraft.length
                ? selectField('Aircraft', flight.aircraftId, app.aircraft.map(a => [a.id, a.registration]), (id) => {
                    localStorage.setItem('flighttrack_last_aircraft', id);
                    updateFlight({ aircraftId: id, loads: {} });
                })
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
        results, createReadyCard(signal, false)
    );

    const refresh = () => {
        renderRoute(route);
        renderAlternate(alternate);
        renderResults(results);
        loadWinds();
        loadProfile(() => !signal.aborted && renderResults(results));
    };
    const refreshData = () => {
        data.replaceChildren(...(app.fields.isEmpty ? [createDataCard()] : []));
        refresh();
    };
    renderHeader(header);
    refreshData();
    events.addEventListener('flight', refresh, { signal });
    events.addEventListener('data', refreshData, { signal });
}

async function renderHeader(root) {
    const planned = (await app.storage.getAll('flights')).filter(f => f.status !== 'done' && f.id !== app.flight.id);
    const options = [[app.flight.id, 'This flight'], ...planned.map(f => [f.id, `${getRouteName(f)}, ${f.offBlock.slice(0, 10)}`])];
    root.replaceChildren(
        planned.length > 0 && selectField('Saved flights', app.flight.id, options, (id) => {
            openFlight(planned.find(f => f.id === id));
            app.showPhase('plan');
        }) || '',
        h('div', { class: 'button-row' },
            button('New flight', { iconName: 'plus', onClick: () => { openFlight(createFlight()); app.showPhase('plan'); } }),
            app.flight.route.length > 0 && button('Delete', {
                className: 'danger', onClick: async () => {
                    if (!await confirmDialog({ title: 'Delete this flight?', text: getRouteName(app.flight), confirm: 'Delete', danger: true })) return;
                    await app.storage.remove('flights', app.flight.id);
                    openFlight(createFlight());
                    app.showPhase('plan');
                }
            }))
    );
}

export function createDataCard() {
    const load = button('Download', {
        className: 'primary', iconName: 'download', onClick: async () => {
            load.disabled = true;
            status.textContent = 'Downloading…';
            try {
                await app.fields.download(app.storage);
                const spaces = await downloadSwissAirspaces();
                const others = app.airspaces.filter(s => s.source !== 'swiss');
                app.airspaces = [...others, ...spaces];
                await app.storage.replaceAll('airspaces', app.airspaces);
                localStorage.setItem('flighttrack_airspaces_date', new Date().toISOString());
                emitData();
                toast('Flight data is stored on this device');
            } catch (err) {
                console.error(err);
                status.textContent = 'The download failed. Check your connection and try again.';
                load.disabled = false;
                if (!app.fields.isEmpty) emitData(); // The airfields arrived, the airspaces didn't
            }
        }
    });
    const status = h('p', { class: 'secondary-text', role: 'status' },
        'Airfields and navaids of Europe, and Swiss control zones. About 20 MB, needed once and for updates.');
    return h('div', { class: 'card' }, h('h3', {}, 'Load flight data'), status, load);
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
    const tools = route.length > 1 && h('div', { class: 'button-row' },
        button('Reverse', { onClick: () => setRoute(route.toReversed()) }),
        button('Show on map', { onClick: () => app.map.showPoints(route) }));
    if (!search.isConnected) root.append(h('h3', {}, 'Route'), search);
    root.querySelectorAll('.route-list, .button-row').forEach(e => e.remove());
    root.append(list, ...(tools ? [tools] : []));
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
            : app.fields.search(input.value);
        results.replaceChildren(...matches.map(match => h('li', {}, h('button', {
            type: 'button', onclick: () => choose(position ? { name: 'WPT', ...position } : toWaypoint(match))
        }, h('b', {}, match.ident), h('span', {}, match.name)))));
        if (!matches.length && input.value.trim().length > 1) results.replaceChildren(h('li', { class: 'secondary-text' }, 'Nothing found'));
    };
    const input = h('input', {
        type: 'search', placeholder: 'Airfield, navaid or coordinates', autocomplete: 'off', oninput: update,
        onkeydown: (e) => { if (e.key === 'Enter') results.querySelector('button')?.click(); }
    });
    input.setAttribute('aria-label', 'Add to route');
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
        if (winds.every(Boolean) && app.flight === flight && getWindKey(flight) === key) {
            await updateFlight({ legWinds: { key, winds, loaded: new Date().toISOString() } });
        }
    } catch (err) {
        console.warn('No wind forecast:', err); // The results say that the wind is missing
        loadWinds.pending = null;
    }
}

async function loadProfile(onReady) {
    const { route } = app.flight;
    const key = getRouteKey(app.flight);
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
    if (known.length && app.flight.highestGround?.value !== highest) updateFlight({ highestGround: { key, value: highest } });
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
        '. Climb is not included.'))];
    if (fuel) {
        cards.push(h('div', { class: 'card' },
            h('h3', {}, 'Fuel'),
            row('Taxi and climb', liters(fuel.taxi)), row('Trip', liters(fuel.trip)), row('Contingency 5%', liters(fuel.contingency)),
            row(flight.alternate ? `Alternate ${flight.alternate.name}` : 'Alternate', liters(fuel.alternate)),
            row(`Final reserve ${fuel.reserveMinutes} min`, liters(fuel.reserve)),
            h('div', { class: 'value-row total' }, h('span', {}, 'Minimum'), h('b', {}, format('fuel', fuel.required, { round: Math.ceil })))));
    }
    if (plan.minutes) cards.push(createNavLog(plan));
    cards.push(createTerrainCard(), createAirspaceCard());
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

function createAirspaceCard() {
    const card = h('div', { class: 'card' }, h('h3', {}, 'Airspaces on the route'));
    if (!app.airspaces.length) {
        card.append(h('p', { class: 'secondary-text' }, 'No airspaces are loaded.'));
        return card;
    }
    if (!profile.samples) return card;
    const samples = profile.samples.map(s => ({ ...s, altitude: app.flight.altitude }));
    const crossings = findCrossings(app.airspaces, samples, app.flight.briefing?.qnh);
    // Climb and descent pass below the planned altitude, so the zones at both ends always count
    const ends = [samples[0], samples.at(-1)].flatMap(s => findCrossings(app.airspaces, [{ ...s, altitude: (s.ground ?? 0) + 500 }], app.flight.briefing?.qnh));
    const spaces = [...new Map([...ends, ...crossings].map(c => [c.space.id, c.space])).values()];
    card.append(
        spaces.length
            ? h('ul', { class: 'plain-list' }, spaces.map(s => h('li', {}, h('b', {}, s.name), h('span', { class: 'secondary-text' }, formatLimits(s)))))
            : h('p', {}, 'None of the loaded airspaces at this altitude.'),
        h('p', { class: 'small secondary-text' }, 'CTR, TMA and FIZ of Switzerland and imported files. Restricted areas and class C above are not included, check the ICAO chart and DABS.')
    );
    return card;
}
