// Airfields, navaids and Swiss airspaces, downloaded together

import { AirfieldDirectory } from './airfields.js';
import { downloadSwissAirspaces } from './airspaces.js';

let running = null; // { promise, progress, listeners }, shared by everyone who asks meanwhile

export const isDownloading = () => Boolean(running);

// 'data', 'neighbours' and 'maps' that were begun and not finished, see pending.js
const PENDING_KEY = 'flighttrack_pending';
export const getPending = () => JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
export const setPending = (name, isPending) => localStorage.setItem(PENDING_KEY, JSON.stringify([...getPending().filter(n => n !== name), ...(isPending ? [name] : [])]));

/**
 * @param {Function} onProgress - Gets the percentage, also for a download that is already running
 * @returns {Promise<object[]>} all airspaces, including the imported ones
 */
export function downloadFlightData(storage, fields = new AirfieldDirectory(), onProgress = () => { }) {
    if (!running) {
        const task = running = { progress: 0, listeners: new Set() };
        const report = (progress) => {
            if (progress === task.progress) return;
            task.progress = progress;
            task.listeners.forEach(listener => listener(progress));
        };
        setPending('data', true);
        task.promise = download(storage, fields, report).finally(() => { running = null; });
    }
    running.listeners.add(onProgress);
    onProgress(running.progress);
    return running.promise;
}

async function download(storage, fields, report) {
    // The airspaces and storing everything are the last part
    await fields.download(storage, share => report(Math.floor(share * 90)));
    report(92);
    const swiss = await downloadSwissAirspaces();
    report(98);
    let airspaces;
    await storage.update('airspaces', stored => (airspaces = [...stored.filter(s => s.source !== 'swiss'), ...swiss]));
    localStorage.setItem('flighttrack_airspaces_date', new Date().toISOString());
    setPending('data', false);
    return airspaces;
}
