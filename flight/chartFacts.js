// Reads the facts that are printed as text on the Swiss AIP charts which the pilot has added: the tables of the AD INFO
// pages, the head of the approach charts and the reporting points of the area charts.
// Everything is found by its label and has to look right. What isn't found stays unknown, nothing is guessed.

import { fromSwissGrid, gridPosition } from './../chartGeometry.js';
import { readPoints as readDrawnPoints } from './../chartPoints.js';
import { loadPdfJs } from './../pdf.js';
import { readChart as readPlacement } from './../settings/overlays/edit/chartDetection.js';
import { distance } from './nav.js';

const VERSION = 4; // Higher when the reader finds more, then all charts are read again
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const STATION = /^(AD|AFIS|ATIS|TWR|GND|DEL|APP|DEP|TERMINAL|APRON [NSEW]|APRON|GLD|INFO|VOLMET)(?= RWY|\/| \(|$)/;
const NOT_LOCAL = ['INFO', 'VOLMET']; // Stations of the whole area
const FREQUENCY = /^1[1-3]\d\.\d{3}$/;
const MAX_PAGES = 40;
const CHART = /VISUAL (APPROACH|DEPARTURE) CHART|VFR AREA CHART/;

/**
 * @param {Array} pages - For each page the list of its texts, [{ text, x, y }] in points from the lower left corner
 * @returns {object|null} { ident, issue: '2026-03-19', elevation (ft), variation: { value, year }, isPpr, overflight (ft),
 *   frequencies: [{ type, mhz }], runways: see airfields.js, points: [{ ident, lng, lat, isMandatory, kind, min, max (ft) }], hours, phone, website, fuel, rules: [text] }
 */
export function readFacts(pages) {
    const facts = {};
    for (const items of pages) {
        const all = items.map(i => i.text).join(' ');
        if (!/skyguide/i.test(all)) continue;
        const ident = items.filter(i => /^LS[A-Z]{2}$/.test(i.text)).sort((a, b) => b.y - a.y)[0]?.text;
        const issue = items.map(i => readIssue(i.text)).find(Boolean);
        if (!ident || (facts.ident && facts.ident !== ident)) continue;
        facts.ident = ident;
        // One page can have a misprint in its date, then those of the others count
        if (issue && (!facts.issue || issue > facts.issue)) facts.issue = issue;
        const isChart = CHART.test(all);
        const isInfo = !isChart && /AD INFO/.test(all);
        const found = isChart ? readChart(items, all) : isInfo ? readInfo(items) : {};
        for (const [name, value] of Object.entries(found)) {
            if (value === null || value === undefined || value.length === 0) continue;
            if (name === 'rules') facts.rules = [...(facts.rules || []), ...value];
            else facts[name] ??= value;
        }
    }
    const { ident, issue, ...rest } = facts;
    return issue && Object.keys(rest).length ? facts : null;
}

// "03/26 MAR 19" is the 19 March 2026
function readIssue(text) {
    const [, year, month, day] = text.match(/^\d{2}\/(\d{2}) ([A-Z]{3}) (\d{2})$/) || [];
    const index = MONTHS.indexOf(month);
    return index >= 0 ? `20${year}-${String(index + 1).padStart(2, '0')}-${day}` : null;
}

const isSameLine = (a, b, tolerance = 2.5) => Math.abs(a.y - b.y) <= tolerance;

// --- Approach and area charts ---

function readChart(items, all) {
    const head = items.find(i => /^ELEV \d+ ft/.test(i.text));
    const variation = all.match(/VAR (\d{1,2})° ([EW]) (20\d{2})/);
    const label = items.find(i => /^MNM ALT for AD overflight/.test(i.text));
    const overflight = label && items.filter(i => /^\d{4}$/.test(i.text) && isSameLine(i, label, 8) && i.x > label.x && i.x < label.x + 140).sort((a, b) => a.x - b.x)[0];
    const inHead = head ? items.filter(i => i.y > head.y - 6) : [];
    return {
        elevation: head ? Number(head.text.match(/\d+/)[0]) : null,
        variation: variation ? { value: Number(variation[1]) * (variation[2] === 'W' ? -1 : 1), year: Number(variation[3]) } : null,
        isPpr: inHead.some(i => i.text === 'PPR') || null,
        overflight: overflight ? Number(overflight.text) : null,
        frequencies: readFrequencies(inHead),
        points: readPoints(items, /compulsory/i.test(all))
    };
}

// The name stands left of its frequencies. There can be two of them in one line.
function readFrequencies(items) {
    const list = [];
    for (const item of items.filter(i => FREQUENCY.test(i.text)).sort((a, b) => b.y - a.y || a.x - b.x)) {
        const name = items.filter(i => isSameLine(i, item) && i.x < item.x && i.x > item.x - 90 && STATION.test(i.text)).sort((a, b) => b.x - a.x)[0];
        const type = name?.text.match(STATION)[0];
        const mhz = Number(item.text);
        if (type && !NOT_LOCAL.includes(type) && !list.some(f => f.mhz === mhz)) list.push({ type, mhz });
    }
    return list;
}

const COORDINATES = /(\d{2})° ?(\d{2})[’'] ?(\d{2})(?:[”"]|[’']{2}) ?N ?\/ ?(\d{3})° ?(\d{2})[’'] ?(\d{2})(?:[”"]|[’']{2}) ?E/;

