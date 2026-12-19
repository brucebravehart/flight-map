// Who is flying, and the limits this pilot has set

import { getPilot, savePilot } from './../../flight/context.js';
import { options, setOptions } from './../../options.js';
import { field, h } from './../../ui.js';
import { unitField } from './../../units.js';

const $ = (id) => document.getElementById(id);

renderPilot();
renderMinimums();

function renderPilot() {
    const pilot = getPilot();
    const entry = (label, key, options) => field(label, pilot[key], (v) => { pilot[key] = v; savePilot(pilot); }, options);
    $('pilot').append(h('div', { class: 'fields' },
        h('div', { class: 'wide' }, entry('Name', 'name', { autocomplete: 'off', autocapitalize: 'words' })),
        entry('Class rating valid until', 'ratingValid', { type: 'date' }),
        entry('Medical valid until', 'medicalValid', { type: 'date' })));
}

function renderMinimums() {
    const { minimums } = options;
    const set = (key, factor = 1) => (v) => setOptions({ minimums: { ...options.minimums, [key]: v === null ? null : v * factor } });
    $('minimums').replaceChildren(
        h('p', { class: 'secondary-text' }, 'Your own limits, stricter than the law. If the weather is worse, you have to accept it on purpose before the flight. Leave empty what you don\'t need.'),
        h('div', { class: 'fields' },
            unitField('Wind', 'speed', minimums.wind, set('wind')), unitField('Gusts', 'speed', minimums.gust, set('gust')), unitField('Crosswind', 'speed', minimums.crosswind, set('crosswind')),
            unitField('Ceiling', 'altitude', minimums.ceiling, set('ceiling')), field('Visibility', minimums.visibility === null ? null : minimums.visibility / 1000, set('visibility', 1000), { type: 'number', unit: 'km' })));
}
