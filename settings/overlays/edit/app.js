import { StorageManager } from './../../../storageManager.js';
import {
    fitChart, fitSwissChart, fromMercator, getGridCorners, getManualCorners, toMercator
} from './../../../chartGeometry.js';
import { detectSwissChart } from './chartDetection.js';

const storage = new StorageManager();
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const urlParams = new URLSearchParams(window.location.search);
const targetConfigId = urlParams.get('configId') || `cfg-${Date.now()}`;
let targetPdfName = urlParams.get('pdf');

const SOURCE_ID = 'overlay-preview-source';
const LAYER_ID = 'overlay-preview-layer';
const CHART_ID = 'chart-page';
const RENDER_SIZE = 2500; // Longer page side in pixels, sharp enough to hit landmarks exactly
const CHART_PANE_SIZE = 0.01; // Longer page side in the chart pane, in Mercator units

// Placement state
let mode = 'match'; // 'auto': from the printed coordinates, 'match': from landmarks, 'manual': from map center and sliders
let swissChart = null; // Printed scale and position, see chartDetection.js
let hasSavedPlacement = false; // Keep the mode of a saved overlay instead of choosing the best one
let placement = null; // Manual values { center, scale, orientation }, null until the chart is placed
let points = []; // Matched landmarks: { page: [x, y], map: [lng, lat] }, the last one may miss one side
let pageAspectRatio = 1; // Page width / height
let pageLoaded = false;
let markers = [];

const $ = (id) => document.getElementById(id);
const pdfSelector = $('pdf-selector');
const sliderScale = $('slider-scale');
const sliderRotate = $('slider-rotate');

const mapOptions = { dragRotate: false, touchPitch: false, pitchWithRotate: false };
const map = new maplibregl.Map({
    ...mapOptions,
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/bright',
    center: [8.541, 47.374], // Zurich
    zoom: 8,
    maxTileCacheSize: 50
});
// The chart pane is a second map showing only the page. That gives it the same pan and pinch zoom.
const chart = new maplibregl.Map({
    ...mapOptions,
    container: 'chart',
    style: { version: 8, sources: {}, layers: [] },
    center: [0, 0],
    zoom: 6,
    attributionControl: false,
    renderWorldCopies: false
});
for (const m of [map, chart]) m.touchZoomRotate.disableRotation();

const loaded = (m) => new Promise(resolve => m.once('load', resolve));

Promise.all([storage.init(), loaded(map), loaded(chart)]).then(async () => {
    const config = urlParams.get('configId') && await storage.getChartConfig(targetConfigId);
    if (config) {
        targetPdfName = config.pdf_name;
        placement = { center: config.center, scale: config.scale, orientation: config.orientation };
        points = config.points || [];
        mode = points.length ? 'match' : config.grid ? 'auto' : 'manual';
        hasSavedPlacement = true;
    }

    map.on('click', (e) => addLandmark('map', [e.lngLat.lng, e.lngLat.lat]));
    chart.on('click', (e) => addLandmark('page', toPage(e.lngLat)));
    map.on('move', () => {
        if (mode !== 'manual' || !pageLoaded) return;
        placement.center = map.getCenter().toArray();
        drawOverlay();
    });

    await populatePdfSelectorDropdown();
    if (targetPdfName) {
        $('pdf-dropdown-container').classList.add('hidden');
        await loadChart();
    } else {
        $('target-pdf-display').textContent = 'Awaiting document selection...';
        update();
    }
}).catch((err) => {
    console.error(err);
    alert('The overlay editor could not be started.');
});

async function populatePdfSelectorDropdown() {
    for (const name of await storage.getAllPDFNames()) {
        pdfSelector.add(new Option(name, name, false, name === targetPdfName));
    }
    pdfSelector.addEventListener('change', () => {
        targetPdfName = pdfSelector.value;
        points = [];
        placement = null;
        hasSavedPlacement = false;
        loadChart();
    });
}

/**
 * Renders page 1 and shows it in the chart pane and, once placed, on the map
 */
