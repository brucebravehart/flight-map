// What is stored on this device, how much space it takes, and what else can be downloaded

import { AirfieldDirectory } from './../../flight/airfields.js';
import { parseOpenAir } from './../../flight/airspaces.js';
import { AREA_CHARTS, DEFAULT_RADIUS, estimateArea, forgetHome, getAreas, removeArea, storeArea, SWITZERLAND } from './../../flight/areas.js';
import { downloadFlightData } from './../../flight/flightData.js';
import { AIRFIELDS_DATE, getFreshness, NEIGHBOURS_DATE, updateItems } from './../../flight/freshness.js';
import { downloadNeighbours, OFM_SOURCE, OFM_URL } from './../../flight/neighbours.js';
import { StorageManager } from './../../storageManager.js';
import { button, confirmDialog, createProgressBar, h, selectField, setCodeInput, toast } from './../../ui.js';
import { createCoverage } from './coverage.js';
import { formatSize, measure, measureAll, OWN_DATA, SEEN_CACHES } from './usage.js';

const $ = (id) => document.getElementById(id);
const LOW_SPACE = 300e6;
const DATA_STORES = ['airfields', 'airspaces', 'points', 'distances', 'variations'];
const OWN_STORES = OWN_DATA.flatMap(d => d.stores);
const storage = new StorageManager();
const fields = new AirfieldDirectory();
const coverage = createCoverage($('coverage'));
const showCoverage = () => Promise.resolve(coverage.refresh()).catch(err => console.error(err));
let usage = null;
let running = null; // { id, area, isStopped, bar }, one download after the other. Only areas can be stopped.
let selection = { airfield: null, radius: DEFAULT_RADIUS, charts: ['icao'] }; // Area that can be added

async function refresh() {
    const [measured, airspaces] = await Promise.all([measureAll(storage, [...DATA_STORES, ...OWN_STORES]), storage.getAll('airspaces'), fields.load(storage)]);
    usage = { ...measured, airspaces };
    render();
    showCoverage();
}

function render() {
    renderSummary();
    renderData();
    renderAreas();
    renderSeen();
    renderOwn();
    renderApp();
}

// --- Parts of the page ---

const sizeOf = (stores) => stores.reduce((sum, s) => sum + usage.stores[s].bytes, 0);
const sizeRow = (name, bytes) => h('div', {}, h('span', {}, name), h('span', { class: 'size' }, formatSize(bytes)));

// Buttons that change something wait for a running download
function action(label, options) {
    const element = button(label, options);
    element.disabled = Boolean(running);
    return element;
}

/**
 * @param {string} id - A download with this id shows its progress here
 * @param {Array} state - [text, class name], shown below the name
 */
function createItem({ id, name, text, size, state = [], actions = [] }) {
    const task = id && running?.id === id ? running : null;
    return h('li', {},
        h('div', { class: 'item-head' }, h('b', {}, name), size && h('span', { class: 'size' }, size)),
        state.length > 0 && h('div', { class: 'state' }, state.map(([label, className = 'secondary-text']) => h('span', { class: className }, label))),
        text && h('p', { class: 'secondary-text small' }, text),
        task && [h('p', { class: 'small' }, 'Keep this page open until it is finished.'), task.bar],
        (task ? task.area : actions.some(Boolean)) && h('div', { class: 'button-row' }, task ? button('Stop', { onClick: () => { task.isStopped = true; } }) : actions));
}

/**
 * @param {Function} work - (task) => message at the end
 * @param {object} area - If maps are loaded
 */
async function run(id, work, area = null) {
    if (running) return;
    if (!navigator.onLine) return toast('You are offline. Connect to the internet to download.', { type: 'error' });
    if (area && usage.free !== null && estimateArea(area) * 1.1 > usage.free) return toast('Not enough free space on this device. Delete something first.', { type: 'error' });
    const task = running = { id, area, isStopped: false, bar: createProgressBar(), status: h('p', { class: 'small', role: 'status' }) };
    render();
    navigator.storage?.persist?.(); // Asks the browser not to clear the data
    const lock = await navigator.wakeLock?.request('screen').catch(() => null); // A dark screen stops downloads
    try {
        const message = await work(task);
        running = null;
        await refresh();
        toast(message);
    } catch (err) {
        console.error(err);
        running = null;
        await refresh();
        toast(err.userMessage || 'The download failed. Check your connection and try again.', { type: 'error' });
    } finally {
        lock?.release();
    }
}

