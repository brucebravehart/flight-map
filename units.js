// Units for display and input. Everything is stored and calculated in the first unit of each list,
// so changing the units never changes any data.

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
    length: { m: [1, 0, 0], ft: [3.28084, 0, 0] }
};
const NAMES = {
    speed: 'Speed and wind', distance: 'Distance', altitude: 'Altitude and height', fuel: 'Fuel', mass: 'Mass', arm: 'Arm', length: 'Runway length'
};
// The unit comes first, the names may be cut off on phones
const UNIT_NAMES = {
    kt: 'kt, knots', 'km/h': 'km/h', mph: 'mph', NM: 'NM, nautical miles', km: 'km', mi: 'mi, statute miles', ft: 'ft, feet', m: 'm, meters',
    l: 'l, liters', gal: 'gal, US gallons', kg: 'kg', lb: 'lb, pounds', cm: 'cm', mm: 'mm', in: 'in, inches'
};
const PRESETS = {
    Aviation: { speed: 'kt', distance: 'NM', altitude: 'ft', fuel: 'l', mass: 'kg', arm: 'm', length: 'm' },
    Metric: { speed: 'km/h', distance: 'km', altitude: 'm', fuel: 'l', mass: 'kg', arm: 'm', length: 'm' },
    Imperial: { speed: 'mph', distance: 'mi', altitude: 'ft', fuel: 'gal', mass: 'lb', arm: 'in', length: 'ft' }
};

const changes = new EventTarget();
let chosen = { ...PRESETS.Aviation };
try {
    const saved = JSON.parse(localStorage.getItem(KEY)) || {};
    for (const [quantity, unit] of Object.entries(saved)) if (UNITS[quantity]?.[unit]) chosen[quantity] = unit;
} catch (err) {
    console.warn('Could not read the units:', err);
}

export const getUnits = () => ({ ...chosen });

export function setUnits(change) {
    chosen = { ...chosen, ...change };
    localStorage.setItem(KEY, JSON.stringify(chosen));
    changes.dispatchEvent(new Event('change'));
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

export function createUnitsForm() {
    const root = h('div', { class: 'stack' });
    const render = () => root.replaceChildren(
        h('div', { class: 'segmented', role: 'group', 'aria-label': 'Units' }, Object.entries(PRESETS).map(([name, units]) => {
            const isChosen = Object.keys(units).every(q => units[q] === chosen[q]);
            return h('button', { type: 'button', 'aria-pressed': String(isChosen), onclick: () => { setUnits(units); render(); } }, name);
        })),
        h('div', { class: 'fields' }, Object.keys(NAMES).map(quantity => selectField(NAMES[quantity], chosen[quantity],
            Object.keys(UNITS[quantity]).map(unit => [unit, UNIT_NAMES[unit]]), (unit) => { setUnits({ [quantity]: unit }); render(); }))),
        h('p', { class: 'small secondary-text' }, 'Aviation is the usual choice in Europe, with the units of the ICAO chart. Your data is converted, nothing has to be entered again.')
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
