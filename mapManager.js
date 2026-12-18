import { getChartCorners } from './chartGeometry.js';
import { chartTitle, collapseMapCredits } from './ui.js';

const CAMERA_KEY = 'flighttrack_camera';
const LAYERS_KEY = 'flighttrack_layers';
const FOLLOW_ZOOM = 11;
const ICON_SIZE = 48;
const AIRCRAFT_ID = 'aircraft';
const ACCURACY_ID = 'aircraft-accuracy';

function load(key, fallback) {
    try {
        return { ...fallback, ...JSON.parse(localStorage.getItem(key)) };
    } catch {
        return fallback;
    }
}

function save(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
        console.warn(`Could not save ${key}:`, err);
    }
}

export class MapManager {
    /**
     * @param {object} events - onFollowChange(following), onChartsChange(), onChartError(title), onMapStatus('ready'|'failed')
     * @param {string|null} chartToShow - configId of a chart to open the map at, instead of the own position
     */
    constructor(containerId, storage, events, chartToShow = null) {
        const camera = load(CAMERA_KEY, { center: [8.23, 46.8], zoom: 7 }); // Switzerland
        this.storage = storage;
        this.events = events;
        this.layers = load(LAYERS_KEY, { hidden: [], opacity: 0.7 });
        this.charts = [];
        this.aircraft = null;
        this.following = !chartToShow;
        this.hasCentered = false;
        this.chartToShow = chartToShow;

        this.map = new maplibregl.Map({
            container: containerId,
            style: 'https://tiles.openfreemap.org/styles/bright',
            center: camera.center,
            zoom: camera.zoom,
            maxTileCacheSize: 50,
            attributionControl: { compact: true },
            // Always north up. There is no compass to notice or undo an accidental turn.
            dragRotate: false,
            touchPitch: false,
            pitchWithRotate: false
        });
        this.map.touchZoomRotate.disableRotation();
        this.map.keyboard.disableRotation();

        // 'load' would wait for the tiles, which may never come without a connection
        this.map.once('style.load', () => {
            events.onMapStatus('ready');
            this._addAircraftLayers();
            this._drawAircraft();
            this._follow();
            this._loadCharts();
        });
        this.map.once('load', () => collapseMapCredits(this.map));
        this.map.on('error', ({ error }) => {
            console.error(error);
            if (!this.map.getLayer(AIRCRAFT_ID)) events.onMapStatus('failed');
        });
        this.map.on('dragstart', ({ originalEvent }) => {
            // Zooming with two fingers keeps following
            if (originalEvent && !(originalEvent.touches?.length > 1)) this._setFollowing(false);
        });
        this.map.on('moveend', () => {
            save(CAMERA_KEY, { center: this.map.getCenter().toArray(), zoom: this.map.getZoom() });
        });
    }

    // --- Own position ---

    /**
     * @param {object|null} aircraft - { lng, lat, accuracy, track, isStale }, null while the position is unknown
     */
    setAircraft(aircraft) {
        const moved = aircraft && !(this.aircraft?.lng === aircraft.lng && this.aircraft?.lat === aircraft.lat);
        this.aircraft = aircraft;
        this._drawAircraft();
        if (moved) this._follow();
    }

    centerOnAircraft() {
        this._setFollowing(true);
        this.hasCentered = false;
        this._follow();
    }

    _setFollowing(following) {
        if (this.following === following) return;
        this.following = following;
        this.events.onFollowChange(following);
    }

    _follow() {
        if (!this.following || !this.aircraft) return;
        const center = [this.aircraft.lng, this.aircraft.lat];
        if (!this.hasCentered) {
            const zoom = this.map.getZoom();
            this.map.jumpTo({ center, zoom: zoom < 8.5 ? FOLLOW_ZOOM : zoom });
            this.hasCentered = true;
        } else if (!this.map.isZooming()) {
            this.map.easeTo({ center, duration: 900, easing: t => t });
        }
    }

