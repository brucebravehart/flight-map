import { moveReminders } from './flight/reminders.js';
import { createInactiveTest, getDabs, getDay } from './flight/activity.js';
import { airspacesToGeoJson } from './flight/airspaces.js';
import { setupClock, showClock } from './flight/clock.js';
import { isForecastMap, setForecastMap, setupForecastMap } from './flight/forecastMap.js';
import { computePlan } from './flight/calculations.js';
import { renderBrief } from './flight/brief.js';
import {
    app, createFlight, deleteFlight, emit, events, getAircraft, getFlights, getRouteName, getStage, loadContext, openFlight, setRoute, STAGES, toWaypoint, updateFlight
} from './flight/context.js';
import { renderFlights } from './flight/flights.js';
import { endFlight, onGps, renderFly, renderStrip, setupFly, startFlight } from './flight/fly.js';
import { isLive, setLive, setupLive } from './flight/live.js';
import { renderDebrief } from './flight/log.js';
import { closeMapCard, openMapCard } from './flight/mapCard.js';
import { updateFacts } from './flight/chartFacts.js';
import { loadInk, setupNotes } from './flight/notes.js';
import { pointsToGeoJson } from './flight/neighbours.js';
import { joinNotices } from './flight/notam.js';
import { loadObstacles, obstaclesToGeoJson } from './flight/obstacles.js';
import { informationToGeoJson } from './flight/official.js';
import { FEET, formatIcaoPosition } from './flight/nav.js';
import { getTopAltitude, pointAt } from './flight/performance.js';
import { openChartPages } from './flight/reader.js';
import { loadNotes, loadOwnPoints, loadPoints, loadWebcams, pointToWaypoint, webcamsToGeoJson } from './flight/places.js';
import { renderPlan, renderRouteEditor } from './flight/plan.js';
import { renderPreflight } from './flight/preflight.js';
import { matchFields, parseRouteLink } from './flight/routes.js';
import { canSimulate, createCopy, createPath, createSimulationBar, isSimulating, startSimulation, stopSimulation } from './flight/simulator.js';
import { resumeDownloads } from './flight/pending.js';
import { changeRoute } from './flight/undo.js';
import { speak } from './flight/speech.js';
import { closeSplit, isSplit, setupSplit } from './flight/split.js';
import { openInstruments } from './flight/instruments.js';
import { getPoints } from './flight/tasks.js';
import { is3d, set3d, update3d } from './flight/view3d.js';
import { GpsTracker, LONG_TROUBLE } from './gps.js';
import { MapManager } from './mapManager.js';
import { options, setOptions } from './options.js';
import { StorageManager } from './storageManager.js';
import { format, formatNumber, onUnitsChange, openUnits, showUnits, useAircraftUnits } from './units.js';
import { button, confirmDialog, createProgressBar, h, nextPaint, toast, update } from './ui.js';
import { t } from './translate.js';

const $ = (id) => document.getElementById(id);
let mapUI = null;
let gps = null;
const RENDER = { plan: renderPlan, brief: renderBrief, preflight: renderPreflight, fly: renderFly, log: renderDebrief };
const GROUND_STAGES = ['plan', 'brief', 'preflight'];
let hasPosition = false;
let hasLoaded = false;
let tapped = null; // What was tapped before that
let view = null; // 'list' or 'flight', null while the panel is closed
let phaseCleanup = null;
let sheetOpener = null; // The button to return to when the menu or layers are closed

setupNotes(() => closePanel(), () => { });
setupSplit(() => { closePanel(); $('notes-panel').hidden = true; $('btn-notes').setAttribute('aria-expanded', 'false'); });
setupBack();
$('btn-plan').addEventListener('click', openPlan);
sessionStorage.removeItem('flighttrack_return');
setupSheets();
setupUpdates();
const setScreenOn = keepScreenOn();

const isAfterSetup = new URLSearchParams(location.search).has('start');
if (isAfterSetup) history.replaceState(null, '', location.pathname);

