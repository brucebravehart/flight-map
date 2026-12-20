// Shows what the app has recognized on a chart, at the place where the current placement puts it on the map

import { readCircuits } from './../../../chartCircuits.js';
import { readPoints } from './../../../chartPoints.js';
import { fromMercator, toMercator } from './../../../chartGeometry.js';
import { format } from './../../../units.js';

const SOURCE = 'findings';
const COLORS = { point: '#d9480f', circuit: '#0c5fa8', runway: '#1a7f37', coordinate: '#7a1fa2', corner: '#b8107a' };
const KINDS = { compulsory: '', inbound: 'compulsory inbound', request: 'on request' };
const LAYERS = ['findings-lines', 'findings-areas', 'findings-places', 'findings-names'];

let items = []; // { kind, type, at: places as fractions of the page, name }

/**
 * @param {object|null} page - Of pdf.js, null for a part of a page
 * @param {object} printed - See readChart()
 * @param {number[][]} spots - Corners that were found on another page too
 * @returns {Promise<{ color: string, text: string }[]>} What was found, for the list
 */
export async function readFindings(page, { swiss, runway }, spots = []) {
    const attempt = (reader) => (!page || !swiss?.grid ? null : reader(page).catch((err) => { console.warn(err); return null; }));
    const points = await attempt(readPoints) || [];
    const circuits = await attempt(readCircuits);
    const ticks = swiss?.ticks || [];
    const toDegrees = ({ axis, value }) => {
        const minutes = Math.round(value * 60);
        return `${Math.floor(minutes / 60)}°${String(minutes % 60).padStart(2, '0')}' ${axis === 'lng' ? 'E' : 'N'}`;
    };
    items = [
        ...points.map(({ ident, page: at, kind, limits }) => ({
            kind: 'point', type: 'Point', at: [at], name: [ident, ...limits.map(l => `${l.type === 'MAX' ? 'max' : 'min'} ${format('altitude', l.value)}`)].join('\n'), note: KINDS[kind]
        })),
        ...(circuits?.lines || []).map(({ points: at, altitude }) => ({ kind: 'circuit', type: 'LineString', at, name: altitude ? format('altitude', altitude) : '' })),
        ...(circuits?.arrows || []).map(at => ({ kind: 'circuit', type: 'Polygon', at })),
        ...(runway ? [{ kind: 'runway', type: 'LineString', at: runway.ends.map(e => e.page) }, ...runway.ends.map(e => ({ kind: 'runway', type: 'Point', at: [e.page], name: String(e.number).padStart(2, '0') }))] : []),
        ...ticks.map(tick => ({ kind: 'coordinate', type: 'Point', at: [tick.page], name: toDegrees(tick) })),
        ...spots.map(at => ({ kind: 'corner', type: 'Point', at: [at] }))
    ];
    const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;
    const lines = circuits?.lines.length || 0;
    const altitudes = [...new Set([...(circuits?.lines || []).map(l => l.altitude), circuits?.altitude].filter(Boolean))].sort((a, b) => a - b).map(a => format('altitude', a));
    return [
        points.length && { color: COLORS.point, text: `${count(points.length, 'reporting point', 'reporting points')}: ${points.map(p => p.ident).sort().join(', ')}` },
        lines && { color: COLORS.circuit, text: `Circuit${altitudes.length ? `, ${altitudes.join(' and ')}` : ''}` },
        runway && { color: COLORS.runway, text: `Runway ${runway.ends.map(e => String(e.number).padStart(2, '0')).sort().join('/')}, ${Math.round(runway.length / 10) * 10} m` },
        ticks.length && { color: COLORS.coordinate, text: count(ticks.length, 'printed coordinate', 'printed coordinates') },
        spots.length && { color: COLORS.corner, text: `${spots.length} corners of buildings as on the plan of the whole airfield` }
    ].filter(Boolean);
}

export function addFindings(map) {
    map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const color = ['match', ['get', 'kind'], ...Object.entries(COLORS).flat(), '#000000'];
    const type = (name) => ['==', ['geometry-type'], name];
    map.addLayer({ id: 'findings-lines', type: 'line', source: SOURCE, filter: type('LineString'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': 3 } });
    map.addLayer({ id: 'findings-areas', type: 'fill', source: SOURCE, filter: type('Polygon'), paint: { 'fill-color': color } });
    map.addLayer({
        id: 'findings-places', type: 'circle', source: SOURCE, filter: type('Point'),
        paint: {
            'circle-color': color, 'circle-radius': ['match', ['get', 'kind'], 'point', 8, 'runway', 6, 3.5], 'circle-opacity': ['match', ['get', 'kind'], 'point', 0.35, 1],
            'circle-stroke-color': ['match', ['get', 'kind'], 'point', color, '#ffffff'], 'circle-stroke-width': ['match', ['get', 'kind'], 'point', 3, 1.5]
        }
    });
    map.addLayer({
        id: 'findings-names', type: 'symbol', source: SOURCE, filter: ['all', ['has', 'name'], ['any', ['!=', ['get', 'kind'], 'coordinate'], ['>=', ['zoom'], 11]]],
        layout: {
            'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': ['match', ['get', 'kind'], 'coordinate', 11, 14], 'text-justify': 'auto',
            'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': 0.9, 'symbol-placement': 'point'
        },
        paint: { 'text-color': color, 'text-halo-color': '#ffffff', 'text-halo-width': 2 }
    });
}

/**
 * @param {number[][]|null} corners - Of the chart on the map
 */
export function drawFindings(map, corners) {
    const source = map.getSource(SOURCE);
    if (!source) return;
    const [a, b, c, d] = corners?.map(toMercator) || [];
    const place = ([x, y]) => fromMercator([0, 1].map(k => (1 - y) * ((1 - x) * a[k] + x * b[k]) + y * ((1 - x) * d[k] + x * c[k])));
    const toGeometry = (type, points) => ({ type, coordinates: type === 'Point' ? points[0] : type === 'Polygon' ? [[...points, points[0]]] : points });
    source.setData({
        type: 'FeatureCollection',
        features: !corners ? [] : items.map(({ kind, type, at, name }) => ({ type: 'Feature', geometry: toGeometry(type, at.map(place)), properties: { kind, ...(name && { name }) } }))
    });
}

export function setFindingsVisible(map, isVisible) {
    for (const id of LAYERS) map.setLayoutProperty(id, 'visibility', isVisible ? 'visible' : 'none');
}
