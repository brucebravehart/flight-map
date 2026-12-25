// Airfields and navaids from OurAirports (public domain, updated daily). Downloaded once, then kept on the device.
// In Switzerland official data replaces them where there is some, see official.js and chartFacts.js.

import { loadFacts } from './chartFacts.js';
import { distance, FEET } from './nav.js';
import { applyOfficial, loadOfficial } from './official.js';

const BASE_URL = 'https://davidmegginson.github.io/ourairports-data/';
// Bytes, roughly. The server only tells the compressed size.
const SIZES = { airports: 12.8e6, runways: 4.1e6, 'airport-frequencies': 1.3e6, navaids: 1.5e6 };
const TOTAL_SIZE = Object.values(SIZES).reduce((a, b) => a + b);
const MAX_VARIATION_AGE = 7; // Years
const TYPES = { large_airport: 3, medium_airport: 2, small_airport: 1, heliport: 0, seaplane_base: 0 };

// Cities whose name in the airfield data is different from the one people use
const OTHER_NAMES = {
    'sitten': 'sion',
    'lüttich': 'liège', 'liegi': 'liège', 'luik': 'liège',
    'laibach': 'ljubljana', 'lubiana': 'ljubljana',
    'münchen': 'munich', 'monaco di baviera': 'munich',
    'wien': 'vienna',
    'venedig': 'venice', 'venise': 'venice',
    'mailand': 'milan', 'milano': 'milan',
    'nizza': 'nice',
    'strassburg': 'strasbourg', 'straßburg': 'strasbourg', 'strasburgo': 'strasbourg',
    'genf': 'genève', 'geneva': 'genève', 'ginevra': 'genève',
    'zurich': 'zürich', 'zurigo': 'zürich', 'zuerich': 'zürich',
    'berne': 'bern', 'berna': 'bern',
    'basle': 'basel', 'bâle': 'basel', 'basilea': 'basel',
    'losanna': 'lausanne',
    'neuenburg': 'neuchâtel',
    'florenz': 'florence',
    'rom': 'rome', 'roma': 'rome',
    'prag': 'prague', 'praga': 'prague',
    'lione': 'lyon',
    'köln': 'cologne', 'colonia': 'cologne',
    'nürnberg': 'nuremberg', 'norimberga': 'nuremberg',
    'hanover': 'hannover', 'hanovre': 'hannover',
    'kopenhagen': 'copenhagen', 'copenhague': 'copenhagen',
    'gothenburg': 'göteborg',
    'warschau': 'warsaw', 'varsovie': 'warsaw', 'varsavia': 'warsaw',
    'brüssel': 'brussels', 'bruxelles': 'brussels', 'brussel': 'brussels',
    'antwerpen': 'antwerp', 'anvers': 'antwerp',
    'den haag': 'the hague', 'la haye': 'the hague',
    'torino': 'turin',
    'genua': 'genoa', 'genova': 'genoa', 'gênes': 'genoa',
    'neapel': 'naples', 'napoli': 'naples',
    'lissabon': 'lisbon', 'lisbonne': 'lisbon', 'lisbona': 'lisbon', 'lisboa': 'lisbon',
    'athen': 'athens', 'athènes': 'athens', 'atene': 'athens',
    'bozen': 'bolzano',
    'trient': 'trento',
    'padua': 'padova',
    'marsiglia': 'marseille',
    'parigi': 'paris',
    'londres': 'london', 'londra': 'london',
    'berlino': 'berlin',
    'moskau': 'moscow', 'moscou': 'moscow', 'mosca': 'moscow',
    'bukarest': 'bucharest', 'bucarest': 'bucharest',
    'belgrad': 'belgrade', 'belgrado': 'belgrade',
    'krakau': 'kraków', 'krakow': 'kraków', 'cracovie': 'kraków',
    'mailand-malpensa': 'malpensa'
};

export class AirfieldDirectory {
    constructor() {
        this.all = [];
        this.landable = []; // Airfields for aeroplanes
        this.byIdent = new Map();
        this.distances = []; // See parseDistances() in neighbours.js
        this.variations = []; // See parseVariations()
        this.facts = new Map(); // Of the pilot's AIP charts, see chartFacts.js
        this.records = []; // As they were downloaded
    }

