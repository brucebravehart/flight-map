// Guided setup: one thing per step. A step that is not done has to be skipped on purpose.

import { createAircraftPicture } from './../aircraftPicture.js';
import { AirfieldDirectory } from './../flight/airfields.js';
import { DEFAULT_RADIUS, storeArea } from './../flight/areas.js';
import { getPilot, savePilot } from './../flight/context.js';
import { downloadFlightData, getPending, setPending } from './../flight/flightData.js';
import { downloadNeighbours, hasNeighbours } from './../flight/neighbours.js';
import { clearAircraftDraft, createAircraft, createAircraftForm, readAircraftDraft } from './../settings/aircraft/form.js';
import { StorageManager } from './../storageManager.js';
import { addChartFiles, startAligning } from './../settings/overlays/queue.js';
import { button, chartTitle, createProgressBar, field, h, selectField, setCodeInput, setFieldError, toast } from './../ui.js';
import { options, setOptions } from './../options.js';
import { t } from './../translate.js';
import { createUnitsForm } from './../units.js';

const $ = (id) => document.getElementById(id);
const STEP_KEY = 'flighttrack_setup_step';
const HOME_KEY = 'flighttrack_home';

const storage = new StorageManager();
const fields = new AirfieldDirectory();
const addedCharts = []; // In this setup, they still have to be placed
let charts = [];
let aircraft = [];
let form = null; // The aircraft that is being entered
let draft = readAircraftDraft(); // What was entered, when the step was left without saving
let home = JSON.parse(localStorage.getItem(HOME_KEY) || 'null');
let location = 'unknown'; // 'unknown' | 'waiting' | 'on' | 'weak' | 'off' | 'missing'
let data = { state: 'none' }; // 'none' | 'running' | 'done' | 'failed'
let neighbours = { state: 'none' }; // The same
let maps = { state: home?.stored ? 'done' : 'none', progress: 0 }; // The same, and 'impossible'
let message = ''; // Next to the buttons
let updateStep = () => { };

/**
 * getState(): [text, 'done' | 'running' | 'open']. With "open" the step can only be skipped.
 * render(): content of the step. If something changes while it is shown, update() is called, or the step is drawn again.
 * getAction(): the main button while there is something to do
 */