async function loadChart() {
    const name = targetPdfName;
    pageLoaded = false;
    swissChart = null;
    for (const [m, id] of [[map, LAYER_ID], [chart, CHART_ID]]) if (m.getLayer(id)) m.removeLayer(id);
    for (const [m, id] of [[map, SOURCE_ID], [chart, CHART_ID]]) if (m.getSource(id)) m.removeSource(id);
    $('target-pdf-display').textContent = name ? `Document: ${name}` : 'Awaiting document selection...';
    update();
    if (!name) return;

    try {
        const blob = await storage.getPDF(name);
        if (!blob) throw new Error(`"${name}" is not in the local storage.`);
        const pdf = await pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
        const page = await pdf.getPage(1);
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: RENDER_SIZE / Math.max(size.width, size.height) });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        const detected = await detectSwissChart(page).catch((err) => {
            console.warn('Could not read the printed coordinates:', err);
            return null;
        });
        if (name !== targetPdfName) return; // Another chart was chosen in the meantime

        const url = canvas.toDataURL('image/png');
        // Must match the main map, which also uses the unrounded page size
        pageAspectRatio = size.width / size.height;

        const pageCorners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(fromPage);
        chart.addSource(CHART_ID, { type: 'image', url, coordinates: pageCorners });
        chart.addLayer({ id: CHART_ID, type: 'raster', source: CHART_ID, paint: { 'raster-fade-duration': 0 } });
        chart.fitBounds([pageCorners[3], pageCorners[1]], { padding: 10, animate: false });

        map.addSource(SOURCE_ID, { type: 'image', url, coordinates: pageCorners });
        map.addLayer({
            id: LAYER_ID,
            type: 'raster',
            source: SOURCE_ID,
            layout: { visibility: 'none' },
            paint: { 'raster-opacity': 0.5 }
        });
        swissChart = detected;
        if (!swissChart?.grid && mode === 'auto') mode = 'match';
        if (!hasSavedPlacement) mode = swissChart?.grid ? 'auto' : 'match';
        pageLoaded = true;
        showPlacement();
        update();
    } catch (err) {
        console.error(err);
        alert(`Could not open "${name}".`);
    }
}

// Chart pane position <-> fraction of the page
function pageUnit() {
    const height = CHART_PANE_SIZE / Math.max(1, pageAspectRatio);
    return [height * pageAspectRatio, height];
}

function fromPage([x, y]) {
    const [width, height] = pageUnit();
    return fromMercator([0.5 + (x - 0.5) * width, 0.5 + (y - 0.5) * height]);
}

function toPage({ lng, lat }) {
    const [width, height] = pageUnit();
    const [x, y] = toMercator([lng, lat]);
    return [(x - 0.5) / width + 0.5, (y - 0.5) / height + 0.5];
}

const isComplete = (point) => Boolean(point.page && point.map);

function getFit() {
    const complete = points.filter(isComplete);
    // With a known size one landmark is enough. More landmarks only use the size if the printed
    // coordinates confirm it, otherwise they are the better source.
    if (swissChart && (swissChart.verified || complete.length === 1)) return fitSwissChart(complete, swissChart.size);
    return fitChart(complete, pageAspectRatio);
}

function getCorners() {
    if (mode === 'auto') return swissChart?.grid && getGridCorners(swissChart.grid);
    if (mode === 'match') return getFit()?.corners;
    return placement && getManualCorners(placement, pageAspectRatio);
}

// Center, scale and orientation that come closest to the given corners
function toManual(corners) {
    const page = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const { center, scale, orientation } = fitChart(corners.map((map, i) => ({ page: page[i], map })), pageAspectRatio);
    return { center, scale, orientation };
}

/**
 * Adds one side of a landmark. Chart and map can be tapped in any order,
 * and tapping the same side again corrects it until the other side is set.
 */
function addLandmark(side, position) {
    if (mode !== 'match' || !pageLoaded) return;
    if (side === 'page' && position.some(v => v < 0 || v > 1)) return; // Next to the page
    if (!points.length || isComplete(points.at(-1))) points.push({});
    points.at(-1)[side] = position;
    update();
}

/**
 * Brings the whole UI in line with the current state
 */
function update() {
    const isManual = mode === 'manual';
    for (const name of ['auto', 'match', 'manual']) {
        $(`mode-${name}`).classList.toggle('active', mode === name);
        $(`${name}-controls`).classList.toggle('hidden', mode !== name);
    }
    $('mode-auto').classList.toggle('hidden', !swissChart?.grid);
    if ($('chart').classList.toggle('hidden', isManual) !== update.wasManual) {
        update.wasManual = isManual;
        map.resize();
        chart.resize();
    }
    drawMarkers();
    drawOverlay();
}

function drawMarkers() {
    markers.forEach(marker => marker.remove());
    markers = [];
    if (mode !== 'match' || !pageLoaded) return;

    points.forEach((point, i) => {
        for (const [side, target] of [['page', chart], ['map', map]]) {
            if (!point[side]) continue;
            const element = document.createElement('div');
            element.className = isComplete(point) ? 'landmark' : 'landmark pending';
            element.innerHTML = `<span>${i + 1}</span>`;
            element.addEventListener('click', (e) => e.stopPropagation()); // Not a new landmark
            const marker = new maplibregl.Marker({ element, draggable: true })
                .setLngLat(side === 'page' ? fromPage(point.page) : point.map)
                .addTo(target);
            marker.on('drag', () => {
                const position = marker.getLngLat();
                point[side] = side === 'page' ? toPage(position).map(v => Math.min(1, Math.max(0, v))) : position.toArray();
                drawOverlay();
            });
            marker.on('dragend', update);
            markers.push(marker);
        }
    });
}

