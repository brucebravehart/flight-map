// The settings menu. Each row says how things stand, so most questions are answered without opening a page.

import { getPilot } from './../flight/context.js';
import { getCycle } from './../flight/neighbours.js';
import { options } from './../options.js';
import { StorageManager } from './../storageManager.js';
import { icon } from './../ui.js';
import { t } from './../translate.js';

const DAY = 86400000;
const DATA_AGE = 28; // Days
const LANGUAGES = { en: 'English', de: 'Deutsch', fr: 'Français', it: 'Italiano' };

document.querySelectorAll('.menu a').forEach(link => link.append(icon('next')));
// Coming back with a swipe shows the old page again, with the old states
window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

function show(name, text, isWarning = false) {
    const element = document.getElementById(`${name}-state`);
    element.textContent = t(text);
    element.classList.toggle('warn', isWarning);
}

const getDays = (date) => (date ? (Date.now() - Date.parse(date)) / DAY : Infinity);

function showPilot() {
    const pilot = getPilot();
    const expired = [['ratingValid', 'Class rating'], ['medicalValid', 'Medical']].find(([key]) => pilot[key] && getDays(pilot[key]) > 1);
    if (expired) show('pilot', `${expired[1]} expired`, true);
    else if (pilot.name) show('pilot', pilot.name);
}

function showStorage() {
    const airfields = localStorage.getItem('flighttrack_airfields_date');
    const neighbours = localStorage.getItem('flighttrack_neighbours_date');
    if (!airfields) return show('storage', 'Flight data not downloaded', true);
    const isOld = getDays(airfields) > DATA_AGE || (neighbours && getCycle(new Date(neighbours)) !== getCycle());
    show('storage', isOld ? 'Flight data: update recommended' : 'Flight data up to date', Boolean(isOld));
}

async function showRecords() {
    const storage = new StorageManager();
    await storage.init();
    const [aircraft, charts, flights, logbook] = await Promise.all([storage.getAll('aircraft'), storage.getAllPDFNames(), storage.getAll('flights'), storage.getAll('logbook')]);
    if (aircraft.length) show('aircraft', aircraft.map(a => a.registration).join(', '));
    if (charts.length) show('charts', charts.length === 1 ? '1 chart' : `${charts.length} charts`);
    // Only a warning when there is something to lose
    const hasRecords = logbook.length > 0 || flights.some(f => f.status === 'done');
    const isDue = hasRecords && options.backupDays > 0 && getDays(options.lastBackup) > options.backupDays;
    if (options.lastBackup) show('backup', `Last backup ${options.lastBackup.slice(0, 10)}`, isDue);
    else if (hasRecords) show('backup', 'No backup saved yet', isDue);
}

showPilot();
showStorage();
show('display', LANGUAGES[options.language]);
navigator.serviceWorker?.getRegistration().then((registration) => {
    if (registration?.waiting) show('about', 'An update is ready', true);
}).catch(() => { });
showRecords().catch(err => console.error('The states are not shown:', err));
