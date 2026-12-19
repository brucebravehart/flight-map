// Layers that need a connection: rain radar, satellite picture, measured wind of MeteoSwiss, gliders and light aircraft from the Open Glider Network.
// They are off until the pilot switches them on, always show how old they are, and stop while nobody sees them.

import { formatVisibility, formatWind, parseMetar } from './weather.js';
import { fromSwissGrid } from './../chartGeometry.js';
import { h, update } from './../ui.js';
import { app } from './context.js';
import { FEET, formatClock, normalize } from './nav.js';
import { format, formatNumber, unitOf } from './../units.js';

const RADAR = 'https://api.rainviewer.com/public/weather-maps.json';
const SATELLITE = 'https://maps.dwd.de/geoserver/dwd/wms';
const SATELLITE_LAYER = 'dwd:Satellite_meteosat_1km_euat_rgb_day_hrv_and_night_ir108_3h';
const TRAFFIC = 'https://live.glidernet.org/lxml.php';
const STATIONS = (name) => `https://data.geo.admin.ch/ch.meteoschweiz.messwerte-${name}/ch.meteoschweiz.messwerte-${name}_en.json`;
const MAX_STATION_AGE = 3600000; // ms, stations that stopped sending are left out
const INTERVAL = { radar: 300000, metars: 600000, stations: 600000, satellite: 1800000, traffic: 10000 };
const OLD = { radar: 1800000, metars: 5400000, stations: 2400000, satellite: 6 * 3600000, traffic: 60000 };
const MAX_TRAFFIC_AGE = 60; // s, older positions are left out
const NAMES = { radar: 'Rain', metars: 'METAR', stations: 'Measured wind', satellite: 'Satellite', traffic: 'Traffic' };
const HOUR = 3600000;

const METAR_AREAS = ['LS', 'LF', 'LI', 'LO', 'ED']; // Switzerland and its neighbours
const MAX_METAR_AGE = 2 * HOUR;

const state = { radar: {}, metars: {}, stations: {}, satellite: {}, traffic: {} }; // { timer, time, hasFailed }
let box = null;

async function loadRadar() {
    const { host, radar } = await (await get(RADAR)).json();
    const latest = radar.past.at(-1);
    app.map.setRaster('radar', `${host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`, { maxzoom: 7, opacity: 0.6 });
    return latest.time * 1000;
}

async function loadSatellite() {
    // One picture every three hours, ready a while later
    const last = Math.floor(Date.now() / (3 * HOUR)) * 3 * HOUR;
    for (const time of [last, last - 3 * HOUR, last - 6 * HOUR]) {
        const url = (box) => `${SATELLITE}?${new URLSearchParams({
            service: 'WMS', version: '1.3.0', request: 'GetMap', layers: SATELLITE_LAYER, styles: '', format: 'image/png', transparent: 'true',
            crs: 'EPSG:3857', width: 256, height: 256, time: new Date(time).toISOString()
        })}&bbox=${box}`;
        const response = await get(url('500000,5700000,1200000,6400000'));
        if (!response.headers.get('Content-Type')?.startsWith('image/')) continue;
        app.map.setRaster('satellite', url('{bbox-epsg-3857}'), { maxzoom: 9, opacity: 0.75 });
        return time;
    }
    throw new Error('No satellite picture');
}

/**
 * @param {string} text - XML of the Open Glider Network
 * @returns {Array} { lng, lat, altitude (ft), track, speed (kt), climb (ft/min), name, age (s) }
 */
export function parseTraffic(text) {
    return [...text.matchAll(/<m a="([^"]*)"/g)].map(([, row]) => {
        const v = row.split(',');
        const isNamed = !v[3].startsWith('_') && v[3] !== v[2] && !/^[0-9a-f]{8}$/.test(v[3]);
        return {
            lat: Number(v[0]), lng: Number(v[1]), name: isNamed ? v[3] : '', altitude: Number(v[4]) * FEET, age: Number(v[6]),
            track: Number(v[7]), speed: Number(v[8]) / 1.852, climb: Number(v[9]) * FEET * 60
        };
    }).filter(a => a.age >= 0 && a.age <= MAX_TRAFFIC_AGE && Number.isFinite(a.lat) && Number.isFinite(a.lng));
}

