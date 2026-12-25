// What the logbook says: statistics, revalidation of the class rating, import from other logbooks, print, cost

import { button, downloadFile, failField, field, h, selectField, toast } from './../ui.js';
import { options, setOptions } from './../options.js';
import { parseCsv } from './airfields.js';
import { app, getAircraft, getFlights, getPilot } from './context.js';
import { checkRule, describeRule, RULE_KINDS } from './currency.js';
import { createEndorsementsTable, getEndorsements, isSignatureValid } from './endorsements.js';
import { createInkImage } from './ink.js';
import { formatDuration } from './nav.js';
import { offerUndo } from './undo.js';

const DAY = 86400000;
const sum = (list, get) => list.reduce((total, item) => total + (get(item) || 0), 0);
const landings = (e) => (e.landingsDay || 0) + (e.landingsNight || 0);

// --- Revalidation ---

/**
 * Requirements of FCL.740.A for single-engine piston aeroplanes by experience, in the last 12 months of the rating
 * @param {string} validUntil - "2027-03-31"
 */
export function checkRevalidation(entries, validUntil) {
    if (!validUntil) return null;
    const end = Date.parse(validUntil) + DAY;
    const from = new Date(validUntil);
    from.setUTCFullYear(from.getUTCFullYear() - 1);
    const flown = entries.filter(e => e.engine !== 'ME' && Date.parse(e.date) > from.getTime() && Date.parse(e.date) < end);
    const minutes = sum(flown, e => e.minutes);
    const longest = Math.max(0, ...flown.filter(e => e.role === 'Dual').map(e => e.minutes || 0));
    const rows = [
        { name: 'Flight time', value: formatDuration(minutes), needed: '12:00', isDone: minutes >= 720 },
        { name: 'As pilot in command', value: formatDuration(sum(flown.filter(e => e.role !== 'Dual'), e => e.minutes)), needed: '6:00', isDone: sum(flown.filter(e => e.role !== 'Dual'), e => e.minutes) >= 360 },
        { name: 'Take-offs and landings', value: String(sum(flown, landings)), needed: '12', isDone: sum(flown, landings) >= 12 },
        { name: 'Training flight with an instructor', value: formatDuration(longest), needed: '1:00', isDone: longest >= 60 }
    ];
    return { from: from.toISOString().slice(0, 10), hasStarted: Date.now() > from.getTime(), isDone: rows.every(r => r.isDone), rows };
}

export function createRevalidationCard() {
    const { ratingValid } = getPilot();
    const result = checkRevalidation(app.logbook, ratingValid);
    const card = h('div', { class: 'card' }, h('h3', {}, 'Revalidation of the class rating SEP'));
    if (!result) {
        card.append(h('p', { class: 'secondary-text' }, 'Enter until when your class rating is valid in the settings.'), h('a', { class: 'btn', href: './settings/pilot/' }, 'Pilot'));
        return card;
    }
    card.append(h('p', { class: 'secondary-text' }, result.hasStarted ? `Counts since ${result.from}, the rating is valid until ${ratingValid}.` : `Flights count from ${result.from} on, the last 12 months of the rating.`),
        ...result.rows.map(r => h('div', { class: 'value-row' }, h('span', {}, r.name), h('b', { class: r.isDone ? 'ok-text' : '' }, `${r.value} of ${r.needed}`))),
        h('p', { class: 'small secondary-text' }, 'Revalidation by experience, FCL.740.A. Training counts as one flight with the function Dual. Ask your instructor or the authority if in doubt.'));
    return card;
}

// --- Own rules ---

