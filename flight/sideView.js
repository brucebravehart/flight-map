// The route from the side: terrain, the planned altitude with climb and descent, and the airspaces

import { createProgressBar, h } from './../ui.js';
import { AIRSPACE_COLORS } from './../mapManager.js';
import { getActiveSpaces } from './activity.js';
import { findSections, formatLimits } from './airspaces.js';
import { describeLowPlan, getAltitudeProfile, getSlopeAt, LOW_PROFILE } from './calculations.js';
import { createChart } from './charts.js';
import { app, getLabel } from './context.js';
import { getTopAltitude } from './performance.js';
import { getPhaseSections } from './phases.js';
import { t } from './../translate.js';
import { format, formatNumber, toUnit, unitOf } from './../units.js';

const AROUND_FIELDS = 5; // NM, here the aircraft is close to the ground anyway
const KINDS = { CTR: 'CTR', TMA: 'TMA', R: 'Restricted', P: 'Restricted', Q: 'Danger area', NOTAM: 'NOTAM, DABS' };

/**
 * Where the plan comes closest to the ground, away from both airfields
 * @param {Array} samples - See getProfile() in terrain.js
 * @returns {{ value: number, d: number }|null} ft and NM
 */
export function findLeastClearance(flight, samples) {
    const { at, total } = getAltitudeProfile(flight);
    const around = Math.min(AROUND_FIELDS, total / 4);
    return samples.filter(s => s.ground !== null && s.d >= around && s.d <= total - around)
        .map(s => ({ value: at(s.d) - s.ground, d: s.d })).reduce((a, b) => (!a || b.value < a.value ? b : a), null);
}

/**
 * @param {Array|null} samples - null while they are loading
 * @param {{ isCompact: boolean }} options - Without explanations, for the split view
 * @returns {HTMLElement} with setPosition(NM to the destination, ft), null hides the aircraft, and setPhase(id)
 */
