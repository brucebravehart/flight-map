// Backup of the pilot's own data, and deleting everything

import { getPilot, savePilot } from './../../flight/context.js';
import { options, setOptions } from './../../options.js';
import { StorageManager } from './../../storageManager.js';
import { button, confirmDialog, downloadFile, h, selectField, toast } from './../../ui.js';
import { getUnits, setUnits } from './../../units.js';

const $ = (id) => document.getElementById(id);
const BACKUP_STORES = ['aircraft', 'flights', 'tracks', 'logbook', 'chart_configs', 'ink', 'routes', 'passengers', 'field_notes', 'own_points', 'chart_marks', 'endorsements'];
const RESTORED_KEY = 'flighttrack_restored'; // What to say after the page was loaded again
const storage = new StorageManager();

const restored = sessionStorage.getItem(RESTORED_KEY) || '';
sessionStorage.removeItem(RESTORED_KEY);
$('reset-btn').addEventListener('click', reset);
try {
    await storage.init();
    renderBackup();
} catch (err) {
    console.error(err);
    $('backup').append(h('p', { class: 'error-text' }, 'The data could not be opened. Close the app and open it again.'));
}

function renderBackup() {
    const input = h('input', { type: 'file', accept: '.json,.txt,application/json,text/plain', hidden: true, onchange: () => { restore(input.files[0]); input.value = ''; } });
    $('backup').replaceChildren(
        restored && h('p', { class: 'ok-text', role: 'status' }, restored),
        h('p', {}, options.lastBackup ? `Last backup ${options.lastBackup.slice(0, 10)}` : 'No backup saved yet'),
        h('p', { class: 'secondary-text' }, 'Aircraft, flights, tracks, logbook, endorsements, routes, people, your notes, your drawings on charts, your places and pilot data in one file. PDF charts, documents and photos are not included. Keep a copy outside this device.'),
        h('div', { class: 'button-row' },
            button('Save backup', {
                iconName: 'download', onClick: async () => {
                    downloadFile(backupName(), await createBackup(), 'application/json');
                    noteBackup();
                }
            }),
            navigator.canShare ? button('Send to another device', { onClick: sendBackup }) : '',
            button('Restore backup', { onClick: () => input.click() }), input),
        selectField('Remind me', String(options.backupDays), [['7', 'Every week'], ['30', 'Every month'], ['90', 'Every three months'], ['0', 'Never']], v => setOptions({ backupDays: Number(v) })),
        h('p', { class: 'secondary-text small' }, 'To use two devices, send the backup from one and restore it on the other. Nothing is stored on a server.'));
}

function noteBackup() {
    setOptions({ lastBackup: new Date().toISOString() });
    renderBackup();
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
        noteBackup();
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
        const names = await globalThis.caches?.keys() || [];
        await Promise.all(names.filter(name => /^flight-tracker-(tiles|charts|area-.*)$/.test(name)).map(name => caches.delete(name)));
        const isInstalled = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
        location.replace(isInstalled ? '../../setup/' : '../../');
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
        setOptions({ lastBackup: backup.saved }); // This file is the backup
        localStorage.setItem('flighttrack_welcomed', 'true');
        const count = (store, one, many) => { const n = backup.data[store]?.length || 0; return `${n} ${n === 1 ? one : many}`; };
        sessionStorage.setItem(RESTORED_KEY, `Restored: ${[count('aircraft', 'aircraft', 'aircraft'), count('flights', 'flight', 'flights'), count('logbook', 'logbook entry', 'logbook entries')].join(', ')}.`);
        location.reload();
    } catch (err) {
        console.error(err);
        toast('This file is not a FlightTrack backup.', { type: 'error' });
    }
}
