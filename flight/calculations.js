// Flight plan, fuel, mass and balance, runway distances and the list of open points.
// Missing input gives null, never a guess.

import { app, getAircraft, getField, getLabel, getPilot } from './context.js';
import { estimateVariation, getAvailable } from './airfields.js';
import {
    bearing, densityAltitude, distance, formatClock, formatIcaoPosition, isInside, isNight, isaTemperature, normalize, sunTimes, windComponents, windTriangle
} from './nav.js';
import { getInformationAlong } from './official.js';
import { findUnknownLeg, hasNeighbours } from './neighbours.js';
import { getAltitudes, getClimb, getCruise, getLegAltitudes, getLevels, getPlannedAltitude, getRouteClimb, getTopAltitude } from './performance.js';
import { findBrokenRules } from './currency.js';
import { describeWeatherIssues, getBriefing, getReports } from './weather.js';
import { options } from './../options.js';
import { format } from './../units.js';

export const LOW_PROFILE = 500; // ft above the ground on the way, less is an open point

const DAY = 86400000;
const SOON = 30; // Days before a date of the aircraft runs out

// Dates and hours of the aircraft: [text, isSerious]
export function findMaintenance(aircraft, day) {
    const { maintenance = {} } = aircraft || {};
    const dates = [['insurance', 'Insurance'], ['annual', 'Annual check'], ['arc', 'ARC']].flatMap(([key, name]) => {
        if (!maintenance[key]) return [];
        const left = (Date.parse(maintenance[key]) + DAY - day) / DAY;
        return left <= 0 ? [[`${name} of the aircraft expired on ${maintenance[key]}`, true]] : left < SOON ? [[`${name} of the aircraft expires on ${maintenance[key]}`, false]] : [];
    });
    const { hours, nextCheck } = maintenance;
    const left = hours != null && nextCheck != null ? nextCheck - hours : null;
    return [...dates, ...(left === null || left > 5 ? [] : left <= 0 ? [['The next check of the aircraft is overdue', true]] : [[`Next check of the aircraft in ${left.toFixed(1)} hours`, false]])];
}
const CONTINGENCY = 0.05;

// Terrain belongs to a certain route
export const getRouteKey = (f) => JSON.stringify(f.route.map(w => [w.lng, w.lat]));

// Winds belong to a certain route, time and to the altitudes
export const getWindKey = (f) => JSON.stringify([f.route.map(w => [w.lng, w.lat]), getLegAltitudes(f), f.offBlock]);

const USUAL_VARIATION = 3; // About right for Switzerland, if the data isn't loaded

// Entered by the pilot, or the one of the place: { value, isKnown }
export function getVariation(flight, position) {
    const value = flight.variation ?? estimateVariation(app.fields.variations, position);
    return { value: value ?? USUAL_VARIATION, isKnown: value !== null };
}

/**
 * Altitude of the plan along the route, with climb and descent between the altitudes of the waypoints
 * @returns {{ at: Function, levels: Array, total: number }} at(NM) gives ft, levels: see getLevels()
 */
export function getAltitudeProfile(flight) {
    const { route } = flight;
    const aircraft = getAircraft(flight);
    const levels = getLevels(flight);
    const total = levels.at(-1)?.d ?? 0;
    const elevation = (waypoint) => getField(waypoint)?.elevation ?? null;
    const way = { from: elevation(route[0]), to: elevation(route.at(-1)) };
    return { levels, total, at: (d) => getPlannedAltitude(aircraft, levels.length ? levels : flight.altitude, { ...way, flown: d, left: total - d }) };
}

/**
 * Another altitude doesn't help where the aircraft still climbs or already descends
 * @returns {'climb'|'descent'|null} What the plan does at this place
 */
export function getSlopeAt(flight, d) {
    const { at, total } = getAltitudeProfile(flight);
    const [before, after] = [at(Math.max(0, d - 0.5)), at(Math.min(total, d + 0.5))];
    return Math.abs(after - before) < 50 ? null : after > before ? 'climb' : 'descent';
}

/**
 * @param {{ value: number, d: number }} least - See findLeastClearance()
 */
