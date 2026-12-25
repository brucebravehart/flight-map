// All charts of a flight in the order they are needed: departure, on the way, destination, alternate.
// It uses the charts that were chosen for the phases, and PDFs of these airfields that have no place on the map.

import { button, chartTitle, h } from './../ui.js';
import { getChartCorners } from './../chartGeometry.js';
import { app, events, getField, getLabel } from './context.js';
import { distance } from './nav.js';
import { FLIGHT_PHASES, getPhaseSetup, suggestCharts } from './phases.js';
import { openReader, toItem } from './reader.js';

function getSize({ config }) {
    try {
        const [a, , c] = getChartCorners(config, config.aspect ?? 0.7);
        return Math.hypot((a[0] - c[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - c[1]);
    } catch {
        return Infinity;
    }
}

/**
 * @param {Array} charts - Placed charts of the map: [{ id, title, config }]
 * @param {Array} others - [{ name of the PDF, ident of its airfield|null }], all PDFs
 * @returns {Array} [{ pdf, page, title, group, phases }], every PDF once
 */
export function getFolder(flight, charts, others = []) {
    const { route, alternate } = flight;
    if (!route.length) return [];
    const byId = new Map(charts.map(c => [c.id, c]));
    const found = new Map();
    const add = (group, phases, waypoint, ids, isSmallFirst) => {
        const list = [...new Set(ids)].map(id => byId.get(id)).filter(Boolean).sort((a, b) => (getSize(a) - getSize(b)) * (isSmallFirst ? 1 : -1));
        const unplaced = waypoint ? others.filter(o => (o.ident ? o.ident === waypoint.name : o.name.toUpperCase().includes(waypoint.name.toUpperCase())) && !charts.some(c => c.config.pdf_name === o.name)) : [];
        for (const item of [...list.map(c => ({ pdf: c.config.pdf_name, page: c.config.page || 1 })), ...unplaced.map(o => ({ pdf: o.name, page: 1 }))]) {
            const known = found.get(item.pdf);
            if (known) known.phases.push(...phases);
            else found.set(item.pdf, { ...item, title: chartTitle(item.pdf), group, phases: [...phases] });
        }
    };
    const chosen = (...phases) => phases.flatMap(id => getPhaseSetup(flight, id).charts);
    const [start, end] = [route[0], route.at(-1)];
    const isRound = route.length > 1 && distance(start, end) < 1;
    // First the plan of the airfield, then its surroundings. Before landing the other way round.
    add(isRound ? `Departure and destination ${getLabel(start)}` : `Departure ${getLabel(start)}`, ['taxi', 'departure'], start, chosen('taxi', 'departure'), true);
    if (route.length > 1) {
        add('En route', ['cruise'], null, chosen('cruise'), false);
        for (const stop of route.slice(1, -1).filter(w => getField(w) && distance(w, start) > 1 && distance(w, end) > 1)) add(`En route ${getLabel(stop)}`, ['cruise'], stop, suggestCharts(stop, charts), false);
        add(`Destination ${getLabel(end)}`, ['arrival', 'approach', 'parking'], end, chosen('arrival', 'approach', 'parking'), false);
    }
    if (alternate) add(`Alternate ${getLabel(alternate)}`, [], alternate, suggestCharts(alternate, charts), false);
    return [...found.values()];
}

async function loadFolder(flight) {
    const [names, facts, configs] = await Promise.all([app.storage.getAllPDFNames(), app.storage.getAll('chart_facts'), app.storage.getAll('chart_configs')]);
    const idents = new Map(facts.map(f => [f.id, f.facts?.ident]));
    for (const { pdf_name: name, airport } of configs) if (airport) idents.set(name, airport);
    return getFolder(flight, app.map.charts, names.map(name => ({ name, ident: idents.get(name) || null })));
}

const toItems = (folder) => folder.map(({ pdf, page, title, group, phases }) => toItem(pdf, title, { page, group, phases }));

// The chart for this phase, or the next one that will be needed
export function findChart(items, phase) {
    const ids = FLIGHT_PHASES.map(p => p.id);
    for (const id of ids.slice(Math.max(0, ids.indexOf(phase)))) {
        const index = items.findIndex(i => i.phases.includes(id));
        if (index >= 0) return index;
    }
    return 0;
}

/**
 * @param {string|null} phase - Begins with the first chart of this phase
 */
export async function openFolder(flight, phase = null) {
    const folder = await loadFolder(flight);
    if (!folder.length) return false;
    openReader(toItems(folder), findChart(folder, phase));
    return true;
}

/**
 * For the split view
 */
export const getFolderItems = async (flight) => toItems(await loadFolder(flight));

export function createFolderCard(signal) {
    const card = h('div', { class: 'card', 'data-place': 'folder' });
    const { flight } = app;
    let shown = null;
    const render = async () => {
        const folder = await loadFolder(flight);
        const state = JSON.stringify(folder);
        if (signal.aborted || state === shown) return;
        shown = state;
        const groups = [...new Set(folder.map(f => f.group))];
        card.replaceChildren(h('h3', {}, 'Charts of this flight'), ...(folder.length ? [
            h('p', { class: 'small secondary-text' }, 'In the order you need them. The arrows at the top lead from one to the next, and you can draw on them.'),
            ...groups.flatMap(group => [h('h4', {}, group), h('ul', { class: 'leg-list' }, folder.map((f, i) => f.group === group && h('li', {},
                h('span', { class: 'grow' }, f.title), button('Read', { onClick: () => openReader(toItems(folder), i) }))))])
        ] : [h('p', { class: 'secondary-text' }, 'No chart of these airfields is on this device.'), h('a', { class: 'btn', href: './settings/documents/' }, 'Add charts')]));
    };
    const refresh = () => render().catch(err => console.error(err));
    refresh();
    for (const name of ['flight', 'charts']) events.addEventListener(name, refresh, { signal });
    return card;
}
