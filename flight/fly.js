// Step 4: next waypoint, warnings, nearest airfields, direct-to, recording

import { button, confirmDialog, h, toast, update } from './../ui.js';
import { describeSurface, longestRunway } from './airfields.js';
import { findAirspacesAt, findCrossings, formatLimits, isInAirspace, samplesAhead } from './airspaces.js';
import { computePlan, findOpenPoints } from './calculations.js';
import { app, createFlight, events, getAircraft, getField, openFlight, updateFlight } from './context.js';
import { openDebrief } from './log.js';
import { bearing, destination, distance, FEET, formatClock, formatDirection, formatDuration, turn } from './nav.js';
import { finishNotes } from './notes.js';
import { createChecklists } from './preflight.js';
import { FlightRecorder } from './recorder.js';
import { createReadyCard, loadTerrain } from './prepare.js';
import { getElevation } from './terrain.js';
import { format, formatNumber } from './../units.js';

const KNOTS = 1.94384;
const CHECK_INTERVAL = 4000; // ms between searches for airspaces and terrain
const AIRSPACE_MINUTES = 3;
const TERRAIN_MINUTES = 1.5;
const TERRAIN_MARGIN = 500; // ft
const SNOOZE = 600000;
const MIN_SPEED = 35; // kt, slower is no flight

const $ = (id) => document.getElementById(id);
let recorder = null;
let lastCheck = 0;
let lastTarget = { key: null, distance: Infinity };
let currentAlert = null;
const snoozed = new Map(); // Alert key -> time until it stays quiet
let tab = 'route';

export async function setupFly() {
    if (app.flight.status === 'flying') {
        recorder = await FlightRecorder.resume();
        loadTerrain();
    }
    $('alert-ok').addEventListener('click', () => {
        if (currentAlert) snoozed.set(currentAlert.key, Date.now() + SNOOZE);
        currentAlert?.onConfirm?.();
        showAlert(null);
    });
    $('nav-strip').addEventListener('click', () => app.showPhase('fly'));
    events.addEventListener('flight', renderStrip);
    // The system may end the app in the background
    document.addEventListener('visibilitychange', () => { if (document.hidden && isFlying()) recorder?.save(); });
    renderStrip();
}

const isFlying = () => app.flight.status === 'flying';
const isCurrent = () => app.gps && ['live', 'inaccurate'].includes(app.gps.status);

// --- Navigation ---

// The departure doesn't count, nothing of the route is left to fly from there. -1 if not found.
const findOnRoute = ({ lng, lat }) => app.flight.route.findIndex((w, i) => i > 0 && w.lng === lng && w.lat === lat);

// The waypoint ahead and the direction from which it is approached
function getTarget() {
    const { route, direct, activeLeg } = app.flight;
    if (direct) return { ...direct, index: findOnRoute(direct.to) };
    return route.length > 1 ? { from: route[activeLeg - 1], to: route[activeLeg], index: activeLeg } : null;
}

function getGuidance() {
    const target = getTarget();
    if (!target || !isCurrent()) return target && { target };
    const { fix } = app.gps;
    const left = distance(fix, target.to);
    const speed = (fix.speed || 0) * KNOTS;
    const rest = target.index > 0
        ? app.flight.route.slice(target.index + 1).reduce((sum, w, i) => sum + distance(app.flight.route[target.index + i], w), 0)
        : 0;
    const minutes = (nm) => (speed > 20 ? (nm / speed) * 60 : null);
    return { target, left, bearing: bearing(fix, target.to), minutes: minutes(left), totalMinutes: minutes(left + rest), totalLeft: left + rest };
}

// Switches to the next leg once the waypoint is reached or passed abeam
function advance() {
    const guidance = getGuidance();
    const { route } = app.flight;
    if (!guidance?.left || guidance.target.index < 0 || guidance.target.index >= route.length - 1) return;
    const key = JSON.stringify(guidance.target.to);
    const isLeaving = lastTarget.key === key && guidance.left > lastTarget.distance;
    const course = bearing(guidance.target.from, guidance.target.to);
    const isPassed = Math.abs(turn(course, guidance.bearing)) > 90;
    lastTarget = { key, distance: guidance.left };
    if (guidance.left < 0.3 || (guidance.left < 2.5 && isPassed && isLeaving)) {
        updateFlight({ activeLeg: guidance.target.index + 1, direct: null });
    }
}

