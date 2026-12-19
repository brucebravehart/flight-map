// Stage 4: the current phase, next waypoint, warnings, nearest airfields, direct-to, recording.
// Everything here belongs to app.active. Meanwhile another flight can be open in the panel.

import { button, confirmDialog, h, toast, update } from './../ui.js';
import { describeSurface, longestRunway } from './airfields.js';
import { t } from './../translate.js';
import { createInactiveTest, getActiveSpaces } from './activity.js';
import { findAirspacesAt, findCrossings, formatLimits, isInAirspace, samplesAhead } from './airspaces.js';
import { createEmergencyView, createRadioCard, checkRunway } from './assist.js';
import { computePlan } from './calculations.js';
import { app, events, getAircraft, getField, getLabel, updateFlight } from './context.js';
import { bearing, distance, FEET, formatClock, formatDirection, formatDuration, turn } from './nav.js';
import { finishNotes } from './notes.js';
import { findObstacle, loadObstacles, OBSTACLE_NAMES } from './obstacles.js';
import { getCruise, getGlideRing } from './performance.js';
import { detectPhase, FLIGHT_PHASES, getCurrentPhase, getEnd, getPhase, getPhaseSetup } from './phases.js';
import { followCircuit } from './places.js';
import { getInformationAt } from './official.js';
import { describeDetails, describeInformation } from './plan.js';
import { createChecklists } from './preflight.js';
import { FlightRecorder } from './recorder.js';
import { loadTerrain } from './prepare.js';
import { speak, stopSpeaking, unlockSound } from './speech.js';
import { getElevation } from './terrain.js';
import { is3d, update3d } from './view3d.js';
import { format, formatNumber } from './../units.js';

const KNOTS = 1.94384;
const CHECK_INTERVAL = 4000; // ms between searches for airspaces and terrain
const AIRSPACE_MINUTES = 5; // For every airspace, if the course and the height stay the same
const AIRSPACE_PAUSE = 120000; // An airspace that was out of the way for longer is said again
const TERRAIN_MINUTES = 1.5;
const TERRAIN_MARGIN = 500; // ft
const SNOOZE = 600000;
const MIN_SPEED = 35; // kt, slower is no flight
const OBSTACLE_MINUTES = 1;
const RUNWAY_MESSAGE = 8000; // ms
const GLIDE_INTERVAL = 15000;
const TRACK_INTERVAL = 10000;
const TRACK_POINTS = 800; // Enough for the eye

const $ = (id) => document.getElementById(id);
let recorder = null;
let lastCheck = 0;
let lastTarget = { key: null, distance: Infinity };
let currentAlert = null;
let spokenKey = null; // Every warning is said once while it is shown
let runwayAlert = null; // { key, text, isSerious, until }
let lastGlide = 0;
let lastTrack = 0;
const announced = new Map(); // Airspace -> last time it was in the way
let station = null; // Who gives flight information here
const snoozed = new Map(); // Alert key -> time until it stays quiet
let tab = 'now';
let setup = { key: null }; // What belongs to the current phase

export async function setupFly() {
    if (isFlying()) {
        recorder = await FlightRecorder.resume();
        loadTerrain();
        loadObstacles().catch(err => console.warn(err));
    }
    $('alert-ok').addEventListener('click', () => {
        if (currentAlert) snoozed.set(currentAlert.key, Date.now() + SNOOZE);
        currentAlert?.onConfirm?.();
        showAlert(null);
    });
    $('btn-emergency').addEventListener('click', () => { tab = 'emergency'; app.showFlight(app.active); });
    for (const id of ['nav-strip', 'phase-strip']) {
        $(id).addEventListener('click', () => { tab = 'now'; app.showFlight(app.active); });
    }
    for (const name of ['flight', 'charts', 'data']) events.addEventListener(name, followPhase);
    // The system may end the app in the background
    document.addEventListener('visibilitychange', () => { if (document.hidden && isFlying()) recorder?.save(); });
    followPhase();
}

const isFlying = () => Boolean(app.active);
const isCurrent = () => app.gps && ['live', 'inaccurate'].includes(app.gps.status);

// --- Navigation ---

// The departure doesn't count, nothing of the route is left to fly from there. -1 if not found.
const findOnRoute = ({ lng, lat }) => app.active.route.findIndex((w, i) => i > 0 && w.lng === lng && w.lat === lat);

