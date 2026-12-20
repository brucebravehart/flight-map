import { StorageManager } from '../../storageManager.js';
import { button, chartTitle, confirmDialog, createProgressBar, h, placementTitle, toast } from '../../ui.js';
import { addChartFiles, startAligning, startReview, takeMessage } from '../overlays/queue.js';

const EDITOR = './../overlays/edit/';
const $ = (id) => document.getElementById(id);
const storage = new StorageManager();

$('btn-add').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', addCharts);

try {
    await storage.init();
    await renderCharts();
    const message = takeMessage();
    if (message) toast(message.text, { type: message.isProblem ? 'error' : 'info', duration: 8000 });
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
    const unchecked = [];
    const incomplete = []; // Added with an earlier version, which only used the first page
    const pages = new Map((await storage.getAll('chart_facts')).map(f => [f.id, f.pages]));
    for (const name of await storage.getAllPDFNames()) {
        const [blob, placements] = await Promise.all([storage.getPDF(name), storage.getConfigsForPDF(name)]);
        items.push(createItem(name, blob.size, placements));
        unchecked.push(...placements.filter(p => p.needsReview));
        if (pages.get(name) > 1 && placements.length && !placements.some(p => p.hasAllPages || p.needsReview)) incomplete.push(name);
    }
    showNote(items.length ? '' : 'No charts yet. Add PDFs or photos of your charts.');
    $('chart-list').replaceChildren(...items);
    $('review-note').hidden = !unchecked.length;
    $('review-note').replaceChildren(
        h('p', {}, unchecked.length === 1 ? '1 chart still has to be checked. Until then it is not used in flight.' : `${unchecked.length} charts still have to be checked. Until then they are not used in flight.`),
        button(unchecked.length === 1 ? 'Check it now' : 'Check them now', { className: 'primary', onClick: () => startReview(unchecked) }));
    $('pages-note').hidden = !incomplete.length;
    $('pages-note').replaceChildren(
        h('p', {}, incomplete.length === 1 ? `${chartTitle(incomplete[0])} has more pages. Plans on them, for example of the parking areas, can be placed on the map too.`
            : `${incomplete.length} of your charts have more pages. Plans on them, for example of the parking areas, can be placed on the map too.`),
        button('Find more pages', { className: unchecked.length ? '' : 'primary', onClick: () => startAligning(incomplete, 'charts', [], true) }));
}

function createItem(name, size, placements) {
    const title = document.createElement('h2');
    title.textContent = chartTitle(name);
    const status = document.createElement('p');
    const airports = [...new Set(placements.map(p => p.airport).filter(Boolean))];
    const isUnchecked = placements.some(p => p.needsReview);
    status.className = isUnchecked || !placements.length ? 'warn-text' : 'secondary-text';
    status.textContent = `${isUnchecked ? 'Not checked yet' : placements.length ? 'Ready' : 'Not aligned yet'} · ${airports.length ? `${airports.join(', ')} · ` : ''}${(size / 1e6).toFixed(1)} MB`;
    const info = document.createElement('div');
    info.className = 'chart-info';
    info.append(title, status);

    const actions = document.createElement('div');
    actions.className = 'button-row';
    if (!placements.length) {
        actions.append(button('Align', { onClick: () => startAligning([name]) }));
    }
    // Normally one. Charts placed several times with an earlier version keep all their positions.
    placements.sort((a, b) => (a.page || 1) - (b.page || 1));
    placements.forEach((placement, i) => {
        const { configId, page = 1, part, clip } = placement;
        const isPage = placements.filter(p => (p.page || 1) === page && p.part === part).length === 1;
        const number = placements.length < 2 ? '' : isPage ? ` ${[`page ${page}`, clip && part].filter(Boolean).join(' ')}` : ` ${i + 1}`;
        actions.append(
            button(placement.needsReview ? `Check${number}` : `Adjust position${number}`, { onClick: () => (placement.needsReview ? startReview([placement]) : openEditor(configId)) }),
            button(`Remove position${number}`, { className: 'quiet', onClick: () => removePlacement(name, configId) })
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

function openEditor(configId) {
    window.location.href = `${EDITOR}?${new URLSearchParams({ configId })}`;
}

async function addCharts() {
    const files = [...$('file-input').files];
    $('file-input').value = '';
    if (!files.length) return;
    $('btn-add').disabled = true;
    const bar = createProgressBar(0);
    const text = h('span');
    $('empty-note').replaceChildren(text, bar);
    $('empty-note').hidden = false;
    const { names, problems } = await addChartFiles(storage, files, (number, count, title) => {
        text.textContent = `Saving ${title} (${number} of ${count})`;
        bar.set(Math.round(((number - 1) / count) * 100));
    });
    // The problems are shown at the end, the other charts shouldn't wait for them
    if (names.length) return startAligning(names, 'charts', problems);
    $('btn-add').disabled = false;
    await renderCharts();
    toast(problems.join(' '), { type: 'error' });
}

async function removePlacement(name, configId) {
    try {
        const placement = await storage.getChartConfig(configId);
        await storage.deleteChartConfig(configId);
        await renderCharts();
        toast(`The position of ${placementTitle(placement)} is removed`, {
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
        toast('The position could not be removed.', { type: 'error' });
    }
}

async function deleteChart(name) {
    const title = chartTitle(name);
    const confirmed = await confirmDialog({
        title: `Delete ${title}?`,
        text: 'It is then also missing in your flights.',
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