const storage = new StorageManager();
try {
    await storage.init();
} catch (err) {
    console.error(err);
    toast('Saved charts could not be opened. Close the app and open it again.', { type: 'error' });
}
const mapEvents = {
    onFollowChange: showFollowing,
    onTurn: (bearing) => { $('btn-north').firstElementChild.style.transform = `rotate(${-bearing}deg)`; },
    onChartsChange: () => {
        renderLayers();
        renderExtraLayers();
        emit('charts');
    },
    onChartError: (title) => toast(`${title} could not be shown.`, { type: 'error' }),
    onMapStatus: (status) => {
        $('map-status').hidden = status === 'ready';
        $('btn-3d').disabled = status !== 'ready';
        if (status === 'failed') $('map-status').textContent = 'The map could not be loaded. Check your connection.';
    },
    canDragRoute: () => hasLoaded && app.stage === 'plan' && app.flight?.route.length > 1,
    onBaseMissing: (isMissing) => {
        $('map-note').hidden = !isMissing;
        $('map-note').textContent = t(navigator.onLine ? 'Parts of the map could not be loaded' : 'Offline, no map is stored here');
    },
    onRouteDrag: ({ index, isNew }, position, { fieldId, pointId }) => {
        const { flight } = app;
        const airfield = fieldId && app.fields.all.find(f => f.id === fieldId);
        const point = pointId && app.points.find(p => p.id === pointId);
        const { route } = flight;
        const old = isNew ? null : route[index];
        const waypoint = airfield ? toWaypoint(airfield) : point ? pointToWaypoint(point) : { name: formatIcaoPosition(position), ...position };
        // What the pilot has entered stays. The name and the frequency belong to the old place if that was an airfield, or if this is one.
        for (const key of ['altitude', 'minAltitude', 'maxAltitude', 'remark']) if (old?.[key] != null) waypoint[key] = old[key];
        if (old && !old.fieldId && !airfield && !point) for (const key of ['label', 'frequency']) if (old[key] != null) waypoint[key] = old[key];
        if (isNew) takeAltitude(waypoint, route, index);
        changeRoute(() => {
            if (old && flight.reminders?.length) flight.reminders = moveReminders(flight.reminders, old, waypoint);
            return setRoute(route.toSpliced(index, isNew ? 0 : 1, waypoint));
        }, 'Route changed', () => { if (old && flight.reminders?.length) flight.reminders = moveReminders(flight.reminders, waypoint, old); }).catch(err => console.error(err));
    },
    onMapClick: (position, fieldId, others) => {
        whenLoaded(() => openMapCard(position, fieldId, others).catch(err => console.error(err)));
    }
};
try {
    mapUI = new MapManager('map', storage, mapEvents);
} catch (err) {
    // Without the library of the map or without graphics memory
    $('map-status').hidden = true;
    toast('The map could not be started. Check your connection and try again.', { type: 'error', duration: 1e9, action: { label: 'Try again', onClick: () => location.reload() } });
    throw err;
}
showFollowing(mapUI.following);
renderLayers();
renderExtraLayers();
setupLive($('live-chips'));
$('btn-north').setAttribute('aria-pressed', options.trackUp);
setupClock($('clock'));
setupForecastMap($('forecast-bar'), renderExtraLayers);
for (const name of ['obstacles', 'webcams']) if (mapUI.extras[name]) loadExtra(name);

Object.assign(app, { storage, map: mapUI, showList, showFlight, showStage, newFlight, closePanel, simulate, explainLocation });
// The higher one of the planned and the real altitude counts, in steps so that the map isn't drawn all the time
function focusAirspaces() {
    const flight = app.flight;
    const isInAir = isFlying() && flight === app.active;
    const actual = isInAir && app.gps?.fix?.altitude != null ? Math.ceil((app.gps.fix.altitude * FEET) / 500) * 500 : 0;
    mapUI.setAirspaceFocus(flight?.route.length > 1 && flight.altitude ? Math.max(getTopAltitude(flight), actual) : null);
}
const drawAirspaces = () => mapUI.setAirspaces(airspacesToGeoJson(app.airspaces, createInactiveTest(app.flight)));
const drawPoints = () => mapUI.setPoints(pointsToGeoJson((app.points || []).map(p => ({ ...p, ident: p.label }))));
let shownMarks = 'null';
events.addEventListener('data', () => {
    mapUI.setAirfields(app.fields.toGeoJson());
    drawAirspaces();
    drawPoints();
});
// Before all other listeners, the panels already need the units of the aircraft
events.addEventListener('flight', () => {
    const aircraft = getAircraft(app.active || app.flight); // The instruments in the air come first
    useAircraftUnits(aircraft, (units) => {
        aircraft.units = units;
        storage.put('aircraft', aircraft).catch(err => console.error(err));
    });
});
events.addEventListener('flight', () => {
    const { route = [], activeLeg, direct = null } = app.flight || {};
    mapUI.setRoute(route, activeLeg, direct, isFlying() && app.flight === app.active);
    // Areas that are not active on this flight are gray
    const marks = JSON.stringify(app.flight?.inactive ? [app.flight.inactive, getDay(app.flight), getDabs()] : null);
    if (marks !== shownMarks) {
        shownMarks = marks;
        drawAirspaces();
    }
    focusAirspaces();
    showMarks();
    showPlanButton();
    // Speed, height and GPS messages only matter in flight
    document.querySelector('.app').classList.toggle('flying', isFlying());
    mapUI.hasDisplays = isFlying();
    mapUI.setTrackUp(isFlying() && options.trackUp);
    if (isFlying() && gps?.parked) gps.start();
    else if (app.gps) showPosition(app.gps); // Problems matter more in flight
    updateScreen();
    // For the pages that are not the map, see ui.js
    if (isFlying() && !isSimulating() && !app.active.isSimulation) localStorage.setItem('flighttrack_flying', 'true');
    else localStorage.removeItem('flighttrack_flying');
});
try {
    await loadContext();
    // In flight the warnings need everything. On the ground, the flights can already be opened.
    const loadRest = () => Promise.all([loadPoints(), loadOwnPoints(), joinNotices()]);
    await Promise.all([loadNotes(), isFlying() && loadRest()]);
    await loadInk(storage);
    await setupFly();
    if (app.flight && !app.flight.aircraftId && app.aircraft.length === 1) await updateFlight({ aircraftId: app.aircraft[0].id });
    hasLoaded = true;
    resumeDownloads($('downloads')).catch(err => console.warn(err));
    setupPanel();
    tapped?.();
    if (!isFlying()) await loadRest();
    emit('data');
    mapUI.setInformation(informationToGeoJson());
    if (isAfterSetup && !app.flight) showList();
    if (!app.active) readCharts().catch(err => console.warn(err)); // Never in flight
    openRouteLink();
    if (!app.flight && !view) welcome();
    window.addEventListener('hashchange', openRouteLink);
} catch (err) {
    console.error(err);
    toast('Your flights could not be opened. Close the app and open it again.', { type: 'error' });
}

