// Stage 5: debriefing with replay, and the logbook

import { button, confirmDialog, downloadFile, failField, field, h, perFrame, selectField, setFieldError, toast } from './../ui.js';
import { computePlan, countRecentLandings } from './calculations.js';
import { createChart } from './charts.js';
import { copyAsNew, app, deleteFlight, getAircraft, getField, getFlights, getPilot, getRouteName, getStage, updateFlight } from './context.js';
import { createInkImage } from './ink.js';
import { formatClock, formatDuration, isNight } from './nav.js';
import { createPhotosCard } from './papers.js';
import { rateApproach } from './performance.js';
import { createEndorsementsCard, createSignatureCard, isSignatureValid } from './endorsements.js';
import { createCostCard, createImportButton, createRevalidationCard, createRulesCard, createStatisticsCard, printLogbook } from './statistics.js';
import { toKml } from './routes.js';
import { getDebriefTasks, showPlace } from './tasks.js';
import { format, toUnit, unitField, unitOf } from './../units.js';

const DAY = 86400000;

// Totals, flown flights and the entries of the logbook
export async function renderLogbook(root, signal) {
    const edit = (entry) => root.replaceChildren(...createEntryForm(entry, () => renderLogbook(root, signal)));
    // Closed by accident in the middle of an entry
    const draft = readDraft();
    if (draft && !draft.isDebrief) {
        edit(draft.entry);
        return toast('Your entry was not saved yet. Go on here.');
    }
    const flights = (await getFlights()).filter(f => getStage(f) === 'closed').sort((a, b) => b.created.localeCompare(a.created));
    if (!signal.aborted) root.replaceChildren(createTotals(), createRulesCard(), createRevalidationCard(), createEndorsementsCard(), createStatisticsCard(), createLogbook(edit, () => renderLogbook(root, signal)), createFlightList(flights));
}

const countLandings = (entry) => (entry.landingsDay || 0) + (entry.landingsNight || 0);
const entryMinutes = (entry) => entry.minutes || 0;
const sum = (list, get) => list.reduce((total, item) => total + (get(item) || 0), 0);

function createTotals() {
    const entries = app.logbook;
    const year = entries.filter(e => Date.now() - Date.parse(e.date) < 365 * DAY);
    const row = (label, value) => h('div', { class: 'value-row' }, h('span', {}, label), h('b', {}, value));
    const recent = countRecentLandings();
    return h('div', { class: 'card' },
        h('h3', {}, 'Totals'),
        row('Total time', formatDuration(sum(entries, entryMinutes))),
        row('As pilot in command', formatDuration(sum(entries.filter(e => e.role === 'PIC'), entryMinutes))),
        row('Last 12 months', formatDuration(sum(year, entryMinutes))),
        row('Landings', sum(entries, countLandings)),
        row('Landings in 90 days', recent),
        h('p', { class: 'small secondary-text' }, recent < 3 ? 'Carrying passengers needs 3 take-offs and landings in 90 days on the same class or type.' : 'Counts all aircraft. The 90-day rule applies per class or type.'));
}

function createFlightList(flights) {
    return h('div', { class: 'card' },
        h('h3', {}, 'Recorded flights'),
        flights.length
            ? h('ul', { class: 'leg-list' }, flights.map(f => h('li', {},
                h('span', { class: 'grow' }, h('b', {}, getRouteName(f)), h('small', { class: 'secondary-text' },
                    [(f.times.offBlock || f.created).slice(0, 10), getAircraft(f)?.registration, app.logbook.some(e => e.id === f.id) ? 'in the logbook' : 'not in the logbook'].filter(Boolean).join(', '))),
                button('Open', { onClick: () => app.showFlight(f) }))))
            : h('p', { class: 'secondary-text' }, 'Flights appear here after their debriefing.'));
}