// The waypoint ahead and the direction from which it is approached
function getTarget() {
    const { route, direct, activeLeg } = app.active;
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
        ? app.active.route.slice(target.index + 1).reduce((sum, w, i) => sum + distance(app.active.route[target.index + i], w), 0)
        : 0;
    const minutes = (nm) => (speed > 20 ? (nm / speed) * 60 : null);
    return { target, left, bearing: bearing(fix, target.to), minutes: minutes(left), totalMinutes: minutes(left + rest), totalLeft: left + rest };
}

// Switches to the next leg once the waypoint is reached or passed abeam
function advance() {
    const guidance = getGuidance();
    const { route } = app.active;
    if (!guidance?.left || guidance.target.index < 0 || guidance.target.index >= route.length - 1) return;
    const key = JSON.stringify(guidance.target.to);
    const isLeaving = lastTarget.key === key && guidance.left > lastTarget.distance;
    const course = bearing(guidance.target.from, guidance.target.to);
    const isPassed = Math.abs(turn(course, guidance.bearing)) > 90;
    lastTarget = { key, distance: guidance.left };
    if (guidance.left < 0.3 || (guidance.left < 2.5 && isPassed && isLeaving)) {
        updateFlight({ activeLeg: guidance.target.index + 1, direct: null }, app.active);
    }
}

export function flyDirect(waypoint) {
    if (!app.gps?.fix) {
        toast('Needs a GPS position.', { type: 'error' });
        return;
    }
    const { lng, lat } = app.gps.fix;
    const index = findOnRoute(waypoint);
    updateFlight({ direct: { from: { lng, lat }, to: waypoint }, ...(index > 0 && { activeLeg: index }) }, app.active);
    app.map.centerOnAircraft();
    toast(`Direct to ${getLabel(waypoint)}`);
}

// --- Phases ---

function updatePhase(fix) {
    const flight = app.active;
    if (!flight) return; // Ended meanwhile
    const phase = detectPhase(flight, {
        position: fix, altitude: fix.altitude === null ? null : fix.altitude * FEET, time: fix.time, isAirborne: recorder.isAirborne
    });
    if (phase === flight.phase) return;
    updateFlight({ phase, chosenPhase: null }, flight);
    navigator.vibrate?.(150);
    speak(getPhase(phase).name);
}

const choosePhase = (id) => updateFlight({ chosenPhase: id === app.active.phase ? null : { id, during: app.active.phase } }, app.active);

// Looks up what belongs to the phase once it changes, and shows its charts. Charts switched by hand stay until then.
function followPhase() {
    const flight = app.active;
    if (flight) {
        const id = getCurrentPhase(flight);
        const key = JSON.stringify([flight.id, id, getEnd(flight), flight.route, flight.phases, app.map.charts.length, app.fields.all.length]);
        if (key !== setup.key) {
            const charts = setup.shown;
            setup = { key, id, ...getPhaseSetup(flight, id) };
            setup.shown = JSON.stringify([id, setup.charts, setup.icao, setup.glider]);
            if (setup.shown !== charts) app.map.setCharts({ icao: setup.icao, glider: setup.glider, charts: setup.charts });
        }
    } else if (setup.key) {
        setup = { key: null };
        app.map.setCharts(); // The normal map again
        app.map.setGlide(null);
    }
    followCircuit();
    renderStrip();
}

// --- Every GPS update ---

export async function onGps(state) {
    app.gps = state;
    if (isFlying() && recorder && isCurrent()) {
        advance();
        await recorder.add(state.fix, state.track);
        updatePhase(state.fix);
        if (app.active) followInformation(state.fix);
        const warning = app.active && checkRunway(state, { isAirborne: recorder.isAirborne, height: recorder.height });
        if (warning) {
            runwayAlert = { ...warning, until: Date.now() + RUNWAY_MESSAGE };
            lastCheck = 0; // Shown at once
        }
    }
    if (is3d()) update3d().catch(err => console.warn(err));
    if (!isFlying()) {
        if (currentAlert) showAlert(null);
        return;
    }
    if (!document.hidden) {
        renderStrip();
        drawTrack();
        updateGlide().catch(err => console.warn(err));
    }
    if (Date.now() - lastCheck > CHECK_INTERVAL) {
        lastCheck = Date.now();
        await checkAlerts();
    }
}

