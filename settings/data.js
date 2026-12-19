// Pilot, flight data and backup on the settings page

import { parseOpenAir } from './../flight/airspaces.js';
import { getPilot, savePilot } from './../flight/context.js';
import { downloadFlightData } from './../flight/flightData.js';
import { downloadNeighbours, hasNeighbours, OFM_SOURCE, OFM_URL } from './../flight/neighbours.js';
import { speak, unlockSound } from './../flight/speech.js';
import { options, setOptions } from './../options.js';
import { StorageManager } from './../storageManager.js';
import { button, confirmDialog, createProgressBar, downloadFile, field, h, selectField, toast } from './../ui.js';
import { createUnitsForm, getUnits, onUnitsChange, setUnits, unitField } from './../units.js';

const $ = (id) => document.getElementById(id);
const BACKUP_STORES = ['aircraft', 'flights', 'tracks', 'logbook', 'chart_configs', 'ink', 'routes', 'passengers', 'field_notes', 'own_points'];
const storage = new StorageManager();

renderPilot();
renderMinimums();
onUnitsChange(renderMinimums);
renderDisplay();
$('reset-btn').addEventListener('click', reset);
$('units').append(createUnitsForm());
try {
    await storage.init();
    await renderData();
    renderBackup();
} catch (err) {
    console.error(err);
    $('data').append(h('p', { class: 'error-text' }, 'The data could not be opened. Close the app and open it again.'));
}

function renderPilot() {
    const pilot = getPilot();
    const entry = (label, key, options) => field(label, pilot[key], (v) => { pilot[key] = v; savePilot(pilot); }, options);
    $('pilot').append(h('div', { class: 'fields' },
        h('div', { class: 'wide' }, entry('Name', 'name', { autocomplete: 'off', autocapitalize: 'words' })),
        entry('Class rating valid until', 'ratingValid', { type: 'date' }),
        entry('Medical valid until', 'medicalValid', { type: 'date' })));
}

function renderMinimums() {
    const { minimums } = options;
    const set = (key, factor = 1) => (v) => setOptions({ minimums: { ...options.minimums, [key]: v === null ? null : v * factor } });
    $('minimums').replaceChildren(
        h('p', { class: 'secondary-text' }, 'Your own limits, stricter than the law. If the weather is worse, you have to accept it on purpose before the flight. Leave empty what you don\'t need.'),
        h('div', { class: 'fields' },
            unitField('Wind', 'speed', minimums.wind, set('wind')), unitField('Gusts', 'speed', minimums.gust, set('gust')), unitField('Crosswind', 'speed', minimums.crosswind, set('crosswind')),
            unitField('Ceiling', 'altitude', minimums.ceiling, set('ceiling')), field('Visibility', minimums.visibility === null ? null : minimums.visibility / 1000, set('visibility', 1000), { type: 'number', unit: 'km' })));
}

function renderDisplay() {
    const toggle = (label, key) => h('label', { class: 'check-line' }, h('input', { type: 'checkbox', class: 'switch', checked: options[key], onchange: e => setOptions({ [key]: e.target.checked }) }), h('span', {}, label));
    $('display').replaceChildren(
        selectField('Language', options.language, [['en', 'English'], ['de', 'Deutsch'], ['fr', 'Français'], ['it', 'Italiano']], (v) => { setOptions({ language: v }); location.reload(); }),
        h('p', { class: 'secondary-text small' }, 'Buttons, titles, fields and warnings are translated. Longer explanations are still in English.'),
        toggle('Spoken warnings', 'voice'), toggle('Night colors', 'night'), toggle('Simple mode', 'simple'),
        h('div', { class: 'button-row' }, button('Try the voice', { onClick: () => { unlockSound(); if (!options.voice) return toast('Switch on the spoken warnings first.'); speak('Voice is on'); } })),
        h('p', { class: 'secondary-text small' }, 'The voice works with headsets over Bluetooth, and only while the app is visible. Simple mode shows fewer and larger controls in flight.'));
}