function createLogbook(edit, reload) {
    const entries = app.logbook.toSorted((a, b) => `${b.date}${b.departureTime}`.localeCompare(`${a.date}${a.departureTime}`));
    return h('div', { class: 'card' },
        h('h3', {}, 'Logbook'),
        h('div', { class: 'button-row' },
            button('Add entry', { iconName: 'plus', onClick: () => edit(createEntry()) }),
            entries.length > 0 && button('Export CSV', { iconName: 'download', onClick: exportCsv }),
            entries.length > 0 && button('Print', { onClick: printLogbook }), createImportButton(reload)),
        h('ul', { class: 'leg-list' }, entries.map(e => h('li', {},
            h('span', { class: 'grow' },
                h('b', {}, `${e.date}  ${e.departure || '?'} – ${e.arrival || '?'}`),
                h('small', { class: 'secondary-text' }, `${formatDuration(entryMinutes(e))}, ${e.registration || 'no aircraft'}, ${e.role}, ${countLandings(e)} landing${countLandings(e) === 1 ? '' : 's'}`,
                    e.signature && h('span', { class: isSignatureValid(e) ? 'ok-text' : 'error-text' }, isSignatureValid(e) ? ', signed' : ', changed after the signature'))),
            button('Edit', { onClick: () => edit({ ...e }) })))));
}

// --- Debriefing ---

export async function renderDebrief(root, signal) {
    const { flight } = app;
    signal.addEventListener('abort', () => app.map.setTrack([]));
    const [saved, ink] = await Promise.all(['tracks', 'ink'].map(store => app.storage.get(store, flight.id)));
    if (signal.aborted) return;
    const points = saved?.points || [];
    const isInLogbook = app.logbook.some(e => e.id === flight.id);
    const save = async (change) => {
        const stored = updateFlight(change, flight);
        renderComparison();
        renderTasks();
        renderCost();
        await stored;
    };
    const tasks = h('div', { class: 'card tasks' });
    const renderTasks = () => {
        const open = getDebriefTasks(flight);
        tasks.replaceChildren(h('h3', {}, open.length ? 'Still to do' : 'Debrief is complete'),
            ...(open.length ? [h('ul', { class: 'issue-list' }, open.map(text => h('li', { class: 'task' }, h('span', { class: 'grow' }, text), button('Show me', { onClick: () => showPlace('times') }))))] : []));
    };
    const edit = () => {
        const open = getDebriefTasks(flight);
        if (open.length) {
            toast(`${open[0]} first.`, { type: 'error' });
            tasks.scrollIntoView();
            return;
        }
        const existing = app.logbook.find(e => e.id === flight.id);
        const draft = readDraft();
        const entry = draft?.entry.id === flight.id ? draft.entry : { ...existing, ...createEntry(flight, points), ...(existing && { role: existing.role, pic: existing.pic, remarks: existing.remarks }) };
        root.replaceChildren(...createEntryForm(entry, async (isSaved) => {
            if (!isSaved) return app.showFlight(flight);
            if (!existing) await addHours(flight);
            await updateFlight({ closed: true }, flight);
            app.showList();
        }, true));
        root.scrollTop = 0;
    };
    const comparison = h('div', { class: 'card' });
    const cost = h('div');
    const renderCost = () => {
        const isOpen = cost.querySelector('details')?.open || false;
        cost.replaceChildren(createCostCard(flight, save));
        cost.firstChild.open = isOpen;
    };
    const renderComparison = () => comparison.replaceChildren(...createComparison(flight));
    const timeField = (label, key) => field(`${label} (UTC)`, flight.times[key]?.slice(11, 16), (value) => {
        const start = flight.times.offBlock || flight.times.takeoff || flight.offBlock;
        let time = value ? Date.parse(`${start.slice(0, 10)}T${value}Z`) : null;
        if (time && key !== 'offBlock' && time < Date.parse(start) - DAY / 2) time += DAY; // After midnight
        save({ times: { ...flight.times, [key]: time ? new Date(time).toISOString() : null } });
    }, { type: 'time' });
    const replay = points.length > 1 ? createReplay(points) : h('p', { class: 'card secondary-text' }, 'No track was recorded.');

    root.replaceChildren(
        tasks, replay,
        h('div', { class: 'card', 'data-place': 'times' },
            h('h3', {}, 'Times and fuel'),
            h('div', { class: 'fields' },
                timeField('Off-block', 'offBlock'), timeField('Take-off', 'takeoff'), timeField('Landing', 'landing'), timeField('On-block', 'onBlock'),
                field('Landings', flight.landings, v => save({ landings: v || 0 }), { type: 'number', step: 1 }),
                unitField('Fuel used', 'fuel', flight.fuelUsed, v => save({ fuelUsed: v }))),
            h('p', { class: 'small secondary-text' }, 'Take-off and landing are detected from the speed. Touch-and-goes are not counted, correct them here.')),
        comparison, ...(points.length > 1 ? [createApproachCard(flight, points)] : []), createPhotosCard(flight, points, time => replay.selectTime?.(time), signal), cost,
        h('div', { class: 'card stack' },
            h('h3', {}, 'Review'),
            h('label', { class: 'field' }, h('span', {}, 'What went well, what will you do differently?'),
                h('textarea', { rows: 4, value: flight.lessons, onchange: e => save({ lessons: e.target.value }) })),
            h('label', { class: 'field' }, h('span', {}, 'Notes from the flight'),
                h('textarea', { rows: 3, value: flight.notes, onchange: e => save({ notes: e.target.value }) })),
            ink && createInkImage(ink.strokes),
            createDefectForm(flight)),
        h('div', { class: 'button-row' },
            button(isInLogbook ? 'Update logbook' : 'Save to logbook', { className: 'primary', iconName: 'log', onClick: edit }),
            flight.route.length > 1 && button('Plan it again', {
                iconName: 'plus', onClick: async () => {
                    const next = copyAsNew(flight);
                    await updateFlight({}, next);
                    app.showFlight(next);
                    toast('Route, aircraft, people and load are taken over. Check the date, the fuel and the load.', { duration: 7000 });
                }
            }),
            getStage(flight) === 'log' && button('Close without logbook', {
                onClick: async () => {
                    if (!await confirmDialog({ title: 'Close without a logbook entry?', text: 'You can still open the flight in the logbook and add it later.', confirm: 'Close flight' })) return;
                    await updateFlight({ closed: true }, flight);
                    app.showList();
                }
            }),
            points.length > 1 && button('Export GPX', { iconName: 'download', onClick: () => exportGpx(flight, points) }),
            points.length > 1 && button('Export KML', { iconName: 'download', onClick: () => downloadFile(`${getRouteName(flight)}.kml`, toKml(getRouteName(flight), flight.route, points), 'application/vnd.google-earth.kml+xml') }),
            button('Delete', {
                className: 'danger', onClick: async () => {
                    if (!await confirmDialog({ title: 'Delete this flight?', text: 'The track and review are lost. The logbook entry stays.', confirm: 'Delete', danger: true })) return;
                    await deleteFlight(flight);
                    app.showList();
                }
            }))
    );
    renderComparison();
    renderTasks();
    renderCost();
}