export function renderStrip() {
    update($('nav-strip'), { hidden: !isFlying() });
    update($('phase-strip'), { hidden: !isFlying() });
    if (!isFlying()) return;
    const set = (id, text) => update($(id), { textContent: String(text ?? '--') });
    const { name, end } = getPhase(setup.id);
    set('phase-name', end && setup.waypoint ? `${name} ${setup.waypoint.name}` : name);
    set('phase-frequencies', getFrequencies().slice(0, 2).map(f => `${f.name.replace(`${setup.waypoint?.name} `, '')} ${f.mhz.toFixed(3)}`.replaceAll(' ', '\u00a0')).join(' \u2002'));
    const guidance = getGuidance();
    const next = guidance?.target.to;
    const details = next && [next.frequency?.toFixed(3), next.remark].filter(Boolean).join(', ');
    set('phase-notes', [details && `${getLabel(next)}: ${details}`, setup.notes].filter(Boolean).join('. '));
    set('nav-next', next && getLabel(next));
    set('nav-bearing', guidance?.left !== undefined ? `${formatDirection(guidance.bearing)}°` : null);
    set('nav-distance', guidance?.left !== undefined ? formatNumber('distance', guidance.left) : null);
    set('nav-time', guidance?.minutes != null ? formatDuration(guidance.minutes) : null);
    const height = isCurrent() ? recorder?.height : null;
    set('nav-height', height != null ? formatNumber('altitude', Math.max(0, height), { step: 50 }) : null);
}

// En route, the flight information service of the own position comes first
function getFrequencies() {
    const here = setup.id === 'cruise' && isCurrent() ? getInformationAt(app.gps.fix) : null;
    if (!here) return setup.frequencies;
    const isHere = (f) => Math.abs(f.mhz - here.mhz) < 0.003;
    const prepared = setup.frequencies.find(isHere);
    // The choice of the pilot stays as it is
    return prepared || !app.active.phases?.cruise?.frequencies ? [prepared || here, ...setup.frequencies.filter(f => !isHere(f))] : setup.frequencies;
}

// Says when another station begins
function followInformation(fix) {
    const here = getInformationAt(fix);
    if (!here || here.name === station) return;
    const isChange = station !== null;
    station = here.name;
    const text = `${here.name} ${here.mhz.toFixed(3)}`;
    const isNew = !(Date.now() - announced.get(text) < AIRSPACE_PAUSE); // Along the border it would change all the time
    announced.set(text, Date.now());
    if (!isChange || !isNew || getCurrentPhase(app.active) !== 'cruise') return;
    toast(text, { duration: 10000 });
    speak(text);
}

// The way flown so far, unless the debriefing of another flight is open
function drawTrack() {
    if (Date.now() - lastTrack < TRACK_INTERVAL || !recorder || app.flight !== app.active) return;
    lastTrack = Date.now();
    const { points } = recorder;
    const step = Math.ceil(points.length / TRACK_POINTS);
    app.map.setTrack(points.filter((p, i) => i % step === 0 || i === points.length - 1).map(p => [p[1], p[2]]));
}

// Where the aircraft can glide to with the wind of this leg. An estimate, it needs the glide ratio of the aircraft.
async function updateGlide() {
    if (!app.map.extras.glide || !recorder?.isAirborne || !isCurrent() || app.gps.fix.altitude === null) return app.map.setGlide(null);
    if (Date.now() - lastGlide < GLIDE_INTERVAL) return;
    lastGlide = Date.now();
    const aircraft = getAircraft(app.active);
    const wind = computePlan(app.active).legs[Math.max(0, (app.active.activeLeg || 1) - 1)]?.wind;
    const ring = aircraft?.glideRatio ? await getGlideRing(app.gps.fix, app.gps.fix.altitude * FEET, aircraft, wind, getElevation) : null;
    if (isFlying()) app.map.setGlide(ring);
}

// --- Warnings ---

