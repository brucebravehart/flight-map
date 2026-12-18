// Form for one aircraft, used by the settings and the setup

import { COLORS, createAircraftPicture, getLook } from './../../aircraftPicture.js';
import { button, field, h, selectField, setFieldError } from './../../ui.js';
import { createUnitsForm, getAircraftUnits, onUnitsChange, unitField, useAircraftUnits } from './../../units.js';

// General reminders only, the lists of the AFM have to replace them
const DEFAULT_CHECKLISTS = [
    { name: 'Outside check', items: ['Documents and first aid kit on board', 'Fuel quantity checked by sight, drained', 'Oil level', 'Control surfaces free', 'Tires and brakes', 'Pitot and static ports free', 'Tow bar and covers removed', 'Baggage secured'] },
    { name: 'Passenger briefing', items: ['Belts and doors', 'Headsets and talking during radio calls', 'Emergency landing and exits', 'Fire extinguisher and first aid kit', 'Nothing near the controls', 'Air sickness bags'] },
    { name: 'Before take-off', items: ['Controls free and correct', 'Altimeter set', 'Fuel selector and quantity', 'Trim and flaps', 'Engine run-up', 'Doors and belts closed', 'Transponder on', 'Take-off briefing with engine failure'] },
    { name: 'Cruise', items: ['Power and mixture', 'Engine instruments', 'Fuel and tank selector', 'Compass and altimeter'] },
    { name: 'Before landing', items: ['Fuel selector', 'Mixture', 'Landing gear', 'Belts', 'Landing light'] },
    { name: 'After landing and parking', items: ['Flaps up', 'Transponder', '121.5 checked for an ELT signal', 'Avionics off', 'Mixture cut-off, ignition and master off', 'Aircraft tied down', 'Flight plan closed'] }
];

export function createAircraft() {
    const station = (name) => ({ name, arm: null, max: null });
    return {
        id: `aircraft-${Date.now()}`, registration: '', type: '', engine: 'SE', equipment: 'VY/S', tas: null, fuelFlow: null, usableFuel: null,
        taxiFuel: null, fuelReminder: 30, fuelDensity: 0.72, fuelArm: null, emptyMass: null, emptyArm: null, mtom: null,
        stations: [station('Front seats'), station('Rear seats'), station('Baggage')],
        envelope: [], takeoffDistance: null, landingDistance: null, checklists: structuredClone(DEFAULT_CHECKLISTS), defects: [],
        units: getAircraftUnits(), look: {}
    };
}

const isEmptyStation = (station) => !station.name && station.arm === null && station.max === null;

/**
 * @param {boolean} isShort - Without checklists and defects, for the setup
 * @returns {{ root, aircraft, check, close }} aircraft is what has been entered so far. check() returns { record } to
 *   store, or { message } and marks what is wrong. Call close() at the end.
 */
