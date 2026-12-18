// Airfields, navaids and Swiss airspaces, downloaded together

import { AirfieldDirectory } from './airfields.js';
import { downloadSwissAirspaces } from './airspaces.js';

let running = null; // { promise, progress, listeners }, shared by everyone who asks meanwhile

export const isDownloading = () => Boolean(running);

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
    const imported = (await storage.getAll('airspaces')).filter(s => s.source !== 'swiss');
    const airspaces = [...imported, ...swiss];
    await storage.replaceAll('airspaces', airspaces);
    localStorage.setItem('flighttrack_airspaces_date', new Date().toISOString());
    return airspaces;
}