async function checkAlerts() {
    const flight = app.active;
    const shownRunway = runwayAlert?.until > Date.now() ? runwayAlert : null;
    if (!isCurrent() || app.gps.fix.altitude === null) return showAlert(null);
    const { fix, track } = app.gps;
    const speed = (fix.speed || 0) * KNOTS;
    if (!isFlying() || speed < MIN_SPEED || !recorder?.isAirborne) return showAlert(shownRunway);
    const altitude = fix.altitude * FEET;
    const alerts = shownRunway ? [shownRunway] : [];
    const qnh = app.active.briefing?.qnh ?? undefined;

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
        const obstacle = findObstacle(samples.filter(s => minutes(s) <= OBSTACLE_MINUTES));
        // Near the ground it has to warn earlier than the terrain does, but not in the circuit
        if (obstacle && !isNearAirfield()) {
            alerts.push({ key: `obstacle-${obstacle.kind}-${obstacle.top}`, isSerious: true, text: `${OBSTACLE_NAMES[obstacle.kind]} ahead, top ${format('altitude', obstacle.top, { step: 10 })}` });
        }
        for (const { space, sample } of findCrossings(getActiveSpaces(flight), samples, qnh, app.gps.fix.time)) {
            const isInside = isInAirspace(space, fix, altitude, { ground: samples[0].ground, qnh });
            alerts.push({
                key: space.id, isAirspace: true, text: isInside ? `Inside ${space.name}` : `${space.name} in ${Math.max(1, Math.round(minutes(sample)))} min`, detail: formatLimits(space)
            });
        }
    }
    if (app.active !== flight) return; // Ended meanwhile
    const turnBack = flight.turnBack && !['arrival', 'approach'].includes(flight.phase) ? (Date.parse(flight.turnBack) - app.gps.fix.time) / 60000 : null;
    if (turnBack !== null && turnBack <= 5 && turnBack > -15) {
        alerts.push(turnBack > 0 ? { key: 'turn-back-soon', text: `Turn around in ${Math.ceil(turnBack)} minutes` } : { key: 'turn-back', isSerious: true, text: 'Turn around now' });
    }
    const interval = getAircraft(app.active)?.fuelReminder;
    const { takeoff } = app.active.times;
    if (interval && takeoff) {
        const due = Math.floor((app.gps.fix.time - Date.parse(takeoff)) / 60000 / interval);
        if (due > (app.active.fuelChecks || 0)) {
            alerts.push({ key: `fuel-${due}`, text: 'Check fuel and tank selector', onConfirm: () => updateFlight({ fuelChecks: due }, app.active) });
        }
    }
    const open = alerts.filter(a => !(snoozed.get(a.key) > Date.now()));
    const spaces = open.filter(a => a.isAirspace);
    const alert = open.find(a => a.isSerious) || open[0] || null;
    // Only one fits in the message, but the next airspace must not come as a surprise
    const next = alert?.isAirspace && spaces.find(a => a !== alert && !a.text.startsWith('Inside'));
    showAlert(alert && next ? { ...alert, next: next.text } : alert);
    for (const { key, text } of spaces) {
        const isNew = !(Date.now() - announced.get(key) < AIRSPACE_PAUSE);
        announced.set(key, Date.now());
        if (isNew) speak(text);
    }
}

function describeTerrain(ground, seconds) {
    const height = format('altitude', ground, { step: 100 });
    return seconds < 10 ? `Terrain close: ${height}` : `Terrain ahead: ${height} in ${Math.round(seconds / 10) * 10} s`;
}

function showAlert(alert) {
    currentAlert = alert;
    update($('flight-alert'), { hidden: !alert });
    if (!alert) {
        spokenKey = null;
        return;
    }
    if (spokenKey !== alert.key) {
        spokenKey = alert.key;
        if (!alert.isAirspace) speak(alert.text, alert); // Airspaces are said once each, also those that are not shown
        if (alert.isSerious) navigator.vibrate?.([300, 150, 300]);
    }
    $('flight-alert').classList.toggle('failure', Boolean(alert.isSerious));
    const text = `${alert.text}${alert.detail ? ` (${alert.detail})` : ''}${alert.next ? ` · ${alert.next}` : ''}`;
    if ($('alert-text').textContent !== text) $('alert-text').textContent = text;
}

// --- Panel ---