function readPoints(items, isMandatory) {
    return items.flatMap((item) => {
        const numbers = item.text.match(COORDINATES)?.slice(1).map(Number);
        const name = numbers && items.filter(i => /^[A-Z]{1,2}\d?:?$/.test(i.text) && isSameLine(i, item) && i.x < item.x && i.x > item.x - 25)[0];
        if (!name || /^H[A-Z]/.test(name.text)) return []; // HN, HE and HS are only for helicopters
        const [a, b, c, d, e, f] = numbers;
        return [{ ident: name.text.replace(':', ''), lat: a + b / 60 + c / 3600, lng: d + e / 60 + f / 3600, isMandatory }];
    });
}

/**
 * The reporting points that are drawn on a chart with the Swiss grid
 * @returns {Promise<object[]>} Like those in the text, with the altitude
 */
async function locatePoints(page) {
    const { swiss } = await readPlacement(page);
    if (!swiss?.grid) return [];
    return (await readDrawnPoints(page)).map(({ ident, page: at, kind, limits: [limit] }) => {
        const [lng, lat] = fromSwissGrid(gridPosition(swiss.grid, at));
        return { ident, lng, lat, kind, isMandatory: kind !== 'request', ...(limit && { [limit.type === 'MAX' ? 'max' : 'min']: limit.value }) };
    });
}

const RANK = ['request', 'inbound', 'compulsory'];

/**
 * The same point on two charts, or in the text and in the drawing of one. Nothing that limits the pilot gets lost.
 * @param {object[]} points - Their positions count
 * @param {object[]} others
 */
export function mergePoints(points, others) {
    const merged = points.map((point) => {
        const other = others.find(o => o.ident === point.ident && distance(o, point) < 0.5);
        if (!other) return point;
        const kind = RANK[Math.max(RANK.indexOf(point.kind), RANK.indexOf(other.kind))];
        const max = Math.min(point.max ?? Infinity, other.max ?? Infinity);
        const min = Math.max(point.min ?? 0, other.min ?? 0);
        return { ...point, ...(kind && { kind }), isMandatory: kind ? kind !== 'request' : point.isMandatory || other.isMandatory, ...(max < Infinity && { max }), ...(min && { min }) };
    });
    return [...merged, ...others.filter(o => !points.some(p => p.ident === o.ident))];
}

// --- AD INFO pages ---

function readInfo(items) {
    const label = items.find(i => /^AD ELEV ft/.test(i.text));
    const beside = label && items.find(i => /^\d{3,4}$/.test(i.text) && isSameLine(i, label) && i.x > label.x && i.x < label.x + 60);
    const elevation = Number(label?.text.match(/\d{3,4}$/)?.[0] ?? beside?.text) || null;
    const sections = readSections(items);
    const find = (pattern) => sections.find(s => pattern.test(s.text))?.text.replace(pattern, '').trim() || null;
    const contact = sections.find(s => /^TEL N[Rr]/.test(s.text))?.text || '';
    return {
        elevation, runways: readRunways(items), hours: find(/^(AD )?OPR hours: ?/),
        phone: contact.match(/\+\d{2} \(0\) ?\d{2} \d{3} \d{2} \d{2}/)?.[0] ?? null,
        website: contact.match(/(?:www\.|https?:\/\/)[\w.\-/]+\w/)?.[0] ?? null,
        fuel: sections.find(s => /^Ground services/.test(s.text))?.text.match(/AVGAS[^.]*?(?=Rescue|oil|Fire|Hangar|$)/)?.[0].replace(/[\s,]+$/, '') ?? null,
        rules: sections.filter(s => /^\d+\.\d+$/.test(s.number)).map(s => s.text)
    };
}