gps = new GpsTracker((state) => {
    if (!isSimulating()) handlePosition(state); // The simulated position must never mix with the real one
}, isFlying);
gps.start();

function handlePosition(state) {
    if (!document.hidden) showPosition(state); // Nobody sees it otherwise
    const isNew = state.status !== app.gps?.status;
    if (hasLoaded) {
        onGps(state).catch(err => console.error(err));
        if (isFlying()) focusAirspaces();
    }
    if (isNew) emit('tasks');
    updateScreen();
}

for (const id of ['btn-units', 'data-strip']) $(id).addEventListener('click', () => { closeSheets(); openUnits(); });
showUnits();
onUnitsChange(() => {
    drawPoints();
    showUnits();
    if (app.gps) showPosition(app.gps);
    renderStrip();
    drawAirspaces();
    if (!view) return;
    const { scrollTop } = $('phase-content');
    renderPanel();
    $('phase-content').scrollTop = scrollTop;
});

$('btn-3d').addEventListener('click', toggle3d);
$('btn-center').addEventListener('click', () => {
    if (app.gps?.status === 'denied') return explainLocation();
    if (gps.parked) gps.start();
    mapUI.centerOnAircraft(true);
    if (is3d()) update3d().catch(err => console.error(err));
});
$('btn-north').addEventListener('click', () => setTrackUp(!options.trackUp));
$('btn-closer').addEventListener('click', () => mapUI.zoomBy(1));
$('btn-further').addEventListener('click', () => mapUI.zoomBy(-1));
$('chart-opacity').value = mapUI.layers.opacity;
$('chart-opacity').addEventListener('input', (e) => mapUI.setChartOpacity(Number(e.target.value)));
$('btn-gps-help').addEventListener('click', explainLocation);

async function setTrackUp(isOn) {
    setOptions({ trackUp: isOn });
    $('btn-north').setAttribute('aria-pressed', isOn);
    await nextPaint();
    mapUI.setTrackUp(isFlying() && options.trackUp);
    renderExtraLayers();
}

async function explainLocation() {
    const retry = await confirmDialog({
        title: 'Location is off',
        text: 'Allow location for this app in the settings of your device. On an iPad: Settings, Privacy & Security, ' +
            'Location Services. Then try again.',
        confirm: 'Try again',
        cancel: 'Close'
    });
    if (retry) gps.start();
}

// Charts that were added since the last time
async function readCharts() {
    if (!await updateFacts(storage) || app.active) return;
    await app.fields.refresh(storage);
    await loadPoints();
    emit('data');
}

// Top of climb and top of descent, if the aircraft has the numbers
function showMarks() {
    const { flight } = app;
    const plan = flight?.route.length > 1 ? computePlan(flight) : null;
    if (!plan?.climb) return mapUI.setMarks([]);
    const { distance, descentDistance } = plan.climb;
    mapUI.setMarks([{ name: 'TOC', d: distance }, descentDistance && { name: 'TOD', d: plan.distance - descentDistance }].filter(Boolean)
        .map(({ name, d }) => ({ name, ...pointAt(plan.legs, d) })).filter(p => p.lng !== undefined));
}

// A route that somebody has shared. It opens as a new flight and is stored with the first change.
function openRouteLink() {
    const route = parseRouteLink(location.hash);
    if (!route) return;
    history.replaceState(null, '', location.pathname + location.search);
    if (isFlying()) return toast('A shared route can be opened after the flight.', { type: 'error' });
    const flight = createFlight();
    flight.route = matchFields(route);
    cleanPanel();
    openFlight(flight);
    showStage('plan', true);
    toast('Shared route. Check every point before you use it.', { duration: 7000 });
}

// --- Simulator ---

