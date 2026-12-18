// Small UI helpers shared by all pages: icons, short messages and confirmations

const ICONS = {
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    layers: '<path d="M12 4 3 9l9 5 9-5-9-5zM3 14l9 5 9-5"/>',
    locate: '<circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    notes: '<path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h3"/>',
    back: '<path d="m15 5-7 7 7 7"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
    chart: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'
};

export function icon(name) {
    const template = document.createElement('template');
    template.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
    return template.content.firstChild;
}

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
    if (iconOnly) element.setAttribute('aria-label', label);
    else element.append(label);
    if (onClick) element.addEventListener('click', onClick);
    return element;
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
        document.body.append(container);
    }
    const element = document.createElement('div');
    element.className = `toast ${type}`;
    const text = document.createElement('span');
    text.textContent = message;
    element.append(text);
    const close = () => element.remove();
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
        heading.textContent = title;
        const paragraph = document.createElement('p');
        paragraph.textContent = text;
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

// The map credits start open and would cover buttons on phones. They stay available behind the (i).
export function collapseMapCredits(map) {
    if (window.innerWidth > 600) return;
    const credits = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
    credits?.classList.remove('maplibregl-compact-show');
    credits?.removeAttribute('open');
}

export const chartTitle = (pdfName) => pdfName.replace(/\.pdf$/i, '');
