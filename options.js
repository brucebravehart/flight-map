// Choices of the pilot that are not units: language, voice, colors, personal minimums. Kept on this device.

const KEY = 'flighttrack_options';

const DEFAULTS = {
    language: 'en', // 'en' | 'de' | 'fr' | 'it'
    voice: true, // Spoken warnings in flight
    night: false, // Red colors for flights in the dark
    simple: false, // Fewer and larger buttons
    clock: false, // UTC clock with a stopwatch on the map
    trackUp: false, // The map turns in flight, with the direction of flight at the top
    instruments: [], // Additional values in flight, see flight/instruments.js
    rules: [], // Own rules for staying current, see flight/currency.js
    currency: 'CHF',
    backupDays: 30, // Reminder to save a backup, 0 for never
    lastBackup: null,
    // Own limits, null if not used: kt, kt, kt, ft, m
    minimums: { wind: null, gust: null, crosswind: null, ceiling: null, visibility: null }
};

function load() {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY)) || {};
        return { ...DEFAULTS, ...saved, minimums: { ...DEFAULTS.minimums, ...saved.minimums } };
    } catch {
        return structuredClone(DEFAULTS);
    }
}

export const options = load();
const changes = new EventTarget();

export function setOptions(change) {
    Object.assign(options, change);
    try {
        localStorage.setItem(KEY, JSON.stringify(options));
    } catch (err) {
        console.warn('The options were not stored:', err);
    }
    apply();
    changes.dispatchEvent(new Event('change'));
}

export const onOptionsChange = (callback, settings) => changes.addEventListener('change', callback, settings);

function apply() {
    document.documentElement.classList.toggle('night', options.night);
    document.documentElement.classList.toggle('simple', options.simple);
    document.documentElement.lang = options.language;
}
apply();
