// Tests of everything that calculates or reads data. Open tests/index.html on a local server, or let GitHub run them
// before every deployment. They need no connection and don't touch the stored flights.

import { matchRunway, mergeRunways } from './../settings/overlays/edit/chartDetection.js';
import { getFreeName } from './../settings/overlays/queue.js';
import { listTiles, toShapes } from './../settings/storage/coverage.js';
import { readPhotoTime } from './../flight/papers.js';
import { describeFoehn, findMinimumIssues, isUsualAltitude } from './../flight/advice.js';
import { AirfieldDirectory, estimateVariation, getAvailable, getRunwayKey, parseCsv, toMorse } from './../flight/airfields.js';
import { mergeFacts, mergePoints, readFacts } from './../flight/chartFacts.js';
import { readPoints } from './../chartPoints.js';
import { readChart } from './../settings/overlays/edit/chartDetection.js';
import { matchPages } from './../settings/overlays/edit/chartPages.js';
import { suggestCharts } from './../flight/phases.js';
import { placementTitle } from './../ui.js';
import { applyOfficial, describeSources, getInformationAlong, getInformationAt, informationToGeoJson, loadOfficial } from './../flight/official.js';
import { checkRunway } from './../flight/assist.js';
import { findCrossings, findSections, parseLimit, parseOpenAir } from './../flight/airspaces.js';
import { computeBalance, computePlan, computeRunway, findMaintenance, findOpenPoints, getAltitudeProfile, getProfileKey, setCheck } from './../flight/calculations.js';
import { app, copyAsNew, createFlight } from './../flight/context.js';
import { getPace } from './../flight/view3d.js';
import { fitScaledChart, toSwissGrid } from './../chartGeometry.js';
import { formatElapsed, getElapsed } from './../flight/clock.js';
import { createGrid, interpolate } from './../flight/forecastMap.js';
import { findCircuit, parsePlaces } from './../flight/places.js';
import { clipLine, placeCircuits } from './../chartCircuits.js';
import { getCircuitSlopes, liftCircuit, selectCircuit } from './../flight/circuits.js';
import { createInactiveTest, findAreas, findMarkable, getActiveSpaces, getDabs, isInDabs, saveDabs } from './../flight/activity.js';
import { createPath, getPosition, joinCircuit, move } from './../flight/simulator.js';
import { parseStations, parseTraffic, rateMetar } from './../flight/live.js';
import { coldAirError, bearing, destination, distance, isNight, parsePosition, sunTimes, turn, windComponents, windTriangle } from './../flight/nav.js';
import { findUnknownLeg, getCycle, mergeSpaces, parseDistances, parsePoints, parseVariations, selectAirspaces, unzip } from './../flight/neighbours.js';
import { parseDabs, parseNotams, toAirspace } from './../flight/notam.js';
import { distanceToLine, findObstacle, loadObstacles } from './../flight/obstacles.js';
import { addAirspace, Lines, Solids, triangulate } from './../flight/mesh.js';
import { chooseRunway, getClimb, getCruise, getAltitudes, getGlideRing, getLegAltitudes, getLevels, getPlannedAltitude, setOneAltitude, getPointOfReturn, rateApproach } from './../flight/performance.js';
import { detectPhase } from './../flight/phases.js';
import { toForeFlight, toKml, parseRouteFile, parseRouteLink, simplify, toFpl, toGpx, toRouteLink } from './../flight/routes.js';
import { checkRevalidation, computeCost, parseDate, parseLogbook, parseMinutes } from './../flight/statistics.js';
import { describeWeatherIssues, getBriefing, getReports, getWeatherPlaces, parseMetar, parseTafs, splitTaf } from './../flight/weather.js';
import { options } from './../options.js';
import { imageToPdf } from './../pdf.js';
import { rateRoute } from './../flight/compare.js';
import { appliesTo, checkRule, describeRule, findBrokenRules } from './../flight/currency.js';
import { isSignatureValid, signEntry } from './../flight/endorsements.js';
import { findChart, getFolder } from './../flight/folder.js';
import { getFreshness } from './../flight/freshness.js';
import { isNearStroke } from './../flight/ink.js';
import { findOnRoute, isQuiet } from './../flight/fly.js';
import { clearHeights, getClimbRate, getOffRoute } from './../flight/instruments.js';
import { getCycleEnd } from './../flight/neighbours.js';
import { findDueReminders, isReachable, moveReminders } from './../flight/reminders.js';
import { findValues } from './../settings/aircraft/scan.js';
import { AREA_CHARTS, estimateArea, SWITZERLAND } from './../flight/areas.js';
import { getTileKey } from './../flight/tiles.js';
import { formatSize, getKind, measure } from './../settings/storage/usage.js';
import { PATTERNS, TEXTS } from './../translations.js';

const tests = [];
const test = (name, run) => tests.push({ name, run });
const show = (v) => JSON.stringify(v);
function equal(actual, expected, what = '') {
    if (show(actual) !== show(expected)) throw new Error(`${what} is ${show(actual)}, expected ${show(expected)}`);
}
function near(actual, expected, tolerance, what = '') {
    if (!(Math.abs(actual - expected) <= tolerance)) throw new Error(`${what} is ${actual}, expected ${expected} ± ${tolerance}`);
}
const ok = (value, what) => { if (!value) throw new Error(what); };

const ZURICH = { name: 'LSZH', lng: 8.548, lat: 47.458 };
const BERN = { name: 'LSZB', lng: 7.499, lat: 46.912 };

// --- Reminders, instruments, rules ---

test('reminders at a time and at a place', () => {
    const route = [{ name: 'A', lng: 8, lat: 47 }, { name: 'W', lng: 8, lat: 47.25 }, { name: 'X', lng: 8, lat: 47.5 }, { name: 'A', lng: 8, lat: 47 }];
    const flight = { route, offBlock: '2026-06-01T23:30:00.000Z', times: { takeoff: '2026-06-01T23:40:00.000Z' } };
    const due = (reminder, now, way) => findDueReminders({ ...flight, reminders: [reminder] }, Date.parse(now), way).length;
    const time = { kind: 'time', time: '00:10' };
    equal([due(time, '2026-06-01T23:50:00Z'), due(time, '2026-06-02T00:10:00Z'), due(time, '2026-06-02T01:20:00Z')], [0, 1, 0], 'after midnight, and too late');
    const takeoff = { kind: 'takeoff', minutes: 20 };
    equal([due(takeoff, '2026-06-01T23:59:00Z'), due(takeoff, '2026-06-02T00:00:00Z')], [0, 1], 'after take-off');
    equal(findDueReminders({ ...flight, times: {}, reminders: [takeoff] }, Date.parse('2026-06-02T05:00:00Z')).length, 0, 'on the ground');
    const at = (lat, index) => ({ position: { lng: 8, lat }, left: distance({ lng: 8, lat }, route[index]), index, to: route[index] });
    const now = '2026-06-02T00:00:00Z';
    const before = { kind: 'before', nm: 5, place: route[1] };
    equal([due(before, now, at(47.1, 1)), due(before, now, at(47.17, 1)), due(before, now, null)], [0, 1, 0], '5 NM before W');
    // 20 NM before X begins before W
    const far = { kind: 'before', nm: 20, place: route[2] };
    equal([due(far, now, at(47.1, 1)), due(far, now, at(47.2, 1))], [0, 1], 'behind the next waypoint');
    const home = { kind: 'before', nm: 5, place: route[3] };
    equal([due(home, now, at(47.01, 1)), due(home, now, at(47.05, 3))], [0, 1], 'a round trip only at its end');
    const after = { kind: 'after', nm: 3, place: route[1] };
    equal([due(after, now, at(47.2, 1)), due(after, now, at(47.26, 2)), due(after, now, at(47.31, 2))], [0, 0, 1], '3 NM after W');
    equal(due({ ...before, done: true }, now, at(47.2, 1)), 0, 'done');
});

test('vertical speed and distance off the route', () => {
    near(getClimbRate([0, 3, 6, 9, 12].map(s => [s * 1000, 3000 + s * 10])), 600, 0.1, '10 ft per second');
    equal(getClimbRate([[0, 3000], [2000, 3020], [4000, 3040]]), null, 'too short');
    const [from, to] = [{ lng: 8, lat: 47 }, { lng: 8, lat: 48 }];
    near(getOffRoute({ lng: 8.0244, lat: 47.5 }, from, to), 1, 0.02, 'to the right');
    near(getOffRoute({ lng: 7.9756, lat: 47.5 }, from, to), -1, 0.02, 'to the left');
    equal(getOffRoute(from, from, from), null, 'around one place');
});

test('own rules for staying current', () => {
    const entry = (date, change) => ({ date, minutes: 60, landingsDay: 1, landingsNight: 0, type: 'PA28', registration: 'HB-PAB', ...change });
    const entries = [entry('2026-05-01'), entry('2026-05-20'), entry('2026-06-01', { landingsDay: 2 }), entry('2026-06-02', { type: 'C172', registration: 'HB-CAA', landingsDay: 9 }), entry('2027-01-01')];
    const rule = { name: 'Club', what: 'landings', count: 3, days: 60, type: 'pa-28' };
    const now = Date.parse('2026-06-10');
    // The third landing backwards is the one of 20 May
    equal(checkRule(rule, entries, now), { value: 4, isOk: true, lastDay: '2026-07-18' }, 'landings');
    equal(checkRule(rule, entries, Date.parse('2026-07-18')).isOk, true, 'on the last day');
    equal(checkRule(rule, entries, Date.parse('2026-07-19')).isOk, false, 'a day later');
    equal(checkRule({ ...rule, what: 'minutes', count: 600 }, entries, now), { value: 180, isOk: false, lastDay: null }, 'flight time');
    equal(describeRule({ ...rule, what: 'minutes', count: 600 }, { value: 180 }), '3 of 10 hours in 60 days', 'text');
    ok(appliesTo({ type: 'C152, HB-CAA' }, { type: 'C172', registration: 'HBCAA' }), 'by registration');
    equal(findBrokenRules([rule], { type: 'C172' }, [], now), [], 'another type');
    equal(findBrokenRules([rule], { type: 'PA28' }, [], now), ['Club: only 0 of 3 landings in 60 days'], 'broken');
});

test('a signature only counts for what was signed', () => {
    const entry = { date: '2026-06-01', departure: 'LSZB', arrival: 'LSZB', minutes: 50, remarks: '' };
    ok(!isSignatureValid(entry), 'none');
    signEntry(entry, { instructor: 'A', licence: '1', strokes: [[1, 1, 50]] }, '2026-06-01');
    ok(isSignatureValid(JSON.parse(JSON.stringify(entry))), 'after storing it');
    entry.minutes = 90;
    ok(!isSignatureValid(entry), 'changed');
});

test('eraser on a stroke', () => {
    const stroke = [0, 0, 50, 100, 0, 50];
    ok(isNearStroke(stroke, 50, 5, 10), 'between two positions');
    ok(!isNearStroke(stroke, 50, 15, 10), 'beside it');
});

test('comparing routes', () => {
    app.aircraft = [{ id: 'cmp', tas: 100, fuelFlow: 30 }];
    const flight = { ...createFlight(), aircraftId: 'cmp', altitude: 5500 };
    const route = [{ name: 'A', lng: 8, lat: 47 }, { name: 'B', lng: 8, lat: 48 }];
    const samples = [0, 10, 30, 50, 60].map((d, i) => ({ d, ground: [1500, 2000, 4000, 2000, 1500][i] }));
    const rated = rateRoute(flight, route, [{ dir: 180, speed: 20 }], samples);
    near(rated.minutes, 30, 0.2, 'with 20 kt from behind');
    near(rated.tailwind, 20, 0.01, 'tailwind');
    equal([rated.highest, rated.clearance], [4000, 1500], 'ground');
    const unknown = rateRoute(flight, route, null, [{ d: 0, ground: null }]);
    equal([unknown.tailwind, unknown.highest, unknown.clearance], [null, null, null], 'nothing is guessed');
    app.aircraft = [];
});

