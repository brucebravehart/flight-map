import { imageToPdf } from '../../pdf.js';
import { StorageManager } from '../../storageManager.js';
import { button, chartTitle, confirmDialog, toast } from '../../ui.js';

const EDITOR = './../overlays/edit/';
const $ = (id) => document.getElementById(id);
const storage = new StorageManager();

$('btn-add').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', addChart);

try {
    await storage.init();
    await renderCharts();
} catch (err) {
    console.error(err);
    showNote('The charts could not be loaded. Close the app and open it again.');
    $('btn-add').disabled = true;
}

function showNote(message) {
    $('empty-note').hidden = !message;
    $('empty-note').textContent = message;
}

async function renderCharts() {
    const items = [];
    for (const name of await storage.getAllPDFNames()) {
        const [blob, placements] = await Promise.all([storage.getPDF(name), storage.getConfigsForPDF(name)]);
        items.push(createItem(name, blob.size, placements));
    }
    showNote(items.length ? '' : 'No charts yet. Add a PDF to place it on the map.');
    $('chart-list').replaceChildren(...items);
}

function createItem(name, size, placements) {
    const title = document.createElement('h2');
    title.textContent = chartTitle(name);
    const status = document.createElement('p');
    status.className = 'secondary-text';
    status.textContent = `${placements.length ? 'On map' : 'Not placed yet'} · ${(size / 1e6).toFixed(1)} MB`;
    const info = document.createElement('div');
    info.className = 'chart-info';
    info.append(title, status);

    const actions = document.createElement('div');
    actions.className = 'button-row';
    if (!placements.length) {
        actions.append(button('Place on map', { onClick: () => openEditor({ pdf: name }) }));
    }
    // Normally one. Charts placed several times with an earlier version keep all their positions.
    placements.forEach(({ configId }, i) => {
        const number = placements.length > 1 ? ` ${i + 1}` : '';
        actions.append(
            button(`Adjust position${number}`, { onClick: () => openEditor({ configId }) }),
            button(`Remove from map${number}`, { className: 'quiet', onClick: () => removePlacement(name, configId) })
        );
    });
    actions.append(button(`Delete ${chartTitle(name)}`, {
        className: 'danger', iconName: 'trash', iconOnly: true, onClick: () => deleteChart(name)
    }));

    const item = document.createElement('li');
    item.className = 'card';
    item.append(info, actions);
    return item;
}

function openEditor(params) {
    window.location.href = `${EDITOR}?${new URLSearchParams(params)}`;
}

async function addChart() {
    let file = $('file-input').files[0];
    $('file-input').value = '';
    if (!file) return;
    const isPhoto = file.type.startsWith('image/');
    if (!isPhoto && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
        toast('Choose a PDF or a photo.', { type: 'error' });
        return;
    }
    $('btn-add').disabled = true;
    if (isPhoto) {
        try {
            // A photo becomes a PDF with one page, from there on it is a chart like the others
            file = new File([await imageToPdf(file)], `${file.name.replace(/\.\w+$/, '')}.pdf`, { type: 'application/pdf' });
        } catch (err) {
            console.error(err);
            toast('This photo could not be read.', { type: 'error' });
            $('btn-add').disabled = false;
            return;
        }
    }
    toast(`Saving ${chartTitle(file.name)}…`);
    try {
        await storage.savePDF(file.name, file);
        // A newer issue of a chart that is already placed keeps its position, which may need adjusting
        const [placement] = await storage.getConfigsForPDF(file.name);
        openEditor(placement ? { configId: placement.configId } : { pdf: file.name });
    } catch (err) {
        console.error(err);
        toast('The chart could not be saved. Check the free storage and try again.', { type: 'error' });
    }
    $('btn-add').disabled = false;
}

async function removePlacement(name, configId) {
    try {
        const placement = await storage.getChartConfig(configId);
        await storage.deleteChartConfig(configId);
        await renderCharts();
        toast(`${chartTitle(name)} removed from the map`, {
            duration: 6000,
            action: {
                label: 'Undo',
                onClick: async () => {
                    await storage.saveChartConfig(placement);
                    await renderCharts();
                }
            }
        });
    } catch (err) {
        console.error(err);
        toast('The chart could not be removed from the map.', { type: 'error' });
    }
}

async function deleteChart(name) {
    const title = chartTitle(name);
    const confirmed = await confirmDialog({
        title: `Delete ${title}?`,
        text: 'It will also be removed from the map.',
        confirm: 'Delete',
        danger: true
    });
    if (!confirmed) return;
    try {
        await storage.deletePDF(name);
        await renderCharts();
        toast(`${title} deleted`);
    } catch (err) {
        console.error(err);
        toast('The chart could not be deleted.', { type: 'error' });
    }
}
