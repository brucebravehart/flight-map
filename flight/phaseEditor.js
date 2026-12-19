// Preparing the phases of the flight in Plan: frequencies, charts, notes and checklist for each one

import { button, field, h, parseNumber, selectField, setCodeInput, toast } from './../ui.js';
import { getRouteKey } from './calculations.js';
import { app, events, getAircraft, updateFlight } from './context.js';
import { FLIGHT_PHASES, getPhaseSetup, RADII } from './phases.js';
import { unitField } from './../units.js';

export function createPhaseEditor(signal) {
    const card = h('div', { class: 'card', id: 'phases', 'data-place': 'phases' });
    const opened = new Set(); // Stay open when something changes
    const render = () => {
        const { flight } = app;
        if (flight.route.length < 2) {
            card.replaceChildren(h('h3', {}, 'Flight phases'), h('p', { class: 'secondary-text' }, 'Suggested as soon as the route is planned.'));
            return;
        }
        const isChecked = flight.checks.phases === getRouteKey(flight);
        card.replaceChildren(
            h('h3', {}, 'Flight phases'),
            h('p', { class: 'small secondary-text' }, 'In flight, the app switches to the next phase by itself and shows what is prepared here. Suggested from your route, change what doesn\'t fit.'),
            ...FLIGHT_PHASES.map(phase => createPhase(phase, opened, render)),
            h('label', { class: 'check-line' }, h('input', {
                type: 'checkbox', class: 'tick', checked: isChecked,
                onchange: e => updateFlight({ checks: { ...flight.checks, phases: e.target.checked ? getRouteKey(flight) : null } })
            }), h('span', {}, 'I have checked the phases')));
    };
    // Typing in a field must not be interrupted, and most changes don't concern the phases
    let shown = null;
    const refresh = () => {
        const { route, phases = {}, checks, aircraftId } = app.flight;
        const choices = FLIGHT_PHASES.map(({ id }) => [phases[id]?.frequencies, phases[id]?.charts]);
        const state = JSON.stringify([route, choices, checks.phases, aircraftId, app.map.charts.length, app.fields.all.length]);
        if (state === shown) return;
        shown = state;
        render();
    };
    refresh();
    for (const name of ['flight', 'data', 'charts']) events.addEventListener(name, refresh, { signal });
    return card;
}

function createPhase({ id, name, end }, opened, render) {
    const { flight } = app;
    const setup = getPhaseSetup(flight, id);
    const save = (change) => updateFlight({ phases: { ...flight.phases, [id]: { ...flight.phases?.[id], ...change } } });
    const summary = setup.frequencies.length ? setup.frequencies[0].mhz.toFixed(3) + (setup.frequencies.length > 1 ? ` +${setup.frequencies.length - 1}` : '') : 'no frequency';

    const frequencyName = h('input', { type: 'text', placeholder: 'Name' });
    const frequencyValue = h('input', { type: 'text', placeholder: '118.275', inputMode: 'decimal', autocomplete: 'off' });
    frequencyName.setAttribute('aria-label', 'Name of the frequency');
    frequencyValue.setAttribute('aria-label', 'Frequency in MHz');
    setCodeInput(frequencyName);
    const add = () => {
        const mhz = parseNumber(frequencyValue.value);
        if (!(mhz >= 108 && mhz < 137)) {
            toast('Enter a frequency between 108 and 137 MHz.', { type: 'error' });
            return;
        }
        save({ frequencies: [...setup.frequencies, { name: frequencyName.value.trim().toUpperCase() || 'RADIO', mhz }] });
    };
    const toggle = (label, checked, onChange) => h('label', { class: 'check-line' },
        h('input', { type: 'checkbox', class: 'tick', checked, onchange: e => onChange(e.target.checked) }), h('span', {}, label));
    const lists = getAircraft(flight)?.checklists || [];
    const radius = { departure: ['departure', 'Until this far from the airfield'], arrival: ['arrival', 'Starts this far before the airfield'], approach: ['approach', 'Starts this far before the airfield'] }[id];

    return h('details', {
        open: opened.has(id), ontoggle: (e) => { if (e.target.open) opened.add(id); else if (e.target.isConnected) opened.delete(id); }
    },
    h('summary', {}, h('span', {}, name, end && setup.waypoint ? ` ${setup.waypoint.name}` : ''), h('small', { class: 'secondary-text' }, summary)),
    h('div', { class: 'stack phase-form' },
        h('h4', {}, 'Frequencies'),
        id === 'cruise' && h('p', { class: 'small secondary-text' }, 'Flight information in the order of the route, from the ICAO chart, and the towers near it. In flight, the one of your position comes first.'),
        h('ul', { class: 'leg-list' }, setup.frequencies.map((f, i) => h('li', {},
            h('span', { class: 'grow' }, f.name), h('b', { class: 'frequency' }, f.mhz.toFixed(3)),
            button(`Remove ${f.name}`, { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => save({ frequencies: setup.frequencies.toSpliced(i, 1) }) })))),
        h('div', { class: 'row add-frequency' }, frequencyName, frequencyValue, button('Add', { onClick: add })),
        h('h4', {}, 'Shown on the map'),
        toggle('ICAO chart of Switzerland', setup.icao, icao => save({ icao })),
        toggle('Glider chart of Switzerland', setup.glider, glider => save({ glider })),
        app.map.charts.map(chart => toggle(chart.title, setup.charts.includes(chart.id),
            isOn => save({ charts: isOn ? [...setup.charts, chart.id] : setup.charts.filter(c => c !== chart.id) }))),
        !app.map.charts.length && h('p', { class: 'small secondary-text' }, 'Approach charts can be added in the menu under Charts. They appear here once they are placed on the map.'),
        h('label', { class: 'field' }, h('span', {}, 'Notes for this phase'), h('textarea', {
            rows: 2, value: setup.notes, placeholder: 'Route, reporting points, altitudes, calls…', onchange: e => save({ notes: e.target.value.trim() })
        })),
        h('div', { class: 'fields' },
            lists.length > 0 && selectField('Checklist', String(setup.checklist), [['-1', 'None'], ...lists.map((l, i) => [String(i), l.name])], v => save({ checklist: Number(v) })),
            radius && unitField(radius[1], 'distance', flight.radii?.[radius[0]] ?? RADII[radius[0]], v => updateFlight({ radii: { ...flight.radii, [radius[0]]: v || RADII[radius[0]] } }), { max: 100 })),
        button('Use the suggestion again', {
            className: 'quiet', onClick: () => {
                updateFlight({ phases: { ...flight.phases, [id]: undefined } });
                render();
            }
        })));
}