export function flyDirect(waypoint) {
    if (!app.gps?.fix) {
        toast('Needs a GPS position.', { type: 'error' });
        return;
    }
    const { lng, lat } = app.gps.fix;
    const index = findOnRoute(waypoint);
    updateFlight({ direct: { from: { lng, lat }, to: waypoint }, ...(index > 0 && { activeLeg: index }) });
    app.map.centerOnAircraft();
    toast(`Direct to ${waypoint.name}`);
}

// --- Every GPS update ---

export async function onGps(state) {
    app.gps = state;
    if (isFlying() && recorder && isCurrent()) {
        advance();
        await recorder.add(state.fix, state.track);
    }
    if (!isFlying()) {
        if (currentAlert) showAlert(null);
        return;
    }
    if (!document.hidden) renderStrip();
    if (Date.now() - lastCheck > CHECK_INTERVAL) {
        lastCheck = Date.now();
        await checkAlerts();
    }
}

export function renderStrip() {
    update($('nav-strip'), { hidden: !isFlying() });
    if (!isFlying()) return;
    const guidance = getGuidance();
    const set = (id, text) => update($(id), { textContent: String(text ?? '--') });
    set('nav-next', guidance?.target.to.name);
    set('nav-bearing', guidance?.left !== undefined ? `${formatDirection(guidance.bearing)}°` : null);
    set('nav-distance', guidance?.left !== undefined ? formatNumber('distance', guidance.left) : null);
    set('nav-time', guidance?.minutes != null ? formatDuration(guidance.minutes) : null);
    const height = isCurrent() ? recorder?.height : null;
    set('nav-height', height != null ? formatNumber('altitude', Math.max(0, height), { step: 50 }) : null);
}

// --- Warnings ---

async function checkAlerts() {
    if (!isCurrent() || app.gps.fix.altitude === null) return showAlert(null);
    const { fix, track } = app.gps;
    const speed = (fix.speed || 0) * KNOTS;
    if (!isFlying() || speed < MIN_SPEED || !recorder?.isAirborne) return showAlert(null);
    const altitude = fix.altitude * FEET;
    const alerts = [];
    const qnh = app.flight.briefing?.qnh ?? undefined;

    if (track !== null) {
        const ahead = samplesAhead(fix, track, speed, AIRSPACE_MINUTES);
        const grounds = await Promise.all(ahead.map(getElevation));
        const samples = ahead.map((s, i) => ({ ...s, ground: grounds[i], altitude }));
        const minutes = (s) => (s.d / speed) * 60;

        const peak = samples.filter(s => s.ground !== null && minutes(s) <= TERRAIN_MINUTES).find(s => s.ground + TERRAIN_MARGIN > altitude);
        const isNearAirfield = () => app.fields.nearest(fix, 1)[0]?.distance < 3;
        if (peak && !isNearAirfield()) {
            alerts.push({ key: 'terrain', isSerious: true, text: describeTerrain(peak.ground, minutes(peak) * 60) });
        }
        for (const { space, sample } of findCrossings(app.airspaces, samples, qnh)) {
            const isInside = isInAirspace(space, fix, altitude, { ground: samples[0].ground, qnh });
            alerts.push({
                key: space.id, text: isInside ? `Inside ${space.name}` : `${space.name} in ${Math.max(1, Math.round(minutes(sample)))} min`, detail: formatLimits(space)
            });
        }
    }
    const interval = getAircraft()?.fuelReminder;
    const { takeoff } = app.flight.times;
    if (interval && takeoff) {
        const due = Math.floor((Date.now() - Date.parse(takeoff)) / 60000 / interval);
        if (due > (app.flight.fuelChecks || 0)) {
            alerts.push({ key: `fuel-${due}`, text: 'Check fuel and tank selector', onConfirm: () => updateFlight({ fuelChecks: due }) });
        }
    }
    showAlert(alerts.find(a => !(snoozed.get(a.key) > Date.now())) || null);
}