// The hours of the aircraft, for the reminder of the next check
async function addHours(flight) {
    const aircraft = getAircraft(flight);
    const { takeoff, landing } = flight.times;
    if (aircraft?.maintenance?.hours == null || !takeoff || !landing) return;
    aircraft.maintenance.hours = Math.round((aircraft.maintenance.hours + (Date.parse(landing) - Date.parse(takeoff)) / 3600000) * 100) / 100;
    await app.storage.put('aircraft', aircraft);
}

function createApproachCard(flight, points) {
    const card = h('div', { class: 'card' }, h('h3', {}, 'Approach and landing'));
    const result = flight.times.landing ? rateApproach(points, Date.parse(flight.times.landing), getField(flight.direct?.to.fieldId ? flight.direct.to : flight.route.at(-1))) : null;
    if (!result) {
        card.append(h('p', { class: 'secondary-text' }, 'Not enough positions of the last mile were recorded.'));
        return card;
    }
    const row = (label, value, isGood) => h('div', { class: 'value-row' }, h('span', {}, label), h('b', { class: isGood ? 'ok-text' : '' }, value));
    card.append(...[
        row('Ground speed in the last mile', `${format('speed', result.speed)} on average`),
        row('Speed varied by', format('speed', result.spread), result.spread <= 10),
        result.slope !== null && row('Glide path', `${result.slope.toFixed(1)}°`, result.slope >= 2.5 && result.slope <= 5.5),
        result.touchdown !== null && row(`Touchdown on runway ${result.runway}`, result.touchdown < 0 ? 'before the threshold' : `about ${format('length', result.touchdown, { step: 10 })} after the beginning`, result.touchdown > 0 && result.touchdown < result.length / 3)
    ].filter(Boolean),
        h('p', { class: 'small secondary-text' }, 'Estimated from GPS positions. Height and touchdown can be wrong by 100 m, and wind changes the ground speed. Green: up to 10 kt of change, 2.5 to 5.5°, first third of the runway.'));
    return card;
}

