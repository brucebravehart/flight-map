// Several routes side by side: distance, time, fuel, wind and the highest ground

import { button, createProgressBar, h, toast } from './../ui.js';
import { format } from './../units.js';
import { computePlan, getAltitudeProfile, getWindKey } from './calculations.js';
import { app, getLabel, getRouteName, setRoute } from './context.js';
import { getLegAltitudes } from './performance.js';
import { formatDuration, windComponents } from './nav.js';
import { getProfile } from './terrain.js';
import { changeRoute } from './undo.js';
import { fetchForecast } from './weather.js';

const MAX_ROUTES = 4; // More don't fit side by side
const HOUR = 3600000;
const LOW = 1000; // ft above the ground, not enough

/**
 * The values of one route with the aircraft, altitude and time of the flight
 * @param {Array|null} winds - One for each leg, null without a forecast
 * @param {Array} samples - See getProfile() in terrain.js
 * @returns {{ distance, minutes, fuel, tailwind, highest, clearance }} null for what isn't known
 */
export function rateRoute(flight, route, winds, samples = []) {
    const copy = { ...flight, route, alternate: null, direct: null, legWinds: null };
    if (winds?.every(Boolean)) copy.legWinds = { key: getWindKey(copy), winds };
    const plan = computePlan(copy);
    const hasGround = samples.length > 0 && samples.every(s => s.ground !== null);
    const { at, total } = getAltitudeProfile(copy);
    const around = Math.min(5, total / 4); // Near the airfields it is always close to the ground
    const between = samples.filter(s => s.d >= around && s.d <= total - around);
    return {
        distance: plan.distance, minutes: plan.minutes, fuel: plan.fuel?.trip ?? null,
        tailwind: plan.hasWind && plan.distance > 0.1 ? plan.legs.reduce((sum, leg) => sum - windComponents(leg.course, leg.wind).headwind * leg.distance, 0) / plan.distance : null,
        highest: hasGround ? Math.max(...samples.map(s => s.ground)) : null,
        clearance: hasGround && between.length ? Math.min(...between.map(s => at(s.d) - s.ground)) : null
    };
}

async function compare(flight, routes) {
    // The wind of all routes with one request
    const time = new Date(Date.parse(flight.offBlock) + HOUR / 2);
    const middles = routes.map(({ route }) => route.slice(1).map((to, i) => ({ lng: (route[i].lng + to.lng) / 2, lat: (route[i].lat + to.lat) / 2, altitude: getLegAltitudes({ ...flight, route })[i], time })));
    let winds = null;
    if (!flight.manualWind) {
        try {
            winds = (await fetchForecast(middles.flat(), flight.altitude)).map(f => f?.wind || null);
        } catch (err) {
            console.warn('Routes are compared without wind:', err);
        }
    }
    let start = 0;
    const parts = middles.map(list => winds?.slice(start, (start += list.length)) ?? null);
    const profiles = await Promise.all(routes.map(({ route }) => getProfile(route)));
    return routes.map((r, i) => ({ ...r, ...rateRoute(flight, r.route, parts[i], profiles[i]) }));
}

const sameRoute = (a, b) => JSON.stringify(a.map(w => [w.lng, w.lat])) === JSON.stringify(b.map(w => [w.lng, w.lat]));

/**
 * @param {Array} saved - [{ id, name, route }]
 */
