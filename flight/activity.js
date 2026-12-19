// Restricted and danger areas and TMA that are not active on the day of the flight. The pilot marks them in the briefing.
// A marked area gives no warnings and is gray on the map. The marks belong to one day and one flight. What the DABS lists
// as active always counts as active.

import { button, h } from './../ui.js';
import { findNear, formatLimits, toAltitude } from './airspaces.js';
import { app, events, updateFlight } from './context.js';

const MARKABLE = ['R', 'Q', 'TMA'];
const DABS_KEY = 'flighttrack_dabs'; // { day, version, areas: ["R83", "D12"], isComplete }
const MARGIN = 3; // NM beside the route
const ABOVE = 2000; // ft above the planned altitude

const getShown = () => app.active || app.flight;
export const getDay = (flight) => flight?.offBlock?.slice(0, 10) || null;

// The number of the record can change with every update of the data, so the name and the limits count
const getKey = ({ name, lower, upper }) => [name, lower.value, lower.unit, upper.value, upper.unit].join(' ');

export const canBeInactive = (space) => MARKABLE.includes(space.type) && space.source !== 'notice';

// --- DABS ---

// "R83" for LSR83, LS-R83A and "LSR83 GRENCHEN". Parts of an area are active together with it.
export const findAreas = (text) => [...text.toUpperCase().matchAll(/\bLS\s?-?([RD])\s?-?(\d+)/g)].map(m => m[1] + Number(m[2]));

export const saveDabs = (dabs) => (dabs ? localStorage.setItem(DABS_KEY, JSON.stringify(dabs)) : localStorage.removeItem(DABS_KEY));
export const getDabs = () => JSON.parse(localStorage.getItem(DABS_KEY) || 'null');

// Only the one of the day of the flight says something
const getCurrentDabs = (flight) => {
    const dabs = getDabs();
    return dabs && dabs.day === getDay(flight) ? dabs : null;
};

export const isInDabs = (space, flight = getShown()) => {
    const areas = getCurrentDabs(flight)?.areas || [];
    return areas.length > 0 && findAreas(space.name).some(area => areas.includes(area));
};

// --- Marks ---

const getKeys = (flight) => (flight?.inactive && flight.inactive.day === getDay(flight) ? flight.inactive.keys : []);

/**
 * Function that says whether an area is marked, for many areas at once
 */
export function createInactiveTest(flight = getShown()) {
    const keys = new Set(getKeys(flight));
    return keys.size ? space => canBeInactive(space) && keys.has(getKey(space)) && !isInDabs(space, flight) : () => false;
}

export const isInactive = (space, flight) => createInactiveTest(flight)(space);

// Everything that counts for the flight
export function getActiveSpaces(flight = getShown()) {
    if (!getKeys(flight).length) return app.airspaces;
    const isOff = createInactiveTest(flight);
    return app.airspaces.filter(space => !isOff(space));
}

export function setInactive(spaces, isOff, flight = getShown()) {
    const keys = new Set(getKeys(flight));
    for (const space of spaces.filter(canBeInactive)) keys[isOff ? 'add' : 'delete'](getKey(space));
    return updateFlight({ inactive: keys.size ? { day: getDay(flight), keys: [...keys] } : null }, flight);
}

// --- Brief ---

export function findMarkable(flight) {
    const top = Math.max(flight.altitude || 0, ...flight.route.map(w => w.minAltitude || 0)) + ABOVE;
    const spaces = app.airspaces.filter(s => canBeInactive(s) && toAltitude(s.lower, { ground: 0, qnh: flight.briefing?.qnh ?? undefined }, false) <= top);
    return [...new Map(findNear(spaces, flight.route, MARGIN).map(s => [getKey(s), s])).values()]; // Areas with several parts once
}

export function createActivityCard(signal) {
    const card = h('div', { class: 'card', 'data-place': 'activity' });
    let found = { key: null, spaces: [] };
    const render = () => {
        const { flight } = app;
        const key = JSON.stringify([flight.route.map(w => [w.lng, w.lat, w.minAltitude]), flight.altitude, flight.briefing?.qnh, app.airspaces.length]);
        if (key !== found.key) found = { key, spaces: flight.route.length > 1 ? findMarkable(flight) : [] };
        const { spaces } = found;
        const dabs = getCurrentDabs(flight);
        const isOff = createInactiveTest(flight);
        const areas = spaces.filter(s => s.type !== 'TMA');
        const others = spaces.filter(s => s.type === 'TMA');
        // Only Swiss areas are in the DABS
        const notListed = dabs?.isComplete ? areas.filter(s => findAreas(s.name).length && !isInDabs(s, flight) && !isOff(s)) : [];
        const row = (space) => {
            const isListed = isInDabs(space, flight);
            return h('li', {}, h('label', {},
                h('input', { type: 'checkbox', class: 'tick', checked: isOff(space), disabled: isListed, onchange: e => setInactive([space], e.target.checked, flight) }),
                h('span', {}, space.name, h('small', { class: isListed ? 'caution' : 'secondary-text' }, formatLimits(space), isListed && ' · ', isListed && 'Active in the DABS'))));
        };
        const list = (title, rows) => rows.length > 0 && [h('h4', {}, title), h('ul', { class: 'check-list' }, rows.map(row))];
        card.replaceChildren(...[
            h('h3', {}, 'Active areas'),
            !spaces.length && h('p', { class: 'secondary-text' }, 'No restricted or danger area and no TMA near your route and altitude.'),
            spaces.length > 0 && h('p', { class: 'secondary-text small' }, 'Tick what is not active at your time. It turns gray on the map and gives no warnings on this flight.'),
            notListed.length > 0 && button('Tick all that are not in the DABS', { onClick: () => setInactive(notListed, true, flight) }),
            list('Restricted and danger areas', areas),
            areas.length > 0 && !dabs && h('p', { class: 'small secondary-text' }, 'Add the DABS of the day under "NOTAM and DABS". Then the app knows which Swiss areas are active.'),
            dabs && !dabs.isComplete && h('p', { class: 'small caution' }, 'A part of the DABS could not be read. Compare each area with the PDF.'),
            list('TMA', others),
            others.length > 0 && h('p', { class: 'small secondary-text' }, 'The app can\'t read from the DABS whether a TMA is active. Ask on the frequency or listen to the ATIS.'),
            spaces.some(isOff) && button('All are active again', { className: 'quiet', onClick: () => updateFlight({ inactive: null }, flight) })
        ].flat(2).filter(Boolean));
    };
    render();
    for (const name of ['flight', 'data']) events.addEventListener(name, render, { signal });
    return card;
}
