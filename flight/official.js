// Official data about Switzerland that comes with the app, see tools/build_official.py: airfields of the Federal Office of
// Civil Aviation with frequency and elevation from the ICAO chart, and the areas of the flight information service.
// It replaces what volunteers have collected. What the pilot's own AIP charts say is newer and comes last, see chartFacts.js.

import { isInside } from './nav.js';

const FILE = new URL('./../data/official.json', import.meta.url);
const SAME = 0.0071; // MHz. Channels with 8.33 kHz have other names than the old frequencies, 124.530 was 124.525.
const SAME_PLACE = 0.004; // Degrees
export const RADIO = /^(AFIS|INFO|RADIO|RDO|RAD$|CTAF|UNIC|A\/G|A\/A|AG$|AD$|AAS|AERODROME|SAFETY ?COM|AIR TO AIR)/i;
let data = null; // { edition, airfields, information, borders }
let loading = null;

// Waits for the file once. Without it the app works with the other data.
export async function loadOfficial() {
    loading ??= fetch(FILE).then((response) => {
        if (!response.ok) throw new Error(`Official data: ${response.status}`);
        return response.json();
    });
    try {
        data = await loading;
    } catch (err) {
        loading = null;
        console.warn(err);
    }
    return data;
}

// --- Airfields ---

// The frequency of the aerodrome is official, others like ATIS and ground are kept
function replaceFrequency(frequencies, mhz) {
    const isSame = (f) => Math.abs(f.mhz - mhz) < SAME;
    const old = frequencies.find(f => isSame(f) && !RADIO.test(f.type));
    return [{ type: old?.type ?? 'AD', name: '', mhz }, ...frequencies.filter(f => !isSame(f) && !RADIO.test(f.type))];
}

/**
 * Puts the official data over the collected one
 * @param {object[]} records - Airfields and navaids, see airfields.js. They are not changed.
 * @param {Map<string, object>} facts - From the AIP charts of the pilot, by ICAO code
 * @returns {object[]}
 */
export function applyOfficial(records, facts = new Map(), official = data) {
    const list = records.map(r => (r.kind === 'airfield' && (r.country === 'CH' || /^LS[A-Z]{2}$/.test(r.ident)) ? structuredClone(r) : r));
    const source = official && `ICAO chart ${official.edition}`;
    const idents = new Set(official?.airfields.map(a => a.ident));
    for (const { ident, name, lng, lat, mhz, elevation, isMountain } of official?.airfields || []) {
        const isHeliport = /^LS[EXW]/.test(ident);
        let field = list.find(r => r.kind === 'airfield' && r.ident === ident)
            // Some have an old or a local code there
            || list.find(r => r.kind === 'airfield' && r.isHeliport === isHeliport && !idents.has(r.ident) && Math.abs(r.lng - lng) < SAME_PLACE && Math.abs(r.lat - lat) < SAME_PLACE);
        if (!field) {
            field = { id: ident, kind: 'airfield', city: '', country: 'CH', size: isHeliport || isMountain ? 0 : 1, isHeliport, elevation: null, link: '', runways: [], frequencies: [] };
            list.push(field);
        }
        // These names matter: nobody should be sent to a glacier as an alternate
        Object.assign(field, { ident, lng, lat, station: name, name: isMountain ? `${name} Mountain Landing Site` : isHeliport ? `${name} Heliport` : name, sources: { place: 'FOCA' } });
        // The areas below know better who gives flight information
        field.frequencies = field.frequencies.filter(f => !/^FIS/i.test(f.type));
        if (elevation) Object.assign(field, { elevation }).sources.elevation = isMountain ? 'FOCA' : source;
        if (mhz) {
            field.frequencies = replaceFrequency(field.frequencies, mhz);
            field.sources.frequencies = source;
        }
    }
    for (const [ident, fact] of facts) {
        const field = list.find(r => r.kind === 'airfield' && r.ident === ident);
        if (field) applyFacts(field, fact, official?.edition ?? 0);
    }
    return list;
}

function applyFacts(field, fact, edition) {
    const source = `AIP ${fact.issue}`;
    const isNewer = Number(fact.issue.slice(0, 4)) >= edition; // An old chart must not replace the ICAO chart
    field.sources ??= {};
    field.aip = fact;
    if (fact.elevation && (isNewer || field.elevation === null)) {
        field.elevation = fact.elevation;
        field.sources.elevation = source;
    }
    if (fact.frequencies?.length && (isNewer || !field.frequencies.length)) {
        field.frequencies = fact.frequencies.map(f => ({ ...f, name: '' }));
        field.sources.frequencies = source;
    }
    if (fact.runways?.length) {
        const key = (ident) => ident.replace(/^\d(?!\d)/, '0$&');
        field.runways = fact.runways.map((runway) => {
            const old = field.runways.find(r => r.ends.some(e => runway.ends.some(n => n.ident === key(e.ident))));
            return {
                ...runway, width: runway.width ?? old?.width ?? 0,
                // The position of the threshold is only in the collected data
                ends: runway.ends.map(end => ({ ...old?.ends.find(e => key(e.ident) === end.ident), tora: undefined, lda: undefined, ...end }))
            };
        });
        field.sources.runways = source;
    }
}