const STEPS = [
    {
        name: 'Location',
        title: 'Show your position',
        text: 'The map, the warnings and the recording of the flight need the location of this device.',
        getState: () => ({
            unknown: ['Not allowed yet', 'open'], waiting: ['Waiting for GPS…', 'open'], on: ['On', 'done'], weak: ['Allowed, no GPS signal yet', 'done'],
            off: ['Off. Allow it in the settings of your device, then try again.', 'open'], missing: ['This device has no location service', 'open']
        }[location]),
        render: () => [createLanguageField(), createStatus()],
        getAction: () => location !== 'missing' && { label: location === 'off' ? 'Try again' : 'Allow location', run: requestLocation, disabled: location === 'waiting' }
    },
    {
        name: 'Flight data',
        title: 'Download the flight data',
        text: 'Airfields, runways, frequencies and navaids of Europe, and the Swiss control zones. About 20 MB, better on Wi-Fi. You can go on while it loads.',
        getState: () => ({
            none: ['Not downloaded', 'open'], running: ['Downloading…', 'running', data.progress], done: [`Stored, ${fields.all.length} airfields and navaids`, 'done'],
            failed: ['The download failed. Check your connection and try again.', 'open']
        }[data.state]),
        render: () => [createStatus()],
        getAction: () => ({ label: data.state === 'failed' ? 'Try again' : 'Download', iconName: 'download', run: loadData })
    },
    {
        name: 'Neighbouring countries',
        title: 'Areas and neighbouring countries',
        text: 'Restricted areas, reporting points, usable runway lengths and the airspaces around Switzerland, for example Friedrichshafen, Innsbruck and Milan. Made by the volunteers of open flightmaps, not certified. About 13 MB. Without them there are no warnings for these airspaces.',
        getState: () => ({
            none: ['Not downloaded', 'open'], running: ['Downloading…', 'running', neighbours.progress], done: ['Stored', 'done'],
            failed: ['The download failed. Check your connection and try again.', 'open']
        }[neighbours.state]),
        render: () => [createStatus()],
        getAction: () => ({ label: neighbours.state === 'failed' ? 'Try again' : 'Download', iconName: 'download', run: loadNeighbours })
    },
    {
        name: 'Pilot and units',
        title: 'About you',
        text: 'Your name goes into the logbook. You are warned before a flight if a date has passed.',
        getState: () => (getPilot().name ? [getPilot().name, 'done'] : ['Name is missing', 'open']),
        render: renderPilot,
        getAction: () => ({
            label: 'Continue', run: () => {
                setFieldError($('content').querySelector('.field'), 'Enter your name, or skip this step');
                $('content').querySelector('input').focus();
            }
        })
    },
    {
        name: 'Aircraft',
        title: 'The aircraft you fly most',
        text: 'Registration, cruise speed and fuel are enough to begin. The rest is for mass and balance and runway distances, and can wait.',
        getState: () => (aircraft.length ? [aircraft.map(a => a.registration).join(', '), 'done'] : ['No aircraft yet', 'open']),
        render: renderAircraft,
        getAction: () => ({ label: 'Save aircraft', run: saveAircraft })
    },
    {
        name: 'Home airfield',
        title: 'Your home airfield',
        text: `The ICAO chart, the map and the terrain within ${DEFAULT_RADIUS} NM are stored, so they work without a connection. The maps for a flight are loaded when you prepare it.`,
        getState: () => {
            if (!home) return ['No airfield chosen', 'open'];
            return {
                none: [`${home.ident}, maps not stored`, 'open'], running: [`${home.ident}, loading maps ${maps.progress} %`, 'running', maps.progress], done: [`${home.ident}, maps stored`, 'done'],
                failed: [`${home.ident}, ${maps.missing ? `${maps.missing} parts of the maps are missing` : 'the maps could not be loaded'}`, 'open'],
                impossible: [`${home.ident}. This browser can't store maps, install the app on the home screen.`, 'done']
            }[maps.state];
        },
        render: renderHome,
        getAction: () => home && { label: maps.state === 'failed' ? 'Try again' : 'Load maps', iconName: 'download', run: loadMaps }
    },
    {
        name: 'Approach charts',
        title: 'Approach charts',
        text: 'Add your visual approach charts, all at once if you like. After the setup they are aligned by themselves, and you only check the result.',
        getState: () => (charts.length ? [`${charts.length} chart${charts.length > 1 ? 's' : ''}`, 'done'] : ['No charts yet', 'open']),
        render: renderCharts,
        getAction: () => ({ label: 'Choose files', iconName: 'plus', run: () => $('chart-input').click() })
    }
];
let current = Math.min(STEPS.length, Number(localStorage.getItem(STEP_KEY)) || 0); // STEPS.length is the overview

navigator.serviceWorker?.register('../sw.js', { scope: '../' }).catch(err => console.error('Service worker could not be registered:', err));
navigator.permissions?.query({ name: 'geolocation' }).then(({ state }) => {
    if (state !== 'granted' || location !== 'unknown') return;
    location = 'on';
    refresh();
}).catch(() => { }); // Not known in every browser

$('btn-skip-all').addEventListener('click', openMap);
$('chart-input').addEventListener('change', addCharts);
try {
    await storage.init();
    const [, airspaces, savedAircraft, pdfs] = await Promise.all([fields.load(storage), storage.getAll('airspaces'), storage.getAll('aircraft'), storage.getAll('pdf_charts')]);
    if (!fields.isEmpty && airspaces.length && data.state === 'none') data = { state: 'done' };
    if (hasNeighbours(airspaces) && neighbours.state === 'none') neighbours = { state: 'done' };
    aircraft = savedAircraft;
    charts = pdfs.map(pdf => pdf.name);
} catch (err) {
    console.error(err);
    toast('The storage of this device could not be opened. Close the app and open it again.', { type: 'error' });
}
show();
// The page was closed or loaded again in the middle of a download
const pending = getPending();
if (pending.includes('data') && data.state !== 'done') loadData();
if (pending.includes('neighbours') && neighbours.state !== 'done') loadNeighbours();
if (pending.includes('maps') && home && maps.state !== 'done') loadMaps();