    async load(storage) {
        const [records, distances, variations] = await Promise.all(['airfields', 'distances', 'variations'].map(s => storage.getAll(s)));
        Object.assign(this, { distances, variations, collected: variations });
        await this.loadOfficial(storage);
        this._use(records);
    }

    async loadOfficial(storage) {
        const [facts] = await Promise.all([loadFacts(storage), loadOfficial()]);
        this.facts = facts;
    }

    // After new charts have been read
    async refresh(storage) {
        await this.loadOfficial(storage);
        this._use(this.records);
    }

    _use(downloaded) {
        this.records = downloaded;
        const records = downloaded.length ? applyOfficial(downloaded, this.facts) : [];
        this.all = records;
        // Some names in the community data are notes or parts of numbers. The kind of the frequency says more.
        for (const { frequencies = [] } of records) for (const f of frequencies) if (/[\d()[\]]/.test(f.name || '')) f.name = '';
        for (const { frequencies = [] } of records) for (const f of frequencies) if (/[()[\]]|new freq/i.test(f.type || '')) f.type = '';
        this.landable = records.filter(r => r.kind === 'airfield' && !r.isHeliport && !/mountain landing/i.test(r.name));
        this.byIdent = new Map(records.filter(r => r.kind === 'airfield').map(r => [r.ident, r]));
        // { tora, lda } in m. 0 means that a runway can't be used in this direction.
        for (const { id, ends } of this.distances) {
            const field = this.byIdent.get(id);
            if (field?.sources?.runways) continue; // Those of the AIP count
            for (const end of field?.runways.flatMap(r => r.ends) || []) Object.assign(end, ends[getRunwayKey(end.ident)]);
        }
        // The variation is printed on the charts too
        const printed = [...this.facts.values()].filter(f => f.variation?.year >= new Date().getFullYear() - MAX_VARIATION_AGE && this.byIdent.has(f.ident)).map(({ ident, variation }) => {
            const { lng, lat } = this.byIdent.get(ident);
            return { change: this.collected?.find(v => v.id === ident)?.change ?? null, id: ident, lng, lat, ...variation };
        });
        this.variations = [...(this.collected || this.variations).filter(v => !printed.some(p => p.id === v.id)), ...printed];
    }

    get isEmpty() {
        return this.all.length === 0;
    }

