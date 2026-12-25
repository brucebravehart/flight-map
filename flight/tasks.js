// What has to be done before the next stage. A flight only moves on when nothing is open.
// Tasks have to be done. Everything else has to be accepted by the pilot, so it can't be overlooked.

import { getBriefing } from './weather.js';
import { isReachable } from './reminders.js';
import { t } from './../translate.js';
import { button, h } from './../ui.js';
import { describeFoehn, findMinimumIssues } from './advice.js';
import { findOpenPoints } from './calculations.js';
import { app, events, STAGES, updateFlight } from './context.js';
import { getGroundChecklists } from './phases.js';
import { areMapsMissing } from './prepare.js';

const NAMES = Object.fromEntries(STAGES.map(s => [s.id, s.name]));

/**
 * @param {string} stage - Also includes the stages before it, they may have open points again
 * @returns {{ open: object[], accepted: object[] }} points: { key, phase, text, isSerious, isTask }
 */
export function getPoints(stage, flight = app.flight) {
    const last = STAGES.findIndex(s => s.id === stage);
    const points = findOpenPoints(flight);
    const add = (text, place = null, action) => points.push({ key: text, phase: 'preflight', text, place, action, isSerious: false, isTask: false });
    for (const list of getGroundChecklists(flight)) {
        if (/passenger/i.test(list.name) && flight.persons < 2) continue;
        if ((flight.checklists[list.index] || []).length < list.items.length) add(`Checklist "${list.name}" is not complete`, `checklist-${list.index}`);
    }
    for (const text of findMinimumIssues(flight)) points.push({ key: text, phase: 'brief', text, isSerious: true, isTask: false });
    const foehn = describeFoehn(getBriefing(flight)?.foehn);
    if (foehn) points.push({ key: foehn, phase: 'brief', text: foehn, isSerious: Math.abs(flight.briefing.foehn) >= 8, isTask: false });
    if (['denied', 'unsupported'].includes(app.gps?.status)) add('Location is off, the flight can\'t be recorded', app.gps.status === 'denied' ? 'location' : null, 'How to fix');
    if (flight === app.flight && areMapsMissing()) add('Maps and terrain are not stored yet', 'ready');
    for (const r of flight.reminders || []) {
        if (!r.done && !isReachable(r, flight.route)) points.push({ key: `reminder-${r.id}`, phase: 'plan', text: `The place of the reminder "${r.text}" is not on the route`, place: 'reminders', isSerious: false, isTask: false });
    }
    const relevant = points.filter(p => STAGES.findIndex(s => s.id === p.phase) <= last);
    const isAccepted = (p) => !p.isTask && Boolean(flight.accepted?.[p.key]);
    return { open: relevant.filter(p => !isAccepted(p)), accepted: relevant.filter(isAccepted) };
}

// Tasks of the debriefing
const LINKS = {
    'aircraft-data': () => `./settings/aircraft/?id=${encodeURIComponent(app.flight.aircraftId ?? '')}`,
    pilot: () => './settings/pilot/'
};

/**
 * Scrolls to the place where something is entered, and marks it for a moment
 * @param {string} place - Value of data-place, or a name in LINKS for another page
 */
export function showPlace(place) {
    if (LINKS[place]) {
        sessionStorage.setItem('flighttrack_return', 'true'); // Shows the way back there, see ui.js
        window.location.href = LINKS[place]();
        return;
    }
    const element = document.querySelector(`#phase-content [data-place="${place}"]`);
    if (!element) return;
    for (let e = element.closest('details'); e; e = e.parentElement.closest('details')) e.open = true;
    const isInput = element.matches('input');
    const target = isInput ? element.closest('label') : element;
    target.scrollIntoView({ block: isInput ? 'center' : 'start' });
    target.classList.add('pointed');
    setTimeout(() => target.classList.remove('pointed'), 2500);
    if (isInput && element.type === 'text') element.focus({ preventScroll: true });
}

function solve({ phase, place }) {
    if (place === 'location') return app.explainLocation();
    if (place === 'route') return app.showStage('plan', true);
    if (phase !== app.stage) app.showStage(phase, false);
    showPlace(place);
}

export function getDebriefTasks(flight = app.flight) {
    const { times } = flight;
    const tasks = [];
    if (!times.offBlock || !times.onBlock) tasks.push('Enter the block times');
    else if (Date.parse(times.onBlock) <= Date.parse(times.offBlock)) tasks.push('On-block has to be after off-block');
    if (times.takeoff && !times.landing) tasks.push('Enter the landing time');
    if (!flight.landings) tasks.push('Enter the number of landings');
    if (flight.fuelUsed === null) tasks.push('Enter the fuel used');
    return tasks;
}

const setAccepted = (key, isAccepted) => updateFlight({ accepted: { ...app.flight.accepted, [key]: isAccepted ? new Date().toISOString() : undefined } });

/**
 * Card at the top of every stage
 */
export function createTasksCard(stage, signal) {
    const card = h('div', { class: 'card tasks' });
    let wasOpen = false;
    let shown = null;
    const render = () => {
        const { open, accepted } = getPoints(stage);
        // A new button between press and release would swallow the tap
        const state = JSON.stringify([open, accepted]);
        if (state === shown) return;
        shown = state;
        wasOpen = card.querySelector('details')?.open ?? wasOpen;
        const describe = (p) => [p.text, p.phase !== stage && h('small', {}, NAMES[p.phase])];
        // The stages before get one line each, their points are listed there
        const here = open.filter(p => p.phase === stage);
        const before = STAGES.map(s => ({ ...s, points: open.filter(p => p.phase === s.id && s.id !== stage) })).filter(s => s.points.length);
        card.replaceChildren(...[
            h('h3', {}, open.length ? `${open.length} open point${open.length > 1 ? 's' : ''}` : `${NAMES[stage]} is complete`),
            here.length > 0 && h('p', { class: 'small secondary-text' }, 'Do the blue points. Fix the others, or accept them to go on anyway.'),
            open.length > 0 && h('ul', { class: 'issue-list' },
                before.map(s => h('li', { class: s.points.some(p => p.isSerious) ? 'serious' : 'task' },
                    h('span', { class: 'grow' }, `${t(s.name)}: ${t(s.points.length === 1 ? '1 open point' : `${s.points.length} open points`)}`),
                    button('Go there', { onClick: () => app.showStage(s.id, false) }))),
                here.map(p => h('li', { class: p.isSerious ? 'serious' : p.isTask ? 'task' : 'caution' },
                    h('span', { class: 'grow' }, p.text),
                    h('span', { class: 'actions' }, p.place && button(p.action || 'Show me', { onClick: () => solve(p) }),
                        !p.isTask && button('Accept', { onClick: () => setAccepted(p.key, true) }))))),
            accepted.length > 0 && h('details', { open: wasOpen }, h('summary', {}, `${accepted.length} accepted by you`),
                h('ul', { class: 'issue-list' }, accepted.map(p => h('li', { class: 'done' },
                    h('span', { class: 'grow' }, describe(p)), button('Undo', { className: 'quiet', onClick: () => setAccepted(p.key, false) })))))
        ].filter(Boolean));
    };
    render();
    events.addEventListener('flight', render, { signal });
    events.addEventListener('tasks', render, { signal });
    return card;
}
