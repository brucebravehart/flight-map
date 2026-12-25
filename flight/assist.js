// Help in flight: the emergency page, prepared radio calls, warnings on the runway

import { getClimbRate } from './instruments.js';
import { button, h } from './../ui.js';
import { describeSurface, getAvailable, longestRunway } from './airfields.js';
import { computeRunway } from './calculations.js';
import { app, getAircraft, getField } from './context.js';
import { bearing, distance, FEET, formatDirection, formatIcaoPosition, turn } from './nav.js';
import { getInformationAt } from './official.js';
import { getContact, getCurrentPhase, getEnd, getInformationStations, getPhaseSetup } from './phases.js';
import { chooseRunway } from './performance.js';
import { describeCircuit, describePosition, findWind, getCallsign, getNote } from './places.js';
import { format, formatNumber, unitOf } from './../units.js';

const KNOTS = 1.94384;

// --- Emergency ---

const GENERAL = [
    'Fly the aircraft: best glide speed, trim',
    'Choose a field into the wind and turn towards it',
    'Fuel selector, pump, mixture, carburettor heat, magnetos',
    'Mayday on the frequency in use or 121.500, transponder 7700',
    'Before touchdown: fuel and ignition off, doors unlocked, belts tight'
];

/**
 * @param {Function} flyDirect
 * @param {boolean} isCurrent - The position is live
 */
export function createEmergencyView(flyDirect, isCurrent) {
    const flight = app.active;
    const fix = app.gps?.fix;
    const aircraft = getAircraft(flight);
    const lists = (aircraft?.checklists || []).filter(l => /emerg|engine (fail|fire)|fire|forced|notfall|mayday|urgence|emergenza/i.test(l.name) && l.items.length);
    const altitude = fix?.altitude != null ? formatNumber('altitude', fix.altitude * FEET, { step: 100 }) : null;
    const where = fix && describePosition(fix);
    const near = fix ? app.fields.nearest(fix, 3) : [];
    return [
        h('div', { class: 'card emergency' },
            h('div', { class: 'emergency-codes' }, h('span', {}, h('small', {}, 'Radio'), h('b', {}, '121.500')), h('span', {}, h('small', {}, 'Transponder'), h('b', {}, '7700')), h('span', {}, h('small', {}, 'Phone (CH)'), h('b', {}, '1414'))),
            h('p', { class: 'radio-call' }, `Mayday, mayday, mayday, ${getCallsign(flight)}, ${aircraft?.type || ''} [problem], [intention], position ${where || '…'}${altitude ? `, ${altitude} ${unitOf('altitude') === 'ft' ? 'feet' : 'meters'}` : ''}${app.gps?.track != null ? `, track ${formatDirection(app.gps.track)}` : ''}, ${flight.persons} on board.`),
            fix ? h('p', {}, h('small', { class: 'secondary-text' }, 'Position'), h('b', { class: 'position' }, `${Math.abs(fix.lat).toFixed(4)}° ${fix.lat < 0 ? 'S' : 'N'}  ${Math.abs(fix.lng).toFixed(4)}° ${fix.lng < 0 ? 'W' : 'E'}`), h('small', {}, formatIcaoPosition(fix)))
                : h('p', { class: 'error-text' }, 'No GPS position.'),
            fix && !isCurrent && h('p', { class: 'error-text' }, 'The GPS position is old.')),
        near.length > 0 && h('div', { class: 'card' }, h('h3', {}, 'Nearest airfields'), h('ul', { class: 'leg-list' }, near.map(({ airfield, distance: d }) => {
            const runway = longestRunway(airfield);
            return h('li', {}, h('span', { class: 'grow' }, h('b', {}, `${airfield.ident} ${airfield.name}`), h('b', { class: 'accent-text' }, `${formatDirection(bearing(fix, airfield))}°T, ${format('distance', d)}`),
                h('small', { class: 'secondary-text' }, [runway && `${format('length', runway.length)} ${describeSurface(runway.surface)}`, getContact(airfield)?.mhz.toFixed(3)].filter(Boolean).join(', '))),
            button('Direct', { className: 'primary', onClick: () => flyDirect({ name: airfield.ident, lng: airfield.lng, lat: airfield.lat, fieldId: airfield.id }) }));
        }))),
        ...(lists.length ? lists.map(l => h('div', { class: 'card' }, h('h3', {}, l.name), h('ol', { class: 'emergency-list' }, l.items.map(i => h('li', {}, i)))))
            : [h('div', { class: 'card' }, h('h3', {}, 'Engine failure, general memory aid'), h('ol', { class: 'emergency-list' }, GENERAL.map(i => h('li', {}, i))),
                h('p', { class: 'small secondary-text' }, 'The flight manual counts. Add its emergency checklists to the aircraft, they are shown here instead. A name with "Emergency" or "Engine failure" is enough.'))])
    ].filter(Boolean);
}

