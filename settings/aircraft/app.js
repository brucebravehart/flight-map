import { StorageManager } from '../../storageManager.js';
import { button, confirmDialog, field, h, selectField, toast } from '../../ui.js';

const storage = new StorageManager();
const content = document.getElementById('content');

// General reminders only, the lists of the AFM have to replace them
const DEFAULT_CHECKLISTS = [
    { name: 'Outside check', items: ['Documents and first aid kit on board', 'Fuel quantity checked by sight, drained', 'Oil level', 'Control surfaces free', 'Tires and brakes', 'Pitot and static ports free', 'Tow bar and covers removed', 'Baggage secured'] },
    { name: 'Passenger briefing', items: ['Belts and doors', 'Headsets and talking during radio calls', 'Emergency landing and exits', 'Fire extinguisher and first aid kit', 'Nothing near the controls', 'Air sickness bags'] },
    { name: 'Before take-off', items: ['Controls free and correct', 'Altimeter set', 'Fuel selector and quantity', 'Trim and flaps', 'Engine run-up', 'Doors and belts closed', 'Transponder on', 'Take-off briefing with engine failure'] },
    { name: 'Cruise', items: ['Power and mixture', 'Engine instruments', 'Fuel and tank selector', 'Compass and altimeter'] },
    { name: 'Before landing', items: ['Fuel selector', 'Mixture', 'Landing gear', 'Belts', 'Landing light'] },
    { name: 'After landing and parking', items: ['Flaps up', 'Transponder', '121.5 checked for an ELT signal', 'Avionics off', 'Mixture cut-off, ignition and master off', 'Aircraft tied down', 'Flight plan closed'] }
];

try {
    await storage.init();
    await showList();
} catch (err) {
    console.error(err);
    content.replaceChildren(h('p', { class: 'card error-text' }, 'The aircraft could not be loaded. Close the app and open it again.'));
}

async function showList() {
    const list = await storage.getAll('aircraft');
    content.replaceChildren(
        ...list.map(aircraft => h('div', { class: 'card row' },
            h('div', { class: 'grow' }, h('h2', {}, aircraft.registration), h('p', { class: 'secondary-text' }, aircraft.type)),
            button('Edit', { onClick: () => showForm(aircraft) }))),
        h('div', { class: 'card' },
            !list.length && h('p', { class: 'secondary-text' }, 'Enter the aircraft you fly, with the numbers from its flight manual and weighing report.'),
            button('Add aircraft', {
                className: list.length ? '' : 'primary', iconName: 'plus', onClick: () => showForm({
                    id: `aircraft-${Date.now()}`, registration: '', type: '', engine: 'SE', equipment: 'VY/S', tas: null, fuelFlow: null, usableFuel: null,
                    taxiFuel: null, fuelReminder: 30, fuelDensity: 0.72, fuelArm: null, emptyMass: null, emptyArm: null, mtom: null,
                    stations: [{ name: 'Front seats', arm: null, max: null }, { name: 'Rear seats', arm: null, max: null }, { name: 'Baggage', arm: null, max: null }],
                    envelope: [], takeoffDistance: null, landingDistance: null, checklists: structuredClone(DEFAULT_CHECKLISTS), defects: []
                })
            }))
    );
}