export function describeLowPlan(flight, { value, d }) {
    const slope = d == null ? null : getSlopeAt(flight, d);
    const where = d != null ? ` after ${format('distance', d)}` : '';
    const what = slope === 'climb' ? `The climb from ${flight.route[0].name}` : slope === 'descent' ? `The descent to ${flight.route.at(-1).name}` : 'The planned altitude';
    return value < 0 ? `${what} is below the ground${where}` : `${what} is only ${format('altitude', value, { step: 100, round: Math.floor })} above the ground${where}`;
}

// The clearance above the ground belongs to all of this
export const getProfileKey = (f) => JSON.stringify([getRouteKey(f), getAltitudes(f), f.aircraftId]);

// Climbs to a higher point on the way, in ft for each leg. The first climb doesn't count.
function getExtraClimb(flight, legs, included) {
    const { at, levels } = getAltitudeProfile(flight);
    const extra = legs.map(() => 0);
    if (isOneAltitude(levels)) return extra;
    let [climbed, start, last] = [0, 0, at(0)];
    legs.forEach((leg, i) => {
        const steps = Math.max(1, Math.ceil(leg.distance / 0.5));
        for (let k = 1; k <= steps; k++) {
            const altitude = at(start + (leg.distance * k) / steps);
            const rise = Math.max(0, altitude - last);
            climbed += rise;
            extra[i] += Math.max(0, Math.min(rise, climbed - included));
            last = altitude;
        }
        start += leg.distance;
    });
    return extra;
}

export const isOneAltitude = (levels) => levels.every(l => l.altitude === levels[0].altitude);

// Where the first climb ends. If the next point is lower, that can be below its altitude.
function getFirstTop({ at, levels, total }) {
    if (isOneAltitude(levels)) return levels[0].altitude;
    let d = 0;
    while (d < total && at(d + 0.25) > at(d) + 1) d += 0.25;
    return at(d);
}

export function computePlan(flight = app.flight) {
    const aircraft = getAircraft(flight);
    const altitudes = getLegAltitudes(flight);
    const hasForecast = flight.legWinds?.key === getWindKey(flight);
    let elapsed = 0;

    const legs = flight.route.slice(1).map((to, i) => {
        const from = flight.route[i];
        const leg = { from, to, distance: distance(from, to), course: bearing(from, to) };
        leg.information = getInformationAlong(from, to, leg.distance);
        const { tas, flow } = getCruise(aircraft, altitudes[i]);
        Object.assign(leg, { altitude: altitudes[i], tas, flow });
        leg.wind = flight.manualWind || (hasForecast && flight.legWinds.winds[i]) || null;
        // A flight around the airfield has no distance, only a time
        const isLocal = leg.distance < 0.1;
        const solution = tas && windTriangle(leg.course, tas, leg.wind || { dir: 0, speed: 0 });
        if (solution) {
            leg.magneticHeading = normalize(solution.heading - getVariation(flight, { lng: (from.lng + to.lng) / 2, lat: (from.lat + to.lat) / 2 }).value);
            leg.groundSpeed = solution.groundSpeed;
            leg.minutes = isLocal ? flight.localMinutes : (leg.distance / solution.groundSpeed) * 60;
        }
        return leg;
    });
    const isComplete = legs.length > 0 && legs.every(leg => leg.minutes);
    const total = legs.reduce((sum, leg) => sum + leg.distance, 0);
    const elevation = (waypoint) => getField(waypoint)?.elevation ?? null;
    const climb = isComplete && total > 1 ? getClimb(aircraft, getFirstTop(getAltitudeProfile(flight)), { from: elevation(flight.route[0]), to: elevation(flight.route.at(-1)) }, legs.at(-1).groundSpeed, total, altitudes.at(-1)) : null;
    // The climb is slower than the cruise. The difference is added where it happens.
    let climbLeft = climb?.distance || 0;
    const usual = getRouteClimb(aircraft);
    const extraClimb = climb ? getExtraClimb(flight, legs, climb.minutes * usual.rate) : [];
    const extraMinutes = extraClimb.reduce((sum, feet) => sum + feet, 0) / (usual.rate || 1);
    for (const [i, leg] of legs.entries()) {
        if (!leg.groundSpeed) continue;
        if (climbLeft > 0) {
            const part = Math.min(climbLeft, leg.distance);
            leg.minutes += Math.max(0, climb.minutes * (part / climb.distance) - (part / leg.tas) * 60);
            climbLeft -= part;
        }
        if (extraClimb[i]) leg.minutes += (extraClimb[i] / usual.rate) * Math.max(0, 1 - usual.speed / leg.tas);
        elapsed += leg.minutes;
        leg.eta = new Date(Date.parse(flight.offBlock) + elapsed * 60000);
    }
    const minutes = isComplete ? elapsed : null;
    const destination = flight.route.at(-1);
    const arrival = isComplete ? legs.at(-1).eta : null;

    let fuel = null;
    const { tas, flow } = legs.at(-1) || {}; // Also for the way to the alternate and the reserve
    if (isComplete && legs.every(leg => leg.flow)) {
        const climbFuel = climb ? ((climb.minutes + extraMinutes) / 60) * Math.max(0, (climb.flow || legs[0].flow) - legs[0].flow) : 0;
        const trip = legs.reduce((sum, leg) => sum + (leg.minutes / 60) * leg.flow, 0) + climbFuel;
        const reserveMinutes = isNight(arrival, destination) ? 45 : 30;
        fuel = {
            taxi: aircraft.taxiFuel || 0,
            trip,
            contingency: trip * CONTINGENCY,
            alternate: flight.alternate ? (distance(destination, flight.alternate) / tas) * flow : 0,
            reserve: (reserveMinutes / 60) * flow,
            reserveMinutes, flow
        };
        fuel.required = fuel.taxi + fuel.trip + fuel.contingency + fuel.alternate + fuel.reserve;
        if (flight.fuelOnBoard) {
            fuel.margin = flight.fuelOnBoard - fuel.required;
            fuel.endurance = ((flight.fuelOnBoard - fuel.taxi) / flow) * 60;
            fuel.atLanding = flight.fuelOnBoard - fuel.taxi - trip;
        }
    }
    return {
        legs, minutes, arrival, fuel, climb,
        distance: total,
        hasWind: legs.length > 0 && legs.every(leg => leg.wind)
    };
}

