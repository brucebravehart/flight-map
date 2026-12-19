// Version, updates and credits

import { confirmDialog } from './../../ui.js';

const updateButton = document.getElementById('update-btn');
const updateStatus = document.getElementById('update-status');
const container = navigator.serviceWorker; // Missing in some private windows
let version = '';

const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), ms))
]);

// Without a click something is running
function show(message, { canClick = true } = {}) {
    document.getElementById('update-progress').hidden = canClick;
    updateStatus.textContent = message;
    updateButton.disabled = !canClick;
}

function getVersion() {
    return withTimeout(new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (event) => resolve(event.data.version);
        container.controller.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    }), 3000);
}

function showUpdateReady() {
    show('An update is ready. Install it on the ground; the app restarts.');
    updateButton.textContent = 'Install update';
    updateButton.classList.add('primary');
}

// Resolves once a downloading update is ready, or has failed
function waitForInstall(worker) {
    return new Promise((resolve, reject) => {
        worker.addEventListener('statechange', () => {
            if (worker.state === 'installed') resolve();
            if (worker.state === 'redundant') reject(new Error('The update could not be installed'));
        });
    });
}

async function checkForUpdate(registration) {
    show('Checking for an update…', { canClick: false });
    try {
        await withTimeout(registration.update(), 10000);
        if (registration.installing) {
            show('Downloading the update…', { canClick: false });
            await withTimeout(waitForInstall(registration.installing), 60000);
        }
        if (registration.waiting) showUpdateReady();
        else show(`${version}. This is the latest version.`);
    } catch (err) {
        console.error('Update check failed:', err);
        show(`${version}. Could not check for an update. Are you online?`);
    }
}

async function installUpdate(registration) {
    const confirmed = await confirmDialog({
        title: 'Install the update?',
        text: 'The app restarts and the map is gone for a moment. Do not do this in flight.',
        confirm: 'Install'
    });
    if (!confirmed) return;
    show('Installing…', { canClick: false });
    container.addEventListener('controllerchange', () => location.reload(), { once: true });
    registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
}

const registration = await container?.getRegistration();
if (!registration || !container.controller) {
    updateButton.hidden = true;
    updateStatus.textContent = 'Updates are not available in this browser.';
} else {
    version = await getVersion().then(number => `Version ${number}`, () => 'Version unknown');
    if (registration.waiting) showUpdateReady();
    else show(version);
    updateButton.addEventListener('click', () => {
        if (registration.waiting) installUpdate(registration);
        else checkForUpdate(registration);
    });
}