function createComparison(flight) {
    const plan = computePlan(flight);
    const between = (a, b) => (flight.times[a] && flight.times[b] ? (Date.parse(flight.times[b]) - Date.parse(flight.times[a])) / 60000 : null);
    const inAir = between('takeoff', 'landing');
    const block = between('offBlock', 'onBlock');
    const text = (minutes) => (minutes === null || minutes < 0 ? '--' : formatDuration(minutes));
    const row = (name, planned, actual) => h('tr', {}, h('th', { scope: 'row' }, name), h('td', {}, planned), h('td', {}, actual));
    const aircraft = getAircraft(flight);
    const isOdd = block !== null && block < 0;
    return [
        h('h3', {}, 'Plan and reality'),
        h('table', {},
            h('thead', {}, h('tr', {}, ['', 'Planned', 'Actual'].map(t => h('th', { scope: 'col' }, t)))),
            h('tbody', {},
                row('In the air', text(plan.minutes), text(inAir)),
                row('Block time', '--', text(block)),
                row('Fuel', plan.fuel ? format('fuel', plan.fuel.taxi + plan.fuel.trip) : '--', flight.fuelUsed === null ? '--' : format('fuel', flight.fuelUsed)),
                row('Fuel per hour', aircraft?.fuelFlow ? format('fuel', aircraft.fuelFlow) : '--',
                    flight.fuelUsed && block > 0 ? format('fuel', flight.fuelUsed / (block / 60)) : '--'))),
        isOdd && h('p', { class: 'error-text' }, 'On-block is before off-block.') || ''
    ];
}

function createDefectForm(flight) {
    const aircraft = getAircraft(flight);
    if (!aircraft) return '';
    const input = h('input', { type: 'text', placeholder: 'For example: landing light broken' });
    input.setAttribute('aria-label', 'Defect');
    return h('div', { class: 'field' }, h('span', {}, `Defect on ${aircraft.registration}, shown before the next flight`),
        h('div', { class: 'row' }, input, button('Add', {
            onClick: async () => {
                if (!input.value.trim()) return;
                aircraft.defects = [...(aircraft.defects || []), { text: input.value.trim(), date: new Date().toISOString().slice(0, 10), resolved: false }];
                await app.storage.put('aircraft', aircraft);
                input.value = '';
                toast('Defect recorded');
            }
        })));
}

function createReplay(points) {
    const start = points[0][0];
    const minute = (p) => (p[0] - start) / 60000;
    const last = minute(points.at(-1));
    app.map.setTrack(points.map(p => [p[1], p[2]]));
    app.map.showPoints(points.map(([, lng, lat]) => ({ lng, lat })));

    // A few hundred points are enough for the width of the panel
    const step = Math.ceil(points.length / 400);
    const thin = points.filter((p, i) => i % step === 0 || i === points.length - 1);
    // The points are sorted by time, so the search can halve the range every time
    const at = (x) => {
        let [low, high] = [0, points.length - 1];
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            if (minute(points[middle]) < x) low = middle;
            else high = middle;
        }
        return x - minute(points[low]) < minute(points[high]) - x ? points[low] : points[high];
    };
    const charts = [];
    const select = (x) => {
        const p = at(x);
        app.map.setReplay({ lng: p[1], lat: p[2], track: p[5] });
        slider.value = x;
        charts.forEach(c => c.select(x));
    };
    const chart = (title, index, quantity) => {
        if (points.every(p => p[index] === null)) return null;
        const c = createChart({
            title, yMin: index === 4 ? 0 : undefined, height: 120, onSelect: select,
            series: [{ points: thin.map(p => [minute(p), p[index] === null ? null : toUnit(quantity, p[index])]) }],
            describe: (x) => { const p = at(x); return `${formatClock(p[0])} UTC: ${p[index] === null ? 'unknown' : format(quantity, p[index])}`; },
            hint: 'Tap or drag to replay', formatX: x => `${x} min`
        });
        charts.push(c);
        return [h('b', {}, title), c];
    };
    let timer = null;
    const slider = h('input', { type: 'range', min: 0, max: last, step: 'any', value: 0, oninput: () => drag() });
    const drag = perFrame(() => { stop(); select(Number(slider.value)); });
    slider.setAttribute('aria-label', 'Time');
    const stop = () => {
        clearInterval(timer);
        timer = null;
        play.textContent = 'Play';
    };
    const play = button('Play', {
        onClick: () => {
            if (timer) return stop();
            let x = Number(slider.value) >= last ? 0 : Number(slider.value);
            play.textContent = 'Stop';
            timer = setInterval(() => {
                x += last / 300; // 30 seconds for every flight
                if (x >= last || !slider.isConnected || document.hidden) stop();
                if (slider.isConnected) select(Math.min(x, last));
            }, 100);
        }
    });
    const card = h('div', { class: 'card' }, h('div', { class: 'row' }, play, slider),
        chart(`GPS altitude (${unitOf('altitude')})`, 3, 'altitude'), chart(`Ground speed (${unitOf('speed')})`, 4, 'speed'));
    card.selectTime = (time) => { stop(); select(Math.min(last, Math.max(0, (time - start) / 60000))); };
    return card;
}

