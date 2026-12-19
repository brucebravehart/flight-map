// Layers that need a connection: rain radar, satellite picture, gliders and light aircraft from the Open Glider Network.
// They are off until the pilot switches them on, always show how old they are, and stop while nobody sees them.

import { h, update } from './../ui.js';
import { app } from './context.js';
import { FEET, formatClock } from './nav.js';
import { formatNumber } from './../units.js';

const RADAR = 'https://api.rainviewer.com/public/weather-maps.json';
const SATELLITE = 'https://maps.dwd.de/geoserver/dwd/wms';
const SATELLITE_LAYER = 'dwd:Satellite_meteosat_1km_euat_rgb_day_hrv_and_night_ir108_3h';
const TRAFFIC = 'https://live.glidernet.org/lxml.php';
const INTERVAL = { radar: 300000, satellite: 1800000, traffic: 10000 };
const OLD = { radar: 1800000, satellite: 6 * 3600000, traffic: 60000 };
const MAX_TRAFFIC_AGE = 60; // s, older positions are left out
const NAMES = { radar: 'Rain', satellite: 'Satellite', traffic: 'Traffic' };
const HOUR = 3600000;

const state = { radar: {}, satellite: {}, traffic: {} }; // { timer, time, hasFailed }
let box = null;

async function loadRadar() {
    const { host, radar } = await (await get(RADAR)).json();
    const latest = radar.past.at(-1);
    app.map.setRaster('radar', `${host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`, { maxzoom: 7, opacity: 0.6, attribution: 'Radar © RainViewer' });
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
        app.map.setRaster('satellite', url('{bbox-epsg-3857}'), { maxzoom: 9, opacity: 0.75, attribution: 'Satellite © DWD, EUMETSAT' });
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

async function get(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout?.(15000) });
    if (!response.ok) throw new Error(`${new URL(url).hostname}: ${response.status}`);
    return response;
}

const LOAD = { radar: loadRadar, satellite: loadSatellite, traffic: loadTraffic };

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
    if (!s.isOn) return;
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
