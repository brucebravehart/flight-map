// Additional values in flight, chosen by the pilot: vertical speed, distance off the route, distance and time to the destination

import { button, h, update } from './../ui.js';
import { options, setOptions } from './../options.js';
import { t } from './../translate.js';
import { formatNumber, unitOf } from './../units.js';
import { bearing, distance, formatClock, formatDuration, turn } from './nav.js';

const CLIMB_TIME = 20000; // ms, the height of the GPS jumps too much for less
const CLIMB_MIN = 8000;
const CLIMB_GAP = 6000;
const RAD = Math.PI / 180;

const FIELDS = [
    { id: 'climb', label: 'V/S', name: 'Vertical speed', unit: () => unitOf('climb') },
    { id: 'offRoute', label: 'OFF ROUTE', name: 'Distance off the route', unit: () => unitOf('distance') },
    { id: 'toGo', label: 'DEST', name: 'Distance to the destination', unit: () => unitOf('distance') },
    { id: 'timeToGo', label: 'DEST TIME', name: 'Time to the destination' },
    { id: 'arrival', label: 'ETA UTC', name: 'Arrival at the destination' }
];

let heights = []; // [time, ft] of the last seconds

/**
 * @param {number|null} altitude - ft
 */
export function addHeight(time, altitude) {
    const last = heights.at(-1);
    if (last && (time <= last[0] ? time < last[0] : time - last[0] > CLIMB_GAP)) heights = []; // A gap, or another clock
    if (altitude === null) heights = [];
    else if (heights.at(-1)?.[0] !== time) heights.push([time, altitude]);
    heights = heights.filter(p => time - p[0] <= CLIMB_TIME);
}

export const clearHeights = () => { heights = []; };

/**
 * Slope of the line that fits best
 * @returns {number|null} ft/min
 */
export function getClimbRate(points = heights) {
    if (points.length < 3 || points.at(-1)[0] - points[0][0] < CLIMB_MIN) return null;
    const mean = (i) => points.reduce((sum, p) => sum + p[i], 0) / points.length;
    const [time, height] = [mean(0), mean(1)];
    const share = points.reduce((sum, p) => sum + (p[0] - time) * (p[1] - height), 0) / points.reduce((sum, p) => sum + (p[0] - time) ** 2, 0);
    return share * 60000;
}

/**
 * @returns {number|null} NM, positive if the aircraft is on the right of the line
 */
export function getOffRoute(position, from, to) {
    if (!from || distance(from, to) < 0.1) return null;
    return distance(from, position) * Math.sin(turn(bearing(from, to), bearing(from, position)) * RAD);
}

function describe(id, { guidance, position, now }) {
    if (!position) return null;
    if (id === 'climb') {
        const rate = getClimbRate();
        if (rate === null) return null;
        const text = formatNumber('climb', Math.abs(rate), { step: unitOf('climb') === 'ft/min' ? 50 : undefined });
        return Number(text) === 0 ? text : `${rate > 0 ? '+' : '−'}${text}`;
    }
    if (guidance?.left === undefined) return null;
    if (id === 'offRoute') {
        const off = getOffRoute(position, guidance.target.from, guidance.target.to);
        if (off === null) return null;
        const text = formatNumber('distance', Math.abs(off));
        return Number(text) === 0 ? text : `${text} ${off > 0 ? 'R' : 'L'}`;
    }
    if (id === 'toGo') return formatNumber('distance', guidance.totalLeft);
    if (guidance.totalMinutes == null) return null;
    return id === 'timeToGo' ? formatDuration(guidance.totalMinutes) : formatClock(now + guidance.totalMinutes * 60000);
}

const strip = document.getElementById('instrument-strip');
strip?.addEventListener('click', openInstruments);
let shown = null; // Which fields are on the strip

/**
 * @param {object|null} state - { guidance, position: null unless it is current, now }, null on the ground
 */
export function renderInstruments(state) {
    if (!strip) return;
    const fields = FIELDS.filter(f => options.instruments.includes(f.id));
    update(strip, { hidden: !state || !fields.length });
    if (strip.hidden) return;
    const key = JSON.stringify(fields.map(f => [f.id, f.unit?.()]));
    if (key !== shown) {
        shown = key;
        strip.replaceChildren(...fields.map(f => h('span', {}, h('small', {}, `${f.label}${f.unit ? ` ${f.unit()}` : ''}`), h('b', {}, '--'))));
        strip.setAttribute('aria-label', fields.map(f => t(f.name)).join(', '));
    }
    fields.forEach((f, i) => update(strip.children[i].lastChild, { textContent: describe(f.id, state) ?? '--' }));
}

export function openInstruments() {
    const toggle = (id, isOn) => setOptions({ instruments: FIELDS.map(f => f.id).filter(o => (o === id ? isOn : options.instruments.includes(o))) });
    const dialog = h('dialog', { class: 'confirm' }, h('h2', {}, 'Instruments in flight'),
        h('p', {}, 'Shown below speed, track and height while you fly. They come from the GPS and react a few seconds late.'),
        FIELDS.map(f => h('label', { class: 'check-line' }, h('input', { type: 'checkbox', class: 'tick', checked: options.instruments.includes(f.id), onchange: e => toggle(f.id, e.target.checked) }), h('span', {}, f.name))),
        h('div', { class: 'button-row' }, button('Done', { className: 'primary', onClick: () => dialog.close() })));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}