function exportGpx(flight, points) {
    const name = getRouteName(flight).replace(/[<>&]/g, '');
    const rows = points.map(([time, lng, lat, altitude]) => `<trkpt lat="${lat}" lon="${lng}">${altitude === null ? '' : `<ele>${(altitude / 3.28084).toFixed(1)}</ele>`}<time>${new Date(time).toISOString()}</time></trkpt>`);
    downloadFile(`${points.length ? new Date(points[0][0]).toISOString().slice(0, 10) : 'flight'} ${name}.gpx`,
        `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="FlightTrack" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>\n${rows.join('\n')}\n</trkseg></trk></gpx>`,
        'application/gpx+xml');
}

// --- Logbook entries with the columns of AMC1 FCL.050 ---

function createEntry(flight, points = []) {
    const aircraft = flight ? getAircraft(flight) : app.aircraft[0];
    const times = flight?.times || {};
    const off = times.offBlock && new Date(times.offBlock);
    const on = times.onBlock && new Date(times.onBlock);
    const end = flight?.route.at(-1) || (points.length ? { lng: points.at(-1)[1], lat: points.at(-1)[2] } : null);
    const landedAtNight = Boolean(times.landing && end) && isNight(new Date(times.landing), end);
    const landings = flight?.landings ?? 1;
    // Time between points that were flown at night
    const night = points.reduce((total, p, i) => {
        const isCounted = i && off && on && p[0] > off && p[0] <= on && isNight(new Date(p[0]), { lng: p[1], lat: p[2] });
        return isCounted ? total + Math.min(60000, p[0] - points[i - 1][0]) : total;
    }, 0);
    return {
        id: flight?.id || `entry-${Date.now()}`,
        date: (off || new Date()).toISOString().slice(0, 10),
        departure: flight?.route[0]?.name || '',
        departureTime: off ? formatClock(off) : '',
        arrival: flight?.route.at(-1)?.name || '',
        arrivalTime: on ? formatClock(on) : '',
        minutes: off && on && on > off ? Math.round((on - off) / 60000) : null,
        nightMinutes: Math.round(night / 60000),
        registration: aircraft?.registration || '',
        type: aircraft?.type || '',
        engine: aircraft?.engine || 'SE',
        landingsDay: landedAtNight ? 0 : landings,
        landingsNight: landedAtNight ? landings : 0,
        role: 'PIC',
        pic: getPilot().name || 'SELF',
        remarks: ''
    };
}

// What was entered so far, kept until it is saved or thrown away on purpose
const DRAFT_KEY = 'flighttrack_entry_draft';
const LONGEST = 720; // Minutes. Longer means that the times are swapped.
const readDraft = () => JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');