function showForm(original) {
    const a = structuredClone(original);
    const number = (label, key, unit, options) => field(label, a[key], (v) => { a[key] = v; }, { type: 'number', unit, ...options });
    const text = (label, key, options) => field(label, a[key], (v) => { a[key] = v.trim(); }, options);

    content.replaceChildren(
        h('section', { class: 'card' }, h('h2', {}, 'General'), h('div', { class: 'fields' },
            text('Registration', 'registration', { placeholder: 'HB-ABC' }), text('ICAO type', 'type', { placeholder: 'P28A' }),
            selectField('Engines', a.engine, [['SE', 'Single engine'], ['ME', 'Multi engine']], (v) => { a.engine = v; }),
            text('Flight plan equipment', 'equipment', { placeholder: 'VY/S' }))),
        h('section', { class: 'card' }, h('h2', {}, 'Cruise and fuel'), h('div', { class: 'fields' },
            number('Cruise speed, true', 'tas', 'kt'), number('Fuel flow', 'fuelFlow', 'l/h'), number('Usable fuel', 'usableFuel', 'l'),
            number('Taxi and climb fuel', 'taxiFuel', 'l'), number('Remind to check fuel every', 'fuelReminder', 'min'))),
        h('section', { class: 'card' }, h('h2', {}, 'Mass and balance'),
            h('p', { class: 'secondary-text' }, 'From the current weighing report. All arms from the same reference point.'),
            h('div', { class: 'fields' },
                number('Empty mass', 'emptyMass', 'kg'), number('Arm of the empty aircraft', 'emptyArm', 'm', { min: undefined }), number('Maximum take-off mass', 'mtom', 'kg'),
                number('Arm of the fuel', 'fuelArm', 'm', { min: undefined }), number('Mass of one liter of fuel', 'fuelDensity', 'kg')),
            h('h3', {}, 'Seats and baggage'),
            createRows(a.stations, () => ({ name: '', arm: null, max: null }), 'Add station', 'entry', station => [
                field('Name', station.name, (v) => { station.name = v; }),
                field('Arm', station.arm, (v) => { station.arm = v; }, { type: 'number', unit: 'm', min: undefined }),
                field('Maximum', station.max, (v) => { station.max = v; }, { type: 'number', unit: 'kg' })]),
            h('h3', {}, 'Corners of the envelope'),
            h('p', { class: 'secondary-text' }, 'In order around the envelope, at least three.'),
            createRows(a.envelope, () => [null, null], 'Add corner', 'entry pair', corner => [
                field('Arm', corner[0], (v) => { corner[0] = v; }, { type: 'number', unit: 'm', min: undefined }),
                field('Mass', corner[1], (v) => { corner[1] = v; }, { type: 'number', unit: 'kg' })])),
        h('section', { class: 'card' }, h('h2', {}, 'Take-off and landing'),
            h('p', { class: 'secondary-text' }, 'AFM distances over the 50 ft obstacle: maximum mass, sea level, 15 °C, no wind, hard dry runway.'),
            h('div', { class: 'fields' }, number('Take-off distance', 'takeoffDistance', 'm'), number('Landing distance', 'landingDistance', 'm'))),
        h('section', { class: 'card' }, h('h2', {}, 'Checklists'),
            h('p', { class: 'secondary-text' }, 'The lists here are general examples. Replace them with those of the flight manual, one item per line.'),
            createRows(a.checklists, () => ({ name: 'New checklist', items: [] }), 'Add checklist', '', list => [
                field('Name', list.name, (v) => { list.name = v; }),
                h('label', { class: 'field' }, h('span', {}, 'Items'), h('textarea', {
                    rows: Math.max(3, list.items.length), value: list.items.join('\n'),
                    onchange: (e) => { list.items = e.target.value.split('\n').map(line => line.trim()).filter(Boolean); }
                }))])),
        a.defects.length > 0 && h('section', { class: 'card' }, h('h2', {}, 'Defects'), a.defects.map(defect => h('label', { class: 'entry defect' },
            h('span', {}, `${defect.date}: ${defect.text}`),
            selectField('State', defect.resolved ? 'yes' : '', [['', 'Open'], ['yes', 'Repaired']], (v) => { defect.resolved = Boolean(v); })))) || '',
        h('div', { class: 'card button-row' },
            button('Save', { className: 'primary', onClick: () => save(a) }),
            button('Cancel', { onClick: showList }),
            button('Delete', {
                className: 'danger', onClick: async () => {
                    if (!await confirmDialog({ title: `Delete ${a.registration || 'this aircraft'}?`, text: 'Flights and logbook entries stay.', confirm: 'Delete', danger: true })) return;
                    await storage.remove('aircraft', a.id);
                    showList();
                }
            }))
    );
    window.scrollTo(0, 0);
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

async function save(a) {
    if (!a.registration) {
        toast('Enter the registration.', { type: 'error' });
        return;
    }
    const isMissing = a.stations.some(s => s.arm === null && (s.max !== null || a.emptyMass));
    a.envelope = a.envelope.filter(corner => corner.every(v => v !== null));
    a.stations = a.stations.filter(s => s.name);
    if (a.emptyMass && isMissing) {
        toast('Every seat and baggage station needs an arm. Remove those the aircraft doesn\'t have.', { type: 'error' });
        return;
    }
    try {
        await storage.put('aircraft', a);
        toast(`${a.registration} saved`);
        await showList();
    } catch (err) {
        console.error(err);
        toast('The aircraft could not be saved.', { type: 'error' });
    }
}
