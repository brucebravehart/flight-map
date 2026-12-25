// Form for one aircraft, used by the settings and the setup

import { COLORS, createAircraftPicture, getLook } from './../../aircraftPicture.js';
import { button, field, h, selectField, setFieldError } from './../../ui.js';
import { SURFACES, TAILWIND } from './../../flight/calculations.js';
import { options } from './../../options.js';
import { createScanner } from './scan.js';
import { createUnitsForm, formatNumber, getAircraftUnits, onUnitsChange, unitField, useAircraftUnits } from './../../units.js';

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
        powerSettings: [], climbRate: null, climbSpeed: null, climbFlow: null, cruiseClimbRate: null, cruiseClimbSpeed: null, descentRate: null, glideRatio: null, glideSpeed: null,
        hourPrice: null, priceBasis: 'block', maintenance: {},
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
const DRAFT_KEY = 'flighttrack_aircraft_draft'; // What was entered but not saved, also after a reload
export const readAircraftDraft = () => JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
export const clearAircraftDraft = () => sessionStorage.removeItem(DRAFT_KEY);

export function createAircraftForm(original, { isShort = false } = {}) {
    const a = structuredClone(original);
    a.look ||= {};
    a.powerSettings ||= [];
    a.maintenance ||= {};
    a.factors ||= {};
    a.factors.surfaces ||= {};
    const root = h('div', { class: 'aircraft-form' });
    const listener = new AbortController();
    let checks = []; // [field, function that returns what is wrong with it]

    const render = () => {
        checks = [];
        const check = (element, getMessage) => {
            checks.push([element, getMessage]);
            return element;
        };
        const number = (label, key, unit, settings) => field(label, a[key], (v) => { a[key] = v; }, { type: 'number', unit, ...settings });
        const measure = (label, key, quantity, options) => unitField(label, quantity, a[key], (v) => { a[key] = v; }, options);
        const windFactor = (label, key, general) => {
            const save = (name) => (v) => { a.factors[key] = { percent: null, per: null, ...a.factors[key], [name]: v }; };
            return [field(label, a.factors[key]?.percent, save('percent'), { type: 'number', unit: '%', max: 100, placeholder: general ? `${general.percent}` : '' }),
                unitField('For each', 'speed', a.factors[key]?.per, save('per'), { placeholder: general ? formatNumber('speed', general.per) : '' })];
        };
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

        const all = [
            h('section', { class: 'card' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'General'), picture), h('div', { class: 'fields' },
                check(text('Registration', 'registration', { placeholder: 'HB-ABC', isCode: true }), () => !a.registration && 'Enter the registration'), text('ICAO type', 'type', { placeholder: 'P28A', isCode: true }),
                !isShort && selectField('Engines', a.engine, [['SE', 'Single engine'], ['ME', 'Multi engine']], (v) => { a.engine = v; showPicture(); }),
                !isShort && text('Flight plan equipment', 'equipment', { placeholder: 'VY/S', isCode: true }))),
            h('section', { class: 'card', 'data-more': '' }, h('h2', {}, 'Units of the flight manual'),
                createUnitsForm({ isAircraft: true, note: 'Choose them first, then enter the numbers as they are printed. Numbers already entered are converted.' })),
            h('section', { class: 'card' }, h('h2', {}, 'Cruise and fuel'), h('div', { class: 'fields' },
                measure('Cruise speed, true', 'tas', 'speed'), measure('Fuel flow', 'fuelFlow', 'flow'), measure('Usable fuel', 'usableFuel', 'fuel'),
                !isShort && [measure('Taxi and climb fuel', 'taxiFuel', 'fuel'), number('Remind to check fuel every', 'fuelReminder', 'min')]),
                !isShort && h('h3', {}, 'Power settings'),
                !isShort && h('p', { class: 'secondary-text' }, 'From the performance table, at two or more altitudes. They replace the two fixed values above.'),
                !isShort && createRows(a.powerSettings, () => ({ altitude: null, tas: null, flow: null }), 'Add power setting', 'entry', row => [
                    check(unitField('Altitude', 'altitude', row.altitude, (v) => { row.altitude = v; }), () => row.altitude === null && Boolean(row.tas || row.flow) && 'Enter the altitude'),
                    check(unitField('True airspeed', 'speed', row.tas, (v) => { row.tas = v; }), () => !row.tas && row.altitude !== null && 'Enter the speed'),
                    check(unitField('Fuel flow', 'flow', row.flow, (v) => { row.flow = v; }), () => !row.flow && row.altitude !== null && 'Enter the fuel flow')])),
            !isShort && h('section', { class: 'card' }, h('h2', {}, 'Climb, descent and gliding'),
                h('p', { class: 'secondary-text' }, 'Average values. The climb after take-off is used for the circuit, the cruise climb for the route. If you enter only one of them, it counts for both. Without a glide ratio there is no glide range on the map.'),
                h('div', { class: 'fields' },
                    measure('Climb after take-off', 'climbRate', 'climb'), measure('Speed in this climb', 'climbSpeed', 'speed'),
                    measure('Cruise climb', 'cruiseClimbRate', 'climb'), measure('Speed in the cruise climb', 'cruiseClimbSpeed', 'speed'), measure('Fuel flow in the climb', 'climbFlow', 'flow'),
                    measure('Cruise descent', 'descentRate', 'climb'), number('Glide ratio, 1 to', 'glideRatio', ''), measure('Best glide speed', 'glideSpeed', 'speed'))),
            h('section', { class: 'card', 'data-more': '' }, h('h2', {}, 'Mass and balance'),
                h('p', { class: 'secondary-text' }, 'From the current weighing report. All arms from the same reference point.'),
                !isShort && createScanner((key, value) => { a[key] = value; redraw(); }),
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
            h('section', { class: 'card', 'data-more': '' }, h('h2', {}, 'Take-off and landing'),
                h('p', { class: 'secondary-text' }, 'AFM distances over the 50 ft obstacle: maximum mass, sea level, 15 °C, no wind, hard dry runway.'),
                h('div', { class: 'fields' }, measure('Take-off distance', 'takeoffDistance', 'length'), measure('Landing distance', 'landingDistance', 'length')),
                !isShort && [
                    h('h3', {}, 'Factors of the flight manual'),
                    h('p', { class: 'secondary-text' }, 'How much longer the distance gets, if the manual says it. Empty fields use the general values shown in grey. Headwind only counts if you enter its factor, for example 10 % less for each 9 kt.'),
                    h('div', { class: 'fields' },
                        Object.entries(SURFACES).slice(1).flatMap(([surface, general]) => ['take-off', 'landing'].map((name, i) => field(`${surface[0].toUpperCase()}${surface.slice(1)}, ${name}`,
                            a.factors.surfaces[surface]?.[i], (v) => { (a.factors.surfaces[surface] ||= [null, null])[i] = v; }, { type: 'number', unit: '%', max: 200, placeholder: `${general[i]}` }))),
                        windFactor('Headwind, less distance', 'headwind'), windFactor('Tailwind, more distance', 'tailwind', TAILWIND))]),
            !isShort && h('section', { class: 'card' }, h('h2', {}, 'Maintenance and insurance'),
                h('p', { class: 'secondary-text' }, 'You are reminded before a flight. The hours count up with every flight that is saved to the logbook.'),
                h('div', { class: 'fields' },
                    [['Insurance valid until', 'insurance'], ['ARC valid until', 'arc'], ['Annual check due on', 'annual']].map(([label, key]) => field(label, a.maintenance[key], (v) => { a.maintenance[key] = v || null; }, { type: 'date' })),
                    [['Hours of the aircraft', 'hours'], ['Next check at', 'nextCheck']].map(([label, key]) => field(label, a.maintenance[key] ?? null, (v) => { a.maintenance[key] = v; }, { type: 'number', unit: 'h' })))),
            !isShort && h('section', { class: 'card' }, h('h2', {}, 'Price'),
                h('div', { class: 'fields' }, number('Price per hour', 'hourPrice', options.currency),
                    selectField('Counted by', a.priceBasis || 'block', [['block', 'Block time'], ['air', 'Time in the air']], (v) => { a.priceBasis = v; }))),
            h('section', { class: 'card', 'data-more': '' }, h('h2', {}, 'Drawing'),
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
                selectField('State', defect.resolved ? 'yes' : '', [['', 'Open'], ['yes', 'Repaired']], (v) => { defect.resolved = Boolean(v); }))))
        ].filter(Boolean);
        // The setup only asks for what the first flight needs, the rest is folded away
        const more = isShort ? all.filter(section => section.dataset.more !== undefined) : [];
        const isOpen = root.querySelector('.more')?.open || false;
        root.replaceChildren(...all.filter(section => !more.includes(section)),
            ...(more.length ? [h('details', { class: 'more', open: isOpen }, h('summary', { class: 'card' }, 'More details, can wait'), more)] : []));
        showPicture();
    };

    // The form shows the units of this aircraft
    useAircraftUnits(a, (units) => { a.units = units; });
    const redraw = () => {
        const { scrollX, scrollY } = window;
        render();
        window.scrollTo(scrollX, scrollY);
    };
    render();
    onUnitsChange(redraw, { signal: listener.signal });
    const unchanged = JSON.stringify(a);
    // After the fields have changed the record
    const keep = () => setTimeout(() => { if (!listener.signal.aborted && JSON.stringify(a) !== unchanged) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(a)); });
    for (const name of ['change', 'click']) root.addEventListener(name, keep, { signal: listener.signal });

    return {
        root,
        aircraft: a,
        isChanged: () => JSON.stringify(a) !== unchanged,
        check() {
            for (const [element, getMessage] of checks) {
                // Rows that were removed meanwhile don't count, and unreadable numbers keep their message
                if (element.isConnected && !element.querySelector('.field-error.unreadable')) setFieldError(element, getMessage() || '');
            }
            const wrong = root.querySelectorAll('[aria-invalid="true"]');
            if (wrong.length) {
                const folded = wrong[0].closest('details');
                if (folded) folded.open = true;
                wrong[0].scrollIntoView({ block: 'center' });
                return { message: `Not saved. ${wrong.length === 1 ? 'One entry needs' : `${wrong.length} entries need`} to be corrected, marked in red.` };
            }
            // Empty rows are left out. The form keeps its own lists, in case saving fails.
            return {
                record: {
                    ...a,
                    units: getAircraftUnits(),
                    powerSettings: a.powerSettings.filter(row => row.altitude !== null),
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