// --- Radio ---

/**
 * The usual call for a phase, with everything the app knows. Brackets are for the pilot to fill in.
 * @returns {Array} [{ title, text }]
 */
export function getRadioCalls(flight, phase, now = {}) {
    const aircraft = getAircraft(flight);
    const callsign = getCallsign(flight);
    const type = aircraft?.type ? `, ${aircraft.type}` : '';
    const { waypoint, frequencies } = getPhaseSetup(flight, phase);
    const field = getField(waypoint);
    const station = field ? `${field.station || field.city || field.name} ${/TWR|Tower/i.test(frequencies[0]?.name || '') ? 'Tower' : ''}`.trim() : '[station]';
    const information = (now.position ? getInformationAt(now.position) : getInformationStations(flight)[0])?.name || '[Station] Information';
    const altitude = now.altitude != null ? `${formatNumber('altitude', now.altitude, { step: 100 })} ${unitOf('altitude') === 'ft' ? 'feet' : 'meters'}` : '[altitude]';
    const where = now.position ? describePosition(now.position) || '[position]' : '[position]';
    const to = flight.route.at(-1);
    const destination = getField(to)?.city || getField(to)?.name || to?.name || '[destination]';
    const runway = (field && chooseRunway(field, findWind(flight, field))?.ident) || '[runway]';
    const first = { title: 'First call', text: `${station}, ${callsign}, good day.` };
    return {
        taxi: [first, { title: 'Ready to taxi', text: `${callsign}${type}, parking [place], VFR to ${destination}, ${flight.persons} on board, information [letter], request taxi.` },
            { title: 'Ready', text: `${callsign}, holding point runway ${runway}, ready for departure.` }, { title: 'Without control', text: `${station}, ${callsign}, lining up runway ${runway}, departure direction ${destination}.` }],
        departure: [{ title: 'Leaving', text: `${callsign}, leaving the control zone via [point], ${altitude}.` }],
        cruise: [{ title: 'Flight information', text: `${information}, ${callsign}${type}, VFR from ${flight.route[0]?.name} to ${destination}, ${where}, ${altitude}, request traffic information.` },
            { title: 'Crossing', text: `${callsign}, ${where}, ${altitude}, request crossing of [airspace] from [point] to [point].` }],
        arrival: [first, { title: 'Arrival', text: `${callsign}${type}, VFR from ${flight.route[0]?.name}, ${where}, ${altitude}, information [letter], for landing.` },
            { title: 'Without control', text: `${station}, ${callsign}, ${where}, ${altitude}, joining the circuit for runway ${runway}.` }],
        approach: [{ title: 'Downwind', text: `${callsign}, downwind runway ${runway}${getNote(field?.ident)?.circuitSide === 'right' ? ', right-hand' : ''}.` }, { title: 'Final', text: `${callsign}, final runway ${runway}.` }, { title: 'Go-around', text: `${callsign}, going around.` }],
        parking: [{ title: 'Vacated', text: `${callsign}, runway ${runway} vacated.` }, { title: 'Close the flight plan', text: `${callsign}, request to close the flight plan at [time].` }]
    }[phase] || [];
}

export function createRadioCard(isCurrent) {
    const flight = app.active;
    const fix = isCurrent ? app.gps.fix : null;
    const phase = getCurrentPhase(flight);
    const calls = getRadioCalls(flight, phase, fix ? { position: fix, altitude: fix.altitude === null ? null : fix.altitude * FEET } : {});
    return h('div', { class: 'card radio-card' }, h('h3', {}, 'Radio calls'),
        calls.map(c => h('div', {}, h('small', { class: 'secondary-text' }, c.title), h('p', { class: 'radio-call' }, c.text))),
        app.circuit && h('p', { class: 'secondary-text' }, describeCircuit(app.circuit)),
        h('p', { class: 'small secondary-text' }, 'A memory aid. Fill in the brackets, and say what the situation needs.'));
}