// --- Steps ---

function go(index) {
    if (form) {
        draft = form.aircraft;
        form.close();
        form = null;
    }
    current = Math.max(0, Math.min(STEPS.length, index));
    localStorage.setItem(STEP_KEY, current);
    show();
    window.scrollTo(0, 0);
}

function show() {
    const step = STEPS[current];
    message = '';
    updateStep = () => { };
    $('progress').replaceChildren(...STEPS.map((s, i) => h('li', { class: i < current ? 'past' : i === current ? 'current' : '' })));
    $('progress').setAttribute('aria-label', t(step ? `Step ${current + 1} of ${STEPS.length}` : 'All steps'));
    $('count').textContent = t(step ? `Step ${current + 1} of ${STEPS.length}` : 'Overview');
    $('title').textContent = t(step ? step.title : 'Ready');
    $('text').textContent = t(step ? step.text : 'Lines with ! are not done yet. Tap one to add it now, or do it later in the settings.');
    $('btn-skip-all').hidden = !step;
    $('content').replaceChildren(...(step ? step.render() : renderOverview()));
    refresh();
}

// Something has changed: only the state and the buttons, so nothing that is being typed gets lost
function refresh() {
    updateStep();
    const back = current > 0 && button('Back', { onClick: () => go(current - 1) });
    const status = h('p', { class: 'error-text', role: 'alert' }, message);
    const step = STEPS[current];
    if (!step) {
        const isLoading = [data.state, neighbours.state, maps.state].includes('running');
        const label = isLoading ? 'Open the map while it loads' : addedCharts.length ? 'Align the charts' : 'Open map';
        $('actions').replaceChildren(...[status, back, h('span', { class: 'grow' }), button(label, { className: 'primary', onClick: openMap })].filter(Boolean));
        return;
    }
    const isOpen = step.getState()[1] === 'open' || (step.name === 'Aircraft' && form);
    const action = step.getAction();
    const main = isOpen ? action && button(action.label, { className: 'primary', iconName: action.iconName, onClick: action.run })
        : button('Continue', { className: 'primary', onClick: () => go(current + 1) });
    if (main && isOpen) main.disabled = Boolean(action.disabled);
    $('actions').replaceChildren(...[
        status, back, h('span', { class: 'grow' }),
        isOpen && button(step.name === 'Aircraft' && aircraft.length ? 'Cancel' : 'Skip this step', { className: 'quiet', onClick: step.name === 'Aircraft' && aircraft.length ? closeForm : () => go(current + 1) }),
        main
    ].filter(Boolean));
}

// Chosen first, so the other steps are easy to read
function createLanguageField() {
    const names = [['en', 'English'], ['de', 'Deutsch'], ['fr', 'Français'], ['it', 'Italiano']];
    return h('div', { class: 'card fields' }, selectField('Language', options.language, names, (language) => {
        setOptions({ language });
        window.location.reload();
    }));
}

function createStatus() {
    const status = h('p', { class: 'card status', role: 'status' });
    updateStep = () => {
        const [text, state, progress] = STEPS[current].getState();
        status.replaceChildren(t(text), ...(state === 'running' ? [createProgressBar(progress)] : []));
        status.className = `card status ${state === 'done' ? 'ok-text' : /fail|Off\.|missing|no location/.test(text) ? 'error-text' : 'secondary-text'}`;
    };
    return status;
}

function renderOverview() {
    const list = h('ul', { class: 'card overview' });
    updateStep = () => list.replaceChildren(...STEPS.map((step, i) => {
        const [text, state, progress] = step.getState();
        return h('li', {}, h('button', { type: 'button', onclick: () => go(i) },
            h('span', { class: `mark ${state}`, 'aria-hidden': 'true' }, state === 'done' ? '✓' : state === 'running' ? '…' : '!'),
            h('span', { class: 'grow' }, h('b', {}, step.name), h('span', { class: 'secondary-text' }, text), state === 'running' && createProgressBar(progress))));
    }));
    return [list];
}

