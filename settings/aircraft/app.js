import { StorageManager } from '../../storageManager.js';
import { button, confirmDialog, field, h, selectField, setFieldError, toast } from '../../ui.js';
import { onUnitsChange, openUnits, unitField } from '../../units.js';

const storage = new StorageManager();
const content = document.getElementById('content');
let edited = null; // Aircraft in the form
let checks = []; // [field, function that returns what is wrong with it]

// General reminders only, the lists of the AFM have to replace them
const DEFAULT_CHECKLISTS = [
    { name: 'Outside check', items: ['Documents and first aid kit on board', 'Fuel quantity checked by sight, drained', 'Oil level', 'Control surfaces free', 'Tires and brakes', 'Pitot and static ports free', 'Tow bar and covers removed', 'Baggage secured'] },
    { name: 'Passenger briefing', items: ['Belts and doors', 'Headsets and talking during radio calls', 'Emergency landing and exits', 'Fire extinguisher and first aid kit', 'Nothing near the controls', 'Air sickness bags'] },
    { name: 'Before take-off', items: ['Controls free and correct', 'Altimeter set', 'Fuel selector and quantity', 'Trim and flaps', 'Engine run-up', 'Doors and belts closed', 'Transponder on', 'Take-off briefing with engine failure'] },
    { name: 'Cruise', items: ['Power and mixture', 'Engine instruments', 'Fuel and tank selector', 'Compass and altimeter'] },
    { name: 'Before landing', items: ['Fuel selector', 'Mixture', 'Landing gear', 'Belts', 'Landing light'] },
    { name: 'After landing and parking', items: ['Flaps up', 'Transponder', '121.5 checked for an ELT signal', 'Avionics off', 'Mixture cut-off, ignition and master off', 'Aircraft tied down', 'Flight plan closed'] }
];

document.getElementById('btn-units').addEventListener('click', openUnits);
onUnitsChange(() => { if (edited) showForm(edited); });

try {
    await storage.init();
    await showList();
} catch (err) {
    console.error(err);
    content.replaceChildren(h('p', { class: 'card error-text' }, 'The aircraft could not be loaded. Close the app and open it again.'));
}

async function showList() {
    edited = null;
    const list = await storage.getAll('aircraft');
    content.replaceChildren(
        ...list.map(aircraft => h('div', { class: 'card row' },
            h('div', { class: 'grow' }, h('h2', {}, aircraft.registration), h('p', { class: 'secondary-text' }, aircraft.type)),
            button('Edit', { onClick: () => openForm(aircraft) }))),
        h('div', { class: 'card' },
            !list.length && h('p', { class: 'secondary-text' }, 'Enter the aircraft you fly, with the numbers from its flight manual and weighing report.'),
            button('Add aircraft', {
                className: list.length ? '' : 'primary', iconName: 'plus', onClick: () => openForm({
                    id: `aircraft-${Date.now()}`, registration: '', type: '', engine: 'SE', equipment: 'VY/S', tas: null, fuelFlow: null, usableFuel: null,
                    taxiFuel: null, fuelReminder: 30, fuelDensity: 0.72, fuelArm: null, emptyMass: null, emptyArm: null, mtom: null,
                    stations: [{ name: 'Front seats', arm: null, max: null }, { name: 'Rear seats', arm: null, max: null }, { name: 'Baggage', arm: null, max: null }],
                    envelope: [], takeoffDistance: null, landingDistance: null, checklists: structuredClone(DEFAULT_CHECKLISTS), defects: []
                })
            }))
    );
}

function openForm(aircraft) {
    showForm(aircraft);
    window.scrollTo(0, 0);
}

function showForm(original) {
    const a = edited = structuredClone(original);
    checks = [];
    const check = (element, getMessage) => {
        checks.push([element, getMessage]);
        return element;
    };
    const status = h('p', { class: 'error-text', role: 'alert' });
    const saveButton = button('Save', { className: 'primary', onClick: () => save(a, saveButton, status) });
    const number = (label, key, unit, options) => field(label, a[key], (v) => { a[key] = v; }, { type: 'number', unit, ...options });
    const measure = (label, key, quantity, options) => unitField(label, quantity, a[key], (v) => { a[key] = v; }, options);
    const text = (label, key, options) => field(label, a[key], (v) => { a[key] = v.trim(); }, options);

    content.replaceChildren(
        h('section', { class: 'card' }, h('h2', {}, 'General'), h('div', { class: 'fields' },
            check(text('Registration', 'registration', { placeholder: 'HB-ABC' }), () => !a.registration && 'Enter the registration'), text('ICAO type', 'type', { placeholder: 'P28A' }),
            selectField('Engines', a.engine, [['SE', 'Single engine'], ['ME', 'Multi engine']], (v) => { a.engine = v; }),
            text('Flight plan equipment', 'equipment', { placeholder: 'VY/S' }))),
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
        h('div', { class: 'card button-row save-bar' },
            status, saveButton,
            button('Cancel', { onClick: showList }),
            button('Delete', {
                className: 'danger', onClick: async () => {
                    if (!await confirmDialog({ title: `Delete ${a.registration || 'this aircraft'}?`, text: 'Flights and logbook entries stay.', confirm: 'Delete', danger: true })) return;
                    await storage.remove('aircraft', a.id);
                    showList();
                }
            }))
    );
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

const isEmptyStation = (station) => !station.name && station.arm === null && station.max === null;

async function save(a, saveButton, status) {
    status.textContent = '';
    // Rows that were removed meanwhile don't count
    const visible = checks.filter(([element]) => element.isConnected);
    for (const [element, getMessage] of visible) {
        const isUnreadable = element.querySelector('.field-error.unreadable');
        if (!isUnreadable) setFieldError(element, getMessage() || '');
    }
    const wrong = content.querySelectorAll('[aria-invalid="true"]');
    if (wrong.length) {
        status.textContent = `Not saved. ${wrong.length === 1 ? 'One entry needs' : `${wrong.length} entries need`} to be corrected, marked in red.`;
        wrong[0].scrollIntoView({ block: 'center' });
        return;
    }
    // Empty rows are left out. The form keeps its own lists, in case saving fails.
    const record = {
        ...a,
        stations: a.stations.filter(station => !isEmptyStation(station)),
        envelope: a.envelope.filter(corner => corner.some(v => v !== null))
    };
    saveButton.disabled = true;
    try {
        await storage.put('aircraft', record);
        toast(`${a.registration} saved`);
        await showList();
        window.scrollTo(0, 0);
    } catch (err) {
        console.error(err);
        status.textContent = 'Not saved, the storage of this device did not respond. Try again.';
    }
    saveButton.disabled = false;
}
