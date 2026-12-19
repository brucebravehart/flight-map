// Translations of the buttons, titles, fields and warnings. English is the original. A text without a translation
// stays English, so something is always shown. Longer explanations are not translated yet.

import { options } from './options.js';
import { TEXTS, PATTERNS } from './translations.js';

const COLUMN = { de: 1, fr: 2, it: 3 }[options.language];
const dictionary = new Map(COLUMN ? TEXTS.map(row => [row[0], row[COLUMN]]) : []);
const patterns = COLUMN ? PATTERNS.map(row => [row[0], row[COLUMN]]) : [];

export function t(text) {
    if (!COLUMN || typeof text !== 'string' || !text) return text;
    const exact = dictionary.get(text);
    if (exact) return exact;
    for (const [pattern, replacement] of patterns) {
        const match = text.match(pattern);
        // Parts of a sentence, like the name of a checklist or a list of warnings, are translated too
        if (match) return replacement.replace(/\$(\d)/g, (_, i) => translateParts(match[i] ?? ''));
    }
    return text;
}

const translateParts = (text) => {
    const whole = t(text);
    return whole === text && text.includes(', ') ? text.split(', ').map(t).join(', ') : whole;
};

// Texts that are written in the HTML files
export function translatePage(root = document.body) {
    if (!COLUMN || !root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const node = walker.currentNode;
        const text = node.data.trim();
        if (text && !['SCRIPT', 'STYLE'].includes(node.parentNode.tagName) && t(text) !== text) node.data = node.data.replace(text, t(text));
    }
    for (const name of ['aria-label', 'placeholder']) {
        root.querySelectorAll(`[${name}]`).forEach(element => element.setAttribute(name, t(element.getAttribute(name))));
    }
}