// The pages have a German and an English column with numbered sections. Only the English one is read.
function readSections(items) {
    const heading = /^(AD )?(OPR hours|Operator|TEL NR|Ground services|Customs|Local flying|Aerodrome|AD-Operator|AD Operator|Location)/;
    const numbers = items.filter(i => /^\d{1,2}(\.\d{1,2})?$/.test(i.text) && items.some(o => isSameLine(o, i) && o.x > i.x + 8 && o.x < i.x + 34));
    // The same numbers stand in both columns
    // A lonely "c" is the bar that marks a change
    const right = numbers.filter(n => items.some(o => (o.text === n.text || o.text.startsWith(`${n.text} `)) && isSameLine(o, n, 4) && o.x < n.x - 120));
    if (!right.length || !(items.some(i => heading.test(i.text)) || right.some(n => n.text.includes('.')))) return [];
    const left = Math.min(...right.map(n => n.x));
    const column = items.filter(i => i.x > left + 7 && i.y > 20 && !right.includes(i) && i.text !== 'c');
    return right.sort((a, b) => b.y - a.y).map((number, i, list) => {
        const inside = column.filter(c => c.y <= number.y + 3 && c.y > (list[i + 1]?.y ?? 20) + 3);
        const lines = [];
        for (const item of inside.sort((a, b) => b.y - a.y)) {
            if (lines.length && isSameLine(lines.at(-1)[0], item)) lines.at(-1).push(item);
            else lines.push([item]);
        }
        // Words that are divided at the end of a line are joined again
        const text = lines.map(line => line.sort((a, b) => a.x - b.x).map(c => c.text).join(' ')).join('\n')
            .replace(/([a-z])-\n(?=[a-z])/g, '$1').replaceAll('\n', ' ').replace(/ +([,.:;])/g, '$1').replace(/ {2,}/g, ' ').trim();
        return { number: number.text, text };
    });
}

const toKey = (text) => text.replace(/\s/g, '');

// The cells are centered, so the limits of a row follow from its middle. Some cells belong to both directions.
// Wrong lengths are dangerous: unless every row is complete and fits, nothing of the table is used.
function readRunways(items) {
    const at = (pattern) => items.find(i => pattern.test(i.text));
    const [first, takeoff, landing] = [at(/^RWY BRG$/), at(/TKOF$/), at(/^LDG$/)];
    if (!first || !takeoff || !landing) return [];
    const rows = items.filter(i => /^\d{2}( [LRC])?$/.test(i.text) && i.x < first.x && i.y < first.y).sort((a, b) => b.y - a.y).map((item) => {
        // "GRASS" below the number belongs to it, so the middle of the row is between them
        const kind = items.find(i => /^(GRASS|ASPH|CONC)$/.test(i.text) && Math.abs(i.x - item.x) < 15 && item.y - i.y > 5 && item.y - i.y < 13);
        const y = kind ? (item.y + kind.y) / 2 : item.y;
        const course = items.find(i => isSameLine(i, item, 6) && i.x > item.x && i.x < item.x + 60 && /^\d{3}\/\d{3}( [LRC])?$/.test(i.text));
        return { ident: toKey(item.text), heading: course ? Number(course.text.slice(0, 3)) : NaN, y };
    });
    // Gliders have rows of their own
    const others = items.filter(i => /^\d{2}.* GLD$/.test(i.text) && i.x < first.x).map(i => i.y);
    const header = Math.min(first.y, takeoff.y, landing.y, ...items.filter(i => /^(MAG|TRUE\/MAG)$/.test(i.text)).map(i => i.y));
    let top = header - 7;
    for (const [i, row] of rows.entries()) {
        row.top = top;
        row.bottom = top = 2 * row.y - top;
        if (row.top - row.y < 2 || row.bottom < (rows[i + 1]?.y ?? 0)) return [];
    }
    if (!rows.length || rows.length % 2) return [];
    const isHeading = (row) => Math.abs(((row.heading - parseInt(row.ident, 10) * 10 + 540) % 360) - 180) <= 15;
    const columnOf = (i) => (i.x < (landing.x + takeoff.x) / 2 ? 'lda' : 'tora');
    const numbers = items.filter(i => /^(\d{3,4}|Not AVBL)$/.test(i.text) && i.x > landing.x - 20 && i.x < takeoff.x + 35);
    const runways = [];
    for (let i = 0; i + 1 < rows.length; i += 2) {
        const pair = [rows[i], rows[i + 1]];
        const isPair = Math.abs(parseInt(pair[0].ident, 10) - parseInt(pair[1].ident, 10)) === 18;
        if (!isPair || !pair.every(isHeading)) return []; // Not the table we know
        const isInPair = (item) => item.y < pair[0].top + 2 && item.y > pair[1].bottom - 2 && !others.some(y => Math.abs(y - item.y) < 4);
        const size = items.find(item => /^\d{3,4} x \d{2}$/.test(item.text) && isInPair(item))?.text.split(' x ').map(Number);
        const surface = items.find(item => item.x > takeoff.x + 30 && isInPair(item) && /^(ASPH|CONC|GRASS|GRS|BITUMEN|GRAVEL)/.test(item.text))?.text;
        if (!size || !surface) return [];
        const ends = pair.map((row) => {
            const end = { ident: row.ident, heading: row.heading };
            for (const column of ['lda', 'tora']) {
                // The first one is the whole length, below are those from intersections
                const value = numbers.filter(n => columnOf(n) === column && n.y < row.top + 2 && n.y > row.bottom - 2).sort((a, b) => b.y - a.y)[0];
                const length = value?.text === 'Not AVBL' ? 0 : Number(value?.text);
                if (length <= size[0] * 1.1) end[column] = length;
            }
            return end;
        });
        if (!ends.every(end => end.lda >= 0 && end.tora >= 0)) return [];
        runways.push({ ends, length: size[0], width: size[1], surface });
    }
    return runways;
}

