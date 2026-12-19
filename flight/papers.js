// Documents of pilot and aircraft, saved passengers and their briefing, photos of a flight

import { button, confirmDialog, field, h, selectField, toast } from './../ui.js';
import { loadPdfJs, shrinkImage } from './../pdf.js';
import { app, emit, getAircraft, updateFlight } from './context.js';
import { formatClock } from './nav.js';
import { format, unitField } from './../units.js';

const showError = (err) => { console.error(err); toast('This file could not be stored. Check the free storage and try again.', { type: 'error' }); };

// --- Viewer ---

export async function openDocument({ name, blob }) {
    const pages = h('div', { class: 'document-pages' }, h('p', { class: 'secondary-text' }, 'Loading…'));
    const dialog = h('dialog', { class: 'document-viewer' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, name), button('Close', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => dialog.close() })), pages);
    const urls = [];
    dialog.addEventListener('close', () => { dialog.remove(); urls.forEach(u => URL.revokeObjectURL(u)); });
    document.body.append(dialog);
    dialog.showModal();
    try {
        if (blob.type !== 'application/pdf') {
            urls.push(URL.createObjectURL(blob));
            pages.replaceChildren(h('img', { src: urls[0], alt: name }));
            return;
        }
        const pdf = await (await loadPdfJs()).getDocument({ data: await blob.arrayBuffer() }).promise;
        pages.replaceChildren();
        for (let n = 1; n <= Math.min(pdf.numPages, 20) && dialog.open; n++) {
            const page = await pdf.getPage(n);
            const viewport = page.getViewport({ scale: 1.6 });
            const canvas = h('canvas', { width: viewport.width, height: viewport.height });
            pages.append(canvas);
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        }
        if (pdf.numPages > 20) pages.append(h('p', { class: 'secondary-text' }, 'Only the first 20 pages are shown.'));
        pdf.destroy();
    } catch (err) {
        console.error(err);
        pages.replaceChildren(h('p', { class: 'error-text' }, 'The document could not be opened.'));
    }
}

