import { StorageManager } from './../storageManager.js';
import { chartTitle, toast } from './../ui.js';

const $ = (id) => document.getElementById(id);
const storage = new StorageManager();
const storageReady = storage.init();
storageReady.catch(err => console.error(err)); // Reported when a chart is added
const addedCharts = [];

$('btn-location').addEventListener('click', () => {
    const show = (message, style) => {
        $('location-status').textContent = message;
        $('location-status').className = style;
    };
    if (!('geolocation' in navigator)) {
        show('This device has no location service. You can still use the map.', 'error-text');
        return;
    }
    $('btn-location').disabled = true;
    show('Waiting for GPS…', 'secondary-text');
    navigator.geolocation.getCurrentPosition(
        () => {
            $('btn-location').hidden = true;
            show('Location is on', 'ok-text');
        },
        (error) => {
            $('btn-location').disabled = false;
            if (error.code === 1) {
                show('Location is off. Allow it in your device settings to see your position. You can still use the map.', 'error-text');
            } else {
                show('No GPS signal yet. The map keeps searching for it.', 'secondary-text');
            }
        },
        { enableHighAccuracy: true, timeout: 15000 }
    );
});

$('btn-charts').addEventListener('click', () => $('chart-input').click());
$('chart-input').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    $('btn-charts').disabled = $('btn-finish').disabled = true;
    for (const file of files) {
        try {
            await storageReady;
            await storage.savePDF(file.name, file);
            if (addedCharts.includes(file.name)) continue;
            addedCharts.push(file.name);
            const item = document.createElement('li');
            item.textContent = chartTitle(file.name);
            $('chart-list').append(item);
        } catch (err) {
            console.error(err);
            toast('The chart could not be saved. Check the free storage and try again.', { type: 'error' });
        }
    }
    e.target.value = '';
    $('btn-charts').disabled = $('btn-finish').disabled = false;
    $('btn-finish').textContent = addedCharts.length ? 'Place chart on map' : 'Open map';
});

$('btn-finish').addEventListener('click', () => {
    localStorage.setItem('flighttrack_setup_complete', 'true');
    window.location.replace(addedCharts.length
        ? `./../settings/overlays/edit/?pdf=${encodeURIComponent(addedCharts[0])}`
        : './../');
});