export function createAircraftForm(original, { isShort = false } = {}) {
    const a = structuredClone(original);
    a.look ||= {};
    const root = h('div', { class: 'aircraft-form' });
    const listener = new AbortController();
    let checks = []; // [field, function that returns what is wrong with it]

    const render = () => {
        checks = [];
        const check = (element, getMessage) => {
            checks.push([element, getMessage]);
            return element;
        };
        const number = (label, key, unit, options) => field(label, a[key], (v) => { a[key] = v; }, { type: 'number', unit, ...options });
        const measure = (label, key, quantity, options) => unitField(label, quantity, a[key], (v) => { a[key] = v; }, options);
        const text = (label, key, options) => field(label, a[key], (v) => { a[key] = v.trim(); showPicture(); }, options);
        const picture = h('div');
        const colors = h('div', { class: 'colors', role: 'group', 'aria-label': 'Color' });
        const showPicture = () => {
            picture.replaceChildren(createAircraftPicture(a));
            colors.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(getLook(a).color === b.getAttribute('aria-label'))));
        };
        colors.append(...Object.entries(COLORS).map(([name, color]) => h('button', {
            type: 'button', 'aria-label': name, style: `--color: ${color}`, onclick: () => { a.look.color = name; showPicture(); }
        })));
        const look = (label, key, options) => selectField(label, a.look[key], [['', 'From the type'], ...options], (v) => { a.look[key] = v; showPicture(); });

        root.replaceChildren(...[
            h('section', { class: 'card' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'General'), picture), h('div', { class: 'fields' },
                check(text('Registration', 'registration', { placeholder: 'HB-ABC', isCode: true }), () => !a.registration && 'Enter the registration'), text('ICAO type', 'type', { placeholder: 'P28A', isCode: true }),
                selectField('Engines', a.engine, [['SE', 'Single engine'], ['ME', 'Multi engine']], (v) => { a.engine = v; showPicture(); }),
                text('Flight plan equipment', 'equipment', { placeholder: 'VY/S', isCode: true }))),
            h('section', { class: 'card' }, h('h2', {}, 'Units of the flight manual'),
                createUnitsForm({ isAircraft: true, note: 'Choose them first, then enter the numbers as they are printed. Numbers already entered are converted.' })),
            h('section', { class: 'card' }, h('h2', {}, 'Cruise and fuel'), h('div', { class: 'fields' },
                measure('Cruise speed, true', 'tas', 'speed'), measure('Fuel flow', 'fuelFlow', 'flow'), measure('Usable fuel', 'usableFuel', 'fuel'),
                measure('Taxi and climb fuel', 'taxiFuel', 'fuel'), number('Remind to check fuel every', 'fuelReminder', 'min'))),
            h('section', { class: 'card' }, h('h2', {}, 'Mass and balance'),
                h('p', { class: 'secondary-text' }, 'From the current weighing report. All arms from the same reference point.'),
                h('div', { class: 'fields' },
                    measure('Empty mass', 'emptyMass', 'mass'), measure('Arm of the empty aircraft', 'emptyArm', 'arm', { min: undefined }), measure('Maximum take-off mass', 'mtom', 'mass'),
                    measure('Arm of the fuel', 'fuelArm', 'arm', { min: undefined }), measure('Density of the fuel', 'fuelDensity', 'density')),
                h('h3', {}, 'Seats and baggage'),
                createRows(a.stations, () => ({ name: '', arm: null, max: null }), 'Add station', 'entry', station => [
                    check(field('Name', station.name, (v) => { station.name = v.trim(); }), () => !station.name && !isEmptyStation(station) && 'Enter a name'),
                    check(unitField('Arm', 'arm', station.arm, (v) => { station.arm = v; }, { min: undefined }),
                        () => a.emptyMass && station.arm === null && !isEmptyStation(station) && 'Enter the arm or remove this row'),
                    unitField('Max.', 'mass', station.max, (v) => { station.max = v; })]),
                h('h3', {}, 'Corners of the envelope'),
                h('p', { class: 'secondary-text' }, 'In order around the envelope, at least three.'),
                createRows(a.envelope, () => [null, null], 'Add corner', 'entry pair', corner => [
                    check(unitField('Arm', 'arm', corner[0], (v) => { corner[0] = v; }, { min: undefined }), () => corner[0] === null && corner[1] !== null && 'Enter the arm'),
                    check(unitField('Mass', 'mass', corner[1], (v) => { corner[1] = v; }), () => corner[1] === null && corner[0] !== null && 'Enter the mass')])),
            h('section', { class: 'card' }, h('h2', {}, 'Take-off and landing'),
                h('p', { class: 'secondary-text' }, 'AFM distances over the 50 ft obstacle: maximum mass, sea level, 15 °C, no wind, hard dry runway.'),
                h('div', { class: 'fields' }, measure('Take-off distance', 'takeoffDistance', 'length'), measure('Landing distance', 'landingDistance', 'length'))),
            h('section', { class: 'card' }, h('h2', {}, 'Drawing'),
                h('p', { class: 'secondary-text' }, 'Comes from the ICAO type. Correct it if it doesn\'t fit.'),
                h('div', { class: 'fields' },
                    look('Wing', 'wing', [['low', 'Low wing'], ['high', 'High wing'], ['bi', 'Biplane']]),
                    look('Tail', 'tail', [['normal', 'Normal tail'], ['T', 'T-tail']]),
                    look('Landing gear', 'gear', [['nose', 'Nose wheel'], ['tail', 'Tail wheel'], ['retract', 'Retractable']])),
                colors),
            !isShort && h('section', { class: 'card' }, h('h2', {}, 'Checklists'),
                h('p', { class: 'secondary-text' }, 'The lists here are general examples. Replace them with those of the flight manual, one item per line.'),
                createRows(a.checklists, () => ({ name: 'New checklist', items: [] }), 'Add checklist', '', list => [
                    field('Name', list.name, (v) => { list.name = v; }),
                    h('label', { class: 'field' }, h('span', {}, 'Items'), h('textarea', {
                        rows: Math.max(3, list.items.length), value: list.items.join('\n'),
                        onchange: (e) => { list.items = e.target.value.split('\n').map(line => line.trim()).filter(Boolean); }
                    }))])),
            !isShort && a.defects.length > 0 && h('section', { class: 'card' }, h('h2', {}, 'Defects'), a.defects.map(defect => h('label', { class: 'entry defect' },
                h('span', {}, `${defect.date}: ${defect.text}`),
                selectField('State', defect.resolved ? 'yes' : '', [['', 'Open'], ['yes', 'Repaired']], (v) => { defect.resolved = Boolean(v); })))) || ''
        ].filter(Boolean));
        showPicture();
    };

    // The form shows the units of this aircraft
    useAircraftUnits(a, (units) => { a.units = units; });
    render();
    onUnitsChange(() => {
        const { scrollX, scrollY } = window;
        render();
        window.scrollTo(scrollX, scrollY);
    }, { signal: listener.signal });

    return {
        root,
        aircraft: a,
        check() {
            for (const [element, getMessage] of checks) {
                // Rows that were removed meanwhile don't count, and unreadable numbers keep their message
                if (element.isConnected && !element.querySelector('.field-error.unreadable')) setFieldError(element, getMessage() || '');
            }
            const wrong = root.querySelectorAll('[aria-invalid="true"]');
            if (wrong.length) {
                wrong[0].scrollIntoView({ block: 'center' });
                return { message: `Not saved. ${wrong.length === 1 ? 'One entry needs' : `${wrong.length} entries need`} to be corrected, marked in red.` };
            }
            // Empty rows are left out. The form keeps its own lists, in case saving fails.
            return {
                record: {
                    ...a,
                    units: getAircraftUnits(),
                    stations: a.stations.filter(station => !isEmptyStation(station)),
                    envelope: a.envelope.filter(corner => corner.some(v => v !== null))
                }
            };
        },
        close() {
            listener.abort();
            useAircraftUnits(null);
        }
    };
}

function createRows(list, createItem, addLabel, className, createFields) {
    const root = h('div', { class: 'rows' });
    const render = () => root.replaceChildren(
        ...list.map((item, i) => h('div', { class: className, style: 'margin-bottom: 12px' }, createFields(item),
            button('Remove', { className: 'quiet', iconName: 'trash', iconOnly: true, onClick: () => { list.splice(i, 1); render(); } }))),
        button(addLabel, { iconName: 'plus', onClick: () => { list.push(createItem()); render(); } }));
    render();
    return root;
}
