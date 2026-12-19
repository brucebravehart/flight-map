import { StorageManager } from './../../../storageManager.js';
import {
    fitChart, fitScaledChart, fitSwissChart, fromMercator, getGridCorners, getManualCorners, toMercator
} from './../../../chartGeometry.js';
import { matchRunway, mergeRunways, readChart } from './chartDetection.js';
import { finishQueue, getQueue, leaveMessage, saveQueue } from './../queue.js';
import { button, chartTitle, h, parseNumber, perFrame, setFieldError, toast } from './../../../ui.js';

const storage = new StorageManager();
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const urlParams = new URLSearchParams(window.location.search);
// With ?review: several charts are aligned, then one after the other is checked. Otherwise one placement is changed.
const queue = urlParams.has('review') ? getQueue() : null;
let targetConfigId = urlParams.get('configId');
let targetPdfName = null;

const CHARTS_PAGE = '../../documents/';
const SOURCE_ID = 'overlay-preview-source';
const LAYER_ID = 'overlay-preview-layer';
const CHART_ID = 'chart-page';
const RENDER_SIZE = 2500; // Longer page side in pixels, sharp enough to hit landmarks exactly
const CHART_PANE_SIZE = 0.01; // Longer page side in the chart pane, in Mercator units
const RUNWAY_ZOOM = 14; // The runway fills the pane, and the map tiles contain all of it
const SURROUNDINGS_ZOOM = 11.5; // About what an approach chart shows
const MAP_SOURCE = 'openmaptiles';
const AERIAL_ID = 'aerial';
const AERIAL = {
    type: 'raster', tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg'],
    tileSize: 256, maxzoom: 19, bounds: [5.8, 45.7, 10.6, 47.95]
};

// Placement state
let mode = 'match'; // 'auto': from what is printed on the chart, 'match': from landmarks, 'manual': from map center and sliders
let swissChart = null; // Printed scale and position, see chartDetection.js
let runwayPoints = null; // Both ends of the runway on an airfield sheet, as landmarks
let hasSavedPlacement = false; // Keep the mode of a saved overlay instead of choosing the best one
let placement = null; // Manual values { center, scale, orientation }, null until the chart is placed
let points = []; // Matched landmarks: { page: [x, y], map: [lng, lat] }, the last one may miss one side
let paperScale = null; // 50000 for 1:50 000, entered by the pilot. Then one landmark is enough.
let paperSize = null; // Width and height of the page in meters
let pageAspectRatio = 1; // Page width / height
let pageLoaded = false;
let airfield = null; // [lng, lat] for a closer look
let isClose = false;
let wholeZoom = 0; // Where the whole chart is in view
let markers = [];
let isAerial = false;
let side = 'map'; // The side shown on phones: 'chart' or 'map'

const $ = (id) => document.getElementById(id);
const sliderScale = $('slider-scale');
const sliderRotate = $('slider-rotate');