async function renderData() {
    const [airfields, airspaces, points, distances, variations] = await Promise.all(['airfields', 'airspaces', 'points', 'distances', 'variations'].map(s => storage.getAll(s)));
    const date = (key) => localStorage.getItem(key)?.slice(0, 10) || 'unknown date';
    const sources = [...new Set(airspaces.filter(s => s.source !== 'swiss').map(s => s.source))];
    const bar = createProgressBar();
    bar.hidden = true;
    const run = async (element, work, message) => {
        element.disabled = true;
        bar.hidden = false;
        try {
            await work();
            toast(message);
        } catch (err) {
            console.error(err);
            toast(err.userMessage || 'The download failed. Check your connection and try again.', { type: 'error' });
        }
        await renderData();
    };
    const update = button(airfields.length ? 'Update' : 'Download, about 20 MB', {
        iconName: 'download', onClick: () => run(update, () => downloadFlightData(storage, undefined, bar.set), 'Flight data updated')
    });
    const input = h('input', {
        type: 'file', accept: '.txt,.openair,text/plain', hidden: true, onchange: () => {
            const [file] = input.files;
            if (file) run(open, async () => {
                const spaces = parseOpenAir(await file.text(), file.name);
                if (!spaces.length) throw Object.assign(new Error('No airspaces in file'), { userMessage: 'No airspaces found. Choose a file in the OpenAir format.' });
                await storage.replaceAll('airspaces', [...airspaces.filter(s => s.source !== file.name), ...spaces]);
            }, 'Airspaces imported');
        }
    });
    const hasAreas = airspaces.some(s => s.source === OFM_SOURCE);
    const neighbours = button(hasAreas ? 'Update areas and points' : 'Download areas and points, about 13 MB', {
        iconName: 'download', onClick: () => run(neighbours, () => downloadNeighbours(storage, bar.set), 'Areas and reporting points updated')
    });
    const open = button('Import OpenAir file', { onClick: () => input.click() });
    $('data').replaceChildren(
        h('p', {}, airfields.length ? `${airfields.length} airfields and navaids, ${date('flighttrack_airfields_date')}` : 'No airfields loaded'),
        h('p', {}, airspaces.length ? `${airspaces.length} airspaces, ${date('flighttrack_airspaces_date')}` : 'No airspaces loaded'),
        h('ul', {}, sources.map(source => h('li', { class: 'row' }, h('span', { class: 'grow' }, source), button(`Remove ${source}`, {
            className: 'danger', iconName: 'trash', iconOnly: true,
            onClick: async () => { await storage.replaceAll('airspaces', airspaces.filter(s => s.source !== source)); renderData(); }
        })))),
        h('div', { class: 'button-row' }, update, open, input), bar,
        h('p', { class: 'secondary-text small' }, 'Airfields: OurAirports. Airspaces: CTR, TMA and FIZ of the Federal Office of Civil Aviation. Update them before planning, and always compare with the official chart.'),
        h('h3', {}, 'Restricted areas, neighbouring countries, reporting points'),
        h('p', {}, hasAreas ? `${points.length} reporting points, usable runway lengths of ${distances.length} airfields, ${date('flighttrack_neighbours_date')}` : 'Not loaded'),
        hasAreas && !hasNeighbours(airspaces) && h('p', { class: 'error-text' }, 'Update them: Austria and parts of Germany and Italy are missing.') || '',
        hasAreas && hasNeighbours(airspaces) && !(distances.length && variations.length) && h('p', { class: 'error-text' }, distances.length ? 'Update them: the magnetic variation is missing.' : 'Update them: the usable runway lengths (TORA, LDA) and the magnetic variation are missing.') || '',
        h('div', { class: 'button-row' }, neighbours, h('a', { class: 'btn quiet', href: OFM_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Report an error')),
        h('p', { class: 'secondary-text small' }, 'Covers Austria, Czechia, Slovenia, northern Italy, Germany without the north, and the east of France around Basel, Strasbourg and Lyon. From open flightmaps, made by volunteers. Not certified and no primary source for navigation: check the official publication. If you find a mistake, please report it there. Update every 28 days.'),
        h('p', { class: 'secondary-text small' }, 'Obstacles: Federal Office of Civil Aviation, part of the app. Webcams: © OpenStreetMap contributors.'));
}

function renderBackup() {
    const input = h('input', { type: 'file', accept: '.json,.txt,application/json,text/plain', hidden: true, onchange: () => { restore(input.files[0]); input.value = ''; } });
    $('backup').append(
        h('p', { class: 'secondary-text' }, 'Aircraft, flights, tracks, logbook, routes, people, your notes, your places and pilot data in one file. PDF charts, documents and photos are not included. Keep a copy outside this device.'),
        h('div', { class: 'button-row' },
            button('Save backup', {
                iconName: 'download', onClick: async () => {
                    downloadFile(backupName(), await createBackup(), 'application/json');
                    setOptions({ lastBackup: new Date().toISOString() });
                }
            }),
            navigator.canShare && button('Send to another device', { onClick: sendBackup }),
            button('Restore backup', { onClick: () => input.click() }), input),
        selectField('Remind me', String(options.backupDays), [['7', 'Every week'], ['30', 'Every month'], ['90', 'Every three months'], ['0', 'Never']], v => setOptions({ backupDays: Number(v) })),
        h('p', { class: 'secondary-text small' }, 'To use two devices, send the backup from one and restore it on the other. Nothing is stored on a server.'));
}

const backupName = () => `flighttrack-${new Date().toISOString().slice(0, 10)}.json`;

async function createBackup() {
    const data = Object.fromEntries(await Promise.all(BACKUP_STORES.map(async s => [s, await storage.getAll(s)])));
    const { lastBackup, ...own } = options;
    return JSON.stringify({ app: 'FlightTrack', version: 1, saved: new Date().toISOString(), pilot: getPilot(), units: getUnits(), options: own, data });
}

// AirDrop, Nearby Share, mail or a cloud folder, whatever the device offers
async function sendBackup() {
    const text = await createBackup();
    const file = [['json', 'application/json'], ['txt', 'text/plain']].map(([end, type]) => new File([text], backupName().replace('json', end), { type })).find(f => navigator.canShare({ files: [f] }));
    if (!file) return toast('This device cannot send files. Save the backup instead.', { type: 'error' });
    try {
        await navigator.share({ files: [file] });
        setOptions({ lastBackup: new Date().toISOString() });
    } catch (err) {
        if (err.name !== 'AbortError') toast('The backup could not be sent. Save it instead.', { type: 'error' });
    }
}

async function reset() {
    const isFlying = (await storage.getAll('flights').catch(() => [])).some(f => f.status === 'flying');
    if (!await confirmDialog({
        title: 'Delete all data?',
        text: `${isFlying ? 'A flight is being recorded right now. ' : ''}Aircraft, flights, tracks, logbook, notes, pilot data, documents, photos, charts, stored maps and settings are ` +
            'deleted from this device. This cannot be undone. Save a backup first if you want to keep anything.',
        confirm: 'Delete everything', danger: true
    })) return;
    $('reset-btn').disabled = true;
    try {
        await storage.deleteAll();
        // Other apps on the same address keep their data. The program itself stays, so this works without a connection.
        for (const saved of [localStorage, sessionStorage]) {
            Object.keys(saved).filter(key => key.startsWith('flighttrack_')).forEach(key => saved.removeItem(key));
        }
        await Promise.all(['flight-tracker-tiles', 'flight-tracker-charts'].map(name => globalThis.caches?.delete(name)));
        const isInstalled = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
        location.replace(isInstalled ? '../setup/' : '../');
    } catch (err) {
        console.error(err);
        toast('Not everything could be deleted. Close all other windows of the app and try again.', { type: 'error' });
        $('reset-btn').disabled = false;
    }
}

async function restore(file) {
    if (!file) return;
    try {
        const backup = JSON.parse(await file.text());
        if (backup.app !== 'FlightTrack' || backup.version !== 1) throw new Error('Not a backup');
        if (!await confirmDialog({
            title: 'Restore this backup?', text: `From ${backup.saved.slice(0, 10)}. Records in the backup replace those with the same identity. Everything else stays.`, confirm: 'Restore'
        })) return;
        for (const store of BACKUP_STORES) {
            for (const record of backup.data[store] || []) await storage.put(store, record);
        }
        savePilot({ ...getPilot(), ...backup.pilot });
        if (backup.units) setUnits(backup.units);
        if (backup.options) setOptions(backup.options);
        location.reload();
    } catch (err) {
        console.error(err);
        toast('This file is not a FlightTrack backup.', { type: 'error' });
    }
}
