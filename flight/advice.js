// Comparisons that help to decide: cruising altitude, departure time, turn-back point, foehn, personal minimums

import { button, createProgressBar, field, h, toast } from './../ui.js';
import { options } from './../options.js';
import { computePlan, getRouteKey, getVariation, getWindKey } from './calculations.js';
import { app, getAircraft, getField, updateFlight } from './context.js';
import { formatClock, formatDuration, isNight, normalize, sunTimes, windComponents } from './nav.js';
import { getCruise, getLegAltitudes, getPointOfReturn, getTopAltitude, setOneAltitude } from './performance.js';
import { format } from './../units.js';
import { changeRoute } from './undo.js';
import { fetchForecast, findWeatherIssues, loadForecast, getBriefing, getReports } from './weather.js';

const HOUR = 3600000;
const PERIOD = 12; // Hours that are compared

// --- Cruising altitude ---

const middleOf = (a, b) => ({ lng: (a.lng + b.lng) / 2, lat: (a.lat + b.lat) / 2 });

async function compareAltitudes(flight) {
    const ground = flight.highestGround?.key === getRouteKey(flight) ? flight.highestGround.value : null;
    const lowest = Math.max(2500, ground === null ? 0 : ground + 1000);
    const base = Math.ceil((lowest - 500) / 1000) * 1000 + 500;
    const altitudes = [...new Set([getTopAltitude(flight), ...[0, 1, 2, 3, 4, 5].map(i => base + i * 1000)])].filter(a => a <= 12500 || a === getTopAltitude(flight)).sort((a, b) => a - b);
    const points = flight.route.slice(1).map((to, i) => ({ ...middleOf(flight.route[i], to), time: new Date(Date.parse(flight.offBlock) + HOUR / 2) }));
    return Promise.all(altitudes.map(async (altitude) => {
        const copy = { ...flight, ...setOneAltitude(flight, altitude), manualWind: null };
        const winds = (await fetchForecast(points, altitude)).map(f => f?.wind || null);
        if (!winds.every(Boolean)) return { altitude, plan: null };
        copy.legWinds = { key: getWindKey(copy), winds };
        return { altitude, winds, plan: computePlan(copy), clearance: ground === null ? null : altitude - ground };
    }));
}

/**
 * The usual VFR altitudes from 3000 ft above the ground: odd thousands + 500 ft to the east, even ones to the west (SERA.5005)
 * @param {Array} legs - [{ course (magnetic), distance }], the direction of the longer part of the route counts
 */
export function isUsualAltitude(altitude, legs) {
    const east = legs.reduce((sum, { course, distance: d }) => sum + (course < 180 ? d : -d), 0);
    return altitude % 1000 === 500 && (Math.floor(altitude / 1000) % 2 === 1) === east >= 0;
}

// The altitudes of all points can be brought back
export function useOneAltitude(altitude) {
    const { flight } = app;
    const before = flight.altitude;
    return changeRoute(() => updateFlight(setOneAltitude(flight, altitude), flight), `${format('altitude', altitude)} for all points`, () => { flight.altitude = before; });
}

export function createAltitudeCard() {
    const card = h('div', { class: 'card' });
    const result = h('div', { class: 'stack' });
    const run = button('Compare altitudes', {
        onClick: async () => {
            const { flight } = app;
            run.disabled = true;
            result.replaceChildren(createProgressBar());
            try {
                const rows = (await compareAltitudes(flight)).filter(r => r.plan?.minutes);
                if (!rows.length) throw new Error('No forecast');
                const best = rows.reduce((a, b) => (b.plan.minutes < a.plan.minutes ? b : a));
                const variation = getVariation(flight, flight.route[0]).value;
                const isUsual = (r) => isUsualAltitude(r.altitude, r.plan.legs.map(leg => ({ course: normalize(leg.course - variation), distance: leg.distance })));
                result.replaceChildren(h('table', {},
                    h('thead', {}, h('tr', {}, ['Altitude', 'Wind', 'Time', 'Fuel', ''].map(t => h('th', { scope: 'col' }, t)))),
                    h('tbody', {}, rows.map((r) => {
                        // Average over the route, positive from behind
                        const help = r.plan.legs.reduce((sum, leg) => sum - windComponents(leg.course, leg.wind).headwind * leg.distance, 0) / (r.plan.distance || 1);
                        return h('tr', { class: r.clearance !== null && r.clearance < 1000 ? 'error-text' : '' },
                            h('th', { scope: 'row' }, format('altitude', r.altitude), r === best && h('small', { class: 'ok-text' }, ' fastest'), isUsual(r) && h('small', { class: 'secondary-text' }, ' usual')),
                            h('td', {}, `${help >= 0 ? '+' : '−'}${format('speed', Math.abs(help))}`), h('td', {}, formatDuration(r.plan.minutes)),
                            h('td', {}, r.plan.fuel ? format('fuel', r.plan.fuel.trip) : '--'),
                            h('td', {}, getLegAltitudes(app.flight).every(a => a === r.altitude) ? 'Chosen' : button('Use', { className: 'quiet', onClick: () => useOneAltitude(r.altitude) })));
                    }))),
                h('p', { class: 'small secondary-text' }, 'One altitude for the whole route. + is tailwind. The power of the aircraft only changes with the altitude if its power settings are entered. Red: less than 1000 ft above the highest ground. Airspaces are not considered. "usual": the cruising altitude for this direction, from 3000 ft above the ground.'));
            } catch (err) {
                console.warn(err);
                result.replaceChildren(h('p', { class: 'secondary-text' }, 'No wind forecast available. Check your connection and the date.'));
            }
            run.disabled = false;
        }
    });
    card.append(h('h3', {}, 'Cruising altitude'), run, result);
    return card;
}