function describeTerrain(ground, seconds) {
    const height = format('altitude', ground, { step: 100 });
    return seconds < 10 ? `Terrain close: ${height}` : `Terrain ahead: ${height} in ${Math.round(seconds / 10) * 10} s`;
}

function showAlert(alert) {
    currentAlert = alert;
    update($('flight-alert'), { hidden: !alert });
    if (!alert) return;
    $('flight-alert').classList.toggle('failure', Boolean(alert.isSerious));
    const text = alert.detail ? `${alert.text} (${alert.detail})` : alert.text;
    if ($('alert-text').textContent !== text) $('alert-text').textContent = text;
}

// --- Panel ---

export function renderFly(root, signal) {
    const content = h('div', { class: 'stack' });
    const tabs = h('div', { class: 'segmented', role: 'group' }, [['route', 'Route'], ['nearest', 'Nearest'], ['checklists', 'Checklists']].map(([id, name]) => {
        const element = h('button', { type: 'button', onclick: () => { tab = id; select(); } }, name);
        element.dataset.tab = id;
        return element;
    }));
    const select = () => {
        tabs.childNodes.forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab));
        if (tab === 'checklists') content.replaceChildren(createChecklists());
        else refresh();
    };
    const refresh = () => {
        // Checklists keep their open and closed sections
        if (tab === 'checklists') return;
        const views = h('div', {}, tab === 'route' ? createRouteView() : createNearestView());
        const isSame = views.childNodes.length === content.childNodes.length &&
            [...views.childNodes].every((view, i) => view.isEqualNode(content.childNodes[i]));
        if (!isSame) content.replaceChildren(...views.childNodes);
    };
    // Replacing a button between press and release would swallow the tap
    let isPressed = false;
    let shownState = null;
    const press = (pressed) => () => { isPressed = pressed; };
    root.addEventListener('pointerdown', press(true), { signal });
    for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, press(false), { signal });
    const refreshIfNeeded = () => {
        const state = `${app.gps?.fix?.time} ${app.gps?.status} ${Math.floor(Date.now() / 60000)}`;
        if (document.hidden || isPressed || state === shownState) return;
        shownState = state;
        refresh();
    };
    const control = h('div');
    const renderControl = () => control.replaceChildren(isFlying()
        ? button('End flight', { onClick: endFlight })
        : h('div', { class: 'card' },
            h('p', { class: 'secondary-text' }, (count => (count ? `${count} open point${count > 1 ? 's' : ''} in Preflight.` : 'No open points.'))(findOpenPoints().length)),
            h('p', { class: 'small secondary-text' }, 'Keep the app open and the screen on, otherwise nothing is recorded. Warnings help, but never replace looking out, the official chart and your own navigation.'),
            button('Start flight', { className: 'primary', iconName: 'plane', onClick: startFlight })));
    // Goes away when the flight starts
    root.append(tabs, content, ...(isFlying() ? [] : [createReadyCard(signal, true)]), control);
    select();
    renderControl();
    events.addEventListener('flight', () => { refresh(); renderControl(); }, { signal });
    const timer = setInterval(refreshIfNeeded, 5000);
    signal.addEventListener('abort', () => clearInterval(timer));
}

async function startFlight() {
    recorder = new FlightRecorder();
    snoozed.clear();
    await updateFlight({ status: 'flying', times: {}, landings: 0, activeLeg: 1, direct: null, fuelChecks: 0 });
    app.map.centerOnAircraft();
    app.showPhase('fly', false);
    toast('Recording. Off-block time is taken when you start to move.');
}

async function endFlight() {
    const { flight } = app;
    if (!await confirmDialog({
        title: 'End the flight?',
        text: flight.checks.filed ? 'Recording stops. You filed a flight plan: close it now.' : 'Recording stops and the flight moves to the log.',
        confirm: 'End flight'
    })) return;
    const times = await recorder.finish();
    const notes = await finishNotes(flight.id);
    await updateFlight({ status: 'done', times, notes });
    recorder = null;
    showAlert(null);
    openFlight(createFlight());
    openDebrief(flight);
    app.showPhase('log');
}