export function computeBalance(flight = app.flight, plan = computePlan(flight)) {
    const aircraft = getAircraft(flight);
    if (!aircraft?.emptyMass || !aircraft.emptyArm || !aircraft.fuelArm || flight.fuelOnBoard === null) return null;
    const loads = aircraft.stations.map((station, i) => ({ ...station, mass: flight.loads[i] || 0 }));
    const state = (liters) => {
        const items = [
            { mass: aircraft.emptyMass, arm: aircraft.emptyArm },
            ...loads,
            { mass: Math.max(0, liters) * (aircraft.fuelDensity || 0.72), arm: aircraft.fuelArm }
        ];
        const mass = items.reduce((sum, item) => sum + item.mass, 0);
        const arm = items.reduce((sum, item) => sum + item.mass * item.arm, 0) / mass;
        const hasEnvelope = aircraft.envelope?.length > 2;
        return { mass, arm, isInside: hasEnvelope ? isInside({ lng: arm, lat: mass }, aircraft.envelope) : null };
    };
    const atTakeoff = flight.fuelOnBoard - (aircraft.taxiFuel || 0);
    return {
        takeoff: state(atTakeoff),
        landing: plan.fuel ? state(atTakeoff - plan.fuel.trip) : null,
        zeroFuel: state(0),
        overloaded: loads.filter(load => load.max && load.mass > load.max),
        hasLoad: loads.some(load => load.mass > 0)
    };
}

// How much longer the distances to 50 ft get in percent, for take-off and landing: UK CAA Safety Sense Leaflet 7c.
// The flight manual of the aircraft can say something else, see aircraft.factors.
export const SURFACES = { hard: [0, 0], 'wet hard': [0, 15], 'dry grass': [20, 15], 'wet grass': [30, 35] };
export const SURFACE_NAMES = Object.keys(SURFACES);
export const TAILWIND = { percent: 20, per: 5 }; // For 10 % of the lift-off speed, here of a slow aircraft

/**
 * Only half of the headwind counts and one and a half times the tailwind, as usual for planning. Without a value of the
 * flight manual, headwind doesn't help.
 * @param {number} headwind - kt, negative is tailwind
 */
export function getWindFactor(headwind, factors = {}) {
    const isKnown = (f) => f?.percent != null && f.per > 0;
    if (headwind >= 0) return isKnown(factors.headwind) ? Math.max(0.5, 1 - (factors.headwind.percent / 100) * ((headwind * 0.5) / factors.headwind.per)) : 1;
    const { percent, per } = isKnown(factors.tailwind) ? factors.tailwind : TAILWIND;
    return 1 + (percent / 100) * ((-headwind * 1.5) / per);
}

