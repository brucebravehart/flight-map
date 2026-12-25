// Half of the screen in flight: the side view, the waypoints or a chart, next to the map

import { h } from './../ui.js';
import { app, events } from './context.js';
import { getRouteKey } from './calculations.js';
import { findChart, getFolderItems } from './folder.js';
import { createRouteView, getGuidance, getShownPhase } from './fly.js';
import { FEET } from './nav.js';
import { createReader } from './reader.js';
import { createSideViewCard } from './sideView.js';
import { getProfile } from './terrain.js';

const INTERVAL = 5000; // ms, the map shows the position more often
const VIEWS = [['side', 'Side view'], ['route', 'Waypoints'], ['chart', 'Charts']];

const $ = (id) => document.getElementById(id);
let view = localStorage.getItem('flighttrack_split') || 'side';
let cleanup = null;
let profile = { key: null, samples: null };
let onResize = () => { };

export const isSplit = () => Boolean(cleanup);

/**
 * @param {Function} onShow - Called before it opens, closes the other panels
 */
export function setupSplit(onShow, afterResize) {
    onResize = afterResize;
    $('btn-split').addEventListener('click', () => {
        if (isSplit()) return closeSplit();
        onShow();
        open();
    });
    $('btn-split-close').addEventListener('click', closeSplit);
    events.addEventListener('flight', () => { if (!app.active) closeSplit(); });
}

export function closeSplit() {
    if (!cleanup) return;
    cleanup.abort();
    cleanup = null;
    $('split-panel').hidden = true;
    $('split-content').replaceChildren();
    $('btn-split').setAttribute('aria-expanded', 'false');
    onResize();
}

function open() {
    cleanup?.abort();
    cleanup = new AbortController();
    const { signal } = cleanup;
    $('split-panel').hidden = false;
    $('btn-split').setAttribute('aria-expanded', 'true');
    $('split-tabs').replaceChildren(...VIEWS.map(([id, name]) => h('button', {
        type: 'button', 'aria-pressed': String(id === view), onclick: () => {
            view = id;
            localStorage.setItem('flighttrack_split', id);
            open();
        }
    }, name)));
    const content = $('split-content');
    content.replaceChildren();
    content.classList.toggle('with-chart', view === 'chart');
    onResize();
    const show = { side: showSideView, route: showRoute, chart: showCharts }[view];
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
    let shown = null;
    const place = () => {
        const guidance = getGuidance();
        const isOnRoute = guidance?.left !== undefined && !app.active?.direct;
        const altitude = app.gps?.fix?.altitude ?? null;
        figure?.setPosition(isOnRoute ? guidance.totalLeft : null, isOnRoute && altitude !== null ? altitude * FEET : null);
    };
    const build = async () => {
        const flight = app.active;
        if (!flight) return;
        const key = getRouteKey(flight);
        const state = JSON.stringify([key, flight.altitude, flight.inactive, flight.route]);
        if (state === shown) return;
        shown = state;
        if (flight.route.length < 2) return root.replaceChildren(h('p', { class: 'secondary-text' }, 'Needs a route.'));
        if (profile.key !== key) {
            root.replaceChildren(createSideViewCard(null, { flight }));
            const samples = await getProfile(flight.route);
            profile = { key: samples.some(s => s.ground === null) ? null : key, samples };
        }
        if (signal.aborted || state !== shown) return;
        const card = createSideViewCard(profile.samples, { flight, height: Math.min(420, Math.max(220, root.clientHeight * 0.55)), width: Math.min(720, Math.max(340, root.clientWidth - 32)) });
        figure = card;
        root.replaceChildren(card);
        place();
    };
    events.addEventListener('flight', () => build().catch(err => console.error(err)), { signal });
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