function openMap() {
    localStorage.setItem('flighttrack_setup_complete', 'true');
    localStorage.removeItem(STEP_KEY);
    if (addedCharts.length) startAligning(addedCharts, 'map');
    else window.location.replace('./../?start');
}

// --- Location ---

function requestLocation() {
    if (!('geolocation' in navigator)) {
        location = 'missing';
        return refresh();
    }
    const set = (state) => { location = state; refresh(); };
    set('waiting');
    navigator.geolocation.getCurrentPosition(() => set('on'), error => set(error.code === 1 ? 'off' : 'weak'), { enableHighAccuracy: true, timeout: 15000 });
}

// --- Flight data ---

async function loadData() {
    data = { state: 'running', progress: 0 };
    refresh();
    navigator.storage?.persist?.(); // Asks the browser not to clear the data
    try {
        await downloadFlightData(storage, fields, (progress) => {
            data.progress = progress;
            updateStep();
        });
        data = { state: 'done' };
    } catch (err) {
        console.error(err);
        data = { state: 'failed' };
        if (STEPS[current]?.name !== 'Flight data') toast('The flight data could not be downloaded.', { type: 'error' });
    }
    refresh();
}

async function loadNeighbours() {
    if (['none', 'failed'].includes(data.state)) loadData(); // The Swiss airspaces are needed too
    neighbours = { state: 'running', progress: 0 };
    refresh();
    navigator.storage?.persist?.();
    try {
        await downloadNeighbours(storage, (progress) => {
            neighbours.progress = progress;
            updateStep();
        });
        neighbours = { state: 'done' };
    } catch (err) {
        console.error(err);
        neighbours = { state: 'failed' };
        if (STEPS[current]?.name !== 'Neighbouring countries') toast('The airspaces of the neighbouring countries could not be downloaded.', { type: 'error' });
    }
    refresh();
}

// --- Pilot ---

function renderPilot() {
    const pilot = getPilot();
    const entry = (label, key, options) => field(label, pilot[key], (v) => {
        pilot[key] = v.trim();
        savePilot(pilot);
        refresh();
    }, options);
    const name = entry('Name', 'name', { autocomplete: 'off', autocapitalize: 'words' });
    // The button changes while typing
    name.querySelector('input').addEventListener('input', (e) => {
        const isChanged = Boolean(pilot.name) !== Boolean(e.target.value.trim());
        pilot.name = e.target.value.trim();
        savePilot(pilot);
        setFieldError(name, '');
        if (isChanged) refresh();
    });
    return [
        h('div', { class: 'card fields' }, h('div', { class: 'wide' }, name),
            entry('Class rating valid until', 'ratingValid', { type: 'date' }), entry('Medical valid until', 'medicalValid', { type: 'date' })),
        h('div', { class: 'card' }, h('h2', {}, 'Units'), createUnitsForm())
    ];
}

// --- Aircraft ---

function renderAircraft() {
    if (!form && (draft || !aircraft.length)) form = createAircraftForm(draft || createAircraft(), { isShort: true });
    draft = null;
    if (form) return [form.root];
    return [
        ...aircraft.map(a => h('div', { class: 'card row' },
            createAircraftPicture(a), h('div', { class: 'grow' }, h('h2', {}, a.registration), h('p', { class: 'secondary-text' }, a.type)),
            button('Edit', { onClick: () => openForm(a) }))),
        h('div', { class: 'card' }, button('Add another aircraft', { iconName: 'plus', onClick: () => openForm(createAircraft()) }))
    ];
}

function openForm(record) {
    form = createAircraftForm(record, { isShort: true });
    show();
    window.scrollTo(0, 0);
}

function closeForm() {
    clearAircraftDraft();
    form.close();
    form = null;
    show();
    window.scrollTo(0, 0);
}

async function saveAircraft() {
    const result = form.check();
    message = result.message || '';
    if (result.record) {
        try {
            await storage.put('aircraft', result.record);
            if (!aircraft.length) localStorage.setItem('flighttrack_last_aircraft', result.record.id);
            aircraft = await storage.getAll('aircraft');
            toast(`${result.record.registration} saved`);
            return closeForm();
        } catch (err) {
            console.error(err);
            message = 'Not saved, the storage of this device did not respond. Try again.';
        }
    }
    refresh();
}

