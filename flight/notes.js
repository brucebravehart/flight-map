// Notes panel: typed and handwritten notes of the current flight

import { toast, update } from './../ui.js';
import { InkPad } from './ink.js';

const TEXT_KEY = 'flighttrack_notes';
const MODE_KEY = 'flighttrack_notes_mode';
const INK_ID = 'notes'; // Record in the store "ink" until the flight ends
const SAVE_DELAY = 1000; // ms after the last line, while writing the pen comes first

const $ = (id) => document.getElementById(id);
let storage = null;
let pad = null;
let mode = localStorage.getItem(MODE_KEY) || 'type';
let timer = null;

/**
 * @param {Function} onShow - Called before the panel opens
 * @param {Function} onResize - Called after it opened or closed
 */
export function setupNotes(onShow, onResize) {
    const text = $('notes');
    pad = new InkPad($('ink'), {
        onChange: () => {
            clearTimeout(timer);
            timer = setTimeout(saveInk, SAVE_DELAY);
            render();
        },
        onPen: render
    });
    const show = (visible) => {
        if (visible) onShow();
        $('notes-panel').hidden = !visible;
        $('btn-notes').setAttribute('aria-expanded', visible);
        onResize();
    };
    text.value = localStorage.getItem(TEXT_KEY) || '';
    text.addEventListener('input', saveText);
    $('btn-notes').addEventListener('click', (e) => {
        if (e.pointerType === 'pen') setMode('write');
        show($('notes-panel').hidden);
    });
    $('btn-notes-close').addEventListener('click', () => show(false));
    $('btn-notes-clear').addEventListener('click', clear);
    for (const name of ['type', 'write']) $(`notes-${name}`).addEventListener('click', () => setMode(name));
    $('btn-ink-undo').addEventListener('click', () => pad.undo());
    $('btn-ink-erase').addEventListener('click', () => { pad.isErasing = !pad.isErasing; render(); });
    $('btn-ink-finger').addEventListener('click', () => { pad.allowsFinger = !pad.allowsFinger; render(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && timer) saveInk(); });
    render();
}

export async function loadInk(storageManager) {
    storage = storageManager;
    const saved = await storage.get('ink', INK_ID);
    // Someone may already have started to write
    if (saved && !pad.strokes.length) pad.setStrokes(saved.strokes);
    render();
}

/**
 * Moves the notes to the flight that has just ended
 * @returns {Promise<string>} The typed notes
 */
export async function finishNotes(flightId) {
    clearTimeout(timer);
    timer = null;
    const text = $('notes').value;
    if (pad.strokes.length) await storage.put('ink', { id: flightId, strokes: pad.strokes });
    await storage.remove('ink', INK_ID);
    pad.setStrokes([]);
    $('notes').value = '';
    saveText();
    return text;
}

function setMode(name) {
    mode = name;
    localStorage.setItem(MODE_KEY, name);
    render();
}

function render() {
    const isWriting = mode === 'write';
    for (const name of ['type', 'write']) $(`notes-${name}`).setAttribute('aria-pressed', mode === name);
    update($('notes'), { hidden: isWriting });
    update($('ink-area'), { hidden: !isWriting });
    $('btn-ink-erase').setAttribute('aria-pressed', pad.isErasing);
    $('btn-ink-finger').setAttribute('aria-pressed', pad.allowsFinger);
    update($('btn-ink-undo'), { disabled: !pad.history.length });
    update($('btn-notes-clear'), { disabled: isWriting ? !pad.strokes.length : !$('notes').value });
}

function saveText() {
    const { value } = $('notes');
    try {
        localStorage.setItem(TEXT_KEY, value);
        update($('notes-saved'), { textContent: value ? 'Saved' : '' });
    } catch {
        update($('notes-saved'), { textContent: 'Not saved, storage is full' });
    }
    render();
}

async function saveInk() {
    clearTimeout(timer);
    timer = null;
    try {
        await storage.put('ink', { id: INK_ID, strokes: pad.strokes });
        update($('notes-saved'), { textContent: pad.strokes.length ? 'Saved' : '' });
    } catch (err) {
        console.error(err);
        update($('notes-saved'), { textContent: 'Not saved, storage is full' });
    }
}

function clear() {
    let onClick;
    if (mode === 'write') {
        pad.clear();
        onClick = () => pad.undo();
    } else {
        const old = $('notes').value;
        $('notes').value = '';
        saveText();
        onClick = () => { $('notes').value = old + $('notes').value; saveText(); };
    }
    toast('Notes cleared', { duration: 6000, action: { label: 'Undo', onClick } });
}
