// What the aircraft can do: power settings, climb and descent, gliding. No access to the page or the network.

import { destination, distance, normalize, windTriangle } from './nav.js';

const FEET_PER_NM = 6076.12;
const CIRCUIT_HEIGHT = 1000; // ft above the airfield, where the descent ends
const USUAL_SLOPE = 300; // ft per NM, if the aircraft has no numbers
const FINAL = 3; // NM, the descent from the height of the circuit

/**
 * Cruise speed and fuel flow at an altitude. Between two power settings the values are mixed, outside of them the
 * closest one counts. Without power settings it is the fixed value of the aircraft.
 */
export function getCruise(aircraft, altitude) {
    const fixed = { tas: aircraft?.tas || null, flow: aircraft?.fuelFlow || null };
    const rows = (aircraft?.powerSettings || []).filter(r => r.altitude !== null && r.tas && r.flow).sort((a, b) => a.altitude - b.altitude);
    if (!rows.length) return fixed;
    const upper = rows.findIndex(r => r.altitude >= altitude);
    if (upper === 0) return { tas: rows[0].tas, flow: rows[0].flow };
    if (upper === -1) return { tas: rows.at(-1).tas, flow: rows.at(-1).flow };
    const [a, b] = [rows[upper - 1], rows[upper]];
    const share = (altitude - a.altitude) / (b.altitude - a.altitude);
    return { tas: a.tas + (b.tas - a.tas) * share, flow: a.flow + (b.flow - a.flow) * share };
}

/**
 * Climb and descent as distances along the route
 * @param {{ from: number, to: number }} elevation - Of the airfields in ft
 * @returns {{ minutes, distance, flow, descentDistance }|null} null if the aircraft has no climb data. Without a descent
 *   rate descentDistance is null.
 */
export function getClimb(aircraft, altitude, elevation, groundSpeed, total) {
    if (!aircraft?.climbRate || !aircraft.climbSpeed || elevation.from === null) return null;
    let up = Math.max(0, altitude - elevation.from);
    const down = elevation.to === null ? 0 : Math.max(0, altitude - elevation.to - CIRCUIT_HEIGHT);
    const climbDistance = (feet) => (feet / aircraft.climbRate / 60) * aircraft.climbSpeed;
    let descentDistance = aircraft.descentRate && elevation.to !== null ? (down / aircraft.descentRate / 60) * groundSpeed : null;
    const needed = climbDistance(up) + (descentDistance || 0);
    const isShort = needed > total && needed > 0;
    if (isShort) { // The planned altitude isn't reached
        up *= total / needed;
        descentDistance = descentDistance && (descentDistance * total) / needed;
    }
    return { minutes: up / aircraft.climbRate, distance: climbDistance(up), flow: aircraft.climbFlow || null, descentDistance, isShort };
}

/**
 * Altitude of the plan at a place of the route: climb, cruise and descent. A short route doesn't reach the cruise.
 * @param {object} way - { from, to: elevation of both airfields in ft|null, flown, left: NM since the departure and to the end,
 *   limits: see getLimits() }
 */
export function getPlannedAltitude(aircraft, altitude, { from, to, flown, left, limits = [] }) {
    const up = aircraft?.climbRate && aircraft.climbSpeed ? (aircraft.climbRate * 60) / aircraft.climbSpeed : USUAL_SLOPE;
    const speed = getCruise(aircraft, altitude).tas;
    const down = aircraft?.descentRate && speed ? (aircraft.descentRate * 60) / speed : USUAL_SLOPE;
    // Descends before a maximum and climbs again after it. A minimum comes last, it is usually there because of the terrain.
    let wanted = altitude;
    for (const { d, max } of limits) if (max !== null) wanted = Math.min(wanted, max + (flown < d ? down * (d - flown) : up * (flown - d)));
    for (const { d, min } of limits) if (min !== null) wanted = Math.max(wanted, min - (flown < d ? up * (d - flown) : down * (flown - d)));
    return Math.min(wanted, from === null ? Infinity : from + up * flown, to === null ? Infinity : Math.max(to, to + CIRCUIT_HEIGHT + down * (left - FINAL)));
}

