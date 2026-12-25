// A part of the screen beside or below the map: the side view, also while planning. In flight also the waypoints or a chart.

import { icon, h, perFrame } from './../ui.js';
import { t } from './../translate.js';
import { unitOf } from './../units.js';
import { app, emit, events } from './context.js';
import { getAltitudes } from './performance.js';
import { getRouteKey } from './calculations.js';
import { findChart, getFolderItems } from './folder.js';
import { createRouteView, getGuidance, getShownPhase } from './fly.js';
import { FEET } from './nav.js';
import { createReader } from './reader.js';
import { createSideViewCard } from './sideView.js';
import { getProfile } from './terrain.js';

const INTERVAL = 5000; // ms, the map shows the position more often
const OPEN_KEY = 'flighttrack_split_open'; // Comes back until the pilot closes it
const LAYOUT_KEY = 'flighttrack_split_layout'; // 'below'|'beside'
const SMALL = '(max-width: 600px), (max-height: 500px)'; // The same as in style.css
const VIEWS = [['side', 'Side view'], ['route', 'Waypoints'], ['chart', 'Charts']];

const $ = (id) => document.getElementById(id);
let view = localStorage.getItem('flighttrack_split') || 'side';
let cleanup = null;
let profile = { key: null, samples: null };
let layout = localStorage.getItem(LAYOUT_KEY) || 'below';
let isWanted = localStorage.getItem(OPEN_KEY) === 'true';

export const isSplit = () => Boolean(cleanup);

const getFlight = () => app.active || app.flight;
const isUpright = () => window.matchMedia('(orientation: portrait)').matches;
const isBelow = () => layout === 'below' || isUpright();
// Upright or side by side there is no space for the map, this and another panel
const hasSpace = () => (isBelow() && !isUpright()) || ($('phase-panel').hidden && $('notes-panel').hidden);

/**
 * @param {Function} onShow - Closes the other panels, if there is no space for both
 */
export function setupSplit(onShow) {
    $('btn-split').addEventListener('click', () => {
        if (isSplit()) return closeSplit();
        setWanted(true);
        if (!hasSpace()) onShow();
        update();
    });
    $('btn-split-close').addEventListener('click', closeSplit);
    $('btn-split-layout').addEventListener('click', () => {
        layout = layout === 'below' ? 'beside' : 'below';
        localStorage.setItem(LAYOUT_KEY, layout);
        if (!hasSpace()) onShow();
        update(true);
    });
    const observer = new MutationObserver(() => update());
    for (const id of ['phase-panel', 'notes-panel']) observer.observe($(id), { attributes: true, attributeFilter: ['hidden', 'class'] });
    window.addEventListener('resize', () => update());
    events.addEventListener('flight', () => update());
    update();
}

function setWanted(isOpen) {
    isWanted = isOpen;
    localStorage.setItem(OPEN_KEY, isOpen);
}

export function closeSplit() {
    setWanted(false);
    update();
}

// Opens and closes it with what is on the screen. It makes room for another panel and comes back after it.
let shown = null;
function update(isChanged = false) {
    const flight = getFlight();
    const canOpen = !window.matchMedia(SMALL).matches && Boolean(flight) && flight.status !== 'done' && (Boolean(app.active) || flight.route.length > 1);
    const root = document.querySelector('.app');
    root.classList.toggle('can-split', canOpen);
    const isShown = canOpen && isWanted && hasSpace() && !$('phase-panel').matches('.wide:not([hidden])');
    root.classList.toggle('split-below', isShown && isBelow());
    const state = isShown ? JSON.stringify([Boolean(app.active), flight.id, isBelow()]) : null;
    if (state === shown && !isChanged) return;
    shown = state;
    if (isShown) open();
    else close();
    emit('split');
}

function close() {
    cleanup?.abort();
    cleanup = null;
    $('split-panel').hidden = true;
    $('split-content').replaceChildren();
    $('btn-split').setAttribute('aria-expanded', 'false');
}