/**
 * Take-off or landing distance and the runway for it
 * @param {'departure'|'destination'} which
 * @param {{ runway, end }} used - The runway the aircraft is on. Otherwise the chosen one, or the one with the most reserve.
 */
export function computeRunway(which, flight = app.flight, used = null) {
    const aircraft = getAircraft(flight);
    const field = getField(which === 'departure' ? flight.route[0] : flight.route.at(-1));
    const isTakeoff = which === 'departure';
    const index = isTakeoff ? 0 : 1;
    const base = isTakeoff ? aircraft?.takeoffDistance : aircraft?.landingDistance;
    if (!field || field.elevation === null) return null;

    const briefing = getBriefing(flight);
    const weather = briefing?.places?.[which];
    const report = getReports(briefing).find(m => m.ident === field.ident);
    const temperature = report?.temperature ?? weather?.temperature ?? null;
    const qnh = report?.qnh ?? weather?.qnh ?? null;
    const wind = report?.wind ?? weather?.surfaceWind ?? null;

    const rate = ({ runway, end }) => {
        const isSameField = [undefined, field.ident].includes(flight.surface[`${which}Field`]);
        const surface = (isSameField && flight.surface[which]) || (runway && /GR|TURF/i.test(runway.surface) ? 'dry grass' : 'hard');
        const parts = getWindParts(end, wind);
        const percent = aircraft?.factors?.surfaces?.[surface]?.[index] ?? SURFACES[surface][index];
        return {
            id: end ? `${field.ident} ${end.ident}` : '', runway, end, surface, ...parts,
            factor: (1 + percent / 100) * (parts.headwind === null ? 1 : getWindFactor(parts.headwind, aircraft?.factors)),
            available: runway ? getAvailable(end, runway, isTakeoff) : null
        };
    };
    const ends = field.runways.flatMap(runway => (runway.ends.length ? runway.ends : [null]).map(end => ({ runway, end })));
    const options = ends.map(rate);
    // With the surface of the runway itself. A surface that was entered belongs to one runway, so it doesn't change the choice.
    const best = options.reduce((a, b) => (!a || b.available.length / b.factor > a.available.length / a.factor ? b : a), null);
    const chosen = used ? rate(used) : options.find(o => o.id && o.id === flight.runwayEnds?.[which]) || best || rate({ runway: null, end: null });

    const result = { field, options, ...chosen, wind, temperature, qnh, densityAltitude: null, needed: null };
    if (temperature === null || qnh === null) return result;
    result.densityAltitude = densityAltitude(field.elevation, temperature, qnh);
    if (base) {
        const pressureAltitude = Math.max(0, field.elevation + (1013.25 - qnh) * 27);
        const warmer = Math.max(0, temperature - isaTemperature(pressureAltitude));
        const perStep = isTakeoff ? 1.1 : 1.05;
        result.needed = base * perStep ** (pressureAltitude / 1000) * perStep ** (warmer / 10) * chosen.factor * (isTakeoff ? 1.33 : 1.43);
    }
    return result;
}

// Gusts only count where they are bad
function getWindParts(end, wind) {
    if (!wind || (end?.heading == null && wind.speed)) return { headwind: null, crosswind: null };
    const strongest = Math.max(wind.speed, wind.gust || 0);
    if (!strongest) return { headwind: 0, crosswind: 0 };
    if (wind.dir === null) return { headwind: -strongest, crosswind: strongest }; // From any direction
    const steady = windComponents(end.heading, wind);
    const gust = windComponents(end.heading, { ...wind, speed: strongest });
    return { headwind: steady.headwind < 0 ? gust.headwind : steady.headwind, crosswind: Math.abs(gust.crosswind) };
}

/**
 * Landings of the last 90 days, needed to carry passengers
 */
export function countRecentLandings(now = Date.now()) {
    return app.logbook.filter(e => now - Date.parse(e.date) < 90 * DAY && Date.parse(e.date) <= now)
        .reduce((sum, e) => sum + (e.landingsDay || 0) + (e.landingsNight || 0), 0);
}

/**
 * What speaks against the flight or wasn't checked yet: [{ key, text, phase, isSerious, isTask }]
 * Tasks (do) can't be accepted, only done. Acceptance belongs to the key, so a changed value has to be accepted again.
 */