test('charts in the order of the flight', () => {
    const chart = (name, ident, scale) => ({ id: name, title: name, config: { configId: name, pdf_name: `${name}.pdf`, airport: ident, aspect: 0.7, geo: null, scale } });
    const charts = [chart('LSAA_AREA', 'LSAA'), chart('LSBB_VAC', 'LSBB'), chart('LSCC_VAC', 'LSCC')];
    const flight = { ...createFlight(), route: [{ name: 'LSAA', lng: 8, lat: 47 }, { name: 'LSBB', lng: 9, lat: 47 }], alternate: { name: 'LSCC', lng: 9.2, lat: 47 } };
    // The charts of a phase come from the map, here the pilot has chosen them
    const pick = (ids) => Object.fromEntries(ids.map(([phase, id]) => [phase, { charts: id ? [id] : [] }]));
    flight.phases = pick([['taxi'], ['departure', 'LSAA_AREA'], ['cruise', 'LSCC_VAC'], ['arrival', 'LSBB_VAC'], ['approach'], ['parking']]);
    const folder = getFolder(flight, charts, [{ name: 'LSAA_INFO.pdf', ident: null }, { name: 'old.pdf', ident: 'LSBB' }, { name: 'LSZZ.pdf', ident: null }]);
    equal(folder.map(f => f.pdf), ['LSAA_AREA.pdf', 'LSAA_INFO.pdf', 'LSCC_VAC.pdf', 'LSBB_VAC.pdf', 'old.pdf'], 'order, each one once');
    equal(['taxi', 'cruise', 'approach'].map(phase => folder[findChart(folder, phase)].pdf), ['LSAA_AREA.pdf', 'LSCC_VAC.pdf', 'LSBB_VAC.pdf'], 'by phase');
    equal(findChart([{ phases: ['taxi'] }, { phases: ['arrival'] }], 'cruise'), 1, 'the next one');
    ok(folder[0].phases.includes('departure') && folder[3].phases.includes('arrival'), 'phases');
});

test('age of the stored data', () => {
    const day = 86400000;
    const now = Date.parse('2026-06-15');
    const dates = (change) => ({ getItem: key => ({ flighttrack_airfields_date: '2026-06-10', flighttrack_neighbours_date: '2026-06-12', ...change })[key] });
    const area = { id: 'LSZB', name: 'Bern', isComplete: true, stored: '2026-01-01' };
    const state = (change, areas = []) => getFreshness({ hasAirfields: true, airspaces: [], areas, dates: dates(change) }, now).map(s => [s.id, s.isOld, s.isSoon]);
    equal(state({})[0], ['data', false, false], 'fresh');
    equal(state({ flighttrack_airfields_date: '2026-05-20' })[0], ['data', false, true], 'soon');
    equal(state({ flighttrack_airfields_date: '2026-05-10' })[0], ['data', true, false], 'old');
    equal(state({}, [area, { ...area, id: 'x', isComplete: false }]).slice(2), [['LSZB', true, false]], 'maps');
    ok(getCycle(getCycleEnd(new Date(now))) !== getCycle(new Date(now)) && getCycle(new Date(getCycleEnd(new Date(now)) - day)) === getCycle(new Date(now)), 'end of the cycle');
});

// --- Navigation ---

test('distance and bearing', () => {
    near(distance({ lng: 8, lat: 47 }, { lng: 8, lat: 48 }), 60, 0.1, 'one degree of latitude');
    near(distance(ZURICH, BERN), 54, 1, 'Zurich to Bern');
    near(bearing({ lng: 8, lat: 47 }, { lng: 9, lat: 47 }), 89.6, 0.2, 'to the east');
    const p = destination(ZURICH, 123, 25);
    near(distance(ZURICH, p), 25, 0.01, 'destination');
    near(turn(350, 10), 20, 0.001, 'turn over north');
});

test('wind triangle', () => {
    near(windTriangle(0, 100, { dir: 0, speed: 20 }).groundSpeed, 80, 0.01, 'headwind');
    near(windTriangle(0, 100, { dir: 180, speed: 20 }).groundSpeed, 120, 0.01, 'tailwind');
    const side = windTriangle(0, 100, { dir: 90, speed: 20 });
    near(side.heading, 11.5, 0.1, 'heading into the wind');
    equal(windTriangle(0, 15, { dir: 90, speed: 20 }), null, 'too much wind');
    near(Math.abs(windComponents(360, { dir: 90, speed: 10 }).crosswind), 10, 0.01, 'crosswind');
});

test('sun', () => {
    const { sunrise, sunset } = sunTimes(new Date('2026-06-21T12:00Z'), ZURICH);
    near(sunrise.getUTCHours() * 60 + sunrise.getUTCMinutes(), 3 * 60 + 29, 4, 'sunrise in Zurich');
    near(sunset.getUTCHours() * 60 + sunset.getUTCMinutes(), 19 * 60 + 25, 4, 'sunset in Zurich');
    ok(isNight(new Date('2026-12-19T22:00Z'), ZURICH), 'night in December');
    ok(!isNight(new Date('2026-12-19T12:00Z'), ZURICH), 'day at noon');
});

test('coordinates', () => {
    const p = parsePosition('4712N00828E');
    near(p.lat, 47.2, 0.001, 'latitude');
    near(p.lng, 8.4667, 0.001, 'longitude');
});

// --- Performance ---

test('cruise from power settings', () => {
    const aircraft = { tas: 100, fuelFlow: 30, powerSettings: [{ altitude: 2000, tas: 110, flow: 34 }, { altitude: 8000, tas: 116, flow: 31 }] };
    near(getCruise(aircraft, 5000).tas, 113, 0.001, 'mixed speed');
    near(getCruise(aircraft, 12000).flow, 31, 0.001, 'above the table');
    equal(getCruise({ tas: 100, fuelFlow: 30 }, 5000), { tas: 100, flow: 30 }, 'fixed values');
    equal(getCruise(null, 5000), { tas: null, flow: null }, 'no aircraft');
});

test('climb and descent', () => {
    const aircraft = { climbRate: 500, climbSpeed: 75, descentRate: 500 };
    const climb = getClimb(aircraft, 6500, { from: 1500, to: 1500 }, 120, 60);
    near(climb.minutes, 10, 0.001, 'minutes');
    near(climb.distance, 12.5, 0.001, 'distance');
    near(climb.descentDistance, 16, 0.001, 'descent');
    ok(getClimb(aircraft, 9500, { from: 1500, to: 1500 }, 120, 15).isShort, 'too short a route');
    equal(getClimb({}, 6500, { from: 1500, to: 1500 }, 120, 60), null, 'without data');
});

const leg = (from, to, minutes) => ({ from, to, course: bearing(from, to), distance: distance(from, to), minutes, wind: null });

test('planned altitude at the gates', () => {
    const aircraft = { tas: 100, climbRate: 500, climbSpeed: 75, descentRate: 500 };
    const at = (flown, left) => getPlannedAltitude(aircraft, 5500, { from: 1500, to: 1400, flown, left });
    near(at(2, 50), 2300, 1, 'in the climb');
    equal(at(25, 25), 5500, 'cruise');
    near(at(45, 5), 3000, 1, 'in the descent');
    near(at(49.9, 0), 1500, 1, 'at the end');
    ok(at(5, 5) < 3600, 'short route');
    equal(getPlannedAltitude(null, 4500, { from: null, to: null, flown: 1, left: 1 }), 4500, 'without airfields');
});

test('pictures per second of the 3D view', () => {
    equal([getPace(50, 0, 450), getPace(50, 0, 6000), getPace(0, 0, 450)], [30, 10, 10], 'near, far, standing');
    const slow = getPace(25, 0, 600);
    equal([slow > 10 && slow < 30, getPace(25, 3, 600) > slow], [true, true], 'more in a turn');
});

test('shapes for the 3D view', () => {
    const area = (points, list) => {
        let sum = 0;
        for (let i = 0; i < list.length; i += 3) {
            const [a, b, c] = list.slice(i, i + 3).map(k => points[k]);
            sum += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
        }
        return sum;
    };
    const notched = [[0, 0], [4, 0], [4, 4], [2, 1], [0, 4]];
    for (const points of [notched, notched.toReversed()]) {
        const list = triangulate(points);
        equal(list.length, 9, 'three triangles');
        near(area(points, list), 10, 1e-9, 'area with a notch');
    }
    const [solids, lines] = [new Solids(), new Lines()];
    addAirspace(solids, lines, notched, () => 500, () => 1500, [1, 0, 0]);
    const heights = solids.data.filter((_, i) => i % 7 === 2);
    equal([Math.min(...heights), Math.max(...heights)], [500, 1500], 'from the lower to the upper limit');
    equal([solids.data.length % 21, lines.data.length % 90], [0, 0], 'complete triangles');
});

test('runway of an airfield sheet', () => {
    const [w, e] = [[7.41143, 47.17985], [7.42345, 47.18355]]; // Grenchen 06/24, 1000 m
    const cut = (k) => [w[0] + (e[0] - w[0]) * k, w[1] + (e[1] - w[1]) * k];
    const grass = [[7.41212, 47.17927], [7.42053, 47.18187]]; // Parallel, 700 m
    // Cut at the border of a map tile, with an overlap, and in both directions
    const runways = mergeRunways([[w, cut(0.6)], grass, [e, cut(0.5)]]);
    equal(runways.length, 2, 'put together, the parallel one stays separate');
    const runway = { length: 1002, ends: [{ number: 24, page: [0.35, 0.2] }, { number: 6, page: [0.72, 0.8] }] };
    const points = matchRunway(runway, runways, [7.4164, 47.1814]);
    equal(points, [{ page: [0.35, 0.2], map: e }, { page: [0.72, 0.8], map: w }], 'each number at its end');
    equal(matchRunway({ ...runway, length: 850 }, runways, [7.4164, 47.1814]), null, 'other length');
    equal(matchRunway({ ...runway, ends: [{ number: 15, page: [0, 0] }, { number: 33, page: [1, 1] }] }, runways, [7.4164, 47.1814]), null, 'other direction');
});