// --- Departure time ---

// The worst of every value on the way, so nothing is listed three times
function worstOf(forecasts) {
    const pick = (get, choose) => {
        const values = forecasts.map(get).filter(v => v !== null && v !== undefined);
        return values.length ? choose(...values) : null;
    };
    return {
        ...forecasts[0], visibility: pick(f => f.visibility, Math.min), ceiling: pick(f => f.ceiling, Math.min), lowCloud: pick(f => f.lowCloud, Math.max),
        precipitation: pick(f => f.precipitation, Math.max), gust: pick(f => f.surfaceWind.gust, Math.max), hasThunderstorm: forecasts.some(f => f.hasThunderstorm)
    };
}

async function compareTimes(flight) {
    const plan = computePlan(flight);
    const duration = (plan.minutes || 60) * 60000;
    const places = [flight.route[0], middleOf(flight.route[0], flight.route.at(-1)), flight.route.at(-1)];
    const first = Math.max(Math.ceil(Date.now() / HOUR), Math.floor(Date.parse(flight.offBlock) / HOUR) - 4) * HOUR;
    const read = await loadForecast(places, new Date(first), new Date(first + PERIOD * HOUR + duration + HOUR), getTopAltitude(flight));
    return Array.from({ length: PERIOD }, (_, i) => {
        const start = new Date(first + i * HOUR);
        const arrival = new Date(start.getTime() + duration);
        const forecasts = [start, new Date(start.getTime() + duration / 2), arrival].map((time, k) => read(k, time));
        if (!forecasts.every(Boolean)) return null;
        const { dawn } = sunTimes(start, places[0]);
        const isDark = (dawn && start < dawn) || isNight(arrival, places[2]) || isNight(start, places[0]);
        const issues = findWeatherIssues(worstOf(forecasts));
        return { start, isDark, issues: isDark ? ['dark', ...issues] : issues, wind: Math.max(...forecasts.map(f => f.surfaceWind.speed)), cloud: Math.max(...forecasts.map(f => f.lowCloud ?? 0)) };
    }).filter(Boolean);
}

export function createDepartureCard() {
    const card = h('div', { class: 'card' });
    const result = h('div', { class: 'stack' });
    const run = button('Compare departure times', {
        onClick: async () => {
            run.disabled = true;
            result.replaceChildren(createProgressBar());
            try {
                const rows = await compareTimes(app.flight);
                if (!rows.length) throw new Error('No forecast');
                const chosen = Math.round(Date.parse(app.flight.offBlock) / HOUR) * HOUR;
                result.replaceChildren(h('ul', { class: 'leg-list' }, rows.map(r => h('li', {},
                    h('span', { class: 'grow' },
                        h('b', { class: r.issues.length ? '' : 'ok-text' }, `${formatClock(r.start)} UTC`),
                        h('small', { class: 'secondary-text' }, `${r.issues.length ? r.issues.join(', ') : 'nothing critical in the model'}, ground wind up to ${format('speed', r.wind)}`)),
                    r.start.getTime() === chosen ? h('b', {}, 'Chosen') : button('Use', {
                        onClick: () => updateFlight({ offBlock: r.start.toISOString() }).then(() => { toast(`Off-block ${formatClock(r.start)} UTC. Load the weather again.`); app.showStage('brief'); })
                    })))),
                h('p', { class: 'small secondary-text' }, 'From the computer model at departure, half way and destination. Fog, valleys and thunderstorms can be very different. This is no decision for you.'));
            } catch (err) {
                console.warn(err);
                result.replaceChildren(h('p', { class: 'secondary-text' }, 'No forecast for this time.'));
            }
            run.disabled = false;
        }
    });
    card.append(h('h3', {}, 'Best time to depart'), run, result);
    return card;
}

// --- Turn-back point ---

/**
 * @returns {{ time: Date, distance: number, reason: string }|null} null if returning is possible from the whole route
 */
export function computeReturn(flight = app.flight, plan = computePlan(flight)) {
    const { tas } = getCruise(getAircraft(flight), getTopAltitude(flight));
    if (!plan.minutes || !tas || plan.distance < 1) return undefined;
    const start = Date.parse(flight.times.takeoff || flight.offBlock);
    const { dusk } = sunTimes(new Date(start), flight.route[0]);
    const limits = [
        plan.fuel?.endurance && { minutes: plan.fuel.endurance - plan.fuel.reserve / (plan.fuel.flow / 60) - plan.fuel.contingency / (plan.fuel.flow / 60), reason: 'fuel' },
        dusk && { minutes: (dusk - start) / 60000, reason: 'daylight' }
    ].filter(Boolean);
    if (!limits.length) return undefined;
    const limit = limits.reduce((a, b) => (b.minutes < a.minutes ? b : a));
    const point = getPointOfReturn(plan.legs, tas, limit.minutes);
    return point && { time: new Date(start + point.minutes * 60000), distance: point.distance, reason: limit.reason };
}

