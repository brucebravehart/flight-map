// The circuit of an approach chart in the air: which line follows which, where it climbs and where it descends.
// The chart only prints the altitude of the circuit. Climb and descent follow from the rates of the aircraft.

import { bearing, destination, distance, normalize, turn } from './nav.js';

const USUAL_RATE = 500; // ft/min, without an aircraft or if it has no numbers
const USUAL_SPEED = 75; // kt in the circuit
const USUAL_HEIGHT = 1000; // ft above the airfield, if the altitude isn't known
const STEP = 0.05; // NM between two points
const MAX_LINK = 0.4; // NM between two lines, where the chart has an arrow or an altitude
const LINK_TURN = 100; // Degrees
const NEAR_RUNWAY = 1.6; // NM from the runway to the first or the last line
const ON_FINAL = 15; // Degrees, then a line leads to the runway even if another one begins there
const OFF_RUNWAY = { departure: 35, landing: 35 }; // Degrees from its direction, the first turn can come early
const MAX_CORNERS = 8; // Of a simple arrowhead
const ARROW_SIZE = 0.12; // NM, for those that have to be drawn again
const ARROW_DISTANCE = 0.2; // NM from the middle of an arrowhead to its line

// Some airfields have no positions for the ends of their runway. Then it lies around the airfield, in the known direction.
export function getRunwayEnds(field, { ends, length }) {
    if (ends.length !== 2) return null;
    if (ends.every(e => Number.isFinite(e.lng) && Number.isFinite(e.lat))) return ends;
    if (!length || !Number.isFinite(ends[0].heading)) return null;
    return ends.map((e, i) => ({ ...e, ...destination(field, ends[0].heading + (i ? 0 : 180), length / 1852 / 2) }));
}

/**
 * @param {object|null} aircraft
 * @returns {{ up: number, down: number }} ft per NM in the circuit
 */
export function getCircuitSlopes(aircraft) {
    const up = aircraft?.climbRate ? [aircraft.climbRate, aircraft.climbSpeed] : [aircraft?.cruiseClimbRate, aircraft?.cruiseClimbSpeed || aircraft?.climbSpeed];
    return { up: ((up[0] || USUAL_RATE) * 60) / (up[1] || USUAL_SPEED), down: ((aircraft?.descentRate || USUAL_RATE) * 60) / USUAL_SPEED };
}

/**
 * Some charts have other circuits for aircraft with one and with several engines
 * @param {object|null} aircraft - Without one everything stays
 */
export function selectCircuit(circuit, aircraft) {
    const wanted = aircraft?.engine === 'ME' ? 'multi' : 'single';
    const { lines, arrows, arrowKinds = [] } = circuit;
    if (!aircraft || !lines.some(l => l.kind === wanted)) return circuit;
    const fits = (kind) => !kind || kind === wanted;
    return { ...circuit, lines: lines.filter(l => fits(l.kind)), arrows: arrows.filter((_, i) => fits(arrowKinds[i])), arrowKinds: arrowKinds.filter(fits) };
}

// Where an arrowhead points to, null if it is something else, for example a runway
function readArrow(ring) {
    // The outline can end where it began
    const points = ring.filter((p, i) => !ring.slice(0, i).some(o => Math.hypot(o[0] - p[0], o[1] - p[1]) < 1e-6)).map(([lng, lat]) => ({ lng, lat }));
    if (points.length < 3) return null;
    if (points.length > MAX_CORNERS) return null; // With a part of the line
    const mean = (list) => ({ lng: list.reduce((s, p) => s + p.lng, 0) / list.length, lat: list.reduce((s, p) => s + p.lat, 0) / list.length });
    const tips = points.map((tip, i) => ({ tip, back: mean(points.filter((_, k) => k !== i)) })).sort((a, b) => distance(b.tip, b.back) - distance(a.tip, a.back));
    const { tip, back } = tips[0];
    const direction = bearing(back, tip);
    const flat = points.map((p) => {
        const [d, angle] = [distance(tip, p), ((bearing(tip, p) - direction) * Math.PI) / 180];
        return [d * Math.cos(angle), d * Math.sin(angle)];
    });
    const extent = (k) => Math.max(...flat.map(p => p[k])) - Math.min(...flat.map(p => p[k]));
    const area = Math.abs(flat.reduce((sum, p, i) => sum + p[0] * flat[(i + 1) % flat.length][1] - flat[(i + 1) % flat.length][0] * p[1], 0)) / 2;
    return area / (extent(0) * extent(1)) < 0.75 ? { ...mean(points), direction, points } : null;
}