async function loadTraffic() {
    const view = app.map.map.getBounds().pad?.(0.1) ?? app.map.map.getBounds();
    const params = new URLSearchParams({ a: 0, b: view.getNorth().toFixed(3), c: view.getSouth().toFixed(3), d: view.getEast().toFixed(3), e: view.getWest().toFixed(3), z: 2 });
    const aircraft = parseTraffic(await (await get(`${TRAFFIC}?${params}`)).text());
    const fix = ['live', 'inaccurate'].includes(app.gps?.status) ? app.gps.fix : null;
    const own = fix?.altitude != null ? fix.altitude * FEET : null;
    app.map.setTraffic(aircraft.filter(a => a.speed > 15).map((a) => {
        // In flight the difference to the own height counts, like on a traffic display
        const relative = app.active && own !== null ? Math.round((a.altitude - own) / 100) : null;
        const height = relative === null ? formatNumber('altitude', a.altitude, { step: 100 }) : `${relative >= 0 ? '+' : '−'}${String(Math.abs(relative)).padStart(2, '0')}`;
        const trend = a.climb > 200 ? '↑' : a.climb < -200 ? '↓' : '';
        return { ...a, label: `${height}${trend}${a.name ? `\n${a.name}` : ''}`, isClose: relative !== null && Math.abs(relative) < 10 };
    }));
    return Date.now();
}

/**
 * Measured wind, mean and highest gust of 10 minutes
 * @param {object} wind - GeoJSON of MeteoSwiss in km/h, on the Swiss grid
 * @param {object} gusts - The same for the gusts
 * @returns {Array} { lng, lat, name, altitude (ft), speed, gust (kt)|null, dir, time (ms) }
 */
export function parseStations(wind, gusts) {
    const knots = (value) => (Number.isFinite(value) && value >= 0 && value < 500 ? value / 1.852 : null);
    const highest = new Map(gusts.features.map(f => [f.id, f.properties]));
    return wind.features.flatMap(({ id, geometry, properties: p }) => {
        const [lng, lat] = fromSwissGrid(geometry.coordinates);
        const speed = knots(p.value);
        const gust = highest.get(id)?.reference_ts === p.reference_ts ? knots(highest.get(id).value) : null;
        const time = Date.parse(p.reference_ts);
        if (speed === null || !Number.isFinite(p.wind_direction) || !Number.isFinite(time)) return [];
        return [{ lng, lat, name: p.station_name, altitude: Number(p.altitude) * FEET, speed, gust, dir: p.wind_direction, time }];
    });
}

async function loadStations() {
    const [wind, gusts] = await Promise.all(['windgeschwindigkeit-kmh-10min', 'wind-boeenspitze-kmh-10min'].map(async name => (await get(STATIONS(name))).json()));
    const stations = parseStations(wind, gusts);
    if (!stations.length) throw new Error('No measured wind');
    const latest = Math.max(...stations.map(s => s.time));
    app.map.setStations(stations.filter(s => latest - s.time < MAX_STATION_AGE).map(s => ({
        ...s, to: normalize(s.dir + 180), label: `${formatNumber('speed', s.speed)}${s.gust > s.speed + 3 ? `/${formatNumber('speed', s.gust)}` : ''} ${unitOf('speed')}`,
        details: `\n${s.name}\n${format('altitude', s.altitude, { step: 10 })}`
    })));
    return latest;
}

/**
 * A quick overview, not a decision: the limits are the usual ones for a look at the weather for VFR flights
 * @returns {'good'|'fair'|'poor'|'unknown'}
 */
export function rateMetar({ visibility, ceiling, hasThunderstorm }) {
    if (hasThunderstorm || (visibility !== null && visibility < 5000) || (ceiling !== null && ceiling < 1500)) return 'poor';
    if (visibility === null) return 'unknown';
    return visibility < 8000 || (ceiling !== null && ceiling < 3000) ? 'fair' : 'good';
}

