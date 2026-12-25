// Stage 3: open points, fuel and load, mass and balance, runway distances, checklists

import { button, field, h, selectField } from './../ui.js';
import { computeBalance, computePlan, computeRunway, SURFACE_NAMES } from './calculations.js';
import { createChart } from './charts.js';
import { app, events, getAircraft, updateFlight } from './context.js';
import { formatDuration } from './nav.js';
import { getGroundChecklists } from './phases.js';
import { createFolderCard } from './folder.js';
import { createPapersCard, createPassengersCard } from './papers.js';
import { createReadyCard } from './prepare.js';
import { createTasksCard } from './tasks.js';
import { format, formatNumber, toUnit, unitField, unitOf } from './../units.js';

export function renderPreflight(root, signal) {
    const { flight } = app;
    const aircraft = getAircraft();
    const balance = h('div', { 'data-place': 'balance' });
    const runways = h('div', { 'data-place': 'runways' });

    const loading = h('div', { class: 'card', id: 'loading', 'data-place': 'load' });
    const renderLoading = () => loading.replaceChildren(
        h('h3', {}, 'Fuel and load'),
        h('div', { class: 'fields' },
            unitField('Fuel on board', 'fuel', flight.fuelOnBoard, v => updateFlight({ fuelOnBoard: v }), { 'data-place': 'fuel' }),
            field('Persons on board', flight.persons, v => updateFlight({ persons: Math.max(1, v || 1) }), { type: 'number', step: 1, min: 1 }),
            (aircraft?.stations || []).map((station, i) => unitField(station.name, 'mass', flight.loads[i],
                v => updateFlight({ loads: { ...flight.loads, [i]: v } }), { note: station.max ? `, max. ${formatNumber('mass', station.max, { round: Math.floor })}` : '' }))),
        ...(flight.expectedFuel != null ? [h('p', { class: 'small secondary-text' }, `Calculated after the leg before: ${format('fuel', flight.expectedFuel)}. Check the tanks.`)] : []));
    renderLoading();
    events.addEventListener('loads', renderLoading, { signal });

    root.append(
        createTasksCard('preflight', signal), createReadyCard(signal, true), createFolderCard(signal), loading, createPassengersCard(signal), balance, runways, createPapersCard(),
        h('div', { class: 'card' },
            h('h3', {}, 'Pilot'),
            h('p', { class: 'secondary-text' }, 'Illness, medication, stress, alcohol, fatigue, eating: is everything fine?'),
            h('label', { class: 'check-line' }, h('input', {
                type: 'checkbox', class: 'tick', 'data-place': 'fit', checked: Boolean(flight.checks.fit),
                onchange: e => updateFlight({ checks: { ...flight.checks, fit: e.target.checked ? new Date().toISOString() : null } })
            }), h('span', {}, 'I am fit to fly'))),
        createChecklists(getGroundChecklists(flight).map(list => list.index))
    );
    const refresh = () => {
        balance.replaceChildren(createBalanceCard());
        runways.replaceChildren(createRunwayCard());
    };
    refresh();
    events.addEventListener('flight', refresh, { signal });
}

