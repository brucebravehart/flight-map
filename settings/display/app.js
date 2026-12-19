// Language, colors, voice and units

import { speak, unlockSound } from './../../flight/speech.js';
import { options, setOptions } from './../../options.js';
import { button, h, selectField, toast } from './../../ui.js';
import { createUnitsForm } from './../../units.js';

const $ = (id) => document.getElementById(id);
const toggle = (label, key) => h('label', { class: 'check-line' },
    h('input', { type: 'checkbox', class: 'switch', checked: options[key], onchange: e => setOptions({ [key]: e.target.checked }) }), h('span', {}, label));

$('display').append(
    selectField('Language', options.language, [['en', 'English'], ['de', 'Deutsch'], ['fr', 'Français'], ['it', 'Italiano']], (v) => { setOptions({ language: v }); location.reload(); }),
    h('p', { class: 'secondary-text small' }, 'Buttons, titles, fields and warnings are translated. Longer explanations are still in English.'),
    toggle('Night colors', 'night'), toggle('Simple mode', 'simple'),
    h('p', { class: 'secondary-text small' }, 'Simple mode shows fewer and larger controls in flight.'));

$('voice').append(
    toggle('Spoken warnings', 'voice'),
    button('Try the voice', { onClick: tryVoice }),
    h('p', { class: 'secondary-text small' }, 'The voice works with headsets over Bluetooth, and only while the app is visible.'));

$('units').append(createUnitsForm());

function tryVoice() {
    unlockSound();
    if (!options.voice) return toast('Switch on the spoken warnings first.');
    speak('Voice is on');
}