async function loadMetars() {
    const route = (app.flight?.route || []).map(w => w.name).filter(name => /^[A-Z]{4}$/.test(name)).map(name => name.slice(0, 2));
    const text = await (await get(`https://metar.vatsim.net/${[...new Set([...METAR_AREAS, ...route])].join(',')}`)).text();
    const places = new Map(app.fields.all.map(f => [f.ident, f]));
    const reports = text.split('\n').map(line => parseMetar(line.trim())).filter(m => m && places.has(m.ident) && Date.now() - Date.parse(m.time) < MAX_METAR_AGE);
    if (!reports.length) throw new Error('No METAR');
    app.map.setMetars(reports.map((m) => {
        const { lng, lat } = places.get(m.ident);
        // Also in words, not only as a color
        const sight = [m.visibility !== null && formatVisibility(m.visibility), m.ceiling !== null && `${format('altitude', m.ceiling)} AGL`, m.hasThunderstorm && 'TS/CB'].filter(Boolean).join(', ');
        return { lng, lat, rating: rateMetar(m), label: [sight, m.wind && formatWind(m.wind)].filter(Boolean).join('\n') };
    }));
    return Math.max(...reports.map(m => Date.parse(m.time)));
}

async function get(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout?.(15000) });
    if (!response.ok) throw new Error(`${new URL(url).hostname}: ${response.status}`);
    return response;
}

const LOAD = { radar: loadRadar, metars: loadMetars, satellite: loadSatellite, stations: loadStations, traffic: loadTraffic };

async function refresh(name) {
    const s = state[name];
    clearTimeout(s.timer);
    if (!s.isOn || document.hidden) return;
    try {
        s.time = await LOAD[name]();
        s.hasFailed = false;
    } catch (err) {
        console.warn(`${name} could not be loaded:`, err);
        s.hasFailed = true;
    }
    if (!s.isOn) {
        if (name === 'stations') app.map.setStations([]); // Switched off while it was loading
        if (name === 'metars') app.map.setMetars([]);
        return;
    }
    if (name === 'metars' && s.hasFailed && !(Date.now() - s.time < MAX_METAR_AGE)) app.map.setMetars([]);
    if (name === 'stations' && s.hasFailed && !(Date.now() - s.time < 2 * OLD.stations)) app.map.setStations([]);
    // Old traffic would look like aircraft that are still there
    if (name === 'traffic' && s.hasFailed && !(Date.now() - s.time < OLD.traffic)) app.map.setTraffic([]);
    s.timer = setTimeout(() => refresh(name), s.hasFailed ? Math.max(30000, INTERVAL[name]) : INTERVAL[name]);
    render();
}

export function setLive(name, isOn) {
    const s = state[name];
    s.isOn = isOn;
    if (isOn) {
        s.time = null;
        s.hasFailed = false;
        refresh(name);
    } else {
        clearTimeout(s.timer);
        if (name === 'traffic') app.map.setTraffic([]);
        else if (name === 'stations') app.map.setStations([]);
        else if (name === 'metars') app.map.setMetars([]);
        else app.map.removeRaster(name);
    }
    render();
}

export const isLive = (name) => Boolean(state[name]?.isOn);

// What is shown and from when it is, always visible on the map
function render() {
    if (!box) return;
    const on = Object.entries(state).filter(([, s]) => s.isOn);
    update(box, { hidden: !on.length });
    box.replaceChildren(...on.map(([name, s]) => {
        const age = s.time ? Date.now() - s.time : null;
        const isOld = s.hasFailed || age > OLD[name];
        const text = age === null ? (s.hasFailed ? 'no connection' : 'loading…')
            : name === 'traffic' ? (s.hasFailed ? 'no connection' : 'incomplete, look outside') : `${formatClock(s.time)} UTC`;
        return h('span', { class: `live-chip ${isOld ? 'old' : ''}` }, `${NAMES[name]}: ${text}`);
    }));
}

export function setupLive(element) {
    box = element;
    document.addEventListener('visibilitychange', () => { if (!document.hidden) Object.keys(state).forEach(refresh); });
    setInterval(() => { if (!document.hidden && Object.values(state).some(s => s.isOn)) render(); }, 60000);
}