// --- Summary ---

function renderSummary() {
    const { total, free, isPersistent } = usage;
    const add = (list) => list.reduce((a, b) => a + b, 0);
    const old = getDataState().filter(s => s.isOld);
    $('summary').replaceChildren(...[
        h('p', { class: 'total' }, `About ${formatSize(total)}`),
        h('p', { class: 'secondary-text' }, free === null ? 'used on this device' : `used on this device, up to ${formatSize(free)} more available`),
        free !== null && free < LOW_SPACE && h('p', { class: 'error-text' }, 'The space is getting low. Delete maps or photos you no longer need.'),
        h('div', { class: 'sizes' },
            sizeRow('Flight data', sizeOf(DATA_STORES)), sizeRow('Stored areas', add(Object.values(usage.areas))), sizeRow('Maps you looked at', add(usage.seen.map(([, bytes]) => bytes))),
            sizeRow('Your own data', sizeOf(OWN_STORES)), sizeRow('The app itself', usage.app)),
        running?.id === 'all' ? h('div', {}, h('p', { class: 'small' }, 'Keep this page open until it is finished.'), running.status, running.bar, button('Stop', { onClick: () => { running.isStopped = true; } }))
            : [h('p', { class: old.length ? 'warn-text' : 'ok-text' }, old.length ? `Old: ${old.map(s => s.name).join(', ')}` : 'Everything you have stored is up to date.'),
                old.length > 0 && action('Update everything', { className: 'primary', iconName: 'download', onClick: updateOld })],
        h('p', { class: isPersistent ? 'ok-text' : 'secondary-text' }, isPersistent ? 'Protected: the browser does not delete this data by itself.'
            : 'Not protected: the browser may delete the data when space is low or the app is not used for a long time. Installing the app on the home screen helps.'),
        !isPersistent && navigator.storage?.persist && button('Protect the data', { onClick: protect })
    ].flat().filter(Boolean));
}

async function protect() {
    usage.isPersistent = await navigator.storage.persist().catch(() => false);
    renderSummary();
    if (usage.isPersistent) toast('The data is protected now');
    else toast('The browser refused. Install the app on the home screen and try again.', { type: 'error' });
}

// --- Airfields and airspaces ---

function getDataState() {
    const { airspaces, stores } = usage;
    return getFreshness({ hasAirfields: stores.airfields.count > 0, airspaces, isComplete: stores.distances.count > 0 && stores.variations.count > 0 }); // Earlier versions loaded less
}

const loadData = () => run('data', async (task) => {
    await downloadFlightData(storage, undefined, task.bar.set);
    return 'Flight data updated';
});
const loadNeighbours = () => run('neighbours', async (task) => {
    await downloadNeighbours(storage, task.bar.set);
    return 'Areas and reporting points updated';
});

async function updateOld() {
    const items = getDataState().filter(s => s.isOld);
    await run('all', async (task) => {
        const failed = await updateItems(storage, items, {
            onStart: ({ name }, i) => { task.status.textContent = `${i + 1} of ${items.length}: ${name}`; }, onProgress: task.bar.set, isStopped: () => task.isStopped
        });
        if (failed.length) throw Object.assign(new Error('Not everything was updated'), { userMessage: `Not updated: ${failed.join(', ')}. Check your connection and try again.` });
        return task.isStopped ? 'Stopped. What was loaded is kept.' : 'Everything is up to date';
    });
}

