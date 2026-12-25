// Downloads that were begun and not finished. Leaving a page ends them, so the map goes on with them.

import { h, button, createProgressBar } from './../ui.js';
import { DEFAULT_RADIUS, storeArea } from './areas.js';
import { app, emit, events } from './context.js';
import { downloadFlightData, getPending, setPending } from './flightData.js';
import { downloadNeighbours } from './neighbours.js';
import { joinNotices } from './notam.js';
import { loadPoints } from './places.js';

const HOME_KEY = 'flighttrack_home';
const NAMES = { data: 'Airfields and airspaces', neighbours: 'Neighbouring countries', maps: 'Maps around your home airfield' };
let isRunning = false;
let progress = 0; // Percent of the current download

/**
 * Shows the progress as long as the bar is on the screen
 */
export function createDownloadBar() {
    const bar = createProgressBar(progress);
    const show = () => (bar.isConnected ? bar.set(progress) : events.removeEventListener('download', show));
    events.addEventListener('download', show);
    return bar;
}

async function loadHomeMaps(onProgress) {
    const home = JSON.parse(localStorage.getItem(HOME_KEY) || 'null');
    if (!home) return;
    const { ident, name, lng, lat } = home;
    if (!navigator.serviceWorker?.controller) throw new Error('Nothing can store the maps yet');
    if (await storeArea({ id: ident, name: `${ident} ${name}`, lng, lat, radius: DEFAULT_RADIUS, charts: ['icao'] }, { isCurrent: () => !app.active, onProgress })) throw new Error('Parts of the maps are missing');
    if (app.active) throw new Error('Stopped for the flight');
    localStorage.setItem(HOME_KEY, JSON.stringify({ ...home, stored: new Date().toISOString() }));
}

const LOAD = { data: p => downloadFlightData(app.storage, app.fields, p), neighbours: p => downloadNeighbours(app.storage, p), maps: loadHomeMaps };

/**
 * @param {HTMLElement} root - Shows what is loading, on the map
 */
export async function resumeDownloads(root) {
    if (isRunning || app.active || !getPending().length) return;
    isRunning = true;
    const text = h('span', { role: 'status' });
    const bar = createProgressBar(0);
    root.replaceChildren(text, bar);
    root.hidden = false;
    let hasFailed = false;
    for (const name of Object.keys(NAMES).filter(n => getPending().includes(n))) {
        if (app.active) break; // Never in flight
        text.textContent = `Still loading: ${NAMES[name]}`;
        const show = (value) => { progress = value; bar.set(value); emit('download'); };
        show(0);
        try {
            await LOAD[name](show);
            setPending(name, false);
            await app.fields.load(app.storage);
            app.airspaces = await app.storage.getAll('airspaces');
            await joinNotices();
            await loadPoints();
            emit('data');
        } catch (err) {
            console.warn(err);
            hasFailed = true;
        }
    }
    isRunning = false;
    root.hidden = !hasFailed || Boolean(app.active);
    if (hasFailed) root.replaceChildren(h('span', {}, 'Some downloads are not finished.'), button('Try again', { onClick: () => { resumeDownloads(root); } }));
}