export function createReturnCard(plan) {
    const { flight } = app;
    const found = computeReturn(flight, plan);
    const own = flight.turnBack;
    return h('div', { class: 'card' }, h('h3', {}, 'Turn-back point'),
        h('p', {}, found === undefined ? 'Needs an aircraft with speed and fuel flow, and the fuel on board.'
            : found === null ? 'With this fuel and daylight you can return to the departure from everywhere on the route.'
                : `Turn around by ${formatClock(found.time)} UTC at the latest, after ${format('distance', found.distance)}. Limited by ${found.reason}.`),
        h('div', { class: 'fields' }, field('Turn around at (UTC)', own ? own.slice(11, 16) : '', (value) => {
            let time = value ? Date.parse(`${flight.offBlock.slice(0, 10)}T${value}Z`) : null;
            if (time && time < Date.parse(flight.offBlock)) time += 24 * HOUR;
            updateFlight({ turnBack: time ? new Date(time).toISOString() : null });
        }, { type: 'time' })),
        h('p', { class: 'small secondary-text' }, 'Your own limit, for example for the weather. The app reminds you in flight five minutes before and at this time.'));
}

// --- Foehn ---

const ZURICH = { lng: 8.55, lat: 47.46 };
const LUGANO = { lng: 8.96, lat: 46.0 };
const ALPS = { west: 5.8, east: 13.5, south: 45.4, north: 47.9 };

/**
 * @returns {Promise<number|null>} Pressure in Lugano minus Zurich, in hPa. Null if the route isn't near the Alps.
 */
export async function fetchFoehn(flight) {
    const isAlpine = flight.route.some(w => w.lng > ALPS.west && w.lng < ALPS.east && w.lat > ALPS.south && w.lat < ALPS.north);
    if (!isAlpine) return null;
    const time = new Date(flight.offBlock);
    const [north, south] = await fetchForecast([{ ...ZURICH, time }, { ...LUGANO, time }], 5000);
    return north && south ? Math.round((south.pressure - north.pressure) * 10) / 10 : null;
}

export function describeFoehn(difference) {
    if (difference == null || Math.abs(difference) < 4) return null;
    const side = difference > 0 ? 'South foehn' : 'North foehn';
    const place = difference > 0 ? 'north' : 'south';
    const strength = Math.abs(difference) >= 8 ? 'Strong turbulence and downdrafts' : 'Turbulence and downdrafts';
    return `${side} likely: ${Math.abs(difference)} hPa between Lugano and Zurich. ${strength} ${place} of the Alps and in the valleys`;
}

// --- Personal minimums ---

export function findMinimumIssues(flight) {
    const { minimums } = options;
    const briefing = getBriefing(flight);
    if (!briefing) return [];
    const check = (name, { wind, gust, ceiling, visibility }) => [
        minimums.wind !== null && wind > minimums.wind && `${name}: wind ${format('speed', wind)}`,
        minimums.gust !== null && gust > minimums.gust && `${name}: gusts ${format('speed', gust)}`,
        minimums.ceiling !== null && ceiling != null && ceiling < minimums.ceiling && `${name}: ceiling ${format('altitude', ceiling)}`,
        minimums.visibility !== null && visibility != null && visibility < minimums.visibility && `${name}: visibility ${Math.round(visibility / 100) / 10} km`
    ];
    const ends = [['departure', flight.route[0]], ['destination', flight.route.at(-1)]].filter(([, w]) => w);
    return [
        ...getReports(briefing).filter(m => ends.some(([, w]) => w.name === m.ident)).flatMap(m => check(m.ident, { ...m, wind: m.wind?.speed, gust: m.wind?.gust })),
        ...briefing.forecasts.flatMap(f => check(`Forecast ${f.name}`, { ...f, wind: f.surfaceWind.speed, gust: f.surfaceWind.gust })),
        ...ends.map(([which, waypoint]) => {
            const airfield = getField(waypoint);
            const report = getReports(briefing).find(m => m.ident === airfield?.ident);
            const wind = report?.wind?.dir != null ? report.wind : briefing.places?.[which]?.surfaceWind;
            const headings = airfield?.runways.flatMap(r => r.ends).filter(e => e.heading !== null) || [];
            if (minimums.crosswind === null || wind?.dir == null || !headings.length) return null;
            const least = Math.min(...headings.map(e => Math.abs(windComponents(e.heading, { ...wind, speed: Math.max(wind.speed, wind.gust || 0) }).crosswind)));
            return least > minimums.crosswind && `${airfield.ident}: crosswind ${format('speed', least)} on every runway`;
        })
    ].filter(Boolean).map(text => `Below your minimums. ${text}`);
}

