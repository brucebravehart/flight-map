// All flights with their stage, and the logbook

import { createAircraftPicture } from './../aircraftPicture.js';
import { button, h } from './../ui.js';
import { app, getAircraft, getFlights, getRouteName, getStage, STAGES } from './context.js';
import { getCurrentPhase, getPhase } from './phases.js';
import { createDataCard } from './plan.js';
import { renderLogbook } from './log.js';
import { getDebriefTasks, getPoints } from './tasks.js';
import { formatClock } from './nav.js';

let tab = 'flights';

const formatDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export async function renderFlights(root, signal) {
    const content = h('div', { class: 'stack' });
    const tabs = h('div', { class: 'segmented', role: 'group' }, [['flights', 'Flights'], ['logbook', 'Logbook']].map(([id, name]) =>
        h('button', { type: 'button', 'aria-pressed': String(tab === id), onclick: () => { tab = id; app.showList(); } }, name)));
    root.append(tabs, content);
    if (tab === 'logbook') return renderLogbook(content, signal);

    const flights = await getFlights();
    if (signal.aborted) return;
    const at = (stages) => flights.filter(f => stages.includes(getStage(f)));
    const planned = at(['plan', 'brief', 'preflight']).sort((a, b) => a.offBlock.localeCompare(b.offBlock));
    const group = (title, list, hint) => (list.length || hint) && h('section', { class: 'stack' }, h('h3', {}, title),
        list.length ? list.map(createRow) : h('p', { class: 'secondary-text' }, hint));
    content.append(...[
        app.fields.isEmpty && createDataCard(),
        button('New flight', { className: 'primary', iconName: 'plus', onClick: () => app.newFlight() }),
        group('Flying now', at(['fly'])),
        group('To debrief', at(['log']).sort((a, b) => b.created.localeCompare(a.created))),
        group('Planned', planned, 'No planned flights. Tap New flight, or an airfield on the map.')
    ].filter(Boolean));
}

function createRow(flight) {
    const stage = getStage(flight);
    const aircraft = getAircraft(flight);
    const { name } = STAGES.find(s => s.id === stage);
    const open = stage === 'fly' ? 0 : stage === 'log' ? getDebriefTasks(flight).length : getPoints(stage, flight).open.length;
    const start = flight.times.offBlock || flight.offBlock;
    const state = stage === 'fly' ? getPhase(getCurrentPhase(flight)).name : open ? `${open} open` : 'ready';
    return h('button', { type: 'button', class: `card flight-row ${stage}`, onclick: () => app.showFlight(flight) },
        aircraft ? createAircraftPicture(aircraft) : h('span', { class: 'no-aircraft' }, 'No aircraft'),
        h('span', { class: 'grow' },
            h('b', {}, getRouteName(flight)),
            h('small', { class: 'secondary-text' }, `${formatDate(start)}, ${formatClock(start)} UTC`),
            h('span', { class: 'stage-chip' }, `${name}, ${state}`)));
}
