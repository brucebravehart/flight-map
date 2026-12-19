// Airspaces: the Swiss CTR, TMA and FIZ from the federal geodata, and files in the OpenAir format.
// { id, name, type, lower, upper, polygons: [[[lng, lat], ...]], source }, limits are { value, unit: 'FL'|'AMSL'|'AGL' }

import { bearing, destination, distance, isInside, samplePath } from './nav.js';
import { t } from './../translate.js';
import { format as formatUnit } from './../units.js';

const IDENTIFY = 'https://api3.geo.admin.ch/rest/services/api/MapServer/identify';
// The CTA is left out: it covers the whole country from 2000 ft AGL and would warn all the time
const SWISS_LAYERS = ['luftraeume-kontrollzonen', 'luftraeume-nahkontrollbezirke', 'luftraeume-fluginformationszonen'];
const SWISS_EXTENT = '5.8,45.7,10.6,47.9';
const PAGE_SIZE = 50;

export async function downloadSwissAirspaces() {
    const layers = await Promise.all(SWISS_LAYERS.map(async (layer) => {
        const found = [];
        for (let offset = 0; ; offset += PAGE_SIZE) {
            const params = new URLSearchParams({
                geometryType: 'esriGeometryEnvelope', geometry: SWISS_EXTENT, mapExtent: SWISS_EXTENT, sr: 4326,
                layers: `all:ch.bazl.${layer}`, tolerance: 0, imageDisplay: '100,100,96', geometryFormat: 'geojson',
                limit: PAGE_SIZE, offset
            });
            const response = await fetch(`${IDENTIFY}?${params}`);
            if (!response.ok) throw new Error(`${layer}: ${response.status}`);
            const { results } = await response.json();
            found.push(...results);
            if (results.length < PAGE_SIZE) return found;
        }
    }));
    const spaces = layers.flat().map(({ id, layerBodId, geometry, properties: p }) => ({
        id: `${layerBodId}-${id}`,
        name: p.name,
        type: p.type,
        lower: { value: p.loli_value, unit: p.loli_type },
        upper: { value: p.upli_value, unit: p.upli_type },
        polygons: (geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]).map(rings => rings[0]),
        source: 'swiss'
    }));
    if (!spaces.length) throw new Error('No airspaces received');
    return spaces;
}

export function parseOpenAir(text, source) {
    const spaces = [];
    let current = null;
    let center = null;
    let direction = 1;
    const finish = () => {
        if (current?.points.length > 2 && current.lower && current.upper) {
            const { points, ...space } = current;
            spaces.push({ ...space, id: `${source}-${spaces.length}`, polygons: [points], source });
        }
        current = null;
    };
    const add = ({ lng, lat }) => current.points.push([lng, lat]);
    const arc = (from, to, startRadius, endRadius = startRadius) => {
        let sweep = (to - from) * direction;
        while (sweep <= 0) sweep += 360;
        const steps = Math.ceil(sweep / 5);
        for (let i = 0; i <= steps; i++) {
            add(destination(center, from + (direction * sweep * i) / steps, startRadius + ((endRadius - startRadius) * i) / steps));
        }
    };

    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\*.*$/, '').trim();
        const [, command, value] = line.match(/^(\S+)\s*(.*)$/) || [];
        if (!command) continue;
        if (command === 'AC') {
            finish();
            current = { type: value.toUpperCase(), name: value, points: [] };
            direction = 1;
        } else if (!current) {
            continue;
        } else if (command === 'AN') {
            current.name = value;
        } else if (command === 'AL') {
            current.lower = parseLimit(value);
        } else if (command === 'AH') {
            current.upper = parseLimit(value);
        } else if (command === 'V') {
            const [key, setting] = value.split('=').map(v => v.trim());
            if (key.toUpperCase() === 'X') center = parseOpenAirPosition(setting);
            if (key.toUpperCase() === 'D') direction = setting === '-' ? -1 : 1;
        } else if (command === 'DP') {
            const position = parseOpenAirPosition(value);
            if (position) add(position);
        } else if (command === 'DC' && center) {
            for (let angle = 0; angle <= 360; angle += 5) add(destination(center, angle, Number(value)));
        } else if (command === 'DA' && center) {
            const [radius, from, to] = value.split(',').map(Number);
            arc(from, to, radius);
        } else if (command === 'DB' && center) {
            const [from, to] = value.split(',').map(parseOpenAirPosition);
            if (from && to) arc(bearing(center, from), bearing(center, to), distance(center, from), distance(center, to));
        }
    }
    finish();
    return spaces;
}

function parseOpenAirPosition(text) {
    const match = text?.trim().toUpperCase().match(/^([\d.]+)(?::([\d.]+))?(?::([\d.]+))?\s*([NS])[\s,]*([\d.]+)(?::([\d.]+))?(?::([\d.]+))?\s*([EW])$/);
    if (!match) return null;
    const value = (d, m = 0, s = 0) => Number(d) + m / 60 + s / 3600;
    return {
        lat: value(match[1], match[2], match[3]) * (match[4] === 'S' ? -1 : 1),
        lng: value(match[5], match[6], match[7]) * (match[8] === 'W' ? -1 : 1)
    };
}

export function parseLimit(text) {
    const t = text.toUpperCase();
    if (/^(GND|SFC|0$)/.test(t)) return { value: 0, unit: 'AGL' };
    if (/UNL/.test(t)) return { value: 999, unit: 'FL' };
    const number = parseFloat(t.match(/[\d.]+/)?.[0]);
    if (Number.isNaN(number)) return null;
    if (/FL/.test(t)) return { value: number, unit: 'FL' };
    const feet = /\d\s*M(\s|$)/.test(t) ? number * 3.28084 : number;
    return { value: Math.round(feet), unit: /AGL|GND|SFC|ASFC/.test(t) ? 'AGL' : 'AMSL' };
}