export function describeUnknownAirspaces({ route, alternate }) {
    const isLoaded = hasNeighbours(app.airspaces);
    const leg = route.length > 1 && findUnknownLeg(alternate ? [...route, alternate] : route, isLoaded);
    if (!leg) return '';
    return isLoaded ? `The app doesn't know all airspaces between ${leg.from.name} and ${leg.to.name}` : 'The airspaces of the neighbouring countries are not loaded';
}

const getAirfieldsKey = ({ route, alternate }) => [route[0], route.at(-1), alternate].map(w => w?.name ?? '').join(' ');

// What was checked belongs to the airfields of the flight at that time
export const setCheck = (flight, id, isDone) => ({
    ...flight.checks, [id]: isDone ? new Date().toISOString() : null, [`${id}Fields`]: isDone ? getAirfieldsKey(flight) : null, ...(id === 'filed' && { filedTime: isDone ? flight.offBlock : null })
});
export function isCheckedHere(flight, id) {
    if (!flight.checks[id]) return false;
    const now = getAirfieldsKey(flight);
    const then = flight.checks[`${id}Fields`] ?? now;
    // Without the alternate there is nothing new to read. But it is part of a filed flight plan.
    return then === now || (!flight.alternate && id !== 'filed' && then.startsWith(now));
}

