// Forecast of the next days at one place, as small charts below each other

import { format, toUnit, unitOf } from './../units.js';
import { button, createProgressBar, h } from './../ui.js';
import { createChart } from './charts.js';
import { formatClock } from './nav.js';
import { formatVisibility, formatWind } from './weather.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = 144;
const CLEAR = 20000; // m, more doesn't matter

async function load({ lng, lat }) {
    const params = new URLSearchParams({
        latitude: lat.toFixed(3), longitude: lng.toFixed(3), forecast_hours: HOURS, wind_speed_unit: 'kn', timezone: 'UTC',
        hourly: 'temperature_2m,precipitation,cloud_cover_low,cloud_cover_mid,visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m'
    });
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: AbortSignal.timeout?.(15000) });
    if (!response.ok) throw new Error(`Open-Meteo: ${response.status}`);
    return (await response.json()).hourly;
}

function createCharts(hourly) {
    const times = hourly.time.map(t => new Date(`${t}Z`));
    const points = (name, convert = v => v) => hourly[name].map((v, i) => [i, v === null ? null : convert(v)]);
    const at = (x) => Math.min(times.length - 1, Math.max(0, Math.round(x)));
    const when = (i) => `${DAYS[times[i].getUTCDay()]} ${formatClock(times[i])} UTC`;
    const value = (name, i, show) => (hourly[name][i] === null ? 'unknown' : show(hourly[name][i]));
    const ticksX = times.flatMap((time, i) => (time.getUTCHours() === 0 ? [i] : []));
    const speed = v => toUnit('speed', v);
    const figures = [];
    const add = (title, options, describe) => {
        const figure = createChart({
            title, height: 120, yMin: 0, ticksX, formatX: i => (times[i].getUTCHours() ? '' : DAYS[times[i].getUTCDay()]),
            describe: x => `${when(at(x))}: ${describe(at(x))}`, onSelect: x => figures.forEach(f => f !== figure && f.select(x)), ...options
        });
        figures.push(figure);
        return h('section', {}, h('h3', {}, title), options.legend && h('p', { class: 'chart-legend' }, options.legend.map(([className, name]) => h('span', {}, h('i', { class: className }), name))), figure);
    };
    const sections = [
        add(`Wind in ${unitOf('speed')}`, {
            series: [{ points: points('wind_gusts_10m', speed), className: 'second' }, { points: points('wind_speed_10m', speed) }], legend: [['key-line', 'Wind'], ['key-second', 'Gusts']]
        }, i => value('wind_speed_10m', i, v => formatWind({ dir: hourly.wind_direction_10m[i], speed: Math.round(v), gust: Math.round(hourly.wind_gusts_10m[i]) }))),
        add('Clouds in %', {
            yMax: 100, series: [{ points: points('cloud_cover_mid'), className: 'second' }, { points: points('cloud_cover_low') }], legend: [['key-line', 'Low'], ['key-second', 'Middle']]
        }, i => `low ${value('cloud_cover_low', i, v => `${v}%`)}, middle ${value('cloud_cover_mid', i, v => `${v}%`)}`),
        add('Rain in mm per hour', { yMax: Math.max(2, ...hourly.precipitation.map(v => v ?? 0)) * 1.1, series: [{ kind: 'area', points: points('precipitation') }], className: 'rain' },
            i => value('precipitation', i, v => (v ? `${v} mm` : 'dry'))),
        add('Temperature in °C', { yMin: Math.floor(Math.min(...hourly.temperature_2m.filter(v => v !== null)) / 5) * 5, series: [{ points: points('temperature_2m') }] },
            i => value('temperature_2m', i, v => `${Math.round(v)} °C`))
    ];
    if (hourly.visibility.some(v => v !== null)) {
        const isMiles = unitOf('distance') === 'mi';
        const convert = v => Math.min(CLEAR, v) / (isMiles ? 1609.344 : 1000);
        sections.splice(2, 0, add(`Visibility in ${isMiles ? 'mi' : 'km'}`, { yMax: convert(CLEAR) * 1.05, series: [{ points: points('visibility', convert) }] }, i => value('visibility', i, formatVisibility)));
    }
    figures.forEach(f => f.select(0));
    return sections;
}

/**
 * @param {{ lng, lat, elevation }} place
 */
export async function openForecast(place, name) {
    const content = h('div', { class: 'stack' }, createProgressBar());
    const dialog = h('dialog', { class: 'confirm forecast' },
        h('div', { class: 'row' }, h('h2', { class: 'grow' }, `Forecast ${name}`), button('Close', { className: 'quiet', iconName: 'close', iconOnly: true, onClick: () => dialog.close() })),
        content);
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    try {
        const hourly = await load(place);
        content.replaceChildren(...createCharts(hourly),
            h('p', { class: 'small secondary-text' }, `Six days in UTC, computer model of Open-Meteo${place.elevation != null ? ` for ${format('altitude', place.elevation)}` : ''}. The last days are only a trend. Not an aviation forecast. Valleys and fog can be very different.`));
    } catch (err) {
        console.warn(err);
        content.replaceChildren(h('p', { class: 'error-text' }, 'The forecast could not be loaded.'));
    }
}