// Minimum and maximum altitudes of the waypoints between departure and destination: [{ d (NM from the start), min, max, waypoint }]
export function getLimits(route) {
    let d = 0;
    return route.slice(1, -1).map((waypoint, i) => {
        d += distance(route[i], waypoint);
        return { d, min: waypoint.minAltitude ?? null, max: waypoint.maxAltitude ?? null, waypoint };
    }).filter(l => l.min !== null || l.max !== null);
}

// Position "d" NM after the start of the route
export function pointAt(legs, d) {
    let left = d;
    for (const leg of legs) {
        if (left <= leg.distance) return destination(leg.from, leg.course, left);
        left -= leg.distance;
    }
    return legs.length ? legs.at(-1).to : null;
}

/**
 * The last moment to turn around and still be back at the departure with the reserve, before the end of twilight
 * @param {Array} legs - Of the plan, with groundSpeed, minutes and wind
 * @param {number} limit - Minutes in the air that are available
 * @returns {{ minutes, distance }|null} null if it is possible to return from everywhere on the route
 */
export function getPointOfReturn(legs, tas, limit) {
    const start = legs[0]?.from;
    let elapsed = 0;
    let flown = 0;
    const STEP = 1; // NM
    for (const leg of legs) {
        const steps = Math.max(1, Math.ceil(leg.distance / STEP));
        for (let i = 1; i <= steps; i++) {
            const position = destination(leg.from, leg.course, (leg.distance * i) / steps);
            const home = distance(position, start);
            const time = elapsed + (leg.minutes * i) / steps;
            const back = home < 0.5 ? { groundSpeed: tas } : windTriangle(normalize(bearingTo(position, start)), tas, leg.wind || { dir: 0, speed: 0 });
            const homeMinutes = back ? (home / back.groundSpeed) * 60 : Infinity;
            if (time + homeMinutes > limit) {
                const before = (i - 1) / steps;
                return { minutes: elapsed + leg.minutes * before, distance: flown + leg.distance * before };
            }
        }
        elapsed += leg.minutes;
        flown += leg.distance;
    }
    return null;
}

const rad = (d) => (d * Math.PI) / 180;
function bearingTo(a, b) {
    const dLng = rad(b.lng - a.lng);
    return (Math.atan2(Math.sin(dLng) * Math.cos(rad(b.lat)),
        Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLng)) * 180) / Math.PI;
}

/**
 * How far the aircraft can glide in every direction before it meets the ground
 * @param {Function} getGround - async (position) => ft, null if unknown
 * @returns {Promise<Array|null>} Ring of [lng, lat], null if the terrain is unknown or the aircraft is on the ground
 */
export async function getGlideRing({ lng, lat }, altitude, aircraft, wind, getGround, { directions = 36, step = 0.4, margin = 200, maxDistance = 25 } = {}) {
    const here = await getGround({ lng, lat });
    if (here === null || altitude - here < 300 || !aircraft?.glideRatio) return null;
    const speed = aircraft.glideSpeed || 65;
    const ring = await Promise.all(Array.from({ length: directions }, async (_, i) => {
        const direction = (i * 360) / directions;
        const solution = windTriangle(direction, speed, wind || { dir: 0, speed: 0 });
        if (!solution) return [lng, lat];
        const lossPerNm = (FEET_PER_NM / aircraft.glideRatio) * (speed / solution.groundSpeed);
        let reached = 0;
        for (let d = step; d <= maxDistance; d += step) {
            const position = destination({ lng, lat }, direction, d);
            const ground = await getGround(position);
            if (altitude - d * lossPerNm < (ground ?? here) + margin) break;
            reached = d;
        }
        const end = destination({ lng, lat }, direction, reached);
        return [end.lng, end.lat];
    }));
    return [...ring, ring[0]];
}

/**
 * Standard circuit for a runway direction
 * @param {{ lng, lat }} center - Of the runway
 * @param {number} length - Of the runway in m
 * @param {'left'|'right'} side
 * @returns {{ line: Array, labels: Array }} line as [lng, lat]
 */
