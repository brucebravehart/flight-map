// METARs (VATSIM's mirror of the real reports) and the forecast of Open-Meteo. Both may be read by web apps.

import { distance, FEET, normalize } from './nav.js';
import { format, formatNumber, unitOf } from './../units.js';

// Pressure levels and their height in the standard atmosphere, in feet
const LEVELS = [[1000, 364], [950, 1773], [925, 2500], [900, 3243], [850, 4781], [800, 6394], [700, 9882], [600, 13801], [500, 18289]];
const HOUR = 3600000;

async function getJson(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Weather: ${response.status}`);
    return response.json();
}

/**
 * @returns {Promise<Array>} Decoded METARs, stations without one are left out
 */
export async function fetchMetars(idents) {
    if (!idents.length) return [];
    const response = await fetch(`https://metar.vatsim.net/${idents.join(',')}`);
    if (!response.ok) throw new Error(`METAR: ${response.status}`);
    return (await response.text()).split('\n').map(line => line.trim()).filter(Boolean).map(line => parseMetar(line)).filter(Boolean);
}

/**
 * Forecasts of the airfields, from the Norwegian weather service
 * @returns {Promise<Array>} { ident, time, raw }, the latest of each station
 */
export async function fetchTafs(idents) {
    if (!idents.length) return [];
    const response = await fetch(`https://api.met.no/weatherapi/tafmetar/1.0/taf.txt?icao=${idents.join(',')}`);
    if (!response.ok) throw new Error(`TAF: ${response.status}`);
    return parseTafs(await response.text());
}

export function parseTafs(text, now = new Date()) {
    const latest = new Map();
    for (const part of text.split('=')) {
        const raw = part.replace(/\s+/g, ' ').trim();
        const header = raw.match(/^(?:TAF )?(?:(?:AMD|COR) )?([A-Z]{4}) (\d{2})(\d{2})(\d{2})Z/);
        if (!header) continue;
        const time = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Number(header[2]), Number(header[3]), Number(header[4])));
        if (time - now > 24 * HOUR) time.setUTCMonth(time.getUTCMonth() - 1);
        const known = latest.get(header[1]);
        if (!known || Date.parse(known.time) <= time) latest.set(header[1], { ident: header[1], time: time.toISOString(), raw });
    }
    return [...latest.values()].filter(t => now - Date.parse(t.time) < 30 * HOUR);
}

// Every change on its own line
export const splitTaf = (raw) => raw.replace(/ (?=(?:PROB\d{2} )?(?:TEMPO|BECMG)|FM\d{6}|PROB\d{2} \d{4}\/)/g, '\n').replace(/(PROB\d{2})\n/g, '$1 ');

export function parseMetar(raw, now = new Date()) {
    const header = raw.match(/^(?:METAR |SPECI )?([A-Z]{4}) (\d{2})(\d{2})(\d{2})Z/);
    if (!header) return null;
    const text = raw.split(/ (?:TEMPO|BECMG|NOSIG|RMK)/)[0];

    const time = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Number(header[2]), Number(header[3]), Number(header[4])));
    if (time - now > 24 * HOUR) time.setUTCMonth(time.getUTCMonth() - 1);

    const wind = text.match(/ (VRB|\d{3})(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)/);
    const knots = (value) => Math.round(Number(value) * (wind[4] === 'MPS' ? 1.94384 : 1));
    const visibility = text.match(/ (\d{4})(?:NDV)?(?= |$)/);
    const isCavok = / CAVOK/.test(text);
    const ceilings = [...text.matchAll(/ (?:BKN|OVC|VV)(\d{3})/g)].map(m => Number(m[1]) * 100);
    const temperature = text.match(/ (M?\d{2})\/(M?\d{2})?/);
    const qnh = text.match(/ (?:Q(\d{4})|A(\d{4}))/);
    const celsius = (value) => Number(value.replace('M', '-'));
    return {
        ident: header[1],
        raw,
        time: time.toISOString(),
        wind: wind && { dir: wind[1] === 'VRB' ? null : Number(wind[1]), speed: knots(wind[2]), gust: wind[3] ? knots(wind[3]) : null },
        visibility: isCavok ? 10000 : visibility && (visibility[1] === '9999' ? 10000 : Number(visibility[1])),
        ceiling: ceilings.length ? Math.min(...ceilings) : null, // ft above the airfield, null: none reported
        temperature: temperature ? celsius(temperature[1]) : null,
        qnh: qnh && (qnh[1] ? Number(qnh[1]) : Math.round(qnh[2] * 0.338639)),
        hasThunderstorm: /[ +-](?:VC)?TS|CB/.test(text)
    };
}