export function findOpenPoints(flight = app.flight) {
    const aircraft = getAircraft(flight);
    const pilot = getPilot();
    const plan = computePlan(flight);
    const balance = computeBalance(flight, plan);
    const points = [];
    // place: where it is solved, see showPlace() in tasks.js. Every task needs one.
    const add = (phase, text, isSerious = false, key = text, place = null) => points.push({ phase, text, isSerious, key, place, isTask: false });
    const task = (phase, text, place, isSerious = false) => points.push({ phase, text, isSerious, key: text, place, isTask: true });

    if (flight.route.length < 2) task('plan', 'Plan the route', 'route');
    if (!aircraft) task('plan', 'Choose an aircraft', 'aircraft');
    else if (!getCruise(aircraft, getTopAltitude(flight)).tas) task('plan', 'Enter the cruise speed of the aircraft', 'aircraft-data');
    else if (!plan.minutes && flight.route.length > 1) {
        if (plan.legs.some(l => l.distance < 0.1)) task('plan', 'Enter the time in the air', 'route');
        else task('plan', 'The wind is too strong to fly this route', 'offBlock');
    }
    if (flight.route.length > 1 && flight.checks.phases !== getRouteKey(flight)) task('plan', 'Check the flight phases', 'phases');
    if (Date.parse(flight.offBlock) < Date.now() - 3600000) task('plan', 'The off-block time has passed', 'offBlock');
    if (plan.minutes && !plan.hasWind) add('plan', 'Times are calculated without wind');
    if (flight.route.length > 1 && !flight.alternate) add('plan', 'No alternate airfield chosen', false, undefined, 'alternate');
    const unknownAirspaces = describeUnknownAirspaces(flight);
    if (unknownAirspaces) add('plan', unknownAirspaces, true);
    const ground = flight.highestGround?.key === getRouteKey(flight) ? flight.highestGround.value : null;
    const { at, levels } = getAltitudeProfile(flight);
    const isUniform = isOneAltitude(levels);
    const top = getTopAltitude(flight);
    // Also the climb and the descent, near the airfields it is always less
    const least = flight.leastClearance?.key === getProfileKey(flight) ? flight.leastClearance : null;
    const isTooLow = flight.route.length > 1 && least !== null && least.value !== null && least.value < LOW_PROFILE && !(isUniform && ground !== null && flight.route.length > 1 && getTopAltitude(flight) - ground <= least.value);
    if (isTooLow) {
        add('plan', describeLowPlan(flight, least), true, `low-${least.key}`, 'side-view');
    } else if (isUniform && ground !== null && top < ground + 1000) {
        const height = top - ground;
        add('plan', height < 0 ? `Planned altitude is below the terrain (${format('altitude', ground, { step: 100, round: Math.ceil })})` : `Only ${format('altitude', height, { step: 100, round: Math.floor })} above the highest ground`, true, undefined, 'route');
    } else if (!isUniform && least?.value != null && least.value < 1000) {
        add('plan', `The altitudes of the waypoints leave only ${format('altitude', least.value, { step: 100, round: Math.floor })} above the ground`, true, undefined, 'route');
    }
    if (flight.route.length > 2) {
        // The way to a point can be too short for the climb or the descent
        for (const { d, altitude, waypoint } of levels.slice(0, -1)) {
            const planned = at(d);
            if (Math.abs(planned - altitude) <= 50) continue;
            add('plan', `${getLabel(waypoint)}: ${format('altitude', altitude)} is not possible, the plan is at ${format('altitude', planned, { step: 100 })}`, planned > altitude, undefined, 'route');
        }
    }
    const day = new Date(flight.offBlock);
    if (plan.arrival) {
        const { sunset, dusk } = sunTimes(plan.arrival, flight.route.at(-1));
        if (isNight(plan.arrival, flight.route.at(-1))) add('brief', `Arrival at night (twilight ends ${dusk ? formatClock(dusk) : '--'} UTC)`, true);
        else if (sunset && sunset - plan.arrival < 3600000) add('brief', `Less than 1 hour from arrival to sunset (${formatClock(sunset)} UTC)`);
    }

    const briefing = getBriefing(flight);
    const age = briefing ? (Date.now() - Date.parse(briefing.loaded)) / 3600000 : null;
    // Not a task, because without a connection it couldn't be done
    if (!briefing && flight.briefing) add('brief', 'Load the weather again, the departure or the route has changed', false, `weather-${flight.offBlock}-${getAirfieldsKey(flight)}`, 'weather');
    else if (age === null) add('brief', 'Weather not loaded, checked elsewhere?', false, undefined, 'weather');
    else if (age > 3) add('brief', `Weather is ${Math.round(age)} hours old`, false, `old-${briefing.loaded}`, 'weather');
    for (const issue of briefing ? describeWeatherIssues(briefing) : []) add('brief', issue);
    for (const { id, name } of OFFICIAL_CHECKS) {
        const checked = flight.checks[id];
        if (!checked || !isCheckedHere(flight, id)) task('brief', `Check ${name}`, `check-${id}`);
        else if (Math.abs(day - Date.parse(checked)) > 12 * 3600000) add('brief', `${name} checked more than 12 hours before the flight`, false, `${id}-${checked}`, `check-${id}`);
    }

    const { filed, filedTime } = flight.checks;
    if (filed && (!isCheckedHere(flight, 'filed') || (filedTime && Math.abs(day - Date.parse(filedTime)) > 30 * 60000))) {
        add('brief', 'The flight plan was filed for another time or route, change it there too', true, `filed-${flight.offBlock}-${getAirfieldsKey(flight)}`, 'filed');
    }

    if (flight.fuelOnBoard === null) task('preflight', 'Enter the fuel on board', 'fuel');
    else if (plan.fuel?.margin < 0) task('preflight', `${format('fuel', -plan.fuel.margin, { round: Math.ceil })} of fuel are missing`, 'fuel', true);
    if (aircraft?.usableFuel && flight.fuelOnBoard > aircraft.usableFuel) task('preflight', 'More fuel entered than the tanks hold', 'fuel', true);
    if (aircraft && flight.fuelOnBoard !== null) {
        if (!balance) add('preflight', 'Mass and balance data of the aircraft is missing, calculated on paper?', false, undefined, 'aircraft-data');
        else {
            if (!balance.hasLoad) task('preflight', 'Enter the load, at least the pilot', 'load');
            if (aircraft.mtom && balance.takeoff.mass > aircraft.mtom) task('preflight', `${format('mass', balance.takeoff.mass - aircraft.mtom, { round: Math.ceil })} too heavy for take-off`, 'load', true);
            if (balance.overloaded.length) task('preflight', `Too much load: ${balance.overloaded.map(s => s.name).join(', ')}`, 'load', true);
            const states = [balance.takeoff, balance.landing, balance.zeroFuel].filter(Boolean);
            if (states.some(s => s.isInside === false)) task('preflight', 'Center of gravity or mass outside the limits', 'balance', true);
            else if (states[0].isInside === null) add('preflight', 'Center of gravity can\'t be checked, the aircraft has no envelope', false, undefined, 'aircraft-data');
        }
    }
    for (const which of ['departure', 'destination']) {
        const r = computeRunway(which, flight);
        if (r?.needed && r.available && r.needed > r.available.length) {
            add('preflight', `${r.field.ident}: runway may be too short (${format('length', r.needed, { round: Math.ceil })} needed, ${format('length', r.available.length, { round: Math.floor })} available)`, true, undefined, 'runways');
        }
    }
    for (const [text, isSerious] of findMaintenance(aircraft, day)) add('preflight', text, isSerious);
    for (const defect of (aircraft?.defects || []).filter(d => !d.resolved)) add('preflight', `Open defect: ${defect.text}`, true);
    for (const [key, name] of [['ratingValid', 'Class rating'], ['medicalValid', 'Medical']]) {
        if (!pilot[key]) add('preflight', `${name}: expiry date not entered`, false, undefined, 'pilot');
        else if (Date.parse(pilot[key]) + DAY < day) task('preflight', `${name} expired`, 'pilot', true);
        else if (Date.parse(pilot[key]) - day < 30 * DAY) add('preflight', `${name} expires on ${pilot[key]}`);
    }
    if (flight.persons > 1 && countRecentLandings(day) < 3) add('preflight', `Passengers: only ${countRecentLandings(day)} of 3 landings in 90 days in the logbook`, true);
    for (const text of findBrokenRules(options.rules, aircraft, app.logbook, day.getTime())) add('preflight', text, true);
    if (!flight.checks.fit) task('preflight', 'Confirm that you are fit to fly', 'fit');
    return points.sort((a, b) => b.isSerious - a.isSerious);
}