export function getCircuit(center, heading, length, side = 'left') {
    const half = length / 1852 / 2;
    const out = normalize(heading + (side === 'left' ? -90 : 90));
    const threshold = destination(center, heading + 180, half);
    const end = destination(center, heading, half);
    const upwind = destination(end, heading, 0.6);
    const crosswind = destination(upwind, out, 0.9);
    const base = destination(destination(threshold, heading + 180, 0.8), out, 0.9);
    const final = destination(threshold, heading + 180, 0.8);
    const at = ({ lng, lat }) => [lng, lat];
    const middle = (a, b) => ({ lng: (a.lng + b.lng) / 2, lat: (a.lat + b.lat) / 2 });
    return {
        line: [threshold, end, upwind, crosswind, base, final, threshold].map(at),
        labels: [['Downwind', middle(crosswind, base)], ['Base', middle(base, final)], ['Final', middle(final, threshold)]]
            .map(([name, position]) => ({ name, ...position }))
    };
}

// The end of a runway with the most headwind, the longest runway counts if the wind doesn't decide
export function chooseRunway(field, wind) {
    const ends = field.runways.flatMap(r => r.ends.filter(e => e.heading !== null).map(end => ({ ...end, runway: r })));
    if (!ends.length) return null;
    const headwind = (end) => (wind?.dir == null ? 0 : wind.speed * Math.cos(((wind.dir - end.heading) * Math.PI) / 180));
    return ends.reduce((best, end) => {
        const difference = headwind(end) - headwind(best);
        return difference > 1 || (Math.abs(difference) <= 1 && end.runway.length > best.runway.length) ? end : best;
    });
}

/**
 * How the last part before the landing was flown
 * @param {Array} points - Track points, see recorder.js
 * @param {number} landing - Time in ms
 * @param {{ field, runwayEnd }} place - The airfield, if known
 */
export function rateApproach(points, landing, field) {
    const end = points.findLastIndex(p => p[0] <= landing);
    if (end < 5) return null;
    // The recorded landing is the moment the aircraft is slow. It touched down where the height stopped changing.
    const floor = points[end][3];
    let touch = end;
    while (touch > 0 && points[touch - 1][4] !== null && points[touch - 1][3] !== null && floor !== null &&
        points[touch - 1][3] < floor + 25 && landing - points[touch - 1][0] < 90000) touch--;
    const down = points[touch];
    const at = (p) => ({ lng: p[1], lat: p[2] });
    const final = [];
    for (let i = touch; i >= 0; i--) {
        const d = distance(at(points[i]), at(down));
        if (d > 2 || down[0] - points[i][0] > 240000) break;
        final.unshift({ d, altitude: points[i][3], speed: points[i][4] });
    }
    const lastMile = final.filter(p => p.d > 0.15 && p.d <= 1 && p.speed !== null);
    if (lastMile.length < 4) return null;
    const speeds = lastMile.map(p => p.speed);
    const result = {
        speed: speeds.reduce((a, b) => a + b) / speeds.length,
        spread: Math.max(...speeds) - Math.min(...speeds),
        slope: null, touchdown: null, runway: null
    };
    const high = lastMile[0];
    if (high.altitude !== null && down[3] !== null && high.d > 0.4) {
        result.slope = (Math.atan2(high.altitude - down[3], high.d * FEET_PER_NM) * 180) / Math.PI;
    }
    const track = down[5];
    if (field && track !== null) {
        const ends = field.runways.flatMap(r => r.ends.filter(e => e.heading !== null && e.lng !== undefined).map(e => ({ ...e, runway: r })));
        const used = ends.filter(e => Math.abs(normalize(e.heading - track + 180) - 180) < 25)
            .sort((a, b) => distance(a, at(down)) - distance(b, at(down)))[0];
        if (used && distance(used, at(down)) < 1.5) {
            result.runway = used.ident;
            result.touchdown = distance(used, at(down)) * 1852 * (Math.abs(normalize(bearingTo(used, at(down)) - used.heading + 180) - 180) > 90 ? -1 : 1);
            result.length = used.runway.length;
        }
    }
    return result;
}