/**
 * @param {Array} points - { lng, lat, time: Date } for which the forecast is needed
 * @param {number} altitude - For the wind, in feet
 * @returns {Promise<Array>} One forecast per point, null outside the forecast period
 */
export async function fetchForecast(points, altitude) {
    const times = points.map(p => p.time.getTime());
    const read = await loadForecast(points, new Date(Math.min(...times)), new Date(Math.max(...times)), altitude);
    return points.map((point, i) => read(i, point.time));
}

/**
 * Forecast for a period
 * @returns {Promise<Function>} (index of the place, Date) => forecast, null outside the forecast period
 */
export async function loadForecast(points, from, to, altitude) {
    const hour = (time) => new Date(time).toISOString().slice(0, 13) + ':00';
    const altitudes = points.map(p => p.altitude ?? altitude);
    const around = altitudes.map((feet) => {
        const upper = Math.max(1, LEVELS.findIndex(([, height]) => height >= feet));
        return feet > LEVELS.at(-1)[1] ? LEVELS.slice(-2) : LEVELS.slice(upper - 1, upper + 1);
    });
    const params = new URLSearchParams({
        latitude: points.map(p => p.lat.toFixed(3)).join(),
        longitude: points.map(p => p.lng.toFixed(3)).join(),
        hourly: [
            'temperature_2m', 'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'precipitation', 'weather_code',
            'cloud_cover_low', 'cloud_cover_mid', 'visibility', 'freezing_level_height',
            ...[...new Set(around.flat())].flatMap(([level]) => [`wind_speed_${level}hPa`, `wind_direction_${level}hPa`])
        ].join(),
        start_hour: hour(from.getTime()),
        end_hour: hour(to.getTime() + HOUR),
        wind_speed_unit: 'kn',
        timezone: 'UTC'
    });
    const answer = await getJson(`https://api.open-meteo.com/v1/forecast?${params}`);
    const places = Array.isArray(answer) ? answer : [answer];
    return (i, moment) => {
        const { hourly } = places[i];
        const index = hourly.time.findIndex(time => Math.abs(Date.parse(`${time}Z`) - moment) <= HOUR / 2);
        const get = (name) => (index < 0 ? null : hourly[name][index] ?? null);
        if (get('temperature_2m') === null) return null;
        const winds = around[i].map(([level]) => ({ dir: get(`wind_direction_${level}hPa`), speed: get(`wind_speed_${level}hPa`) }));
        const [low, high] = around[i].map(([, height]) => height);
        const freezing = get('freezing_level_height');
        return {
            time: moment.toISOString(), altitude: altitudes[i],
            wind: winds.some(w => w.speed === null) ? null : mixWinds(winds, Math.min(1, Math.max(0, (altitudes[i] - low) / (high - low)))),
            surfaceWind: { dir: get('wind_direction_10m'), speed: Math.round(get('wind_speed_10m')), gust: Math.round(get('wind_gusts_10m')) },
            temperature: Math.round(get('temperature_2m')),
            qnh: Math.round(get('pressure_msl')),
            pressure: get('pressure_msl'),
            lowCloud: get('cloud_cover_low'),
            midCloud: get('cloud_cover_mid'),
            visibility: get('visibility'),
            freezingLevel: freezing === null ? null : Math.round((freezing * FEET) / 100) * 100,
            precipitation: get('precipitation'),
            hasThunderstorm: get('weather_code') >= 95
        };
    };
}

// Mixes the wind vectors, the directions alone would fail around north
function mixWinds([a, b], share) {
    const part = (w, f) => w.speed * f((w.dir * Math.PI) / 180);
    const x = part(a, Math.sin) * (1 - share) + part(b, Math.sin) * share;
    const y = part(a, Math.cos) * (1 - share) + part(b, Math.cos) * share;
    return { dir: Math.round(normalize((Math.atan2(x, y) * 180) / Math.PI)), speed: Math.round(Math.hypot(x, y)) };
}