function drawOverlay() {
    const fit = getFit();
    if (pageLoaded) {
        const corners = getCorners();
        // Keep the manual values in step, so switching to "By hand" continues from here
        if (mode !== 'manual' && corners) placement = toManual(corners);
        if (corners) map.getSource(SOURCE_ID).setCoordinates(corners);
        map.setLayoutProperty(LAYER_ID, 'visibility', corners ? 'visible' : 'none');
    }

    if (placement) {
        sliderScale.value = placement.scale;
        sliderRotate.value = placement.orientation;
        $('val-scale').textContent = placement.scale.toFixed(4);
        $('val-rotate').textContent = `${placement.orientation.toFixed(1)}°`;
    }
    $('match-status').textContent = describeMatch(fit);
    if (swissChart) {
        $('auto-status').textContent = `Placed by the Swiss grid reference printed on the chart (1:${swissChart.scale}). ` +
            'Check that the runway lies on the runway of the map, then save.';
    }
    $('undo-point-btn').disabled = $('clear-points-btn').disabled = !points.length;
    $('save-config-btn').disabled = !pageLoaded || (mode === 'match' && !fit);
}

function describeMatch(fit) {
    if (!pageLoaded) return targetPdfName ? 'Loading chart...' : 'Choose a chart first.';

    const pending = points.length && !isComplete(points.at(-1)) ? points.at(-1) : null;
    if (pending) return `Now tap landmark ${points.length} on the ${pending.page ? 'map' : 'chart'}.`;
    if (!points.length && swissChart) {
        return 'Tap the end of the runway on the chart, then the same end on the map. The rest is calculated from the scale.';
    }
    if (!points.length) {
        return 'Tap a landmark on the chart, then the same spot on the map. Good landmarks are runway ends, ' +
            'river bends and road crossings. Choose them far apart and zoom in first.';
    }
    if (points.length === 1 && fit) {
        return `Chart placed with one landmark and the printed scale (Swiss grid, 1:${swissChart.scale}). Add more to check it.`;
    }
    if (points.length === 1) return 'Landmark 1 set. Add a second one, far away from the first.';
    if (!fit) return 'These landmarks are too close together. Add one further away.';
    if (points.length === 2 && !fit.grid) return 'Chart placed. Add a third landmark to check the accuracy.';

    const worst = Math.max(...fit.errors);
    const average = fit.errors.reduce((sum, e) => sum + e, 0) / fit.errors.length;
    return `${points.length} landmarks, off by ${Math.round(average)} m on average. ` +
        `Landmark ${fit.errors.indexOf(worst) + 1} is the worst with ${Math.round(worst)} m. Drag a landmark to correct it.`;
}

function showPlacement() {
    if (mode === 'manual') {
        placement ||= { center: map.getCenter().toArray(), scale: 0.05, orientation: 0 };
        map.jumpTo({ center: placement.center });
    }
    const corners = getCorners();
    if (!corners) return;
    const bounds = new maplibregl.LngLatBounds();
    corners.forEach(corner => bounds.extend(corner));
    const center = mode === 'manual' && placement.center;
    map.fitBounds(bounds, { padding: 20, animate: false });
    // The chart follows the map center and the fitted view is centered slightly differently
    if (center) map.jumpTo({ center });
}

function setMode(newMode) {
    mode = newMode;
    if (mode === 'manual' && pageLoaded) {
        // The chart follows the map center, so center the map on it first
        placement ||= { center: map.getCenter().toArray(), scale: 0.05, orientation: 0 };
        map.jumpTo({ center: placement.center });
    }
    update();
}

$('mode-auto').addEventListener('click', () => setMode('auto'));
$('mode-match').addEventListener('click', () => setMode('match'));
$('mode-manual').addEventListener('click', () => setMode('manual'));
$('undo-point-btn').addEventListener('click', () => { points.pop(); update(); });
$('clear-points-btn').addEventListener('click', () => { points = []; update(); });
sliderScale.addEventListener('input', () => {
    if (!placement) return;
    placement.scale = parseFloat(sliderScale.value);
    drawOverlay();
});
sliderRotate.addEventListener('input', () => {
    if (!placement) return;
    placement.orientation = parseFloat(sliderRotate.value);
    drawOverlay();
});

$('save-config-btn').addEventListener('click', async () => {
    const record = { configId: targetConfigId, pdf_name: targetPdfName, ...placement };
    if (mode === 'match') record.points = points.filter(isComplete);
    const grid = mode === 'auto' ? swissChart.grid : mode === 'match' && getFit().grid;
    if (grid) record.grid = grid;
    try {
        await storage.saveChartConfig(record);
        window.location.href = '../';
    } catch (err) {
        console.error(err);
        alert('The overlay could not be saved.');
    }
});