// --- Runway ---

const ALIGNED = 20; // Degrees
let announced = null;

/**
 * Says the runway when lining up, landing or starting in the wrong place
 * @param {{ isAirborne: boolean, height: number|null }} now - height above ground in ft
 * @returns {{ key, text, isSerious, isSpokenOnly }|null}
 */
export function checkRunway({ fix, track }, { isAirborne, height }, flight = app.active) {
    if (track === null || fix.accuracy > 25) return null;
    const speed = (fix.speed || 0) * KNOTS;
    if (isAirborne ? height === null || height > 500 || speed < 35 : speed < 12) return reset();
    const near = app.fields.nearest(fix, 1)[0];
    if (!near || near.distance > 2.5) return reset();
    const { airfield } = near;
    const runways = airfield.runways.filter(r => r.ends.length === 2 && r.ends.every(e => e.lng !== undefined));
    if (!runways.length) return null; // Without the position of the runways nothing can be said
    const options = runways.flatMap(runway => runway.ends.map((end, i) => {
        const other = runway.ends[1 - i];
        const heading = bearing(end, other);
        const fromEnd = distance(end, fix);
        const angle = (turn(heading, bearing(end, fix)) * Math.PI) / 180;
        const along = fromEnd * Math.cos(angle) * 1852;
        const across = Math.abs(fromEnd * Math.sin(angle)) * 1852;
        return { runway, end, other, along, across, isAligned: Math.abs(turn(heading, track)) < ALIGNED };
    }));
    const width = (o) => Math.max(o.runway.width || 0, 20);
    if (isAirborne) {
        const finals = options.filter(o => o.isAligned && o.along < 0 && o.along > -2500 && o.across < 150).sort((a, b) => a.across - b.across);
        const final = finals[0];
        if (!final) return null;
        // Parallel runways are too close together to know early which one it is
        const parallel = finals.filter(o => o.across < final.across + 80);
        if (parallel.length > 1 && final.along < -600) return null;
        const end = getField(getEnd(flight));
        const isOther = end && end.ident !== airfield.ident;
        // After take-off the runways behind and beside also look like a landing. Only a descent makes it one.
        const start = getField(flight.route[0]);
        if (['taxi', 'departure'].includes(flight.phase) && start?.ident === airfield.ident && !(getClimbRate() < -200)) return null;
        const isTooShort = (o) => { const r = computeRunway('destination', flight, o); return Boolean(r?.needed) && r.needed > r.available.length; };
        const isShort = !isOther && parallel.every(isTooShort);
        const landable = getAvailable(final.end, final.runway, false).length;
        return once(`final-${airfield.ident}-${final.end.ident}`, {
            text: `${isOther ? `${airfield.city || airfield.name}, not your destination. ` : ''}${parallel.length > 1 ? `Runway ${[...new Set(parallel.map(o => o.end.ident))].join(' or ')}` : `Runway ${final.end.ident}, ${format('length', landable)}`}${isShort ? '. Shorter than needed' : ''}`,
            isSerious: isOther || isShort
        });
    }
    const isOn = (o) => o.across < width(o) / 2 + fix.accuracy && o.along > -60 && o.along < o.runway.length + 60;
    const on = options.find(o => o.isAligned && isOn(o));
    if (on) {
        const isTakeoff = flight.phase === 'taxi';
        const end = Math.max(0, on.runway.length - on.along);
        const left = isTakeoff ? Math.min(end, getAvailable(on.end, on.runway, true).length) : end;
        const isShort = isTakeoff && computeRunway('departure', flight, on)?.needed > left;
        return once(`on-${on.end.ident}`, { text: `Runway ${on.end.ident}, ${format('length', left, { step: 10 })} left${isShort ? '. Shorter than needed' : ''}`, isSerious: isShort });
    }
    // Too fast for taxiing, and on no runway
    if (speed > 35 && flight.phase === 'taxi' && !options.some(isOn)) return once('no-runway', { text: 'Not on a runway', isSerious: true });
    return null;
}

const once = (key, warning) => {
    if (announced === key) return null;
    announced = key;
    return { key, ...warning };
};
const reset = () => { announced = null; return null; };