const mapOptions = {
    dragRotate: false, touchPitch: false, pitchWithRotate: false,
    fadeDuration: 0, pixelRatio: Math.min(window.devicePixelRatio, 2), clickTolerance: 10
};
const drawOverlaySoon = perFrame(() => drawOverlay());
const map = new maplibregl.Map({
    ...mapOptions,
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/bright',
    center: [8.541, 47.374], // Zurich
    zoom: 8,
    maxTileCacheSize: 50,
    attributionControl: false // The credits are in the settings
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

const hints = { chart: h('div', { class: 'pane-hint', hidden: true }), map: h('div', { class: 'pane-hint', hidden: true }) };
const aerialButton = button('Aerial photo', { className: 'aerial-btn' });
aerialButton.setAttribute('aria-pressed', 'false');
$('chart').append(hints.chart);
$('map').append(hints.map, aerialButton);

// 'load' would wait for the tiles, which may never come without a connection
const loaded = (m) => new Promise((resolve, reject) => {
    m.once('style.load', resolve);
    // Before that only the style itself can fail. Afterwards it makes no difference anymore.
    m.once('error', ({ error }) => reject(Object.assign(new Error(`Map: ${error?.message}`), { userMessage: 'The map could not be loaded. Check your connection.' })));
});

Promise.all([storage.init(), loaded(map), loaded(chart)]).then(async () => {
    if (queue) {
        if (!queue.items) await alignAll();
        const item = queue.items[queue.index];
        if (!item) return finishQueue(queue);
        ({ name: targetPdfName, configId: targetConfigId } = item);
        showReview();
    }
    const config = targetConfigId && await storage.getChartConfig(targetConfigId);
    if (config?.needsReview === 'aligned') {
        targetPdfName = config.pdf_name;
        runwayPoints = config.points || null;
    } else if (config) {
        targetPdfName = config.pdf_name;
        placement = { center: config.center, scale: config.scale, orientation: config.orientation };
        points = config.points || [];
        paperScale = config.paperScale || null;
        $('paper-scale').value = paperScale || '';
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

    targetConfigId ||= createId();
    if (!targetPdfName) {
        window.location.replace(CHARTS_PAGE); // Nothing to align
        return;
    }
    $('chart-title').textContent = `${queue ? 'Check' : 'Align'} ${chartTitle(targetPdfName)}`;
    await loadChart();
}).catch((err) => {
    console.error(err);
    $('load-status').hidden = false;
    $('load-status').replaceChildren(h('p', {}, err.userMessage || 'The chart could not be loaded.'), button('Try again', { onClick: () => window.location.reload() }));
});

const createId = () => `cfg-${Date.now()}-${Math.round(Math.random() * 1e6)}`; // Several charts in the same moment

async function openPage(name) {
    const blob = await storage.getPDF(name);
    if (!blob) throw new Error(`"${name}" is not stored on this device`);
    const pdf = await pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
    return { pdf, page: await pdf.getPage(1) };
}

const readPage = (page) => readChart(page).catch((err) => {
    console.warn('Could not read the chart:', err);
    return { idents: [], position: null, swiss: null, runway: null };
});

// --- Several charts ---

/**
 * Aligns all new charts. The result is stored, so nothing is lost if the check is finished later.
 */
async function alignAll() {
    mode = 'auto'; // The map gets all the space
    update();
    $('chart-title').textContent = 'Aligning your charts';
    $('save-config-btn').hidden = aerialButton.hidden = true;
    $('review-note').hidden = false;
    $('review-note').className = 'secondary-text';
    $('review-note').textContent = 'After this you only have to check the result.';
    $('load-bar').className = 'progress-bar';
    const aligned = [];
    const others = [];
    for (const [i, name] of queue.names.entries()) {
        $('load-text').textContent = queue.names.length > 1 ? `${chartTitle(name)} (${i + 1} of ${queue.names.length})` : chartTitle(name);
        $('load-bar').firstElementChild.style.width = `${(i / queue.names.length) * 100}%`;
        try {
            const { isAligned, items } = await alignChart(name);
            (isAligned ? aligned : others).push(...items);
        } catch (err) {
            console.error(err);
            queue.problems.push(`${chartTitle(name)} could not be read.`);
            // Nothing can be done with a damaged file
            if (err.name === 'InvalidPDFException' && !(await storage.getConfigsForPDF(name)).length) await storage.deletePDF(name);
        }
    }
    queue.items = [...aligned, ...others]; // Those that need work come last
    saveQueue(queue);
    $('load-text').textContent = 'Loading chart…';
    $('load-bar').className = 'progress-bar unknown';
    $('load-bar').firstElementChild.style.width = '';
    $('review-note').hidden = true;
    $('review-note').className = 'review-note';
    $('save-config-btn').hidden = aerialButton.hidden = false;
    mode = 'match';
}

async function alignChart(name) {
    const { pdf, page } = await openPage(name);
    const { width, height } = page.getViewport({ scale: 1 });
    const printed = await readPage(page);
    pdf.destroy();
    const grid = printed.swiss?.grid;
    const points = grid ? null : (await findAirfield(printed, name)).points;
    const placed = await storage.getConfigsForPDF(name);
    if (!grid && !points) {
        // A newer issue of a chart that was placed by hand keeps its position, but somebody has to look at it
        for (const config of placed) await storage.saveChartConfig({ ...config, needsReview: config.needsReview || 'kept' });
        return { isAligned: false, items: placed.length ? placed.map(({ configId }) => ({ name, configId })) : [{ name, configId: null }] };
    }
    const corners = grid ? getGridCorners(grid) : fitChart(points, width / height).corners;
    const configId = placed[0]?.configId || createId();
    await storage.saveChartConfig({ configId, pdf_name: name, ...toManual(corners, width / height), ...(grid ? { grid } : { points }), needsReview: 'aligned' });
    // Further positions of the same chart belong to its previous issue
    for (const config of placed.slice(1)) await storage.saveChartConfig({ ...config, needsReview: 'kept' });
    return { isAligned: true, items: [{ name, configId }, ...placed.slice(1).map(c => ({ name, configId: c.configId }))] };
}

function showReview() {
    $('review-head').hidden = false;
    $('review-count').textContent = queue.items.length > 1 ? `Chart ${queue.index + 1} of ${queue.items.length}` : '';
    $('cancel-btn').textContent = 'Skip';
    $('cancel-btn').addEventListener('click', (e) => { e.preventDefault(); goToNext(); });
    $('later-btn').addEventListener('click', () => finishQueue(queue));
}

function goToNext(isSaved = false) {
    queue.index++;
    if (isSaved) queue.saved++;
    saveQueue(queue);
    if (queue.index >= queue.items.length) finishQueue(queue);
    else window.location.reload(); // A fresh start for every chart
}

/**
 * Renders page 1 and shows it in the chart pane and, once placed, on the map
 */
async function loadChart() {
    const { page } = await openPage(targetPdfName);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: RENDER_SIZE / Math.max(size.width, size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const printed = await readPage(page);

    const url = canvas.toDataURL('image/png');
    // Must match the main map, which also uses the unrounded page size
    pageAspectRatio = size.width / size.height;
    paperSize = [size.width, size.height].map(points => (points / 72) * 0.0254);

    const pageCorners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(fromPage);
    chart.addSource(CHART_ID, { type: 'image', url, coordinates: pageCorners });
    chart.addLayer({ id: CHART_ID, type: 'raster', source: CHART_ID, paint: { 'raster-fade-duration': 0 } });

    map.addSource(SOURCE_ID, { type: 'image', url, coordinates: pageCorners });
    map.addLayer({
        id: LAYER_ID,
        type: 'raster',
        source: SOURCE_ID,
        layout: { visibility: 'none' },
        paint: { 'raster-opacity': 0.5, 'raster-fade-duration': 0 }
    });
    map.addSource(AERIAL_ID, AERIAL);
    map.addLayer({ id: AERIAL_ID, type: 'raster', source: AERIAL_ID, layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0 } }, LAYER_ID);
    swissChart = printed.swiss;
    update(); // Gives the panes their final size, before a placement depends on the map center
    const found = await findAirfield(printed, targetPdfName, !runwayPoints && !hasSavedPlacement);
    airfield = found.center;
    runwayPoints ||= found.points;
    if (!canPlaceAlone() && mode === 'auto') mode = 'match';
    if (!hasSavedPlacement) mode = canPlaceAlone() ? 'auto' : 'match';
    side = mode === 'match' ? 'chart' : 'map';
    if (queue && mode !== 'auto') {
        if (!hasSavedPlacement) $('chart-title').textContent = `Align ${chartTitle(targetPdfName)}`;
        $('review-note').hidden = false;
        $('review-note').textContent = hasSavedPlacement ? 'This is a new issue of a chart you already had. It keeps its position: check that it still fits.'
            : 'This chart could not be aligned by itself. Help with landmarks, or skip it for now.';
    }
    update();
    pageLoaded = true;
    showPlacement();
    update();
}

/**
 * Moves the map to where the chart belongs. An airfield sheet is placed with its runway, if that is found on the map.
 * @returns {Promise<{ center: number[]|null, points: object[]|null }>} points: both ends of the runway as landmarks
 */
async function findAirfield({ idents, position, swiss, runway }, name, isRunwayNeeded = true) {
    let field = null;
    for (const ident of [...name.toUpperCase().split(/[^A-Z]+/).filter(part => part.length === 4), ...idents]) {
        field ||= await storage.get('airfields', ident).catch(() => null);
    }
    const center = position || (field && [field.lng, field.lat]);
    if (!center || swiss?.grid) return { center, points: null };
    map.jumpTo({ center, zoom: runway ? RUNWAY_ZOOM : SURROUNDINGS_ZOOM });
    if (!runway || !isRunwayNeeded) return { center, points: null };
    // Without a connection the map stays empty, then the stored airfields have to be enough. They are less accurate.
    await Promise.race([map.once('idle'), new Promise(resolve => setTimeout(resolve, 6000))]);
    const lines = !map.getSource(MAP_SOURCE) ? [] : map.querySourceFeatures(MAP_SOURCE, { sourceLayer: 'aeroway', filter: ['==', ['get', 'class'], 'runway'] })
        .flatMap(({ geometry: { type, coordinates } }) => (type === 'LineString' ? [coordinates] : type === 'MultiLineString' ? coordinates : []));
    const known = (field?.runways || []).map(({ ends }) => ends.map(e => [e.lng, e.lat])).filter(ends => ends.length === 2 && ends.flat().every(Number.isFinite));
    return { center, points: matchRunway(runway, mergeRunways(lines), center) || matchRunway(runway, known, center) };
}

const canPlaceAlone = () => Boolean(swissChart?.grid || runwayPoints);

function getAutoCorners() {
    if (swissChart?.grid) return getGridCorners(swissChart.grid);
    return runwayPoints && fitChart(runwayPoints, pageAspectRatio).corners;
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
    if (paperScale && paperSize && complete.length === 1) return fitScaledChart(complete[0], paperSize.map(meters => meters * paperScale));
    return fitChart(complete, pageAspectRatio);
}

function getCorners() {
    if (mode === 'auto') return getAutoCorners();
    // Until the landmarks are enough, the automatic placement shows about where the chart belongs
    if (mode === 'match') return getFit()?.corners ?? getAutoCorners();
    return placement && getManualCorners(placement, pageAspectRatio);
}

// Center, scale and orientation that come closest to the given corners
function toManual(corners, aspect = pageAspectRatio) {
    const page = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const { center, scale, orientation } = fitChart(corners.map((map, i) => ({ page: page[i], map })), aspect);
    return { center, scale, orientation };
}

/**
 * Adds one side of a landmark. Chart and map can be tapped in any order,
 * and tapping the same side again corrects it until the other side is set.
 */
function addLandmark(target, position) {
    if (mode !== 'match' || !pageLoaded) return;
    if (target === 'page' && position.some(v => v < 0 || v > 1)) return; // Next to the page
    if (!points.length || isComplete(points.at(-1))) points.push({});
    const point = points.at(-1);
    point[target] = position;
    if (!isComplete(point)) {
        showCounterpart(point);
        side = target === 'page' ? 'map' : 'chart'; // Phones show one side at a time
    }
    update();
}

// Once the chart is about in place, the other side moves to where the same spot should be, equally large
function showCounterpart({ page, map: place }) {
    const corners = getCorners()?.map(toMercator);
    if (!corners) return;
    const [[x0, y0], [x1, y1], , [x3, y3]] = corners;
    const [ux, uy, vx, vy] = [x1 - x0, y1 - y0, x3 - x0, y3 - y0];
    const larger = Math.log2(pageUnit()[1] / Math.hypot(vx, vy)); // Zoom steps between chart and map
    if (page) {
        const center = fromMercator([x0 + page[0] * ux + page[1] * vx, y0 + page[0] * uy + page[1] * vy]);
        map.easeTo({ center, zoom: Math.min(18, Math.max(map.getZoom(), chart.getZoom() + larger)), duration: 500 });
    } else {
        const [x, y] = toMercator(place);
        const area = ux * vy - uy * vx;
        const spot = [((x - x0) * vy - (y - y0) * vx) / area, ((y - y0) * ux - (x - x0) * uy) / area];
        chart.easeTo({ center: fromPage(spot.map(v => Math.min(1, Math.max(0, v)))), zoom: Math.max(chart.getZoom(), map.getZoom() - larger), duration: 500 });
    }
}

// Both sides show the landmark in the middle
function showLandmark({ page, map: place }) {
    if (page) chart.easeTo({ center: fromPage(page), duration: 400 });
    if (place) map.easeTo({ center: place, zoom: Math.max(map.getZoom(), 14), duration: 400 });
}

/**
 * Brings the whole UI in line with the current state
 */
function update() {
    const needsChart = mode === 'match'; // Otherwise the map gets all the space
    $('load-status').hidden = pageLoaded;
    $('controls').hidden = !pageLoaded;
    $('side-switch').hidden = !pageLoaded || !needsChart;
    $('workspace').dataset.side = side;
    for (const name of ['chart', 'map']) $(`side-${name}`).setAttribute('aria-pressed', side === name);
    for (const name of ['auto', 'match', 'manual']) {
        $(`mode-${name}`).setAttribute('aria-pressed', mode === name);
        $(`${name}-controls`).classList.toggle('hidden', mode !== name);
    }
    $('mode-auto').classList.toggle('hidden', !canPlaceAlone());
    if ($('chart').classList.toggle('hidden', !needsChart) !== update.wasHidden) {
        update.wasHidden = !needsChart;
        map.resize();
        chart.resize();
        if (needsChart) chart.fitBounds([fromPage([0, 1]), fromPage([1, 0])], { padding: 10, animate: false });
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
            // The ring is on the spot, the number below is the handle. So the finger doesn't cover what it aims at.
            const element = h('div', { class: isComplete(point) ? 'landmark' : 'landmark pending' }, h('span', {}, String(i + 1)));
            element.addEventListener('click', (e) => e.stopPropagation()); // Not a new landmark
            const marker = new maplibregl.Marker({ element, draggable: true, anchor: 'top', offset: [0, -16] })
                .setLngLat(side === 'page' ? fromPage(point.page) : point.map)
                .addTo(target);
            marker.on('drag', () => {
                const position = marker.getLngLat();
                point[side] = side === 'page' ? toPage(position).map(v => Math.min(1, Math.max(0, v))) : position.toArray();
                drawOverlaySoon();
            });
            marker.on('dragend', update);
            markers.push(marker);
        }
    });
}

// What to do next, right where it has to be done
function showHints() {
    const isMatching = mode === 'match' && pageLoaded;
    const last = points.at(-1);
    const pending = last && !isComplete(last) ? last : null;
    const texts = {
        chart: !pending ? 'Tap a spot you also find on the map' : pending.page ? null : 'Now tap the same spot here',
        map: pending?.page ? 'Now tap the same spot here' : null
    };
    for (const [name, text] of Object.entries(texts)) {
        $(name).classList.toggle('is-next', isMatching && Boolean(text));
        hints[name].hidden = !isMatching || !text;
        hints[name].replaceChildren(h('b', {}, String(pending ? points.length : points.length + 1)), h('span', {}, text || ''));
    }
}

function showLandmarks(fit) {
    const complete = points.filter(isComplete);
    // Two landmarks always fit exactly, so the distances only say something from the third one on
    const errors = complete.length > 2 || fit?.grid && complete.length > 1 ? fit?.errors : null;
    const limit = errors && getPageHeight(fit.corners) / 150; // About 1.5 mm on paper
    $('landmark-list').replaceChildren(...points.map((point, i) => {
        const error = errors?.[complete.indexOf(point)];
        const text = !isComplete(point) ? (point.page ? 'Tap it on the map' : 'Tap it on the chart') : error === undefined ? 'Set' : `${Math.round(error)} m off`;
        return h('li', { class: error > limit ? 'is-off' : '' },
            h('button', { type: 'button', class: 'landmark-row', onclick: () => showLandmark(point) }, h('b', {}, String(i + 1)), h('span', {}, text)),
            button(`Delete landmark ${i + 1}`, { className: 'quiet', iconName: 'trash', iconOnly: true, onClick: () => { points.splice(i, 1); update(); } }));
    }));
}

function getPageHeight(corners) {
    const [a, b] = [corners[0], corners[3]];
    return Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]) * 111200;
}