    _drawAircraft() {
        const source = this.map.getSource(AIRCRAFT_ID);
        if (!source) return;

        const { aircraft } = this;
        const collection = (...features) => ({ type: 'FeatureCollection', features });
        source.setData(aircraft ? collection({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [aircraft.lng, aircraft.lat] },
            properties: {
                icon: `${aircraft.track === null ? 'dot' : 'plane'}-${aircraft.isStale ? 'stale' : 'live'}`,
                track: aircraft.track ?? 0
            }
        }) : collection());
        const isInaccurate = aircraft && !aircraft.isStale && aircraft.accuracy > 50;
        this.map.getSource(ACCURACY_ID).setData(isInaccurate ? collection(circle(aircraft)) : collection());
    }

    _addAircraftLayers() {
        for (const shape of ['plane', 'dot']) {
            for (const state of ['live', 'stale']) {
                this.map.addImage(`${shape}-${state}`, drawAircraftIcon(shape, state === 'stale'), { pixelRatio: 2 });
            }
        }
        const empty = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
        this.map.addSource(ACCURACY_ID, empty);
        this.map.addSource(AIRCRAFT_ID, empty);
        this.map.addLayer({
            id: ACCURACY_ID,
            type: 'fill',
            source: ACCURACY_ID,
            paint: { 'fill-color': '#c2187a', 'fill-opacity': 0.15, 'fill-outline-color': '#c2187a' }
        });
        this.map.addLayer({
            id: AIRCRAFT_ID,
            type: 'symbol',
            source: AIRCRAFT_ID,
            layout: {
                'icon-image': ['get', 'icon'],
                'icon-rotate': ['get', 'track'],
                'icon-rotation-alignment': 'map',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true
            }
        });
    }

    // --- Charts ---

    isChartVisible(id) {
        return !this.layers.hidden.includes(id);
    }

    setChartVisible(id, visible) {
        const hidden = this.layers.hidden.filter(other => other !== id);
        this._saveLayers({ hidden: visible ? hidden : [...hidden, id] });
        this.map.setLayoutProperty(`lyr-${id}`, 'visibility', visible ? 'visible' : 'none');
    }

    setChartOpacity(opacity) {
        this._saveLayers({ opacity });
        for (const { id } of this.charts) this.map.setPaintProperty(`lyr-${id}`, 'raster-opacity', opacity);
    }

    showChart(id) {
        const chart = this.charts.find(other => other.id === id);
        if (!chart) return;
        this._setFollowing(false);
        this.setChartVisible(id, true);
        const bounds = new maplibregl.LngLatBounds();
        chart.corners.forEach(corner => bounds.extend(corner));
        this.map.fitBounds(bounds, { padding: 24, animate: false });
    }

    _saveLayers(change) {
        this.layers = { ...this.layers, ...change };
        save(LAYERS_KEY, this.layers);
    }

    async _loadCharts() {
        pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        let ids = [];
        try {
            ids = await this.storage.getAllChartConfigNames();
        } catch (err) {
            console.error('Could not read the saved charts:', err);
        }
        // The chart the user just placed comes first
        ids.sort((a, b) => (b === this.chartToShow) - (a === this.chartToShow));
        for (const id of ids) {
            let title = 'A chart';
            try {
                const config = await this.storage.getChartConfig(id);
                title = chartTitle(config.pdf_name);
                await this._addChart(config);
                if (id === this.chartToShow) this.showChart(id);
                this.events.onChartsChange();
            } catch (err) {
                console.error(`Could not show ${title}:`, err);
                this.events.onChartError(title);
            }
        }
    }

    async _addChart(config) {
        const pdfBlob = await this.storage.getPDF(config.pdf_name);
        if (!pdfBlob) throw new Error('The PDF is not stored on this device');
        const pdf = await pdfjsLib.getDocument({ data: await pdfBlob.arrayBuffer() }).promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport }).promise;

        const id = config.configId; // Unique, one PDF can be placed several times
        const corners = getChartCorners(config, viewport.width / viewport.height);
        this.map.addSource(`src-${id}`, { type: 'image', url: canvas.toDataURL('image/png'), coordinates: corners });
        this.map.addLayer({
            id: `lyr-${id}`,
            type: 'raster',
            source: `src-${id}`,
            layout: { visibility: this.isChartVisible(id) ? 'visible' : 'none' },
            paint: { 'raster-opacity': this.layers.opacity }
        }, ACCURACY_ID); // Below the aircraft, which must never be covered
        this.charts.push({ id, title: chartTitle(config.pdf_name), corners });
    }
}

// Plane when the track is known, round when it isn't. Outdated positions are gray and hollow.
function drawAircraftIcon(shape, isStale) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = ICON_SIZE * 2; // Drawn at double size for sharp edges
    const ctx = canvas.getContext('2d');
    ctx.scale(2, 2);
    ctx.translate(ICON_SIZE / 2, ICON_SIZE / 2);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (shape === 'plane') {
        // Right half from nose to tail, mirrored for the left one
        const half = [[0, -19], [2.5, -15], [3, -6], [19, 3], [19, 7], [3, 4], [2.5, 12], [8, 16], [8, 19], [0, 17]];
        half.forEach(([x, y]) => ctx.lineTo(x, y));
        half.reverse().forEach(([x, y]) => ctx.lineTo(-x, y));
        ctx.closePath();
    } else {
        ctx.arc(0, 0, 10, 0, 2 * Math.PI);
    }
    const outline = (color, width) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
    };
    outline('#0b1015', 7);
    outline('#ffffff', 5);
    ctx.fillStyle = isStale ? '#ffffff' : '#c2187a';
    ctx.fill();
    if (isStale) outline('#5b6670', 2);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function circle({ lng, lat, accuracy }) {
    const radius = accuracy / 111320; // Degrees of latitude
    const points = Array.from({ length: 65 }, (_, i) => {
        const angle = (i / 64) * 2 * Math.PI;
        return [lng + (radius * Math.cos(angle)) / Math.cos((lat * Math.PI) / 180), lat + radius * Math.sin(angle)];
    });
    return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [points] }, properties: {} };
}