/**
 * Limit as altitude in feet. Unknown ground counts as sea level for lower limits and as very high for
 * upper limits, so a warning is rather given too often than not at all.
 */
export function toAltitude(limit, { ground, qnh = 1013 }, isUpper) {
    if (limit.unit === 'FL') return limit.value * 100 + (qnh - 1013) * 27;
    if (limit.unit === 'AGL') return limit.value + (ground ?? (isUpper ? 15000 : 0));
    return limit.value;
}

export function isInAirspace(space, position, altitude, conditions = {}) {
    return altitude >= toAltitude(space.lower, conditions, false) && altitude <= toAltitude(space.upper, conditions, true) &&
        space.polygons.some(polygon => isInside(position, polygon));
}

/**
 * @param {Array} samples - { lng, lat, altitude, ground } along the way
 * @param {number} time - Areas of NOTAM and the DABS only count while they are active
 * @returns {Array} { space, sample } for the first sample in every airspace that is touched
 */
export function findCrossings(spaces, samples, qnh, time = Date.now()) {
    const way = getBounds(samples.map(s => [s.lng, s.lat]));
    return spaces.flatMap((space) => {
        if (!isActive(space, time)) return [];
        if (!isNear(space, way)) return [];
        const sample = samples.find(s => isInAirspace(space, s, s.altitude, { ground: s.ground, qnh }));
        return sample ? [{ space, sample }] : [];
    }).sort((a, b) => a.sample.d - b.sample.d);
}

export const isActive = ({ from, to }, time) => !(from && Date.parse(from) > time) && !(to && Date.parse(to) < time);

/**
 * Airspaces above and below a route, for the side view
 * @param {Array} samples - { lng, lat, d, ground } along the way
 * @returns {Array} [{ space, runs: [[{ d, lower, upper (ft) }, ...], ...] }], a run is a part of the route inside it
 */
export function findSections(spaces, samples, qnh, time = Date.now()) {
    const way = getBounds(samples.map(s => [s.lng, s.lat]));
    return spaces.flatMap((space) => {
        if (!isActive(space, time) || !isNear(space, way)) return [];
        const runs = [[]];
        for (const s of samples) {
            if (space.polygons.some(polygon => isInside(s, polygon))) {
                const conditions = { ground: s.ground, qnh };
                runs.at(-1).push({ d: s.d, lower: toAltitude(space.lower, conditions, false), upper: toAltitude(space.upper, conditions, true) });
            } else if (runs.at(-1).length) runs.push([]);
        }
        const found = runs.filter(run => run.length);
        return found.length ? [{ space, runs: found }] : [];
    });
}

/**
 * Airspaces over a route or close to it, in the order of the way
 * @param {number} margin - NM beside the route
 */
export function findNear(spaces, route, margin) {
    const around = [0, 45, 90, 135, 180, 225, 270, 315];
    const places = samplePath(route, 1).map(p => [p, ...around.map(direction => destination(p, direction, margin))]);
    const way = getBounds(places.flat().map(p => [p.lng, p.lat]));
    return spaces.filter(space => isNear(space, way)).map((space) => {
        const index = places.findIndex(list => list.some(p => space.polygons.some(polygon => isInside(p, polygon))));
        return { space, index };
    }).filter(({ index }) => index >= 0).sort((a, b) => a.index - b.index).map(({ space }) => space);
}

// Most airspaces are far away, comparing the bounds is enough for them
function isNear(space, way) {
    if (!bounds.has(space)) bounds.set(space, getBounds(space.polygons.flat()));
    const box = bounds.get(space);
    return !(box[0] > way[2] || box[2] < way[0] || box[1] > way[3] || box[3] < way[1]);
}

const bounds = new WeakMap(); // Airspace -> [west, south, east, north]

function getBounds(positions) {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [lng, lat] of positions) {
        box[0] = Math.min(box[0], lng);
        box[1] = Math.min(box[1], lat);
        box[2] = Math.max(box[2], lng);
        box[3] = Math.max(box[3], lat);
    }
    return box;
}

export const findAirspacesAt = (spaces, position) => spaces.filter(s => s.polygons.some(p => isInside(position, p)));

export function formatLimits({ lower, upper }) {
    const format = ({ value, unit }) => {
        if (unit === 'FL') return value === 999 ? 'unlimited' : `FL ${value}`;
        if (unit === 'AGL') return value === 0 ? 'GND' : `${formatUnit('altitude', value)} AGL`;
        return formatUnit('altitude', value);
    };
    return `${format(lower)} – ${format(upper)}`;
}

// Samples straight ahead for the warnings in flight
export function samplesAhead(position, track, groundSpeed, minutes) {
    return samplePath([position, destination(position, track, (groundSpeed * minutes) / 60)], 0.25);
}

export const describeAirspace = (space) => `${space.name}\n${formatLimits(space)}`;

// ft, about. From the ground up counts as 0, so it is never treated as far away.
const getFloor = ({ value, unit }) => (unit === 'FL' ? value * 100 : unit === 'AGL' ? 0 : value);

/**
 * @param {Function} isInactive - (space) => true for those that the pilot has marked
 */
export function airspacesToGeoJson(spaces, isInactive = () => false) {
    return {
        type: 'FeatureCollection',
        features: spaces.flatMap((space) => {
            const isOff = isInactive(space);
            const properties = {
                type: space.type, floor: getFloor(space.lower), label: describeAirspace(space) + (isOff ? `\n${t('Not active')}` : ''),
                isOnGround: space.lower.unit === 'AGL' && !space.lower.value, ...(isOff && { isInactive: true })
            };
            return space.polygons.map(polygon => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [polygon] }, properties }));
        })
    };
}