export function renderFly(root, signal) {
    const content = h('div', { class: 'stack' });
    const now = h('div', { class: 'stack' }); // The phase, only built again when it changes
    const tabs = h('div', { class: 'segmented', role: 'group' }, [['now', 'Now'], ['route', 'Route'], ['nearest', 'Nearest'], ['checklists', 'Lists'], ['radio', 'Radio'], ['emergency', 'SOS']].map(([id, name]) => {
        const element = h('button', { type: 'button', onclick: () => { tab = id; select(); } }, name);
        element.dataset.tab = id;
        if (id === 'emergency') element.className = 'emergency-tab';
        return element;
    }));
    let shownPhase = null;
    const select = () => {
        tabs.childNodes.forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab));
        shownPhase = null;
        now.replaceChildren();
        content.replaceChildren(...(tab === 'checklists' ? [createChecklists()] : []));
        refresh();
    };
    const refresh = () => {
        // Checklists keep their open and closed sections
        if (!isFlying() || tab === 'checklists') return;
        if (tab === 'now' && shownPhase !== setup.key) {
            shownPhase = setup.key;
            now.replaceChildren(...createPhaseView());
        }
        const views = h('div', {}, {
            now: () => [createProgress()], route: createRouteView, nearest: createNearestView,
            radio: () => [createRadioCard(isCurrent())], emergency: () => createEmergencyView(flyDirect, isCurrent())
        }[tab]());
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
    root.append(tabs, now, content);
    select();
    events.addEventListener('flight', refresh, { signal });
    const timer = setInterval(refreshIfNeeded, 5000);
    signal.addEventListener('abort', () => clearInterval(timer));
}

// Everything that was prepared for the current phase
function createPhaseView() {
    const { id, waypoint, field, notes, checklist } = setup;
    const frequencies = getFrequencies();
    const { name, end } = getPhase(id);
    const index = FLIGHT_PHASES.findIndex(p => p.id === id);
    const step = (offset, label, iconName) => {
        const other = FLIGHT_PHASES[index + offset];
        const element = button(other ? `${label}: ${other.name}` : label, { className: 'quiet', iconName, iconOnly: true, onClick: () => choosePhase(other.id) });
        element.disabled = !other;
        return element;
    };
    const isChosen = id !== app.active.phase;
    const charts = app.map.charts.filter(c => setup.charts.includes(c.id));
    return [
        h('div', { class: 'card phase-card' },
            h('div', { class: 'row' }, step(-1, 'Previous phase', 'back'),
                h('h3', { class: 'grow' }, end && waypoint ? `${name} ${waypoint.name}` : name), step(1, 'Next phase', 'next')),
            isChosen && h('div', { class: 'row' }, h('span', { class: 'grow secondary-text small' }, 'Chosen by you until the next phase begins.'),
                button('Automatic', { onClick: () => choosePhase(app.active.phase) })),
            frequencies.length
                ? h('ul', { class: 'frequency-list' }, frequencies.map(f => h('li', {}, h('span', { class: 'grow' }, f.name), h('b', { class: 'frequency' }, f.mhz.toFixed(3)))))
                : h('p', { class: 'secondary-text' }, 'No frequency prepared.'),
            end && field && h('p', { class: 'secondary-text' }, [
                field.elevation !== null && `Elevation ${format('altitude', field.elevation)}`,
                field.runways.length && `Runway ${field.runways.map(r => r.ends.map(e => e.ident).join('/')).join(', ')}`
            ].filter(Boolean).join(', ')),
            notes && h('p', { class: 'phase-notes' }, notes),
            charts.length > 0 && h('div', { class: 'button-row' }, charts.map(c => button(c.title, { iconName: 'chart', onClick: () => app.map.showChart(c.id) })))),
        checklist >= 0 && getAircraft(app.active)?.checklists[checklist] && createChecklists([checklist], true)
    ].filter(Boolean);
}

export async function startFlight() {
    const { flight } = app;
    recorder = new FlightRecorder();
    station = null;
    snoozed.clear();
    announced.clear();
    tab = 'now';
    runwayAlert = null;
    unlockSound();
    loadObstacles().catch(err => console.warn(err));
    app.active = flight;
    await updateFlight({
        status: 'flying', times: {}, landings: 0, activeLeg: 1, direct: null, fuelChecks: 0, phase: 'taxi', chosenPhase: null
    }, flight);
    app.map.centerOnAircraft();
    if (!flight.isSimulation) toast('Recording. Off-block time is taken when you start to move.');
}

/**
 * @returns {Promise<object|null>} The flight that has ended, null if the pilot changed their mind
 */
