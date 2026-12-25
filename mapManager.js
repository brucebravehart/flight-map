import { CIRCUIT_VERSION, placeCircuits, readCircuits } from './chartCircuits.js';
import { getChartCorners } from './chartGeometry.js';
import { samplePath, turn } from './flight/nav.js';
import { fillTemplate, getOfficialUrl, getSwissMapUrl, OFFICIAL_CHARTS, SWISS_MAPS } from './flight/tiles.js';
import { addShade } from './flight/shade.js';
import { drawPage, loadPdfJs } from './pdf.js';
import { nextPaint, placementTitle } from './ui.js';

const CAMERA_KEY = 'flighttrack_camera';
const LAYERS_KEY = 'flighttrack_layers';
const FOLLOW_ZOOM = { usual: 11, min: 6, max: 17, step: 0.5 };
const FOLLOW_DRIFT = 30; // px the aircraft may be away from the center before the map moves along
const TRACK_STEP = 12; // Degrees the direction may change before the map turns
const CHART_AREA = { west: 6.55, south: 45.7, east: 10.55, north: 47.85 }; // Here the ICAO chart has no gaps
const ICON_SIZE = 48;
const ACCURACY_ID = 'aircraft-accuracy';
const AIRSPACE_ID = 'airspaces'; // The lowest layer of the flight data, PDF charts go below it
const EMPTY = { type: 'FeatureCollection', features: [] };
const FONT = ['Noto Sans Bold'];
const CHART_SIZE = 1684; // Pixels of the longer side, twice the points of an A4 page
export const AIRSPACE_COLORS = { CTR: '#c93a2e', TMA: '#1466c9', R: '#b3261e', P: '#b3261e', Q: '#b35c00', NOTAM: '#d0007f', other: '#8a3fa0' };
// What can be switched under Layers, and the map layers that belong to it
const EXTRA_LAYERS = {
    airspaces: [AIRSPACE_ID, 'airspace-lines', 'information'], airfields: ['airfields', 'airfield-labels'], points: ['points', 'point-labels'],
    obstacles: ['obstacle-lines', 'obstacle-points', 'obstacle-labels'], webcams: ['webcams'], own: ['own', 'own-labels'], glide: ['glide', 'glide-line']
};
// Layers that the map library draws on the terrain. All others stand above it.
const GROUND_TYPES = ['background', 'fill', 'line', 'raster', 'hillshade'];
const DRAWN_3D = [AIRSPACE_ID, 'point-labels']; // The 3D view has its own
const AIRSPACE_MARGIN = 2000; // ft, also covers the difference between flight levels and altitudes
const REMEMBERED = { airspaces: true, airfields: true, points: false, obstacles: false, webcams: false, own: true, glide: true };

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
     * @param {object} events - onFollowChange(following), onChartsChange(), onChartError(title), onMapStatus('ready'|'failed'), onTurn(bearing), onBaseMissing(isMissing),
     *   onMapClick(position, airfieldId|null, { pointId, webcamId, ownId })
     */
    constructor(containerId, storage, events) {
        const camera = load(CAMERA_KEY, { center: [8.23, 46.8], zoom: 7 }); // Switzerland
        this.storage = storage;
        this.events = events;
        this.layers = load(LAYERS_KEY, { opacity: 0.7, extras: {} });
        // The normal map has no charts on it. They are switched on by hand or by the phase of the flight, and never remembered.
        this.extras = { icao: false, glider: false, topo: false, aerial: false };
        for (const [name, isOn] of Object.entries(REMEMBERED)) this.extras[name] = this.layers.extras[name] ?? isOn;
        this.phaseExtras = new Set(); // Official charts that the phase has switched on
        this.visibleCharts = new Set();
        this.data = {}; // Latest data of the flight layers, also before the map is ready
        this.charts = [];
        this.aircraft = null;
        this.following = true;
        this.followZoom = this.layers.followZoom ?? FOLLOW_ZOOM.usual; // Chosen by the pilot, for every return to the aircraft
        this.hasCentered = false;

        this.map = new maplibregl.Map({
            container: containerId,
            style: 'https://tiles.openfreemap.org/styles/bright',
            center: camera.center,
            zoom: camera.zoom,
            maxTileCacheSize: 50,
            // Every drawn frame costs battery: no fading, and no more pixels than the eye can tell apart
            fadeDuration: 0,
            pixelRatio: Math.min(window.devicePixelRatio, 2),
            clickTolerance: 10, // A finger in turbulence moves a little while it taps
            trackResize: false, // See resize()
            attributionControl: false, // The credits are in the settings
            // Fingers don't turn it. Only the 3D view turns, and the flat map in flight if the pilot has chosen that.
            dragRotate: false,
            touchPitch: false
        });
        // A panel shows first and the map follows. Its new size needs so long that the tap would seem to be lost.
        new ResizeObserver(() => nextPaint().then(() => this.resize())).observe(this.map.getContainer());
        this.map.touchZoomRotate.disableRotation();
        this.map.keyboard.disableRotation();
        this._zoomAroundAircraft();

        // 'load' would wait for the tiles, which may never come without a connection
        this.map.once('style.load', () => {
            events.onMapStatus('ready');
            this.isReady = true;
            addShade(this.map); // Belongs to the base map, so it disappears with it
            this.baseSources = Object.entries(this.map.getStyle().sources).filter(([, s]) => s.type === 'vector').map(([name]) => name);
            this.baseLayers = this.map.getStyle().layers.filter(l => l.layout?.visibility !== 'none').map(l => l.id);
            this._addFlightLayers();
            this._addAccuracyLayer();
            this.flightLayers = this.map.getStyle().layers.filter(({ id, type }) => type !== 'raster' && !this.baseLayers.includes(id));
            this._drawAccuracy();
            this._loadCharts();
        });
        this.map.on('error', ({ error, sourceId, tile }) => {
            console.error(error);
            if (!this.isReady) events.onMapStatus('failed');
            if (sourceId !== 'icao' || (tile && !isInChartArea(tile.tileID.canonical))) return;
            this.hasChartGaps = true;
            this._updateBase();
        });
        // The base map may only disappear once the chart is complete, and has to be back before a gap shows
        this.map.on('idle', () => { this._updateBase(); this._checkBase(); });
        this.map.on('move', () => { if (this.isBaseHidden && !this._isBaseCovered()) this._updateBase(); });
        this.map.on('click', ({ point: { x, y }, lngLat, originalEvent }) => {
            const r = originalEvent.pointerType === 'pen' ? 12 : 22; // A pen is more precise than a finger
            const found = this.map.getLayer('airfields') && this.extras.airfields
                ? this.map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: ['airfields'] }) : [];
            const offset = (feature) => {
                const p = this.map.project(feature.geometry.coordinates);
                return Math.hypot(p.x - x, p.y - y);
            };
            const field = found.sort((a, b) => offset(a) - offset(b))[0];
            // The points of the flight are drawn above everything else
            const waypoint = this.map.getLayer('waypoints') && this.map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: ['waypoints'] })
                .filter(f => f.properties.index !== undefined).sort((a, b) => offset(a) - offset(b))[0];
            const find = (name) => (this.extras[name] && this.map.getLayer(name)
                ? this.map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: [name] }).sort((a, b) => offset(a) - offset(b))[0]?.properties.id : undefined);
            events.onMapClick({ lng: lngLat.lng, lat: lngLat.lat }, field?.properties.id ?? null, field ? {} : { routeIndex: waypoint?.properties.index, pointId: find('points'), webcamId: find('webcams'), ownId: find('own') });
        });
        this._setupRouteDrag(events);
        this.map.on('rotate', () => events.onTurn?.(this.map.getBearing()));
        this.map.on('dragstart', ({ originalEvent }) => {
            // Zooming with two fingers keeps following
            if (originalEvent && !(originalEvent.touches?.length > 1)) this._setFollowing(false);
        });
        // The end of a zoom with the wheel doesn't tell that it came from the pilot
        let isWheel = false;
        this.map.on('wheel', () => { isWheel = true; });
        this.map.on('zoomend', ({ originalEvent }) => {
            if ((originalEvent || isWheel) && this.following && this.hasCentered && !this.is3d) this._keepZoom(this.map.getZoom());
            isWheel = false;
        });
        let timer = null;
        const saveCamera = () => {
            clearTimeout(timer);
            timer = null;
            if (this.is3d) return; // Its place is far behind the aircraft
            save(CAMERA_KEY, { center: this.map.getCenter().toArray(), zoom: this.map.getZoom() });
        };
        this.map.on('moveend', () => { timer ??= setTimeout(saveCamera, 5000); });
        document.addEventListener('visibilitychange', () => { if (document.hidden && timer) saveCamera(); });
    }

    // --- Base map ---

    _isBaseCovered() {
        const zoom = this.map.getZoom();
        if (!this.extras.icao || this.hasChartGaps || this.is3d || zoom < 7) return false;
        const view = this.map.getBounds();
        return view.getWest() > CHART_AREA.west && view.getEast() < CHART_AREA.east &&
            view.getSouth() > CHART_AREA.south && view.getNorth() < CHART_AREA.north;
    }

    // Nothing of the base map is visible below the ICAO chart. Without it, about 100 layers less have to be
    // loaded and drawn.
    _updateBase() {
        if (!this.isReady) return;
        const isHidden = this._isBaseCovered();
        if (isHidden === Boolean(this.isBaseHidden)) return;
        this.isBaseHidden = isHidden;
        this.baseLayers.forEach(id => this.map.setLayoutProperty(id, 'visibility', isHidden ? 'none' : 'visible'));
    }

    // Without a connection and without a stored map, only the relief is there. That must not look like a map without towns.
    _checkBase() {
        const tiles = (this.baseSources || []).flatMap(name => Object.values(this.map.style.sourceCaches[name]?._tiles || {}));
        const isMissing = !this.isBaseHidden && tiles.length > 0 && tiles.filter(t => t.state === 'errored').length >= tiles.length / 2;
        if (isMissing === Boolean(this.isBaseMissing)) return;
        this.isBaseMissing = isMissing;
        this.events.onBaseMissing?.(isMissing);
    }

    // Nothing to do if the size is still the same
    resize() {
        const { clientWidth, clientHeight } = this.map.getContainer();
        const size = `${clientWidth}/${clientHeight}`;
        if (!clientWidth || size === this.size) return;
        this.size = size;
        this.map.resize();
        if (this.following && !this.is3d) this.hasCentered = false;
        this._follow();
    }

    // --- Own position ---

    /**
     * @param {object|null} aircraft - { lng, lat, accuracy, track, isStale }, null while the position is unknown
     */
    setAircraft(aircraft) {
        const old = this.aircraft;
        const isSame = (...names) => names.every(name => old?.[name] === aircraft?.[name]);
        if (isSame('lng', 'lat', 'track', 'isStale', 'accuracy')) return;
        this.aircraft = aircraft;
        this._drawAircraft();
        if (!isSame('lng', 'lat')) this._follow();
    }

    /**
     * @param {boolean} isAsked - The pilot pressed the button. The 3D view stays where it is without that.
     */
    centerOnAircraft(isAsked = false) {
        if (this.is3d && !isAsked) return;
        this._setFollowing(true);
        this.hasCentered = false;
        this._follow();
    }

    endFollowing() {
        this._setFollowing(false);
    }

    _setFollowing(following) {
        if (this.following === following) return;
        this.following = following;
        this._zoomAroundAircraft();
        this.events.onFollowChange(following);
    }

    // In the 3D view everything can be moved and turned. While it follows, view3d.js has its own gestures.
    _setGestures3d() {
        this.map.touchZoomRotate.enableRotation();
        for (const name of ['dragPan', 'scrollZoom', 'touchZoomRotate', 'dragRotate', 'touchPitch', 'doubleClickZoom']) {
            this.map[name].disable();
            if (!this.following) this.map[name].enable();
        }
    }

    // While following, the aircraft stays in its place when two fingers or the wheel zoom
    _zoomAroundAircraft() {
        if (this.is3d) return this._setGestures3d();
        for (const handler of [this.map.scrollZoom, this.map.touchZoomRotate]) {
            handler.disable();
            handler.enable(this.following ? { around: 'center' } : undefined);
        }
    }

    _keepZoom(zoom) {
        this.followZoom = Math.min(FOLLOW_ZOOM.max, Math.max(FOLLOW_ZOOM.min, zoom));
        this._saveLayers({ followZoom: this.followZoom });
    }

    /**
     * Zoom while following, for the buttons
     * @param {number} direction - 1 closer, -1 further away
     */
    zoomBy(direction) {
        if (this.is3d) return this.changeDistance(direction > 0 ? 1 / 1.4 : 1.4);
        this._keepZoom(this.map.getZoom() + direction * FOLLOW_ZOOM.step);
        this.hasCentered = false;
        this._follow();
    }

    /**
     * The direction of flight at the top. The map turns in steps and not with every position, that would need too much power.
     */
    setTrackUp(isOn) {
        if (this.trackUp === isOn) return;
        this.trackUp = isOn;
        if (this.is3d) return;
        if (!isOn) this.map.jumpTo({ bearing: 0 });
        if (!this.following || !this.aircraft) return;
        this.hasCentered = false;
        this._follow();
    }

    // Where the aircraft belongs on the screen, from the center. With the direction of flight at the top it sees further ahead.
    // On a small screen it goes below the messages, and stays there while they come and go.
    _getPlace() {
        const wanted = this.trackUp ? this.map.getContainer().clientHeight * 0.18 : 0;
        if (!this.hasDisplays) return [0, wanted];
        const { clientWidth, clientHeight } = this.map.getContainer();
        if (!this.hasCentered) this.freePlace = 0;
        const info = document.querySelector('.flight-info').getBoundingClientRect();
        const buttons = document.querySelector('.map-buttons').getBoundingClientRect();
        const isInWay = info.right > clientWidth / 2 - 40;
        // A phone held sideways has its free space beside the messages
        if (clientHeight < 500 && clientWidth - info.right > 70) return [(info.right - Math.max(0, info.left)) / 2, 0];
        const top = Math.max(isInWay ? info.bottom : 0, buttons.left < clientWidth / 2 + 40 ? buttons.bottom : 0) + 40;
        const bottom = document.querySelector('.map-actions').getBoundingClientRect().top - 40;
        this.freePlace = Math.max(this.freePlace || 0, Math.min(top, bottom) - clientHeight / 2);
        return [0, Math.max(wanted, this.freePlace)];
    }

    _getBearing() {
        const { track, speed } = this.aircraft;
        const bearing = this.map.getBearing();
        if (!this.trackUp) return 0;
        if (track === null || !(speed > 5)) return bearing; // Slower, the track is only noise
        return Math.abs(turn(bearing, track)) < TRACK_STEP ? bearing : track;
    }

    _follow() {
        if (!this.following || !this.aircraft || this.is3d) return;
        const center = [this.aircraft.lng, this.aircraft.lat];
        const bearing = this._getBearing();
        const [placeX, placeY] = this._getPlace();
        if (!this.hasCentered) {
            this.map.jumpTo({ center, bearing, zoom: this.followZoom });
            if (placeX || placeY) this.map.jumpTo({ center: this.map.unproject([this.map.getContainer().clientWidth / 2 - placeX, this.map.getContainer().clientHeight / 2 - placeY]) });
            this.hasCentered = true;
        } else if (!this.map.isZooming()) {
            // The aircraft moves on a resting map, which only has to be drawn again when the aircraft gets away
            // from the center. It then starts behind the center, so the next step is as far away as possible.
            const isTurned = Math.abs(turn(this.map.getBearing(), bearing)) > 0.01;
            if (isTurned) this.map.jumpTo({ bearing });
            const point = this.map.project(center);
            const [x, y] = [point.x - placeX, point.y - placeY];
            const { clientWidth, clientHeight } = this.map.getContainer();
            if (!isTurned && Math.hypot(x - clientWidth / 2, y - clientHeight / 2) < FOLLOW_DRIFT * 1.2) return;
            const { track, speed } = this.aircraft;
            const angle = (((track ?? 0) - bearing) * Math.PI) / 180;
            const ahead = track !== null && speed > 10 ? FOLLOW_DRIFT : 0;
            this.map.jumpTo({ center: this.map.unproject([x + Math.sin(angle) * ahead, y - Math.cos(angle) * ahead]) });
        }
    }

    // Markers are moved by the browser, without drawing the map again
    _drawAircraft() {
        const aircraft = this.is3d ? null : this.aircraft; // Even a hidden marker costs time in every picture of the 3D view
        const shape = !aircraft ? null : `${aircraft.track === null ? 'dot' : 'plane'}-${aircraft.isStale}`;
        if (shape !== this.aircraftShape) {
            this.aircraftShape = shape;
            this.aircraftMarker?.remove();
            this.aircraftMarker = aircraft && createAircraftMarker(aircraft.track === null ? 'dot' : 'plane', aircraft.isStale);
            this.aircraftMarker?.setLngLat([aircraft.lng, aircraft.lat]).addTo(this.map);
        }
        this.aircraftMarker?.setLngLat([aircraft.lng, aircraft.lat]).setRotation(aircraft.track ?? 0);
        this._drawAccuracy();
    }

    _drawAccuracy() {
        const { aircraft } = this;
        const isInaccurate = Boolean(aircraft && !aircraft.isStale && aircraft.accuracy > 50);
        if (!this.isReady || (!isInaccurate && !this.showsAccuracy)) return;
        this.showsAccuracy = isInaccurate;
        this._setData(ACCURACY_ID, isInaccurate ? circle(aircraft) : EMPTY);
    }

    _addAccuracyLayer() {
        this.map.addSource(ACCURACY_ID, { type: 'geojson', data: EMPTY });
        this.map.addLayer({
            id: ACCURACY_ID,
            type: 'fill',
            source: ACCURACY_ID,
            paint: { 'fill-color': '#c2187a', 'fill-opacity': 0.12, 'fill-outline-color': '#c2187a' }
        });
    }

    // --- Flight data ---

    _addFlightLayers() {
        const { map } = this;
        const visibility = (name) => ({ visibility: this.extras[name] ? 'visible' : 'none' });
        for (const [name, layer] of Object.entries(SWISS_MAPS)) {
            map.addSource(name, { type: 'raster', tiles: [getSwissMapUrl(layer)], tileSize: 256, minzoom: 7, maxzoom: 18, bounds: [5.8, 45.7, 10.6, 47.95] });
            map.addLayer({ id: name, type: 'raster', source: name, minzoom: 7, layout: visibility(name), paint: { 'raster-fade-duration': 0 } });
        }
        for (const [name, layer] of Object.entries(OFFICIAL_CHARTS)) {
            map.addSource(name, {
                type: 'raster', tiles: [getOfficialUrl(layer)], tileSize: 256, minzoom: 7, maxzoom: 12,
                bounds: [5.8, 45.7, 10.6, 47.95]
            });
            map.addLayer({ id: name, type: 'raster', source: name, minzoom: 7, layout: visibility(name), paint: { 'raster-fade-duration': 0 } });
        }
        for (const name of [AIRSPACE_ID, 'information', 'airfields', 'route', 'track', 'selection', 'points', 'obstacles', 'webcams', 'glide', 'circuit', 'marks', 'traffic', 'photos', 'own', 'stations', 'forecast-wind', 'metars']) {
            map.addSource(name, { type: 'geojson', data: this.data[name] || EMPTY });
        }

        // Gray: the pilot has marked it as not active, see flight/activity.js
        const airspaceColor = ['case', ['==', ['get', 'isInactive'], true], '#7b858d', ['match', ['get', 'type'], ...Object.entries(AIRSPACE_COLORS).filter(([type]) => type !== 'other').flat(), AIRSPACE_COLORS.other]];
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

        // Who gives flight information, drawn like on the ICAO chart
        const information = { source: 'information', minzoom: 6, layout: visibility('airspaces') };
        map.addLayer({ ...information, id: 'information', type: 'line', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#5b2d8e', 'line-width': 2.5, 'line-dasharray': [6, 2] } });
        map.addLayer({
            ...information, id: 'information-labels', type: 'symbol', minzoom: 8, filter: ['==', ['geometry-type'], 'Point'],
            layout: { visibility: this._showsAirspaceLabels() ? 'visible' : 'none', 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 11 },
            paint: { 'text-color': '#5b2d8e', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 }
        });

        this._showAirspaceFocus();

        const round = { 'line-cap': 'round', 'line-join': 'round' };
        const isActive = ['==', ['get', 'state'], 'active'];
        const routeColor = ['case', isActive, '#c2187a', '#1466c9'];
        const routeLine = { type: 'line', source: 'route', filter: ['==', ['geometry-type'], 'LineString'], layout: round };
        const routePoint = { source: 'route', filter: ['==', ['geometry-type'], 'Point'] };
        const extra = (name) => ({ source: name, layout: visibility(name) });
        map.addLayer({ ...extra('glide'), id: 'glide', type: 'fill', paint: { 'fill-color': '#0c8a4a', 'fill-opacity': 0.08 } });
        map.addLayer({ ...extra('glide'), id: 'glide-line', type: 'line', paint: { 'line-color': '#0c8a4a', 'line-width': 3, 'line-dasharray': [2, 1.5] } });
        const obstacle = { source: 'obstacles', minzoom: 9, layout: visibility('obstacles') };
        map.addLayer({ ...obstacle, id: 'obstacle-lines', type: 'line', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#d02818', 'line-width': ['case', ['==', ['get', 'kind'], 'cable'], 3, 2] } });
        map.addLayer({ ...obstacle, id: 'obstacle-points', type: 'circle', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 4, 'circle-color': '#d02818', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } });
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
            ...obstacle, id: 'obstacle-labels', type: 'symbol', minzoom: 11.5, paint: { ...halo, 'text-color': '#a01c10' },
            layout: { ...obstacle.layout, ...label, 'text-size': 11, 'text-field': ['concat', ['get', 'meters'], ' m'], 'text-anchor': 'top', 'text-offset': [0, 0.5] }
        });
        map.addLayer({
            ...extra('points'), id: 'points', type: 'circle', minzoom: 8,
            paint: { 'circle-radius': 5, 'circle-color': ['case', ['get', 'isMandatory'], '#0b1015', '#ffffff'], 'circle-stroke-color': '#0b1015', 'circle-stroke-width': 2 }
        });
        map.addLayer({ id: 'point-labels', type: 'symbol', source: 'points', minzoom: 9, paint: halo, layout: { ...visibility('points'), ...label, 'text-field': ['step', ['zoom'], ['get', 'ident'], 9.5, ['format', ['get', 'ident'], {}, ['get', 'limits'], { 'font-scale': 0.85 }]], 'text-justify': 'left', 'text-anchor': 'left', 'text-offset': [0.7, 0] } });
        map.addLayer({ ...extra('webcams'), id: 'webcams', type: 'circle', minzoom: 7, paint: { 'circle-radius': 7, 'circle-color': '#6a3fb0', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
        map.addLayer({ id: 'circuit', type: 'line', source: 'circuit', filter: ['==', ['geometry-type'], 'LineString'], layout: round, paint: { 'line-color': '#0c5fa8', 'line-width': 3 } });
        map.addLayer({ id: 'circuit-arrows', type: 'fill', source: 'circuit', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#0c5fa8' } });
        map.addLayer({ id: 'circuit-labels', type: 'symbol', source: 'circuit', minzoom: 10, filter: ['==', ['geometry-type'], 'Point'], paint: halo, layout: { ...label, 'text-field': ['get', 'name'] } });
        map.addLayer({ id: 'marks', type: 'circle', source: 'marks', paint: { 'circle-radius': 4, 'circle-color': '#0b1015', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
        map.addLayer({ id: 'mark-labels', type: 'symbol', source: 'marks', paint: halo, layout: { ...label, 'text-field': ['get', 'name'], 'text-anchor': 'top', 'text-offset': [0, 0.6] } });
        map.addLayer({ id: 'photos', type: 'circle', source: 'photos', paint: { 'circle-radius': 7, 'circle-color': '#ffb020', 'circle-stroke-color': '#0b1015', 'circle-stroke-width': 2 } });
        map.addLayer({ ...extra('own'), id: 'own', type: 'circle', minzoom: 6, paint: { 'circle-radius': 7, 'circle-color': '#ffb020', 'circle-stroke-color': '#0b1015', 'circle-stroke-width': 2 } });
        map.addLayer({ id: 'own-labels', type: 'symbol', source: 'own', minzoom: 8, paint: halo, layout: { ...visibility('own'), ...label, 'text-field': ['get', 'name'], 'text-anchor': 'left', 'text-offset': [0.8, 0] } });
        // Wind, the arrow points where it blows to
        if (!map.hasImage('wind-arrow')) map.addImage('wind-arrow', drawWindArrow(), { pixelRatio: 2 });
        map.addLayer({
            id: 'metars', type: 'circle', source: 'metars', minzoom: 5,
            paint: {
                'circle-radius': 9, 'circle-color': ['match', ['get', 'rating'], 'good', '#1f9d55', 'fair', '#e8a200', 'poor', '#d02818', '#8a949e'],
                'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2
            }
        });
        map.addLayer({
            id: 'metar-labels', type: 'symbol', source: 'metars', minzoom: 7.5, paint: halo,
            layout: { ...label, 'text-size': 11, 'text-field': ['get', 'label'], 'text-anchor': 'bottom', 'text-offset': [0, -1.1] }
        });
        for (const name of ['forecast-wind', 'stations']) {
            map.addLayer({
                id: name, type: 'symbol', source: name, paint: { ...halo, 'text-color': name === 'stations' ? '#5a2a8c' : '#0b1015' },
                layout: {
                    ...label, 'icon-image': ['case', ['==', ['get', 'isNumber'], true], '', 'wind-arrow'], 'icon-rotate': ['coalesce', ['get', 'to'], 0], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': name !== 'stations', 'text-optional': name !== 'stations',
                    'text-field': ['step', ['zoom'], ['get', 'label'], 10, ['concat', ['get', 'label'], ['get', 'details']]], 'text-anchor': 'top', 'text-offset': [0, 1.2]
                }
            });
        }
        const trafficPaint = { 'text-color': ['case', ['get', 'isClose'], '#c93a2e', '#0b1015'], 'text-halo-color': '#ffffff', 'text-halo-width': 2 };
        map.addLayer({
            id: 'traffic', type: 'symbol', source: 'traffic', paint: trafficPaint,
            layout: { 'text-font': FONT, 'text-size': 24, 'text-field': '\u25b2', 'text-rotate': ['get', 'track'], 'text-rotation-alignment': 'map', 'text-allow-overlap': true, 'text-ignore-placement': true }
        });
        map.addLayer({ id: 'traffic-labels', type: 'symbol', source: 'traffic', paint: trafficPaint, layout: { ...label, 'text-field': ['get', 'label'], 'text-anchor': 'top', 'text-offset': [0, 1.1] } });
        map.addLayer({
            id: 'measure', type: 'line', source: 'selection', filter: ['==', ['geometry-type'], 'LineString'],
            paint: { 'line-color': '#c2187a', 'line-width': 3, 'line-dasharray': [2, 1.5] }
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
        if (this.is3d) this._skipEmpty(name);
    }

    setExtra(name, visible) {
        this.phaseExtras.delete(name);
        this.extras[name] = visible;
        this._saveLayers({ extras: this.extras });
        const show = (id, isShown) => this.map.getLayer(id) && this.map.setLayoutProperty(id, 'visibility', isShown ? 'visible' : 'none');
        (EXTRA_LAYERS[name] || [name]).forEach(id => show(id, visible && !(this.is3d && DRAWN_3D.includes(id))));
        for (const id of ['airspace-labels', 'information-labels']) show(id, this._showsAirspaceLabels());
        this._updateBase();
        this._updateNames();
    }

    // The ICAO chart already names them
    _showsAirspaceLabels() {
        return this.extras.airspaces && !this.extras.icao && !this.is3d;
    }

    // Rain radar and satellite picture. A new picture has a new address.
    setRaster(name, url, { maxzoom, opacity }) {
        if (!this.isReady) {
            this.map.once('style.load', () => setTimeout(() => this.setRaster(name, url, { maxzoom, opacity })));
            return;
        }
        this.removeRaster(name);
        this.map.addSource(`live-${name}`, { type: 'raster', tiles: [url], tileSize: 256, maxzoom });
        this.map.addLayer({ id: `live-${name}`, type: 'raster', source: `live-${name}`, paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0 } }, AIRSPACE_ID);
    }

    removeRaster(name) {
        if (this.map.getLayer(`live-${name}`)) this.map.removeLayer(`live-${name}`);
        if (this.map.getSource(`live-${name}`)) this.map.removeSource(`live-${name}`);
    }

    /**
     * One picture over a part of the map, null for none
     * @param {Array} corners - Top left, top right, bottom right, bottom left as [lng, lat]
     */
    setOverlay(url, corners) {
        const source = this.map.getSource('overlay');
        if (!url) {
            if (source) {
                this.map.removeLayer('overlay');
                this.map.removeSource('overlay');
            }
        } else if (source) source.updateImage({ url, coordinates: corners });
        else if (this.isReady) {
            this.map.addSource('overlay', { type: 'image', url, coordinates: corners });
            this.map.addLayer({ id: 'overlay', type: 'raster', source: 'overlay', paint: { 'raster-fade-duration': 0 } }, AIRSPACE_ID);
        }
    }

    // [{ lng, lat, to: direction it blows to, label }]
    setForecastWind(list) {
        if (!list.length && !this.data['forecast-wind']?.features.length) return;
        this._setData('forecast-wind', list.map(p => toPoint(p, { to: p.to, label: p.label, details: '' })));
    }

    // [{ lng, lat, label }]
    setForecastNumbers(list) {
        if (!list.length && !this.data['forecast-wind']?.features.length) return;
        this._setData('forecast-wind', list.map(p => toPoint(p, { label: p.label, details: '', isNumber: true })));
    }

    // The same with "details" for a closer look
    setStations(list) {
        this._setData('stations', list.map(p => toPoint(p, { to: p.to, label: p.label, details: p.details })));
    }

    setOwnPoints(points) {
        this._setData('own', points.map(p => toPoint(p, { id: p.id, name: p.name })));
    }

    setPoints(geoJson) {
        this._setData('points', geoJson);
    }

    setInformation(geoJson) {
        this._setData('information', geoJson);
    }

    setObstacles(geoJson) {
        this._setData('obstacles', geoJson);
    }

    setWebcams(geoJson) {
        this._setData('webcams', geoJson);
    }

    setTraffic(aircraft) {
        if (!aircraft.length && !this.data.traffic?.features.length) return;
        this._setData('traffic', aircraft.map(a => toPoint(a, { label: a.label, track: a.track, isClose: Boolean(a.isClose) })));
    }

    setPhotos(positions) {
        this._setData('photos', positions.map(p => toPoint(p)));
    }

    // Ring of [lng, lat], null for none
    setGlide(ring) {
        if (!ring && !this.data.glide?.features.length) return;
        this._setData('glide', ring ? [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} }] : []);
    }

    /**
     * @param {{ lines: { points, label }[], arrows }|null} circuit - From an approach chart, see chartCircuits.js
     */
    setCircuit(circuit) {
        if (!circuit && !this.data.circuit?.features.length) return;
        const feature = (type, coordinates) => ({ type: 'Feature', geometry: { type, coordinates }, properties: {} });
        this._setData('circuit', circuit ? [
            ...circuit.lines.map(l => feature('LineString', l.points)), ...circuit.arrows.map(ring => feature('Polygon', [[...ring, ring[0]]])),
            ...circuit.lines.filter(l => l.label).map(({ points, label }) => {
                const [lng, lat] = points[Math.floor(points.length / 2)];
                return toPoint({ lng, lat }, { name: label });
            })
        ] : []);
    }

    // Top of climb and top of descent: [{ name, lng, lat }]
    setMarks(marks) {
        const key = JSON.stringify(marks);
        if (key === this.marksKey) return;
        this.marksKey = key;
        this._setData('marks', marks.map(p => toPoint(p, { name: p.name })));
    }

    /**
     * In the 3D view the marker would lie on the ground, and airspaces stand in the air. It can be moved freely and only
     * follows the aircraft when the pilot asks for it.
     * @param {Function} changeDistance - (factor) to the aircraft, replaces the zoom
     */
    set3d(isOn, changeDistance = null) {
        this.is3d = isOn;
        this.changeDistance = changeDistance;
        this.map.getContainer().classList.toggle('view-3d', isOn);
        // On the ground only the outline of those that begin there
        this.map.setFilter('airspace-lines', isOn ? ['get', 'isOnGround'] : null);
        for (const name of ['airspaces', 'points']) this.setExtra(name, this.extras[name]);
        this._updateBase();
        this._groupGround(isOn);
        this._skipEmpty();
        this._updateNames();
        this._drawAircraft();
        if (isOn) {
            this.wasFollowing = this.following;
            this.following = false;
            this._setGestures3d();
        } else {
            for (const name of ['dragRotate', 'touchPitch']) this.map[name].disable();
            this.map.touchZoomRotate.disableRotation();
            for (const name of ['dragPan', 'doubleClickZoom']) this.map[name].enable();
            this.map.jumpTo({ pitch: 0, bearing: 0 });
            // The flat map goes on as before
            this.following ||= this.wasFollowing;
            this._zoomAroundAircraft();
            if (this.following) this.centerOnAircraft();
        }
        this.events.onFollowChange(this.following);
    }

    /**
     * The map library draws the layers on the ground into one picture for each piece of terrain and keeps some of them, see GROUND_PICTURES. Each
     * time another kind of layer comes in between, it needs one more for every piece. Then they don't fit anymore, and the
     * whole base map is drawn again and again. So in the 3D view all layers on the ground come first, in the same order.
     */
    _groupGround(isOn) {
        const { map } = this;
        if (!isOn) {
            for (const [id, next] of (this.movedLayers || []).reverse()) if (map.getLayer(id)) map.moveLayer(id, map.getLayer(next) ? next : undefined);
            this.movedLayers = null;
            return;
        }
        const layers = map.getStyle().layers;
        const isGround = ({ type }) => GROUND_TYPES.includes(type);
        const first = layers.findIndex(layer => !isGround(layer));
        this.movedLayers = layers.map(({ id }, i) => [id, layers[i + 1]?.id]).filter((_, i) => first >= 0 && i > first && isGround(layers[i]));
        for (const [id] of this.movedLayers) map.moveLayer(id, layers[first].id);
    }

    /**
     * In every picture of the 3D view the map library looks for the visible tiles of each source, also of those without
     * any data. Layers outside of their zoom range are left out. Their switches under Layers are not touched.
     * @param {string|null} only - Name of the source that has changed, null for all
     */
    _skipEmpty(only = null) {
        this.skippedLayers ??= new Set();
        for (const { id, source, minzoom = 0, maxzoom = 24 } of this.flightLayers) {
            if (only && source !== only) continue;
            const data = this.data[source];
            const isEmpty = this.is3d && !(data?.type === 'Feature' || data?.features?.length);
            if (isEmpty === this.skippedLayers.has(id)) continue;
            if (isEmpty) this.skippedLayers.add(id);
            else this.skippedLayers.delete(id);
            this.map.setLayerZoomRange(id, ...(isEmpty ? [24, 24] : [minzoom, maxzoom]));
        }
    }

    // In the 3D view the names of the base map would stand on the charts, which have their own
    _updateNames() {
        if (!this.isReady) return;
        const hasChart = this.visibleCharts.size > 0 || [...Object.keys(OFFICIAL_CHARTS), ...Object.keys(SWISS_MAPS)].some(name => this.extras[name]);
        const isHidden = Boolean(this.is3d && hasChart);
        if (isHidden === Boolean(this.areNamesHidden) || this.isBaseHidden) return;
        this.areNamesHidden = isHidden;
        for (const id of this.baseLayers) if (!GROUND_TYPES.includes(this.map.getLayer(id).type)) this.map.setLayoutProperty(id, 'visibility', isHidden ? 'none' : 'visible');
    }

    /**
     * Resolves when everything in view is loaded and drawn
     * @param {number} longest - ms, without a connection some parts never come
     */
    whenDrawn(longest = 10000) {
        return new Promise((resolve) => {
            const finish = () => {
                clearTimeout(timer);
                this.map.off('render', check);
                this.map.off('idle', finish);
                resolve();
            };
            // While the aircraft moves the map is never idle
            const check = () => { if (this.map.areTilesLoaded()) finish(); };
            const timer = setTimeout(finish, longest);
            this.map.on('render', check);
            this.map.on('idle', finish);
            this.map.triggerRepaint();
        });
    }

    // In the 3D view the route is drawn in the air. On the ground only its trace stays, the names are up there too.
    liftRoute(isLifted) {
        for (const id of ['route-casing', 'waypoint-labels']) this.map.setLayoutProperty(id, 'visibility', isLifted ? 'none' : 'visible');
        this.map.setPaintProperty('route', 'line-width', isLifted ? 2 : 4);
        this.map.setPaintProperty('route', 'line-opacity', isLifted ? 0.45 : 1);
    }

    // While the 3D view draws the circuit in the air, only a weak line stays on the ground
    liftCircuit(isLifted) {
        for (const id of ['circuit-arrows', 'circuit-labels']) this.map.setLayoutProperty(id, 'visibility', isLifted ? 'none' : 'visible');
        this.map.setPaintProperty('circuit', 'line-opacity', isLifted ? 0.35 : 1);
    }

    setAirfields(geoJson) {
        this._setData('airfields', geoJson);
    }

    /**
     * Draws airspaces weaker that begin far above this altitude. Those below stay, the climb and the descent go through them.
     * @param {number|null} altitude - ft, null for none
     */
    setAirspaceFocus(altitude) {
        if (altitude === this.airspaceFocus) return;
        this.airspaceFocus = altitude;
        this._showAirspaceFocus();
    }

    _showAirspaceFocus() {
        if (!this.map.getLayer('airspace-labels')) return;
        const fade = (normal, weak) => (this.airspaceFocus == null ? normal : ['case', ['>', ['get', 'floor'], this.airspaceFocus + AIRSPACE_MARGIN], weak, normal]);
        this.map.setPaintProperty(AIRSPACE_ID, 'fill-opacity', fade(0.05, 0));
        this.map.setPaintProperty('airspace-lines', 'line-opacity', fade(1, 0.3));
        this.map.setPaintProperty('airspace-labels', 'text-opacity', fade(1, 0.4));
    }

    setAirspaces(geoJson) {
        this._setData(AIRSPACE_ID, geoJson);
    }

    /**
     * @param {Array} route - Waypoints, activeLeg is the index of the one ahead
     * @param {object|null} direct - { from, to } instead of the active leg
     */
    // Holding the route for a moment and then moving changes it. A normal swipe still moves the map.
    _setupRouteDrag(events) {
        const { map } = this;
        let held = null; // { index, isNew, x, y, neighbours, isActive }
        let timer = null;
        const stop = () => {
            clearTimeout(timer);
            if (held?.isActive) {
                map.dragPan.enable();
                this._setData('selection', []);
            }
            held = null;
        };
        const find = ({ x, y }, r, layers) => map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: layers.filter(id => map.getLayer(id)) });
        const start = ({ point, originalEvent }) => {
            stop();
            if (this.is3d || !events.canDragRoute?.() || originalEvent.touches?.length > 1 || originalEvent.button > 0) return;
            const feature = find(point, 22, ['waypoints'])[0] || find(point, 16, ['route'])[0];
            if (feature?.properties.index === undefined) return;
            const { index } = feature.properties;
            const isNew = feature.layer.id === 'route';
            const points = this.data.route.features.filter(f => f.geometry.type === 'Point').map(f => f.geometry.coordinates);
            held = { index, isNew, x: point.x, y: point.y, neighbours: [points[index - 1], points[isNew ? index : index + 1]], isActive: false };
            timer = setTimeout(() => {
                held.isActive = true;
                map.dragPan.disable();
                this.setSelection(map.unproject(point));
            }, 350);
        };
        const move = ({ point, lngLat }) => {
            if (!held) return;
            if (!held.isActive) {
                if (Math.hypot(point.x - held.x, point.y - held.y) > 8) stop();
                return;
            }
            held.hasMoved ||= Math.hypot(point.x - held.x, point.y - held.y) > 8;
            const [before, after] = held.neighbours;
            const at = [lngLat.lng, lngLat.lat];
            this._setData('selection', [toPoint(lngLat), { type: 'Feature', geometry: { type: 'LineString', coordinates: [before, at, after].filter(Boolean) }, properties: {} }]);
        };
        const end = ({ point, lngLat }) => {
            const done = held?.isActive && held.hasMoved ? held : null;
            stop();
            if (!done) return;
            const nearest = (name) => (this.extras[name] ? find(point, 22, [name])[0]?.properties.id : undefined);
            events.onRouteDrag({ index: done.index, isNew: done.isNew }, { lng: lngLat.lng, lat: lngLat.lat }, { fieldId: nearest('airfields'), pointId: nearest('points') });
        };
        for (const type of ['mousedown', 'touchstart']) map.on(type, start);
        for (const type of ['mousemove', 'touchmove']) map.on(type, move);
        for (const type of ['mouseup', 'touchend']) map.on(type, end);
        map.on('touchcancel', stop);
        window.addEventListener('blur', stop);
    }

    setRoute(route, activeLeg, direct, isFlying) {
        // Many changes of a flight don't concern the map
        const key = JSON.stringify([route, activeLeg, direct, isFlying]);
        if (key === this.routeKey) return;
        this.routeKey = key;
        // With places in between: the shortest way is not a straight line on the map, on 30 NM it is 60 m beside it
        const line = (a, b, state, extra) => ({
            type: 'Feature', geometry: { type: 'LineString', coordinates: samplePath([a, b], 3).map(p => [p.lng, p.lat]) }, properties: { state, ...extra }
        });
        const getState = (i) => (isFlying && !direct && i === activeLeg ? 'active' : '');
        const points = route.map((w, i) => toPoint(w, { name: w.label || w.name, ident: w.name, state: getState(i), index: i }));
        const lines = route.slice(1).map((w, i) => line(route[i], w, getState(i + 1), { index: i + 1 }));
        if (direct) {
            lines.push(line(direct.from, direct.to, 'active'));
            points.push(toPoint(direct.to, { name: direct.to.label || direct.to.name, ident: direct.to.name, state: 'active' }));
        }
        this._setData('route', [...lines, ...points]);
        this._filterFieldLabels();
    }

    // Airfields on the route already carry the label of their waypoint
    _filterFieldLabels() {
        if (!this.map.getLayer('airfield-labels')) return;
        const names = (this.data.route?.features || []).map(f => f.properties.ident).filter(Boolean);
        this.map.setFilter('airfield-labels', ['all', FIELD_FILTER, ['!', ['in', ['get', 'ident'], ['literal', names]]]]);
    }

    // from: where measuring has begun, with a line to the position
    setSelection(position, from = null) {
        const line = from && position && { type: 'Feature', geometry: { type: 'LineString', coordinates: [[from.lng, from.lat], [position.lng, position.lat]] }, properties: {} };
        this._setData('selection', position ? [toPoint(position), ...(line ? [line] : [])] : []);
    }

    // { lng, lat, rating, label }
    setMetars(list) {
        this._setData('metars', list.map(m => toPoint(m, { rating: m.rating, label: m.label })));
    }

    setTrack(coordinates) {
        const hasTrack = coordinates.length > 1;
        this._setData('track', hasTrack ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: {} }] : []);
        if (!hasTrack) this.setReplay(null);
    }

    // Several flights at once
    setTracks(lines) {
        this._setData('track', lines.length ? [{ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: lines }, properties: {} }] : []);
    }

    // Position in the debriefing, gray like every position that isn't live
    setReplay(position) {
        if (!position) {
            this.replayMarker?.remove();
            return;
        }
        this.replayMarker ??= createAircraftMarker('plane', true);
        this.replayMarker.setLngLat([position.lng, position.lat]).setRotation(position.track ?? 0).addTo(this.map);
    }

    showPoints(points, maxZoom = 11) {
        if (!points.length) return;
        this._setFollowing(false);
        const bounds = new maplibregl.LngLatBounds();
        points.forEach(p => bounds.extend([p.lng, p.lat]));
        // Below the displays, which are only there in flight
        const top = this.hasDisplays ? Math.min(170, this.map.getContainer().clientHeight * 0.35) : 60;
        this.map.fitBounds(bounds, { padding: { top, bottom: this.hasDisplays ? 80 : 50, left: 50, right: 50 }, maxZoom, animate: false });
    }

    // URL functions (z, x, y) for storing tiles ahead
    getBaseTileUrl() {
        const template = this.map.getSource('openmaptiles')?.tiles?.[0];
        return template ? fillTemplate(template) : null;
    }

    getChartTileUrls(hasGlider = false) {
        const { icao, glider } = OFFICIAL_CHARTS;
        return [icao, ...(hasGlider ? [glider] : [])].map(layer => fillTemplate(getOfficialUrl(layer)));
    }

    // --- Charts ---

    isChartVisible(id) {
        return this.visibleCharts.has(id);
    }

    async setChartVisible(id, visible) {
        if (visible) this.visibleCharts.add(id);
        else this.visibleCharts.delete(id);
        this._updateNames();
        const chart = this.charts.find(other => other.id === id);
        if (visible && chart) await this._drawChart(chart);
        if (chart?.corners) this.map.setLayoutProperty(`lyr-${id}`, 'visibility', this.isChartVisible(id) ? 'visible' : 'none');
    }

    /**
     * Shows exactly these charts, for a phase of the flight. Without them it is the normal map again.
     * An official chart that the pilot has switched on by hand stays.
     */
    setCharts({ icao = false, glider = false, charts = [] } = {}) {
        for (const [name, isOn] of Object.entries({ icao, glider })) {
            if (isOn && !this.extras[name]) {
                this.setExtra(name, true);
                this.phaseExtras.add(name);
            } else if (!isOn && this.phaseExtras.has(name)) this.setExtra(name, false);
        }
        const ids = new Set([...this.visibleCharts, ...charts]);
        for (const id of ids) {
            if (this.isChartVisible(id) !== charts.includes(id)) this.setChartVisible(id, charts.includes(id)).catch(err => console.error(err));
        }
        this.events.onChartsChange();
    }

    setChartOpacity(opacity) {
        this._saveLayers({ opacity });
        for (const { id } of this.charts.filter(chart => chart.corners)) this.map.setPaintProperty(`lyr-${id}`, 'raster-opacity', opacity);
    }

    async showChart(id) {
        const chart = this.charts.find(other => other.id === id);
        if (!chart) return;
        this._setFollowing(false);
        await this.setChartVisible(id, true);
        if (!chart.corners) return; // The error was reported
        const bounds = new maplibregl.LngLatBounds();
        chart.corners.forEach(corner => bounds.extend(corner));
        this.map.fitBounds(bounds, { padding: 24, animate: false });
    }

    _saveLayers(change) {
        this.layers = { ...this.layers, ...change };
        save(LAYERS_KEY, this.layers);
    }

    async _loadCharts() {
        let configs = [];
        try {
            const ids = await this.storage.getAllChartConfigNames();
            configs = (await Promise.all(ids.map(id => this.storage.getChartConfig(id)))).filter(c => !c.needsReview); // Nobody has checked their position yet
        } catch (err) {
            console.error('Could not read the saved charts:', err);
        }
        // "corners" are set once the chart is drawn. Hidden charts wait until they are switched on.
        this.charts = configs.map(config => ({ id: config.configId, title: placementTitle(config), config, corners: null }))
            .sort((a, b) => a.config.pdf_name.localeCompare(b.config.pdf_name) || (a.config.page || 1) - (b.config.page || 1));
        this.events.onChartsChange();
        for (const chart of [...this.charts]) {
            if (this.isChartVisible(chart.id)) await this._drawChart(chart);
        }
        await this._loadCircuits();
    }

    // The circuits printed on the charts. Reading them takes a moment for each new chart, never in flight.
    async _loadCircuits() {
        for (const chart of this.charts) {
            const { config } = chart;
            if (config.clip) continue; // Plans of parking areas
            try {
                let page = await this.storage.get('chart_images', getImageId(config));
                if (page?.circuitVersion !== CIRCUIT_VERSION && !this.hasDisplays) page = page ? await this._addCircuits(page, config) : await this._getPage(config);
                chart.circuits = page?.circuits ? placeCircuits(page.circuits, config, page.aspectRatio) : null;
            } catch (err) {
                console.warn(`The circuits of ${chart.title} could not be read:`, err); // Again with the next start
            }
        }
        if (this.charts.some(chart => chart.circuits)) this.events.onChartsChange();
    }

    // For charts that were converted before the app could read circuits, or read them worse
    async _addCircuits(record, config) {
        const pdf = await this._openPdf(config.pdf_name);
        const complete = { ...record, circuits: await readCircuits(await pdf.getPage(config.page || 1)), circuitVersion: CIRCUIT_VERSION };
        pdf.destroy();
        await this.storage.put('chart_images', complete);
        return complete;
    }

    async _openPdf(name) {
        const blob = await this.storage.getPDF(name);
        if (!blob) throw new Error('The PDF is not stored on this device');
        await loadPdfJs();
        return pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
    }

    // Converts the PDFs of hidden charts too, so switching them on in flight is quick
    async prepareCharts() {
        for (const { title, config } of this.charts) {
            try {
                if (!await this.storage.has('chart_images', getImageId(config))) await this._getPage(config);
            } catch (err) {
                console.error(`Could not prepare ${title}:`, err);
            }
        }
    }

    _drawChart(chart) {
        if (chart.drawing) return chart.drawing;
        const setLoading = (isLoading) => {
            chart.isLoading = isLoading;
            this.events.onChartsChange();
        };
        const timer = setTimeout(() => setLoading(true), 300); // Converted charts appear at once
        chart.drawing = this._addChart(chart).catch((err) => {
            console.error(`Could not show ${chart.title}:`, err);
            this.charts = this.charts.filter(other => other !== chart);
            this.events.onChartError(chart.title);
            this.events.onChartsChange();
        }).finally(() => {
            clearTimeout(timer);
            if (chart.isLoading) setLoading(false);
        });
        return chart.drawing;
    }

    async _addChart(chart) {
        const { id, config } = chart; // One PDF can be placed several times
        const { image, aspectRatio } = await this._getPage(config);
        const url = URL.createObjectURL(image);
        const corners = getChartCorners(config, aspectRatio);
        // The plan of an airfield lies above the chart of its surroundings, and an enlarged part above that plan
        const size = getChartSize(corners);
        const above = this.charts.filter(c => c.corners && getChartSize(c.corners) <= size).sort((a, b) => getChartSize(b.corners) - getChartSize(a.corners))[0];
        this.map.addSource(`src-${id}`, { type: 'image', url, coordinates: corners });
        this.map.addLayer({
            id: `lyr-${id}`,
            type: 'raster',
            source: `src-${id}`,
            layout: { visibility: this.isChartVisible(id) ? 'visible' : 'none' },
            paint: { 'raster-opacity': this.layers.opacity, 'raster-fade-duration': 0 }
        }, above ? `lyr-${above.id}` : AIRSPACE_ID); // Below the flight data and the aircraft, which must never be covered
        chart.corners = corners;
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }

    // A page of a PDF as an image. Drawing a PDF is expensive, so it only happens once.
    async _getPage(config) {
        const id = getImageId(config);
        const saved = await this.storage.get('chart_images', id);
        if (saved) return saved;
        const pdf = await this._openPdf(config.pdf_name);
        const page = await pdf.getPage(config.page || 1);
        const { width, height } = page.getViewport({ scale: 1 });
        const { canvas, ...paper } = await drawPage(page, config.clip, config.clip ? CHART_SIZE : 2 * Math.max(width, height));
        const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        const circuits = config.clip ? null : await readCircuits(page).catch(err => console.warn('The circuits could not be read:', err));
        pdf.destroy();
        const record = { id, image, aspectRatio: paper.width / paper.height, circuits, circuitVersion: circuits === undefined ? 0 : CIRCUIT_VERSION };
        await this.storage.put('chart_images', record).catch(err => console.warn('The chart image was not stored:', err));
        return record;
    }
}

// The first page has the name of its PDF, so images from earlier versions still count
export function getImageId({ pdf_name: name, page = 1, clip }) {
    return page === 1 && !clip ? name : `${name}#${[page, ...(clip || [])].join(':')}`;
}

// About the area on the map, to compare charts
function getChartSize([a, , c]) {
    return Math.hypot(c[0] - a[0], (c[1] - a[1]) * 1.45);
}

function isInChartArea({ x, y, z }) {
    const toLng = (value) => (value / 2 ** z) * 360 - 180;
    const toLat = (value) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * value) / 2 ** z))) * 180) / Math.PI;
    return toLng(x + 1) > CHART_AREA.west && toLng(x) < CHART_AREA.east && toLat(y) > CHART_AREA.south && toLat(y + 1) < CHART_AREA.north;
}

function createAircraftMarker(shape, isStale) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = ICON_SIZE * 2;
    canvas.style.width = canvas.style.height = `${ICON_SIZE}px`;
    canvas.className = 'aircraft-marker';
    canvas.getContext('2d').putImageData(drawAircraftIcon(shape, isStale), 0, 0);
    return new maplibregl.Marker({ element: canvas, rotationAlignment: 'map' });
}

// Small fields only appear once there is space for them
const FIELD_FILTER = ['>=', ['zoom'], ['match', ['get', 'size'], 3, 5, 2, 7, 1, 8, 10]];

const toPoint = ({ lng, lat }, properties = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties });

function drawWindArrow() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 48;
    const context = canvas.getContext('2d');
    context.lineCap = context.lineJoin = 'round';
    for (const [color, width] of [['#ffffff', 11], ['#0b1015', 5]]) {
        context.strokeStyle = color;
        context.lineWidth = width;
        context.beginPath();
        for (const [x, y] of [[24, 41], [24, 8]]) context.lineTo(x, y);
        context.moveTo(13, 20);
        for (const [x, y] of [[24, 8], [35, 20]]) context.lineTo(x, y);
        context.stroke();
    }
    return context.getImageData(0, 0, 48, 48);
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