async function simulate() {
    if (!canSimulate()) return;
    const original = app.flight;
    if (original.route.length < 2) return toast('Add a departure and a destination first.', { type: 'error' });
    await nextPaint(); // The button shows that it was pressed
    const copy = createCopy(original);
    const path = await createPath(copy);
    if (!path) return toast('This flight has no way to follow. Add a waypoint, or the approach chart with the circuit of the airfield.', { type: 'error', duration: 8000 });
    closePanel();
    app.flight = copy;
    await startFlight();
    app.stage = 'fly';
    const end = button('End', { onClick: () => endSimulation() });
    startSimulation(path, handlePosition);
    $('simulation').replaceChildren(createSimulationBar(), end);
    $('simulation').hidden = false;
    mapUI.centerOnAircraft();
}

async function endSimulation() {
    const copy = app.active;
    stopSimulation();
    await endFlight();
    await deleteFlight(copy);
    $('simulation').hidden = true;
    const original = (await getFlights()).find(f => f.id === copy.original) || null;
    app.gps = null;
    mapUI.setAircraft(null);
    gps.start(); // The real position again
    if (original) showFlight(original);
    else showList();
}

// --- Position ---

function showPosition({ status, age, fix, track, trouble }) {
    const isCurrent = status === 'live' || status === 'inaccurate';
    mapUI.setAircraft(fix && { ...fix, track, isStale: !isCurrent });

    // Outdated values are never shown, they could be mistaken for current ones
    const show = (id, value, format) => {
        update($(id), { textContent: String(isCurrent && value !== null ? format(value) : '--') });
    };
    show('value-speed', fix?.speed ?? null, v => formatNumber('speed', v * 1.94384));
    show('value-track', track, v => String(Math.round(v) % 360 || 360).padStart(3, '0'));
    show('value-altitude', fix?.altitude ?? null, v => formatNumber('altitude', v * 3.28084));
    if (hasPosition !== Boolean(fix)) {
        hasPosition = Boolean(fix);
        showFollowing(mapUI.following);
    }
    update($('zoom-buttons'), { hidden: !fix || !mapUI.following });
    update($('btn-center'), { disabled: !fix && status !== 'denied' }); // Then it explains what to do

    // In flight the position is critical, so every problem is shown large at once. On the ground it usually
    // solves itself, a small note is enough until it takes long.
    const isCritical = isFlying();
    const isLarge = status === 'denied' || (status !== 'live' && status !== 'parked' && isCritical) || trouble >= LONG_TROUBLE;
    const accuracy = fix ? format('length', fix.accuracy) : '';
    const [note, message] = {
        live: [],
        searching: ['Searching for GPS', isCritical ? 'No GPS. The flight is not recorded' : 'No GPS signal yet'],
        inaccurate: [`GPS ±${accuracy}`, `GPS accuracy low: ±${accuracy}`],
        lost: ['Reconnecting GPS', 'GPS lost. Last position'],
        parked: ['GPS paused while parked'],
        denied: ['', "Location is off. Your position can't be shown."],
        unsupported: ['No GPS on this device', 'This device has no location service.']
    }[status];
    const isFailure = status === 'denied' || (isCritical && status !== 'inaccurate');
    // Only tablets and phones with Android can do this
    if (isLarge && isCritical && $('gps-banner').hidden) {
        navigator.vibrate?.([300, 150, 300]);
        speak('GPS lost', { isSerious: true });
    } else if (!isLarge && isCritical && !$('gps-banner').hidden) speak('GPS is back');
    update($('gps-dot'), { className: `gps-dot ${{ live: 'ok', parked: 'off', unsupported: 'off' }[status] ?? ''}` });
    update($('gps-note'), { hidden: isLarge || !note, textContent: isLarge ? '' : note ?? '' });
    update($('gps-banner'), { hidden: !isLarge, className: `gps-banner ${isFailure ? 'failure' : ''}` });
    update($('gps-message'), { textContent: isLarge ? t(message) : '' });
    update($('gps-age'), { textContent: isLarge && status === 'lost' ? `${formatAge(age)} ago` : '' });
    update($('btn-gps-help'), { hidden: status !== 'denied' });
}

function isFlying() {
    return Boolean(app.active);
}

// The screen needs the most power. It only has to stay on in flight and while taxiing.
function updateScreen() {
    const { status, trouble } = app.gps || {};
    setScreenOn(isFlying() || ['live', 'inaccurate'].includes(status) || (status === 'lost' && trouble < LONG_TROUBLE));
}

function formatAge(age) {
    const seconds = Math.round(age / 1000);
    return seconds < 120 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
}

// --- First visit ---

// The installed app begins with the setup. In a browser somebody may only want to have a look.
async function welcome() {
    if (localStorage.getItem('flighttrack_setup_complete') || localStorage.getItem('flighttrack_welcomed') || !app.fields.isEmpty) return;
    const wantsSetup = await confirmDialog({
        title: 'Welcome to FlightTrack',
        text: 'This app takes you through a flight step by step: plan, weather, checks, flying and logbook. The setup loads the airfields and asks for your aircraft. It takes about five minutes, and you can skip every step.',
        confirm: 'Start the setup', cancel: 'Look around first'
    });
    localStorage.setItem('flighttrack_welcomed', 'true');
    if (wantsSetup) location.href = './setup/';
}

