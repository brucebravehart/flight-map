// Signature of the instructor for a flight, and endorsements like "Solo flight" or "Tailwheel".
// Record in the store "endorsements": { id, date, title, text, validUntil, instructor, licence, strokes }
// In the logbook: entry.signature = { instructor, licence, date, strokes, of: what was signed }

import { button, confirmDialog, failField, field, h, selectField, toast } from './../ui.js';
import { app } from './context.js';
import { createInkImage, InkPad } from './ink.js';

const TITLES = ['Solo flight', 'Solo cross-country flight', 'Familiarisation', 'Differences training', 'Tailwheel (TW)', 'Variable pitch propeller (VP)', 'Retractable gear (RU)', 'Turbocharged engine (T)', 'Electronic displays (EFIS)', 'Proficiency check', 'Other'];
const LAST_KEY = 'flighttrack_instructor'; // The same instructor signs many flights
const NOTE = 'Whether a signature on a screen counts depends on your authority and your school. Ask before you give up the paper.';
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Lets the instructor write on the screen
 * @param {{ title, text, children: elements above, check(): false if something is missing, it is marked then }} content
 * @returns {Promise<{ instructor, licence, strokes }|null>}
 */
function askSignature({ title, text, children = [], check = () => true }) {
    return new Promise((resolve) => {
        const last = JSON.parse(localStorage.getItem(LAST_KEY) || '{}');
        const signature = { instructor: last.instructor || '', licence: last.licence || '' };
        let result = null;
        const canvas = h('canvas', { class: 'ink signature', 'aria-label': 'Area for the signature' });
        const pad = new InkPad(canvas, { onChange: () => { undo.disabled = clear.disabled = !pad.strokes.length; }, onPen: () => { } });
        const undo = button('Undo', { onClick: () => pad.undo() });
        const clear = button('Clear', { onClick: () => pad.clear() });
        undo.disabled = clear.disabled = true;
        const save = () => {
            if (!check()) return;
            if (!signature.instructor) return failField(name, 'Enter the name of the instructor.');
            if (!pad.strokes.length) return toast('The signature is missing.', { type: 'error' });
            localStorage.setItem(LAST_KEY, JSON.stringify(signature));
            result = { ...signature, strokes: pad.strokes };
            dialog.close();
        };
        const name = field('Name of the instructor', signature.instructor, (v) => { signature.instructor = v.trim(); }, { autocapitalize: 'words', autocomplete: 'off' });
        const dialog = h('dialog', { class: 'confirm signing' }, h('h2', {}, title), text && h('p', {}, text),
            h('div', { class: 'stack' }, children,
                h('div', { class: 'fields' }, name,
                    field('Number of the certificate', signature.licence, (v) => { signature.licence = v.trim(); }, { isCode: true })),
                h('div', { class: 'field' }, h('span', {}, 'Signature, with the pencil or a finger'), canvas), h('div', { class: 'button-row' }, undo, clear), h('small', { class: 'secondary-text' }, NOTE)),
            h('div', { class: 'button-row' }, button('Cancel', { onClick: () => dialog.close() }), button('Sign', { className: 'primary', onClick: save })));
        dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
        document.body.append(dialog);
        dialog.showModal();
    });
}

// --- For a flight ---

const SIGNED = ['date', 'departure', 'departureTime', 'arrival', 'arrivalTime', 'minutes', 'nightMinutes', 'registration', 'type', 'engine', 'landingsDay', 'landingsNight', 'role', 'pic', 'remarks'];
const getSignedText = (entry) => JSON.stringify(SIGNED.map(key => entry[key] ?? null));

// A signature only counts for what the instructor has seen
export const isSignatureValid = (entry) => Boolean(entry.signature) && entry.signature.of === getSignedText(entry);

export const signEntry = (entry, { instructor, licence, strokes }, date = today()) => { entry.signature = { instructor, licence, strokes, date, of: getSignedText(entry) }; };

const describeSigner = ({ instructor, licence, date }) => [instructor, licence, date].filter(Boolean).join(', ');