    // onProgress gets the share from 0 to 1
    async download(storage, onProgress = () => { }) {
        let loaded = 0; // Of the files before
        // One file after the other and only the needed rows, the memory of a tablet is limited
        const read = async (file, isNeeded) => {
            const response = await fetch(`${BASE_URL}${file}.csv`);
            if (!response.ok) throw new Error(`${file}: ${response.status}`);
            const decoder = new TextDecoder();
            let text = '';
            let size = 0;
            for (const reader = response.body.getReader(); ;) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.length;
                text += decoder.decode(value, { stream: true });
                onProgress((loaded + Math.min(size, SIZES[file])) / TOTAL_SIZE);
            }
            loaded += SIZES[file];
            return parseCsv(text + decoder.decode(), isNeeded);
        };
        const records = new Map();
        for (const a of await read('airports', a => a.continent === 'EU' && a.type in TYPES)) {
            records.set(a.ident, {
                id: a.ident,
                kind: 'airfield',
                ident: a.icao_code || a.gps_code || a.ident,
                name: a.name,
                city: a.municipality,
                country: a.iso_country,
                size: TYPES[a.type],
                isHeliport: a.type === 'heliport',
                lng: Number(a.longitude_deg),
                lat: Number(a.latitude_deg),
                elevation: a.elevation_ft === '' ? null : Number(a.elevation_ft),
                link: a.home_link,
                runways: [],
                frequencies: []
            });
        }
        for (const r of await read('runways', r => r.closed !== '1' && records.has(r.airport_ident))) {
            const heading = (value, ident) => {
                if (value !== '') return Number(value);
                const number = parseInt(ident, 10); // "08L", only accurate to a few degrees
                return number >= 1 && number <= 36 ? number * 10 : null;
            };
            // Not known for every runway
            const position = (lng, lat) => (lng && lat ? { lng: Number(lng), lat: Number(lat) } : {});
            records.get(r.airport_ident).runways.push({
                ends: [
                    { ident: r.le_ident, heading: heading(r.le_heading_degT, r.le_ident), ...position(r.le_longitude_deg, r.le_latitude_deg) },
                    { ident: r.he_ident, heading: heading(r.he_heading_degT, r.he_ident), ...position(r.he_longitude_deg, r.he_latitude_deg) }
                ].filter(end => end.ident),
                length: Math.round(r.length_ft / FEET), // m
                width: Math.round(r.width_ft / FEET),
                surface: r.surface
            });
        }
        for (const f of await read('airport-frequencies', f => records.has(f.airport_ident))) {
            records.get(f.airport_ident).frequencies.push({ type: f.type, name: f.description, mhz: Number(f.frequency_mhz) });
        }
        for (const n of await read('navaids')) {
            const [lng, lat] = [Number(n.longitude_deg), Number(n.latitude_deg)];
            if (lng < -25 || lng > 45 || lat < 34 || lat > 72) continue;
            const khz = Number(n.frequency_khz);
            records.set(`navaid-${n.id}`, {
                id: `navaid-${n.id}`,
                kind: 'navaid',
                ident: n.ident,
                name: `${n.name} ${n.type}`,
                frequency: /VOR|DME|TACAN/.test(n.type) ? `${(khz / 1000).toFixed(2)} MHz` : `${khz} kHz`,
                lng,
                lat
            });
        }
        if (records.size < 1000) throw new Error('The airfield data is incomplete');
        const list = [...records.values()];
        await storage.replaceAll('airfields', list);
        localStorage.setItem('flighttrack_airfields_date', new Date().toISOString());
        await this.loadOfficial(storage);
        this._use(list);
    }

    /**
     * Complete names first, then airfields for aeroplanes, big and close ones
     * @param {object} near - { lng, lat }, optional
     */
    search(text, limit = 6, near = null) {
        const query = text.trim().toLowerCase();
        if (query.length < 2) return [];
        const ranks = [this._createRank(query, near), Object.hasOwn(OTHER_NAMES, query) && this._createRank(OTHER_NAMES[query], near)].filter(Boolean);
        return this.all.map(r => [Math.min(...ranks.map(rank => rank(r))), r]).filter(([score]) => score < Infinity)
            .sort((a, b) => a[0] - b[0] || a[1].ident.localeCompare(b[1].ident)).slice(0, limit).map(([, r]) => r);
    }

    _createRank(query, near) {
        const [firstWord] = query.split(/[^\p{L}\d]+/u);
        const hasWord = (name) => Boolean(name?.toLowerCase().includes(firstWord)) && ` ${name.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ')} `.includes(` ${query.replace(/[^\p{L}\d]+/gu, ' ')} `);
        const order = (r) => (r.isHeliport ? 10 : 0) - (r.size ?? 0) / 10 + (near ? Math.min(distance(near, r), 1000) / 2500 : 0);
        return (r) => {
            const ident = r.ident.toLowerCase();
            if (ident === query) return 0;
            if (hasWord(r.name) || hasWord(r.city)) return 2 + order(r);
            if (r.name.toLowerCase().startsWith(query) || r.city?.toLowerCase().startsWith(query)) return 4 + order(r);
            if (ident.startsWith(query)) return 6 + order(r);
            if (r.name.toLowerCase().includes(query)) return 8 + order(r);
            return Infinity;
        };
    }

    // Airfields for aeroplanes, closest first
    nearest(position, limit = 8, filter = () => true) {
        const found = [];
        for (const r of this.landable) {
            if (Math.abs(r.lat - position.lat) > 2 || Math.abs(r.lng - position.lng) > 3 || !filter(r)) continue;
            found.push({ airfield: r, distance: distance(position, r) });
        }
        return found.sort((a, b) => a.distance - b.distance).slice(0, limit);
    }

    toGeoJson() {
        return {
            type: 'FeatureCollection',
            features: [...this.byIdent.values()].map(r => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
                properties: { id: r.id, ident: r.ident, size: r.size, isHeliport: r.isHeliport }
            }))
        };
    }
}

