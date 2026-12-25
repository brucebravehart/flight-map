// Saved routes, and routes as files, links and QR codes

import { button, confirmDialog, downloadFile, field, h, toast } from './../ui.js';
import { app, getField, getRouteName, setRoute, toWaypoint } from './context.js';
import { getTopAltitude } from './performance.js';
import { openComparison } from './compare.js';
import { distance, FEET } from './nav.js';
import { changeRoute } from './undo.js';

const QR_JS = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
const MAX_POINTS = 60;

const escapeXml = (text) => String(text).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

// --- Files ---

export function toGpx(route, name) {
    const points = route.map(w => `<rtept lat="${w.lat}" lon="${w.lng}"><name>${escapeXml(w.name)}</name></rtept>`);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="FlightTrack" xmlns="http://www.topografix.com/GPX/1/1"><rte><name>${escapeXml(name)}</name>\n${points.join('\n')}\n</rte></gpx>`;
}

/**
 * For Google Earth
 * @param {Array} points - Recorded positions [time, lng, lat, altitude in ft, ...], see recorder.js
 */
export function toKml(name, route, points = []) {
    const line = (title, color, mode, coordinates) => `<Placemark><name>${title}</name><Style><LineStyle><color>${color}</color><width>4</width></LineStyle></Style><LineString><tessellate>1</tessellate><altitudeMode>${mode}</altitudeMode><coordinates>${coordinates.join(' ')}</coordinates></LineString></Placemark>`;
    const hasAltitude = points.every(p => p[3] != null);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${escapeXml(name)}</name>
${route.map(w => `<Placemark><name>${escapeXml(w.name)}</name><Point><coordinates>${w.lng},${w.lat}</coordinates></Point></Placemark>`).join('\n')}
${route.length > 1 ? line('Route', 'ff7a18c2', 'clampToGround', route.map(w => `${w.lng},${w.lat}`)) : ''}
${points.length > 1 ? line('Track', 'ff00a5ff', hasAltitude ? 'absolute' : 'clampToGround', points.map(p => `${p[1]},${p[2]}${hasAltitude ? `,${Math.round(p[3] / FEET)}` : ''}`)) : ''}
</Document></kml>`;
}

// Flight plan of Garmin devices. Identifiers may only have letters and digits and have to be unique.
export function toFpl(route, name, created = new Date()) {
    const known = new Map();
    const rows = route.map((w, i) => {
        const key = `${w.lng},${w.lat}`;
        if (!known.has(key)) {
            const type = w.fieldId && /^[A-Z]{4}$/.test(w.name) ? 'AIRPORT' : 'USER WAYPOINT';
            let ident = w.name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || `WP${i + 1}`;
            if ([...known.values()].some(k => k.ident === ident)) ident = `${ident.slice(0, 8)}${i + 1}`;
            known.set(key, { ident, type, ...w });
        }
        return known.get(key);
    });
    const country = (w) => (w.type === 'AIRPORT' ? w.ident.slice(0, 2) : '');
    return `<?xml version="1.0" encoding="utf-8"?>
<flight-plan xmlns="http://www8.garmin.com/xmlschemas/FlightPlan/v1">
<created>${created.toISOString().slice(0, 19)}Z</created>
<waypoint-table>
${[...known.values()].map(w => `<waypoint><identifier>${w.ident}</identifier><type>${w.type}</type><country-code>${country(w)}</country-code><lat>${w.lat.toFixed(6)}</lat><lon>${w.lng.toFixed(6)}</lon><comment></comment></waypoint>`).join('\n')}
</waypoint-table>
<route><route-name>${escapeXml(name.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/ +/g, ' ').slice(0, 25))}</route-name><flight-plan-index>1</flight-plan-index>
${rows.map(w => `<route-point><waypoint-identifier>${w.ident}</waypoint-identifier><waypoint-type>${w.type}</waypoint-type><waypoint-country-code>${country(w)}</waypoint-country-code></route-point>`).join('\n')}
</route>
</flight-plan>`;
}