/**
 * Puts the facts of all charts together. For each value the newest chart that has it counts.
 * @returns {Map<string, object>} By ICAO code
 */
export function mergeFacts(list) {
    const fields = new Map();
    for (const facts of list.filter(Boolean).sort((a, b) => b.issue.localeCompare(a.issue))) {
        const field = fields.get(facts.ident);
        if (!field) {
            fields.set(facts.ident, { ...facts });
            continue;
        }
        // Each chart of an airfield has only some of its reporting points, and the charts have different dates
        if (facts.points && field.points) field.points = mergePoints(field.points, facts.points);
        for (const [name, value] of Object.entries(facts)) field[name] ??= value;
        // There can be one chart with a tower and one without. Its name counts if both have the same frequency.
        if (facts.issue === field.issue && facts.frequencies && field.frequencies !== facts.frequencies) {
            const all = [...field.frequencies, ...facts.frequencies].sort((a, b) => (a.type === 'AD') - (b.type === 'AD'));
            field.frequencies = all.filter((f, i) => all.findIndex(o => o.mhz === f.mhz) === i);
        }
    }
    return fields;
}

/**
 * Reads the charts that are new since the last time. Only on the ground, it takes a moment.
 * @returns {Promise<boolean>} Whether there is something new
 */
export async function updateFacts(storage) {
    const [names, stored] = await Promise.all([storage.getAllPDFNames(), storage.getAll('chart_facts')]);
    const missing = names.filter(name => !stored.some(s => s.id === name && s.version === VERSION));
    for (const name of missing) {
        let facts = null;
        let count = 1;
        try {
            const blob = await storage.getPDF(name);
            await loadPdfJs();
            const pdf = await pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
            const pages = [];
            const drawn = [];
            count = pdf.numPages;
            for (let i = 1; i <= Math.min(pdf.numPages, MAX_PAGES); i++) {
                const page = await pdf.getPage(i);
                const { items } = await page.getTextContent();
                pages.push(items.map(({ str, transform }) => ({ text: str.trim(), x: transform[4], y: transform[5] })).filter(i => i.text));
                if (CHART.test(items.map(i => i.str).join(' '))) drawn.push(...await locatePoints(page).catch((err) => { console.warn(`The reporting points of ${name} could not be read:`, err); return []; }));
            }
            pdf.destroy();
            facts = readFacts(pages);
            if (facts && drawn.length) facts.points = mergePoints(facts.points || [], drawn);
        } catch (err) {
            console.warn(`The facts of ${name} could not be read:`, err); // For example photos, which have no text
        }
        await storage.put('chart_facts', { id: name, version: VERSION, facts, pages: count });
    }
    return missing.length > 0;
}

export async function loadFacts(storage) {
    const [records, configs] = await Promise.all(['chart_facts', 'chart_configs'].map(s => storage.getAll(s)));
    return mergeFacts(records.map(({ id, facts }) => {
        // The pilot has corrected to which airfield the chart belongs. The first page stands for the PDF.
        const chosen = configs.find(c => c.pdf_name === id && (c.page || 1) === 1 && c.isAirportChosen);
        return !chosen ? facts : facts && chosen.airport ? { ...facts, ident: chosen.airport } : null;
    }));
}
