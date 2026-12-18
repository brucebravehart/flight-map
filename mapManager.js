import { getChartCorners } from './chartGeometry.js';
import { chartTitle, collapseMapCredits } from './ui.js';

const CAMERA_KEY = 'flighttrack_camera';
const LAYERS_KEY = 'flighttrack_layers';
const FOLLOW_ZOOM = 11;
const ICON_SIZE = 48;
const AIRCRAFT_ID = 'aircraft';
const ACCURACY_ID = 'aircraft-accuracy';
const AIRSPACE_ID = 'airspaces'; // The lowest layer of the flight data, PDF charts go below it
const EMPTY = { type: 'FeatureCollection', features: [] };
const FONT = ['Noto Sans Bold'];
// Official charts as map tiles, free to use with the source named
const OFFICIAL_CHARTS = {
    icao: 'ch.bazl.luftfahrtkarten-icao',
    glider: 'ch.bazl.segelflugkarte'
};
const getOfficialUrl = (layer) => `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.png`;
const fillTemplate = (template) => (z, x, y) => template.replace('{z}', z).replace('{x}', x).replace('{y}', y);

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
     * @param {object} events - onFollowChange(following), onChartsChange(), onChartError(title), onMapStatus('ready'|'failed'),
     *   onMapClick(position, airfieldId|null)
     * @param {string|null} chartToShow - configId of a chart to open the map at, instead of the own position
     */
    constructor(containerId, storage, events, chartToShow = null) {
        const camera = load(CAMERA_KEY, { center: [8.23, 46.8], zoom: 7 }); // Switzerland
        this.storage = storage;
        this.events = events;
        this.layers = load(LAYERS_KEY, { hidden: [], opacity: 0.7, extras: {} });
        this.extras = { icao: true, glider: false, airspaces: true, airfields: true, ...this.layers.extras };
        this.data = {}; // Latest data of the flight layers, also before the map is ready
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
            this._addFlightLayers();
            this._addAircraftLayers();
            this._drawAircraft();
            this._follow();
            this._loadCharts();
        });
        this.map.once('load', () => collapseMapCredits(this.map));
        this.map.on('resize', () => collapseMapCredits(this.map));
        this.map.on('error', ({ error }) => {
            console.error(error);
            if (!this.map.getLayer(AIRCRAFT_ID)) events.onMapStatus('failed');
        });
        this.map.on('click', ({ point: { x, y }, lngLat }) => {
            const found = this.map.getLayer('airfields') && this.extras.airfields
                ? this.map.queryRenderedFeatures([[x - 18, y - 18], [x + 18, y + 18]], { layers: ['airfields'] }) : [];
            const field = found.sort((a, b) => b.properties.size - a.properties.size)[0];
            events.onMapClick({ lng: lngLat.lng, lat: lngLat.lat }, field?.properties.id ?? null);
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

    // --- Flight data ---

    _addFlightLayers() {
        const { map } = this;
        const visibility = (name) => ({ visibility: this.extras[name] ? 'visible' : 'none' });
        for (const [name, layer] of Object.entries(OFFICIAL_CHARTS)) {
            map.addSource(name, {
                type: 'raster', tiles: [getOfficialUrl(layer)], tileSize: 256, minzoom: 7, maxzoom: 12,
                bounds: [5.8, 45.7, 10.6, 47.95], attribution: 'Chart © FOCA, swisstopo'
            });
            map.addLayer({ id: name, type: 'raster', source: name, minzoom: 7, layout: visibility(name) });
        }
        for (const name of [AIRSPACE_ID, 'airfields', 'route', 'track', 'selection']) {
            map.addSource(name, { type: 'geojson', data: this.data[name] || EMPTY });
        }

        const airspaceColor = ['match', ['get', 'type'], 'CTR', '#c93a2e', 'TMA', '#1466c9', '#8a3fa0'];
        const airspace = { source: AIRSPACE_ID, minzoom: 6, layout: visibility('airspaces') };
        map.addLayer({ ...airspace, id: AIRSPACE_ID, type: 'fill', paint: { 'fill-color': airspaceColor, 'fill-opacity': 0.05 } });
        map.addLayer({ ...airspace, id: 'airspace-lines', type: 'line', paint: { 'line-color': airspaceColor, 'line-width': 1.5 } });
        map.addLayer({
            ...airspace, id: 'airspace-labels', type: 'symbol', minzoom: 10,
            layout: {
                visibility: this._showsAirspaceLabels() ? 'visible' : 'none', 'symbol-placement': 'line', 'symbol-spacing': 400,
                'text-field': ['get', 'label'], 'text-font': FONT, 'text-size': 11
            },
            paint: { 'text-color': airspaceColor, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 }
        });

        const round = { 'line-cap': 'round', 'line-join': 'round' };
        const isActive = ['==', ['get', 'state'], 'active'];
        const routeColor = ['case', isActive, '#c2187a', '#1466c9'];
        const routeLine = { type: 'line', source: 'route', filter: ['==', ['geometry-type'], 'LineString'], layout: round };
        const routePoint = { source: 'route', filter: ['==', ['geometry-type'], 'Point'] };
        map.addLayer({ id: 'track', type: 'line', source: 'track', layout: round, paint: { 'line-color': '#0b1015', 'line-width': 3 } });
        map.addLayer({ ...routeLine, id: 'route-casing', paint: { 'line-color': '#ffffff', 'line-width': 7 } });
        map.addLayer({ ...routeLine, id: 'route', paint: { 'line-color': routeColor, 'line-width': 4 } });

        map.addLayer({
            id: 'airfields', type: 'circle', source: 'airfields', minzoom: 5, filter: FIELD_FILTER, layout: visibility('airfields'),
            paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 3, 11, 7], 'circle-color': '#ffffff',
                'circle-stroke-color': ['case', ['get', 'isHeliport'], '#5b6670', '#1466c9'], 'circle-stroke-width': 2.5
            }
        });
        const label = { 'text-font': FONT, 'text-size': 12 };
        const halo = { 'text-color': '#0b1015', 'text-halo-color': '#ffffff', 'text-halo-width': 2 };
        map.addLayer({
            id: 'airfield-labels', type: 'symbol', source: 'airfields', minzoom: 7, paint: { ...halo, 'text-color': '#123a73' },
            layout: {
                ...visibility('airfields'), ...label, 'text-field': ['get', 'ident'], 'text-anchor': 'top', 'text-offset': [0, 0.7],
                'symbol-sort-key': ['-', 3, ['get', 'size']]
            }
        });
        map.addLayer({
            ...routePoint, id: 'waypoints', type: 'circle',
            paint: { 'circle-radius': 6, 'circle-color': '#ffffff', 'circle-stroke-color': routeColor, 'circle-stroke-width': 3 }
        });
        map.addLayer({
            ...routePoint, id: 'waypoint-labels', type: 'symbol', paint: halo,
            layout: { ...label, 'text-size': 14, 'text-field': ['get', 'name'], 'text-anchor': 'bottom', 'text-offset': [0, -0.8], 'text-allow-overlap': true }
        });
        map.addLayer({
            id: 'selection', type: 'circle', source: 'selection',
            paint: { 'circle-radius': 14, 'circle-color': 'transparent', 'circle-stroke-color': '#c2187a', 'circle-stroke-width': 3 }
        });
        this._filterFieldLabels();
    }

    _setData(name, features) {
        this.data[name] = Array.isArray(features) ? { type: 'FeatureCollection', features } : features;
        this.map.getSource(name)?.setData(this.data[name]);
    }

    setExtra(name, visible) {
        this.extras[name] = visible;
        this._saveLayers({ extras: this.extras });
        const show = (id, isShown) => this.map.getLayer(id) && this.map.setLayoutProperty(id, 'visibility', isShown ? 'visible' : 'none');
        const layers = { airspaces: [AIRSPACE_ID, 'airspace-lines'], airfields: ['airfields', 'airfield-labels'] }[name] || [name];
        layers.forEach(id => show(id, visible));
        show('airspace-labels', this._showsAirspaceLabels());
    }

    // The ICAO chart already names them
    _showsAirspaceLabels() {
        return this.extras.airspaces && !this.extras.icao;
    }

    setAirfields(geoJson) {
        this._setData('airfields', geoJson);
    }

    setAirspaces(geoJson) {
        this._setData(AIRSPACE_ID, geoJson);
    }

    /**
     * @param {Array} route - Waypoints, activeLeg is the index of the one ahead
     * @param {object|null} direct - { from, to } instead of the active leg
     */
    setRoute(route, activeLeg, direct, isFlying) {
        const line = (a, b, state) => ({
            type: 'Feature', geometry: { type: 'LineString', coordinates: [[a.lng, a.lat], [b.lng, b.lat]] }, properties: { state }
        });
        const getState = (i) => (isFlying && !direct && i === activeLeg ? 'active' : '');
        const points = route.map((w, i) => toPoint(w, { name: w.name, state: getState(i) }));
        const lines = route.slice(1).map((w, i) => line(route[i], w, getState(i + 1)));
        if (direct) {
            lines.push(line(direct.from, direct.to, 'active'));
            points.push(toPoint(direct.to, { name: direct.to.name, state: 'active' }));
        }
        this._setData('route', [...lines, ...points]);
        this._filterFieldLabels();
    }

    // Airfields on the route already carry the label of their waypoint
    _filterFieldLabels() {
        if (!this.map.getLayer('airfield-labels')) return;
        const names = (this.data.route?.features || []).map(f => f.properties.name).filter(Boolean);
        this.map.setFilter('airfield-labels', ['all', FIELD_FILTER, ['!', ['in', ['get', 'ident'], ['literal', names]]]]);
    }

    setSelection(position) {
        this._setData('selection', position ? [toPoint(position)] : []);
    }

    setTrack(coordinates) {
        const hasTrack = coordinates.length > 1;
        this._setData('track', hasTrack ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: {} }] : []);
        if (!hasTrack) this.setReplay(null);
    }

    // Position in the debriefing, gray like every position that isn't live
    setReplay(position) {
        if (!position) {
            this.replayMarker?.remove();
            return;
        }
        if (!this.replayMarker) {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = ICON_SIZE * 2;
            canvas.style.width = canvas.style.height = `${ICON_SIZE}px`;
            canvas.getContext('2d').putImageData(drawAircraftIcon('plane', true), 0, 0);
            this.replayMarker = new maplibregl.Marker({ element: canvas, rotationAlignment: 'map' });
        }
        this.replayMarker.setLngLat([position.lng, position.lat]).setRotation(position.track ?? 0).addTo(this.map);
    }

    showPoints(points) {
        if (!points.length) return;
        this._setFollowing(false);
        const bounds = new maplibregl.LngLatBounds();
        points.forEach(p => bounds.extend([p.lng, p.lat]));
        const top = Math.min(170, this.map.getContainer().clientHeight * 0.35); // Below the displays
        this.map.fitBounds(bounds, { padding: { top, bottom: 80, left: 50, right: 50 }, maxZoom: 11, animate: false });
    }

    // URL functions (z, x, y) for storing tiles ahead
    getBaseTileUrl() {
        const template = this.map.getSource('openmaptiles')?.tiles?.[0];
        return template ? fillTemplate(template) : null;
    }

    getChartTileUrl = fillTemplate(getOfficialUrl(OFFICIAL_CHARTS.icao));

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
        }, AIRSPACE_ID); // Below the flight data and the aircraft, which must never be covered
        this.charts.push({ id, title: chartTitle(config.pdf_name), corners });
    }
}

// Small fields only appear once there is space for them
const FIELD_FILTER = ['>=', ['zoom'], ['match', ['get', 'size'], 3, 5, 2, 7, 1, 8, 10]];

const toPoint = ({ lng, lat }, properties = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties });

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