// --- 3D view ---

const FREE_3D_KEY = 'flighttrack_free_3d';
let start3d = 0; // Number of the latest press, an earlier start must not change anything anymore

// Starting it keeps the device busy for a moment, so the animation has to be on the screen before
async function toggle3d() {
    const id = ++start3d;
    const isWanted = $('btn-3d').getAttribute('aria-pressed') !== 'true';
    $('btn-3d').setAttribute('aria-pressed', isWanted);
    $('loading-3d').hidden = !isWanted;
    try {
        if (isWanted) await nextPaint();
        if (id !== start3d) return;
        await set3d(isWanted);
        if (isWanted) await mapUI.whenDrawn();
        if (isWanted && app.active && id === start3d && !mapUI.following && !localStorage.getItem(FREE_3D_KEY)) {
            localStorage.setItem(FREE_3D_KEY, 'true'); // Once is enough, it covers a part of the map
            toast('You can move the 3D view freely. Tap Follow to stay with the aircraft.', { duration: 6000 });
        }
    } catch (err) {
        console.error(err);
        if (id !== start3d) return;
        $('btn-3d').setAttribute('aria-pressed', false);
        toast('The 3D view could not be started.', { type: 'error' });
        await set3d(false).catch(error => console.error(error));
    } finally {
        if (id === start3d) $('loading-3d').hidden = true;
    }
}

function showFollowing(following) {
    $('zoom-buttons').hidden = !following || !hasPosition;
    // Without a position there is nothing to follow yet
    const isShown = following && hasPosition;
    $('btn-center').classList.toggle('following', isShown);
    $('btn-center').setAttribute('aria-pressed', isShown);
    $('btn-center').querySelector('span').textContent = t(isShown ? 'Following' : mapUI.is3d ? 'Follow' : 'My position');
}

// --- Flights and their stages ---

function whenLoaded(run) {
    if (hasLoaded) return run();
    tapped = run;
}

function openPlan() {
    if (!hasLoaded) {
        if (tapped) return;
        $('phase-title').textContent = t('Flights');
        $('phase-subtitle').textContent = '';
        $('phase-content').replaceChildren(h('p', { class: 'secondary-text', role: 'status' }, 'Opening your flights…'), createProgressBar());
        for (const id of ['phase-footer', 'phase-steps', 'btn-phase-back']) $(id).hidden = true;
        $('phase-panel').hidden = false;
        document.querySelector('.app').classList.add('open');
        whenLoaded(() => { if (!view) openPlan(); });
        return;
    }
    if (view) closePanel();
    else if (app.flight && app.stage && !isFlying()) showStage(app.stage, app.isRouting); // Where it was closed
    else if (app.flight) showFlight(app.flight);
    else showList();
}

function setupPanel() {
    $('btn-phase-back').addEventListener('click', showList);
    $('btn-phase-close').addEventListener('click', () => ($('phase-panel').classList.contains('wide') ? explore() : closePanel()));
    $('panel-scrim').addEventListener('click', explore);
    // Coming back from the settings to a flight that is being prepared
    if (app.flight && !isFlying()) showFlight(app.flight);
}

function showPlanButton() {
    const name = app.flight?.route.length ? getRouteName(app.flight) : 'Plan';
    update($('btn-plan').querySelector('span'), { textContent: t(isFlying() ? 'Flight' : name) });
}

// All flights. Leaves the opened one, the map shows the flight in the air or nothing.
function showList() {
    cleanPanel();
    openFlight(null);
    app.stage = isFlying() ? 'fly' : null;
    view = 'list';
    renderPanel();
}

function showFlight(flight) {
    const stage = getStage(flight);
    cleanPanel();
    openFlight(flight);
    showStage(stage === 'closed' ? 'log' : stage);
}

// Plan begins with the route on the map
function showStage(stage, isRouting = stage === 'plan' && app.flight.route.length < 2) {
    app.stage = stage;
    app.isRouting = isRouting;
    view = 'flight';
    renderPanel();
}

// From the home airfield, unless another one was chosen on the map
async function newFlight(start = null) {
    const home = JSON.parse(localStorage.getItem('flighttrack_home') || 'null');
    const record = home && (app.fields.byIdent.get(home.ident) || app.fields.byIdent.get(home.name));
    const first = start || (record && toWaypoint(record));
    const flight = createFlight();
    if (first) flight.route = [first];
    cleanPanel();
    openFlight(flight);
    showStage('plan');
    if (start) await updateFlight({}, flight);
}

function cleanPanel() {
    phaseCleanup?.abort();
    phaseCleanup = null;
    closeMapCard();
}

function closePanel() {
    cleanPanel();
    view = null;
    $('phase-panel').hidden = true;
    document.querySelector('.app').classList.remove('open');
    // In flight the map belongs to this flight
    if (isFlying() && app.flight !== app.active) openFlight(null);
    if (isFlying()) app.stage = 'fly';
}