/**
 * Reads a route from a GPX or Garmin FPL file
 * @returns {Array} [{ name, lng, lat }], empty if there is none
 */
export function parseRouteFile(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) return [];
    const all = (root, name) => [...root.getElementsByTagNameNS('*', name)];
    const value = (root, name) => all(root, name)[0]?.textContent.trim() ?? '';
    const isValid = (w) => Number.isFinite(w.lng) && Number.isFinite(w.lat) && Math.abs(w.lat) <= 90 && Math.abs(w.lng) <= 180;
    if (doc.documentElement.localName === 'flight-plan') {
        const table = new Map(all(doc, 'waypoint').map(w => [`${value(w, 'identifier')}/${value(w, 'type')}`, {
            name: value(w, 'identifier'), lat: parseFloat(value(w, 'lat')), lng: parseFloat(value(w, 'lon'))
        }]));
        return all(doc, 'route-point').map(p => table.get(`${value(p, 'waypoint-identifier')}/${value(p, 'waypoint-type')}`)).filter(w => w && isValid(w));
    }
    const read = (name) => all(doc, name).map((p, i) => ({
        name: value(p, 'name').slice(0, 24) || `WP${i + 1}`, lat: parseFloat(p.getAttribute('lat')), lng: parseFloat(p.getAttribute('lon'))
    })).filter(isValid);
    const points = [read('rtept'), read('wpt')].find(list => list.length > 1);
    if (points) return points.slice(0, MAX_POINTS);
    // A recorded track has far too many points, only those that make its shape are kept
    return simplify(read('trkpt'), 0.5).slice(0, MAX_POINTS).map((w, i) => ({ ...w, name: `WP${i + 1}` }));
}

// Douglas-Peucker, tolerance in NM
export function simplify(points, tolerance) {
    if (points.length < 3) return points;
    const [first, last] = [points[0], points.at(-1)];
    const scale = Math.cos((first.lat * Math.PI) / 180);
    const flat = (p) => [(p.lng - first.lng) * 60 * scale, (p.lat - first.lat) * 60];
    const [ex, ey] = flat(last);
    const length = Math.hypot(ex, ey);
    let worst = { d: 0, i: 0 };
    points.forEach((p, i) => {
        const [x, y] = flat(p);
        const share = length ? Math.min(1, Math.max(0, (x * ex + y * ey) / length ** 2)) : 0;
        const d = Math.hypot(x - share * ex, y - share * ey);
        if (d > worst.d) worst = { d, i };
    });
    if (worst.d <= tolerance) return [first, last];
    return [...simplify(points.slice(0, worst.i + 1), tolerance), ...simplify(points.slice(worst.i), tolerance).slice(1)];
}

/**
 * Opens the route in ForeFlight: https://foreflight.com/support/app-urls/
 * Only airfields go by their name. Other names could mean another point there, so they are sent as coordinates.
 */
export function toForeFlight(route, altitude, isField = w => Boolean(getField(w))) {
    const part = (value, digits, letters) => {
        const total = Math.round(Math.abs(value) * 6000) / 100;
        const minutes = (total % 60).toFixed(2).padStart(5, '0');
        return `${String(Math.floor(total / 60)).padStart(digits, '0')}${minutes}${letters[value < 0 ? 1 : 0]}`;
    };
    const points = route.map(w => (isField(w) ? w.name : `${part(w.lat, 2, 'NS')}/${part(w.lng, 3, 'EW')}`));
    return `foreflightmobile://maps/search?q=${[...points, ...(altitude ? [`${Math.round(altitude)}ft`] : [])].join('+')}`;
}

