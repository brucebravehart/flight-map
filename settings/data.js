// Pilot, flight data and backup on the settings page

import { AirfieldDirectory } from './../flight/airfields.js';
import { downloadSwissAirspaces, parseOpenAir } from './../flight/airspaces.js';
import { getPilot, savePilot } from './../flight/context.js';
import { StorageManager } from './../storageManager.js';
import { button, confirmDialog, downloadFile, field, h, toast } from './../ui.js';
import { createUnitsForm, getUnits, setUnits } from './../units.js';

const $ = (id) => document.getElementById(id);
const BACKUP_STORES = ['aircraft', 'flights', 'tracks', 'logbook', 'chart_configs', 'ink'];
const storage = new StorageManager();

renderPilot();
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
        h('div', { class: 'wide' }, entry('Name', 'name', { autocomplete: 'off' })),
        entry('Class rating valid until', 'ratingValid', { type: 'date' }),
        entry('Medical valid until', 'medicalValid', { type: 'date' })));
}

async function renderData() {
    const [airfields, airspaces] = await Promise.all([storage.getAll('airfields'), storage.getAll('airspaces')]);
    const date = (key) => localStorage.getItem(key)?.slice(0, 10) || 'unknown date';
    const sources = [...new Set(airspaces.filter(s => s.source !== 'swiss').map(s => s.source))];
    const run = async (element, work, message) => {
        element.disabled = true;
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
        iconName: 'download', onClick: () => run(update, async () => {
            await new AirfieldDirectory().download(storage);
            const swiss = await downloadSwissAirspaces();
            await storage.replaceAll('airspaces', [...airspaces.filter(s => s.source !== 'swiss'), ...swiss]);
            localStorage.setItem('flighttrack_airspaces_date', new Date().toISOString());
        }, 'Flight data updated')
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
    const open = button('Import OpenAir file', { onClick: () => input.click() });
    $('data').replaceChildren(
        h('p', {}, airfields.length ? `${airfields.length} airfields and navaids, ${date('flighttrack_airfields_date')}` : 'No airfields loaded'),
        h('p', {}, airspaces.length ? `${airspaces.length} airspaces, ${date('flighttrack_airspaces_date')}` : 'No airspaces loaded'),
        h('ul', {}, sources.map(source => h('li', { class: 'row' }, h('span', { class: 'grow' }, source), button(`Remove ${source}`, {
            className: 'danger', iconName: 'trash', iconOnly: true,
            onClick: async () => { await storage.replaceAll('airspaces', airspaces.filter(s => s.source !== source)); renderData(); }
        })))),
        h('div', { class: 'button-row' }, update, open, input),
        h('p', { class: 'secondary-text small' }, 'Airfields: OurAirports. Airspaces: CTR, TMA and FIZ of the Federal Office of Civil Aviation. Update them before planning, and always compare with the official chart.'));
}

function renderBackup() {
    const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => { restore(input.files[0]); input.value = ''; } });
    $('backup').append(
        h('p', { class: 'secondary-text' }, 'Aircraft, flights, tracks, logbook and pilot data in one file. PDF charts are not included. Keep a copy outside this device.'),
        h('div', { class: 'button-row' },
            button('Save backup', {
                iconName: 'download', onClick: async () => {
                    const data = Object.fromEntries(await Promise.all(BACKUP_STORES.map(async s => [s, await storage.getAll(s)])));
                    const text = JSON.stringify({ app: 'FlightTrack', version: 1, saved: new Date().toISOString(), pilot: getPilot(), units: getUnits(), data });
                    downloadFile(`flighttrack-${new Date().toISOString().slice(0, 10)}.json`, text, 'application/json');
                }
            }),
            button('Restore backup', { onClick: () => input.click() }), input));
}

async function reset() {
    const isFlying = (await storage.getAll('flights').catch(() => [])).some(f => f.status === 'flying');
    if (!await confirmDialog({
        title: 'Delete all data?',
        text: `${isFlying ? 'A flight is being recorded right now. ' : ''}Aircraft, flights, tracks, logbook, notes, pilot data, charts, stored maps and settings are ` +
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
        location.reload();
    } catch (err) {
        console.error(err);
        toast('This file is not a FlightTrack backup.', { type: 'error' });
    }
}
