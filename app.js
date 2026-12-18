import { airspacesToGeoJson } from './flight/airspaces.js';
import { renderBrief } from './flight/brief.js';
import { app, events, getAircraft, loadContext } from './flight/context.js';
import { onGps, renderFly, renderStrip, setupFly } from './flight/fly.js';
import { renderLog } from './flight/log.js';
import { closeMapCard, openMapCard } from './flight/mapCard.js';
import { loadInk, setupNotes } from './flight/notes.js';
import { renderPlan } from './flight/plan.js';
import { renderPreflight } from './flight/preflight.js';
import { GpsTracker, LONG_TROUBLE } from './gps.js';
import { MapManager } from './mapManager.js';
import { StorageManager } from './storageManager.js';
import { format, formatNumber, onUnitsChange, openUnits, showUnits, useAircraftUnits } from './units.js';
import { button, confirmDialog, h, toast, update } from './ui.js';

const $ = (id) => document.getElementById(id);
let mapUI = null;
let gps = null;
const PHASES = {
    plan: { title: 'Plan', render: renderPlan },
    brief: { title: 'Brief', render: renderBrief },
    preflight: { title: 'Preflight', render: renderPreflight },
    fly: { title: 'Fly', render: renderFly },
    log: { title: 'Log', render: renderLog }
};
let phase = null; // The chosen step, also while its panel is closed
let phaseCleanup = null;
let sheetOpener = null; // The button to return to when the menu or layers are closed

setupNotes(() => { if (phase) showPhase(phase, false); }, () => mapUI?.map.resize());
setupSheets();
setupUpdates();
const setScreenOn = keepScreenOn();

// After placing a chart, the editor returns here with its id
const chartToShow = new URLSearchParams(location.search).get('chart');
if (chartToShow) history.replaceState(null, '', location.pathname);

const storage = new StorageManager();
try {
    await storage.init();
} catch (err) {
    console.error(err);
    toast('Saved charts could not be opened. Close the app and open it again.', { type: 'error' });
}
mapUI = new MapManager('map', storage, {
    onFollowChange: showFollowing,
    onChartsChange: renderLayers,
    onChartError: (title) => toast(`${title} could not be shown.`, { type: 'error' }),
    onMapStatus: (status) => {
        $('map-status').hidden = status === 'ready';
        if (status === 'failed') $('map-status').textContent = 'The map could not be loaded. Check your connection.';
    },
    onMapClick: (position, fieldId) => {
        if (app.flight) openMapCard(position, fieldId);
    }
}, chartToShow);
showFollowing(mapUI.following);
renderExtraLayers();

Object.assign(app, { storage, map: mapUI, showPhase });
events.addEventListener('data', () => {
    mapUI.setAirfields(app.fields.toGeoJson());
    mapUI.setAirspaces(airspacesToGeoJson(app.airspaces));
});
// Before all other listeners, the panels already need the units of the aircraft
events.addEventListener('flight', () => {
    const aircraft = getAircraft();
    useAircraftUnits(aircraft, (units) => {
        aircraft.units = units;
        storage.put('aircraft', aircraft).catch(err => console.error(err));
    });
});
events.addEventListener('flight', () => {
    const { route, activeLeg, direct, status } = app.flight;
    mapUI.setRoute(route, activeLeg, direct, status === 'flying');
    if (status === 'flying' && gps?.parked) gps.start();
    else if (app.gps) showPosition(app.gps); // Problems matter more in flight
    updateScreen();
});
try {
    await loadContext();
    await loadInk(storage);
    await setupFly();
    setupPhases();
} catch (err) {
    console.error(err);
    toast('Your flights could not be opened. Close the app and open it again.', { type: 'error' });
}

gps = new GpsTracker((state) => {
    if (!document.hidden) showPosition(state); // Nobody sees it otherwise
    if (app.flight) onGps(state).catch(err => console.error(err));
    updateScreen();
}, isFlying);
gps.start();

for (const id of ['btn-units', 'data-strip']) $(id).addEventListener('click', () => { closeSheets(); openUnits(); });
showUnits();
onUnitsChange(() => {
    showUnits();
    if (app.gps) showPosition(app.gps);
    renderStrip();
    mapUI.setAirspaces(airspacesToGeoJson(app.airspaces));
    if (!phase) return;
    const { scrollTop } = $('phase-content');
    showPhase(phase, !$('phase-panel').hidden);
    $('phase-content').scrollTop = scrollTop;
});

