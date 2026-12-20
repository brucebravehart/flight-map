// Units for display and input. Everything is stored and calculated in the first unit of each list,
// so changing the units never changes any data.
// Every aircraft has its own units, those of its flight manual. They are used while the aircraft is chosen.

import { button, field, h, selectField } from './ui.js';

const KEY = 'flighttrack_units';

// unit: [factor from the stored unit, decimals on the screen, decimals in input fields]
const UNITS = {
    speed: { kt: [1, 0, 1], 'km/h': [1.852, 0, 1], mph: [1.150779, 0, 1] },
    distance: { NM: [1, 0, 1], km: [1.852, 0, 1], mi: [1.150779, 0, 1] },
    altitude: { ft: [1, 0, 0], m: [0.3048, 0, 0] },
    fuel: { l: [1, 0, 1], gal: [0.264172, 1, 1] }, // US gallons
    mass: { kg: [1, 0, 1], lb: [2.204623, 0, 1] },
    arm: { m: [1, 3, 3], cm: [100, 1, 1], mm: [1000, 0, 0], in: [39.37008, 1, 2] },
    length: { m: [1, 0, 0], ft: [3.28084, 0, 0] },
    climb: { 'ft/min': [1, 0, 0], 'm/s': [0.00508, 1, 1] }
};
const NAMES = {
    speed: 'Speed and wind', distance: 'Distance', altitude: 'Altitude and height', fuel: 'Fuel', mass: 'Mass', arm: 'Arm', length: 'Runway length', climb: 'Climb and descent'
};
// The unit comes first, the names may be cut off on phones
const UNIT_NAMES = {
    kt: 'kt, knots', 'km/h': 'km/h', mph: 'mph', NM: 'NM, nautical miles', km: 'km', mi: 'mi, statute miles', ft: 'ft, feet', m: 'm, meters',
    l: 'l, liters', gal: 'gal, US gallons', kg: 'kg', lb: 'lb, pounds', cm: 'cm', mm: 'mm', in: 'in, inches', 'ft/min': 'ft/min', 'm/s': 'm/s'
};
const PRESETS = {
    Aviation: { speed: 'kt', distance: 'NM', altitude: 'ft', fuel: 'l', mass: 'kg', arm: 'm', length: 'm', climb: 'ft/min' },
    Metric: { speed: 'km/h', distance: 'km', altitude: 'm', fuel: 'l', mass: 'kg', arm: 'm', length: 'm', climb: 'm/s' },
    Imperial: { speed: 'mph', distance: 'mi', altitude: 'ft', fuel: 'gal', mass: 'lb', arm: 'in', length: 'ft', climb: 'ft/min' }
};

// These belong to the aircraft. Distances and altitudes fit the chart and are the same for all.
const AIRCRAFT_QUANTITIES = ['speed', 'fuel', 'mass', 'arm', 'length', 'climb'];

const changes = new EventTarget();
let general = { ...PRESETS.Aviation };
let owner = null; // { units, name, save } of the aircraft in use
try {
    const saved = JSON.parse(localStorage.getItem(KEY)) || {};
    for (const [quantity, unit] of Object.entries(saved)) if (UNITS[quantity]?.[unit]) general[quantity] = unit;
} catch (err) {
    console.warn('Could not read the units:', err);
}

let chosen = general; // What is shown now

const pick = (units) => Object.fromEntries(AIRCRAFT_QUANTITIES.filter(q => UNITS[q][units?.[q]]).map(q => [q, units[q]]));

function apply() {
    const next = { ...general, ...owner?.units };
    const isSame = Object.keys(next).every(q => next[q] === chosen[q]);
    chosen = next;
    if (!isSame) changes.dispatchEvent(new Event('change'));
}

// The units without an aircraft, also used for new ones
export const getUnits = () => ({ ...general });
export const getAircraftUnits = () => pick(chosen);

/**
 * Switches to the units of this aircraft, or back to the general ones with null
 * @param {Function} save - Gets the units when they are changed on the screen
 */
export function useAircraftUnits(aircraft, save) {
    owner = aircraft && { units: pick(aircraft.units), name: aircraft.registration, save };
    apply();
}

export function setUnits(change) {
    const rest = { ...change };
    if (owner) {
        const own = pick(change);
        Object.keys(own).forEach(q => delete rest[q]);
        if (Object.keys(own).length) {
            owner.units = { ...pick(chosen), ...own };
            owner.save?.(owner.units);
        }
    }
    general = { ...general, ...rest };
    localStorage.setItem(KEY, JSON.stringify(general));
    apply();
}

