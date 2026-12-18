// Step 3: open points, fuel and load, mass and balance, runway distances, checklists

import { button, field, h, selectField } from './../ui.js';
import { computeBalance, computePlan, computeRunway, findOpenPoints, SURFACE_NAMES } from './calculations.js';
import { createChart } from './charts.js';
import { app, events, getAircraft, updateFlight } from './context.js';
import { formatDuration } from './nav.js';
import { createReadyCard } from './prepare.js';
import { format, formatNumber, toUnit, unitField, unitOf } from './../units.js';

const PHASE_NAMES = { plan: 'Plan', brief: 'Brief', preflight: 'Preflight' };

export function renderPreflight(root, signal) {
    const { flight } = app;
    const aircraft = getAircraft();
    const points = h('div', { class: 'card' });
    const balance = h('div');
    const runways = h('div');

    const loading = h('div', { class: 'card', id: 'loading' },
        h('h3', {}, 'Fuel and load'),
        h('div', { class: 'fields' },
            unitField('Fuel on board', 'fuel', flight.fuelOnBoard, v => updateFlight({ fuelOnBoard: v })),
            field('Persons on board', flight.persons, v => updateFlight({ persons: Math.max(1, v || 1) }), { type: 'number', step: 1, min: 1 }),
            (aircraft?.stations || []).map((station, i) => unitField(station.name, 'mass', flight.loads[i],
                v => updateFlight({ loads: { ...flight.loads, [i]: v } }), { note: station.max ? `, max. ${formatNumber('mass', station.max, { round: Math.floor })}` : '' }))));

    root.append(
        points, createReadyCard(signal, true), loading, balance, runways,
        h('div', { class: 'card' },
            h('h3', {}, 'Pilot'),
            h('p', { class: 'secondary-text' }, 'Illness, medication, stress, alcohol, fatigue, eating: is everything fine?'),
            h('label', { class: 'check-line' }, h('input', {
                type: 'checkbox', class: 'tick', checked: Boolean(flight.checks.fit),
                onchange: e => updateFlight({ checks: { ...flight.checks, fit: e.target.checked ? new Date().toISOString() : null } })
            }), h('span', {}, 'I am fit to fly'))),
        createChecklists(),
        button('Go to Fly', { className: 'primary', iconName: 'plane', onClick: () => app.showPhase('fly') })
    );
    const refresh = () => {
        renderPoints(points);
        balance.replaceChildren(createBalanceCard());
        runways.replaceChildren(createRunwayCard());
    };
    refresh();
    events.addEventListener('flight', refresh, { signal });
}

function renderPoints(root) {
    const points = findOpenPoints();
    const serious = points.filter(p => p.isSerious).length;
    root.replaceChildren(
        h('h3', {}, points.length ? `${points.length} open point${points.length > 1 ? 's' : ''}${serious ? `, ${serious} serious` : ''}` : 'No open points'),
        h('p', { class: 'secondary-text small' }, points.length ? 'Tap one to go there.' : 'Nothing in the app speaks against this flight. The decision is yours.'),
        h('ul', { class: 'issue-list' }, points.map(p => h('li', { class: p.isSerious ? 'serious' : 'caution' }, p.phase === 'preflight'
            ? p.text
            : h('button', { type: 'button', onclick: () => app.showPhase(p.phase) }, p.text, h('small', {}, PHASE_NAMES[p.phase])))))
    );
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
        const isShort = r.needed && r.runway && r.needed > r.runway.length;
        card.append(h('div', { class: 'runway' },
            h('b', {}, `${which === 'departure' ? 'Take-off' : 'Landing'} ${r.field.ident}`),
            selectField('Surface', r.surface, SURFACE_NAMES.map(s => [s, s]), s => updateFlight({ surface: { ...app.flight.surface, [which]: s } })),
            h('p', {}, r.densityAltitude === null ? 'Load the weather to get the density altitude.'
                : `Density altitude ${format('altitude', r.densityAltitude, { step: 10 })} (${r.temperature} °C, QNH ${r.qnh})`),
            h('p', { class: isShort ? 'error-text' : '' }, r.needed ? `Needed about ${format('length', r.needed)}` : 'Enter the AFM distances of the aircraft.',
                r.runway && `, longest runway ${format('length', r.runway.length)}`)));
    }
    card.append(h('p', { class: 'small secondary-text' },
        'Estimate to 50 ft without wind and slope, with the factors of the UK CAA Safety Sense Leaflet 7 and a margin of 33% for take-off and 43% for landing. The AFM is binding. Shifted thresholds are not considered.'));
    return card;
}

/**
 * Checklists of the aircraft. Ticks belong to the flight.
 */
export function createChecklists() {
    const { flight } = app;
    const aircraft = getAircraft();
    const card = h('div', { class: 'card checklists' }, h('h3', {}, 'Checklists'));
    if (!aircraft?.checklists?.length) {
        card.append(h('p', { class: 'secondary-text' }, 'The aircraft has no checklists.'));
        return card;
    }
    aircraft.checklists.forEach((list, l) => {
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
        card.append(h('details', {}, h('summary', {}, list.name, count), boxes, reset));
    });
    return card;
}