function drawOverlay() {
    const fit = getFit();
    if (pageLoaded) {
        const corners = getCorners();
        // Keep the manual values in step, so switching to manual continues from here
        if (mode !== 'manual' && corners) placement = toManual(corners);
        if (corners) map.getSource(SOURCE_ID).setCoordinates(corners);
        map.setLayoutProperty(LAYER_ID, 'visibility', corners ? 'visible' : 'none');
    }

    if (placement) {
        sliderScale.value = placement.scale;
        sliderRotate.value = placement.orientation;
        $('val-rotate').textContent = `${placement.orientation.toFixed(1)}°`;
    }
    $('scale-row').hidden = Boolean(swissChart) || points.filter(isComplete).length > 1;
    $('match-status').textContent = describeMatch(fit);
    showLandmarks(fit);
    showHints();
    $('auto-status').textContent = swissChart?.grid
        ? `Placed with the Swiss grid printed on the chart (1:${swissChart.scale.toLocaleString('de-CH')}). Check that runways, roads and rivers line up with the map.`
        : 'Placed with the runway: both ends are on the real runway. Check that the taxiways and roads around it fit too.';
    $('compare').hidden = !getCorners();
    $('zoom-btn').hidden = wholeZoom > 13 || !isOnChart(airfield); // Airfield sheets are already close
    $('zoom-btn').textContent = isClose ? 'Show the whole chart' : 'Zoom to the airfield';
    $('save-config-btn').textContent = queue && mode === 'auto' ? 'Fits, continue' : queue ? 'Save, continue' : 'Save';
    $('clear-points-btn').hidden = points.length < 2;
    $('save-config-btn').disabled = !pageLoaded || (mode === 'match' && !fit);
}