export const onUnitsChange = (callback, options) => changes.addEventListener('change', callback, options);

// "density" (stored in kg/l) and "flow" (l/h) are made of other units
export function unitOf(quantity) {
    if (quantity === 'density') return `${chosen.mass}/${chosen.fuel}`;
    if (quantity === 'flow') return `${chosen.fuel}/h`;
    return chosen[quantity];
}

function getRule(quantity) {
    const rule = (q) => UNITS[q][chosen[q]];
    if (quantity === 'density') return [rule('mass')[0] / rule('fuel')[0], 2, 3];
    return rule(quantity === 'flow' ? 'fuel' : quantity);
}

// Stored value -> number in the chosen unit
export const toUnit = (quantity, value) => value * getRule(quantity)[0];

/**
 * Number as text, without the unit
 * @param {number} step - Rounds to these steps. They are meant for feet, in meters about half of it is used.
 * @param {Function} round - Math.ceil or Math.floor, where the result must not look better than it is
 */
export function formatNumber(quantity, value, { step, round = Math.round } = {}) {
    const number = toUnit(quantity, value);
    if (step) {
        const size = chosen[quantity] === 'm' ? { 100: 50, 50: 10, 10: 5 }[step] : step;
        return String(round(number / size) * size);
    }
    const decimals = quantity === 'distance' ? (number < 9.95 ? 1 : 0) : getRule(quantity)[1];
    return (round(number * 10 ** decimals) / 10 ** decimals).toFixed(decimals);
}

export const format = (quantity, value, options) => `${formatNumber(quantity, value, options)} ${unitOf(quantity)}`;

// "max 4500 ft" of a reporting point, or ""
export const formatPointLimits = ({ min, max }) => [min && `min ${format('altitude', min)}`, max && `max ${format('altitude', max)}`].filter(Boolean).join(', ');

/**
 * Input for a stored value. onChange gets it in the stored unit.
 * @param {string} note - Shown after the unit
 */
export function unitField(label, quantity, value, onChange, { note = '', ...props } = {}) {
    const [factor, , decimals] = getRule(quantity);
    // Numbers entered in this unit stay as they are, converted ones get a sensible length
    const isEntered = factor === 1 && Math.abs(value * 1e4 - Math.round(value * 1e4)) < 1e-6;
    const shown = value == null || isEntered ? value : Number((value * factor).toFixed(decimals));
    return field(label, shown, v => onChange(v === null || factor === 1 ? v : v / factor), {
        type: 'number', unit: `${unitOf(quantity)}${note}`, ...props
    });
}

// Elements like <span data-unit="speed"> in the page
export function showUnits() {
    document.querySelectorAll('[data-unit]').forEach((element) => { element.textContent = unitOf(element.dataset.unit); });
}

/**
 * @param {boolean} isAircraft - Only the units that belong to an aircraft
 */
export function createUnitsForm({ isAircraft = false, note } = {}) {
    const quantities = isAircraft ? AIRCRAFT_QUANTITIES : Object.keys(NAMES);
    const root = h('div', { class: 'stack' });
    const render = () => root.replaceChildren(
        h('div', { class: 'segmented', role: 'group', 'aria-label': 'Units' }, Object.entries(PRESETS).map(([name, units]) => {
            const isChosen = quantities.every(q => units[q] === chosen[q]);
            const change = Object.fromEntries(quantities.map(q => [q, units[q]]));
            return h('button', { type: 'button', 'aria-pressed': String(isChosen), onclick: () => { setUnits(change); render(); } }, name);
        })),
        h('div', { class: 'fields' }, quantities.map(quantity => selectField(NAMES[quantity], chosen[quantity],
            Object.keys(UNITS[quantity]).map(unit => [unit, UNIT_NAMES[unit]]), (unit) => { setUnits({ [quantity]: unit }); render(); }))),
        h('p', { class: 'small secondary-text' }, note || (owner
            ? `Speed, climb, fuel, mass, arm and runway length belong to ${owner.name || 'this aircraft'}, distance and altitude to the whole app.`
            : 'Aviation is the usual choice in Europe, with the units of the ICAO chart. New aircraft start with these units, and each can have its own.'))
    );
    render();
    return root;
}

export function openUnits() {
    const dialog = h('dialog', { class: 'confirm' },
        h('h2', {}, 'Units'), createUnitsForm(),
        h('div', { class: 'button-row' }, button('Done', { className: 'primary', onClick: () => dialog.close() })));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // Next to it
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}