// Leaves the flight, which is already stored, and shows the plain map
function explore() {
    closePanel();
    app.stage = null;
    app.isRouting = false;
    openFlight(null);
}

function renderPanel() {
    cleanPanel();
    const isList = view === 'list';
    $('notes-panel').hidden = true;
    $('btn-notes').setAttribute('aria-expanded', 'false');
    $('phase-panel').hidden = false;
    document.querySelector('.app').classList.add('open');
    // Without use for the map the panel covers it. Never in flight, it would hide the warnings.
    const isWide = !isFlying() && (isList || (GROUND_STAGES.includes(app.stage) && !app.isRouting));
    $('phase-panel').classList.toggle('wide', isWide);
    $('btn-phase-back').hidden = isList;
    $('phase-title').textContent = t(isList ? 'Flights' : app.isRouting ? 'Route' : STAGES.find(s => s.id === app.stage).name);
    $('phase-content').replaceChildren();
    if (!isFlying()) mapUI.resize(); // The route has to fit on it. In flight the panel comes first.
    phaseCleanup = new AbortController();
    const { signal } = phaseCleanup;
    const showName = () => update($('phase-subtitle'), { textContent: isList ? '' : [getRouteName(app.flight), STAGES.find(s => s.id === app.stage).about].filter(Boolean).map(t).join(', ') });
    showName();
    events.addEventListener('flight', showName, { signal });
    $('phase-footer').hidden = isList || app.stage === 'log';
    $('phase-steps').hidden = isList || app.stage === 'fly';
    if (!$('phase-steps').hidden) renderSteps(signal);
    if (isList) {
        Promise.resolve(renderFlights($('phase-content'), signal)).catch(err => console.error(err));
    } else {
        renderFooter(signal);
        Promise.resolve((app.isRouting ? renderRouteEditor : RENDER[app.stage])($('phase-content'), signal)).catch(err => console.error(err));
    }
    $('phase-content').scrollTop = 0;
    if (app.isRouting && !isList && app.flight.route.length > 1) mapUI.showPoints(app.flight.route);
}

// Where the flight is on its way from the plan to the logbook. Stages that were reached can be opened again.
function renderSteps(signal) {
    const steps = $('phase-steps');
    const { flight } = app;
    const render = () => {
        const isFlown = flight.status === 'done';
        const reached = isFlown ? STAGES.length - 1 : STAGES.findIndex(s => s.id === getStage(flight));
        const open = isFlown ? [] : getPoints('preflight', flight).open;
        const state = JSON.stringify([app.stage, reached, STAGES.map(s => open.some(p => p.phase === s.id))]);
        if (state === steps.dataset.state) return;
        steps.dataset.state = state;
        steps.replaceChildren(...STAGES.map((s, i) => {
            const isCurrent = s.id === app.stage;
            const isDone = i < reached && !open.some(p => p.phase === s.id);
            const canOpen = !isFlown && i <= reached;
            const onclick = () => {
                if (canOpen) showStage(s.id, false);
                else if (!isFlown) toast(`First finish ${t(STAGES[reached].name)}.`);
            };
            return h('li', {}, h('button', { type: 'button', class: isDone ? 'done' : '', 'aria-current': isCurrent ? 'step' : null, 'aria-disabled': String(!canOpen), onclick },
                h('i', { 'aria-hidden': 'true' }, isDone ? '✓' : String(i + 1)), h('span', {}, s.name)));
        }));
    };
    delete steps.dataset.state;
    render();
    for (const name of ['flight', 'tasks']) events.addEventListener(name, render, { signal });
}

// The next stage opens once nothing is left to do in this one and the ones before
function renderFooter(signal) {
    const { stage } = app;
    const footer = $('phase-footer');
    if (stage === 'fly') {
        footer.replaceChildren(button('End flight', {
            className: 'danger', onClick: async () => {
                if (isSimulating()) return endSimulation();
                const flight = await endFlight();
                if (flight) showFlight(flight);
            }
        }));
        return;
    }
    if (stage === 'log') return;
    if (app.isRouting) {
        const next = button('Continue to the details', {
            className: 'primary', onClick: () => {
                if (app.flight.route.length > 1) showStage('plan', false);
                else toast('Add a departure and a destination first.', { type: 'error' });
            }
        });
        const refresh = () => next.classList.toggle('blocked', app.flight.route.length < 2);
        refresh();
        footer.replaceChildren(next);
        events.addEventListener('flight', refresh, { signal });
        return;
    }
    const index = GROUND_STAGES.indexOf(stage);
    const previous = STAGES[index - 1];
    const following = STAGES[index + 1];
    const label = following.id === 'fly' ? 'Start flight' : `Continue to ${following.name}`;
    const next = button(label, {
        className: 'primary', iconName: following.id === 'fly' ? 'plane' : undefined, onClick: async () => {
            const { open } = getPoints(stage);
            if (open.length) {
                $('phase-content').scrollTop = 0;
                toast(open.length === 1 ? 'One point is still open.' : `${open.length} points are still open.`, { type: 'error' });
                return;
            }
            if (following.id !== 'fly') {
                if (GROUND_STAGES.indexOf(getStage(app.flight)) <= index) await updateFlight({ stage: following.id });
                showStage(following.id);
            } else if (isFlying()) {
                toast('Another flight is in the air. End it first.', { type: 'error' });
            } else {
                await startFlight();
                app.stage = 'fly';
                closePanel();
            }
        }
    });
    footer.replaceChildren(previous
        ? button(previous.name, { iconName: 'back', onClick: () => showStage(previous.id) })
        : button('Route', { iconName: 'back', onClick: () => showStage('plan', true) }), next);
    // The button itself stays, so a tap right after typing isn't lost
    const refresh = () => {
        const count = getPoints(stage).open.length;
        next.classList.toggle('blocked', count > 0);
        update(next.lastChild, { textContent: t(count ? `${label} (${count} open)` : label) });
    };
    refresh();
    for (const name of ['flight', 'tasks']) events.addEventListener(name, refresh, { signal });
}