export function openComparison(saved) {
    const { flight } = app;
    const own = flight.route.length > 1 ? [{ id: 'own', name: 'This flight', route: flight.route }] : [];
    const choices = [...own, ...saved.filter(r => r.route.length > 1 && !(own.length && sameRoute(r.route, flight.route)))];
    // Those between the same places first
    const ends = (route) => [route[0].name, route.at(-1).name].join();
    const isLike = (r) => own.length > 0 && ends(r.route) === ends(flight.route);
    const chosen = new Set(choices.filter(r => r.id === 'own' || isLike(r)).slice(0, MAX_ROUTES).map(r => r.id));
    let request = 0;
    const result = h('div', { class: 'stack' });
    const render = async () => {
        const id = ++request;
        const routes = choices.filter(r => chosen.has(r.id));
        if (routes.length < 2) return result.replaceChildren(h('p', { class: 'secondary-text' }, 'Choose at least two routes.'));
        result.replaceChildren(createProgressBar());
        const rows = await compare(flight, routes);
        if (id === request) result.replaceChildren(...createTable(rows, (route) => {
            dialog.close();
            changeRoute(() => setRoute(structuredClone(route))).then(() => app.map.showPoints(route)).catch(err => console.error(err));
        }));
    };
    const refresh = () => render().catch((err) => {
        console.error(err);
        result.replaceChildren(h('p', { class: 'error-text' }, 'The routes could not be compared.'));
    });
    const toggle = (r) => h('label', { class: 'check-line' }, h('input', {
        type: 'checkbox', class: 'tick', checked: chosen.has(r.id), onchange: (e) => {
            if (e.target.checked && chosen.size >= MAX_ROUTES) {
                e.target.checked = false;
                return toast(`At most ${MAX_ROUTES} routes fit side by side.`, { type: 'error' });
            }
            if (e.target.checked) chosen.add(r.id);
            else chosen.delete(r.id);
            refresh();
        }
    }), h('span', {}, h('b', {}, r.name), h('small', { class: 'secondary-text' }, r.route.map(getLabel).join(' – '))));
    const dialog = h('dialog', { class: 'document-viewer comparison' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Compare routes'),
        button('Close', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => dialog.close() })),
    choices.length < 2 ? h('p', {}, 'Save a second route first: change the route on the map, and tap Save under Saved routes.') : [h('div', { class: 'compare-choice' }, choices.map(toggle)), result]);
    dialog.addEventListener('close', () => { request++; dialog.remove(); });
    document.body.append(dialog);
    dialog.showModal();
    if (choices.length > 1) refresh();
}

function createTable(rows, onUse) {
    const { flight } = app;
    const best = (get, choose) => {
        const values = rows.map(get).filter(v => v !== null && v !== undefined);
        return values.length === rows.length && new Set(values.map(v => v.toFixed(1))).size > 1 ? choose(...values) : null;
    };
    const isLow = (r) => r.clearance !== null && r.clearance < LOW;
    const line = (name, get, text, choose, isWarned = false) => {
        const winner = choose && !(isWarned && rows.every(isLow)) ? best(get, choose) : null;
        return h('tr', {}, h('th', { scope: 'row' }, name), rows.map((r) => {
            const value = get(r);
            return h('td', { class: isWarned && isLow(r) ? 'error-text' : winner !== null && value === winner ? 'ok-text' : '' }, value === null || value === undefined ? '--' : text(value));
        }));
    };
    return [
        h('div', { class: 'table-scroll' }, h('table', {},
            h('thead', {}, h('tr', {}, h('td'), rows.map(r => h('th', { scope: 'col' }, r.name)))),
            h('tbody', {},
                line('Distance', r => r.distance, v => format('distance', v), Math.min),
                line('Time', r => r.minutes, formatDuration, Math.min),
                line('Fuel', r => r.fuel, v => format('fuel', v), Math.min),
                line('Wind', r => r.tailwind, v => `${v >= 0 ? '+' : '−'}${format('speed', Math.abs(v))}`, Math.max),
                line('Highest ground', r => r.highest, v => format('altitude', v, { step: 100 }), Math.min),
                line('Least clearance', r => r.clearance, v => format('altitude', v, { step: 100, round: Math.floor }), Math.max, true),
                h('tr', {}, h('td'), rows.map(r => h('td', {}, r.id === 'own' ? 'Chosen' : button('Use', { onClick: () => onUse(r.route) }))))))),
        rows.some(isLow) ? h('p', { class: 'error-text' }, `Red routes come closer than ${format('altitude', LOW)} to the ground at the planned altitudes.`) : '',
        rows.some(r => r.tailwind === null) ? h('p', { class: 'caution-text' }, 'Without wind, the forecast is not available.') : '',
        h('p', { class: 'small secondary-text' }, `With the aircraft and the time of ${getRouteName(flight)}. + is tailwind. Green: the best value. Airspaces and weather are not considered.`)
    ];
}