// All pages of a chart, on the whole screen without the map
export async function openChartPages(chart) {
    const blob = await app.storage.getPDF(chart.config.pdf_name).catch(() => null);
    if (!blob) return toast('The PDF is not stored on this device', { type: 'error' });
    return openDocument({ name: chart.title, blob: blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' }) });
}

// --- Documents: { id, owner: 'pilot'|aircraft id, name, blob, added } ---

export function createPapersCard() {
    const card = h('div', { class: 'card' });
    const aircraft = getAircraft();
    let owner = 'pilot';
    const input = h('input', {
        type: 'file', accept: 'image/*,application/pdf', hidden: true, onchange: async () => {
            const [file] = input.files;
            input.value = '';
            if (!file) return;
            try {
                const isPdf = file.type === 'application/pdf';
                const blob = isPdf ? file : (await shrinkImage(file, 2000)).blob;
                await app.storage.put('papers', { id: `paper-${Date.now()}`, owner, name: file.name.replace(/\.\w+$/, '').slice(0, 60) || 'Document', blob, added: new Date().toISOString() });
                await render();
            } catch (err) {
                showError(err);
            }
        }
    });
    const add = (who) => { owner = who; input.click(); };
    const render = async () => {
        const all = await app.storage.getAll('papers');
        const list = (who, title) => [h('h4', {}, title), h('ul', { class: 'leg-list' }, all.filter(p => p.owner === who).map(p => h('li', {},
            h('span', { class: 'grow' }, h('b', {}, p.name), h('small', { class: 'secondary-text' }, `Added ${p.added.slice(0, 10)}`)),
            button('Open', { onClick: () => openDocument(p) }),
            button(`Delete ${p.name}`, {
                className: 'quiet', iconName: 'trash', iconOnly: true, onClick: async () => {
                    if (!await confirmDialog({ title: 'Delete this document?', text: p.name, confirm: 'Delete', danger: true })) return;
                    await app.storage.remove('papers', p.id);
                    render();
                }
            })))), button('Add photo or PDF', { iconName: 'plus', onClick: () => add(who) })];
        card.replaceChildren(h('h3', {}, 'Documents'), ...list('pilot', 'Pilot'), ...(aircraft ? list(aircraft.id, aircraft.registration) : []), input,
            h('p', { class: 'small secondary-text' }, 'Licence, medical, insurance, registration. They open without a connection. Whether a copy is enough depends on the country, and they are not part of the backup.'));
    };
    render().catch(err => console.error(err));
    return card;
}

// --- Passengers: { id, name, mass } ---

export function createPassengersCard(signal) {
    const card = h('div', { class: 'card' });
    const person = { name: '', mass: null };
    const render = async () => {
        const passengers = (await app.storage.getAll('passengers')).sort((a, b) => a.name.localeCompare(b.name));
        if (signal.aborted) return;
        const { flight } = app;
        const stations = getAircraft()?.stations || [];
        const seat = (p) => async (index) => {
            if (index === '') return;
            const i = Number(index);
            // Two people share the seats of one station
            await updateFlight({ loads: { ...flight.loads, [i]: (flight.loads[i] || 0) + p.mass }, persons: flight.persons + (p.isPilot ? 0 : 1) });
            toast(`${p.name} added to ${stations[i].name}`);
            emit('loads');
        };
        card.replaceChildren(h('h3', {}, 'People'), h('ul', { class: 'leg-list' }, passengers.map(p => h('li', {},
            h('span', { class: 'grow' }, h('b', {}, p.name), h('small', { class: 'secondary-text' }, format('mass', p.mass))),
            stations.length > 0 && selectField('Put on', '', [['', 'Seat…'], ...stations.map((s, i) => [String(i), s.name])], seat(p)),
            button(`Delete ${p.name}`, { className: 'quiet', iconName: 'trash', iconOnly: true, onClick: async () => { await app.storage.remove('passengers', p.id); render(); } })))),
        h('details', {}, h('summary', {}, 'Save a person'), h('div', { class: 'fields' },
            field('Name', person.name, (v) => { person.name = v.trim(); }, { autocapitalize: 'words' }), unitField('Mass with clothes', 'mass', person.mass, (v) => { person.mass = v; })),
        button('Save', {
            onClick: async () => {
                if (!person.name || !person.mass) return toast('Enter the name and the mass.', { type: 'error' });
                await app.storage.put('passengers', { id: `person-${Date.now()}`, ...person });
                Object.assign(person, { name: '', mass: null });
                render();
            }
        })),
        button('Show the passenger briefing', { onClick: showBriefing }));
    };
    render().catch(err => console.error(err));
    return card;
}

const BRIEFING = [
    ['Belts', 'Keep them closed during the whole flight. Try out how they open.'],
    ['Doors', 'Never open them in flight or while the propeller turns. Try out how they open in an emergency.'],
    ['Talking', 'Please be quiet when the radio is in use, and during take-off and landing.'],
    ['Controls', 'Keep hands, feet and bags away from the controls and pedals.'],
    ['Emergency landing', 'Belt tight, loose things away, head down. Leave the aircraft to the rear, away from the propeller.'],
    ['Equipment', 'Fire extinguisher, first aid kit and emergency transmitter: look where they are.'],
    ['Not feeling well?', 'Say so early. There is a bag.'],
    ['You can help', 'Tell the pilot about every other aircraft you see.']
];

function showBriefing() {
    const dialog = h('dialog', { class: 'document-viewer' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Welcome on board'), button('Close', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => dialog.close() })),
        h('div', { class: 'briefing-card' }, BRIEFING.map(([title, text]) => h('div', {}, h('b', {}, title), h('p', {}, text)))));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
}

// --- Photos: { id: "flight#time", time (ms), blob } ---

/**
 * Time of a photo from its EXIF data
 * @returns {number|null} ms. Cameras only store the local time, without an offset the one of this device is used.
 */
export function readPhotoTime(buffer) {
    const view = new DataView(buffer);
    if (view.byteLength < 12 || view.getUint16(0) !== 0xffd8) return null;
    let at = 2;
    while (at + 4 < view.byteLength && view.getUint16(at) !== 0xffe1) {
        if (view.getUint8(at) !== 0xff) return null;
        at += 2 + view.getUint16(at + 2);
    }
    const tiff = at + 10;
    if (tiff + 8 > view.byteLength || view.getUint32(at + 4) !== 0x45786966) return null;
    const isLittle = view.getUint16(tiff) === 0x4949;
    const u16 = (o) => view.getUint16(o, isLittle);
    const u32 = (o) => view.getUint32(o, isLittle);
    const read = (directory) => {
        const tags = new Map();
        for (let i = 0; i < u16(directory); i++) {
            const entry = directory + 2 + i * 12;
            tags.set(u16(entry), { count: u32(entry + 4), value: u32(entry + 8), at: entry + 8 });
        }
        return tags;
    };
    const text = (tag) => tag && new TextDecoder().decode(new Uint8Array(buffer, tag.count > 4 ? tiff + tag.value : tag.at, tag.count)).replace(/\0.*$/, '');
    try {
        const exif = read(tiff + u32(tiff + 4)).get(0x8769);
        if (!exif) return null;
        const tags = read(tiff + exif.value);
        const match = text(tags.get(0x9003))?.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
        if (!match) return null;
        const [, y, mo, d, hour, min, s] = match;
        const offset = text(tags.get(0x9011))?.trim();
        const time = /^[+-]\d{2}:\d{2}$/.test(offset || '') ? Date.parse(`${y}-${mo}-${d}T${hour}:${min}:${s}${offset}`) : new Date(y, mo - 1, d, hour, min, s).getTime();
        return Number.isFinite(time) ? time : null;
    } catch {
        return null; // Damaged data
    }
}

/**
 * Photos of the flight, placed on the track by their time
 * @param {Function} select - Shows a time of the replay, gets ms
 */
export function createPhotosCard(flight, points, select, signal) {
    const card = h('div', { class: 'card' });
    let urls = [];
    const free = () => { urls.forEach(u => URL.revokeObjectURL(u)); urls = []; };
    signal.addEventListener('abort', () => { free(); app.map.setPhotos([]); });
    const input = h('input', {
        type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: async () => {
            const files = [...input.files];
            input.value = '';
            let failed = 0;
            for (const file of files) {
                try {
                    const time = readPhotoTime(await file.slice(0, 262144).arrayBuffer()) ?? file.lastModified;
                    const { blob } = await shrinkImage(file, 1600, 0.8);
                    await app.storage.put('photos', { id: `${flight.id}#${time}-${file.size}`, time, blob });
                } catch (err) {
                    console.error(err);
                    failed++;
                }
            }
            if (failed) toast(`${failed} photo${failed === 1 ? '' : 's'} could not be read.`, { type: 'error' });
            render();
        }
    });
    const locate = (time) => {
        if (!points.length || time < points[0][0] - 60000 || time > points.at(-1)[0] + 60000) return null;
        const p = points.reduce((a, b) => (Math.abs(b[0] - time) < Math.abs(a[0] - time) ? b : a));
        return { lng: p[1], lat: p[2] };
    };
    const render = async () => {
        const photos = (await app.storage.getByPrefix('photos', `${flight.id}#`)).sort((a, b) => a.time - b.time);
        if (signal.aborted) return;
        free();
        const items = photos.map((p) => {
            const url = URL.createObjectURL(p.blob);
            urls.push(url);
            return { ...p, url, position: locate(p.time) };
        });
        app.map.setPhotos(items.filter(i => i.position).map(i => i.position));
        card.replaceChildren(h('h3', {}, 'Photos'), h('div', { class: 'photo-grid' }, items.map(i => h('figure', {},
            h('button', { type: 'button', 'aria-label': `Photo of ${formatClock(i.time)} UTC`, onclick: () => { if (i.position) select(i.time); openDocument({ name: `${formatClock(i.time)} UTC`, blob: i.blob }); } }, h('img', { src: i.url, alt: '' })),
            h('figcaption', {}, i.position ? `${formatClock(i.time)} UTC` : 'Not during the flight'),
            button('Delete photo', { className: 'quiet', iconName: 'trash', iconOnly: true, onClick: async () => { await app.storage.remove('photos', i.id); render(); } })))),
        h('div', { class: 'button-row' }, button('Add photos', { iconName: 'plus', onClick: () => input.click() })), input,
        h('p', { class: 'small secondary-text' }, 'Placed on the track by the time they were taken. Smaller copies are stored, not part of the backup.'));
    };
    render().catch(err => console.error(err));
    return card;
}