function open() {
    cleanup?.abort();
    cleanup = new AbortController();
    const { signal } = cleanup;
    $('split-panel').hidden = false;
    $('btn-split').setAttribute('aria-expanded', 'true');
    const layoutButton = $('btn-split-layout');
    layoutButton.setAttribute('aria-label', t(isBelow() ? 'Beside the map' : 'Below the map'));
    layoutButton.replaceChildren(icon(isBelow() ? 'split' : 'splitBelow'));
    // The other views belong to the flight in the air
    const isFlying = Boolean(app.active);
    const current = isFlying ? view : 'side';
    $('split-tabs').hidden = !isFlying;
    $('split-title').hidden = isFlying;
    $('split-tabs').replaceChildren(...VIEWS.map(([id, name]) => h('button', {
        type: 'button', 'aria-pressed': String(id === view), onclick: () => {
            view = id;
            localStorage.setItem('flighttrack_split', id);
            open();
        }
    }, name)));
    const content = $('split-content');
    content.replaceChildren();
    content.classList.toggle('with-chart', current === 'chart');
    content.classList.toggle('with-side-view', current === 'side');
    const show = { side: showSideView, route: showRoute, chart: showCharts }[current];
    Promise.resolve(show(content, signal)).catch(err => console.error(err));
}

// Calls "refresh" while the panel can be seen, but not for the same position again
function follow(refresh, signal) {
    let shown = null;
    const run = () => {
        const state = `${app.gps?.fix?.time} ${app.gps?.status}`;
        if (document.hidden || state === shown) return;
        shown = state;
        refresh();
    };
    run();
    const timer = setInterval(run, INTERVAL);
    signal.addEventListener('abort', () => clearInterval(timer));
}

async function showSideView(root, signal) {
    let figure = null;
    let state = null;
    const place = () => {
        figure?.setPhase(app.active ? getShownPhase() : null);
        if (!app.active) return;
        const guidance = getGuidance();
        const isOnRoute = guidance?.left !== undefined && !app.active?.direct;
        const altitude = app.gps?.fix?.altitude ?? null;
        figure?.setPosition(isOnRoute ? guidance.totalLeft : null, isOnRoute && altitude !== null ? altitude * FEET : null);
    };
    const build = async () => {
        const flight = getFlight();
        if (!flight) return;
        const key = getRouteKey(flight);
        const width = Math.max(320, root.clientWidth - 24);
        const height = Math.max(150, isBelow() ? root.clientHeight - 84 : Math.min(460, root.clientHeight * 0.7));
        const wanted = JSON.stringify([key, getAltitudes(flight), flight.inactive, flight.route, flight.radii, flight.aircraftId, flight.offBlock.slice(0, 13), flight.briefing?.qnh, app.airspaces.length, width, height, unitOf('altitude'), unitOf('distance')]);
        if (wanted === state) return;
        state = wanted;
        if (flight.route.length < 2) return root.replaceChildren(h('p', { class: 'secondary-text' }, 'Needs a route.'));
        if (profile.key !== key) {
            root.replaceChildren(createSideViewCard(null, { flight, isCompact: true }));
            const samples = await getProfile(flight.route);
            profile = { key: samples.some(s => s.ground === null) ? null : key, samples };
        }
        if (signal.aborted || state !== wanted) return;
        const card = createSideViewCard(profile.samples, { flight, height, width, isCompact: true });
        figure = card;
        root.replaceChildren(card);
        place();
    };
    const rebuild = () => build().catch(err => console.error(err));
    for (const name of ['flight', 'data']) events.addEventListener(name, rebuild, { signal });
    const observer = new ResizeObserver(perFrame(rebuild));
    observer.observe(root);
    signal.addEventListener('abort', () => observer.disconnect());
    await build();
    if (!signal.aborted) follow(place, signal);
}

function showRoute(root, signal) {
    let isPressed = false; // Replacing a button between press and release would swallow the tap
    root.addEventListener('pointerdown', () => { isPressed = true; }, { signal });
    for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, () => { isPressed = false; }, { signal });
    const refresh = () => {
        if (!app.active || isPressed) return;
        const next = h('div', {}, createRouteView());
        const isSame = next.childNodes.length === root.childNodes.length && [...next.childNodes].every((n, i) => n.isEqualNode(root.childNodes[i]));
        if (!isSame) root.replaceChildren(...next.childNodes);
    };
    events.addEventListener('flight', refresh, { signal });
    follow(refresh, signal);
}

async function showCharts(root, signal) {
    const items = await getFolderItems(app.active);
    if (signal.aborted) return;
    if (!items.length) return root.replaceChildren(h('p', { class: 'secondary-text' }, 'No chart of these airfields is on this device.'));
    const reader = createReader(items, findChart(items, getShownPhase()));
    signal.addEventListener('abort', reader.close);
    root.replaceChildren(reader.element);
}