function openRule(rule, onSave) {
    const copy = { id: String(Date.now()), name: '', what: 'landings', count: 3, days: 90, type: '', ...rule };
    const number = h('div');
    const renderNumber = () => {
        const isTime = copy.what === 'minutes';
        number.replaceChildren(field('At least', isTime ? copy.count / 60 : copy.count, (v) => { copy.count = v === null ? null : isTime ? Math.round(v * 60) : v; }, { type: 'number', min: isTime ? 0.1 : 1, ...(isTime ? { unit: 'h' } : { step: 1 }) }));
    };
    renderNumber();
    const name = field('Name', copy.name, (v) => { copy.name = v.trim(); }, { maxLength: 60, placeholder: 'For example: Rule of the club' });
    const days = field('In the last', copy.days, (v) => { copy.days = v; }, { type: 'number', unit: 'days', step: 1, min: 1, max: 3650 });
    const save = () => {
        if (!copy.name) return failField(name, 'Enter a name.');
        if (dialog.querySelector('.field-error')) return dialog.querySelector('[aria-invalid]').focus();
        if (!copy.count) return failField(number.firstChild, 'Enter a number.');
        if (!copy.days) return failField(days, 'Enter the days.');
        dialog.close();
        onSave(copy);
    };
    const dialog = h('dialog', { class: 'confirm' }, h('h2', {}, rule ? 'Change rule' : 'New rule'), h('div', { class: 'stack' },
        name,
        h('div', { class: 'fields' },
            selectField('What counts', copy.what, RULE_KINDS, (v) => {
                if ((v === 'minutes') !== (copy.what === 'minutes')) copy.count = v === 'minutes' ? 60 : 3;
                copy.what = v;
                renderNumber();
            }), number, days),
        field('Only on', copy.type, (v) => { copy.type = v; }, { isCode: true, placeholder: 'All aircraft' }),
        h('small', { class: 'secondary-text' }, 'Type or registration, several with a comma. Leave it empty for all aircraft.')),
    h('div', { class: 'button-row' }, button('Cancel', { onClick: () => dialog.close() }), button('Save', { className: 'primary', onClick: save })));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}

// Rules of the club or for a type. Before a flight they appear as open points.
export function createRulesCard() {
    const card = h('div', { class: 'card' });
    const render = () => {
        const { rules } = options;
        const change = (list) => { setOptions({ rules: list }); render(); };
        card.replaceChildren(h('h3', {}, 'Staying current, your own rules'),
            rules.length ? h('ul', { class: 'leg-list' }, rules.map((rule) => {
                const result = checkRule(rule, app.logbook);
                return h('li', {},
                    h('span', { class: 'grow' }, h('b', {}, rule.name), h('small', { class: result.isOk ? 'ok-text' : 'error-text' }, describeRule(rule, result)),
                        h('small', { class: 'secondary-text' }, [rule.type || 'All aircraft', result.lastDay && `current until ${result.lastDay}`].filter(Boolean).join(', '))),
                    button('Change', { className: 'quiet', onClick: () => openRule(rule, changed => change(options.rules.map(r => (r.id === rule.id ? changed : r)))) }),
                    button(`Delete ${rule.name}`, { className: 'quiet', iconName: 'trash', iconOnly: true, onClick: () => { change(options.rules.filter(r => r.id !== rule.id)); offerUndo(`${rule.name} deleted`, () => change([...options.rules, rule])); } }));
            })) : h('p', { class: 'secondary-text' }, 'For example of your club: 3 landings in 60 days on the type. You are reminded before the flight.'),
            button('Add rule', { iconName: 'plus', onClick: () => openRule(null, rule => change([...options.rules, rule])) }));
    };
    render();
    return card;
}

// --- Statistics ---

export function createStatisticsCard() {
    const entries = app.logbook;
    const group = (get) => {
        const groups = new Map();
        for (const e of entries) for (const key of [get(e)].flat().filter(Boolean)) groups.set(key, [...(groups.get(key) || []), e]);
        return groups;
    };
    const months = Array.from({ length: 12 }, (_, i) => {
        const date = new Date();
        date.setUTCDate(1);
        date.setUTCMonth(date.getUTCMonth() - 11 + i);
        const key = date.toISOString().slice(0, 7);
        return { key, name: date.toLocaleDateString(options.language, { month: 'short', timeZone: 'UTC' }), minutes: sum(entries.filter(e => e.date.startsWith(key)), e => e.minutes) };
    });
    const highest = Math.max(60, ...months.map(m => m.minutes));
    const fields = group(e => [...new Set([e.departure, e.arrival])]);
    const aircraft = [...group(e => e.registration || 'No aircraft')].map(([name, list]) => [name, sum(list, e => e.minutes), list.length]).sort((a, b) => b[1] - a[1]);
    return h('details', { class: 'card' }, h('summary', {}, 'Statistics'),
        h('div', { class: 'stack' },
            h('h4', {}, 'Hours per month'),
            h('div', { class: 'month-bars', role: 'img', 'aria-label': months.map(m => `${m.name} ${formatDuration(m.minutes)}`).join(', ') }, months.map(m => h('div', {},
                h('small', {}, m.minutes ? formatDuration(m.minutes) : ''), h('i', { style: `height: ${Math.round((m.minutes / highest) * 80)}px` }), h('small', { class: 'secondary-text' }, m.name)))),
            h('h4', {}, 'Aircraft'),
            ...aircraft.map(([name, minutes, count]) => h('div', { class: 'value-row' }, h('span', {}, `${name}, ${count} flight${count === 1 ? '' : 's'}`), h('b', {}, formatDuration(minutes)))),
            h('h4', {}, `${fields.size} airfields visited`),
            h('p', {}, [...fields].sort((a, b) => b[1].length - a[1].length).map(([name, list]) => `${name} (${list.length})`).join(', ') || 'None yet.'),
            h('div', { class: 'button-row' }, button('All flights on the map', { onClick: showAllTracks }))));
}