function renderData() {
    const { airspaces, stores } = usage;
    const [data, neighbours] = getDataState();
    const from = (source) => airspaces.filter(s => s.source === source);
    const swiss = from('swiss');
    const areas = from(OFM_SOURCE);
    const imported = [...new Set(airspaces.map(s => s.source))].filter(s => !['swiss', OFM_SOURCE].includes(s));
    const input = h('input', { type: 'file', accept: '.txt,.openair,text/plain', hidden: true, onchange: () => { importOpenAir(input.files[0]); input.value = ''; } });
    const describe = ({ isStored, isOld }, key, ...counts) => (isStored
        ? [[`Stored ${localStorage.getItem(key)?.slice(0, 10) || 'earlier'}`], ...counts.map(c => [c]), isOld ? ['Update recommended', 'warn-text'] : ['Up to date', 'ok-text']]
        : [['Not downloaded', 'warn-text']]);
    const load = ({ isStored, isOld }, onClick) => action(isStored ? 'Update' : 'Download', { className: isStored && !isOld ? '' : 'primary', iconName: 'download', onClick });

    $('data').replaceChildren(h('h2', {}, 'Flight data'), h('ul', { class: 'items' },
        createItem({
            id: 'data', name: 'Airfields and Swiss airspaces', size: data.isStored ? formatSize(sizeOf(['airfields']) + measure(swiss)) : 'About 20 MB',
            state: describe(data, AIRFIELDS_DATE, `${stores.airfields.count} airfields and navaids`, `${swiss.length} airspaces`),
            text: 'Needed for planning. Airfields, runways, frequencies and navaids of Europe from OurAirports. For Switzerland, places, elevations and main frequencies are official, from the Federal Office of Civil Aviation and the ICAO chart, like CTR, TMA and FIZ. Your own AIP charts replace more of it.',
            actions: [load(data, loadData)]
        }),
        createItem({
            id: 'neighbours', name: 'Restricted areas and neighbouring countries', size: neighbours.isStored ? formatSize(sizeOf(['points', 'distances', 'variations']) + measure(areas)) : 'About 13 MB',
            state: describe(neighbours, NEIGHBOURS_DATE, `${areas.length} airspaces`, `${stores.points.count} reporting points`),
            text: 'Also usable runway lengths and the magnetic variation. Covers Austria, Czechia, Slovenia, northern Italy, Germany without the north, and the east of France around Basel, Strasbourg and Lyon. From open flightmaps, made by volunteers. Not certified and no primary source for navigation: check the official publication. If you find a mistake, please report it there. New every 28 days.',
            actions: [load(neighbours, loadNeighbours), h('a', { class: 'btn', href: OFM_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Report an error'),
                neighbours.isStored && action('Delete', { className: 'danger', onClick: removeNeighbours })]
        }),
        imported.map(source => createItem({
            name: source, size: formatSize(measure(from(source))), state: [['Imported by you']],
            actions: [action('Delete', { className: 'danger', onClick: () => removeImported(source) })]
        })),
        createItem({ name: 'Airspaces from a file', text: 'For example of another country, in the OpenAir format.', actions: [action('Import OpenAir file', { onClick: () => input.click() }), input] })),
    h('p', { class: 'secondary-text small' }, 'Update before planning, and always compare with the official chart.'));
}

async function removeNeighbours() {
    if (!await confirmDialog({
        title: 'Delete areas and neighbouring countries?', confirm: 'Delete', danger: true,
        text: 'Then there are no warnings for restricted areas and for airspaces outside Switzerland, and the reporting points are missing. You can download them again.'
    })) return;
    await storage.update('airspaces', stored => stored.filter(s => s.source !== OFM_SOURCE));
    await Promise.all(['points', 'distances', 'variations'].map(s => storage.replaceAll(s, [])));
    for (const key of [NEIGHBOURS_DATE, 'flighttrack_neighbours_files']) localStorage.removeItem(key);
    await refresh();
}

async function removeImported(source) {
    if (!await confirmDialog({ title: `Delete ${source}?`, text: 'Its airspaces are no longer shown, and there are no warnings for them.', confirm: 'Delete', danger: true })) return;
    await storage.update('airspaces', stored => stored.filter(s => s.source !== source));
    await refresh();
}

async function importOpenAir(file) {
    if (!file) return;
    try {
        const spaces = parseOpenAir(await file.text(), file.name);
        if (!spaces.length) return toast('No airspaces found. Choose a file in the OpenAir format.', { type: 'error' });
        await storage.update('airspaces', stored => [...stored.filter(s => s.source !== file.name), ...spaces]);
        await refresh();
        toast('Airspaces imported');
    } catch (err) {
        console.error(err);
        toast('This file could not be read.', { type: 'error' });
    }
}

// --- Areas ---

const loadArea = (area, isUpdate = false) => run(area.id, async (task) => {
    const missing = await storeArea(area, { isUpdate, isCurrent: () => !task.isStopped, onProgress: (progress) => {
        task.bar.set(progress);
        if (progress % 10 === 0) showCoverage(); // The map fills while it loads
    } });
    if (task.isStopped) return 'Stopped. What was loaded is kept.';
    if (missing) throw Object.assign(new Error(`${missing} tiles are missing`), { userMessage: `${missing} parts could not be loaded. Tap Continue to try again.` });
    return `${area.name} is stored`;
}, area);

function renderAreas() {
    const canStore = Boolean(navigator.serviceWorker?.controller);
    const stored = getAreas();
    // A new area is only stored once its download has begun
    const areas = running?.area && !stored.some(a => a.id === running.id) ? [...stored, running.area] : stored;
    const isCountry = (area) => area.id === SWITZERLAND.id;
    const listMaps = (area) => ['Base map', 'Terrain', ...area.charts.map(id => AREA_CHARTS[id].name)];
    const items = areas.map(area => createItem({
        id: area.id, name: area.name, size: formatSize(usage.areas[area.id] || 0),
        state: [...listMaps(area), !isCountry(area) && `${area.radius} NM around`, area.stored && `Stored ${area.stored.slice(0, 10)}`].filter(Boolean).map(text => [text])
            .concat([!area.isComplete ? ['Not complete', 'warn-text'] : getDataState().some(s => s.id === area.id && s.isOld) ? ['Update recommended', 'warn-text'] : ['Complete', 'ok-text']]),
        actions: [button('Show on map', { onClick: () => coverage.show(area) }), canStore && (area.isComplete ? action('Update', { iconName: 'download', onClick: () => loadArea(area, true) })
            : action('Continue', { className: 'primary', iconName: 'download', onClick: () => loadArea(area) })),
        action('Delete', { className: 'danger', onClick: () => deleteArea(area) })]
    }));
    if (canStore && !areas.some(isCountry)) items.push(createItem({
        id: SWITZERLAND.id, name: 'Switzerland', size: `About ${formatSize(estimateArea(SWITZERLAND))}`, state: [...listMaps(SWITZERLAND).map(text => [text]), ['Not downloaded']],
        text: 'The whole country. The official charts can only be stored around airfields.',
        actions: [action('Download', { iconName: 'download', onClick: () => loadArea(SWITZERLAND) })]
    }));
    $('areas').replaceChildren(h('h2', {}, 'Maps without a connection'),
        h('p', { class: 'secondary-text' }, 'The maps along a planned route are loaded by themselves in Preflight. Here you can store more, for example around the airfields you visit often.'),
        canStore ? '' : h('p', { class: 'error-text' }, 'This browser can\'t store maps. Install the app on the home screen.'),
        h('ul', { class: 'items' }, items, canStore && h('li', {}, createAreaForm())));
}

function createAreaForm() {
    const size = h('p', { class: 'secondary-text', role: 'status' });
    const getArea = () => {
        const { airfield: { ident, name, lng, lat }, radius, charts } = selection;
        return { id: ident, name: `${ident} ${name}`, lng, lat, radius, charts: [...charts] };
    };
    const load = action('Download', { className: 'primary', iconName: 'download', onClick: () => addArea(getArea()) });
    const update = (change) => {
        Object.assign(selection, change);
        load.disabled = Boolean(running) || !selection.airfield;
        size.textContent = selection.airfield ? `${getArea().name}, ${formatSize(estimateArea(getArea()))}` : '';
        size.hidden = !selection.airfield;
        coverage.setPlan(selection.airfield ? getArea() : null);
    };
    const results = h('ul', { class: 'results' });
    const choose = (airfield) => {
        input.value = '';
        results.replaceChildren();
        update({ airfield });
    };
    const input = h('input', {
        type: 'search', placeholder: 'ICAO code or name', disabled: fields.isEmpty,
        oninput: () => results.replaceChildren(...fields.search(input.value, 20).filter(f => f.kind === 'airfield').slice(0, 5)
            .map(f => h('li', {}, h('button', { type: 'button', onclick: () => choose(f) }, h('b', {}, f.ident), h('span', {}, f.name))))),
        onkeydown: (e) => { if (e.key === 'Enter') results.querySelector('button')?.click(); }
    });
    setCodeInput(input);
    input.setAttribute('aria-label', 'Airfield');
    const toggle = ([id, { name }]) => h('label', { class: 'check-line' }, h('input', {
        type: 'checkbox', class: 'tick', checked: selection.charts.includes(id),
        onchange: (e) => update({ charts: Object.keys(AREA_CHARTS).filter(c => (c === id ? e.target.checked : selection.charts.includes(c))) })
    }), h('span', {}, name));
    update({});
    return h('div', { id: 'area-form' }, h('b', {}, 'Add an airfield'),
        fields.isEmpty && h('p', { class: 'secondary-text' }, 'Download the airfields first.'), input, results,
        selectField('Distance around it', String(selection.radius), [['10', '10 NM'], ['20', '20 NM'], ['40', '40 NM']], v => update({ radius: Number(v) })),
        h('div', {}, Object.entries(AREA_CHARTS).map(toggle)),
        h('p', { class: 'secondary-text small' }, 'These charts cover Switzerland and the border region. The base map and the terrain are always included.'),
        size, load);
}

async function addArea(area) {
    const known = getAreas().find(a => a.id === area.id);
    selection.airfield = null;
    // With a smaller selection, the parts that are no longer wanted are deleted
    if (known && (known.radius > area.radius || known.charts.some(c => !area.charts.includes(c)))) await removeArea(area.id);
    await loadArea(area);
}

async function deleteArea(area) {
    if (!await confirmDialog({ title: `Delete ${area.name}?`, text: 'Its maps then need a connection again. You can download them again.', confirm: 'Delete', danger: true })) return;
    await removeArea(area.id);
    await refresh();
}

// --- Maps from using the app ---

function renderSeen() {
    const { seen } = usage;
    $('seen').replaceChildren(h('h2', {}, 'Maps you looked at'),
        h('p', { class: 'secondary-text' }, 'Every map you open and the maps of your prepared flights are kept for later. The oldest ones are replaced by themselves.'),
        ...(seen.length ? [h('div', { class: 'sizes' }, seen.map(([name, bytes]) => sizeRow(name, bytes))), action('Delete these maps', { className: 'danger', onClick: clearSeen })]
            : [h('p', {}, 'Nothing stored')]));
}

async function clearSeen() {
    const flights = await storage.getAll('flights');
    if (flights.some(f => f.status === 'flying')) return toast('A flight is being recorded. Delete maps after landing.', { type: 'error' });
    if (!await confirmDialog({
        title: 'Delete these maps?', confirm: 'Delete', danger: true, text: 'Prepared flights have to load their maps again before they work without a connection. Your stored areas stay.'
    })) return;
    // First the notes that the maps are there, so no flight relies on maps that are gone
    for (const flight of flights.filter(f => f.stored)) await storage.put('flights', { ...flight, stored: null });
    forgetHome(home => !getAreas().some(a => a.id === home.ident));
    await Promise.all(SEEN_CACHES.map(name => caches.delete(name)));
    await refresh();
    toast('Maps deleted');
}

// --- Own data and the app ---

function renderOwn() {
    $('own').replaceChildren(h('h2', {}, 'Your own data'), h('ul', { class: 'items' }, OWN_DATA.map(({ name, text, stores, count, backup, href }) => createItem({
        name, text, size: formatSize(sizeOf(stores)),
        state: [count && [`${usage.stores[count].count} stored`], [backup, backup.startsWith('In') ? 'ok-text' : undefined]].filter(Boolean),
        actions: [href && h('a', { class: 'btn', href }, 'Open')]
    }))), h('a', { class: 'btn', href: '../backup/' }, 'Save backup'));
}

function renderApp() {
    $('app').replaceChildren(h('h2', {}, 'The app itself'), h('div', { class: 'sizes' }, sizeRow('Program, fonts and symbols', usage.app)),
        h('p', { class: 'secondary-text small' }, 'Includes the obstacles of the Federal Office of Civil Aviation and the webcams of OpenStreetMap. Both are updated with the app.'));
}

// Last, because everything above has to be defined first
try {
    await storage.init();
    await refresh();
} catch (err) {
    console.error(err);
    $('summary').replaceChildren(h('p', { class: 'error-text' }, 'The data could not be opened. Close the app and open it again.'));
}
