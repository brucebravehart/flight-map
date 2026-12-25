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

// The climb on the route: the cruise climb, or the climb after take-off if it is the only one
export function getRouteClimb(aircraft) {
    const isCruise = Boolean(aircraft?.cruiseClimbRate);
    return { rate: (isCruise ? aircraft.cruiseClimbRate : aircraft?.climbRate) || null, speed: (isCruise && aircraft.cruiseClimbSpeed) || aircraft?.climbSpeed || null };
}

/**
 * Climb and descent as distances along the route
 * @param {{ from: number, to: number }} elevation - Of the airfields in ft
 * @param {number} last - Altitude before the descent
 * @returns {{ minutes, distance, flow, descentDistance }|null} null if the aircraft has no climb data. Without a descent
 *   rate descentDistance is null.
 */
export function getClimb(aircraft, altitude, elevation, groundSpeed, total, last = altitude) {
    const { rate, speed } = getRouteClimb(aircraft);
    if (!rate || !speed || elevation.from === null) return null;
    let up = Math.max(0, altitude - elevation.from);
    const down = elevation.to === null ? 0 : Math.max(0, last - elevation.to - CIRCUIT_HEIGHT);
    const climbDistance = (feet) => (feet / rate / 60) * speed;
    let descentDistance = aircraft.descentRate && elevation.to !== null ? (down / aircraft.descentRate / 60) * groundSpeed : null;
    const needed = climbDistance(up) + (descentDistance || 0);
    const isShort = needed > total && needed > 0;
    if (isShort) { // The planned altitude isn't reached
        up *= total / needed;
        descentDistance = descentDistance && (descentDistance * total) / needed;
    }
    return { minutes: up / rate, distance: climbDistance(up), flow: aircraft.climbFlow || null, descentDistance, isShort };
}

/**
 * Altitude of the plan at a place of the route: climb, cruise and descent. A short route doesn't reach the cruise.
 * @param {number|Array} levels - One altitude for the whole way, or see getLevels()
 * @param {object} way - { from, to: elevation of both airfields in ft|null, flown, left: NM since the departure and to the end }
 */
export function getPlannedAltitude(aircraft, levels, { from, to, flown, left }) {
    const list = Array.isArray(levels) ? levels : [{ d: Infinity, altitude: levels }];
    const climb = getRouteClimb(aircraft);
    const up = climb.rate && climb.speed ? (climb.rate * 60) / climb.speed : USUAL_SLOPE;
    const speed = getCruise(aircraft, Math.max(...list.map(l => l.altitude))).tas;
    const down = aircraft?.descentRate && speed ? (aircraft.descentRate * 60) / speed : USUAL_SLOPE;
    return Math.min(getLevelAt(list, flown, up, down, from), from === null ? Infinity : from + up * flown, to === null ? Infinity : Math.max(to, to + CIRCUIT_HEIGHT + down * (left - FINAL)));
}

// Climbs as soon as the last point is passed, and descends as late as possible. So it is never lower than necessary.
// If a leg is too short for the change, it goes on behind the point.
function getLevelAt([first, ...rest], flown, up, down, from) {
    if (flown <= first.d) return first.altitude;
    let [start, wanted] = [first.d, first.altitude];
    let reached = from === null ? first.altitude : Math.min(first.altitude, from + up * first.d);
    for (const { d, altitude, isLast } of rest) {
        const before = reached;
        const hold = Math.max(wanted, altitude); // A descent that was too short goes on first
        const at = (x) => {
            if (altitude >= before) return Math.min(altitude, before + up * x);
            return isLast ? Math.max(altitude, before - down * x) : Math.min(Math.max(hold, before - down * x), before, Math.max(before - down * x, altitude + down * (d - start - x)));
        };
        if (flown <= d) return at(flown - start);
        reached = at(d - start);
        [start, wanted] = [d, altitude];
    }
    return reached;
}

/**
 * Planned altitude of every point in ft, null for the departure. Points without their own have the one of the flight.
 * Flights from before had a minimum and a maximum instead.
 */
export const getAltitudes = ({ route, altitude }) => route.map((w, i) => (i ? w.altitude ?? Math.min(w.maxAltitude ?? Infinity, Math.max(w.minAltitude ?? 0, altitude)) : null));

/**
 * The same with the way to each point: [{ d (NM from the start), altitude, waypoint, isLast }]
 * isLast: an airfield where the flight ends. Its altitude is flown before the descent, so it counts from the point before.
 */
export function getLevels(flight) {
    const { route } = flight;
    const altitudes = getAltitudes(flight);
    let d = 0;
    return route.slice(1).map((waypoint, i) => {
        d += distance(route[i], waypoint);
        return { d, altitude: altitudes[i + 1], waypoint, isLast: i === route.length - 2 && Boolean(waypoint.fieldId) };
    });
}

// The altitude in which most of each leg is flown
export function getLegAltitudes(flight) {
    const levels = getLevels(flight);
    return levels.map(({ altitude, isLast }, i) => (i && !isLast ? Math.max(altitude, levels[i - 1].altitude) : altitude));
}

export const getTopAltitude = (flight) => (flight.route.length > 1 ? Math.max(...getAltitudes(flight).slice(1)) : flight.altitude);

// What to change for one altitude on the whole route
export const setOneAltitude = (flight, altitude) => ({ altitude, route: flight.route.map(({ altitude: _, minAltitude, maxAltitude, ...waypoint }) => waypoint) });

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
