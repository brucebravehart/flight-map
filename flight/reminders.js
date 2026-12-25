// Own reminders of a flight, at a time or at a place: "change the frequency 5 NM before W".
// flight.reminders: [{ id, text, kind, place: { name, lng, lat }, nm, time: 'HH:MM' UTC, minutes, done }]

import { button, failField, field, h, selectField } from './../ui.js';
import { format, unitField } from './../units.js';
import { events, getLabel, updateFlight } from './context.js';
import { distance } from './nav.js';
import { offerUndo } from './undo.js';

const HOUR = 3600000;
const LATEST = HOUR; // A time that has passed for longer is over
export const REMINDER_KINDS = [['before', 'Before a place'], ['after', 'After a place'], ['time', 'At a time'], ['takeoff', 'After take-off']];

const isAt = (a, b) => a.lng === b.lng && a.lat === b.lat;

// The clock time next to the start of the flight, so it also fits after midnight
function getMoment({ time }, flight) {
    const start = Date.parse(flight.times?.offBlock || flight.offBlock);
    const day = new Date(start).toISOString().slice(0, 10);
    return [-24, 0, 24].map(h => Date.parse(`${day}T${time}:00Z`) + h * HOUR).reduce((a, b) => (Math.abs(b - start) < Math.abs(a - start) ? b : a));
}

/**
 * @param {number} now - ms
 * @param {object|null} way - { position, left: NM to the next waypoint, index of it on the route or -1, to }, null without a current position
 * @returns {Array} The reminders that are due and not done yet
 */
export function findDueReminders(flight, now, way = null) {
    const { route, times = {} } = flight;
    return (flight.reminders || []).filter((r) => {
        if (r.done) return false;
        if (r.kind === 'time') {
            const late = now - getMoment(r, flight);
            return late >= 0 && late < LATEST;
        }
        if (!times.takeoff) return false;
        if (r.kind === 'takeoff') return now - Date.parse(times.takeoff) >= r.minutes * 60000;
        if (way?.left === undefined) return false;
        if (r.kind === 'after') return way.index > 0 && route.slice(0, way.index).some(w => isAt(w, r.place)) && distance(way.position, r.place) >= r.nm;
        if (isAt(way.to, r.place)) return way.left <= r.nm;
        const index = way.index > 0 ? route.findIndex((w, i) => i > way.index && isAt(w, r.place)) : -1;
        if (index < 0) return false;
        // Along the route, the place can be behind the next waypoint
        let left = way.left;
        for (let i = way.index; i < index; i++) left += distance(route[i], route[i + 1]);
        return left <= r.nm;
    });
}

/**
 * @returns {boolean} False if its place is no longer on the route, or where it can't be passed
 */
export function isReachable({ kind, place }, route) {
    if (kind === 'before') return route.some((w, i) => i > 0 && isAt(w, place));
    if (kind === 'after') return route.some((w, i) => i < route.length - 1 && isAt(w, place));
    return true;
}

// A waypoint was moved on the map, its reminders go with it
export const moveReminders = (reminders = [], from, to) => reminders.map(r => (r.place && isAt(r.place, from) ? { ...r, place: { name: getLabel(to), lng: to.lng, lat: to.lat } } : r));

export function describeReminder({ kind, place, nm, time, minutes }) {
    if (kind === 'time') return `At ${time} UTC`;
    if (kind === 'takeoff') return `${minutes} min after take-off`;
    return nm ? `${format('distance', nm)} ${kind} ${place.name}` : `At ${place.name}`;
}

