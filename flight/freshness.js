// How old the stored data is, a reminder before it gets old, and one button that updates everything

import { button, createProgressBar, h, toast } from './../ui.js';
import { getAreas, storeArea } from './areas.js';
import { app, emit } from './context.js';
import { downloadFlightData } from './flightData.js';
import { downloadNeighbours, getCycle, getCycleEnd, hasNeighbours, OFM_SOURCE } from './neighbours.js';
import { joinNotices } from './notam.js';
import { loadPoints } from './places.js';

const DAY = 86400000;
export const AIRFIELDS_DATE = 'flighttrack_airfields_date';
export const NEIGHBOURS_DATE = 'flighttrack_neighbours_date';
const LATER_KEY = 'flighttrack_update_later'; // Time until the reminder stays quiet
export const MAX_AGE = 28 * DAY;
const MAP_AGE = 90 * DAY; // The official charts change once a year, the base map all the time
const SOON = 5 * DAY;

/**
 * @param {object} stored - { hasAirfields, airspaces, isComplete: with distances and variations }
 * @returns {Array} [{ id, name, isStored, until: ms, isOld, isSoon, area? }]
 */
export function getFreshness({ hasAirfields, airspaces, isComplete = true, areas = getAreas(), dates = localStorage }, now = Date.now()) {
    // Of the neighbours nothing newer exists before the next cycle begins, so they are never due early
    const rate = (item, until) => ({ ...item, until, isOld: item.isStored && !(now < until), isSoon: item.id !== 'neighbours' && item.isStored && now < until && until - now < SOON });
    const read = (key) => Date.parse(dates.getItem(key) || '');
    const hasAreas = airspaces.some(s => s.source === OFM_SOURCE);
    const loaded = read(NEIGHBOURS_DATE);
    return [
        rate({ id: 'data', name: 'Airfields and Swiss airspaces', isStored: hasAirfields }, read(AIRFIELDS_DATE) + MAX_AGE),
        rate({ id: 'neighbours', name: 'Restricted areas and neighbouring countries', isStored: hasAreas },
            !loaded || !isComplete || !hasNeighbours(airspaces) || getCycle(new Date(loaded)) !== getCycle(new Date(now)) ? NaN : getCycleEnd(new Date(now)).getTime()),
        // One that was never finished is not old, it waits for its owner
        ...areas.filter(a => a.isComplete && a.stored).map(area => rate({ id: area.id, name: `Maps: ${area.name}`, isStored: true, area }, Date.parse(area.stored) + MAP_AGE))
    ];
}

/**
 * One download after the other
 * @param {Array} items - Of getFreshness()
 * @param {{ onStart(item, index), onProgress(percent), isStopped() }} settings
 * @returns {Promise<string[]>} Names of what could not be updated
 */
export async function updateItems(storage, items, { onStart = () => { }, onProgress = () => { }, isStopped = () => false } = {}) {
    const failed = [];
    for (const [i, item] of items.entries()) {
        if (isStopped()) break;
        onStart(item, i);
        onProgress(0);
        try {
            if (item.id === 'data') await downloadFlightData(storage, undefined, onProgress);
            else if (item.id === 'neighbours') await downloadNeighbours(storage, onProgress);
            else {
                const missing = await storeArea(item.area, { isUpdate: true, isCurrent: () => !isStopped(), onProgress });
                if (missing && !isStopped()) throw new Error(`${missing} tiles are missing`);
            }
        } catch (err) {
            console.error(err);
            failed.push(item.name);
        }
    }
    return failed;
}

let running = null; // { card } while an update runs, it goes on when the list is closed

/**
 * In the list of flights. Empty while everything is up to date.
 */
export function createUpdateReminder() {
    if (running) return running.card;
    if (app.active || app.fields.isEmpty) return null;
    const isComplete = app.fields.distances.length > 0;
    const state = getFreshness({ hasAirfields: true, airspaces: app.airspaces, isComplete });
    const old = state.filter(s => s.isOld);
    const soon = state.filter(s => s.isSoon);
    const items = [...old, ...soon];
    if (!items.length || Date.now() < Number(localStorage.getItem(LATER_KEY))) return null;
    const days = Math.max(1, Math.ceil((Math.min(...soon.map(s => s.until)) - Date.now()) / DAY));
    const bar = createProgressBar(0);
    const status = h('p', { class: 'small', role: 'status' });
    const card = h('div', { class: 'card update-card' });
    const run = async () => {
        if (!navigator.onLine) return toast('You are offline. Connect to the internet to download.', { type: 'error' });
        let isStopped = false;
        running = { card };
        card.replaceChildren(h('h3', {}, 'Updating'), status, bar, button('Stop', { onClick: () => { isStopped = true; status.textContent = 'Stopping…'; } }));
        const lock = await navigator.wakeLock?.request('screen').catch(() => null); // A dark screen stops downloads
        const failed = await updateItems(app.storage, items, {
            onStart: ({ name }, i) => { status.textContent = `${i + 1} of ${items.length}: ${name}`; }, onProgress: bar.set, isStopped: () => isStopped || Boolean(app.active)
        });
        lock?.release();
        running = null;
        // The stored records again, for the map and the warnings
        await app.fields.load(app.storage);
        app.airspaces = await app.storage.getAll('airspaces');
        await joinNotices();
        await loadPoints();
        emit('data');
        if (failed.length) toast(`Not updated: ${failed.join(', ')}. Check your connection and try again.`, { type: 'error' });
        else if (!isStopped) toast('Everything is up to date');
        const next = createUpdateReminder();
        if (next) card.replaceWith(next);
        else card.remove();
    };
    card.replaceChildren(
        h('p', {}, h('b', {}, old.length ? 'Some of your data is old.' : `Some of your data gets old in ${days} day${days === 1 ? '' : 's'}.`)),
        h('p', { class: 'secondary-text small' }, items.map(s => s.name).join(', ')),
        h('div', { class: 'button-row' }, button('Update everything', { className: old.length ? 'primary' : '', iconName: 'download', onClick: () => run().catch((err) => { console.error(err); running = null; }) }),
            button('Later', { className: 'quiet', onClick: () => { localStorage.setItem(LATER_KEY, Date.now() + DAY); card.remove(); } })));
    return card;
}