const SOURCE_NAMES = { place: 'Position', elevation: 'elevation', frequencies: 'frequency', runways: 'runways' };
/**
 * Where the data of an airfield comes from
 * @returns {{ official: string[], isPartly: boolean }} isPartly: something is from volunteers
 */
export function describeSources({ sources = {}, runways, frequencies }) {
    const groups = new Map();
    for (const [what, source] of Object.entries(sources)) groups.set(source, [...(groups.get(source) || []), SOURCE_NAMES[what]]);
    const capital = (s) => s[0].toUpperCase() + s.slice(1);
    return {
        official: [...groups].map(([source, list]) => `${capital(list.join(', '))}: ${source}`),
        isPartly: !sources.place || (runways.length > 0 && !sources.runways) || (frequencies.length > 0 && !sources.frequencies?.startsWith('AIP') && (frequencies.length > 1 || !sources.frequencies))
    };
}

// --- Flight information service ---

const STEP = 0.25; // NM between the checked places of a leg
const MIN_PART = 1; // NM, nobody changes the frequency for less
const LABELS = 12; // NM between the names along the border
const cache = new Map();

const toStation = ({ name, mhz }) => ({ name: `${name} Information`, mhz });

/**
 * Who gives flight information at a place
 * @returns {{ name: string, mhz: number }|null} null outside Switzerland
 */
export function getInformationAt(position) {
    if (!data) return null;
    const found = data.information.filter(i => isInside(position, i.area));
    // The area of Basel also covers a part of France and Germany, where other rules count
    return found.some(i => i.name !== 'Bale') ? toStation(found[0]) : null;
}

/**
 * The stations on the way between two places
 * @returns {Array} [{ name, mhz, d }], d is the distance in NM from the start where it begins
 */
export function getInformationAlong(from, to, total) {
    if (!data) return [];
    const key = [from.lng, from.lat, to.lng, to.lat].join();
    if (cache.has(key)) return cache.get(key);
    const steps = Math.max(1, Math.ceil(total / STEP));
    let parts = [];
    for (let i = 0; i <= steps; i++) {
        const station = getInformationAt({ lng: from.lng + ((to.lng - from.lng) * i) / steps, lat: from.lat + ((to.lat - from.lat) * i) / steps });
        const d = (total * i) / steps;
        if (parts.length && parts.at(-1).name === (station?.name ?? null)) parts.at(-1).end = d;
        else parts.push({ name: station?.name ?? null, mhz: station?.mhz, d, end: d });
    }
    if (total > 2 * MIN_PART) parts = parts.filter(p => p.end - p.d >= MIN_PART);
    const list = parts.filter((p, i) => p.name && p.name !== parts[i - 1]?.name).map(({ name, mhz, d }, i) => ({ name, mhz, d: i === 0 && d < MIN_PART ? 0 : d }));
    if (cache.size > 300) cache.clear();
    cache.set(key, list);
    return list;
}

// The border between them as on the ICAO chart, with the names on both sides
export function informationToGeoJson() {
    const features = [];
    for (const line of data?.borders || []) {
        features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } });
        let next = LABELS / 2;
        for (let i = 1; i < line.length; i++) {
            const [a, b] = [line[i - 1], line[i]];
            const flat = Math.cos((a[1] * Math.PI) / 180);
            const [x, y] = [(b[0] - a[0]) * flat * 60, (b[1] - a[1]) * 60];
            const length = Math.hypot(x, y);
            for (; next < length; next += LABELS) {
                for (const side of [-2, 2]) {
                    const [lng, lat] = [a[0] + ((x * next - side * y) / length) / 60 / flat, a[1] + ((y * next + side * x) / length) / 60];
                    const station = getInformationAt({ lng, lat });
                    if (station) features.push({ type: 'Feature', properties: { name: `${station.name.replace('Information', 'Info').toUpperCase()}\n${station.mhz.toFixed(3)}` }, geometry: { type: 'Point', coordinates: [lng, lat] } });
                }
            }
            next -= length;
        }
    }
    return { type: 'FeatureCollection', features };
}
