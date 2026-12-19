// NOTAM pasted as text and the DABS as PDF. Web apps may not download them, so the pilot brings them in.
// Stored notice: { id, source: 'NOTAM'|'DABS', text, from, to: ISO time|null, schedule, center, radius (NM), lower, upper, isArea }
// Areas are treated like airspaces while they are active.

import { button, confirmDialog, createProgressBar, h, toast } from './../ui.js';
import { findAreas, getDabs, saveDabs } from './activity.js';
import { formatLimits, parseLimit } from './airspaces.js';
import { app, emitData, events } from './context.js';
import { destination, distance, formatClock, parsePosition, samplePath } from './nav.js';
import { loadPdfJs } from './../pdf.js';

const DAY = 86400000;
const MAX_AREA = 30; // NM, larger circles cover a whole country and say nothing about the place
const CORRIDOR = 10; // NM next to the route that still matter

const POSITION = /(\d{6}N)\s*(\d{7}E)/; // In every row of the DABS

// --- Reading ---

const readTime = (text) => {
    const m = text?.match(/(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
    return m ? new Date(Date.UTC(2000 + Number(m[1]), m[2] - 1, m[3], m[4], m[5])).toISOString() : null;
};

/**
 * @param {string} text - NOTAM in the ICAO format, other text around them doesn't matter
 */
export function parseNotams(text) {
    return text.replace(/\r/g, '').split(/(?=\b[A-Z]\d{4}\/\d{2}\s+NOTAM[NRC]?)|(?=\([A-Z]\d{4}\/\d{2})/).flatMap((part) => {
        const id = part.match(/\b([A-Z]\d{4}\/\d{2})\b/)?.[1];
        const q = part.match(/Q\)\s*([A-Z]{4})\/(Q[A-Z]{4})\/[^/]*\/[^/]*\/[^/]*\/(\d{3})\/(\d{3})\/(\d{4}[NS]\d{5}[EW])(\d{3})/);
        if (!id || !q || /NOTAMC/.test(part)) return [];
        // Every item goes to the next letter with a bracket
        const item = (letter) => part.match(new RegExp(`(?:^|\\s)${letter}\\)\\s*([\\s\\S]*?)(?=\\s[A-G]\\)\\s|\\n\\s*\\n|\\)\\s*$|$)`))?.[1].trim() || null;
        const end = item('C');
        const [lower, upper] = [item('F'), item('G')].map(limit => limit && parseLimit(limit));
        return [{
            id, source: 'NOTAM', place: item('A'), text: (item('E') || '').replace(/\n+/g, '\n').slice(0, 2000),
            from: readTime(item('B')), to: /PERM/.test(end || '') ? null : readTime(end), schedule: item('D'),
            center: parsePosition(q[5]), radius: Number(q[6]),
            lower: lower || { value: Number(q[3]), unit: 'FL' }, upper: upper || { value: Number(q[4]), unit: 'FL' },
            // Q codes of airspace reservations and warnings, the others concern airfields and navaids
            isArea: /^Q[RW]/.test(q[2])
        }];
    });
}

/**
 * Reads the table of the DABS
 * @param {Array} items - Text of one page: { text, x, y }, y grows upwards
 * @param {string} day - "2026-12-18"
 */
export function parseDabs(items, day) {
    const position = POSITION;
    const rows = items.filter(i => position.test(i.text)).sort((a, b) => b.y - a.y);
    return rows.flatMap((row, r) => {
        const above = r ? Math.min(16, (rows[r - 1].y - row.y) / 2) : 16;
        const below = r < rows.length - 1 ? Math.min(16, (row.y - rows[r + 1].y) / 2) : 16;
        const near = items.filter(i => i.y < row.y + above && i.y > row.y - below).sort((a, b) => b.y - a.y || a.x - b.x);
        const line = near.map(i => i.text).join(' ');
        const time = line.match(/\b(\d{2})(\d{2})\s*-\s*(\d{2})(\d{2})\b/);
        const radius = line.match(/([\d.]+)\s*NM\b/);
        const name = near.map(i => i.text.trim()).find(t => /^(LS[RDP]\d+\w*|[A-Z]\d{4}\/\d{2}|\d{3,4}[A-Z]?)\b/.test(t))?.split(' ')[0];
        const anchor = near.find(i => /\d{4}\s*-\s*\d{4}/.test(i.text));
        if (!time || !radius || !anchor) return [];
        const limits = near.filter(i => i.x > anchor.x && i.x < row.x).sort((a, b) => a.x - b.x)
            .flatMap(i => [...i.text.matchAll(/GND|SFC|FL\s*\d+|(?:\d+\s*m\s*\/\s*)?\d+\s*ft(?:\s*AGL)?/gi)].map(m => m[0]));
        const [lower, upper] = limits.map(text => parseLimit(text.replace(/^\d+\s*m\s*\//i, '')));
        if (!lower || !upper) return [];
        const [, lat, lng] = row.text.match(position);
        const degrees = (t, digits) => Number(t.slice(0, digits)) + t.slice(digits, digits + 2) / 60 + t.slice(digits + 2, digits + 4) / 3600;
        const at = (hours, minutes) => new Date(Date.parse(`${day}T00:00Z`) + (Number(hours) * 60 + Number(minutes)) * 60000).toISOString();
        const remark = near.filter(i => i.x > row.x && !/NM\b|^\s*$/.test(i.text) && !position.test(i.text)).map(i => i.text).join(' ').trim();
        return [{
            id: `DABS ${name || r + 1}`, source: 'DABS', place: 'LSAS', text: remark, schedule: null,
            from: at(time[1], time[2]), to: at(time[3], time[4]),
            center: { lat: degrees(lat, 2), lng: degrees(lng, 3) }, radius: Number(radius[1]), lower, upper, isArea: true
        }];
    });
}

async function readDabsFile(file) {
    const pdfjs = await loadPdfJs();
    const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const notices = [];
    const areas = new Set(); // All that are mentioned, also where a row could not be read
    let rows = 0;
    let day = null;
    let version = '';
    try {
        for (let n = 1; n <= pdf.numPages; n++) {
            const { items } = await (await pdf.getPage(n)).getTextContent();
            const texts = items.map(i => ({ text: i.str, x: i.transform[4], y: i.transform[5] }));
            const all = texts.map(i => i.text).join(' ');
            const date = all.match(/DABS Date:\s*(\d{4})\s*([A-Z]{3})\s*(\d{1,2})/);
            if (date) day = new Date(`${date[3]} ${date[2]} ${date[1]} 00:00 UTC`).toISOString().slice(0, 10);
            version = all.match(/Version\s*(\d+)/)?.[1] || version;
            for (const area of findAreas(all)) areas.add(area);
            rows += texts.filter(i => POSITION.test(i.text)).length;
            if (day && /Covering\s*Radius/i.test(all)) notices.push(...parseDabs(texts, day));
        }
    } finally {
        pdf.destroy();
    }
    return { day, version, notices, areas: [...areas], isComplete: rows === notices.length };
}

// --- As airspaces ---

const isSmallArea = (n) => n.isArea && n.center && n.radius > 0 && n.radius <= MAX_AREA;

export function toAirspace(notice) {
    const ring = Array.from({ length: 37 }, (_, i) => destination(notice.center, i * 10, notice.radius)).map(p => [p.lng, p.lat]);
    return {
        id: `notice-${notice.id}`, name: notice.id, type: 'NOTAM', lower: notice.lower, upper: notice.upper, polygons: [ring],
        source: 'notice', from: notice.from, to: notice.to
    };
}

// The airspaces in use, with the notices. Outdated notices are removed.
export async function joinNotices() {
    const all = await app.storage.getAll('notices');
    const current = all.filter(n => !n.to || Date.parse(n.to) > Date.now() - DAY / 2);
    for (const n of all) if (!current.includes(n)) await app.storage.remove('notices', n.id);
    app.notices = current;
    app.airspaces = [...app.airspaces.filter(s => s.source !== 'notice'), ...current.filter(isSmallArea).map(toAirspace)];
}

async function addNotices(list, source) {
    // A new DABS replaces the old one, NOTAM are added
    if (source === 'DABS') for (const old of app.notices.filter(n => n.source === 'DABS')) await app.storage.remove('notices', old.id);
    for (const notice of list) await app.storage.put('notices', notice);
    await joinNotices();
    emitData();
}

/**
 * Notices that are active during the flight and close to the route
 */
export function findNotices(flight, plan) {
    const start = Date.parse(flight.offBlock);
    const end = plan.arrival ? plan.arrival.getTime() + 1800000 : start + 3 * 3600000;
    const way = samplePath(flight.route, 3);
    return (app.notices || []).filter((n) => {
        if ((n.to && Date.parse(n.to) < start) || (n.from && Date.parse(n.from) > end)) return false;
        return !n.center || way.some(p => distance(p, n.center) < n.radius + CORRIDOR);
    });
}

// --- Brief ---

export function createNoticesCard(signal, getPlan) {
    const card = h('div', { class: 'card' });
    const bar = createProgressBar();
    bar.hidden = true;
    const text = h('textarea', { rows: 4, placeholder: 'A1234/26 NOTAMN Q) LSAS/…' });
    text.setAttribute('aria-label', 'NOTAM text');
    const input = h('input', {
        type: 'file', accept: 'application/pdf', hidden: true, onchange: async () => {
            const [file] = input.files;
            input.value = '';
            if (!file) return;
            bar.hidden = false;
            try {
                const { day, notices, ...rest } = await readDabsFile(file);
                if (!day) {
                    toast('This is not a DABS. Open today\'s DABS and save the PDF first.', { type: 'error' });
                    return;
                }
                await addNotices(notices, 'DABS');
                saveDabs({ day, ...rest });
                toast(`DABS of ${day}: ${notices.length} area${notices.length === 1 ? '' : 's'} read. Compare them with the PDF.`, { duration: 8000 });
            } catch (err) {
                console.error(err);
                toast('The file could not be read.', { type: 'error' });
            } finally {
                bar.hidden = true;
                render();
            }
        }
    });
    const read = async () => {
        const list = parseNotams(text.value);
        if (!list.length) return toast('No NOTAM found. Copy them in the ICAO format, with the line that starts with Q).', { type: 'error' });
        await addNotices(list, 'NOTAM');
        text.value = '';
        toast(`${list.length} NOTAM read`);
        render();
    };
    const tools = h('details', {}, h('summary', {}, 'Add NOTAM or DABS'),
        h('div', { class: 'stack' },
            h('p', { class: 'small secondary-text' }, 'Open the official page above, copy the NOTAM and paste them here. Save the DABS as a PDF and choose it.'),
            text, h('div', { class: 'button-row' }, button('Read NOTAM', { onClick: read }), button('Choose DABS file', { onClick: () => input.click() }), input), bar));
    const content = h('div', { class: 'stack' });
    const render = () => {
        const { flight } = app;
        const found = findNotices(flight, getPlan());
        const dabs = getDabs();
        const isDabsCurrent = dabs?.day === flight.offBlock.slice(0, 10);
        const time = (iso) => (iso ? `${iso.slice(5, 10)} ${formatClock(iso)}` : 'permanent');
        content.replaceChildren(...[
            h('p', { class: 'small secondary-text' }, [
                `${app.notices.length} read in total, ${found.length} near your route at your time.`,
                dabs && (isDabsCurrent ? ` DABS of this day, version ${dabs.version || '?'}.` : ` The DABS is of ${dabs.day}, not of the day of the flight.`)
            ].filter(Boolean).join('')),
            found.length > 0 && h('ul', { class: 'plain-list' }, found.map(n => h('li', {},
                h('b', {}, n.id), h('span', { class: 'secondary-text' }, `${time(n.from)} – ${time(n.to)} UTC${n.schedule ? `, ${n.schedule}` : ''}, ${formatLimits(n)}`),
                h('span', { class: 'notice-text' }, n.text),
                n.center && h('div', { class: 'button-row' }, button('Show on map', { className: 'quiet', onClick: () => showNotice(n) }))))),
            app.notices.length > 0 && button('Remove all', {
                className: 'danger', onClick: async () => {
                    if (!await confirmDialog({ title: 'Remove all NOTAM and the DABS?', text: 'Only from this app.', confirm: 'Remove', danger: true })) return;
                    for (const n of app.notices) await app.storage.remove('notices', n.id);
                    saveDabs(null);
                    await joinNotices();
                    emitData();
                }
            })
        ].filter(Boolean));
    };
    card.append(h('h3', {}, 'NOTAM and DABS on your route'), content, tools,
        h('p', { class: 'small secondary-text' }, 'Areas are drawn as circles around their center, the real shape can be smaller. The official publication counts.'));
    render();
    for (const name of ['flight', 'data']) events.addEventListener(name, render, { signal });
    return card;
}

function showNotice(notice) {
    app.showStage('plan', true);
    app.map.showPoints([0, 90, 180, 270].map(d => destination(notice.center, d, Math.max(3, notice.radius))));
}
