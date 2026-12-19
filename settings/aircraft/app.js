import { createAircraftPicture } from '../../aircraftPicture.js';
import { StorageManager } from '../../storageManager.js';
import { button, confirmDialog, h, toast } from '../../ui.js';
import { createAircraft, createAircraftForm } from './form.js';

const storage = new StorageManager();
const content = document.getElementById('content');
let form = null;

try {
    await storage.init();
    // From a flight that misses something: straight to this aircraft, and back to the flight after saving
    const wanted = new URLSearchParams(window.location.search).get('id');
    const aircraft = wanted && await storage.get('aircraft', wanted);
    if (aircraft) openForm(aircraft, true);
    else await showList();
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

function openForm(aircraft, isFromFlight = false) {
    form = createAircraftForm(aircraft);
    const status = h('p', { class: 'error-text', role: 'alert' });
    const saveButton = button('Save', { className: 'primary', onClick: () => save(saveButton, status, isFromFlight) });
    content.replaceChildren(form.root, h('div', { class: 'card button-row save-bar' },
        status, saveButton,
        button('Cancel', { onClick: () => (isFromFlight ? backToFlight() : showList()) }),
        button('Delete', {
            className: 'danger', onClick: async () => {
                if (!await confirmDialog({ title: `Delete ${aircraft.registration || 'this aircraft'}?`, text: 'Flights and logbook entries stay.', confirm: 'Delete', danger: true })) return;
                await storage.remove('aircraft', aircraft.id);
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
