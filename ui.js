// Small UI helpers shared by all pages: icons, short messages and confirmations

import { t, translatePage } from './translate.js';

const ICONS = {
    pilot: '<circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.500-6 8-6s8 2 8 6"/>',
    storage: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    layers: '<path d="M12 4 3 9l9 5 9-5-9-5zM3 14l9 5 9-5"/>',
    locate: '<circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    notes: '<path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h3"/>',
    back: '<path d="m15 5-7 7 7 7"/>',
    next: '<path d="m9 5 7 7-7 7"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
    chart: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    plan: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.500"/>',
    brief: '<path d="M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9.500a4.300 4.300 0 0 1-.5 8.500z"/>',
    check: '<path d="M6 4h12v17H6zM9 4V2.500h6V4M9 13l2.200 2.200L15.500 11"/>',
    plane: '<path d="M12 3c1 0 1.500 1.500 1.500 3v3.500L21 14v2l-7.500-2v4l2.500 1.800V21l-4-1-4 1v-1.200L10.500 18v-4L3 16v-2l7.500-4.500V6c0-1.500.5-3 1.500-3z"/>',
    log: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM9 9h6M9 13h6"/>',
    up: '<path d="m6 15 6-6 6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    units: '<path d="M3 8h18v8H3zM7 8v3M11 8v4M15 8v3M19 8v4"/>',
    splitBelow: '<path d="M3 5h18v14H3zM3 13h18M7 16h4M14 16h3"/>',
    split: '<path d="M3 5h18v14H3zM12 5v14M15 9h3M15 13h3"/>',
    north: '<path d="m12 3 5 17-5-3.500L7 20z"/>',
    sos: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.500v.1"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.4-1 .9-1 1.700M12 16.500v.1"/>',
    warning: '<path d="M12 4 2.500 20h19zM12 10v5M12 17.500v.1"/>'
};

// Resolves when the latest changes are on the screen. A page in the background doesn't draw, so it never waits long.
export const nextPaint = () => new Promise((resolve) => {
    setTimeout(resolve, 300);
    requestAnimationFrame(() => requestAnimationFrame(resolve));
});

export function icon(name) {
    const template = document.createElement('template');
    template.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
    return template.content.firstChild;
}

// Charts and aircraft can be opened from the map and from the settings, the way back leads to where the pilot was
if (new URLSearchParams(window.location.search).get('from') === 'settings') {
    const back = document.querySelector('.page-header .back');
    back.href = '../';
    back.textContent = 'Settings';
}
translatePage();
// <button data-icon="menu">Menu</button> gets its icon in front of the text
document.querySelectorAll('[data-icon]').forEach(element => element.prepend(icon(element.dataset.icon)));

/**
 * @param {string} label - Visible text, or the spoken name if iconOnly is set
 */
export function button(label, { className = '', iconName, iconOnly = false, onClick } = {}) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = `btn ${className}${iconOnly ? ' icon-only' : ''}`;
    if (iconName) element.append(icon(iconName));
    if (iconOnly) element.setAttribute('aria-label', t(label));
    else element.append(t(label));
    if (onClick) {
        element.addEventListener('click', (e) => {
            const result = onClick(e);
            if (typeof result?.finally !== 'function') return;
            // Looks different while it works, but only if that takes long enough to be noticed
            const timer = setTimeout(() => element.classList.add('busy'), 80);
            const finish = () => { clearTimeout(timer); element.classList.remove('busy'); };
            result.then(finish, finish);
        });
    }
    return element;
}

/**
 * Creates an element: h('p', { class: 'small' }, 'Text', otherElement). Text is never read as HTML.
 * Empty children (null, false) are skipped, lists are allowed.
 */
export function h(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
        if (value === undefined || value === null) continue;
        if (name === 'class') element.className = value;
        else if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
        else if (name in element && name !== 'list') element[name] = value;
        else element.setAttribute(name, value);
    }
    element.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false).map(t));
    return element;
}

/**
 * Reads a number the way people write it: 2.05, 2,05, 1'157 or 1.157,5
 * @returns {number|null} null for an empty text, NaN if it is no number
 */
