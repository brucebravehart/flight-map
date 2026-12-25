import { createAircraftPicture } from '../../aircraftPicture.js';
import { StorageManager } from '../../storageManager.js';
import { button, confirmDialog, h, toast } from '../../ui.js';
import { clearAircraftDraft, createAircraft, createAircraftForm, readAircraftDraft } from './form.js';

const storage = new StorageManager();
const content = document.getElementById('content');
let form = null;

try {
    await storage.init();
    // From a flight that misses something: straight to this aircraft, and back to the flight after saving
    const search = new URLSearchParams(window.location.search);
    const wanted = search.get('id');
    const isNew = search.has('new');
    const draft = readAircraftDraft();
    if (draft && (!wanted || draft.id === wanted)) {
        openForm(draft, Boolean(wanted) || isNew, true);
        toast('Your entries were not saved yet. Go on here.');
    } else {
        const aircraft = isNew ? createAircraft() : wanted && await storage.get('aircraft', wanted);
        if (aircraft) openForm(aircraft, true);
        else await showList();
    }
} catch (err) {
    console.error(err);
    content.replaceChildren(h('p', { class: 'card error-text' }, 'The aircraft could not be loaded. Close the app and open it again.'));
}

async function showList() {
    const list = await storage.getAll('aircraft');
    form?.close();
    form = null;
    content.replaceChildren(
        ...list.map(aircraft => h('div', { class: 'card row' },
            createAircraftPicture(aircraft),
            h('div', { class: 'grow' }, h('h2', {}, aircraft.registration), h('p', { class: 'secondary-text' }, aircraft.type)),
            button('Edit', { onClick: () => openForm(aircraft) }))),
        h('div', { class: 'card' },
            !list.length && h('p', { class: 'secondary-text' }, 'Enter the aircraft you fly, with the numbers from its flight manual and weighing report.'),
            button('Add aircraft', { className: list.length ? '' : 'primary', iconName: 'plus', onClick: () => openForm(createAircraft()) }))
    );
}

function openForm(aircraft, isFromFlight = false, isDraft = false) {
    form = createAircraftForm(aircraft);
    const status = h('p', { class: 'error-text', role: 'alert' });
    const saveButton = button('Save', { className: 'primary', onClick: () => save(saveButton, status, isFromFlight) });
    content.replaceChildren(form.root, h('div', { class: 'card button-row save-bar' },
        status, saveButton,
        button('Cancel', {
            onClick: async () => {
                if ((isDraft || form.isChanged()) && !await confirmDialog({ title: 'Discard your changes?', text: 'This aircraft is not saved yet.', confirm: 'Discard', cancel: 'Keep editing', danger: true })) return;
                clearAircraftDraft();
                if (isFromFlight) backToFlight();
                else showList();
            }
        }),
        button('Delete', {
            className: 'danger', onClick: async () => {
                if (!await confirmDialog({ title: `Delete ${aircraft.registration || 'this aircraft'}?`, text: 'Flights and logbook entries stay.', confirm: 'Delete', danger: true })) return;
                await storage.remove('aircraft', aircraft.id);
                clearAircraftDraft();
                showList();
            }
        })));
    window.scrollTo(0, 0);
}

const backToFlight = () => window.location.replace('../../');

async function save(saveButton, status, isFromFlight) {
    const { record, message } = form.check();
    status.textContent = message || '';
    if (!record) return;
    saveButton.disabled = true;
    try {
        await storage.put('aircraft', record);
        clearAircraftDraft();
        if (isFromFlight) localStorage.setItem('flighttrack_last_aircraft', record.id);
        if (isFromFlight) return backToFlight();
        toast(`${record.registration} saved`);
        await showList();
        window.scrollTo(0, 0);
    } catch (err) {
        console.error(err);
        status.textContent = 'Not saved, the storage of this device did not respond. Try again.';
    }
    saveButton.disabled = false;
}
