// What was tapped on the map, and what can be done with it

import { t } from './../translate.js';
import { button, h, toast } from './../ui.js';
import { findAirspacesAt, formatLimits } from './airspaces.js';
import { createFieldDetails } from './brief.js';
import { canBeInactive, isInactive, isInDabs, setInactive } from './activity.js';
import { addToRoute, app, getAircraft, getLabel, setRoute, toWaypoint, updateFlight } from './context.js';
import { flyDirect } from './fly.js';
import { bearing, distance, formatDirection, formatDuration, formatIcaoPosition } from './nav.js';
import { getCruise, getTopAltitude } from './performance.js';
import { suggestCharts } from './phases.js';
import { openForecast } from './placeForecast.js';
import { describePoint, createNoteForm, findCircuit, loadWebcams, openOwnPoint, ownToWaypoint, pointToWaypoint, showCircuit } from './places.js';
import { getElevation } from './terrain.js';
import { changeRoute } from './undo.js';
import { format } from './../units.js';

const card = document.getElementById('map-card');
let measured = null; // { lng, lat, name }, where measuring has begun

export function closeMapCard() {
    card.hidden = true;
    app.map.setSelection(null);
}

// Distance, direction and time without wind from the point where measuring has begun
function describeMeasured(position) {
    const { tas } = getCruise(getAircraft(), app.flight ? getTopAltitude(app.flight) : 5500);
    const d = distance(measured, position);
    return `${format('distance', d)}, ${formatDirection(bearing(measured, position))}°T${tas ? `, ${formatDuration((d / tas) * 60)} without wind` : ''} from ${measured.name}`;
}

// Areas can be marked here too, for example when the controller says that one is not active
function createSpaceRow(space) {
    const isOff = isInactive(space);
    const row = h('li', {}, h('b', {}, space.name), h('span', { class: 'secondary-text' }, `${formatLimits(space)}${isOff ? `, ${t('not active')}` : ''}`),
        app.flight && canBeInactive(space) && h('div', { class: 'button-row' }, button(isOff ? 'Mark as active' : 'Mark as not active', {
            className: 'quiet', onClick: async () => {
                if (!isOff && isInDabs(space)) return toast('The DABS says that this area is active.', { type: 'error' });
                await setInactive([space], !isOff);
                row.replaceWith(createSpaceRow(space));
            }
        })));
    return row;
}

/**
 * @param {string|null} fieldId - Airfield at this position
 */