const VARIATION_RANGE = 150; // NM
const VARIATION_CHANGE = 0.15; // Degrees per year, about right for central Europe

/**
 * Magnetic variation at a place, from the airfields around it. They are rounded to full degrees, so several are mixed.
 * @param {Array} values - See parseVariations() in neighbours.js
 * @returns {number|null} Degrees, east positive. Good to about half a degree, null if no airfield is near.
 */
export function estimateVariation(values, position, year = new Date().getFullYear()) {
    const near = values.map(v => ({ ...v, d: distance(position, v) })).filter(v => v.d < VARIATION_RANGE).sort((a, b) => a.d - b.d).slice(0, 8);
    if (!near.length) return null;
    const weights = near.map(v => 1 / (v.d + 20));
    const sum = near.reduce((total, v, i) => total + weights[i] * (v.value + (year - v.year) * (v.change ?? VARIATION_CHANGE)), 0);
    return Math.round((sum / weights.reduce((a, b) => a + b)) * 10) / 10;
}

const MORSE = Object.fromEntries('A.- B-... C-.-. D-.. E. F..-. G--. H.... I.. J.--- K-.- L.-.. M-- N-. O--- P.--. Q--.- R.-. S... T- U..- V...- W.-- X-..- Y-.-- Z--.. 0----- 1.---- 2..--- 3...-- 4....- 5..... 6-.... 7--... 8---.. 9----.'
    .split(' ').map(s => [s[0], s.slice(1).replaceAll('.', '·').replaceAll('-', '–')]));
// What a navaid sends, to check that the right one is tuned
export const toMorse = (ident) => [...ident.toUpperCase()].map(c => MORSE[c]).filter(Boolean).join('  ');
export const describeNavaid = (n) => [n.name, n.frequency, toMorse(n.ident)].filter(Boolean).join(', ');

// "6L" and "06L" are the same
export const getRunwayKey = (ident) => ident.trim().toUpperCase().replace(/^\d(?!\d)/, '0$&');

/**
 * What can be used of a runway in one direction
 * @returns {{ length: number, isDeclared: boolean }} Without TORA or LDA it is the length of the whole runway
 */
export function getAvailable(end, runway, isTakeoff) {
    const declared = isTakeoff ? end?.tora : end?.lda;
    // Outside the AIP both sources are made by volunteers. If they don't agree, the shorter one counts.
    return declared != null && (!runway.length || declared <= runway.length * 1.03) ? { length: declared, isDeclared: true } : { length: runway.length, isDeclared: false };
}

export const longestRunway = (airfield) => airfield.runways.reduce((best, r) => (r.length > (best?.length ?? 0) ? r : best), null);

export function describeSurface(code) {
    const c = code.toUpperCase();
    if (/ASP|CON|BIT|PEM|MAC/.test(c)) return 'hard';
    if (/GRS|GRASS|TURF|GRE/.test(c)) return 'grass';
    return c ? code.toLowerCase() : 'surface unknown';
}

// CSV with quoted fields, which may contain commas, quotes and line breaks
export function parseCsv(text, isNeeded = () => true) {
    const records = [];
    let header = null;
    let row = [];
    let i = 0;
    while (i < text.length) {
        let value;
        if (text[i] === '"') {
            let end = i + 1;
            while ((end = text.indexOf('"', end)) !== -1 && text[end + 1] === '"') end += 2;
            if (end === -1) end = text.length;
            value = text.slice(i + 1, end).replaceAll('""', '"');
            i = end + 1;
        } else {
            const start = i;
            while (i < text.length && text[i] !== ',' && text[i] !== '\n') i++;
            value = text.slice(start, i).replace('\r', '');
        }
        row.push(value);
        if (text[i] === '\r') i++;
        if (text[i] === '\n' || i >= text.length) {
            if (!header) {
                header = row;
            } else if (row.length === header.length) {
                const record = Object.fromEntries(header.map((name, k) => [name, row[k]]));
                if (isNeeded(record)) records.push(record);
            }
            row = [];
        }
        i++;
    }
    return records;
}