// Garmin has no link for a route, but Garmin Pilot opens the file from the share menu of the device
async function sendToGarmin(route, name) {
    const file = new File([toFpl(route, name)], `${name}.fpl`, { type: 'application/octet-stream' });
    if (navigator.canShare?.({ files: [file] })) {
        try {
            return await navigator.share({ files: [file] });
        } catch (err) {
            if (err.name === 'AbortError') return;
            console.warn(err);
        }
    }
    downloadFile(file.name, await file.text(), 'application/xml');
    toast('Route saved as a file. Open it with Garmin Pilot from your downloads.', { duration: 7000 });
}

// Points next to a known airfield become this airfield, with its runways and frequencies
export function matchFields(route) {
    return route.map((w) => {
        const exact = app.fields.byIdent.get(w.name);
        const near = exact && distance(exact, w) < 2 ? exact : app.fields.nearest(w, 1)[0];
        const record = near?.airfield ? (near.distance < 0.7 ? near.airfield : null) : near;
        return record ? toWaypoint(record) : { name: w.name, lng: w.lng, lat: w.lat };
    });
}

// --- Links ---

export const toRouteLink = (route, base) => `${base}#route=${route.map(w => `${encodeURIComponent(w.name)},${w.lat.toFixed(5)},${w.lng.toFixed(5)}`).join(';')}`;

/**
 * @param {string} hash - "#route=LSZH,47.45806,8.54806;…"
 * @returns {Array|null}
 */
export function parseRouteLink(hash) {
    if (!hash.startsWith('#route=')) return null;
    const route = hash.slice(7).split(';').slice(0, MAX_POINTS).map((part) => {
        const [name, lat, lng] = part.split(',');
        try {
            return { name: decodeURIComponent(name).slice(0, 24) || 'WPT', lat: parseFloat(lat), lng: parseFloat(lng) };
        } catch {
            return null;
        }
    });
    const isValid = route.length > 1 && route.every(w => w && Math.abs(w.lat) <= 90 && Math.abs(w.lng) <= 180);
    return isValid ? route : null;
}

let qrLibrary = null;
function loadQr() {
    qrLibrary ??= new Promise((resolve, reject) => {
        const script = h('script', { src: QR_JS, crossOrigin: 'anonymous', onload: () => resolve(window.qrcode), onerror: () => { qrLibrary = null; reject(new Error('The QR code could not be loaded')); } });
        document.head.append(script);
    });
    return qrLibrary;
}

async function openShare(route) {
    const name = getRouteName({ route });
    const link = toRouteLink(route, `${location.origin}${location.pathname.replace(/index\.html$/, '')}`);
    const code = h('div', { class: 'qr-code' });
    const close = () => dialog.close();
    const dialog = h('dialog', { class: 'confirm' },
        h('h2', {}, 'Share this route'),
        h('p', {}, 'Scan the code with another device, or send the link. It only contains the waypoints.'), code,
        h('div', { class: 'button-row' },
            button('Copy link', {
                onClick: async () => {
                    try {
                        await navigator.clipboard.writeText(link);
                        toast('Link copied');
                    } catch {
                        toast('Could not copy.', { type: 'error' });
                    }
                }
            }),
            navigator.share && button('Send', { onClick: () => navigator.share({ title: name, url: link }).catch(() => { }) }),
            button('Done', { className: 'primary', onClick: close })));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    try {
        const qr = (await loadQr())(0, 'L');
        qr.addData(link);
        qr.make();
        const size = qr.getModuleCount();
        const canvas = h('canvas', { width: (size + 8) * 6, height: (size + 8) * 6 });
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#000';
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) context.fillRect((x + 4) * 6, (y + 4) * 6, 6, 6);
        code.append(canvas);
    } catch (err) {
        console.warn(err);
        code.append(h('p', { class: 'secondary-text' }, 'The QR code needs a connection or a shorter route. The link works.'));
    }
}

// --- Saved routes ---