async function showAllTracks() {
    const flights = await getFlights();
    const tracks = (await Promise.all(flights.map(f => app.storage.get('tracks', f.id)))).filter(t => t?.points?.length > 1);
    if (!tracks.length) return toast('No flight was recorded yet.');
    const lines = tracks.map(({ points }) => {
        const step = Math.ceil(points.length / 300);
        return points.filter((p, i) => i % step === 0 || i === points.length - 1).map(p => [p[1], p[2]]);
    });
    app.closePanel();
    app.map.setTracks(lines);
    app.map.showPoints(lines.flat().map(([lng, lat]) => ({ lng, lat })));
    toast(`${tracks.length} recorded flight${tracks.length === 1 ? '' : 's'}`, { duration: 60000, action: { label: 'Remove', onClick: () => app.map.setTracks([]) } });
}

// --- Import ---

// Names of the columns in other logbooks, also in German and French
const COLUMNS = {
    date: /^(date|datum|flight date|jour)$/i,
    departure: /^(departure|from|dep|route_?from|abflug(ort)?|von|départ|depart|departure place)$/i,
    departureTime: /^(off.?block( utc)?|departure time|dep.?time|time.?out|timeoff|off|blockzeit ab|abflugzeit|heure départ)$/i,
    arrival: /^(arrival|to|arr|destination|route_?to|ankunft(sort)?|nach|arrivée|arrivee|arrival place)$/i,
    arrivalTime: /^(on.?block( utc)?|arrival time|arr.?time|time.?in|timeon|on|blockzeit an|ankunftszeit|heure arrivée)$/i,
    minutes: /^(total( time)?|totaltime|total time of flight|flight time|block( time)?|duration|flugzeit|gesamtzeit|dauer|temps total)$/i,
    type: /^(type|aircraft type|typecode|model|make and model|typ|muster)$/i,
    registration: /^(registration|aircraft( ?id)?|aircraftid|reg|tail|tail number|ident|kennzeichen|immatriculation)$/i,
    pic: /^(pic name|name of pic|name pic|pilot in command|kommandant)$/i,
    landingsDay: /^(landings day|day landings|daylandingsfullstop|ldg day|landings|landungen|landungen tag|atterrissages)$/i,
    landingsNight: /^(landings night|night landings|nightlandingsfullstop|ldg night|landungen nacht)$/i,
    night: /^(night( time)?|nacht(zeit)?|nuit)$/i,
    dual: /^(dual( received)?|dualreceived|doppelsteuer)$/i,
    role: /^(function|role|funktion|fonction)$/i,
    remarks: /^(remarks|comments|pilotcomments|notes|bemerkungen|remarques)$/i
};

export function parseMinutes(text) {
    const clock = text?.trim().match(/^(\d{1,3})[:h](\d{2})/);
    if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
    const number = parseFloat(text?.replace(',', '.'));
    return Number.isFinite(number) ? Math.round(number * 60) : null; // Hours with decimals
}

// "2026-12-18", "18.12.2026" or "18/12/2026", with the day first as usual in Europe
/**
 * @param {boolean} isMonthFirst - 12/18/2026 as in the USA
 */
export function parseDate(text, isMonthFirst = false) {
    const iso = text?.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    const european = text?.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})/);
    const [y, m, d] = iso ? iso.slice(1) : european ? [european[3].padStart(4, '20'), european[isMonthFirst ? 1 : 2], european[isMonthFirst ? 2 : 1]] : [];
    if (!y || m > 12 || d > 31) return null;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

/**
 * Reads the CSV export of this app and of most others
 * @returns {{ entries: object[], skipped: number }}
 */