export function createSignatureCard(entry, onChange = () => { }) {
    const card = h('div', { class: 'card' });
    const render = () => {
        const { signature } = entry;
        const sign = async () => {
            if (!entry.date || !entry.minutes) return toast('Enter the date and the times.', { type: 'error' });
            const result = await askSignature({ title: 'Signature of the instructor', text: `${entry.date}, ${entry.departure || '--'} – ${entry.arrival || '--'}, ${entry.registration || '--'}, ${Math.floor(entry.minutes / 60)}:${String(entry.minutes % 60).padStart(2, '0')}` });
            if (!result) return;
            signEntry(entry, result);
            onChange();
            render();
            toast('Signed. Tap Save to keep it.');
        };
        card.replaceChildren(h('h3', {}, 'Signature of the instructor'), ...(signature ? [
            createInkImage(signature.strokes), h('p', {}, describeSigner(signature)),
            isSignatureValid(entry) ? '' : h('p', { class: 'error-text', role: 'status' }, 'The entry was changed after the signature. It has to be signed again.'),
            h('div', { class: 'button-row' }, button('Sign again', { onClick: sign }), button('Remove signature', { className: 'danger', onClick: () => { delete entry.signature; onChange(); render(); } }))
        ] : [h('p', { class: 'secondary-text small' }, 'For training flights. Hand over the device once the entry is complete.'), button('Let the instructor sign', { iconName: 'notes', onClick: sign })]));
    };
    render();
    card.refresh = render;
    return card;
}

// --- Endorsements ---

const isExpired = ({ validUntil }) => Boolean(validUntil) && validUntil < today();

async function addEndorsement() {
    const record = { id: `endorsement-${Date.now()}`, date: today(), title: TITLES[0], text: '', validUntil: '' };
    const own = field('Title', '', (v) => { record.title = v.trim(); }, { maxLength: 80 });
    own.hidden = true;
    const date = field('Date', record.date, (v) => { record.date = v; }, { type: 'date' });
    const result = await askSignature({
        title: 'New endorsement',
        children: [
            selectField('For', TITLES[0], TITLES.map(name => [name, name]), (v) => { own.hidden = v !== 'Other'; record.title = v === 'Other' ? own.querySelector('input').value.trim() : v; }), own,
            field('Text', '', (v) => { record.text = v.trim(); }, { maxLength: 400, placeholder: 'Aircraft, airfields, conditions' }),
            h('div', { class: 'fields' }, date, field('Valid until, if limited', '', (v) => { record.validUntil = v; }, { type: 'date' }))
        ],
        check: () => {
            if (!record.title) failField(own, 'Enter a title.');
            else if (!record.date) failField(date, 'Enter the date.');
            return Boolean(record.title && record.date);
        }
    });
    if (!result) return false;
    await app.storage.put('endorsements', { ...record, ...result });
    return true;
}

export const getEndorsements = async () => (await app.storage.getAll('endorsements')).sort((a, b) => b.date.localeCompare(a.date));

export function createEndorsementsCard() {
    const card = h('details', { class: 'card' });
    const content = h('div', { class: 'stack' });
    const render = async () => {
        const list = await getEndorsements();
        content.replaceChildren(
            list.length ? h('ul', { class: 'plain-list' }, list.map(e => h('li', {},
                h('div', { class: 'row' }, h('span', { class: 'grow' }, h('b', {}, e.title)), button(`Delete ${e.title}`, {
                    className: 'quiet', iconName: 'trash', iconOnly: true, onClick: async () => {
                        if (!await confirmDialog({ title: 'Delete this endorsement?', text: `${e.title}, ${e.date}`, confirm: 'Delete', danger: true })) return;
                        await app.storage.remove('endorsements', e.id);
                        render();
                    }
                })),
                e.text && h('span', {}, e.text), e.validUntil && h('span', { class: isExpired(e) ? 'error-text' : 'secondary-text' }, `${isExpired(e) ? 'Expired on' : 'Valid until'} ${e.validUntil}`),
                createInkImage(e.strokes, 240), h('span', { class: 'secondary-text' }, describeSigner(e)))))
                : h('p', { class: 'secondary-text' }, 'No endorsements yet, for example for a solo flight or a tailwheel aircraft.'),
            button('Add endorsement', { iconName: 'plus', onClick: async () => { if (await addEndorsement()) { toast('Endorsement saved'); render(); } } }));
    };
    card.append(h('summary', {}, 'Endorsements'), content);
    card.addEventListener('toggle', () => { if (card.open) render().catch(err => console.error(err)); });
    return card;
}

/**
 * For the printed logbook
 */
export function createEndorsementsTable(list) {
    if (!list.length) return '';
    return [h('h1', {}, 'Endorsements'), h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Endorsement', 'Valid until', 'Instructor', 'Signature'].map(name => h('th', {}, name)))),
        h('tbody', {}, list.map(e => h('tr', {}, h('td', {}, e.date), h('td', {}, [e.title, e.text].filter(Boolean).join(': ')), h('td', {}, e.validUntil), h('td', {}, [e.instructor, e.licence].filter(Boolean).join(', ')), h('td', {}, createInkImage(e.strokes, 140, '#000'))))))];
}