$('btn-center').addEventListener('click', () => {
    if (gps.parked) gps.start();
    mapUI.centerOnAircraft();
});
$('chart-opacity').value = mapUI.layers.opacity;
$('chart-opacity').addEventListener('input', (e) => mapUI.setChartOpacity(Number(e.target.value)));
$('btn-gps-help').addEventListener('click', async () => {
    const retry = await confirmDialog({
        title: 'Location is off',
        text: 'Allow location for this app in the settings of your device. On an iPad: Settings, Privacy & Security, ' +
            'Location Services. Then try again.',
        confirm: 'Try again',
        cancel: 'Close'
    });
    if (retry) gps.start();
});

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
    update($('btn-center'), { disabled: !fix });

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
    if (isLarge && isCritical && $('gps-banner').hidden) navigator.vibrate?.([300, 150, 300]);
    update($('gps-dot'), { className: `gps-dot ${{ live: 'ok', parked: 'off', unsupported: 'off' }[status] ?? ''}` });
    update($('gps-note'), { hidden: isLarge || !note, textContent: isLarge ? '' : note ?? '' });
    update($('gps-banner'), { hidden: !isLarge, className: `gps-banner ${isFailure ? 'failure' : ''}` });
    update($('gps-message'), { textContent: isLarge ? message : '' });
    update($('gps-age'), { textContent: isLarge && status === 'lost' ? `${formatAge(age)} ago` : '' });
    update($('btn-gps-help'), { hidden: status !== 'denied' });
}

function isFlying() {
    return app.flight?.status === 'flying';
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

function showFollowing(following) {
    $('btn-center').classList.toggle('following', following);
    $('btn-center').setAttribute('aria-pressed', following);
    $('btn-center').querySelector('span').textContent = following ? 'Following' : 'Center';
}

// --- Steps of the flight ---

function setupPhases() {
    document.querySelectorAll('[data-phase]').forEach(element => element.addEventListener('click', () => {
        const name = element.dataset.phase;
        // A second tap on the chosen step closes its panel
        showPhase(name, name !== phase || $('phase-panel').hidden);
    }));
    $('btn-phase-close').addEventListener('click', () => showPhase(phase, false));
    if (app.flight.status === 'flying') showPhase('fly', false);
    else showPhase('plan', !chartToShow && app.flight.route.length > 0);
}

function showPhase(name, open = true) {
    phaseCleanup?.abort();
    phaseCleanup = null;
    phase = name;
    document.querySelectorAll('[data-phase]').forEach((element) => {
        if (element.dataset.phase === name) element.setAttribute('aria-current', 'step');
        else element.removeAttribute('aria-current');
    });
    closeMapCard();
    if (open) $('notes-panel').hidden = true;
    $('phase-panel').hidden = !open;
    $('phase-title').textContent = PHASES[name].title;
    $('phase-content').replaceChildren();
    mapUI.map.resize();
    if (!open) return;
    phaseCleanup = new AbortController();
    PHASES[name].render($('phase-content'), phaseCleanup.signal);
    $('phase-content').scrollTop = 0;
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
    const names = { icao: 'ICAO chart of Switzerland', glider: 'Glider chart of Switzerland', airspaces: 'Airspaces', airfields: 'Airfields' };
    $('extra-layers').replaceChildren(...Object.entries(names).map(([id, name]) => {
        const toggle = h('input', { type: 'checkbox', class: 'switch', checked: mapUI.extras[id], onchange: () => mapUI.setExtra(id, toggle.checked) });
        return h('li', {}, h('label', {}, toggle, h('span', {}, name)));
    }));
}

function renderLayers() {
    $('no-charts').hidden = mapUI.charts.length > 0;
    $('chart-layers').hidden = mapUI.charts.length === 0;
    $('chart-list').replaceChildren(...mapUI.charts.map(({ id, title }) => {
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.className = 'switch';
        toggle.checked = mapUI.isChartVisible(id);
        toggle.addEventListener('change', () => mapUI.setChartVisible(id, toggle.checked));
        const name = document.createElement('span');
        name.textContent = title;
        const label = document.createElement('label');
        label.append(toggle, name);
        const item = document.createElement('li');
        item.append(label, button('Show', {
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
        navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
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
