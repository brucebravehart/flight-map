// What has to be done before the next stage. A flight only moves on when nothing is open.
// Tasks have to be done. Everything else has to be accepted by the pilot, so it can't be overlooked.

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
    const add = (text) => points.push({ key: text, phase: 'preflight', text, isSerious: false, isTask: false });
    for (const list of getGroundChecklists(flight)) {
        if (/passenger/i.test(list.name) && flight.persons < 2) continue;
        if ((flight.checklists[list.index] || []).length < list.items.length) add(`Checklist "${list.name}" is not complete`);
    }
    for (const text of findMinimumIssues(flight)) points.push({ key: text, phase: 'brief', text, isSerious: true, isTask: false });
    const foehn = describeFoehn(flight.briefing?.foehn);
    if (foehn) points.push({ key: foehn, phase: 'brief', text: foehn, isSerious: Math.abs(flight.briefing.foehn) >= 8, isTask: false });
    if (['denied', 'unsupported'].includes(app.gps?.status)) add('Location is off, the flight can\'t be recorded');
    if (flight === app.flight && areMapsMissing()) add('Maps and terrain are not stored yet');
    const relevant = points.filter(p => STAGES.findIndex(s => s.id === p.phase) <= last);
    const isAccepted = (p) => !p.isTask && Boolean(flight.accepted?.[p.key]);
    return { open: relevant.filter(p => !isAccepted(p)), accepted: relevant.filter(isAccepted) };
}

// Tasks of the debriefing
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
        card.replaceChildren(...[
            h('h3', {}, open.length ? `${open.length} open point${open.length > 1 ? 's' : ''}` : `${NAMES[stage]} is complete`),
            open.length > 0 && h('ul', { class: 'issue-list' }, open.map(p => h('li', { class: p.isSerious ? 'serious' : p.isTask ? 'task' : 'caution' },
                h('span', { class: 'grow' }, describe(p)),
                p.phase !== stage ? button('Go there', { onClick: () => app.showStage(p.phase) })
                    : !p.isTask && button('Accept', { onClick: () => setAccepted(p.key, true) })))),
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