export function parseNumber(text) {
    let value = text.replace(/[\s'’]/g, '').replace(/^[−–]/, '-');
    if (!value) return null;
    // With both signs, the last one is the decimal sign
    if (value.includes('.') && value.includes(',')) value = value.replaceAll(value.lastIndexOf(',') > value.lastIndexOf('.') ? '.' : ',', '');
    value = value.replace(',', '.');
    return /^-?(\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN;
}

/**
 * Shows a message below a labeled input, an empty one removes it
 */
export function setFieldError(label, message) {
    label.querySelector('.field-error')?.remove();
    const input = label.querySelector('input, select, textarea');
    input.removeAttribute('aria-invalid');
    if (message) {
        input.setAttribute('aria-invalid', 'true');
        label.append(h('small', { class: 'field-error error-text', role: 'alert' }, message));
    }
}

/**
 * Marks what is missing and goes there
 */
export function failField(label, message) {
    for (let e = label.closest('details'); e; e = e.parentElement.closest('details')) e.open = true;
    setFieldError(label, message);
    label.scrollIntoView({ block: 'center' });
    label.querySelector('input, select, textarea').focus({ preventScroll: true });
}

/**
 * Labeled input. onChange gets the value: a number or null for type "number", otherwise the text.
 * Numbers use a text input, because number inputs give no value at all for a comma in the wrong language.
 * isCode is for registrations and the like: capital letters without the shift key, no corrections.
 */
export function field(label, value, onChange, { type = 'text', unit, isCode = false, ...props } = {}) {
    const isNumber = type === 'number';
    const { min, max, step, ...others } = { min: 0, ...props };
    const readNumber = () => {
        const number = parseNumber(input.value);
        const message = Number.isNaN(number) ? 'This is not a number'
            : number === null ? ''
                : number < min ? `At least ${min}`
                    : number > max ? `At most ${max}`
                        : step === 1 && !Number.isInteger(number) ? 'Only whole numbers' : '';
        setFieldError(root, message);
        root.querySelector('.field-error')?.classList.add('unreadable');
        if (!message && number !== null) input.value = number; // Shows how it was understood
        onChange(message ? null : number);
    };
    const input = h('input', {
        type: isNumber ? 'text' : type, value: value ?? '', enterKeyHint: 'done',
        // The number pad of phones has no minus
        ...(isNumber ? { inputMode: min >= 0 ? 'decimal' : 'text', autocomplete: 'off', ...others } : props),
        onkeydown: (e) => { if (e.key === 'Enter') input.blur(); }, // Closes the keyboard on the screen
        oninput: () => { if (root.querySelector('.field-error')) setFieldError(root, ''); }, // Being corrected
        onchange: () => {
            if (isCode) input.value = input.value.trim().toUpperCase();
            if (isNumber) readNumber();
            else onChange(input.value);
        }
    });
    if (isCode) setCodeInput(input);
    const root = h('label', { class: 'field' }, h('span', {}, label, unit && ` (${unit})`), input);
    return root;
}

// The keyboard on the screen starts with capital letters, and the text always looks like them
export function setCodeInput(input) {
    input.classList.add('code');
    for (const [name, value] of Object.entries({ autocapitalize: 'characters', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false' })) {
        input.setAttribute(name, value);
    }
}

// options: [[value, text], ...]
export function selectField(label, value, options, onChange) {
    const select = h('select', { onchange: () => onChange(select.value) }, options.map(([v, text]) => h('option', { value: v }, text)));
    select.value = value ?? '';
    return h('label', { class: 'field' }, h('span', {}, label), select);
}

/**
 * @param {number|null} progress - Percent, null if nobody knows how long it takes
 * @returns {HTMLElement} with set(progress)
 */
export function createProgressBar(progress = null) {
    const bar = h('div', { class: 'progress-bar', role: 'progressbar', 'aria-label': 'Loading' }, h('span'));
    bar.set = (value) => {
        bar.classList.toggle('unknown', value == null);
        bar.firstChild.style.width = value == null ? '' : `${value}%`;
        if (value == null) bar.removeAttribute('aria-valuenow');
        else bar.setAttribute('aria-valuenow', value);
    };
    bar.set(progress);
    return bar;
}

export function downloadFile(name, text, type) {
    const link = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

/**
 * Shows a short message at the bottom of the screen
 * @param {{ type?: 'info'|'error', action?: { label: string, onClick: Function }, duration?: number }} options
 */
export function toast(message, { type = 'info', action, duration = type === 'error' ? 8000 : 4000 } = {}) {
    let container = document.querySelector('.toasts');
    if (!container) {
        container = document.createElement('div');
        container.className = 'toasts';
        container.setAttribute('aria-live', 'polite');
    }
    // An open dialog covers everything else
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (container.parentElement !== (dialog || document.body)) (dialog || document.body).append(container);
    dialog?.addEventListener('close', () => { if (container.parentElement === dialog) document.body.append(container); }, { once: true });
    const element = document.createElement('div');
    element.className = `toast ${type} ${action ? 'with-action' : ''}`;
    const text = document.createElement('span');
    text.textContent = t(message);
    element.append(text);
    const close = () => element.remove();
    element.addEventListener('click', close);
    if (action) {
        element.append(button(action.label, { className: 'quiet', onClick: () => { close(); action.onClick(); } }));
    }
    container.replaceChildren(element); // Only the latest message matters
    setTimeout(close, duration);
}

/**
 * @returns {Promise<boolean>} true if the user confirmed
 */
export function confirmDialog({ title, text, confirm, cancel = 'Cancel', danger = false }) {
    return new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'confirm';
        const heading = document.createElement('h2');
        heading.textContent = t(title);
        const paragraph = document.createElement('p');
        paragraph.textContent = t(text);
        const buttons = document.createElement('div');
        buttons.className = 'button-row';
        buttons.append(
            button(cancel, { onClick: () => dialog.close() }),
            button(confirm, { className: danger ? 'danger-fill' : 'primary', onClick: () => dialog.close('yes') })
        );
        dialog.append(heading, paragraph, buttons);
        dialog.addEventListener('close', () => {
            dialog.remove();
            resolve(dialog.returnValue === 'yes');
        });
        document.body.append(dialog);
        dialog.showModal();
    });
}

/**
 * Sets only what is different, e.g. update(element, { textContent: '12', hidden: false }). Writing the same
 * value again would still make the browser work.
 */
export function update(element, values) {
    for (const [name, value] of Object.entries(values)) {
        if (element[name] !== value) element[name] = value;
    }
}

// Pens report up to 240 positions per second, the screen shows 60 to 120. Only the latest one per frame counts.
export function perFrame(callback) {
    let latest = null;
    return (value) => {
        if (latest) {
            latest.value = value;
            return;
        }
        latest = { value };
        requestAnimationFrame(() => {
            const { value: newest } = latest;
            latest = null;
            callback(newest);
        });
    };
}

// On touch screens a tap on a button can leave the cursor in the input, which then never reports its value
document.addEventListener('click', (e) => {
    const input = document.activeElement;
    if (input?.matches('input, textarea') && e.target.closest?.('button, a, summary')) input.blur();
}, true);

// iOS only shows the pressed state of buttons if someone listens for touches
document.addEventListener('touchstart', () => { }, { passive: true });

export const chartTitle = (pdfName) => pdfName.replace(/\.pdf$/i, '');
// One PDF can have several charts: further pages, or several plans on one page
export const placementTitle = ({ pdf_name: name, page = 1, part, clip }) => [chartTitle(name), page > 1 && `– ${page}`, (page > 1 || clip) && part].filter(Boolean).join(' ');

// A card that finishes loading moves everything below it, sometimes while a finger is on the screen. The tap belongs to
// what was touched, not to what has moved there since.
const CONTROLS = 'button, a, summary, label, input, select, textarea';
let touched = null; // { control, text, x, y }
const getControl = (target) => target.closest?.('label') || target.closest?.(CONTROLS) || null;
window.addEventListener('pointerdown', (e) => {
    const control = e.pointerType === 'mouse' ? null : getControl(e.target);
    touched = e.pointerType === 'mouse' ? null : { control, text: control?.textContent, x: e.clientX, y: e.clientY };
}, { capture: true, passive: true });
window.addEventListener('click', (e) => {
    const start = touched;
    touched = null;
    const hit = getControl(e.target);
    if (!start || !e.isTrusted || hit === start.control || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 15) return;
    const { control, text } = start;
    if (control && !control.isConnected && hit?.textContent === text) return; // The same button, drawn again
    e.preventDefault();
    e.stopImmediatePropagation();
    if (control?.isConnected) control.click();
}, true);

// The way back for somebody who came here in the middle of something
const header = document.querySelector('.page-header');
const isFlying = localStorage.getItem('flighttrack_flying') === 'true';
if (header && (isFlying || sessionStorage.getItem('flighttrack_return'))) {
    header.after(h('a', { class: `btn return-bar ${isFlying ? 'danger-fill' : 'primary'}`, href: new URL('./', import.meta.url).href }, isFlying ? 'A flight is running. Back to the map' : 'Back to the flight'));
}
