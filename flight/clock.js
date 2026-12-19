// UTC clock with a stopwatch on the map. It only ticks every second while the stopwatch runs and somebody sees it.

import { options, setOptions } from './../options.js';
import { button, h, update } from './../ui.js';
import { formatClock } from './nav.js';

const KEY = 'flighttrack_stopwatch';
let box = null;
let timer = null;
let watch = { started: null, elapsed: 0 }; // ms, "started" while it runs. Also survives a restart of the app.
try {
    watch = { ...watch, ...JSON.parse(localStorage.getItem(KEY)) };
} catch (err) {
    console.warn('Could not read the stopwatch:', err);
}

export const getElapsed = ({ started, elapsed }, now = Date.now()) => elapsed + (started === null ? 0 : Math.max(0, now - started));

// 4:05 or 1:04:05
export function formatElapsed(ms) {
    const total = Math.floor(ms / 1000);
    const two = (value) => String(value).padStart(2, '0');
    const [hours, minutes, seconds] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
    return hours ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
}

function change(next) {
    watch = next;
    localStorage.setItem(KEY, JSON.stringify(watch));
    render();
}

const time = h('b', { class: 'clock-time' });
const elapsed = h('b', { class: 'clock-time' });
const start = button('Start', { onClick: () => change(watch.started === null ? { ...watch, started: Date.now() } : { started: null, elapsed: getElapsed(watch) }) });
const reset = button('Reset', { onClick: () => change({ started: watch.started === null ? null : Date.now(), elapsed: 0 }) });

function tick() {
    clearTimeout(timer);
    if (!options.clock || document.hidden) return;
    update(time, { textContent: formatClock(Date.now()) });
    update(elapsed, { textContent: formatElapsed(getElapsed(watch)) });
    // Right after the next full second of the stopwatch, or the next minute of the clock
    const wait = watch.started === null ? 60000 - (Date.now() % 60000) : 1000 - (getElapsed(watch) % 1000);
    timer = setTimeout(tick, wait + 5);
}

function render() {
    box.hidden = !options.clock;
    start.replaceChildren(...button(watch.started === null ? 'Start' : 'Stop').childNodes);
    reset.disabled = getElapsed(watch) === 0;
    tick();
}

export function showClock(isOn) {
    setOptions({ clock: isOn });
    render();
}

export function setupClock(element) {
    box = element;
    box.append(h('span', {}, h('small', {}, 'UTC'), time), h('span', {}, h('small', {}, 'Stopwatch'), elapsed), start, reset);
    document.addEventListener('visibilitychange', tick);
    render();
}