export const OFFICIAL_CHECKS = [
    { id: 'notam', name: 'NOTAM', hint: 'Current notices: closed runways, new obstacles, active areas', url: 'https://notams.aim.faa.gov/notamSearch' },
    { id: 'dabs', name: 'DABS', hint: 'Daily map of the restricted and danger areas in Switzerland', url: 'https://www.skybriefing.com/o/dabs?today', label: 'Open today\'s' },
    { id: 'weather', name: 'Aviation weather (GAFOR, SIGMET)', hint: 'Official forecast for the flight routes, and weather warnings. Free account at skybriefing.', url: 'https://www.skybriefing.com/' },
    { id: 'airfields', name: 'Airfield information (AIP, opening hours, PPR)', hint: 'Is it open, and do you have to ask before you come (PPR)? The websites are with the airfields further down.' }
];

/**
 * ICAO flight plan text to copy into the filing service
 */
export function buildFlightPlanText(flight = app.flight) {
    const aircraft = getAircraft(flight);
    const plan = computePlan(flight);
    if (!plan.minutes) return null;
    const time = (date) => formatClock(date).replace(':', '');
    const hours = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(Math.round(minutes) % 60).padStart(2, '0')}`;
    const extra = [];
    const aerodrome = (waypoint, code) => {
        if (/^[A-Z]{4}$/.test(waypoint.name) && waypoint.fieldId) return waypoint.name;
        extra.push(`${code}/${formatIcaoPosition(waypoint)} ${waypoint.name}`);
        return 'ZZZZ';
    };
    const departure = aerodrome(flight.route[0], 'DEP');
    const destination = aerodrome(flight.route.at(-1), 'DEST');
    const alternate = flight.alternate ? ` ${aerodrome(flight.alternate, 'ALTN')}` : '';
    const via = flight.route.slice(1, -1).map(w => `DCT ${formatIcaoPosition(w)}`).join(' ');
    const date = flight.offBlock.slice(2, 10).replaceAll('-', '');
    return [
        `(FPL-${aircraft.registration.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}-VG`,
        `-${aircraft.type || 'ZZZZ'}/L-${aircraft.equipment || 'VY/S'}`,
        `-${departure}${time(flight.offBlock)}`,
        `-N${String(Math.round(getCruise(aircraft, getTopAltitude(flight)).tas)).padStart(4, '0')}VFR ${via ? `${via} DCT` : 'DCT'}`,
        `-${destination}${hours(plan.minutes)}${alternate}`,
        `-DOF/${date}${extra.length ? ` ${extra.join(' ')}` : ''}`,
        `-${plan.fuel?.endurance ? `E/${hours(plan.fuel.endurance)} ` : ''}P/${String(flight.persons).padStart(3, '0')}${getPilot().name ? ` C/${getPilot().name.toUpperCase()}` : ''})`
    ].join('\n');
}