export function parseLogbook(text) {
    let lines = text.replace(/^\ufeff/, '').replace(/\r/g, '').split('\n');
    // Some exports begin with other tables, the header of the flights names a date and an arrival
    const isHeader = (line) => {
        const names = line.split(/[,;\t]/).map(n => n.replaceAll('"', '').trim());
        return names.some(n => COLUMNS.date.test(n)) && names.some(n => COLUMNS.arrival.test(n));
    };
    const start = lines.findIndex(isHeader);
    if (start < 0) return { entries: [], skipped: 0 };
    lines = lines.slice(start);
    const separator = [';', '\t', ','].reduce((a, b) => (lines[0].split(b).length > lines[0].split(a).length ? b : a));
    const body = separator === ',' ? lines.join('\n') : lines.map(l => l.split(separator).map(c => (c.startsWith('"') ? c : `"${c.replaceAll('"', '""')}"`)).join(',')).join('\n');
    const rows = parseCsv(body);
    if (!rows.length) return { entries: [], skipped: 0 };
    const names = Object.keys(rows[0]);
    const column = Object.fromEntries(Object.entries(COLUMNS).map(([key, pattern]) => [key, names.find(n => pattern.test(n.trim()))]));
    // The whole file has one order. Only a day above 12 tells which one.
    const isMonthFirst = rows.some(row => Number((row[column.date] || '').trim().match(/^\d{1,2}\/(\d{1,2})\//)?.[1]) > 12);
    const unknown = names.filter(n => n.trim() && n !== 'Engines' && !Object.values(column).includes(n) && rows.some(row => row[n]?.trim()));
    let skipped = 0;
    const entries = rows.flatMap((row) => {
        const get = (key) => (column[key] ? row[column[key]]?.trim() : '') || '';
        const time = (key) => get(key).match(/(\d{1,2}):?(\d{2})/)?.slice(1).map(v => v.padStart(2, '0')).join(':') || '';
        const date = parseDate(get('date'), isMonthFirst);
        const minutes = parseMinutes(get('minutes'));
        if (!date || !minutes) {
            if (Object.values(row).some(Boolean)) skipped++;
            return [];
        }
        const entry = {
            date, departure: get('departure').toUpperCase(), departureTime: time('departureTime'), arrival: get('arrival').toUpperCase(), arrivalTime: time('arrivalTime'),
            minutes, nightMinutes: parseMinutes(get('night')) || 0, registration: get('registration').toUpperCase(), type: get('type'), engine: /multi|^ME/i.test(row.Engines || '') ? 'ME' : 'SE',
            landingsDay: parseInt(get('landingsDay'), 10) || 0, landingsNight: parseInt(get('landingsNight'), 10) || 0,
            role: /instr|^FI/i.test(get('role')) ? 'Instructor' : /dual/i.test(get('role')) || parseMinutes(get('dual')) ? 'Dual' : 'PIC',
            pic: get('pic'), remarks: get('remarks')
        };
        // The same flight gets the same id, so a second import doesn't double it
        entry.id = `import-${[date, entry.departureTime, entry.departure, entry.arrival, entry.registration, minutes].join('-')}`;
        return [entry];
    });
    return { entries, skipped, unknown };
}

const isSameFlight = (a, b) => a.id === b.id || (a.date === b.date && a.departure === b.departure && a.arrival === b.arrival && a.minutes === b.minutes && (a.departureTime || '') === (b.departureTime || ''));

export function createImportButton(onDone) {
    const input = h('input', {
        type: 'file', accept: '.csv,text/csv,text/plain', hidden: true, onchange: async () => {
            const [file] = input.files;
            input.value = '';
            if (!file) return;
            const { entries, skipped, unknown } = parseLogbook(await file.text());
            if (!entries.length) return toast('No flights found. The first row needs the names of the columns, at least date, arrival and total time.', { type: 'error' });
            const added = entries.filter(e => !app.logbook.some(known => isSameFlight(known, e)));
            for (const entry of added) await app.storage.put('logbook', entry);
            app.logbook = [...app.logbook, ...added];
            toast(`${added.length} flights added${entries.length > added.length ? `, ${entries.length - added.length} were already there` : ''}${skipped ? `, ${skipped} rows without date or time left out` : ''}${unknown.length ? `. Not used: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}` : ''}. Check them.`, { duration: 10000 });
            onDone();
        }
    });
    return [button('Import CSV', { onClick: () => input.click() }), input];
}

// --- Print ---

// A page for the print dialog, which can also save a PDF
export async function printLogbook() {
    const endorsements = await getEndorsements();
    const entries = app.logbook.toSorted((a, b) => `${a.date}${a.departureTime}`.localeCompare(`${b.date}${b.departureTime}`));
    const columns = [['Date', e => e.date], ['From', e => e.departure], ['Off', e => e.departureTime], ['To', e => e.arrival], ['On', e => e.arrivalTime], ['Type', e => e.type], ['Registration', e => e.registration],
        ['SE', e => (e.engine === 'ME' ? '' : '✓')], ['ME', e => (e.engine === 'ME' ? '✓' : '')], ['Total', e => formatDuration(e.minutes || 0)], ['PIC name', e => e.pic], ['Day', e => e.landingsDay || ''], ['Night', e => e.landingsNight || ''],
        ['Night time', e => (e.nightMinutes ? formatDuration(e.nightMinutes) : '')], ['PIC', e => (e.role === 'PIC' ? formatDuration(e.minutes || 0) : '')], ['Dual', e => (e.role === 'Dual' ? formatDuration(e.minutes || 0) : '')],
        ['Instructor', e => (e.role === 'Instructor' ? formatDuration(e.minutes || 0) : '')], ['Remarks', e => e.remarks],
        ...(entries.some(isSignatureValid) ? [['Instructor\'s signature', e => (isSignatureValid(e) ? [createInkImage(e.signature.strokes, 90, '#000'), [e.signature.instructor, e.signature.licence].filter(Boolean).join(', ')] : '')]] : [])];
    const time = (list) => formatDuration(sum(list, e => e.minutes));
    const page = h('div', { class: 'print-page' }, h('h1', {}, `Pilot logbook${getPilot().name ? `, ${getPilot().name}` : ''}`),
        h('table', {}, h('thead', {}, h('tr', {}, columns.map(([name]) => h('th', {}, name)))),
            h('tbody', {}, entries.map(e => h('tr', {}, columns.map(([, get]) => { const value = get(e) ?? ''; return h('td', {}, Array.isArray(value) ? value : String(value)); })))),
            h('tfoot', {}, h('tr', {}, h('td', { colSpan: 9 }, `${entries.length} flights`), h('td', {}, time(entries)), h('td'), h('td', {}, String(sum(entries, e => e.landingsDay))), h('td', {}, String(sum(entries, e => e.landingsNight))),
                h('td', {}, formatDuration(sum(entries, e => e.nightMinutes))), ...['PIC', 'Dual', 'Instructor'].map(role => h('td', {}, time(entries.filter(e => e.role === role)))), h('td', { colSpan: columns.length - 17 })))),
        h('p', {}, 'Times in UTC. I certify that the entries are true. Signature: ______________________'), createEndorsementsTable(endorsements));
    document.body.append(page);
    document.body.classList.add('printing');
    window.addEventListener('afterprint', () => { page.remove(); document.body.classList.remove('printing'); }, { once: true });
    window.print();
}

// --- Cost ---

/**
 * @returns {{ total: number, perPerson: number, parts: Array }|null} null without a price
 */
export function computeCost(flight, aircraft) {
    const { times, cost = {} } = flight;
    const [from, to] = aircraft?.priceBasis === 'air' ? [times.takeoff, times.landing] : [times.offBlock, times.onBlock];
    const hours = from && to ? (Date.parse(to) - Date.parse(from)) / 3600000 : null;
    const flying = aircraft?.hourPrice && hours > 0 ? aircraft.hourPrice * hours : null;
    const parts = [['Aircraft', flying], ['Landing fees', cost.fees ?? null], ['Other', cost.other ?? null]].filter(([, v]) => v !== null);
    if (!parts.length) return null;
    const total = sum(parts, p => p[1]);
    const sharing = cost.sharing || flight.persons || 1;
    return { total, sharing, perPerson: total / sharing, parts };
}

export function createCostCard(flight, save) {
    const aircraft = getAircraft(flight);
    const result = computeCost(flight, aircraft);
    const { cost = {} } = flight;
    const money = (value) => `${options.currency} ${value.toFixed(2)}`;
    const set = (change) => save({ cost: { ...flight.cost, ...change } });
    return h('details', { class: 'card' }, h('summary', {}, 'Cost', result && h('small', { class: 'secondary-text' }, money(result.total))),
        h('div', { class: 'fields' },
            field('Landing fees', cost.fees, v => set({ fees: v }), { type: 'number', unit: options.currency }), field('Other', cost.other, v => set({ other: v }), { type: 'number', unit: options.currency }),
            field('Shared by', cost.sharing || flight.persons, v => set({ sharing: Math.max(1, v || 1) }), { type: 'number', step: 1, min: 1 }),
            field('Currency', options.currency, v => setOptions({ currency: v.slice(0, 3) || 'CHF' }), { isCode: true })),
        ...(result ? [...result.parts.map(([name, value]) => h('div', { class: 'value-row' }, h('span', {}, name), h('b', {}, money(value)))),
            h('div', { class: 'value-row total' }, h('span', {}, `Each of ${result.sharing}`), h('b', {}, money(result.perPerson)))] : [h('p', { class: 'secondary-text' }, 'Enter the price per hour in the data of the aircraft.')]),
        h('p', { class: 'small secondary-text' }, 'When private pilots share the costs, the pilot has to pay a share as well.'));
}

