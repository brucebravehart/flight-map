// Reads the numbers of a weighing report from a photo. The text recognition runs on this device, the photo isn't sent
// anywhere. Only the program for it is downloaded, the first time it is used.

import { shrinkImage } from './../../pdf.js';
import { button, createProgressBar, h, toast } from './../../ui.js';
import { format } from './../../units.js';

const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

let library = null;
function loadLibrary() {
    library ??= new Promise((resolve, reject) => {
        const script = h('script', { src: TESSERACT, crossOrigin: 'anonymous', onload: () => resolve(window.Tesseract), onerror: () => { library = null; reject(new Error('Tesseract could not be loaded')); } });
        document.head.append(script);
    });
    return library;
}

const VALUES = [
    { key: 'emptyMass', quantity: 'mass', label: 'Empty mass', words: /(empty|leer|vide|vuoto|basic).{0,24}(mass|weight|gewicht|masse|masses|peso)|leermasse|leergewicht/i, units: { kg: 1, lb: 0.453592, lbs: 0.453592 }, range: [150, 5000] },
    { key: 'emptyArm', quantity: 'arm', label: 'Arm of the empty aircraft', words: /\b(arm|hebelarm|schwerpunkt|c\.?g\.?|centre|center|centrage|bras)\b/i, units: { m: 1, cm: 0.01, mm: 0.001, in: 0.0254 }, range: [-5, 10] },
    { key: 'mtom', quantity: 'mass', label: 'Maximum take-off mass', words: /(max|höchst|maxi).{0,20}(take.?off|start|abflug|décollage|decollo)|\bmto[mw]\b/i, units: { kg: 1, lb: 0.453592, lbs: 0.453592 }, range: [200, 5700] }
];

/**
 * @returns {Array} [{ key, label, quantity, value, line }] in kg and m. Only numbers with a unit, next to the right words.
 */
export function findValues(text) {
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    return VALUES.flatMap(({ key, label, quantity, words, units, range }) => {
        const pattern = new RegExp(`(-?\\d[\\d'’ ]*(?:[.,]\\d+)?)\\s*(${Object.keys(units).sort((a, b) => b.length - a.length).join('|')})\\b`, 'gi');
        for (const line of lines.filter(l => words.test(l))) {
            for (const [, number, unit] of line.matchAll(pattern)) {
                const value = parseFloat(number.replace(/['’ ]/g, '').replace(',', '.')) * units[unit.toLowerCase()];
                if (value >= range[0] && value <= range[1]) return [{ key, label, quantity, value: Math.round(value * 10000) / 10000, line }];
            }
        }
        return [];
    });
}

/**
 * @param {Function} onUse - (key, value) when the pilot accepts a number
 */
export function createScanner(onUse) {
    const result = h('div');
    const bar = createProgressBar();
    bar.hidden = true;
    const input = h('input', {
        type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
            const [file] = input.files;
            input.value = '';
            if (!file) return;
            bar.hidden = false;
            start.disabled = true;
            result.replaceChildren();
            try {
                const [{ blob }, Tesseract] = await Promise.all([shrinkImage(file, 2600, 0.95), loadLibrary()]);
                const worker = await Tesseract.createWorker(['eng', 'deu'], 1, { logger: m => { if (m.status === 'recognizing text') bar.set(Math.round(m.progress * 100)); } });
                try {
                    const { data } = await worker.recognize(blob);
                    show(findValues(data.text), data.text);
                } finally {
                    worker.terminate();
                }
            } catch (err) {
                console.error(err);
                toast('The photo could not be read. The first time this needs a connection.', { type: 'error' });
            }
            bar.hidden = true;
            start.disabled = false;
        }
    });
    const start = button('Read a photo of the report', { iconName: 'chart', onClick: () => input.click() });
    const show = (values, text) => result.replaceChildren(
        ...(values.length ? values.map((v) => {
            const use = button('Use', { onClick: () => { onUse(v.key, v.value); use.disabled = true; } });
            return h('div', { class: 'row scan-row' }, h('span', { class: 'grow' }, h('b', {}, `${v.label}: ${format(v.quantity, v.value)}`), h('br'), h('small', { class: 'secondary-text' }, v.line)), use);
        }) : [h('p', { class: 'secondary-text' }, 'No numbers with a unit were recognized. Enter them by hand.')]),
        h('details', {}, h('summary', {}, 'Recognized text'), h('pre', { style: 'white-space: pre-wrap' }, text)),
        h('p', { class: 'error-text' }, 'Compare every number with the report. One wrong digit changes the balance.'));
    return h('div', { class: 'scanner' }, start, input, bar, result);
}