// onClose gets true if the entry was saved
function createEntryForm(entry, onClose, isDebrief = false) {
    // A draft is not saved either
    const original = readDraft()?.entry.id === entry.id ? null : JSON.stringify(entry);
    const keepDraft = () => sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ entry, isDebrief }));
    const close = (isSaved) => { sessionStorage.removeItem(DRAFT_KEY); onClose(isSaved); };
    const isNew = !app.logbook.some(e => e.id === entry.id);
    const text = (label, key, options) => field(label, entry[key], (v) => { entry[key] = v; }, options);
    const minutes = field('Total time (h:mm)', entry.minutes ? formatDuration(entry.minutes) : '', (value) => {
        const match = value.trim().match(/^(\d{1,2})[:.](\d{2})$/);
        entry.minutes = match ? Number(match[1]) * 60 + Number(match[2]) : null;
    });
    const updateTotal = () => {
        const [from, to] = [entry.departureTime, entry.arrivalTime].map(t => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null));
        if (from === null || to === null) return;
        const total = (to - from + 1440) % 1440;
        const isSwapped = total > LONGEST;
        entry.minutes = isSwapped ? null : total;
        minutes.querySelector('input').value = isSwapped ? '' : formatDuration(total);
        setFieldError(minutes, '');
        setFieldError(onBlock, isSwapped ? 'This is before off-block. Correct it, or enter the total time yourself.' : '');
    };
    const time = (label, key) => field(label, entry[key], (v) => { entry[key] = v; updateTotal(); }, { type: 'time' });
    const date = text('Date', 'date', { type: 'date' });
    const departure = text('Departure', 'departure', { isCode: true });
    const arrival = text('Arrival', 'arrival', { isCode: true });
    const onBlock = time('On-block (UTC)', 'arrivalTime');
    const signature = createSignatureCard(entry, keepDraft);
    return [
        h('h3', {}, isNew ? 'New logbook entry' : 'Logbook entry'),
        h('div', { class: 'card fields', onchange: () => { signature.refresh(); keepDraft(); } },
            h('div', { class: 'wide' }, date),
            departure, time('Off-block (UTC)', 'departureTime'),
            arrival, onBlock,
            text('Registration', 'registration', { isCode: true }), text('Type', 'type', { isCode: true }),
            selectField('Engines', entry.engine, [['SE', 'Single engine'], ['ME', 'Multi engine']], (v) => { entry.engine = v; }),
            minutes,
            text('Landings by day', 'landingsDay', { type: 'number', step: 1 }), text('Landings at night', 'landingsNight', { type: 'number', step: 1 }),
            text('Night time (min)', 'nightMinutes', { type: 'number', step: 1 }),
            selectField('Function', entry.role, [['PIC', 'PIC'], ['Dual', 'Dual'], ['Instructor', 'Instructor']], (v) => { entry.role = v; }),
            h('div', { class: 'wide' }, text('Name of the PIC', 'pic', { autocapitalize: 'words' })),
            h('label', { class: 'field wide' }, h('span', {}, 'Remarks'), h('textarea', { rows: 2, value: entry.remarks, onchange: (e) => { entry.remarks = e.target.value; } }))),
        signature,
        h('div', { class: 'button-row' },
            button('Save', {
                className: 'primary', onClick: async () => {
                    if (!entry.date) return failField(date, 'Enter the date.');
                    if (!entry.departure) return failField(departure, 'Enter the airfield.');
                    if (!entry.arrival) return failField(arrival, 'Enter the airfield.');
                    if (!entry.minutes) return failField(minutes, 'Enter the times, or the total time like 1:20.');
                    await app.storage.put('logbook', entry);
                    app.logbook = [...app.logbook.filter(e => e.id !== entry.id), entry];
                    toast('Saved to the logbook');
                    close(true);
                }
            }),
            button('Cancel', {
                onClick: async () => {
                    if (JSON.stringify(entry) !== original && !await confirmDialog({ title: 'Discard your changes?', text: 'This entry is not saved yet.', confirm: 'Discard', cancel: 'Keep editing', danger: true })) return;
                    close(false);
                }
            }),
            !isNew && button('Delete', {
                className: 'danger', onClick: async () => {
                    if (!await confirmDialog({ title: 'Delete this entry?', text: `${entry.date} ${entry.departure} – ${entry.arrival}`, confirm: 'Delete', danger: true })) return;
                    await app.storage.remove('logbook', entry.id);
                    app.logbook = app.logbook.filter(e => e.id !== entry.id);
                    close(false);
                }
            }))
    ];
}

const CSV_COLUMNS = [
    ['Date', 'date'], ['Departure', 'departure'], ['Off-block UTC', 'departureTime'], ['Arrival', 'arrival'], ['On-block UTC', 'arrivalTime'],
    ['Type', 'type'], ['Registration', 'registration'], ['Engines', 'engine'], ['Total time', e => formatDuration(entryMinutes(e))], ['PIC name', 'pic'],
    ['Landings day', 'landingsDay'], ['Landings night', 'landingsNight'], ['Night time', e => formatDuration(e.nightMinutes || 0)],
    ['Function', 'role'], ['Remarks', 'remarks'], ['Signed by', e => (isSignatureValid(e) ? [e.signature.instructor, e.signature.licence].filter(Boolean).join(' ') : '')]
];

function exportCsv() {
    const quote = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const rows = app.logbook.toSorted((a, b) => a.date.localeCompare(b.date))
        .map(e => CSV_COLUMNS.map(([, get]) => quote(typeof get === 'function' ? get(e) : e[get])).join(','));
    downloadFile('logbook.csv', `\ufeff${[CSV_COLUMNS.map(([name]) => quote(name)).join(','), ...rows].join('\r\n')}`, 'text/csv');
}