function isOnChart(place) {
    const corners = place && getCorners();
    if (!corners) return false;
    const bounds = new maplibregl.LngLatBounds();
    corners.forEach(corner => bounds.extend(corner));
    return bounds.contains(place);
}

function describeMatch(fit) {
    const complete = points.filter(isComplete).length;
    if (!complete) {
        return swissChart || paperScale
            ? 'One landmark is enough for this chart, its scale is known. The best one is the end of a runway.'
            : 'Tap the same spot on the chart and on the map. Runway ends and road crossings are good. Two spots place the chart, choose them far apart.';
    }
    if (!fit) return complete === 1 ? 'One more landmark places the chart, far away from the first. Or enter the scale of the chart.' : 'These landmarks are too close together. Add one further away.';
    if (complete < 3 && !fit.grid || complete === 1) return 'Chart placed. Save it, or add another landmark to check how well it fits.';
    const worst = Math.max(...fit.errors);
    const isGood = worst <= getPageHeight(fit.corners) / 150;
    return isGood ? 'The landmarks fit well.' : `Landmark ${fit.errors.indexOf(worst) + 1} doesn't fit the others. Move its pins to the same spot, or delete it.`;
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
    wholeZoom = map.getZoom();
    isClose = false;
    // The chart follows the map center and the fitted view is centered slightly differently
    if (center) map.jumpTo({ center });
}

