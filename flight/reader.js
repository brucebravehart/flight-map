// Reads documents on the whole screen or beside the map: charts with drawings of the pilot, licences, photos.
// With several documents, for example the folder of a flight, it leads from one to the next.

import { button, confirmDialog, createProgressBar, h, perFrame, toast, update } from './../ui.js';
import { t } from './../translate.js';
import { loadPdfJs } from './../pdf.js';
import { app, events } from './context.js';
import { COLORS, PageMarks } from './marks.js';

const MAX_PAGES = 20;
const NEAR = '60% 0px'; // Pages are drawn shortly before they are seen, each one costs time and memory
const MAX_ZOOM = 5;
const ZOOM_STEP = 1.5;
const TOOLS = [['read', 'Read'], ['pen', 'Pen'], ['marker', 'Highlighter'], ['eraser', 'Eraser']];

const tools = { name: 'read', color: 'red', allowsFinger: true };

/**
 * @param {Array} items - [{ name, group?, page?, getBlob(): Promise<Blob>, marksId? }], only those with a marksId can be drawn on
 * @returns {{ element: HTMLElement, close: Function }}
 */
export function createReader(items, index = 0, { onShow = () => { } } = {}) {
    let request = 0;
    let shown = null; // { pdf, observer, url, marks: Map of the pages, record }
    let history = []; // [{ page, strokes }] for undo
    tools.name = 'read';
    const pages = h('div', { class: 'reader-pages' });
    const alert = h('p', { class: 'gps-banner', hidden: true, role: 'status' });
    const bar = h('div', { class: 'reader-tools' });
    const navigation = h('div', { class: 'row reader-navigation' });
    const smaller = button('Smaller', { className: 'map-btn', iconName: 'minus', iconOnly: true, onClick: () => zoomBy(1 / ZOOM_STEP) });
    const larger = button('Larger', { className: 'map-btn', iconName: 'plus', iconOnly: true, onClick: () => zoomBy(ZOOM_STEP) });
    const element = h('div', { class: 'reader' }, alert, navigation, bar, pages, h('div', { class: 'reader-zoom' }, smaller, larger));

    // --- Zoom ---

    let zoom = 1;
    let pinch = null; // { distance, zoom } at the start

    // The point under the fingers stays where it is
    function setZoom(value, x = pages.clientWidth / 2, y = pages.clientHeight / 2) {
        const next = Math.min(MAX_ZOOM, Math.max(1, value));
        const ratio = next / zoom;
        const [left, top] = [(pages.scrollLeft + x) * ratio - x, (pages.scrollTop + y) * ratio - y];
        zoom = next;
        pages.style.setProperty('--zoom', zoom);
        pages.scrollTo(left, top);
        smaller.disabled = zoom <= 1;
        larger.disabled = zoom >= MAX_ZOOM;
    }
    const zoomBy = (factor) => setZoom(zoom * factor);
    const spread = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    pages.addEventListener('touchstart', (e) => { pinch = e.touches.length === 2 ? { distance: spread(e.touches), zoom } : null; }, { passive: true });
    const pinchSoon = perFrame((touches) => {
        if (!pinch) return;
        const box = pages.getBoundingClientRect();
        setZoom((pinch.zoom * spread(touches)) / pinch.distance, (touches[0].clientX + touches[1].clientX) / 2 - box.left, (touches[0].clientY + touches[1].clientY) / 2 - box.top);
    });
    pages.addEventListener('touchmove', (e) => {
        if (!pinch || e.touches.length !== 2) return;
        e.preventDefault();
        pinchSoon([...e.touches]);
    }, { passive: false });
    pages.addEventListener('touchend', () => { pinch = null; });

    const release = () => {
        shown?.observer?.disconnect();
        shown?.pdf?.destroy();
        if (shown?.url) URL.revokeObjectURL(shown.url);
        shown = null;
    };

    // --- Drawing ---

    const save = () => {
        const { record } = shown;
        for (const [page, marks] of shown.marks) record.pages[page] = marks.strokes;
        for (const page of Object.keys(record.pages)) if (!record.pages[page].length) delete record.pages[page];
        const isEmpty = !Object.keys(record.pages).length;
        (isEmpty ? app.storage.remove('chart_marks', record.id) : app.storage.put('chart_marks', record)).catch((err) => {
            console.error(err);
            toast('The drawing could not be stored. Check the free storage.', { type: 'error' });
        });
    };
    const undo = () => {
        const last = history.pop();
        shown.marks.get(last.page)?.setStrokes(last.strokes);
        save();
        renderTools();
    };
    const clear = async () => {
        if (!await confirmDialog({ title: 'Delete all drawings on this chart?', text: items[index].name, confirm: 'Delete', danger: true })) return;
        if (!shown?.record) return;
        history = [];
        shown.marks.forEach(marks => marks.setStrokes([]));
        shown.record.pages = {};
        save();
        renderTools();
    };
    const hasMarks = () => Boolean(shown?.record) && ([...shown.marks.values()].some(m => m.strokes.length) || Object.keys(shown.record.pages).some(p => !shown.marks.has(Number(p))));

    function renderTools() {
        const canDraw = Boolean(items[index]?.marksId && shown?.record);
        bar.hidden = !canDraw;
        element.classList.toggle('drawing', canDraw && tools.name !== 'read');
        element.classList.toggle('with-pen', !tools.allowsFinger);
        if (!canDraw) return;
        const isDrawing = ['pen', 'marker'].includes(tools.name);
        bar.replaceChildren(...[
            h('div', { class: 'segmented', role: 'group', 'aria-label': 'Tool' }, TOOLS.map(([id, name]) => h('button', {
                type: 'button', 'aria-pressed': String(id === tools.name), onclick: () => {
                    // The usual color of each tool, until another one is chosen
                    if (id === 'marker' && tools.name !== 'marker') tools.color = 'yellow';
                    else if (id === 'pen' && tools.color === 'yellow') tools.color = 'red';
                    tools.name = id;
                    renderTools();
                }
            }, name))),
            isDrawing && h('div', { class: 'reader-colors', role: 'group', 'aria-label': 'Color' }, COLORS.map(([id, color, name]) => {
                const element = h('button', { type: 'button', class: 'color-btn', 'aria-label': t(name), 'aria-pressed': String(id === tools.color), onclick: () => { tools.color = id; renderTools(); } }, h('i'));
                element.firstChild.style.background = color;
                return element;
            })),
            history.length > 0 && button('Undo', { onClick: undo }),
            tools.name === 'eraser' && hasMarks() && button('Delete all', { className: 'danger', onClick: clear })
        ].filter(Boolean));
    }

    // --- Pages ---

    async function show(next, { atPage } = {}) {
        const id = ++request;
        index = next;
        const item = items[index];
        release();
        history = [];
        setZoom(1);
        onShow(item, index);
        renderNavigation();
        renderTools();
        pages.replaceChildren(h('p', { class: 'secondary-text' }, 'Loading…'));
        try {
            const blob = await item.getBlob();
            if (id !== request) return;
            if (!blob) throw new Error('Not stored');
            const state = { marks: new Map(), record: null };
            if (blob.type.startsWith('image/')) {
                state.url = URL.createObjectURL(blob);
                shown = state;
                pages.replaceChildren(h('img', { src: state.url, alt: item.name }));
                return;
            }
            const [library, data, saved] = await Promise.all([loadPdfJs(), blob.arrayBuffer(), item.marksId ? app.storage.get('chart_marks', item.marksId) : null]);
            const pdf = await library.getDocument({ data }).promise;
            if (id !== request) return void pdf.destroy();
            state.pdf = pdf;
            if (item.marksId) state.record = saved || { id: item.marksId, pages: {} };
            shown = state;
            await layPages(state, id);
            if (id !== request) return;
            renderTools();
            const start = atPage ?? item.page ?? 1;
            if (start > 1) pages.querySelector(`[data-page="${start}"]`)?.scrollIntoView({ block: 'start' });
            else pages.scrollTop = 0;
        } catch (err) {
            if (id !== request) return;
            console.error(err);
            pages.replaceChildren(h('p', { class: 'error-text' }, 'The document could not be opened.'));
        }
    }

    // Empty pages with the right shape, filled when they come into view
    async function layPages(state, id) {
        const { pdf } = state;
        const count = Math.min(pdf.numPages, MAX_PAGES);
        const scale = count > 6 ? 1.6 : count > 3 ? 2 : 3;
        const sheets = await Promise.all(Array.from({ length: count }, (_, i) => pdf.getPage(i + 1)));
        if (id !== request) return;
        const elements = sheets.map((page, i) => {
            const { width, height } = page.getViewport({ scale: 1 });
            const sheet = h('div', { class: 'reader-page' });
            sheet.dataset.page = i + 1;
            sheet.style.aspectRatio = `${width} / ${height}`;
            return sheet;
        });
        pages.replaceChildren(...elements, ...(pdf.numPages > MAX_PAGES ? [h('p', { class: 'secondary-text' }, `Only the first ${MAX_PAGES} pages are shown.`)] : []));
        state.observer = new IntersectionObserver((entries) => {
            for (const { isIntersecting, target } of entries) {
                if (!isIntersecting) continue;
                state.observer.unobserve(target);
                drawPage(state, sheets[target.dataset.page - 1], target, scale).catch((err) => { if (state === shown) console.error(err); });
            }
        }, { root: pages, rootMargin: NEAR });
        elements.forEach(sheet => state.observer.observe(sheet));
    }

    async function drawPage(state, page, sheet, scale) {
        const viewport = page.getViewport({ scale });
        const canvas = h('canvas', { width: Math.round(viewport.width), height: Math.round(viewport.height) });
        const loading = h('div', { class: 'reader-loading', role: 'status' }, 'Drawing the chart…', createProgressBar());
        sheet.append(canvas, loading);
        const number = Number(sheet.dataset.page);
        if (state.record) {
            const overlay = h('canvas', { class: 'marks', width: 1, height: 1 });
            sheet.append(overlay);
            state.marks.set(number, new PageMarks(overlay, state.record.pages[number] || [], tools, {
                onPen: renderTools,
                onChange: (before) => {
                    if (state !== shown) return;
                    history.push({ page: number, strokes: before });
                    if (history.length > 50) history.shift();
                    save();
                    renderTools();
                }
            }));
        }
        try {
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        } finally {
            loading.remove();
        }
    }

    // --- From one document to the next ---

    function renderNavigation() {
        navigation.hidden = items.length < 2;
        if (items.length < 2) return;
        const step = (offset, label, iconName) => {
            const element = button(label, { iconName, iconOnly: true, onClick: () => show(index + offset) });
            element.disabled = !items[index + offset];
            return element;
        };
        const select = h('select', { 'aria-label': t('Chart'), onchange: () => show(Number(select.value)) });
        const groups = [...new Set(items.map(i => i.group || ''))];
        for (const group of groups) {
            const options = items.map((item, i) => [item, i]).filter(([item]) => (item.group || '') === group).map(([item, i]) => h('option', { value: i }, item.name));
            select.append(...(group ? [h('optgroup', { label: group }, options)] : options));
        }
        select.value = index;
        navigation.replaceChildren(step(-1, 'Previous chart', 'back'), select, h('span', { class: 'secondary-text' }, `${index + 1}/${items.length}`), step(1, 'Next chart', 'next'));
    }

    // Warnings in flight would be hidden behind the document
    const showAlert = () => {
        update(alert, { hidden: !app.alert, className: `gps-banner ${app.alert?.isSerious ? 'failure' : ''}` });
        if (app.alert) update(alert, { textContent: app.alert.text });
    };
    events.addEventListener('alert', showAlert);
    showAlert();
    show(Math.max(0, Math.min(index, items.length - 1)));
    return {
        element,
        close: () => {
            request++;
            release();
            events.removeEventListener('alert', showAlert);
        }
    };
}

/**
 * On the whole screen
 */
export function openReader(items, index = 0) {
    const title = h('h2', { class: 'grow' });
    const reader = createReader(items, index, { onShow: ({ name }) => { title.textContent = name; } });
    const dialog = h('dialog', { class: 'document-viewer reading' }, h('div', { class: 'row' }, title,
        button('Close', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => dialog.close() })), reader.element);
    dialog.addEventListener('close', () => { reader.close(); dialog.remove(); });
    document.body.append(dialog);
    dialog.showModal();
}

export const openDocument = ({ name, blob }) => openReader([{ name, getBlob: async () => blob }]);

/**
 * A PDF of the charts, with the drawings
 */
export const toItem = (pdfName, name, more = {}) => ({
    name, marksId: pdfName, ...more, getBlob: async () => {
        const blob = await app.storage.getPDF(pdfName);
        return blob && (blob.type ? blob : new Blob([blob], { type: 'application/pdf' }));
    }
});

// All pages of a chart, without the map
export const openChartPages = ({ title, config }) => openReader([toItem(config.pdf_name, title, { page: config.page || 1 })]);