export function createRoutesCard() {
    const card = h('details', { class: 'card' });
    const content = h('div', { class: 'stack' });
    let newName = null;
    const input = h('input', {
        type: 'file', accept: '.gpx,.fpl,application/gpx+xml,application/xml,text/xml', hidden: true, onchange: async () => {
            const [file] = input.files;
            input.value = '';
            if (!file) return;
            const route = parseRouteFile(await file.text());
            if (route.length < 2) return toast('No route found. Choose a GPX or Garmin FPL file.', { type: 'error' });
            use(matchFields(route));
        }
    });
    const use = async (route) => {
        await changeRoute(() => setRoute(structuredClone(route)));
        app.map.showPoints(route);
    };
    const render = async () => {
        const saved = (await app.storage.getAll('routes')).sort((a, b) => a.name.localeCompare(b.name));
        const { route } = app.flight;
        const hasRoute = route.length > 1;
        content.replaceChildren(...[
            saved.length > 0 && h('ul', { class: 'leg-list' }, saved.map(r => h('li', {},
                h('span', { class: 'grow' }, h('b', {}, r.name), h('small', { class: 'secondary-text' }, r.route.map(w => w.name).join(' – '))),
                button('Use', { onClick: () => use(r.route) }),
                button('Reverse', { onClick: () => use(r.route.toReversed()) }),
                button(`Delete ${r.name}`, {
                    className: 'quiet', iconName: 'trash', iconOnly: true, onClick: async () => {
                        if (!await confirmDialog({ title: 'Delete this route?', text: r.name, confirm: 'Delete', danger: true })) return;
                        await app.storage.remove('routes', r.id);
                        render();
                    }
                })))),
            !saved.length && h('p', { class: 'secondary-text' }, 'No saved routes yet.'),
            (hasRoute ? saved.length > 0 : saved.length > 1) && button('Compare routes', { onClick: () => openComparison(saved) }),
            hasRoute && h('div', { class: 'row' }, field('Save this route as', newName ?? getRouteName(app.flight), (v) => { newName = v; }),
                button('Save', {
                    onClick: async () => {
                        const name = (newName ?? getRouteName(app.flight)).trim() || getRouteName(app.flight);
                        const same = saved.find(r => r.name === name);
                        if (same && !await confirmDialog({ title: 'Replace the saved route?', text: `There is already a route with the name "${name}". To keep both, enter another name.`, confirm: 'Replace' })) return;
                        await app.storage.put('routes', { id: same?.id ?? `route-${Date.now()}`, name, route: structuredClone(app.flight.route) });
                        newName = null;
                        toast('Route saved');
                        render();
                    }
                })),
            h('div', { class: 'button-row' }, button('Import file', { onClick: () => input.click() }),
                hasRoute && [
                    button('GPX', { iconName: 'download', onClick: () => downloadFile(`${getRouteName(app.flight)}.gpx`, toGpx(app.flight.route, getRouteName(app.flight)), 'application/gpx+xml') }),
                    button('KML', { iconName: 'download', onClick: () => downloadFile(`${getRouteName(app.flight)}.kml`, toKml(getRouteName(app.flight), app.flight.route), 'application/vnd.google-earth.kml+xml') }),
                    button('Garmin FPL', { iconName: 'download', onClick: () => downloadFile(`${getRouteName(app.flight)}.fpl`, toFpl(app.flight.route, getRouteName(app.flight)), 'application/xml') }),
                    button('Share', { onClick: () => openShare(app.flight.route) })]),
            hasRoute && h('div', { class: 'button-row' }, h('a', { class: 'btn', href: toForeFlight(app.flight.route, getTopAltitude(app.flight)) }, 'Open in ForeFlight'),
                button('Send to Garmin Pilot', { onClick: () => sendToGarmin(app.flight.route, getRouteName(app.flight)) })),
            hasRoute && h('p', { class: 'small secondary-text' }, 'The other app has to be installed on this device. For Garmin Pilot, choose it in the share menu.'), input
        ].filter(Boolean));
    };
    card.append(h('summary', {}, 'Saved routes, import and share'), content);
    card.addEventListener('toggle', () => { if (card.open) render(); });
    return card;
}
