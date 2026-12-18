import { GpsTracker } from './gps.js';
import { MapManager } from './mapManager.js';
import { StorageManager } from './storageManager.js';
import { button, confirmDialog, toast } from './ui.js';

const $ = (id) => document.getElementById(id);
const NOTES_KEY = 'flighttrack_notes';
let mapUI = null;
let sheetOpener = null; // The button to return to when the menu or layers are closed

setupNotes();
setupSheets();
setupUpdates();
keepScreenOn();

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
    }
}, chartToShow);
showFollowing(mapUI.following);

const gps = new GpsTracker(showPosition);
gps.start();

$('btn-center').addEventListener('click', () => mapUI.centerOnAircraft());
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

function showPosition({ status, age, fix, track }) {
    const isCurrent = status === 'live' || status === 'inaccurate';
    mapUI.setAircraft(fix && { ...fix, track, isStale: !isCurrent });

    // Outdated values are never shown, they could be mistaken for current ones
    const show = (id, value, format) => {
        $(id).textContent = isCurrent && value !== null ? format(value) : '--';
    };
    show('value-speed', fix?.speed ?? null, v => Math.round(v * 1.94384));
    show('value-track', track, v => String(Math.round(v) % 360 || 360).padStart(3, '0'));
    show('value-altitude', fix?.altitude ?? null, v => Math.round(v * 3.28084));
    $('btn-center').disabled = !fix;

    const [style, message] = {
        live: [],
        searching: ['neutral', 'Searching for GPS…'],
        inaccurate: ['', `GPS accuracy low: ±${Math.round(fix?.accuracy)} m`],
        lost: ['', 'GPS lost. Last position'],
        denied: ['failure', "Location is off. Your position can't be shown."],
        unsupported: ['failure', 'This device has no location service.']
    }[status];
    $('gps-banner').hidden = !message;
    $('gps-banner').className = `gps-banner ${style}`;
    // Only touch the text when it changes, so screen readers don't repeat it every second
    if (message && $('gps-message').textContent !== message) $('gps-message').textContent = message;
    $('gps-age').textContent = status === 'lost' ? `${formatAge(age)} ago` : '';
    $('btn-gps-help').hidden = status !== 'denied';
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

// --- Notes ---

function setupNotes() {
    const notes = $('notes');
    const save = () => {
        try {
            localStorage.setItem(NOTES_KEY, notes.value);
            $('notes-saved').textContent = notes.value ? 'Saved' : '';
        } catch {
            $('notes-saved').textContent = 'Not saved, storage is full';
        }
        $('btn-notes-clear').disabled = !notes.value;
    };
    const show = (visible) => {
        $('notes-panel').hidden = !visible;
        $('btn-notes').setAttribute('aria-expanded', visible);
        mapUI?.map.resize();
    };
    notes.value = localStorage.getItem(NOTES_KEY) || '';
    save();
    notes.addEventListener('input', save);
    $('btn-notes').addEventListener('click', () => show($('notes-panel').hidden));
    $('btn-notes-close').addEventListener('click', () => show(false));
    $('btn-notes-clear').addEventListener('click', () => {
        const old = notes.value;
        notes.value = '';
        save();
        toast('Notes cleared', {
            duration: 6000,
            action: { label: 'Undo', onClick: () => { notes.value = old + notes.value; save(); } }
        });
    });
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

function keepScreenOn() {
    let lock = null;
    let warned = false;
    const request = async (canWarn) => {
        if (document.hidden || (lock && !lock.released)) return;
        try {
            lock = await navigator.wakeLock.request('screen');
        } catch {
            // Some devices only allow it after the first tap, so don't warn before that
            if (!canWarn || warned || !matchMedia('(pointer: coarse)').matches) return;
            warned = true;
            toast('The screen may turn off. Set Auto-Lock to Never for this flight.', { duration: 8000 });
        }
    };
    request(false);
    document.addEventListener('visibilitychange', () => request(false));
    document.addEventListener('click', () => request(true));
}