// Reasons for concern in VFR flight. Not a decision, the limits are the usual values for day VFR.
export function findWeatherIssues({ visibility, ceiling, lowCloud, precipitation, hasThunderstorm, gust }) {
    return [
        hasThunderstorm && 'thunderstorms',
        visibility !== null && visibility < 5000 && `visibility ${formatVisibility(visibility)}`,
        ceiling != null && ceiling < 1500 && `ceiling ${format('altitude', ceiling)}`,
        lowCloud > 70 && `low cloud ${lowCloud}%`,
        precipitation >= 0.5 && 'rain',
        gust >= 25 && `gusts ${format('speed', gust)}`
    ].filter(Boolean);
}

const MAX_REPORT_AGE = 5400000; // ms. Airfields report every 30 or 60 minutes, at night some stop.

// Already old when it was loaded. That the whole briefing gets old is an open point of its own.
export const isOldReport = (metar, briefing) => Date.parse(briefing?.loaded) - Date.parse(metar.time) > MAX_REPORT_AGE;
// A report describes the weather of now. For a flight later the forecast says more.
export const isReportForLater = (metar, briefing) => Date.parse(briefing?.offBlock) - Date.parse(metar.time) > 2 * MAX_REPORT_AGE;
export const getReports = (briefing) => (briefing?.metars || []).filter(m => !isOldReport(m, briefing) && !isReportForLater(m, briefing));

const MAX_SHIFT = 3600000; // ms, the forecast has a value for each hour

// Where the weather of the flight is needed: both ends, on the way and at the alternate
export function getWeatherPlaces({ route, alternate }) {
    const [start, end] = [route[0], route.at(-1)];
    const middle = route.length > 2 ? route[Math.floor((route.length - 1) / 2)] : { lng: (start.lng + end.lng) / 2, lat: (start.lat + end.lat) / 2 };
    return [start, middle, end, ...(alternate ? [alternate] : [])].map(({ lng, lat }) => ({ lng, lat }));
}

/**
 * The weather that was loaded, but only if it is for this departure and this route
 * @returns {object|null} flight.briefing
 */
export function getBriefing(flight) {
    const briefing = flight?.briefing;
    if (!briefing) return null;
    if (!briefing.offBlock) return briefing;
    if (flight.status !== 'planned') { // Once started, it is what the pilot has. But not for a new destination.
        const isSame = distance(flight.route.at(-1), briefing.points[2]) < 2;
        return isSame ? briefing : { ...briefing, places: { ...briefing.places, destination: null } };
    }
    if (!flight.route.length || Math.abs(Date.parse(flight.offBlock) - Date.parse(briefing.offBlock)) > MAX_SHIFT) return null;
    const places = getWeatherPlaces(flight);
    // The place on the way may move a little
    if (!places.every((p, i) => briefing.points[i] && distance(p, briefing.points[i]) < (i === 1 ? 20 : 2))) return null;
    if (flight.alternate || !briefing.alternate) return briefing;
    // The alternate was removed, so its weather doesn't matter any more
    const isNeeded = ({ ident }) => !briefing.onlyAlternate.includes(ident);
    const isEnd = ({ name }) => [flight.route[0].name, flight.route.at(-1).name].includes(name);
    return { ...briefing, forecasts: briefing.forecasts.filter(f => f.name !== briefing.alternate || isEnd(f)), metars: briefing.metars.filter(isNeeded), tafs: briefing.tafs.filter(isNeeded) };
}

// Texts are made when they are shown, because the units can change
export function describeWeatherIssues(briefing) {
    const { forecasts = [] } = briefing;
    return [
        ...getReports(briefing).map(m => [m.ident, findWeatherIssues({ ...m, gust: m.wind?.gust })]),
        ...forecasts.map(f => [`Forecast ${f.name}`, findWeatherIssues({ ...f, gust: f.surfaceWind.gust })])
    ].filter(([, list]) => list.length).map(([name, list]) => `${name}: ${list.join(', ')}`);
}

const formatMiles = (miles) => (miles >= 6 ? '6 mi or more' : `${miles.toFixed(1)} mi`);
export const formatVisibility = (meters) => (unitOf('distance') === 'mi' ? formatMiles(meters / 1609.344) : meters >= 10000 ? '10 km or more' : meters >= 5000 ? `${Math.round(meters / 1000)} km` : `${Math.round(meters / 100) * 100} m`);
export const formatWind = ({ dir, speed, gust }) => (speed === 0 ? 'calm'
    : `${dir === null ? 'variable' : `${String(dir || 360).padStart(3, '0')}°`} ${format('speed', speed)}${gust > speed ? `, gusts ${formatNumber('speed', gust)}` : ''}`);