export async function openMapCard({ lng, lat }, fieldId, { routeIndex, pointId, webcamId, ownId } = {}) {
    const airfield = fieldId && app.fields.all.find(f => f.id === fieldId);
    const planned = (airfield ? app.flight?.route.findLast(w => w.fieldId === airfield.id) : app.flight?.route[routeIndex]) || null; // Not only the place, so that the route goes on after it
    const point = !planned && pointId && app.points.find(p => p.id === pointId);
    const own = airfield || point ? null : app.ownPoints.find(p => (planned ? distance(p, planned) < 0.01 : p.id === ownId)) || null;
    const webcam = webcamId !== undefined && !point && !own && !planned ? (await loadWebcams()).find(c => c.id === webcamId) : null;
    const position = airfield || planned || point || own || webcam || { lng, lat };
    const waypoint = airfield ? toWaypoint(airfield) : planned ? planned : point ? pointToWaypoint(point) : own ? ownToWaypoint(own) : { name: formatIcaoPosition(position), lng: position.lng, lat: position.lat };
    const charts = airfield || point ? app.map.charts.filter(c => suggestCharts(waypoint).includes(c.id)).slice(0, 4) : [];
    // The route is changed in Plan or in flight
    const isFlying = Boolean(app.active) && app.flight === app.active;
    const isPlanning = app.flight && app.stage === 'plan';
    const ground = h('span', {}, '');
    const spaces = findAirspacesAt(app.airspaces, position);
    const from = app.gps?.fix;
    const act = (action) => () => { closeMapCard(); action(); };

    const addLabel = isFlying ? 'Add to route' : ['Start here', 'Fly here'][app.flight?.route.length] || 'Add to route';
    const add = (isFlying || isPlanning) && (!planned || (airfield && !(app.flight.route.length > 1 && planned === app.flight.route.at(-1)))) && button(addLabel, { className: isFlying ? '' : 'primary', iconName: 'plus', onClick: act(() => (isPlanning && app.flight.route.length > 1 ? changeRoute(() => addToRoute(waypoint, distance), `${getLabel(waypoint)} added`) : addToRoute(waypoint, distance))) });
    const create = !app.flight && airfield && button('Plan a flight from here', { className: 'primary', iconName: 'plan', onClick: act(() => app.newFlight(waypoint)) });
    const remove = isPlanning && !isFlying && planned && button('Remove from route', {
        onClick: act(() => changeRoute(() => setRoute(app.flight.route.filter(w => w !== planned)), `${getLabel(planned)} removed`))
    });
    const direct = isFlying && button('Direct to', { className: 'primary', onClick: act(() => flyDirect(waypoint)) });
    card.replaceChildren(
        h('div', { class: 'row' },
            h('h2', { class: 'grow' }, airfield ? `${airfield.ident} ${airfield.name}` : planned ? getLabel(planned) : point ? point.label : own ? own.name : webcam ? webcam.name : 'Position'),
            button('Close', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: closeMapCard })),
        h('div', { class: 'map-card-content' },
            h('p', { class: 'secondary-text' }, !airfield && `${formatIcaoPosition(position)} `, ground,
                from && `${formatDirection(bearing(from, position))}°T, ${format('distance', distance(from, position))} from you`),
            measured && h('p', {}, h('b', {}, describeMeasured(position))),
            point && h('p', {}, describePoint(point), h('small', { class: 'secondary-text' }, point.source ? ` ${point.source}` : ' open flightmaps, not certified')),
            planned?.remark && h('p', {}, planned.remark),
            own?.remark && h('p', {}, own.remark),
            airfield && createFieldDetails(airfield), airfield && createNoteForm(airfield),
            charts.length > 0 && h('div', { class: 'button-row' }, charts.map(c => button(c.title, { iconName: 'chart', onClick: act(() => app.map.showChart(c.id)) }))),
            spaces.length > 0 && h('ul', { class: 'plain-list' }, spaces.map(createSpaceRow))),
        h('div', { class: 'button-row' }, webcam && h('a', { class: 'btn primary', href: webcam.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open webcam'), direct, add, remove, create,
            airfield && findCircuit(airfield) && button('Circuit', { onClick: act(() => showCircuit(airfield)) }),
            button('Forecast', { iconName: 'brief', onClick: act(() => openForecast({ lng: position.lng, lat: position.lat, elevation: airfield?.elevation }, airfield ? airfield.ident : planned ? getLabel(planned) : point ? point.label : own ? own.name : 'for this place')) }),
            button(measured ? 'Measure on from here' : 'Measure from here', {
                onClick: act(() => {
                    measured = { lng: position.lng, lat: position.lat, name: waypoint.label || waypoint.name };
                    toast('Tap the other point on the map.');
                })
            }),
            measured && button('Stop measuring', { onClick: () => { measured = null; closeMapCard(); } }),
            !airfield && button(own ? 'Change' : 'Save place', { onClick: act(() => openOwnPoint(own || { lng: position.lng, lat: position.lat, name: (planned && getLabel(planned)) || point?.label || webcam?.name.slice(0, 24) || '' })) }),
            airfield && button('Airport map', { onClick: act(() => app.map.showPoints([airfield, airfield], 14.5)) }),
            airfield && isPlanning && app.flight.route.length > 1 && button('As alternate', { onClick: act(() => updateFlight({ alternate: waypoint })) }))
    );
    card.hidden = false;
    app.map.setSelection(position, measured);
    if (!airfield) {
        const elevation = await getElevation(position);
        if (elevation !== null) ground.textContent = `Ground ${format('altitude', elevation, { step: 10 })}. `;
    }
}