const startOf = ({ points }) => bearing(points[0], points[1]);
const endOf = ({ points }) => bearing(points.at(-2), points.at(-1));
const off = (a, b) => Math.abs(turn(a, b));
const reverse = (line) => ({ ...line, points: line.points.toReversed() });

// Puts each line in the direction of flight, if the arrowheads tell it. Some circuits are flown in both directions.
function orient(line, arrows) {
    const count = (end, direction) => arrows.filter(a => distance(a, end) < ARROW_DISTANCE && off(a.direction, direction) < 50).length;
    const [first, last] = [line.points[0], line.points.at(-1)];
    const outward = [count(first, startOf(line) + 180), count(last, endOf(line))];
    const votes = outward[1] + count(first, startOf(line)) - outward[0] - count(last, endOf(line) + 180);
    const isTwoWay = outward[0] > 0 && outward[1] > 0;
    return { ...(votes < 0 && !isTwoWay ? reverse(line) : line), isKnown: votes !== 0 && !isTwoWay, isTwoWay };
}

/**
 * @param {{ lines, arrows }} circuit - See chartCircuits.js, with places
 * @param {string|null} preferred - Runway in use, for circuits in both directions
 * @returns {object[]} Lines for this aircraft with { lng, lat } points. isKnown: in the direction of flight, otherwise it may be the other way
 */
export function orientLines(circuit, field, aircraft, preferred = null) {
    const { lines, arrows } = selectCircuit(circuit, aircraft);
    const heads = arrows.map(readArrow).filter(Boolean);
    const list = lines.map(l => orient({ ...l, points: l.points.map(([lng, lat]) => ({ lng, lat })) }, heads));
    const all = getRunways(field);
    // The runway in use decides between two directions
    const wanted = preferred ? all.flatMap(ends => [ends, ends.toReversed()]).filter(([threshold]) => threshold.ident === preferred) : [];
    const runways = wanted.length ? wanted : all;
    const rate = (chosen) => chosen.reduce((sum, l) => sum + (findRunway(l, runways, true, !wanted.length) !== null ? 1 : 0) + (findRunway(l, runways, false, !wanted.length) !== null ? 1 : 0), 0);
    const isDone = list.map(l => l.isKnown);
    const follow = (i) => {
        // Everything that is connected with this line, in one direction
        const found = new Map([[i, list[i]]]);
        for (const [k, line] of found) {
            list.forEach((other, n) => {
                if (found.has(n) || (other.kind ?? null) !== (line.kind ?? null)) return;
                const next = [other, reverse(other)].find(o => isLinked(line, o, all) || isLinked(o, line, all));
                if (next) found.set(n, next);
            });
        }
        return found;
    };
    for (const isTwoWay of [true, false]) {
        list.forEach((line, i) => {
            if (line.isTwoWay !== isTwoWay || isDone[i]) return;
            const found = follow(i);
            // A line without arrows goes on where the others end
            const score = isTwoWay ? 0 : [...found].reduce((sum, [k, l]) => sum + (isDone[k] ? (l.points[0] === list[k].points[0] ? 2 : -2) : 0), 0);
            const turned = new Map([...found].map(([k, l]) => [k, reverse(l)]));
            const best = score - rate([...turned.values()]) + rate([...found.values()]) >= 0 ? found : turned;
            for (const [k, l] of best) {
                if (!isTwoWay && isDone[k]) continue;
                list[k] = { ...l, isKnown: isTwoWay ? false : l.isKnown };
                isDone[k] = true;
            }
        });
    }
    return list;
}