function openForm(flight, onSave) {
    const { route } = flight;
    const hasRoute = route.length > 1;
    const reminder = { text: '', kind: hasRoute ? 'before' : 'time', nm: 5, place: hasRoute ? route.length - 1 : null, time: '', minutes: 30 };
    const fields = h('div', { class: 'fields' });
    const render = () => {
        const { kind } = reminder;
        fields.replaceChildren(...[
            h('div', { class: 'wide' }, selectField('When', kind, REMINDER_KINDS.filter(([id]) => hasRoute || !['before', 'after'].includes(id)), (v) => { reminder.kind = v; render(); })),
            ['before', 'after'].includes(kind) && [
                selectField('Place', String(reminder.place), route.map((w, i) => [String(i), getLabel(w)]).filter(([i]) => (kind === 'before' ? i > 0 : i < route.length - 1)), (v) => { reminder.place = Number(v); }),
                unitField('Distance', 'distance', reminder.nm, (v) => { reminder.nm = v; }, { max: 500 })],
            kind === 'time' && field('Time (UTC)', reminder.time, (v) => { reminder.time = v; }, { type: 'time' }),
            kind === 'takeoff' && field('Minutes', reminder.minutes, (v) => { reminder.minutes = v; }, { type: 'number', step: 1, min: 1, max: 1440 })
        ].flat().filter(Boolean));
        const select = fields.querySelectorAll('select')[1];
        if (select) reminder.place = Number(select.value || (select.value = select.options[0].value)); // The departure can't be ahead, the destination not behind
    };
    render();
    const save = () => {
        const { text, kind, nm, place, time, minutes } = reminder;
        const isPlace = ['before', 'after'].includes(kind);
        if (!text.trim()) return failField(what, 'Enter what you want to be reminded of.');
        if (dialog.querySelector('.field-error')) return dialog.querySelector('[aria-invalid]').focus();
        if (kind === 'time' && !time) return failField(fields.querySelector('input').closest('label'), 'Enter the time.');
        if (kind === 'takeoff' && !minutes) return failField(fields.querySelector('input').closest('label'), 'Enter the minutes.');
        const at = isPlace && route[place];
        const entry = {
            id: String(Date.now()), text: text.trim(), kind, done: false,
            ...(isPlace && { nm: nm ?? 0.5, place: { name: getLabel(at), lng: at.lng, lat: at.lat } }), ...(kind === 'time' && { time }), ...(kind === 'takeoff' && { minutes })
        };
        dialog.close();
        onSave(entry);
    };
    const what = field('Remind me to', '', (v) => { reminder.text = v; }, { maxLength: 80, placeholder: 'For example: change the frequency' });
    const dialog = h('dialog', { class: 'confirm' }, h('h2', {}, 'New reminder'),
        h('div', { class: 'stack' }, what, fields),
        h('div', { class: 'button-row' }, button('Cancel', { onClick: () => dialog.close() }), button('Save', { className: 'primary', onClick: save })));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}

/**
 * @param {Function} getFlight - The flight in Plan, or the one in the air
 */
export function createReminderCard(getFlight, signal) {
    const card = h('div', { class: 'card', 'data-place': 'reminders' });
    let shown = null;
    const render = () => {
        const flight = getFlight();
        if (!flight) return;
        const { reminders = [] } = flight;
        const state = JSON.stringify([flight.id, reminders, reminders.map(r => isReachable(r, flight.route))]);
        if (state === shown) return; // The flight changes often while it is in the air
        shown = state;
        const change = (list) => updateFlight({ reminders: list }, flight);
        card.replaceChildren(h('h3', {}, 'Reminders'),
            reminders.length ? h('ul', { class: 'leg-list' }, reminders.map(r => h('li', {},
                h('span', { class: 'grow' }, h('b', {}, r.text), h('small', { class: 'secondary-text' }, describeReminder(r), r.done && h('span', { class: 'ok-text' }, ' Done')),
                    !r.done && !isReachable(r, flight.route) && h('small', { class: 'error-text' }, 'This place is no longer on the route. It will not be shown.')),
                button(`Delete ${r.text}`, { className: 'quiet', iconName: 'trash', iconOnly: true, onClick: () => { change(flight.reminders.filter(o => o.id !== r.id)); offerUndo(`${r.text} deleted`, () => change([...flight.reminders, r])); } }))))
                : h('p', { class: 'small secondary-text' }, 'Shown and spoken in flight, at a time or at a place.'),
            button('Add reminder', { iconName: 'plus', onClick: () => openForm(flight, entry => change([...(flight.reminders || []), entry])) }));
    };
    render();
    events.addEventListener('flight', render, { signal });
    return card;
}