export async function endFlight() {
    const flight = app.active;
    const isInAir = recorder.isAirborne;
    if (!flight.isSimulation && !await confirmDialog({
        title: 'End the flight?',
        text: `${isInAir ? 'No landing was detected yet. ' : ''}${flight.checks.filed ? 'Recording stops. You filed a flight plan: close it now.' : 'Recording stops and the debriefing begins.'}`,
        confirm: 'End flight'
    })) return null;
    const times = await recorder.finish();
    const notes = flight.isSimulation ? '' : await finishNotes(flight.id);
    stopSpeaking();
    recorder = null;
    app.active = null;
    lastTrack = 0;
    app.map.setTrack([]);
    showAlert(null);
    await updateFlight({ status: 'done', times, notes }, flight);
    return flight;
}

// Where the flight stands compared with the plan
function createProgress() {
    const flight = app.active;
    const guidance = getGuidance();
    if (!guidance) return h('p', { class: 'card secondary-text' }, 'No route. Tap an airfield on the map and choose "Direct to", or use Nearest.');
    const plan = computePlan(flight);
    const now = app.gps?.fix?.time && isCurrent() ? app.gps.fix.time : Date.now(); // A simulation has its own clock
    const row = (label, value) => h('div', { class: 'value-row' }, h('span', {}, label), h('b', {}, value));
    const aircraft = getAircraft(flight);
    const start = flight.times.offBlock;
    const { flow } = getCruise(aircraft, flight.altitude);
    const burned = flow && start ? (aircraft.taxiFuel || 0) + (flight.times.takeoff ? ((now - Date.parse(flight.times.takeoff)) / 3600000) * flow : 0) : 0;
    const endName = (guidance.target.index < 0 ? guidance.target.to : flight.route.at(-1)).name;
    return h('div', { class: 'card' },
        row(`Distance to ${endName}`, guidance.totalLeft === undefined ? '--' : format('distance', guidance.totalLeft)),
        row('Arrival', guidance.totalMinutes == null ? '--' : `${formatClock(now + guidance.totalMinutes * 60000)} UTC`),
        plan.arrival && start && row('Planned arrival', `${formatClock(Date.parse(start) + plan.minutes * 60000)} UTC`),
        flight.times.takeoff && row('In the air', formatDuration((now - Date.parse(flight.times.takeoff)) / 60000)),
        flight.fuelOnBoard !== null && flow && start && row('Fuel, calculated', format('fuel', Math.max(0, flight.fuelOnBoard - burned))),
        flight.turnBack && row('Turn around at', `${formatClock(flight.turnBack)} UTC`),
        flight.direct && button('Back to the route', { onClick: () => updateFlight({ direct: null }, flight) }));
}

function createRouteView() {
    const flight = app.active;
    const guidance = getGuidance();
    const plan = computePlan(flight);
    const views = guidance ? [] : [h('p', { class: 'card secondary-text' }, 'No route. Tap an airfield on the map and choose "Direct to", or use Nearest.')];
    if (flight.route.length > 1) {
        views.push(h('ol', { class: 'card leg-list' }, flight.route.slice(1).map((waypoint, i) => {
            const isActive = guidance?.target.index === i + 1;
            const leg = plan.legs[i];
            const field = getField(waypoint);
            return h('li', { class: isActive ? 'active' : '' },
                h('span', { class: 'grow' }, h('b', {}, getLabel(waypoint)),
                    h('small', { class: 'secondary-text' }, [
                        format('distance', leg.distance), leg.magneticHeading !== undefined && `MH ${formatDirection(leg.magneticHeading)}°`,
                        leg.minutes && formatDuration(leg.minutes), field?.frequencies.slice(0, 2).map(f => f.mhz.toFixed(3)).join(' / '), describeDetails(waypoint)
                    ].filter(Boolean).join(', ')),
                    leg.information.length > 0 && h('small', { class: 'information' }, describeInformation(leg.information))),
                button('Direct', { onClick: () => flyDirect(waypoint) }));
        })));
    }
    if (isCurrent()) {
        const isOff = createInactiveTest(flight);
        const here = findAirspacesAt(app.airspaces, app.gps.fix);
        if (here.length) {
            views.push(h('div', { class: 'card' }, h('h3', {}, 'Airspaces above and around you'),
                h('ul', { class: 'plain-list' }, here.map(s => h('li', {}, h('b', {}, s.name), h('span', { class: 'secondary-text' }, `${formatLimits(s)}${isOff(s) ? `, ${t('not active')}` : ''}`))))));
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