// --- Home airfield ---

function renderHome() {
    const status = createStatus();
    const updateStatus = updateStep;
    const results = h('ul', { class: 'results' });
    const search = () => results.replaceChildren(...fields.search(input.value, 20).filter(f => f.kind === 'airfield').slice(0, 6).map(f => h('li', {}, h('button', {
        type: 'button', onclick: () => {
            input.value = '';
            results.replaceChildren();
            chooseHome(f);
        }
    }, h('b', {}, f.ident), h('span', {}, f.name)))));
    const input = h('input', {
        type: 'search', placeholder: t('ICAO code or name'), oninput: search,
        onkeydown: (e) => { if (e.key === 'Enter') results.querySelector('button')?.click(); }
    });
    setCodeInput(input);
    input.setAttribute('aria-label', t('Home airfield'));
    const hint = h('p', { class: 'secondary-text' });
    updateStep = () => {
        updateStatus();
        input.disabled = fields.isEmpty;
        hint.hidden = !fields.isEmpty;
        const isRunning = data.state === 'running';
        hint.replaceChildren(t(isRunning ? 'The airfields are still loading, one moment…' : 'The list of airfields is missing. Go back to the flight data to download it.'),
            ...(isRunning ? [createProgressBar(data.progress)] : []));
    };
    return [h('div', { class: 'card search' }, input, results, hint), status];
}

function chooseHome({ ident, name, lng, lat }) {
    home = { ident, name, lng, lat };
    localStorage.setItem(HOME_KEY, JSON.stringify(home));
    // Without GPS the map opens here
    localStorage.setItem('flighttrack_camera', JSON.stringify({ center: [lng, lat], zoom: 10 }));
    loadMaps();
}

async function loadMaps() {
    const task = maps = { state: 'running', progress: 0 };
    const chosen = home;
    const isCurrent = () => maps === task;
    const finish = (result) => {
        if (!isCurrent()) return; // Another airfield was chosen meanwhile
        maps = result;
        refresh();
    };
    setPending('maps', true);
    refresh();
    navigator.storage?.persist?.();
    try {
        if (!await waitForServiceWorker()) return finish({ state: 'impossible' });
        const { ident, name, lng, lat } = chosen;
        const missing = await storeArea({ id: ident, name: `${ident} ${name}`, lng, lat, radius: DEFAULT_RADIUS, charts: ['icao'] }, {
            isCurrent, onProgress: (progress) => {
                task.progress = progress;
                updateStep();
            }
        });
        if (isCurrent() && !missing) localStorage.setItem(HOME_KEY, JSON.stringify(home = { ...chosen, stored: new Date().toISOString() }));
        if (isCurrent() && !missing) setPending('maps', false);
        finish(missing ? { state: 'failed', missing } : { state: 'done' });
    } catch (err) {
        console.error(err);
        finish({ state: 'failed' });
    }
}

// It stores the maps. On the first start it has to store the app itself before.
async function waitForServiceWorker() {
    const worker = navigator.serviceWorker;
    if (!worker) return false;
    if (worker.controller) return true;
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(Boolean(worker.controller)), 60000);
        worker.addEventListener('controllerchange', () => { clearTimeout(timer); resolve(true); }, { once: true });
    });
}

// --- Charts ---

function renderCharts() {
    const list = h('ul');
    const card = h('div', { class: 'card charts' }, list, button('Add more', { iconName: 'plus', onClick: () => $('chart-input').click() }));
    updateStep = () => {
        card.hidden = !charts.length;
        list.replaceChildren(...charts.map(name => h('li', {}, chartTitle(name))));
    };
    return [card];
}

async function addCharts(e) {
    const { names, problems } = await addChartFiles(storage, [...e.target.files]);
    for (const list of [charts, addedCharts]) list.push(...names.filter(name => !list.includes(name)));
    if (problems.length) toast(problems.join(' '), { type: 'error' });
    e.target.value = '';
    refresh();
}