const getRunways = (field) => (field.runways || []).map(r => getRunwayEnds(field, r)).filter(Boolean);

// Whether one line goes on with the other, but not over the runway
function isLinked(a, b, runways) {
    return a !== b && distance(a.points.at(-1), b.points[0]) < MAX_LINK && off(endOf(a), startOf(b)) < LINK_TURN
        && !(findRunway(a, runways, false) !== null && findRunway(b, runways, true) !== null);
}

/**
 * Whether a line begins behind the end of a runway or ends in front of one
 * @returns {number|null} NM from the middle of the runway to the beginning, or from the end to the threshold
 */
function findRunway(line, runways, isDeparture, isBoth = true, limit = isDeparture ? OFF_RUNWAY.departure : OFF_RUNWAY.landing) {
    const found = runways.flatMap(ends => (isBoth ? [ends, ends.toReversed()] : [ends])).flatMap(([threshold, end]) => {
        const course = bearing(threshold, end);
        const [from, to] = isDeparture ? [end, line.points[0]] : [line.points.at(-1), threshold];
        const away = distance(from, to);
        const angle = (turn(course, bearing(from, to)) * Math.PI) / 180;
        const [along, across] = [away * Math.cos(angle), Math.abs(away * Math.sin(angle))];
        const length = distance(threshold, end);
        const isInLine = along > -length && along < NEAR_RUNWAY && across < Math.max(isDeparture ? 0.15 : 0.25, along * Math.tan((limit * Math.PI) / 180));
        const fits = isInLine && off(course, isDeparture ? startOf(line) : endOf(line)) < (isDeparture ? LINK_TURN : 60);
        return fits ? [isDeparture ? Math.max(0, along + length / 2) : Math.max(0, along)] : [];
    });
    return found.length ? Math.min(...found) : null;
}

/**
 * The circuit at its real height
 * @param {{ lines: { points: [lng, lat][], altitude, kind }[], arrows: [lng, lat][][], altitude }} circuit - See chartCircuits.js, with places
 * @param {object} field - The airfield
 * @param {object|null} aircraft
 * @param {number|null} known - Altitude of the circuit in ft that the pilot has noted, if the chart has none
 * @param {string|null} preferred - Runway in use
 * @returns {{ lines: { points: { lng, lat, altitude (ft) }[], altitude, isAssumed, kind }[], arrows: { points, lng, lat, altitude, kind }[] }}
 */