function createBalanceCard() {
    const aircraft = getAircraft();
    const plan = computePlan();
    const balance = computeBalance(app.flight, plan);
    const card = h('div', { class: 'card' }, h('h3', {}, 'Mass and balance'));
    if (!balance) {
        card.append(h('p', { class: 'secondary-text' }, !aircraft ? 'Choose an aircraft first.'
            : app.flight.fuelOnBoard === null ? 'Enter the fuel on board.' : 'Enter the weighing report of the aircraft.'));
        if (aircraft) card.append(h('a', { class: 'btn', href: './settings/aircraft/' }, 'Aircraft data'));
        return card;
    }
    const row = (name, state) => state && h('tr', { class: state.isInside === false ? 'error-text' : '' },
        h('th', { scope: 'row' }, name), h('td', {}, format('mass', state.mass)), h('td', {}, format('arm', state.arm)),
        h('td', {}, state.isInside === null ? '--' : state.isInside ? 'Inside' : 'Outside'));
    card.append(h('table', {},
        h('thead', {}, h('tr', {}, ['', 'Mass', 'Arm', 'Limits'].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, row('Take-off', balance.takeoff), row('Landing', balance.landing), row('Zero fuel', balance.zeroFuel))));
    if (aircraft.mtom) card.append(h('p', { class: 'secondary-text' }, `Maximum take-off mass ${format('mass', aircraft.mtom)}`));
    if (aircraft.envelope?.length > 2) {
        card.append(createChart({
            title: `Envelope of the aircraft, arm in ${unitOf('arm')} and mass in ${unitOf('mass')}`,
            series: [{ kind: 'envelope', points: aircraft.envelope.map(([arm, mass]) => [toUnit('arm', arm), toUnit('mass', mass)]) }],
            markers: [['Take-off', balance.takeoff], ['Zero fuel', balance.zeroFuel]].map(([label, s]) => ({ x: toUnit('arm', s.arm), y: toUnit('mass', s.mass), label })),
            height: 190,
            formatX: x => `${x} ${unitOf('arm')}`
        }));
    }
    if (plan.fuel?.endurance) card.append(h('p', {}, `Endurance ${formatDuration(plan.fuel.endurance)}, ${format('fuel', plan.fuel.atLanding)} left at landing`));
    return card;
}

function createRunwayCard() {
    const card = h('div', { class: 'card' }, h('h3', {}, 'Take-off and landing'));
    const results = ['departure', 'destination'].map(which => [which, computeRunway(which)]).filter(([, r]) => r);
    if (!results.length) {
        card.append(h('p', { class: 'secondary-text' }, 'Needs a route between airfields.'));
        return card;
    }
    for (const [which, r] of results) {
        const { available } = r;
        const isShort = r.needed && available && r.needed > available.length;
        const name = which === 'departure' ? 'TORA' : 'LDA';
        const speed = (value) => format('speed', Math.abs(value));
        const describeWind = () => {
            if (!r.wind) return 'Without wind, load the weather.';
            if (r.headwind === null) return 'Without wind, the direction of the runway is unknown.';
            if (r.wind.dir === null && r.wind.speed) return `Variable wind, calculated as ${speed(r.headwind)} tailwind`;
            return `${r.headwind < -0.5 ? 'Tailwind' : 'Headwind'} ${speed(r.headwind)}, crosswind ${speed(r.crosswind)}`;
        };
        const choose = (changes) => updateFlight({
            runwayEnds: { ...app.flight.runwayEnds, [which]: changes.id ?? r.id }, surface: { ...app.flight.surface, [which]: changes.surface, [`${which}Field`]: r.field.ident }
        });
        card.append(h('div', { class: 'runway' },
            h('b', {}, `${which === 'departure' ? 'Take-off' : 'Landing'} ${r.field.ident}`),
            h('div', { class: 'fields' },
                r.id && selectField('Runway', r.id, r.options.filter(o => o.id).map(o => [o.id, `${o.end.ident}, ${format('length', o.available.length)}`]), id => choose({ id })),
                selectField('Surface', r.surface, SURFACE_NAMES.map(s => [s, s]), surface => choose({ surface }))),
            h('p', {}, r.densityAltitude === null ? 'Load the weather to get the density altitude.'
                : `Density altitude ${format('altitude', r.densityAltitude, { step: 10 })} (${r.temperature} °C, QNH ${r.qnh})`),
            h('p', { class: r.headwind < -0.5 ? 'caution-text' : '' }, describeWind()),
            h('p', { class: isShort ? 'error-text' : '' }, r.needed ? `Needed about ${format('length', r.needed)}` : 'The distance you need is unknown, enter the take-off and landing distances of the aircraft',
                available && `, available ${format('length', available.length)} ${available.isDeclared ? `(${name})` : '(whole runway)'}`),
            available && !available.isDeclared && h('p', { class: 'small secondary-text' }, `The ${name} isn't known, it can be shorter. Check the AIP.${app.fields.distances.length ? '' : ' Many are in the areas and points of the settings, update them there.'}`)));
    }
    card.append(h('p', { class: 'small secondary-text' },
        'Estimate to 50 ft without slope, with a margin of 33% for take-off and 43% for landing. Half of the headwind and one and a half times the tailwind count. Factors that are not entered with the aircraft come from the UK CAA Safety Sense Leaflet 7, then headwind gives no advantage. The AFM is binding. TORA and LDA: open flightmaps, not certified, check the AIP.'));
    return card;
}

/**
 * Checklists of the aircraft. Ticks belong to the flight.
 * @param {number[]} only - Indexes of the lists to show
 */
export function createChecklists(only = null, isOpen = false) {
    const { flight } = app;
    const aircraft = getAircraft();
    const card = h('div', { class: 'card checklists' }, h('h3', {}, 'Checklists'));
    if (!aircraft?.checklists?.length) {
        card.append(h('p', { class: 'secondary-text' }, 'The aircraft has no checklists.'));
        return card;
    }
    aircraft.checklists.forEach((list, l) => {
        if (only && !only.includes(l)) return;
        const getDone = () => flight.checklists[l] || [];
        const count = h('small', { class: 'secondary-text' });
        const update = () => { count.textContent = `${getDone().length} of ${list.items.length}`; };
        const boxes = list.items.map((item, i) => h('label', { class: 'check-line' }, h('input', {
            type: 'checkbox', class: 'tick', checked: getDone().includes(i),
            onchange: (e) => {
                const done = getDone().filter(k => k !== i);
                updateFlight({ checklists: { ...flight.checklists, [l]: e.target.checked ? [...done, i] : done } });
                update();
            }
        }), h('span', {}, item)));
        const reset = button('Reset', {
            className: 'quiet', onClick: () => {
                updateFlight({ checklists: { ...flight.checklists, [l]: [] } });
                boxes.forEach(b => { b.querySelector('input').checked = false; });
                update();
            }
        });
        update();
        card.append(h('details', { open: isOpen, 'data-place': `checklist-${l}` }, h('summary', {}, list.name, count), boxes, reset));
    });
    return card;
}