// --- Leaving the map ---

// The back button and the swipe from the edge close what is open. In flight they never leave the map by accident.
function setupBack() {
    // Switches count at once, but a text or a signature would be lost
    const note = (e) => {
        if (e.type === 'input' ? e.target.matches('textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file])') : e.target.matches('.signature')) e.target.closest('dialog')?.setAttribute('data-changed', '');
    };
    for (const name of ['input', 'pointerdown']) document.addEventListener(name, note, { capture: true, passive: true });
    const leaveDialog = async (dialog) => {
        if (dialog.hasAttribute('data-changed') && !await confirmDialog({ title: 'Discard your changes?', text: 'What you entered here is not saved yet.', confirm: 'Discard', cancel: 'Keep editing', danger: true })) return;
        dialog.close();
    };
    const guard = () => { if (!history.state?.isGuard) history.pushState({ isGuard: true }, ''); };
    events.addEventListener('flight', () => { if (isFlying()) guard(); });
    // Browsers only count pages that were touched
    window.addEventListener('pointerdown', guard, { capture: true, passive: true });
    window.addEventListener('popstate', () => {
        if (history.state?.isGuard) return;
        const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
        if (dialog) leaveDialog(dialog);
        else if (sheetOpener) closeSheets();
        else if (!$('map-card').hidden) closeMapCard();
        else if (isSplit()) closeSplit();
        else if (!$('notes-panel').hidden) $('btn-notes-close').click();
        else if (view) $('btn-phase-close').click();
        else if (isFlying()) toast('You stay on the map while you fly.');
        else return history.back();
        guard();
    });
    document.addEventListener('click', async (e) => {
        const link = e.target.closest?.('a[href]');
        if (!link || !isFlying() || link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
        e.preventDefault();
        if (await confirmDialog({
            title: 'Leave the map?', text: isSimulating() ? 'The simulation ends.' : 'There are no warnings and nothing is recorded until you come back.', confirm: 'Leave', cancel: 'Stay', danger: true
        })) location.href = link.href;
    }, true);
}

// --- Menu and layers ---

function setupSheets() {
    for (const name of ['menu', 'layers']) {
        $(`btn-${name}`).addEventListener('click', (e) => {
            sheetOpener = e.currentTarget;
            $(`${name}-sheet`).inert = false;
            $(`${name}-sheet`).classList.add('open');
            $('scrim').hidden = false;
        });
    }
    document.querySelectorAll('[data-close]').forEach(element => element.addEventListener('click', closeSheets));
    $('scrim').addEventListener('click', closeSheets);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheets(); });
}

function closeSheets() {
    if (!sheetOpener) return;
    document.querySelectorAll('.sheet').forEach(sheet => {
        sheet.classList.remove('open');
        sheet.inert = true;
    });
    $('scrim').hidden = true;
    sheetOpener.focus({ preventScroll: true });
    sheetOpener = null;
}

function renderExtraLayers() {
    const names = {
        icao: 'ICAO chart of Switzerland', glider: 'Glider chart of Switzerland', topo: 'Topographic map of Switzerland', aerial: 'Aerial photo of Switzerland', airspaces: 'Airspaces', airfields: 'Airfields',
        points: 'Reporting points', obstacles: 'Obstacles', webcams: 'Webcams', own: 'My places', glide: 'Glide range'
    };
    const row = (name, isOn, onchange) => h('li', {}, h('label', {}, h('input', { type: 'checkbox', class: 'switch', checked: isOn, onchange: e => onchange(e.target.checked) }), h('span', {}, name)));
    $('extra-layers').replaceChildren(...Object.entries(names).map(([id, name]) => row(name, mapUI.extras[id], (isOn) => {
        mapUI.setExtra(id, isOn);
        if (isOn) loadExtra(id);
        if (isOn && id === 'glide') explainGlide();
        if (is3d()) update3d().catch(err => console.error(err));
    })));
    $('live-layers').replaceChildren(...Object.entries({ radar: 'Rain radar', satellite: 'Satellite picture', metars: 'METAR of airfields', stations: 'Measured wind in Switzerland', traffic: 'Gliders and light aircraft' })
        .map(([id, name]) => row(name, isLive(id), isOn => setLive(id, isOn))), row('Forecast map: clouds, rain, wind, 0 °C', isForecastMap(), (isOn) => {
        setForecastMap(isOn);
        if (isOn) closeSheets();
    }));
    $('display-layers').replaceChildren(
        row('Direction of flight at the top', options.trackUp, setTrackUp),
        row('Clock and stopwatch', options.clock, showClock),
        row('Spoken warnings', options.voice, isOn => setOptions({ voice: isOn })),
        row('Night colors', options.night, isOn => setOptions({ night: isOn })),
        row('Simple mode', options.simple, isOn => setOptions({ simple: isOn })),
        h('li', {}, h('b', { class: 'grow' }, 'Instruments in flight'), button('Choose', { onClick: () => { closeSheets(); openInstruments(); } })));
}

