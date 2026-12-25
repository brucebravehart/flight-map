// Clouds, rain and wind of the next two days on the map, from Open-Meteo. The number of requests is limited there, so
// it is a coarse grid over the visible part of the map. Another part is only loaded when the pilot asks for it.

import { fromMercator, toMercator } from './../chartGeometry.js';
import { format, formatNumber, unitOf } from './../units.js';
import { button, createProgressBar, h, perFrame, toast } from './../ui.js';
import { app } from './context.js';
import { formatClock, normalize } from './nav.js';

const GRID = [9, 7]; // Columns and rows
const MIN_SIZE = [3, 2]; // Degrees of longitude and latitude, a finer grid than the model shows nothing more
const PICTURE = [108, 84]; // Pixels, the map makes it smooth
const HOURS = 48;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const KINDS = [['cloud', 'Clouds'], ['rain', 'Rain'], ['wind', 'Wind'], ['storm', 'Storms'], ['zero', '0 °C']];
// Height of the wind, with the pressure level of the model and its height in ft. Null: 10 m above ground
const WIND_HEIGHTS = [['10m', null], ['850hPa', 4781], ['700hPa', 9882]];
// Energy for thunderstorms, CAPE in J/kg
const STORM = [[200, [250, 214, 140]], [500, [240, 160, 60]], [1000, [214, 90, 30]], [2000, [140, 30, 30]]];
// One hue from light to dark, [mm/h, color]
const RAIN = [[0.1, [158, 197, 244]], [1, [85, 152, 231]], [3, [37, 103, 190]], [8, [13, 54, 107]]];
const CLOUD = [70, 82, 94];
// Height of 0 °C in ft. Dark is low: there the icing begins early.
const ZERO = [[0, [20, 52, 110]], [3000, [37, 103, 190]], [6000, [85, 152, 231]], [9000, [158, 197, 244]], [12000, [214, 230, 250]]];

let box = null;
let data = null; // { grid, times, cloud, rain, speed, direction, gust } with values[point][hour]
let kind = 'cloud';
let windHeight = '10m';
let hour = 0;
let isOn = false;
let request = 0;

/**
 * Points with the same distance on the map, row by row from the north-west
 * @param {{ west, south, east, north }} view
 */
export function createGrid({ west, south, east, north }, [columns, rows] = GRID) {
    const [x0, y0] = toMercator([Math.max(-179, west), Math.min(80, north)]);
    const [x1, y1] = toMercator([Math.min(179, east), Math.max(-80, south)]);
    const points = [];
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const [lng, lat] = fromMercator([x0 + ((x1 - x0) * column) / (columns - 1), y0 + ((y1 - y0) * row) / (rows - 1)]);
            points.push({ lng, lat });
        }
    }
    return { columns, rows, points, corners: [0, columns - 1, rows * columns - 1, (rows - 1) * columns].map(i => [points[i].lng, points[i].lat]) };
}

/**
 * Value between the points of the grid
 * @param {number} x - 0 at the western, 1 at the eastern edge
 * @param {number} y - 0 at the northern, 1 at the southern edge
 * @returns {number|null} null next to a missing value
 */
export function interpolate(values, { columns, rows }, x, y) {
    const [c, r] = [Math.min(columns - 1.000001, x * (columns - 1)), Math.min(rows - 1.000001, y * (rows - 1))];
    const [c0, r0] = [Math.floor(c), Math.floor(r)];
    const [fx, fy] = [c - c0, r - r0];
    const at = (column, row) => values[row * columns + column];
    const near = [at(c0, r0), at(c0 + 1, r0), at(c0, r0 + 1), at(c0 + 1, r0 + 1)];
    if (near.some(v => v === null || v === undefined)) return null;
    return (near[0] * (1 - fx) + near[1] * fx) * (1 - fy) + (near[2] * (1 - fx) + near[3] * fx) * fy;
}

