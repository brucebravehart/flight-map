// Adding charts, and the list of those that are aligned and then checked one after the other in the editor.
// A placement that nobody has checked is stored with "needsReview". The map and the phases of the flight leave it out.

import { imageToPdf } from './../../pdf.js';
import { chartTitle } from './../../ui.js';

const QUEUE_KEY = 'flighttrack_chart_queue';
const MESSAGE_KEY = 'flighttrack_chart_message';
const EDITOR = new URL('./edit/?review', import.meta.url).href;
const RETURN = { charts: new URL('./../documents/', import.meta.url).href, map: new URL('./../../?start', import.meta.url).href };

// Photos of an iPad are all called "image.jpg"
export function getFreeName(name, taken) {
    const base = name.replace(/\.\w+$/, '');
    let free = `${base}.pdf`;
    for (let i = 2; taken.has(free); i++) free = `${base} ${i}.pdf`;
    return free;
}

/**
 * Stores PDFs and photos. A photo becomes a PDF with one page, from there on it is a chart like the others.
 * @param {Function} onProgress - (number, count, title)
 * @returns {Promise<{ names: string[], problems: string[] }>}
 */
export async function addChartFiles(storage, files, onProgress = () => { }) {
    const stored = await storage.getAllPDFNames();
    const names = [];
    const problems = [];
    for (const [i, file] of [...files].entries()) {
        const isPhoto = file.type.startsWith('image/');
        const title = chartTitle(file.name);
        onProgress(i + 1, files.length, title);
        if (!isPhoto && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
            problems.push(`${file.name} is not a PDF or a photo.`);
            continue;
        }
        // A PDF with a known name is a newer issue of that chart, but two of the same name at once are two charts
        const name = isPhoto ? getFreeName(file.name, new Set([...stored, ...names])) : names.includes(file.name) ? getFreeName(file.name, new Set(names)) : file.name;
        let pdf = file;
        try {
            if (isPhoto) pdf = await imageToPdf(file);
        } catch (err) {
            console.error(err);
            problems.push(`${title} could not be read.`);
            continue;
        }
        try {
            await storage.savePDF(name, pdf);
            names.push(name);
        } catch (err) {
            console.error(err);
            problems.push(`${title} could not be saved. Check the free storage.`);
        }
    }
    return { names, problems };
}

// --- The list ---

export const getQueue = () => JSON.parse(sessionStorage.getItem(QUEUE_KEY) || 'null');
export const saveQueue = (queue) => sessionStorage.setItem(QUEUE_KEY, JSON.stringify(queue));

/**
 * Opens the editor, which aligns these charts and then shows one after the other
 * @param {string[]} names - PDFs
 * @param {'charts'|'map'} returnTo - Page at the end
 * @param {boolean} isMore - These charts are already in use, only their further pages are added
 */
export function startAligning(names, returnTo = 'charts', problems = [], isMore = false) {
    saveQueue({ names, items: null, index: 0, saved: 0, problems, returnTo, isMore });
    window.location.href = EDITOR;
}

// For charts that are already aligned
export function startReview(configs) {
    saveQueue({ names: [], items: configs.map(c => ({ name: c.pdf_name, configId: c.configId })), index: 0, saved: 0, problems: [], returnTo: 'charts' });
    window.location.href = EDITOR;
}

/**
 * @param {number} saved - How many charts were confirmed
 */
export function finishQueue({ saved, problems, returnTo, isMore, items }) {
    sessionStorage.removeItem(QUEUE_KEY);
    const done = saved && `${saved === 1 ? '1 chart is' : `${saved} charts are`} ready. They appear by themselves in the phases of a flight.`;
    const nothing = isMore && !items?.length && 'No further pages could be placed on the map.';
    leaveMessage([...problems, done, nothing].filter(Boolean).join(' '), problems.length > 0, returnTo);
}

// The next page shows it
export function leaveMessage(text, isProblem = false, returnTo = 'charts') {
    if (text && returnTo === 'charts') sessionStorage.setItem(MESSAGE_KEY, JSON.stringify({ text, isProblem }));
    window.location.replace(RETURN[returnTo]);
}

export function takeMessage() {
    const message = JSON.parse(sessionStorage.getItem(MESSAGE_KEY) || 'null');
    sessionStorage.removeItem(MESSAGE_KEY);
    return message;
}
