// What was tapped on the map, and what can be done with it

import { button, h } from './../ui.js';
import { findAirspacesAt, formatLimits } from './airspaces.js';
import { createFieldDetails } from './brief.js';
import { addToRoute, app, toWaypoint, updateFlight } from './context.js';
import { flyDirect } from './fly.js';
import { bearing, distance, formatDirection, formatIcaoPosition } from './nav.js';
import { getElevation } from './terrain.js';
import { format } from './../units.js';

const card = document.getElementById('map-card');

export function closeMapCard() {
    card.hidden = true;
    app.map.setSelection(null);
}

/**
 * @param {string|null} fieldId - Airfield at this position
 */
export async function openMapCard({ lng, lat }, fieldId) {
    const airfield = fieldId && app.fields.all.find(f => f.id === fieldId);
    const position = airfield || { lng, lat };
    const waypoint = airfield ? toWaypoint(airfield) : { name: formatIcaoPosition(position), lng, lat };
    // The route is changed in Plan or in flight
    const isFlying = Boolean(app.active) && app.flight === app.active;
    const isPlanning = app.flight && app.stage === 'plan';
    const ground = h('span', {}, '');
    const spaces = findAirspacesAt(app.airspaces, position);
    const from = app.gps?.fix;
    const act = (action) => () => { closeMapCard(); action(); };

    const add = (isFlying || isPlanning) && button('Add to route', { className: isFlying ? '' : 'primary', iconName: 'plus', onClick: act(() => addToRoute(waypoint, distance)) });
    const create = !app.flight && airfield && button('Plan a flight from here', { className: 'primary', iconName: 'plan', onClick: act(() => app.newFlight(waypoint)) });
    const direct = isFlying && button('Direct to', { className: 'primary', onClick: act(() => flyDirect(waypoint)) });
    card.replaceChildren(
        h('div', { class: 'row' },
            h('h2', { class: 'grow' }, airfield ? `${airfield.ident} ${airfield.name}` : 'Position'),
            button('Close', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: closeMapCard })),
        h('div', { class: 'map-card-content' },
            h('p', { class: 'secondary-text' }, !airfield && `${formatIcaoPosition(position)} `, ground,
                from && `${formatDirection(bearing(from, position))}°T, ${format('distance', distance(from, position))} from you`),
            airfield && createFieldDetails(airfield),
            spaces.length > 0 && h('ul', { class: 'plain-list' }, spaces.map(s => h('li', {}, h('b', {}, s.name), h('span', { class: 'secondary-text' }, formatLimits(s)))))),
        h('div', { class: 'button-row' }, direct, add, create,
            airfield && isPlanning && app.flight.route.length > 1 && button('As alternate', { onClick: act(() => updateFlight({ alternate: waypoint })) }))
    );
    card.hidden = false;
    app.map.setSelection(position);
    if (!airfield) {
        const elevation = await getElevation(position);
        if (elevation !== null) ground.textContent = `Ground ${format('altitude', elevation, { step: 10 })}. `;
    }
}