// [red, green, blue, alpha]
function getColor(value) {
    if (value === null) return [0, 0, 0, 0];
    if (kind === 'cloud') return [...CLOUD, Math.min(1, value / 100) * 190];
    const steps = { storm: STORM, zero: ZERO }[kind] || RAIN;
    if (value < steps[0][0]) return kind === 'zero' ? [...ZERO[0][1], 190] : [0, 0, 0, 0];
    const upper = steps.findIndex(([limit]) => limit > value);
    if (upper === -1) return [...steps.at(-1)[1], 220];
    const [[low, a], [high, b]] = [steps[upper - 1], steps[upper]];
    const share = (value - low) / (high - low);
    return [...a.map((v, i) => v + (b[i] - v) * share), 190];
}

async function load() {
    const id = ++request;
    const view = app.map.map.getBounds();
    const [width, height] = [view.getEast() - view.getWest(), view.getNorth() - view.getSouth()];
    const [dx, dy] = [Math.max(width * 0.1, (MIN_SIZE[0] - width) / 2), Math.max(height * 0.1, (MIN_SIZE[1] - height) / 2)];
    const grid = createGrid({ west: view.getWest() - dx, east: view.getEast() + dx, south: view.getSouth() - dy, north: view.getNorth() + dy });
    render(true);
    try {
        const params = new URLSearchParams({
            latitude: grid.points.map(p => p.lat.toFixed(2)).join(), longitude: grid.points.map(p => p.lng.toFixed(2)).join(),
            hourly: 'cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cape,freezing_level_height,wind_speed_850hPa,wind_direction_850hPa,wind_speed_700hPa,wind_direction_700hPa', forecast_hours: HOURS, wind_speed_unit: 'kn', timezone: 'UTC'
        });
        const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: AbortSignal.timeout?.(20000) });
        if (!response.ok) throw new Error(`Open-Meteo: ${response.status}`);
        const places = await response.json();
        if (id !== request || !isOn) return;
        const read = (name) => places.map(p => p.hourly[name]);
        data = {
            grid, times: places[0].hourly.time.map(t => Date.parse(`${t}Z`)), cloud: read('cloud_cover'), rain: read('precipitation'),
            storm: read('cape'), zero: read('freezing_level_height').map(values => values.map(v => (v === null ? null : v / 0.3048))), gust: read('wind_gusts_10m'), ground: places.map(p => p.elevation / 0.3048),
            ...Object.fromEntries(WIND_HEIGHTS.flatMap(([id]) => [[`speed-${id}`, read(`wind_speed_${id}`)], [`direction-${id}`, read(`wind_direction_${id}`)]]))
        };
        hour = Math.min(hour, data.times.length - 1);
    } catch (err) {
        if (id !== request || !isOn) return;
        console.warn('No forecast map:', err);
        toast('The forecast could not be loaded.', { type: 'error' });
    }
    render();
    draw();
}

const draw = perFrame(() => {
    if (!isOn || !data) return;
    const { grid } = data;
    const at = (name) => data[name].map(values => values[hour] ?? null);
    if (kind === 'wind') {
        app.map.setOverlay(null);
        const [speed, direction, gust] = [`speed-${windHeight}`, `direction-${windHeight}`, 'gust'].map(at);
        const [, height] = WIND_HEIGHTS.find(([id]) => id === windHeight);
        app.map.setForecastWind(grid.points.flatMap((p, i) => (speed[i] === null || direction[i] === null || (height && data.ground[i] > height) ? [] : [{
            ...p, to: normalize(direction[i] + 180), label: `${formatNumber('speed', speed[i])}${!height && gust[i] > speed[i] + 5 ? `/${formatNumber('speed', gust[i])}` : ''}`
        }])));
        return;
    }
    // The numbers count here, the colors only show where it changes. Every second point is enough on a small screen.
    const zero = kind === 'zero' ? at('zero') : [];
    app.map.setForecastNumbers(grid.points.flatMap((p, i) => (zero[i] == null || (Math.floor(i / grid.columns) + i % grid.columns) % 2 ? [] : [{ ...p, label: formatNumber('altitude', zero[i], { step: 100 }) }])));
    const [width, height] = PICTURE;
    const canvas = h('canvas', { width, height });
    const context = canvas.getContext('2d');
    const picture = context.createImageData(width, height);
    const values = at(kind);
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i += 4) picture.data.set(getColor(interpolate(values, grid, x / (width - 1), y / (height - 1))), i);
    }
    context.putImageData(picture, 0, 0);
    app.map.setOverlay(canvas.toDataURL(), grid.corners);
});