export function liftCircuit(circuit, field, aircraft, known = null, preferred = null) {
    const { up, down } = getCircuitSlopes(aircraft);
    const shapes = selectCircuit(circuit, aircraft).arrows;
    const arrows = shapes.map(readArrow).filter(Boolean);
    const runways = getRunways(field);
    const lines = orientLines(circuit, field, aircraft, preferred);
    for (const line of lines) {
        line.length = line.points.slice(1).reduce((sum, p, i) => sum + distance(line.points[i], p), 0);
        // Only the first line comes from the runway and only the last one leads to it, the turns between them can point there too
        line.fromRunway = (lines.some(l => isLinked(l, line, runways)) ? null : findRunway(line, runways, true)) ?? Infinity;
        line.toRunway = findRunway(line, runways, false, true, lines.some(l => isLinked(line, l, runways)) ? ON_FINAL : undefined) ?? Infinity;
        line.target = line.altitude;
    }
    const pairs = lines.flatMap(a => lines.filter(b => (a.kind ?? b.kind) === (b.kind ?? a.kind) && isLinked(a, b, runways))
        .map(b => ({ a, b, gap: distance(a.points.at(-1), b.points[0]) })));
    const spread = () => lines.forEach(() => {
        for (const { a, b, gap } of pairs) {
            b.fromRunway = Math.min(b.fromRunway, a.fromRunway + a.length + gap);
            a.toRunway = Math.min(a.toRunway, b.toRunway + b.length + gap);
        }
        const open = pairs.filter(({ a, b }) => Boolean(a.target) !== Boolean(b.target)).map(({ a, b }) => [a.target ? b : a, a.target || b.target]);
        for (const [line, altitude] of open) line.target ??= altitude;
    });
    spread();
    // Where two circuits touch, a line can end at the beginning of the other one, which leads away from the runway
    for (const line of lines) if (line.toRunway === Infinity) line.toRunway = findRunway(line, runways, false) ?? Infinity;
    spread();
    const printed = [...new Set(circuit.lines.map(l => l.altitude).filter(Boolean))];
    const general = circuit.altitude ?? (printed.length === 1 ? printed[0] : null) ?? known;
    // Arrows that only lead to the circuit have no altitude of their own. They are as high as the circuit next to them.
    const named = lines.filter(l => l.target);
    for (const line of named.length ? lines.filter(l => !l.target) : []) {
        const away = (l) => Math.min(...[line.points[0], line.points.at(-1)].flatMap(p => l.points.map(q => distance(p, q))));
        const same = named.filter(l => l.kind === line.kind);
        line.target = (same.length ? same : named).map(l => [away(l), l.target]).sort((a, b) => a[0] - b[0])[0][1];
        line.fromRunway = line.toRunway = Infinity;
    }
    // Arrowheads that are one shape with their line get a simple one at its end
    for (const shape of shapes.filter(s => s.length > MAX_CORNERS)) {
        const line = lines.find(l => l.toRunway < Infinity && shape.some(([lng, lat]) => distance({ lng, lat }, l.points.at(-1)) < ARROW_DISTANCE));
        if (!line) continue;
        const [tail, direction] = [line.points.at(-1), endOf(line)];
        const corner = (side) => destination(tail, direction + side * 90, ARROW_SIZE / 4);
        arrows.push({ ...tail, direction, points: [destination(tail, direction, ARROW_SIZE), corner(1), corner(-1)] });
    }
    const ground = field.elevation;
    const lifted = lines.map((line) => {
        const target = line.target ?? general ?? (ground === null ? null : ground + USUAL_HEIGHT);
        let s = 0;
        const points = [];
        const add = (p) => points.push({
            lng: p.lng, lat: p.lat,
            altitude: ground === null || target === null ? target : Math.max(ground, Math.min(target, ground + up * (line.fromRunway + s), ground + down * (line.toRunway + line.length - s)))
        });
        line.points.forEach((p, i) => {
            if (i) {
                const before = line.points[i - 1];
                const length = distance(before, p);
                const course = bearing(before, p);
                const [from, count] = [s, Math.ceil(length / STEP)];
                for (let k = 1; k < count; k++) {
                    s = from + (length * k) / count;
                    add(destination(before, course, (length * k) / count));
                }
                s = from + length;
            }
            add(p);
        });
        return { points, altitude: target, isAssumed: !line.target && !general, kind: line.kind ?? null };
    }).filter(l => l.altitude !== null);
    return {
        lines: lifted,
        // An arrowhead is as high as the end of its line. Those without a line are something else.
        arrows: arrows.flatMap((arrow) => {
            const ends = lifted.flatMap(l => [l.points[0], l.points.at(-1)].map(p => ({ p, kind: l.kind, away: distance(p, arrow) }))).sort((a, b) => a.away - b.away);
            return ends[0]?.away < ARROW_DISTANCE ? [{ ...arrow, direction: normalize(arrow.direction), altitude: ends[0].p.altitude, kind: ends[0].kind }] : [];
        })
    };
}