function createRouteView() {
    const { flight } = app;
    const guidance = getGuidance();
    const plan = computePlan();
    if (!guidance) return [h('p', { class: 'card secondary-text' }, 'No route. Tap an airfield on the map and choose "Direct to", or use Nearest.')];
    const now = Date.now();
    const views = [];
    const row = (label, value) => h('div', { class: 'value-row' }, h('span', {}, label), h('b', {}, value));
    const aircraft = getAircraft();
    const start = flight.times.offBlock;
    const burned = aircraft?.fuelFlow && start ? (aircraft.taxiFuel || 0) + (flight.times.takeoff ? ((now - Date.parse(flight.times.takeoff)) / 3600000) * aircraft.fuelFlow : 0) : 0;
    const endName = (guidance.target.index < 0 ? guidance.target.to : flight.route.at(-1)).name;
    views.push(h('div', { class: 'card' },
        row(`Distance to ${endName}`, guidance.totalLeft === undefined ? '--' : format('distance', guidance.totalLeft)),
        row('Arrival', guidance.totalMinutes == null ? '--' : `${formatClock(now + guidance.totalMinutes * 60000)} UTC`),
        plan.arrival && start && row('Planned arrival', `${formatClock(Date.parse(start) + plan.minutes * 60000)} UTC`),
        flight.times.takeoff && row('In the air', formatDuration((now - Date.parse(flight.times.takeoff)) / 60000)),
        flight.fuelOnBoard !== null && aircraft?.fuelFlow && start && row('Fuel, calculated', format('fuel', Math.max(0, flight.fuelOnBoard - burned))),
        flight.direct && button('Back to the route', { onClick: () => updateFlight({ direct: null }) })));
    if (flight.route.length > 1) {
        views.push(h('ol', { class: 'card leg-list' }, flight.route.slice(1).map((waypoint, i) => {
            const isActive = guidance.target.index === i + 1;
            const leg = plan.legs[i];
            const field = getField(waypoint);
            return h('li', { class: isActive ? 'active' : '' },
                h('span', { class: 'grow' }, h('b', {}, waypoint.name),
                    h('small', { class: 'secondary-text' }, [
                        format('distance', leg.distance), leg.magneticHeading !== undefined && `MH ${formatDirection(leg.magneticHeading)}°`,
                        leg.minutes && formatDuration(leg.minutes), field?.frequencies.slice(0, 2).map(f => f.mhz.toFixed(3)).join(' / ')
                    ].filter(Boolean).join(', '))),
                button('Direct', { onClick: () => flyDirect(waypoint) }));
        })));
    }
    if (isCurrent()) {
        const here = findAirspacesAt(app.airspaces, app.gps.fix);
        if (here.length) {
            views.push(h('div', { class: 'card' }, h('h3', {}, 'Airspaces above and around you'),
                h('ul', { class: 'plain-list' }, here.map(s => h('li', {}, h('b', {}, s.name), h('span', { class: 'secondary-text' }, formatLimits(s)))))));
        }
    }
    return views;
}

function createNearestView() {
    if (app.fields.isEmpty) return [h('p', { class: 'card secondary-text' }, 'Load the flight data in Plan first.')];
    if (!app.gps?.fix) return [h('p', { class: 'card secondary-text' }, 'Needs a GPS position.')];
    const { fix } = app.gps;
    return [h('ul', { class: 'card leg-list' }, app.fields.nearest(fix, 8).map(({ airfield, distance: d }) => {
        const runway = longestRunway(airfield);
        return h('li', {},
            h('span', { class: 'grow' },
                h('b', {}, `${airfield.ident} ${airfield.name}`),
                h('span', {}, `${formatDirection(bearing(fix, airfield))}°T, ${format('distance', d)}`),
                h('small', { class: 'secondary-text' }, [
                    runway ? `${format('length', runway.length)} ${describeSurface(runway.surface)}` : 'runway unknown',
                    airfield.elevation !== null && format('altitude', airfield.elevation),
                    airfield.frequencies.slice(0, 2).map(f => `${f.type} ${f.mhz.toFixed(3)}`).join(', ')
                ].filter(Boolean).join(', '))),
            button('Direct', { onClick: () => flyDirect({ name: airfield.ident, lng: airfield.lng, lat: airfield.lat, fieldId: airfield.id }) }));
    })),
    !isCurrent() && h('p', { class: 'error-text' }, 'The GPS position is old.') || ''];
}