const describeTime = () => {
    const time = new Date(data.times[hour]);
    const ahead = Math.round((time - Date.now()) / 3600000);
    return [h('span', {}, DAYS[time.getUTCDay()]), ` ${formatClock(time)} UTC`, h('small', { class: 'secondary-text' }, ahead <= 0 ? ' now' : ` in ${ahead} h`)];
};

function createLegend() {
    const swatch = (color, text) => h('span', {}, h('i', { style: `background:rgb(${color})` }), text);
    if (kind === 'wind' && windHeight !== '10m') return [h('span', {}, `In ${unitOf('speed')}, no gusts. The arrow points where it blows to. Empty where the ground is higher.`)];
    if (kind === 'storm') return STORM.map(([limit, color], i) => swatch(color, i ? `${limit}` : `from ${limit}`)).concat(h('span', {}, 'J/kg (CAPE): energy for thunderstorms. They also need something to set them off.'));
    if (kind === 'wind') return [h('span', {}, `10 m above ground in ${unitOf('speed')}, with gusts. The arrow points where it blows to.`)];
    if (kind === 'zero') return ZERO.map(([limit, color], i) => swatch(color, i ? formatNumber('altitude', limit) : `${unitOf('altitude')} 0`)).concat(h('span', {}, 'Height of 0 °C above sea level. In clouds above it, ice can form on the aircraft.'));
    if (kind === 'cloud') return [h('span', {}, h('i', { class: 'cloud-scale' }), 'Cloud cover 0 to 100%, all heights')];
    return RAIN.map(([limit, color], i) => swatch(color, i ? `${limit}` : `from ${limit}`)).concat(h('span', {}, 'mm per hour'));
}

function render(isLoading = false) {
    box.hidden = !isOn;
    if (!isOn) return;
    const tabs = h('div', { class: 'segmented grow', role: 'group', 'aria-label': 'Forecast' }, KINDS.map(([id, name]) => h('button', {
        type: 'button', 'aria-pressed': String(id === kind), onclick: () => { kind = id; render(); draw(); }
    }, name)));
    const label = h('b', { role: 'status' }, data ? describeTime() : '');
    const slider = data && h('input', {
        type: 'range', min: 0, max: data.times.length - 1, step: 1, value: hour, 'aria-label': 'Time of the forecast', oninput: () => {
            hour = Number(slider.value);
            label.replaceChildren(...describeTime());
            draw();
        }
    });
    box.replaceChildren(...[
        h('div', { class: 'row' }, tabs, button('Close forecast', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => { setForecastMap(false); onClose(); } })),
        kind === 'wind' && h('div', { class: 'segmented', role: 'group', 'aria-label': 'Height of the wind' }, WIND_HEIGHTS.map(([id, height]) => h('button', {
            type: 'button', 'aria-pressed': String(id === windHeight), onclick: () => { windHeight = id; render(); draw(); }
        }, height ? `about ${format('altitude', Math.round(height / 1000) * 1000)}` : 'Near the ground'))),
        isLoading ? createProgressBar() : data && h('div', { class: 'row' }, label, h('span', { class: 'grow' }), button('Load this area', { onClick: load })),
        !isLoading && !data && button('Try again', { onClick: load }), slider,
        data && h('p', { class: 'chart-legend small' }, createLegend()),
        data && h('p', { class: 'small secondary-text' }, `Computer model, one value every ${format('distance', getSpacing(data.grid))}. Not an aviation forecast.`)
    ].filter(Boolean));
}

const getSpacing = ({ points, columns }) => (points[columns].lat - points[0].lat) * -60;

let onClose = () => { };
export const isForecastMap = () => isOn;

export function setForecastMap(value) {
    isOn = value;
    if (isOn) {
        hour = 0;
        data = null;
        load();
        return;
    }
    request++;
    data = null;
    app.map.setOverlay(null);
    app.map.setForecastWind([]);
    render();
}

// The switch under Layers follows when it is closed on the map
export function setupForecastMap(element, whenClosed) {
    box = element;
    onClose = whenClosed;
}