// This layer shows nothing on the ground or without the glide ratio
function explainGlide() {
    const flight = app.active || app.flight;
    const isKnown = flight ? getAircraft(flight)?.glideRatio : app.aircraft.some(a => a.glideRatio);
    if (!isKnown) toast('Enter the glide ratio of the aircraft in the settings, then the glide range is shown in flight.', { duration: 7000 });
    else if (!app.active) toast('The glide range is shown in flight.');
}

// Layers with a lot of data are only read when somebody wants to see them
function loadExtra(id) {
    if (id === 'points' && hasLoaded && !app.points.length) toast('Load the reporting points in the settings first, under Storage.', { duration: 7000 });
    const load = { obstacles: () => loadObstacles().then(data => mapUI.setObstacles(obstaclesToGeoJson(data))), webcams: () => loadWebcams().then(cams => mapUI.setWebcams(webcamsToGeoJson(cams))) }[id];
    load?.().catch((err) => {
        console.warn(err);
        toast('This layer could not be loaded.', { type: 'error' });
    });
}

function renderLayers() {
    $('no-charts').hidden = mapUI.charts.length > 0;
    $('chart-layers').hidden = mapUI.charts.length === 0;
    $('chart-list').replaceChildren(...mapUI.charts.map((chart) => {
        const { id, title, isLoading } = chart;
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.className = 'switch';
        toggle.checked = mapUI.isChartVisible(id);
        toggle.addEventListener('change', () => mapUI.setChartVisible(id, toggle.checked));
        const name = document.createElement('span');
        name.append(title, ...(isLoading ? [createProgressBar()] : []));
        const label = document.createElement('label');
        label.append(toggle, name);
        const item = document.createElement('li');
        item.append(label, button('Read', { className: 'quiet', onClick: () => openChartPages(chart) }), button('Show', {
            onClick: () => {
                mapUI.showChart(id);
                toggle.checked = true;
                closeSheets();
            }
        }));
        return item;
    }));
}

// --- App ---

// Updates are only announced here. They restart the app, so they are installed in the settings.
function setupUpdates() {
    if (!('serviceWorker' in navigator)) return;
    const showUpdate = () => { $('update-dot').hidden = $('update-hint').hidden = false; };

    if (!navigator.serviceWorker.controller) {
        // First start: reload once, so that the map data seen so far is stored for offline use
        // Not once somebody has begun to use the app
        let isUsed = false;
        for (const name of ['pointerdown', 'keydown']) window.addEventListener(name, () => { isUsed = true; }, { once: true, capture: true });
        navigator.serviceWorker.addEventListener('controllerchange', () => { if (!isUsed) location.reload(); }, { once: true });
    }
    navigator.serviceWorker.register('./sw.js', { scope: './' }).then((registration) => {
        if (registration.waiting) showUpdate();
        registration.addEventListener('updatefound', () => {
            const worker = registration.installing;
            worker.addEventListener('statechange', () => {
                if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdate();
            });
        });
    }).catch(err => console.error('Service worker could not be registered:', err));
}

// Returns a function that switches it on or off
function keepScreenOn() {
    let lock = null;
    let isNeeded = false;
    let isPending = false;
    let warned = false;
    const request = async (canWarn) => {
        if (!isNeeded || isPending || document.hidden || (lock && !lock.released)) return;
        isPending = true;
        try {
            lock = await navigator.wakeLock.request('screen');
            if (!isNeeded) lock.release();
        } catch {
            // Some devices only allow it after the first tap, so don't warn before that
            if (!canWarn || warned || !matchMedia('(pointer: coarse)').matches) return;
            warned = true;
            toast('The screen may turn off. Set Auto-Lock to Never for this flight.', { duration: 8000 });
        } finally {
            isPending = false;
        }
    };
    document.addEventListener('visibilitychange', () => request(false));
    document.addEventListener('click', () => request(true));
    return (needed) => {
        if (needed === isNeeded) return;
        isNeeded = needed;
        if (needed) request(false);
        else lock?.release();
    };
}