export function createSideViewCard(samples, { flight = app.flight, width, height: chartHeight, isCompact = false } = {}) {
    const card = h('div', { class: 'card side-view', 'data-place': 'side-view' }, !isCompact && h('h3', {}, 'Side view'));
    card.setPosition = () => { };
    card.setPhase = () => { };
    const known = samples?.filter(s => s.ground !== null) || [];
    if (!known.length) {
        card.append(h('p', { class: 'secondary-text' }, samples ? 'Terrain could not be loaded.' : 'Loading terrain…'));
        if (!samples) card.append(createProgressBar());
        return card;
    }
    const { at, levels } = getAltitudeProfile(flight);
    const highest = known.reduce((a, b) => (b.ground > a.ground ? b : a));
    const least = findLeastClearance(flight, samples);
    const reached = Math.max(...samples.map(s => at(s.d)));
    const height = (value) => format('altitude', value, { step: 100 });
    const x = (d) => toUnit('distance', d);
    const y = (feet) => toUnit('altitude', feet);
    const top = Math.max(getTopAltitude(flight), highest.ground, ...samples.map(s => at(s.d))) + 2000;
    const sections = findSections(getActiveSpaces(flight), samples, flight.briefing?.qnh ?? undefined, Date.parse(flight.offBlock))
        .map(({ space, runs }) => ({ space, runs: runs.filter(run => run.some(p => p.lower < top)) })).filter(s => s.runs.length);
    const colorOf = (space) => AIRSPACE_COLORS[space.type] || AIRSPACE_COLORS.other;
    const end = samples.at(-1).d;
    const half = samples[1] ? (samples[1].d - samples[0].d) / 2 : 0; // So that neighbouring airspaces touch
    const waypoints = flight.route.map((w, i) => ({ x: x(samples.find(s => s.leg === i)?.d ?? end), label: getLabel(w) }));
    const isWide = window.innerWidth > 700;
    const legend = [...new Map(sections.map(({ space }) => [KINDS[space.type] || 'Other airspace', colorOf(space)]))];
    const describe = (position) => {
        const d = position / toUnit('distance', 1);
        const s = samples.reduce((a, b) => (Math.abs(b.d - d) < Math.abs(a.d - d) ? b : a));
        const altitude = at(s.d);
        const inside = sections.filter(({ runs }) => runs.some(run => run.some(p => p.d === s.d && altitude >= p.lower && altitude <= p.upper)));
        return [
            `${x(s.d).toFixed(1)} ${unitOf('distance')}: ${height(altitude)}, ground ${s.ground === null ? 'unknown' : `${height(s.ground)}, clearance ${height(altitude - s.ground)}`}`,
            ...inside.slice(0, 3).map(({ space }) => `inside ${space.name} (${formatLimits(space)})`)
        ].join(', ');
    };
    const chart = createChart({
        title: `Ground within 0.5 NM of the route, planned altitude and airspaces in ${unitOf('altitude')}`,
        width: width ?? (isWide ? 540 : 340), height: chartHeight ?? (isWide ? 270 : 230), yMin: 0, yMax: y(top),
        bands: sections.flatMap(({ space, runs }) => runs.map(run => ({
            points: [{ ...run[0], d: Math.max(0, run[0].d - half) }, ...run, { ...run.at(-1), d: Math.min(end, run.at(-1).d + half) }].map(p => [x(p.d), y(p.lower), y(p.upper)]),
            color: colorOf(space), label: space.name
        }))),
        series: [
            { kind: 'area', points: samples.map(s => [x(s.d), s.ground === null ? null : y(s.ground)]) },
            { points: samples.map(s => [x(s.d), y(at(s.d))]) }
        ],
        lines: waypoints,
        sections: getPhaseSections(flight, samples).map(({ id, name, from, to }) => ({ id, label: t(name), from: x(from), to: x(to) })),
        markers: levels.slice(0, -1).map(l => ({ x: x(l.d), y: y(at(l.d)), label: formatNumber('altitude', at(l.d), { step: 100 }) })),
        describe,
        hint: isCompact ? '' : 'Line: planned altitude with climb and descent. Gray: ground. Tap for values.',
        formatX: value => `${value} ${unitOf('distance')}`
    });
    card.setPosition = (left, altitude) => (left === null || altitude === null ? chart.setPosition(null) : chart.setPosition(x(Math.min(end, Math.max(0, end - left))), y(altitude)));
    card.setPhase = chart.setSection;
    // Every flight is low for a while after the departure and before the destination
    const slope = least?.d == null ? null : getSlopeAt(flight, least.d);
    const isLow = least !== null && least.value < (slope ? LOW_PROFILE : 1000);
    card.append(...[
        (!isCompact || isLow) && h('p', { class: isLow ? 'error-text' : '' }, !least ? `Highest ground ${height(highest.ground)}.`
            : least.value < 0 ? `${describeLowPlan(flight, least)}.`
                : `Highest ground ${height(highest.ground)}. Least clearance ${height(least.value)} after ${format('distance', least.d)}.`),
        isLow && !isCompact && h('p', {}, { climb: 'A higher altitude does not help here, the aircraft is still climbing. Choose a way around, or add a point near the departure to have more distance for the climb.',
            descent: 'A higher altitude does not help here, the aircraft is already descending. Choose a way around, or add a point after the mountain to have more distance for the descent.' }[slope] || 'Choose a higher altitude or a way around.'),
        !isCompact && reached < getTopAltitude(flight) - 100 && h('p', { class: 'secondary-text' }, `The route is too short for the planned altitude. The highest point is ${height(reached)}.`),
        chart,
        legend.length ? h('p', { class: 'chart-legend' }, legend.map(([name, color]) => h('span', {}, h('i', { style: `background:${color}` }), name))) : '',
        known.length < samples.length ? h('p', { class: 'error-text small' }, 'Parts of the terrain are unknown.') : '',
        !isCompact && h('p', { class: 'small secondary-text' }, 'Ground without obstacles and trees. Peaks can be higher than shown. Climb and descent are estimates, and flight levels change with the air pressure.')
    ].filter(Boolean));
    return card;
}
