// All flights with their stage, and the logbook

import { createAircraftPicture } from './../aircraftPicture.js';
import { button, h, icon } from './../ui.js';
import { format } from './../units.js';
import { computePlan } from './calculations.js';
import { app, events, getAircraft, getFlights, getRouteName, getStage, STAGES } from './context.js';
import { isDownloading } from './flightData.js';
import { createUpdateReminder } from './freshness.js';
import { createDownloadBar } from './pending.js';
import { getCurrentPhase, getPhase } from './phases.js';
import { options } from './../options.js';
import { renderLogbook } from './log.js';
import { getDebriefTasks, getPoints } from './tasks.js';
import { formatClock, formatDuration } from './nav.js';

let tab = 'flights';

// The day in UTC, like all times
function formatDate(iso) {
    const days = Math.floor(Date.parse(iso) / 86400000) - Math.floor(Date.now() / 86400000);
    return { '-1': 'Yesterday', 0: 'Today', 1: 'Tomorrow' }[days]
        ?? new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export async function renderFlights(root, signal) {
    const content = h('div', { class: `stack ${tab === 'flights' ? 'flight-list' : ''}` });
    const tabs = h('div', { class: 'segmented', role: 'group' }, [['flights', 'Flights'], ['logbook', 'Logbook']].map(([id, name]) =>
        h('button', { type: 'button', 'aria-pressed': String(tab === id), onclick: () => { tab = id; app.showList(); } }, name)));
    const create = button('New flight', { className: 'primary', iconName: 'plus', onClick: () => app.newFlight() });
    root.append(h('div', { class: 'list-tools' }, tabs, create), content);
    if (tab === 'logbook') return renderLogbook(content, signal);

    const flights = await getFlights();
    if (signal.aborted) return;
    const at = (stages) => flights.filter(f => stages.includes(getStage(f)));
    const planned = at(['plan', 'brief', 'preflight']).sort((a, b) => a.offBlock.localeCompare(b.offBlock));
    const group = (title, list, hint) => (list.length || hint) && h('section', { class: 'flight-group' }, h('h3', {}, title),
        list.length ? h('div', { class: 'flight-rows' }, list.map(createRow)) : h('p', { class: 'secondary-text' }, hint));
    // The download card goes away once the data is there
    if (app.fields.isEmpty) events.addEventListener('data', () => app.showList(), { signal, once: true });
    const isNew = app.fields.isEmpty || !app.aircraft.length || !(flights.length || app.logbook.length);
    create.hidden = isNew && !flights.length; // The first steps have this button too
    content.append(...[
        isNew && createStartCard(flights),
        !isNew && createUpdateReminder(),
        createBackupReminder(flights),
        group('Flying now', at(['fly'])),
        group('To debrief', at(['log']).sort((a, b) => b.created.localeCompare(a.created))),
        group('Planned', planned, !isNew && 'No planned flights. Tap New flight, or an airfield on the map.')
    ].filter(Boolean));
}

// The first steps, until there is data, an aircraft and a flight
function createStartCard(flights) {
    const goToSetup = (step) => () => {
        localStorage.setItem('flighttrack_setup_step', step);
        window.location.href = './setup/';
    };
    const steps = [
        ['Airfields and airspaces', isDownloading() ? 'Downloading. You can already go on.' : 'Download them once, about 20 MB', !app.fields.isEmpty, !isDownloading() && 'Download', goToSetup(1)],
        ['Your aircraft', 'Registration, speed and fuel are enough to begin', app.aircraft.length > 0, 'Add', goToSetup(4)],
        ['Your first flight', 'Plan any route. You can fly it in the simulator before a real one', flights.length > 0, 'New flight', () => app.newFlight()]
    ];
    const next = steps.findIndex(([, , isDone]) => !isDone);
    return h('div', { class: 'card start-card' }, h('h3', {}, 'First steps'),
        h('ol', {}, steps.map(([name, text, isDone, label, onClick], i) => h('li', { class: isDone ? 'done' : '' },
            h('i', { 'aria-hidden': 'true' }, isDone ? '✓' : String(i + 1)),
            h('span', { class: 'grow' }, h('b', {}, name), h('small', { class: 'secondary-text' }, isDone ? 'Done' : text), !isDone && i === 0 && isDownloading() && createDownloadBar()),
            !isDone && label && button(label, { className: i === next ? 'primary' : '', onClick })))),
        h('a', { class: 'btn quiet', href: './tutorial/' }, 'How the app works'));
}

// Only when there is something to lose
function createBackupReminder(flights) {
    const done = flights.filter(f => f.status === 'done').length + app.logbook.length;
    const first = [...flights.map(f => f.created), ...app.logbook.map(e => e.date)].filter(Boolean).sort()[0];
    const since = options.lastBackup || first;
    const days = since ? Math.floor((Date.now() - Date.parse(since)) / 86400000) : 0;
    if (!done || !options.backupDays || days < options.backupDays || app.active) return null;
    return h('div', { class: 'card row' }, h('p', { class: 'grow' }, options.lastBackup ? `The last backup is ${days} days old.` : 'Your flights and logbook were never backed up.', h('small', { class: 'secondary-text' }, ' They are only on this device.')),
        h('a', { class: 'btn', href: './settings/backup/' }, 'Save backup'));
}

function createRow(flight) {
    const stage = getStage(flight);
    const aircraft = getAircraft(flight);
    const { name } = STAGES.find(s => s.id === stage);
    const open = stage === 'fly' ? 0 : stage === 'log' ? getDebriefTasks(flight).length : getPoints(stage, flight).open.length;
    const start = flight.times.offBlock || flight.offBlock;
    const state = stage === 'fly' ? getPhase(getCurrentPhase(flight)).name : open ? `${open} open` : 'ready';
    const plan = flight.route.length > 1 ? computePlan(flight) : null;
    const details = [aircraft?.registration ?? 'No aircraft', plan?.distance > 0.1 && format('distance', plan.distance), plan?.minutes && formatDuration(plan.minutes)];
    return h('button', { type: 'button', class: 'flight-row', onclick: () => app.showFlight(flight) },
        h('span', { class: 'flight-picture' }, aircraft && createAircraftPicture(aircraft)),
        h('span', { class: 'flight-name' }, h('b', {}, getRouteName(flight)), h('small', {}, details.filter(Boolean).join(', '))),
        h('span', { class: 'flight-time' }, h('b', {}, formatDate(start)), h('small', {}, `${formatClock(start)} UTC`)),
        h('span', { class: `stage-chip ${stage === 'fly' ? 'fly' : open ? '' : 'ready'}` }, `${name}, ${state}`),
        icon('next'));
}