test('enlarged plan of an airfield', () => {
    // Two rows of buildings in meters, on a plan with 4 m per point and on a turned one with 1 m per point
    const buildings = [[300, 200, 60, 25], [390, 210, 33, 48], [470, 190, 80, 20], [310, 300, 22, 70], [420, 320, 95, 31], [900, 700, 40, 40], [1200, 900, 70, 20]];
    const corners = buildings.flatMap(([x, y, w, h]) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
    const toPage = (metersPerPoint, list, directions) => ({ width: 400, height: 500, corners: list, directions, printed: { drawing: { metersPerPoint } } });
    const turn = (28 * Math.PI) / 180;
    const move = ([x, y]) => [(x - 280) * Math.cos(turn) - (y - 180) * Math.sin(turn) + 160, (x - 280) * Math.sin(turn) + (y - 180) * Math.cos(turn) + 20];
    const match = matchPages(toPage(4, corners, [0]), toPage(1, corners.slice(0, 20).map(move), [28]));
    equal(match.count, 20, 'all corners');
    const [x, y] = match.place(move([420, 320]).map((v, i) => v / [400, 500][i]));
    near(x * 1600, 420, 0.5, 'to the right');
    near(y * 2000, 320, 0.5, 'down');
    const other = [[50, 60], [93, 60], [93, 170], [141, 170], [141, 222], [207, 222], [207, 301], [19, 301], [19, 187], [50, 187], [260, 41], [333, 99]];
    equal(matchPages(toPage(4, corners, [0]), toPage(1, other, [0])), null, 'another airfield');
});

// A page of a chart, with only what the readers need from pdf.js
function createPage(texts, paths) {
    const OPS = Object.fromEntries(['save', 'restore', 'transform', 'setFillRGBColor', 'setStrokeRGBColor', 'paintFormXObjectBegin', 'paintFormXObjectEnd', 'constructPath', 'rectangle', 'moveTo', 'lineTo', 'curveTo', 'curveTo2', 'curveTo3', 'closePath', 'fill', 'eoFill', 'stroke', 'closeStroke', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke'].map((name, i) => [name, i + 1]));
    const transform = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
    globalThis.pdfjsLib = { OPS, Util: { transform, applyTransform: ([x, y], m) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] } };
    const height = 600;
    const list = paths.flatMap(({ points, color, isFill }) => [
        [isFill ? OPS.setFillRGBColor : OPS.setStrokeRGBColor, color],
        [OPS.constructPath, [points.map((_, i) => (i ? OPS.lineTo : OPS.moveTo)), points.flatMap(([x, y]) => [x, height - y])]],
        [isFill ? OPS.fill : OPS.stroke, null]
    ]);
    return {
        rotate: 0,
        getViewport: () => ({ width: 420, height, transform: [1, 0, 0, -1, 0, height], convertToViewportPoint: (x, y) => [x, height - y] }),
        getTextContent: async () => ({ items: texts.map(([str, x, y, size = 10]) => ({ str, width: str.length * size * 0.5, transform: [size, 0, 0, size, x, height - y] })) }),
        getOperatorList: async () => ({ fnArray: list.map(l => l[0]), argsArray: list.map(l => l[1]) })
    };
}

test('reporting points drawn on a chart', async () => {
    const dark = [47, 41, 18];
    const square = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    const symbol = (x, y, isFull, color = dark) => [
        ...[0, 1, 2, 3, 4].map(k => ({ color, points: [0, 1, 2, 3].map(i => ((k * 72 + i * 18) * Math.PI) / 180).map(a => [x + 6.6 * Math.cos(a), y + 6.6 * Math.sin(a)]) })),
        ...(isFull ? [{ color, isFill: true, points: [[x, y + 6.7], [x + 4.7, y + 14.5], [x - 4.7, y + 14.5]] }] : []),
        { color, points: [[x, y + 6.7], [x + 4.7, y + 14.5], [x - 4.7, y + 14.5], [x, y + 6.7]] }
    ];
    const page = createPage([
        ['2 600 000', 52, 498, 5], ['1 200 000', 56, 496, 5], ['W', 128, 150], ['MAX', 130, 162, 5.7], ['4500', 130, 168, 5.7], ['ABM', 300, 300], ['ALTREU', 300, 311], ['E', 380, 60], ['HE', 222, 390, 7]
    ], [{ color: dark, points: square(50, 50, 350, 450) }, ...symbol(115, 148, true), ...symbol(285, 305, false), ...symbol(210, 390, true, [162, 44, 40])]);
    const points = (await readPoints(page)).sort((a, b) => b.ident.localeCompare(a.ident));
    equal(points.map(p => [p.ident, p.kind, p.limits]), [['W', 'compulsory', [{ type: 'MAX', value: 4500 }]], ['ABM ALTREU', 'request', []]], 'without the letters at the edge and the points of helicopters');
    near(points[0].page[0] * 420, 115, 0.1, 'in the middle of the circle');
    near(points[0].page[1] * 600, 148, 0.1, 'not at the triangle');
});

test('runway of three pieces on a turned sheet', async () => {
    // 1:10 000 is 3.528 m per point. The runway lies from left to right, with north at the right the numbers are 36 and 18.
    const bar = (x, length) => ({ color: [40, 40, 40], isFill: true, points: [[x, 300], [x + length, 300], [x + length, 308.5], [x, 308.5]] });
    const page = createPage([['skyguide', 20, 590], ['LSTT', 300, 40], ['1:10 000', 60, 500], ['1000 x 30', 200, 290]], [bar(60, 20), bar(80, 240), bar(320, 23.4)]);
    const { runway, drawing, airports } = await readChart(page);
    equal([Math.round(runway.length / 10), runway.ends.map(e => e.number)], [100, [9, 27]], 'joined');
    equal([drawing.turn, airports], [0, ['LSTT']], 'sheet');
});

test('charts and reporting points of an airfield', () => {
    const at = (ident, lng, more = {}) => ({ ident, lng, lat: 47, ...more });
    const merged = mergePoints([at('E', 7.6, { isMandatory: true })], [at('E', 7.601, { kind: 'inbound', max: 4500 }), at('W', 7.2, { kind: 'request' })]);
    equal(merged, [at('E', 7.6, { isMandatory: true, kind: 'inbound', max: 4500 }), at('W', 7.2, { kind: 'request' })], 'printed position, drawn altitude');
    equal(mergePoints([at('E', 7.6, { max: 4500 })], [at('E', 7.6, { max: 4000 })])[0].max, 4000, 'the lower limit counts');
    const place = { center: [7.4, 47.18], scale: 0.01, orientation: 0, aspect: 0.7 };
    const charts = [{ page: 1 }, { page: 2, scale: 0.002 }, { page: 3 }].map((c, i) => ({ id: i, title: 'x', config: { ...place, pdf_name: 'LSTT.pdf', airport: 'LSTT', ...c } }));
    charts.push({ id: 9, title: 'LSTT', config: { ...place, center: [9, 46], pdf_name: 'a.pdf', airport: 'LSXX' } });
    equal(suggestCharts({ name: 'LSTT', lng: 7.4, lat: 47.18 }, charts), [0, 1], 'without the repeated plan and the chart of another airfield');
    equal([placementTitle({ pdf_name: 'LSTT.pdf', part: 'CTR' }), placementTitle({ pdf_name: 'LSTT.pdf', page: 2, part: 'RMZ' })], ['LSTT', 'LSTT – 2 RMZ'], 'titles');
});

test('turn-back point', () => {
    const start = { lng: 8, lat: 47 };
    const end = destination(start, 90, 100);
    const point = getPointOfReturn([leg(start, end, 60)], 100, 60);
    near(point.distance, 50, 1.5, 'half way out with an hour');
    equal(getPointOfReturn([leg(start, end, 60)], 100, 200), null, 'enough for everything');
});

test('glide ring', async () => {
    const ring = await getGlideRing({ lng: 8, lat: 47 }, 6076 + 1000, { glideRatio: 10, glideSpeed: 70 }, null, async () => 1000, { margin: 0 });
    equal(ring.length, 37, 'points');
    near(distance({ lng: 8, lat: 47 }, { lng: ring[0][0], lat: ring[0][1] }), 10, 0.5, 'ten miles from one mile height');
    equal(await getGlideRing({ lng: 8, lat: 47 }, 5000, {}, null, async () => 1000), null, 'without glide ratio');
});

const FIELD = {
    ident: 'LSTT', name: 'Test', city: 'Test', elevation: 1400, lng: 8, lat: 47, frequencies: [],
    runways: [{ length: 1000, width: 30, surface: 'asphalt', ends: (() => {
        const a = { lng: 8, lat: 47 };
        const b = destination(a, 90, 1000 / 1852);
        return [{ ident: '09', heading: 90, ...a }, { ident: '27', heading: 270, ...b }];
    })() }]
};

test('KML and Morse code', () => {
    equal(toMorse('KLO'), '–·–  ·–··  –––', 'Morse');
    const doc = new DOMParser().parseFromString(toKml('A & B', [ZURICH, BERN].map((w, n) => ({ ...w, name: `<${n}>` })), [[0, 8, 47, 3281], [1, 8.1, 47, 3281]]), 'application/xml');
    ok(!doc.querySelector('parsererror'), 'valid XML');
    const lines = [...doc.getElementsByTagName('LineString')];
    equal(lines.length, 2, 'route and track');
    ok(lines[1].textContent.includes('8,47,1000'), 'altitude in meters');
});

test('an altitude for each waypoint', () => {
    // 300 ft per NM up and down without numbers of the aircraft
    const at = (levels, flown) => getPlannedAltitude(null, levels, { from: 1400, to: 1700, flown, left: 100 - flown });
    const levels = [{ d: 20, altitude: 4500 }, { d: 40, altitude: 7500 }, { d: 60, altitude: 5000 }, { d: 100, altitude: 6000, isLast: true }];
    near(at(levels, 5), 2900, 1, 'climb after the departure');
    near(at(levels, 20), 4500, 1, 'at the first point');
    near(at(levels, 25), 6000, 1, 'climbs as soon as the point is passed');
    near(at(levels, 40), 7500, 1, 'at the second point');
    near(at(levels, 50), 7500, 1, 'stays high');
    near(at(levels, 55), 6500, 1, 'and descends just in time');
    near(at(levels, 60), 5000, 1, 'at the third point');
    near(at(levels, 70), 6000, 1, 'altitude before the descent');
    near(at(levels, 97), 2700, 1, 'arrives like without points');
    near(at([{ d: 5, altitude: 9500 }, { d: 50, altitude: 3000 }], 5), 2900, 1, 'never faster than the aircraft climbs');
    near(at([{ d: 5, altitude: 9500 }, { d: 50, altitude: 3000 }], 50), 3000, 1, 'and no climb to an altitude that was missed');
    near(at([{ d: 40, altitude: 9500 }, { d: 45, altitude: 3000 }, { d: 90, altitude: 3000 }], 45), 8000, 1, 'too short for the descent');
    near(at([{ d: 40, altitude: 9500 }, { d: 45, altitude: 3000 }, { d: 90, altitude: 3000 }], 65), 3000, 1, 'which goes on behind it');
    near(at([{ d: 40, altitude: 7500 }, { d: 100, altitude: 4500, isLast: true }], 50), 4500, 1, 'the last leg descends first');

    const flight = { altitude: 5500, route: [ZURICH, { lng: 8.1, lat: 47.2, name: 'A', altitude: 7500 }, { lng: 7.9, lat: 47.1, name: 'B', maxAltitude: 4000 }, { ...BERN, fieldId: 'x' }] };
    equal(getAltitudes(flight), [null, 7500, 4000, 5500], 'own, limited and usual altitude');
    equal(getLegAltitudes(flight), [7500, 7500, 5500], 'altitude of the legs');
    ok(getLevels(flight).at(-1).isLast && !getLevels(flight)[0].isLast, 'the airfield at the end');
    const same = { ...flight, ...setOneAltitude(flight, 6500) };
    equal(getAltitudes(same), [null, 6500, 6500, 6500], 'one altitude for all');
});

test('magnetic variation', () => {
    const record = (id, value, year, change) => `<Ahp><AhpUid><codeId>${id}</codeId></AhpUid><geoLat>47.0N</geoLat><geoLong>007.5E</geoLong><valMagVar>${value}</valMagVar>${year ? `<dateMagVar>${year}</dateMagVar>` : ''}<valMagVarChg>${change}</valMagVarChg></Ahp>`;
    const values = parseVariations(record('AAAA', 3, 2024, 12) + record('BBBB', 0, '', 0) + record('CCCC', 1, 2005, 6), 2026);
    equal(values.map(v => v.id), ['AAAA'], 'without old values and those without a year');
    near(estimateVariation(values, { lng: 7.6, lat: 47 }, 2026), 3.4, 0.01, 'with the change since then');
    equal(estimateVariation(values, { lng: 20, lat: 60 }, 2026), null, 'too far away');
});

test('every task leads to the place where it is done', () => {
    const tasks = findOpenPoints(createFlight()).filter(p => p.isTask);
    if (tasks.length < 5) throw new Error('Tasks are missing');
    equal(tasks.filter(p => !p.place).map(p => p.text), [], 'tasks without a place');
});

test('confirmed warnings', () => {
    const now = 1e6;
    const state = { until: now + 45000, hazard: { top: 6000, seconds: 120 } };
    ok(isQuiet(state, { top: 6100, seconds: 90 }, now), 'the same mountain');
    ok(!isQuiet(state, { top: 6000, seconds: 90 }, now + 45000), 'comes back');
    ok(!isQuiet(state, { top: 6500, seconds: 90 }, now), 'higher');
    ok(!isQuiet(state, { top: 6000, seconds: 20 }, now), 'close');
    ok(isQuiet({ until: now + 1 }, undefined, now) && !isQuiet(undefined, undefined, now), 'airspaces');
});

test('a planned line through the ground', () => {
    const flight = createTestFlight();
    const find = (value, d = 34) => findOpenPoints({ ...flight, leastClearance: { key: getProfileKey(flight), value, d } }).filter(p => p.place === 'side-view');
    ok(find(-300)[0].isSerious && /below the ground after 34/.test(find(-300)[0].text), 'below');
    ok(/is only 300 ft above the ground/.test(find(320)[0].text), 'very low');
    equal(find(1500), [], 'high enough');
    equal(findOpenPoints({ ...flight, leastClearance: { key: 'old', value: -300, d: 34 } }).filter(p => p.place === 'side-view'), [], 'of another route');
});

test('old METAR', () => {
    const briefing = { loaded: '2026-06-21T10:00:00Z', forecasts: [], metars: [{ ident: 'LSZB', time: '2026-06-21T09:20:00Z', wind: null }, { ident: 'LSGS', time: '2026-06-21T02:20:00Z', wind: { dir: 10, speed: 30, gust: 45 } }] };
    equal(getReports(briefing).map(m => m.ident), ['LSZB'], 'used');
    equal(describeWeatherIssues(briefing), [], 'no warning from it');
    equal(getReports(null), [], 'no briefing');
    equal(getReports({ ...briefing, offBlock: '2026-06-23T10:00:00Z' }), [], 'a flight in two days');
});

test('weather of another flight', () => {
    const [bern, thun, sion] = [{ name: 'LSZB', lng: 7.5, lat: 46.91 }, { name: 'THUN', lng: 7.63, lat: 46.75 }, { name: 'LSGS', lng: 7.33, lat: 46.22 }];
    const flight = { ...createFlight(), offBlock: '2026-06-21T10:00:00Z', route: [bern, thun, sion], alternate: null };
    flight.briefing = { loaded: '2026-06-21T09:00:00Z', offBlock: flight.offBlock, points: getWeatherPlaces(flight), metars: [], forecasts: [], places: {} };
    ok(getBriefing(flight), 'the same');
    ok(getBriefing({ ...flight, offBlock: '2026-06-21T10:40:00Z' }), 'a little later');
    ok(getBriefing({ ...flight, route: [bern, { ...thun, lng: 7.7 }, sion] }), 'point on the way moved a little');
    equal(getBriefing({ ...flight, offBlock: '2026-06-23T10:00:00Z' }), null, 'another day');
    equal(getBriefing({ ...flight, route: [bern, thun] }), null, 'another destination');
    equal(getBriefing({ ...flight, route: [] }), null, 'no route');
    equal(getBriefing({ ...flight, alternate: { lng: 7.1, lat: 46.2 } }), null, 'an alternate without weather');
    ok(getBriefing({ ...flight, status: 'flying', offBlock: '2026-06-21T14:00:00Z' }), 'kept in flight');
    const briefed = { ...flight, alternate: { name: 'LSGR', lng: 7.68, lat: 46.61 } };
    briefed.briefing = { ...flight.briefing, points: getWeatherPlaces(briefed), alternate: 'LSGR', onlyAlternate: ['LSGR'], tafs: [], forecasts: [{ name: 'LSZB' }, { name: 'LSGR' }], metars: [{ ident: 'LSGR' }] };
    equal(getBriefing(briefed).forecasts.length, 2, 'with the alternate');
    const without = getBriefing({ ...briefed, alternate: null });
    equal([without.forecasts.map(f => f.name), without.metars.length], [['LSZB'], 0], 'alternate removed');
    const find = (changes, text) => findOpenPoints({ ...flight, ...changes }).find(p => text.test(p.text));
    equal(find({ route: [bern, thun] }, /Load the weather again/)?.isTask, false, 'can be accepted without a connection');
    equal(getBriefing({ ...flight, status: 'flying', route: [bern, thun], briefing: { ...flight.briefing, places: { destination: {} } } }).places.destination, null, 'new destination in flight');
    // Ticks belong to the airfields
    flight.checks = setCheck(flight, 'notam', true);
    equal([find({}, /^Check NOTAM/), Boolean(find({ route: [bern, thun] }, /^Check NOTAM/))], [undefined, true], 'NOTAM');
    const withAlternate = { ...flight, alternate: { name: 'LSGR', lng: 7.68, lat: 46.61 } };
    withAlternate.checks = setCheck(withAlternate, 'notam', true);
    equal(find(withAlternate, /^Check NOTAM/), undefined, 'with an alternate');
    equal(find({ ...withAlternate, alternate: null }, /^Check NOTAM/), undefined, 'alternate removed');
    ok(find({ ...withAlternate, alternate: { name: 'LSGK', lng: 7.25, lat: 46.48 } }, /^Check NOTAM/), 'another alternate');
    flight.checks = setCheck(flight, 'filed', true);
    equal([find({}, /was filed/), Boolean(find({ offBlock: '2026-06-21T12:00:00Z' }, /was filed/)), Boolean(find({ route: [bern, thun] }, /was filed/))], [undefined, true, true], 'filed');
});

test('reminders follow the route', () => {
    const [a, b, c] = [ZURICH, { name: 'X', lng: 8, lat: 47.2 }, BERN];
    const r = { kind: 'before', place: { name: 'X', lng: 8, lat: 47.2 } };
    ok(isReachable(r, [a, b, c]) && !isReachable(r, [a, c]) && !isReachable(r, [b, c]), 'on the route');
    ok(isReachable({ kind: 'time' }, []), 'a time needs no place');
    const [moved] = moveReminders([r], b, { name: 'Y', lng: 8.1, lat: 47.3 });
    ok(moved.place.name === 'Y' && isReachable(moved, [a, { name: 'Y', lng: 8.1, lat: 47.3 }, c]), 'moved with it');
});

test('sizes of stored data', () => {
    equal([0, 1, 1500, 2.34e6, 45.6e6, 1.23e9].map(formatSize), ['0 kB', '1 kB', '2 kB', '2.3 MB', '46 MB', '1.2 GB'], 'sizes');
    equal(measure(new Blob(['12345'])), 5, 'file');
    equal(measure(new Uint8Array(7)), 7, 'bytes');
    equal(measure({ ab: 'cde', f: [1, null] }), 21, 'record');
    equal([AREA_CHARTS.icao.url, AREA_CHARTS.topo.url, 'https://tiles.openfreemap.org/planet/5/1/2.pbf'].map(getKind), ['ICAO chart', 'Topographic map', 'Base map'], 'kinds');
});

test('areas of maps', () => {
    const area = { id: 'LSZB', lng: 7.5, lat: 46.91, radius: 20, charts: [] };
    const small = estimateArea(area);
    const withChart = estimateArea({ ...area, charts: ['icao'] });
    if (!(small > 1e6 && withChart > small * 1.5 && estimateArea({ ...area, radius: 40 }) > small * 1.5)) throw new Error(`Sizes are ${small} and ${withChart}`);
    near(estimateArea(SWITZERLAND) / 1e6, 105, 30, 'Switzerland in MB');
    equal(getTileKey('https://tiles.openfreemap.org/planet/20261216_001001_pt/11/1066/718.pbf'), 'https://tiles.openfreemap.org/planet/11/1066/718.pbf', 'tile without its build');
    equal(getTileKey('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/5/6.png'), 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/5/6.png', 'other tile');
});

test('link to ForeFlight', () => {
    const route = [ZURICH, { name: 'E', lng: 7.5, lat: 46.99999 }, { name: 'W', lng: -75.5011, lat: 36.0143 }];
    equal(toForeFlight(route, 5500, w => w === ZURICH), 'foreflightmobile://maps/search?q=LSZH+4700.00N/00730.00E+3600.86N/07530.07W+5500ft', 'airfields by name, the rest as coordinates');
});

test('measured wind', () => {
    const station = (id, value, time = '2026-12-19T11:00:00Z') => ({ id, geometry: { coordinates: [2600072.37, 1200147.07] }, properties: { value, wind_direction: 270, reference_ts: time, station_name: id, altitude: '500' } });
    const [a, b, ...rest] = parseStations({ features: [station('A', 18.52), station('B', 10), station('C', null)] }, { features: [station('A', 37.04), station('B', 30, '2026-12-19T10:00:00Z')] });
    near(a.speed, 10, 0.001, 'in knots');
    near(a.gust, 20, 0.001, 'gusts in knots');
    near(a.lng, 7.44, 0.01, 'longitude');
    equal(b.gust, null, 'gusts of another time');
    equal(rest.length, 0, 'without a value');
});

test('direct to a point of the route', () => {
    const [a, b, c] = [{ lng: 7.5, lat: 46.9 }, { lng: 7.63, lat: 46.75 }, { lng: 7.61, lat: 46.42 }];
    equal(findOnRoute({ lng: 7.6301, lat: 46.7501 }, { route: [a, b, c], activeLeg: 1 }), 1, 'nearly the same place');
    equal(findOnRoute(b, { route: [a, b, c, b, a], activeLeg: 2 }), 3, 'the second time');
    equal(findOnRoute(a, { route: [a, b, a], activeLeg: 1 }), 2, 'back at the departure');
    equal(findOnRoute({ lng: 8, lat: 47 }, { route: [a, b, c], activeLeg: 1 }), -1, 'somewhere else');
});

test('search for airfields', () => {
    const directory = new AirfieldDirectory();
    const field = (ident, name, lng, lat, more) => ({ id: ident, kind: 'airfield', ident, name, lng, lat, runways: [], ...more });
    directory.all = [field('EDLI', 'Bielefeld Airport', 8.54, 51.96, { size: 1 }), field('LSZP', 'Biel-Kappelen', 7.29, 47.09, { size: 1 }), field('CH-1', 'Biel Hospital', 7.26, 47.15, { isHeliport: true }), field('XX', 'Biel', 20, 60, { size: 1 })];
    const near = { lng: 7.5, lat: 46.91 };
    equal(directory.search('biel', 6, near).map(r => r.ident), ['LSZP', 'XX', 'EDLI', 'CH-1'], 'complete names, close, for aeroplanes');
    equal(directory.search('Biel Kappelen').length + directory.search('biel-kappelen').length, 2, 'with and without a hyphen');
    equal(directory.search('edli')[0].ident, 'EDLI', 'code');
    directory.all = [field('DE-1', 'Hospital München', 11.5, 48.1, { isHeliport: true }), field('EDDM', 'Munich Airport', 11.8, 48.35, { size: 3 })];
    equal(directory.search('München').map(r => r.ident), ['EDDM', 'DE-1'], 'other name of the city');
});

test('search for places', () => {
    const [place] = parsePlaces({ results: [{ attrs: { label: '<i>Populated Place</i> <b>Rigi Kaltbad</b> (LU) - Weggis', lat: 47.04, lon: 8.46 } }, { attrs: { label: '<b>X</b>' } }] });
    equal(place, { ident: 'Rigi Kaltbad', name: 'Populated Place, Weggis (LU)', place: { name: 'Rigi Kaltbad', lng: 8.46, lat: 47.04 } }, 'name and kind');
});

test('forecast map', () => {
    const grid = createGrid({ west: 6, east: 10, south: 45, north: 48 }, [3, 2]);
    equal(grid.points.length, 6, 'points');
    near(grid.points[0].lat, 48, 0.0001, 'begins in the north-west');
    near(grid.corners[2][0], 10, 0.0001, 'south-east corner');
    near(interpolate([0, 10, 20, 40, 50, 60], grid, 0.25, 0.5), 25, 0.001, 'between four points');
    equal(interpolate([0, 10, 20, null, 50, 60], grid, 0.25, 0.5), null, 'next to a missing value');
});

test('stopwatch', () => {
    equal(getElapsed({ started: null, elapsed: 5000 }, 9000), 5000, 'stopped');
    equal(getElapsed({ started: 4000, elapsed: 5000 }, 9000), 10000, 'running');
    equal([formatElapsed(65000), formatElapsed(3845900)], ['1:05', '1:04:05'], 'text');
});

test('chart with one landmark and its scale', () => {
    const { corners } = fitScaledChart({ page: [0.5, 0.5], map: [7.5, 47] }, [10000, 20000]);
    const [a, b, , d] = corners.map(toSwissGrid);
    near(Math.hypot(a[0] - b[0], a[1] - b[1]), 10000, 25, 'width in meters');
    near(Math.hypot(a[0] - d[0], a[1] - d[1]), 20000, 50, 'height in meters');
});

test('side view', () => {
    const square = (west, east) => [[west, 46], [east, 46], [east, 48], [west, 48], [west, 46]];
    const space = { type: 'TMA', name: 'A', lower: { value: 1000, unit: 'AGL' }, upper: { value: 100, unit: 'FL' }, polygons: [square(8, 8.2), square(8.5, 8.7)] };
    const samples = Array.from({ length: 11 }, (_, i) => ({ lng: 7.95 + i / 10, lat: 47, d: i * 4, ground: 2000 }));
    const [{ runs }] = findSections([space], samples, 1013);
    equal(runs.map(run => run.map(p => p.d)), [[4, 8], [24, 28]], 'both parts of the route');
    equal([runs[0][0].lower, runs[0][0].upper], [3000, 10000], 'limits in ft');
});

test('declared distances', () => {
    const record = (end, type, length, unit = 'M') => `<Rdd><RddUid><codeId>LSTT</codeId><txtDesig>09/27</txtDesig><txtDesig>${end}</txtDesig><codeType>${type}</codeType></RddUid><valDist>${length}</valDist><uomDist>${unit}</uomDist></Rdd>`;
    const found = parseDistances(record('09', 'TORA', 955) + record('09', 'LDA', 3000, 'FT') + record('27', 'DPLM', 20) + record('27', 'LDA', 0) + record('09', 'TORA', 900));
    equal(found, [{ id: 'LSTT', ends: { '09': { tora: 900, lda: 914 }, 27: { lda: 0 } } }], 'the shorter one counts');
    const runway = { length: 1000 };
    equal(getAvailable({ tora: 900 }, runway, true), { length: 900, isDeclared: true }, 'TORA');
    equal(getAvailable({ tora: 900 }, runway, false), { length: 1000, isDeclared: false }, 'LDA unknown');
    equal(getAvailable({ lda: 0 }, runway, false), { length: 0, isDeclared: true }, 'not usable');
    equal(getAvailable({ tora: 1400 }, runway, true), { length: 1000, isDeclared: false }, 'longer than the runway');
    equal(getRunwayKey('6l'), '06L', 'key');
});

test('take-off and landing distance', () => {
    const { fields } = app;
    const field = structuredClone(FIELD);
    Object.assign(field, { elevation: 0 });
    Object.assign(field.runways[0].ends[0], { tora: 800, lda: 900 });
    app.fields = new AirfieldDirectory();
    app.fields.byIdent = new Map([['LSTT', field]]);
    try {
        const flight = { ...createTestFlight(), route: [{ name: 'LSTT', fieldId: 'x', lng: 8, lat: 47 }, BERN] };
        const aircraft = { ...AIRCRAFT, takeoffDistance: 400, landingDistance: 400 };
        app.aircraft = [aircraft];
        const compute = (wind, changes = {}, used = null) => computeRunway('departure', { ...flight, briefing: { metars: [{ ident: 'LSTT', temperature: 15, qnh: 1013.25, wind }], places: {} }, ...changes }, used);
        const calm = compute({ dir: 0, speed: 0, gust: null });
        near(calm.needed, 400 * 1.33, 0.5, 'calm');
        equal(calm.end.ident, '27', 'the longer direction');
        equal(compute({ dir: 90, speed: 10, gust: null }).end.ident, '09', 'not with a strong tailwind');
        const tail = compute({ dir: 270, speed: 5, gust: 10 }, { runwayEnds: { departure: 'LSTT 09' } });
        equal([tail.end.ident, tail.available.length], ['09', 800], 'the chosen one');
        near(tail.needed, 400 * 1.33 * 1.6, 0.5, 'gusts count as tailwind');
        near(compute({ dir: null, speed: 5, gust: null }).headwind, -5, 0.01, 'variable wind');
        near(compute({ dir: 270, speed: 10, gust: null }).needed, 400 * 1.33, 0.5, 'headwind without a factor');
        aircraft.factors = { headwind: { percent: 10, per: 10 }, surfaces: { 'dry grass': [50, null] } };
        near(compute({ dir: 270, speed: 10, gust: 20 }).needed, 400 * 1.33 * 0.95, 0.5, 'half of the headwind');
        near(compute({ dir: 0, speed: 0 }, { surface: { departure: 'dry grass' } }).needed, 400 * 1.33 * 1.5, 0.5, 'factor of the manual');
        near(compute({ dir: 0, speed: 0 }, { surface: { departure: 'wet grass' } }).needed, 400 * 1.33 * 1.3, 0.5, 'general factor');
        equal(compute({ dir: 0, speed: 0 }, { surface: { departure: 'wet grass', departureField: 'LSXX' } }).surface, 'hard', 'surface of another airfield');
        equal(compute({ dir: 0, speed: 0 }, { runwayEnds: { departure: 'LSZH 28' } }).end.ident, '27', 'choice of another airfield');
        equal(compute(null).headwind, null, 'without wind');
        equal(compute(null, {}, { runway: field.runways[0], end: field.runways[0].ends[0] }).available.length, 800, 'the runway the aircraft is on');
    } finally {
        app.fields = fields;
        app.aircraft = [AIRCRAFT];
    }
});

test('choice of the runway', () => {
    equal(chooseRunway(FIELD, { dir: 260, speed: 10 }).ident, '27', 'into the wind');
    equal(chooseRunway(FIELD, { dir: 80, speed: 10 }).ident, '09', 'into the wind');
});

// An AD INFO page as pdf.js returns it. The rows of the table are centered, some cells belong to both directions.
const toItems = (list) => list.map(([text, x, y]) => ({ text, x, y }));
const INFO_PAGE = [
    ['SKYGUIDE, CH-8602', 158, 8], ['AD INFO 1', 50, 575], ['LSTT', 382, 561], ['03/26 MAR 19', 50, 9], ['AD ELEV ft 1400', 140, 541],
    ['RWY BRG', 81, 315], ['TRUE/MAG', 81, 305], ['AVBL LEN', 176, 315], ['LDG', 187, 305], ['AVBL LEN', 230, 315], ['TKOF', 239, 305], ['SFC', 292, 305],
    ['09', 59, 291], ['092/088', 86, 291], ['27', 59, 277], ['272/268', 86, 277], ['900 x 20', 131, 284], ['800', 189, 291], ['900', 189, 277],
    ['Not AVBL', 239, 291], ['850', 243, 277], ['GRASS', 290, 284],
    ['1', 61, 237], ['Betriebszeiten:', 78, 237], ['1', 231, 237], ['OPR hours:', 248, 237], ['HX', 248, 228],
    ['2.1', 61, 200], ['Nur mit Bewilligung', 78, 200], ['2.1', 231, 200], ['Only with per-', 248, 200], ['mission.', 248, 191]
];

test('facts of the AIP charts', () => {
    const facts = readFacts([toItems(INFO_PAGE)]);
    equal([facts.ident, facts.issue, facts.elevation, facts.hours, facts.rules], ['LSTT', '2026-03-19', 1400, 'HX', ['Only with permission.']], 'texts');
    equal(facts.runways, [{ ends: [{ ident: '09', heading: 92, lda: 800, tora: 0 }, { ident: '27', heading: 272, lda: 900, tora: 850 }], length: 900, width: 20, surface: 'GRASS' }], 'runway');
    // Wrong lengths are dangerous, so a table with a gap is not used at all
    equal(readFacts([toItems(INFO_PAGE.filter(([text]) => text !== '800'))]).runways, undefined, 'a missing length');
    equal(readFacts([toItems(INFO_PAGE.filter(([text]) => text !== '272/268'))]).runways, undefined, 'a missing direction');
    equal(readFacts([toItems([['Holiday photo', 10, 10]])]), null, 'another PDF');

    const chart = readFacts([toItems([
        ['SKYGUIDE, CH-8602', 158, 8], ['VISUAL APPROACH CHART', 61, 556], ['LSTT', 382, 555], ['04/26 APR 16', 60, 8], ['ELEV 1401 ft (427 m)', 172, 556],
        ['W:', 114, 82], ['47° 18’ 00’’ N / 007° 30’ 00’’ E', 135, 82], ['ATIS (VFR)', 250, 572], ['121.105', 300, 573], ['TWR/VDF', 250, 564], ['120.105', 300, 564], ['119.700', 330, 564], ['INFO', 380, 572], ['124.700', 400, 572],
        ['VAR 3° E 2026.5', 72, 447], ['MNM ALT for AD overflight:', 89, 155], ['4500', 187, 159], ['E1', 117, 99], ['47° 12’ 00” N / 007° 36’ 00” E', 130, 99]
    ])]);
    equal(chart.frequencies, [{ type: 'ATIS', mhz: 121.105 }, { type: 'TWR', mhz: 120.105 }, { type: 'TWR', mhz: 119.7 }], 'frequencies');
    equal([chart.overflight, chart.variation, chart.points.map(p => p.ident).sort()], [4500, { value: 3, year: 2026 }, ['E1', 'W']], 'chart');
    near(chart.points.find(p => p.ident === 'E1').lng, 7.6, 0.0001, 'reporting point');
    const merged = mergeFacts([facts, null, chart]).get('LSTT');
    equal([merged.elevation, merged.issue, merged.runways.length], [1401, '2026-04-16', 1], 'the newest chart counts');
});

test('grass runway with its surface below the number', () => {
    const table = [
        ['SKYGUIDE, CH-8602', 158, 8], ['AD INFO 1', 50, 575], ['LSTT', 381, 561], ['03/26 MAR 19', 50, 9],
        ['RWY BRG', 81, 185], ['TRUE/MAG', 82, 176], ['LDG', 187, 175], ['TKOF', 239, 175],
        ['05', 60, 160], ['052/049', 87, 160], ['700 x 20', 132, 152], ['670', 189, 160], ['700', 243, 160], ['ASPH', 290, 152],
        ['23', 60, 144], ['232/229', 87, 144], ['700', 189, 144], ['670', 243, 144],
        ['05', 60, 129], ['GRASS', 52, 119], ['052/049', 87, 124], ['550 x 30', 132, 111], ['540', 189, 124], ['550', 243, 124], ['GRASS', 287, 111],
        ['23', 60, 104], ['GRASS', 52, 94], ['232/229', 87, 99], ['530', 189, 99], ['520', 243, 99]
    ];
    const { runways } = readFacts([toItems(table)]);
    equal(runways.map(r => [r.length, r.surface, ...r.ends.map(e => [e.ident, e.lda, e.tora])]), [[700, 'ASPH', ['05', 670, 700], ['23', 700, 670]], [550, 'GRASS', ['05', 540, 550], ['23', 530, 520]]], 'both runways');
    equal(readFacts([toItems(table.filter(([text]) => text !== '520'))]), null, 'a missing length');
});

test('circuits end at the edge of the map', () => {
    const frame = [10, 10, 110, 110];
    equal(clipLine([[20, 20], [50, 50]], frame), [[[20, 20], [50, 50]]], 'inside');
    equal(clipLine([[120, 20], [150, 20]], frame), [], 'an arrow in the legend');
    equal(clipLine([[60, 60], [160, 60]], frame), [[[60, 60], [110, 60]]], 'goes out');
    equal(clipLine([[60, 60], [60, 130], [80, 130], [80, 60]], frame), [[[60, 60], [60, 110]], [[80, 110], [80, 60]]], 'out and in again');
    equal(clipLine([[0, 50], [50, 50], [60, 60]], frame), [[[10, 50], [50, 50], [60, 60]]], 'comes in');
});

test('official data before collected data', () => {
    const field = { ...structuredClone(FIELD), id: 'x', kind: 'airfield', country: 'CH', frequencies: [{ type: 'AFIS', name: '', mhz: 123.2 }, { type: 'ATIS', name: '', mhz: 121.1 }, { type: 'FIS', name: '', mhz: 124.7 }] };
    const abroad = { ...field, ident: 'EDXX', country: 'DE' };
    const official = { edition: 2026, airfields: [{ ident: 'LSTT', name: 'Official', lng: 8.001, lat: 47, mhz: 123.205, elevation: 1405 }, { ident: 'LSVX', name: 'Glacier', lng: 7, lat: 46, isMountain: true }], information: [], borders: [] };
    const [found, other, glacier] = applyOfficial([field, abroad], new Map(), official);
    equal([found.name, found.elevation, found.lng, found.frequencies.map(f => [f.type, f.mhz])], ['Official', 1405, 8.001, [['AD', 123.205], ['ATIS', 121.1]]], 'Swiss airfield');
    equal(other, abroad, 'other countries stay');
    equal(field.elevation, 1400, 'the original stays');
    ok(/mountain landing/i.test(glacier.name), 'never an alternate');
    ok(describeSources(found).isPartly, 'runways from volunteers');
    const facts = new Map([['LSTT', { ident: 'LSTT', issue: '2026-03-19', elevation: 1406, frequencies: [{ type: 'TWR', mhz: 118.1 }], runways: [{ ends: [{ ident: '09', heading: 92, lda: 800, tora: 0 }, { ident: '27', heading: 272, lda: 900, tora: 850 }], length: 900, width: 20, surface: 'GRASS' }] }]]);
    const [own] = applyOfficial([field], facts, official);
    equal([own.elevation, own.frequencies.map(f => f.mhz), own.runways[0].length, own.runways[0].ends[0].tora, own.runways[0].ends[0].lng], [1406, [118.1], 900, 0, 8], 'own AIP chart');
    ok(!describeSources(own).isPartly, 'all official');
    facts.get('LSTT').issue = '2024-03-19';
    equal(applyOfficial([field], facts, official)[0].elevation, 1405, 'an old chart does not replace the ICAO chart');
});

test('flight information service', async () => {
    await loadOfficial();
    const name = (lng, lat) => getInformationAt({ lng, lat })?.name ?? null;
    equal([name(8.55, 47.45), name(6.1, 46.23), name(7.6, 47.5), name(7.4, 47.18), name(9.5, 48.3)], ['Zurich Information', 'Geneva Information', 'Bale Information', 'Zurich Information', null], 'places');
    const [from, to] = [{ lng: 6.62, lat: 46.55 }, { lng: 8.86, lat: 47.2 }]; // Lausanne to Wangen-Lachen
    const total = distance(from, to);
    const parts = getInformationAlong(from, to, total);
    equal(parts.map(p => p.mhz), [126.35, 124.7], 'in the order of the flight');
    equal([parts[0].d, parts[1].d > 30 && parts[1].d < total - 30], [0, true], 'place of the change');
    equal(getInformationAlong(to, from, total).map(p => p.mhz), [124.7, 126.35], 'way back');
    equal(getInformationAlong(from, from, 0).map(p => p.mhz), [126.35], 'around an airfield');
    // Each name has to be on its own side of the border
    const labels = informationToGeoJson().features.filter(f => f.geometry.type === 'Point');
    ok(labels.length > 10 && labels.every(f => name(...f.geometry.coordinates).replace('Information', 'Info').toUpperCase() === f.properties.name.split('\n')[0]), 'names');
});

test('circuits of a chart', () => {
    // A page of 0.2 x 0.1 degrees around the airfield
    const corners = [[7.9, 47.05], [8.1, 47.05], [8.1, 46.95], [7.9, 46.95]];
    const points = [[0, 0], [1, 0], [1, 1], [0, 1]].map((page, i) => ({ page, map: corners[i] }));
    const placed = placeCircuits({ lines: [{ points: [[0, 0], [0.5, 0.5]], altitude: 2500 }], arrows: [] }, { points }, 1.37);
    near(placed.lines[0].points[0][0], 7.9, 0.003, 'left edge');
    near(placed.lines[0].points[1][1], 47, 0.001, 'middle');
    equal(placed.lines[0].altitude, 2500, 'altitude');
    const charts = [{ title: 'OTHER', circuits: null }, { title: 'LSTT VAC', circuits: placed }];
    equal(findCircuit(FIELD, charts).chart, 'LSTT VAC', 'chart of the airfield');
    equal(findCircuit({ ...FIELD, lng: 8.5 }, charts), null, 'airfield without a chart');
    // Three lines of one circuit: each begins where the one before ends, in any direction
    const [end, threshold] = FIELD.runways[0].ends.toReversed();
    const at = (x, y) => destination(destination(threshold, 90, x), 0, y);
    const [first, downwind, last] = [[at(0.9, 0), at(1.8, 0.1), at(1.7, 0.8)], [at(1.5, 0.9), at(-1.2, 0.9)], [at(-1.4, 0.8), at(-1.5, 0.1), at(-0.3, 0)]].map(list => ({ points: list, altitude: null }));
    const turned = { ...downwind, points: downwind.points.toReversed() };
    const way = joinCircuit([last, turned, first], end, threshold);
    equal(way.map(l => l.points[0]), [first, downwind, last].map(l => l.points[0]), 'order and direction');
    equal(joinCircuit([last], end, threshold), null, 'a circuit with a gap');
    // Two lines that meet close to the runway: the second one is the turn to the final
    const place = (x, y) => ({ lng: 8 + x / 41, lat: 47 + y / 60 }); // NM
    const around = { points: [place(0.8, 0), place(1.1, 0.4), place(0, 0.4)], altitude: 2300 };
    const base = { points: [place(0, 0.4), place(-0.6, 0.3), place(-0.3, 0)], altitude: null };
    equal(joinCircuit([base, around], place(0.3, 0), place(0, 0)).length, 2, 'no corner is cut');
});

test('circuit at its real height', () => {
    const field = { ident: 'LSTT', lng: 8, lat: 47, elevation: 1000, runways: [] };
    const at = (x, y) => { const p = destination(destination(field, 90, x), 0, y); return [p.lng, p.lat]; };
    const end = (x) => { const [lng, lat] = at(x, 0); return { lng, lat }; };
    field.runways = [{ length: 741, ends: [{ ident: '09', heading: 90, ...end(-0.2) }, { ident: '27', heading: 270, ...end(0.2) }] }];
    // An arrowhead at the end of a line, with its tip in this direction (east, north)
    const arrow = (x, y, u, v) => [at(x + u * 0.1, y + v * 0.1), at(x - v * 0.03, y + u * 0.03), at(x + v * 0.03, y - u * 0.03)];
    const first = { points: [at(0.4, 0), at(2, 0), at(2, 1)], altitude: null };
    const downwind = { points: [at(1.9, 1.1), at(-3, 1.1)], altitude: 2000 };
    const last = { points: [at(-3.1, 1), at(-3.1, 0), at(-0.4, 0)], altitude: null };
    const arrows = [arrow(2, 1, 0, 1), arrow(-3, 1.1, -1, 0), arrow(-0.4, 0, 1, 0)];
    const { lines, arrows: heads } = liftCircuit({ lines: [first, downwind, last], arrows, altitude: null }, field, null);
    const height = (line, i) => lines[line].points.at(i).altitude;
    // 500 ft/min at 75 kt are 400 ft per NM, from the middle of the runway
    near(height(0, 0), 1160, 5, 'begins to climb');
    near(height(0, -1), 2000, 1, 'has reached the circuit');
    equal([lines[0].altitude, lines[2].altitude, lines[2].isAssumed], [2000, 2000, false], 'all lines of a circuit have its altitude');
    near(height(2, -1), 1080, 5, 'shortly before the threshold');
    ok(lines.flatMap(l => l.points).every(p => p.altitude >= 1000 && p.altitude <= 2000), 'between the airfield and the circuit');
    equal(heads.length, 3, 'arrowheads');
    // The same lines, drawn from their end to their beginning
    const turned = [first, downwind, last].map(l => ({ ...l, points: l.points.toReversed() }));
    const again = liftCircuit({ lines: turned, arrows, altitude: null }, field, null);
    near(again.lines[0].points[0].altitude, 1160, 5, 'the arrowheads tell the direction');
    const slow = liftCircuit({ lines: [first, downwind, last], arrows, altitude: null }, field, { climbRate: 250, climbSpeed: 75, descentRate: 500 });
    near(slow.lines[0].points[0].altitude, 1080, 5, 'a weak aircraft');
    const unknown = liftCircuit({ lines: [{ ...downwind, altitude: null }], arrows: [], altitude: null }, field, null);
    equal([unknown.lines[0].altitude, unknown.lines[0].isAssumed], [2000, true], '1000 ft above the airfield is assumed');
    equal(liftCircuit({ lines: [{ ...downwind, altitude: null }], arrows: [], altitude: 2500 }, field, null).lines[0].altitude, 2500, 'altitude of the legend');
    equal(getCircuitSlopes(null), { up: 400, down: 400 }, 'without an aircraft');
    const kinds = { lines: [{ kind: 'single' }, { kind: 'multi' }, { kind: null }], arrows: ['a', 'b'], arrowKinds: ['single', 'multi'] };
    const select = (aircraft) => { const c = selectCircuit(kinds, aircraft); return [c.lines.length, c.arrows.join('')]; };
    equal([null, { engine: 'SE' }, { engine: 'ME' }].map(select), [[3, 'ab'], [2, 'a'], [2, 'b']], 'one or several engines');
    // A circuit in both directions: the runway in use decides
    const both = [arrow(1.9, 1.1, 1, 0), arrow(-3, 1.1, -1, 0), arrow(0.4, 0, -1, 0), arrow(-0.4, 0, 1, 0)];
    for (const [runway, end] of [['09', 2], ['27', 0]]) {
        const { lines: way } = liftCircuit({ lines: [first, downwind, last], arrows: both, altitude: null }, field, null, null, runway);
        near(way[end].points.at(-1).altitude, 1080, 5, `lands on runway ${runway}`);
        near(way[2 - end].points[0].altitude, 1160, 5, `takes off from runway ${runway}`);
    }
});

test('cruise climb', () => {
    const aircraft = { climbRate: 800, climbSpeed: 70, cruiseClimbRate: 500, cruiseClimbSpeed: 90, descentRate: 500 };
    near(getClimb(aircraft, 6500, { from: 1500, to: 1500 }, 120, 60).minutes, 10, 0.001, 'counts for the route');
    near(getClimb(aircraft, 6500, { from: 1500, to: 1500 }, 120, 60).distance, 15, 0.001, 'with its own speed');
    near(getCircuitSlopes(aircraft).up, 685.7, 0.1, 'the circuit uses the climb after take-off');
    near(getCircuitSlopes({ ...aircraft, climbRate: null }).up, 333.3, 0.1, 'or the only one there is');
});

test('areas that are not active', () => {
    const { fields, airspaces, active, flight } = app;
    const dabs = getDabs();
    const around = (p, r) => [[p.lng - r, p.lat - r], [p.lng + r, p.lat - r], [p.lng + r, p.lat + r], [p.lng - r, p.lat + r], [p.lng - r, p.lat - r]];
    const space = (name, type, p, lower = 0) => ({ id: name, name, type, source: 'swiss', lower: { value: lower, unit: 'AMSL' }, upper: { value: 9000, unit: 'AMSL' }, polygons: [around(p, 0.05)] });
    const middle = { lng: 8.02, lat: 47.18 };
    try {
        app.active = null;
        app.flight = { ...createFlight(), altitude: 4500, route: [ZURICH, BERN], offBlock: '2026-12-19T10:00:00.000Z' };
        app.airspaces = [space('LSR83 TEST', 'R', middle), space('TMA TEST', 'TMA', middle), space('CTR TEST', 'CTR', middle), space('LSD12', 'Q', { lng: 9.5, lat: 46 }), space('TMA HIGH', 'TMA', middle, 8000)];
        equal(findAreas('D-AREA LS-D12 and LSR83A, LSZH'), ['D12', 'R83'], 'names');
        equal(findMarkable(app.flight).map(s => s.name), ['LSR83 TEST', 'TMA TEST'], 'near the route, without the CTR');
        saveDabs(null);
        equal(getActiveSpaces().length, 5, 'without marks');
        app.flight.inactive = { day: '2026-12-19', keys: ['LSR83 TEST 0 AMSL 9000 AMSL', 'CTR TEST 0 AMSL 9000 AMSL'] };
        equal(getActiveSpaces().map(s => s.name), ['TMA TEST', 'CTR TEST', 'LSD12', 'TMA HIGH'], 'a CTR can not be marked');
        saveDabs({ day: '2026-12-19', areas: ['R83'], isComplete: true });
        ok(isInDabs(app.airspaces[0]) && getActiveSpaces().length === 5, 'the DABS counts more than the mark');
        saveDabs({ day: '2026-12-18', areas: ['R83'], isComplete: true });
        equal(getActiveSpaces().length, 4, 'the DABS of another day');
        app.flight.offBlock = '2026-12-20T10:00:00.000Z';
        ok(!createInactiveTest()(app.airspaces[0]), 'the marks belong to one day');
    } finally {
        Object.assign(app, { fields, airspaces, active, flight });
        saveDabs(dabs);
    }
});

test('simulation on the planned path', async () => {
    const { fields, aircraft, map } = app;
    const end = { ...FIELD, ident: 'LSTU', elevation: 1500, ...destination(FIELD, 40, 25) };
    end.runways = [{ ...FIELD.runways[0], ends: [{ ident: '36', heading: 0, lng: end.lng, lat: end.lat }, { ident: '18', heading: 180, ...destination(end, 0, 0.5) }] }];
    app.fields = { ...fields, byIdent: new Map([['LSTT', FIELD], ['LSTU', end]]), variations: [] };
    app.aircraft = [{ ...AIRCRAFT, climbRate: 700, climbSpeed: 75, descentRate: 500 }];
    const field = (f) => ({ name: f.ident, fieldId: f.ident, lng: f.lng, lat: f.lat });
    const corner = { name: 'W', ...destination(FIELD, 100, 14) };
    try {
        const flight = { ...createFlight(), aircraftId: 'a', altitude: 5500, route: [field(FIELD), corner, field(end)] };
        const path = await createPath(flight);
        const total = distance(flight.route[0], corner) + distance(corner, flight.route[2]);
        const off = (p) => distanceToLine(p, flight.route.map(w => [w.lng, w.lat]));
        const s = { path, index: 0, s: 0, speed: 0, time: 0, wait: 0 };
        let [worst, top, jump, closest, last] = [0, 0, 0, Infinity, null];
        for (let i = 0; i < 4000 && s.s < path.at(-1).s; i++) {
            move(s, 0.5);
            const p = getPosition(s);
            if (distance(p, flight.route[0]) > 3 && distance(p, flight.route[2]) > 3.5) worst = Math.max(worst, off(p));
            if (last) jump = Math.max(jump, Math.abs(p.altitude - last.altitude), distance(p, last) * 1000);
            top = Math.max(top, p.altitude);
            closest = Math.min(closest, distance(p, corner));
            last = p;
        }
        near(worst, 0, 0.02, 'distance from the route');
        near(closest, 0, 0.0001, 'the waypoint itself');
        near(top, 5500, 1, 'planned altitude');
        ok(jump < 40, `no jumps, but ${jump}`);
        near(last.altitude, 1500, 1, 'on the runway');
        near(distance(last, end), 0.25, 0.1, 'stands on the runway');
        near(path.at(-1).s, total, 2, 'length');
        ok(s.s === path.at(-1).s, 'reaches the end');
        // Without a point between, the climb must be the planned one too
        const direct = { ...flight, route: [field(FIELD), field(end)] };
        const { at } = getAltitudeProfile(direct);
        const onTheWay = (await createPath(direct)).filter(p => distance(p, direct.route[0]) > 4 && distance(p, direct.route[1]) > 4);
        near(Math.max(...onTheWay.map(p => Math.abs(p.altitude - at(distance(direct.route[0], p))))), 0, 20, 'direct route');
        app.map = { charts: [] };
        equal(await createPath({ ...flight, route: [field(FIELD), field(FIELD)] }), null, 'around the airfield without a chart');
    } finally {
        Object.assign(app, { fields, aircraft, map });
    }
});

test('rating of the approach', () => {
    const touch = destination({ lng: 8, lat: 47 }, 90, 0.1);
    const points = [];
    for (let i = 0; i <= 90; i++) { // 70 kt on a path of three degrees
        const d = ((90 - i) * 2 * 70) / 3600;
        const p = destination(touch, 270, d);
        points.push([i * 2000, p.lng, p.lat, Math.round(1400 + d * 318), 70, 90]);
    }
    const result = rateApproach(points, 180000, FIELD);
    near(result.slope, 3, 0.5, 'path');
    near(result.spread, 0, 0.1, 'spread');
    equal(result.runway, '09', 'runway');
    near(result.touchdown, 185, 130, 'touchdown');
});

// --- Plan ---

const AIRCRAFT = {
    id: 'a', registration: 'HB-TST', tas: 100, fuelFlow: 30, usableFuel: 140, taxiFuel: 5, fuelDensity: 0.72, fuelArm: 2.4, emptyMass: 700, emptyArm: 2.2, mtom: 1100,
    stations: [{ name: 'Front', arm: 2, max: 200 }], envelope: [[2, 600], [2.6, 600], [2.6, 1150], [2, 1150]], checklists: []
};

function createTestFlight() {
    app.aircraft = [AIRCRAFT];
    return { ...createFlight(), offBlock: '2026-06-21T10:00:00.000Z', aircraftId: 'a', altitude: 5500, route: [ZURICH, BERN], fuelOnBoard: 100, loads: { 0: 160 }, manualWind: { dir: 0, speed: 0 } };
}

test('plan', () => {
    const plan = computePlan(createTestFlight());
    near(plan.distance, distance(ZURICH, BERN), 0.01, 'distance');
    near(plan.minutes, (plan.distance / 100) * 60, 0.1, 'minutes');
    near(plan.fuel.trip, (plan.minutes / 60) * 30, 0.1, 'trip fuel');
    near(plan.arrival - Date.parse('2026-06-21T10:00Z'), plan.minutes * 60000, 1000, 'arrival');
});

test('mass and balance', () => {
    const flight = createTestFlight();
    const balance = computeBalance(flight, computePlan(flight));
    near(balance.zeroFuel.mass, 860, 0.01, 'without fuel');
    ok(balance.takeoff.isInside, 'inside the envelope');
    flight.loads = { 0: 400 };
    ok(!computeBalance(flight, computePlan(flight)).takeoff.isInside, 'too heavy');
});

test('maintenance', () => {
    const day = Date.parse('2026-06-21T00:00Z');
    equal(findMaintenance({ maintenance: { insurance: '2026-06-20', annual: '2027-01-01' } }, day).map(x => x[1]), [true], 'expired insurance');
    equal(findMaintenance({ maintenance: { hours: 98, nextCheck: 100 } }, day).length, 1, 'check soon');
    equal(findMaintenance({}, day), [], 'nothing entered');
});

test('personal minimums and foehn', () => {
    const saved = options.minimums;
    options.minimums = { wind: 15, gust: null, crosswind: null, ceiling: 2000, visibility: null };
    try {
        const flight = createTestFlight();
        flight.briefing = { metars: [{ ident: 'LSZH', wind: { dir: 240, speed: 20, gust: null }, ceiling: 3000, visibility: 9999 }], forecasts: [], places: {} };
        equal(findMinimumIssues(flight).length, 1, 'only the wind');
    } finally {
        options.minimums = saved;
    }
    equal(describeFoehn(2), null, 'small difference');
    ok(describeFoehn(6).startsWith('South foehn'), 'south');
    ok(describeFoehn(-9).startsWith('North foehn'), 'north');
});

test('phases', () => {
    const flight = { ...createTestFlight(), times: {}, phase: 'taxi' };
    const now = (position, isAirborne) => ({ position, altitude: 5500, time: Date.parse('2026-06-21T10:30Z'), isAirborne });
    equal(detectPhase(flight, now(ZURICH, false)), 'taxi', 'before');
    flight.times = { takeoff: '2026-06-21T10:10Z' };
    equal(detectPhase(flight, now(destination(ZURICH, 230, 2), true)), 'departure', 'after take-off');
    equal(detectPhase(flight, now(destination(ZURICH, 230, 25), true)), 'cruise', 'on the way');
    equal(detectPhase({ ...flight, phase: 'cruise' }, now(destination(BERN, 45, 8), true)), 'arrival', 'before Bern');
});

test('runway warnings', () => {
    const { fields } = app;
    app.fields = new AirfieldDirectory();
    app.fields.nearest = () => [{ airfield: FIELD, distance: 0.1 }];
    app.fields.byIdent = new Map([['LSTT', FIELD], ['LSZB', { ident: 'LSZB', name: 'Bern', frequencies: [], runways: [] }]]);
    try {
        const flight = { ...createTestFlight(), phase: 'taxi', route: [{ name: 'LSTT', fieldId: 'x', lng: 8, lat: 47 }, { ...BERN, fieldId: 'y' }] };
        const at = (p, track, knots) => ({ fix: { ...p, accuracy: 5, speed: knots / 1.94384 }, track });
        ok(checkRunway(at(destination({ lng: 8, lat: 47 }, 90, 0.05), 90, 20), { isAirborne: false, height: 0 }, flight).text.startsWith('Runway 09'), 'on the runway');
        checkRunway(at({ lng: 8, lat: 47 }, 90, 2), { isAirborne: false, height: 0 }, flight);
        equal(checkRunway(at(destination({ lng: 8, lat: 47 }, 0, 0.3), 90, 45), { isAirborne: false, height: 0 }, flight).text, 'Not on a runway', 'on the taxiway');
        const onFinal = [at(destination({ lng: 8, lat: 47 }, 270, 0.8), 90, 65), { isAirborne: true, height: 300 }];
        clearHeights();
        equal(checkRunway(...onFinal, { ...flight, phase: 'departure' }), null, 'after take-off');
        const final = checkRunway(...onFinal, { ...flight, phase: 'cruise' });
        ok(final.text.includes('Runway 09') && final.isSerious, 'not the destination');
    } finally {
        app.fields = fields;
    }
});

// --- Airspaces, notices, obstacles ---

const OPENAIR = `AC R
AN LS-R99 TEST
AH FL 100
AL GND
DP 47:00:00 N 008:00:00 E
DP 47:00:00 N 008:20:00 E
DP 47:20:00 N 008:20:00 E
DP 47:20:00 N 008:00:00 E
`;

test('airspaces', () => {
    const spaces = parseOpenAir(OPENAIR, 'test');
    equal(spaces.length, 1, 'count');
    const samples = [{ lng: 8.1, lat: 47.1, altitude: 5000, ground: 1500, d: 0 }];
    equal(findCrossings(spaces, samples, 1013).length, 1, 'inside');
    equal(findCrossings(spaces, [{ ...samples[0], altitude: 12000 }], 1013).length, 0, 'above');
    const timed = [{ ...spaces[0], from: '2026-06-21T10:00Z', to: '2026-06-21T12:00Z' }];
    equal(findCrossings(timed, samples, 1013, Date.parse('2026-06-21T13:00Z')).length, 0, 'no longer active');
    equal(findCrossings(timed, samples, 1013, Date.parse('2026-06-21T11:00Z')).length, 1, 'active');
    ok(parseLimit('FL 110').unit === 'FL' && parseLimit('GND').value === 0, 'limits');
});

test('NOTAM', () => {
    const [n, ...rest] = parseNotams(`(B1234/26 NOTAMN
Q) LSAS/QRDCA/IV/BO/W/000/120/4712N00828E005
A) LSAS B) 2612190800 C) 2612191600
E) DANGER AREA ACTIVATED
F) GND G) FL120)

(B1235/26 NOTAMC B1200/26
Q) LSAS/QRDCA/IV/BO/W/000/120/4712N00828E005
A) LSAS B) 2612190800)`);
    equal(rest.length, 0, 'cancellations are left out');
    equal([n.id, n.from, n.to, n.radius, n.isArea], ['B1234/26', '2026-12-19T08:00:00.000Z', '2026-12-19T16:00:00.000Z', 5, true], 'content');
    equal(n.text, 'DANGER AREA ACTIVATED', 'text');
    near(distance({ lng: toAirspace(n).polygons[0][0][0], lat: toAirspace(n).polygons[0][0][1] }, n.center), 5, 0.01, 'circle');
});

test('DABS', () => {
    const y = 400;
    const items = [['LSD12', 40], ['1200 - 1700', 110], ['GND', 200], ['3000m / 9850ft', 260], ['470140N 0085126E', 360], ['3.6KM / 2.0NM', 460], ['D-AREA LSD12 SIHLTAL ACT.', 560]].map(([text, x]) => ({ text, x, y }));
    const [area] = parseDabs(items, '2026-12-18');
    equal([area.id, area.from, area.to, area.radius, area.upper.value], ['DABS LSD12', '2026-12-18T12:00:00.000Z', '2026-12-18T17:00:00.000Z', 2, 9850], 'row');
    near(area.center.lat, 47.0278, 0.001, 'latitude');
});

test('obstacles', async () => {
    near(distanceToLine({ lng: 8, lat: 47 }, [[7.9, 47.1], [8.1, 47.1]]), 6, 0.01, 'distance to a cable');
    const { obstacles } = await loadObstacles();
    ok(obstacles.length > 5000, 'the file is complete');
    const [kind, , top, line] = obstacles.find(o => o[0] === 'mast');
    const way = Array.from({ length: 20 }, (_, i) => ({ ...destination({ lng: line[0][0], lat: line[0][1] }, 270, 2 - i * 0.1), altitude: top, d: i * 0.1 }));
    ok(findObstacle(way), `${kind} ahead`);
    equal(findObstacle(way.map(s => ({ ...s, altitude: top + 5000 }))), null, 'far above');
});

// --- Weather and traffic ---

test('METAR and TAF', () => {
    const metar = parseMetar('LSZH 191150Z 24015G27KT 9999 BKN025 OVC040 12/08 Q1009', new Date('2026-12-19T12:00Z'));
    equal([metar.wind.dir, metar.wind.speed, metar.wind.gust, metar.ceiling], [240, 15, 27, 2500], 'METAR');
    const tafs = parseTafs('TAF LSZH 190525Z 1906/2012 24008KT 9999 FEW030=\nTAF LSZH 191125Z 1912/2018 24012KT 9999 SCT030 TEMPO 1912/1916 4000 SHRA PROB30 TEMPO 1913/1915 TSRA BECMG 1918/1920 VRB03KT=', new Date('2026-12-19T12:00Z'));
    equal(tafs.length, 1, 'only the latest');
    equal(tafs[0].time, '2026-12-19T11:25:00.000Z', 'time');
    equal(splitTaf(tafs[0].raw).split('\n').length, 4, 'changes on their own lines');
});

test('traffic', () => {
    const list = parseTraffic('<markers><m a="47.1,8.2,AB,HB-1234,1500,11:20:00,12,90,185,1.0,1,LSZF,0,abc"/><m a="47.1,8.2,XY,_ab,900,11:00:00,900,90,100,0,1,LSZF,0,def"/></markers>');
    equal(list.length, 1, 'old ones are left out');
    near(list[0].altitude, 4921, 1, 'feet');
    near(list[0].speed, 100, 0.2, 'knots');
});

// --- Files ---

test('routes as files and links', () => {
    const route = [ZURICH, { name: 'Lake <A&B>', lng: 8.1, lat: 47.2 }, BERN];
    equal(parseRouteFile(toGpx(route, 'x')).map(w => w.name), ['LSZH', 'Lake <A&B>', 'LSZB'], 'GPX');
    equal(parseRouteFile(toFpl(route, 'x')).map(w => w.name), ['LSZH', 'LAKEAB', 'LSZB'], 'FPL');
    const link = toRouteLink(route, 'https://example.org/');
    equal(parseRouteLink(new URL(link).hash).map(w => w.name), route.map(w => w.name), 'link');
    equal(parseRouteLink('#route=x'), null, 'damaged link');
    equal(parseRouteFile('no file'), [], 'no file');
    equal(simplify([{ lng: 8, lat: 47 }, { lng: 8.1, lat: 47.0001 }, { lng: 8.2, lat: 47 }], 0.5).length, 2, 'straight line');
});

test('logbook import', () => {
    const { entries, skipped } = parseLogbook('Datum;Von;Abflugzeit;Nach;Ankunftszeit;Gesamtzeit;Kennzeichen;Landungen\n18.12.2026;LSZH;10:05;LSZB;10:50;0:45;HB-ABC;1\n;;;;;;;\nxx;LSZH;;LSZB;;;;');
    equal([entries.length, skipped], [1, 1], 'rows');
    equal([entries[0].date, entries[0].minutes, entries[0].arrival, entries[0].landingsDay], ['2026-12-18', 45, 'LSZB', 1], 'German');
    const foreflight = parseLogbook('ForeFlight Logbook Import\n\nAircraft Table\nAircraftID,TypeCode\nHBABC,P28A\n\nFlights Table\nDate,AircraftID,From,To,TimeOut,TimeIn,TotalTime,DayLandingsFullStop,PilotComments\n2026-12-18,HBABC,LSZH,LSZB,1005,1050,0.8,1,"nice, calm"\n');
    equal([foreflight.entries[0].minutes, foreflight.entries[0].departureTime, foreflight.entries[0].remarks], [48, '10:05', 'nice, calm'], 'other program');
    equal(parseMinutes('1,5'), 90, 'decimals');
    equal(parseDate('3/4/2026'), '2026-04-03', 'day first');
    const american = parseLogbook('Date,From,To,TotalTime\n12/05/2026,KJFK,KBOS,1.0\n12/18/2026,KBOS,KJFK,1.0\n');
    equal([american.entries.map(e => e.date), american.skipped], [['2026-12-05', '2026-12-18'], 0], 'month first');
    const block = parseLogbook('Datum;Von;Blockzeit ab;Nach;Blockzeit an;Gesamtzeit;Wetter\n18.12.2026;LSZH;10:05;LSZB;10:50;0:45;gut\n');
    equal([block.entries[0].arrivalTime, block.unknown], ['10:50', ['Wetter']], 'columns');
    equal(parseLogbook('Date,From,To,Total,Engines\n2026-12-18,LSZH,LSZB,0:45,SE\n').unknown, [], 'own export');
    equal(parseCsv('a,b\n"x ""y""",2\n'), [{ a: 'x "y"', b: '2' }], 'quotes');
});

test('revalidation and cost', () => {
    const entry = (change) => ({ date: '2026-06-01', minutes: 60, role: 'PIC', landingsDay: 1, engine: 'SE', ...change });
    const many = [...Array.from({ length: 12 }, () => entry()), entry({ role: 'Dual' })];
    ok(checkRevalidation(many, '2027-03-31').isDone, 'everything is done');
    ok(!checkRevalidation(many.slice(0, 12), '2027-03-31').isDone, 'training is missing');
    ok(!checkRevalidation(many, '2028-03-31').isDone, 'wrong year');
    const cost = computeCost({ persons: 2, cost: { fees: 20 }, times: { offBlock: '2026-06-01T10:00Z', onBlock: '2026-06-01T11:30Z' } }, { hourPrice: 200 });
    equal([cost.total, cost.perPerson], [320, 160], 'cost');
});

test('weighing report', () => {
    const found = findValues("Leermasse: 712.5 kg\nSchwerpunkt 2.21 m\nMax. Startmasse 1'111 kg");
    equal(found.map(v => [v.key, v.value]), [['emptyMass', 712.5], ['emptyArm', 2.21], ['mtom', 1111]], 'German report');
    equal(findValues('Empty weight 1500 lbs').map(v => Math.round(v.value)), [680], 'pounds');
});

test('open flightmaps', () => {
    equal(getCycle(new Date('2026-01-22T12:00Z')), '2601', 'first cycle');
    equal(getCycle(new Date('2026-12-19T12:00Z')), '2612', 'twelfth cycle');
    const points = parsePoints('<Dpn><DpnUid mid="1"><codeId>E</codeId><geoLat>47.5N</geoLat><geoLong>8.6E</geoLong></DpnUid><codeType>VFR-MRP</codeType><txtName>ECHO</txtName></Dpn><Dpn><DpnUid mid="2"><codeId>X</codeId></DpnUid><codeType>ICAO</codeType></Dpn>');
    equal(points.map(p => [p.ident, p.lat, p.isMandatory]), [['E', 47.5, true]], 'points');
});

test('airspaces of two files', () => {
    const space = (name, upper, lng) => ({ type: 'D', name, lower: { value: 0, unit: 'AGL' }, upper: { value: upper, unit: 'AMSL' }, polygons: [[[lng, 47]]], id: 'x' });
    const merged = mergeSpaces([[space('A', 3000, 8), space('A', 3000, 9)], [space('A', 3000, 8.001), space('A', 5000, 8), space('B', 3000, 13)]]);
    equal(merged.map(s => [s.name, s.upper.value]), [['A', 3000], ['A', 3000], ['A', 5000], ['B', 3000]], 'each airspace once');
    equal(new Set(merged.map(s => s.id)).size, 4, 'own ids');
});

test('airspaces below a Swiss one', () => {
    const square = [[[6, 45.8], [6.3, 45.8], [6.3, 46.1], [6, 46.1]]];
    const limit = (value, unit) => ({ value, unit });
    const geneva = { type: 'TMA', name: 'GENEVA SECTOR 8', lower: limit(95, 'FL'), upper: limit(195, 'FL'), polygons: square };
    const annecy = { type: 'CTR', name: 'CTR ANNECY', lower: limit(0, 'AGL'), upper: limit(3500, 'AMSL'), polygons: square };
    const copy = { ...geneva, type: 'C', name: 'TMA GENEVE 8' };
    equal(selectAirspaces([annecy, copy], [geneva]).map(s => s.name), ['CTR ANNECY'], 'only the copy is left out');
});

test('area with known airspaces', () => {
    const at = (name, lng, lat) => ({ name, lng, lat });
    const [grenchen, samedan, innsbruck, munich, milan] = [at('LSZG', 7.417, 47.182), at('LSZS', 9.884, 46.534), at('LOWI', 11.344, 47.26), at('EDDM', 11.786, 48.354), at('LIML', 9.277, 45.445)];
    equal(findUnknownLeg([grenchen, at('LSZH', 8.549, 47.465)], false), null, 'inside Switzerland');
    equal(findUnknownLeg([grenchen, samedan, innsbruck], false), { from: samedan, to: innsbruck }, 'abroad, not loaded');
    equal(findUnknownLeg([grenchen, innsbruck, munich, at('LKPR', 14.26, 50.1), at('LOWW', 16.57, 48.11), at('LJLJ', 14.457, 46.224), milan], true), null, 'loaded');
    for (const outside of [at('LFMN', 7.215, 43.658), at('EDDH', 9.988, 53.63), at('LIRF', 12.239, 41.8), at('LFPG', 2.55, 49.01), at('LFLS', 5.329, 45.363), at('ELLX', 6.204, 49.627)]) {
        equal(findUnknownLeg([milan, outside], true)?.to, outside, outside.name);
    }
});

test('zip archive', async () => {
    // One stored file "a.txt" with the content "hi"
    const name = [97, 46, 116, 120, 116];
    const u16 = (n) => [n & 255, n >> 8];
    const u32 = (n) => [...u16(n & 65535), ...u16(n >>> 16)];
    const local = [...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(2), ...u32(2), ...u16(5), ...u16(0), ...name, 104, 105];
    const central = [...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(2), ...u32(2), ...u16(5), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...name];
    const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(1), ...u16(1), ...u32(central.length), ...u32(local.length), ...u16(0)];
    const files = await unzip(new Uint8Array([...local, ...central, ...end]).buffer, () => true);
    equal(new TextDecoder().decode(files.get('a.txt')), 'hi', 'content');
});

test('photo as chart', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 60;
    canvas.getContext('2d').fillRect(0, 0, 40, 60);
    const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const text = new TextDecoder('latin1').decode(await (await imageToPdf(photo)).arrayBuffer());
    ok(text.startsWith('%PDF-') && text.includes('/MediaBox [0 0 20 30]') && text.endsWith('%%EOF'), 'PDF with one page');
    const start = Number(text.match(/startxref\n(\d+)/)[1]);
    equal(text.slice(start, start + 4), 'xref', 'table of contents');
    equal(readPhotoTime(new ArrayBuffer(20)), null, 'photo without data');
});

test('names of several photos', () => {
    equal(getFreeName('image.jpg', new Set()), 'image.pdf', 'first');
    equal(getFreeName('image.jpg', new Set(['image.pdf', 'image 2.pdf'])), 'image 3.pdf', 'third');
});

test('stored areas', () => {
    const wmts = 'https://wmts.geo.admin.ch/1.0.0/ch.bazl.luftfahrtkarten-icao/default/current/3857';
    const found = listTiles(['https://tiles.openfreemap.org/planet/11/1072/716.pbf', 'https://tiles.openfreemap.org/planet/10/536/358.pbf', `${wmts}/11/1072/716.png`]);
    equal([...found].map(([kind, tiles]) => [kind, [...tiles]]), [['Base map', ['1072/716']], ['ICAO chart', ['1072/716']]], 'only the detailed zoom');
    // Three in a row and one below
    const [surface, border] = toShapes(new Set(['5/5', '6/5', '7/5', '5/6']), 11);
    equal(surface.geometry.coordinates.length, 2, 'one surface for each row');
    equal(border.geometry.coordinates.length, 10, 'only the outer sides');
    equal(toShapes(new Set(), 11).length, 0, 'nothing');
});

test('altimeter in cold air', () => {
    // Table of ICAO Doc 8168 for 5000 ft above an airfield at sea level: 280 ft at 0 °C, 490 ft at -10 °C
    equal([0, -10].map(t => Math.round(coldAirError(5000, 0, t) / 10) * 10), [280, 480], 'table');
    equal([coldAirError(5000, 0, 20), coldAirError(1000, 1500, -10)], [0, 0], 'no correction');
});

test('flight planned again', () => {
    const old = { ...createFlight(), id: 'old', route: [{ name: 'LSZG' }, { name: 'LSPV' }], persons: 2, loads: { a: 70 }, status: 'done', closed: true, briefing: {}, checks: { filed: true }, fuelOnBoard: 80, times: { takeoff: 'x' } };
    const next = copyAsNew(old);
    equal([next.status, next.stage, next.persons, next.loads.a, next.route.length], ['planned', 'plan', 2, 70, 2], 'taken over');
    equal([next.id === 'old', next.briefing, next.checks, next.fuelOnBoard, next.times, next.closed], [false, null, {}, null, {}, undefined], 'fresh');
    next.route[0].name = 'X';
    equal(old.route[0].name, 'LSZG', 'the old flight stays');
});

test('rating of a METAR', () => {
    const rate = (visibility, ceiling, hasThunderstorm = false) => rateMetar({ visibility, ceiling, hasThunderstorm });
    equal([rate(10000, null), rate(10000, 2500), rate(6000, null), rate(10000, 1000), rate(3000, null), rate(10000, null, true), rate(null, null), rate(null, 800)],
        ['good', 'fair', 'fair', 'poor', 'poor', 'poor', 'unknown', 'poor'], 'ratings');
});

test('usual cruising altitude', () => {
    const east = [{ course: 90, distance: 30 }, { course: 200, distance: 10 }];
    equal([5500, 6500, 5000].map(a => isUsualAltitude(a, east)), [true, false, false], 'east');
    equal([5500, 6500].map(a => isUsualAltitude(a, [{ course: 270, distance: 30 }])), [false, true], 'west');
});

test('translations', () => {
    for (const row of [...TEXTS, ...PATTERNS]) equal(row.length, 4, `languages of ${row[0]}`);
    const twice = TEXTS.map(r => r[0]).filter((text, i, all) => all.indexOf(text) !== i);
    equal(twice, [], 'entries that are there twice');
});

// tools/run_tests.py opens the page with ?report and waits for these messages
const report = async (path, text) => {
    if (location.search === '?report') await fetch(`/report/${path}`, { method: 'POST', body: text });
};

let failed = 0;
for (const { name, run } of tests) {
    const item = document.createElement('li');
    try {
        await run();
        item.textContent = `${name}: ok`;
    } catch (err) {
        failed++;
        item.className = 'failed';
        item.textContent = `${name}: ${err.message}`;
        console.error(name, err);
    }
    document.getElementById('results').append(item);
    await report('test', item.textContent);
}
const summary = failed ? `FAILED ${failed} of ${tests.length}` : `PASSED ${tests.length}`;
document.getElementById('summary').textContent = summary;
document.title = `${summary} – FlightTrack tests`;
await report('end', summary);