function setMode(newMode) {
    mode = newMode;
    // Continues with the runway instead of starting again
    if (mode === 'match' && !points.length && runwayPoints) points = structuredClone(runwayPoints);
    side = mode === 'match' ? 'chart' : 'map';
    if (mode === 'manual' && pageLoaded) {
        // The chart follows the map center, so center the map on it first
        placement ||= { center: map.getCenter().toArray(), scale: 0.05, orientation: 0 };
        map.jumpTo({ center: placement.center });
    }
    update();
    if (mode !== 'manual' && pageLoaded) showPlacement(); // The map has another size now
}

$('mode-auto').addEventListener('click', () => setMode('auto'));
$('mode-match').addEventListener('click', () => setMode('match'));
$('mode-manual').addEventListener('click', () => setMode('manual'));
for (const name of ['chart', 'map']) {
    $(`side-${name}`).addEventListener('click', () => { side = name; update(); });
}
$('zoom-btn').addEventListener('click', () => {
    isClose = !isClose;
    if (isClose) map.jumpTo({ center: airfield, zoom: 14 });
    else showPlacement();
    update();
});
$('correct-btn').addEventListener('click', () => setMode('match'));
$('slider-opacity').addEventListener('input', (e) => {
    if (pageLoaded) map.setPaintProperty(LAYER_ID, 'raster-opacity', Number(e.target.value));
});
aerialButton.addEventListener('click', () => {
    if (!map.getLayer(AERIAL_ID)) return;
    isAerial = !isAerial;
    aerialButton.setAttribute('aria-pressed', String(isAerial));
    map.setLayoutProperty(AERIAL_ID, 'visibility', isAerial ? 'visible' : 'none');
});
$('paper-scale').addEventListener('change', ({ target }) => {
    const value = parseNumber(target.value.replace(/^\s*1\s*:/, ''));
    const isValid = value === null || (value >= 1000 && value <= 5000000);
    setFieldError($('scale-row'), isValid ? '' : 'Enter the number after "1:", for example 50000');
    paperScale = isValid ? value : null;
    update();
    if (mode === 'match' && getFit() && points.filter(isComplete).length === 1) showPlacement();
});
$('clear-points-btn').addEventListener('click', () => { points = []; update(); });
sliderScale.addEventListener('input', () => {
    if (!placement) return;
    placement.scale = parseFloat(sliderScale.value);
    drawOverlaySoon();
});
sliderRotate.addEventListener('input', () => {
    if (!placement) return;
    placement.orientation = parseFloat(sliderRotate.value);
    drawOverlaySoon();
});

$('save-config-btn').addEventListener('click', async () => {
    const record = { configId: targetConfigId, pdf_name: targetPdfName, ...placement };
    if (mode === 'match') record.points = points.filter(isComplete);
    if (mode === 'match' && paperScale && record.points.length === 1) record.paperScale = paperScale;
    else if (mode === 'auto' && runwayPoints) record.points = runwayPoints;
    const grid = mode === 'auto' ? swissChart?.grid : mode === 'match' && getFit().grid;
    if (grid) record.grid = grid;
    try {
        await storage.saveChartConfig(record);
        if (queue) goToNext(true);
        else leaveMessage(`${chartTitle(targetPdfName)} is saved`);
    } catch (err) {
        console.error(err);
        toast('The chart could not be saved. Check the free storage and try again.', { type: 'error' });
    }
});
