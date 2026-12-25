// Stage 2: weather, official sources, daylight, airfields, ICAO flight plan

import { button, createProgressBar, h, toast } from './../ui.js';
import { createActivityCard } from './activity.js';
import { createDepartureCard, describeFoehn, fetchFoehn, findMinimumIssues } from './advice.js';
import { describeSurface } from './airfields.js';
import { buildFlightPlanText, computePlan, getRouteKey, isCheckedHere, OFFICIAL_CHECKS, setCheck } from './calculations.js';
import { app, emit, events, getField, updateFlight } from './context.js';
import { getAltitudes, getTopAltitude } from './performance.js';
import { coldAirError, formatClock, sunTimes, windComponents } from './nav.js';
import { createNoticesCard } from './notam.js';
import { describeSources } from './official.js';
import { openForecast } from './placeForecast.js';
import { createWebcamCard, getNote } from './places.js';
import { options } from './../options.js';
import { format, formatNumber } from './../units.js';
import { createTasksCard } from './tasks.js';
import { t } from './../translate.js';
import { describeWeatherIssues, fetchForecast, fetchMetars, fetchTafs, formatVisibility, formatWind, splitTaf, getBriefing, getReports, getWeatherPlaces, isOldReport, isReportForLater } from './weather.js';

// Only worth a line when it is more than the usual tolerance
const COLD_AIR_LIMIT = 100; // ft

function describeColdAir({ ident, temperature }) {
    const field = app.fields.byIdent.get(ident);
    if (temperature === null || field?.elevation == null || !app.flight?.altitude) return null;
    const altitude = getTopAltitude(app.flight);
    const error = coldAirError(altitude, field.elevation, temperature);
    return error > COLD_AIR_LIMIT && h('span', { class: 'caution' }, `Cold air: at ${format('altitude', altitude)} you are really about ${format('altitude', error, { step: 10 })} lower than the altimeter shows`);
}

export function renderBrief(root, signal) {
    const weather = h('div', { class: 'stack', 'data-place': 'weather' });
    const checks = h('div', { class: 'card' });
    const places = h('div', { class: 'stack' });
    const filing = h('div', { class: 'card' });
    root.append(createTasksCard('brief', signal), weather, createDepartureCard(), checks, createActivityCard(signal), createNoticesCard(signal, () => computePlan()), createWebcamCard(), filing, places);
    let tried = null;
    const refresh = () => {
        // The departure or the route was changed. Without a connection this is tried only once for each change.
        const key = JSON.stringify([app.flight.offBlock, getRouteKey(app.flight), app.flight.alternate?.name]);
        if (app.flight.briefing && !getBriefing(app.flight) && navigator.onLine && !isLoading && tried !== key) {
            tried = key;
            loadBriefing();
        }
        renderWeather(weather);
        renderChecks(checks);
        places.replaceChildren(createDaylight(), ...createAirfieldCards());
        renderFiling(filing);
    };
    refresh();
    for (const name of ['flight', 'weather']) events.addEventListener(name, refresh, { signal });
    const age = getBriefing(app.flight) ? Date.now() - Date.parse(app.flight.briefing.loaded) : Infinity;
    if (age > 1800000 && navigator.onLine && !isLoading) loadBriefing();
}

let isLoading = false;

export async function loadBriefing() {
    const { flight } = app;
    if (isLoading) return;
    isLoading = true;
    emit('weather');
    try {
        const plan = computePlan();
        const start = new Date(flight.offBlock);
        const destination = flight.route.at(-1);
        const arrival = plan.arrival || start;
        const { offBlock } = flight;
        const places = getWeatherPlaces(flight);
        const points = [
            { ...flight.route[0], altitude: getAltitudes(flight)[1], time: start },
            { ...places[1], name: 'On the way', time: new Date((start.getTime() + arrival.getTime()) / 2) },
            { ...destination, time: arrival },
            ...(flight.alternate ? [{ ...flight.alternate, time: arrival }] : [])
        ];
        // Small airfields have no METAR, so ask the larger ones around as well
        const getStations = (waypoints) => waypoints.filter(Boolean).flatMap(w => [
            w.name, ...app.fields.nearest(w, 3, f => f.size >= 2).filter(n => n.distance < 40).map(n => n.airfield.ident)
        ]).filter(ident => /^[A-Z]{4}$/.test(ident));
        const stations = getStations([flight.route[0], destination, flight.alternate]);
        const besides = getStations([flight.route[0], destination]);
        const [metars, forecasts, tafs, foehn] = await Promise.allSettled([
            fetchMetars([...new Set(stations)]), fetchForecast(points, getTopAltitude(flight)), fetchTafs([...new Set(stations)]), fetchFoehn(flight)
        ]);
        if (metars.status === 'rejected' && forecasts.status === 'rejected') throw metars.reason;

        const reports = metars.value || [];
        const rows = (forecasts.value || []).map((f, i) => f && { name: points[i].name, ...f }).filter(Boolean);
        const at = (i) => forecasts.value?.[i] || null;
        const loaded = new Date().toISOString();
        const briefing = {
            loaded, offBlock, points: places, // The flight it belongs to
            alternate: flight.alternate?.name ?? null,
            onlyAlternate: [flight.alternate?.name, ...stations].filter(name => name && !besides.includes(name)),
            metars: reports, forecasts: rows, tafs: tafs.value || [], foehn: foehn.value ?? null,
            places: { departure: at(0), destination: at(2) },
            qnh: getReports({ loaded, offBlock, metars: reports })[0]?.qnh ?? at(0)?.qnh ?? null
        };
        isLoading = false;
        await updateFlight({ briefing }, flight);
        if (forecasts.status === 'rejected' || metars.status === 'rejected') {
            toast(metars.status === 'rejected' ? 'METARs could not be loaded.' : 'The forecast could not be loaded.', { type: 'error' });
        }
    } catch (err) {
        console.error(err);
        toast('The weather could not be loaded. Check your connection.', { type: 'error' });
    }
    isLoading = false;
    emit('weather');
}

const formatDay = (time) => new Date(time).toLocaleDateString(options.language === 'en' ? 'en-GB' : options.language, { day: 'numeric', month: 'short', timeZone: 'UTC' });

function renderWeather(root) {
    const briefing = getBriefing(app.flight);
    const reload = isLoading ? h('div', {}, h('p', { class: 'secondary-text' }, 'Loading weather…'), createProgressBar())
        : button(briefing ? 'Update weather' : 'Load weather', { className: briefing ? '' : 'primary', onClick: loadBriefing });
    if (!briefing) return root.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Weather'),
        app.flight.briefing && !isLoading && h('p', { class: 'error-text' }, 'The departure or the route has changed. The weather that was loaded does not fit any more.'), reload));
    const minutes = Math.round((Date.now() - Date.parse(briefing.loaded)) / 60000);
    const issues = [...findMinimumIssues(app.flight), describeFoehn(briefing.foehn), ...describeWeatherIssues(briefing)].filter(Boolean);
    root.replaceChildren(
        h('div', { class: 'card' },
            h('h3', {}, 'Weather'),
            h('p', { class: minutes > 180 ? 'error-text' : 'secondary-text' }, minutes < 2 ? 'Loaded just now' : `Loaded ${minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`} ago`),
            issues.length
                ? h('ul', { class: 'issue-list' }, issues.map(text => h('li', { class: 'caution' }, text)))
                : h('p', {}, 'No low visibility, low cloud, rain, strong gusts or thunderstorms in this data.'),
            reload),
        h('div', { class: 'card' },
            h('h3', {}, 'METAR'),
            briefing.metars.length ? h('ul', { class: 'plain-list' }, briefing.metars.map(m => h('li', {},
                h('b', {}, `${m.ident}, ${formatClock(m.time)} UTC`),
                isOldReport(m, briefing) && h('span', { class: 'error-text' }, `${Math.round((Date.now() - Date.parse(m.time)) / 3600000)} hours old, not used for calculations and warnings`),
                !isOldReport(m, briefing) && isReportForLater(m, briefing) && h('span', { class: 'secondary-text' }, 'The weather now. For your departure time the forecast is used.'),
                h('span', {}, [
                    m.wind && `Wind ${formatWind(m.wind)}`, m.visibility !== null && formatVisibility(m.visibility),
                    m.ceiling !== null ? `ceiling ${format('altitude', m.ceiling)}` : 'no ceiling', m.temperature !== null && `${m.temperature} °C`, m.qnh && `QNH ${m.qnh}`
                ].filter(Boolean).join(', ')),
                describeColdAir(m),
                h('code', {}, m.raw)))) : h('p', { class: 'secondary-text' }, 'No reports near these airfields.')),
        h('div', { class: 'card' },
            h('h3', {}, 'TAF'),
            briefing.tafs?.length ? h('ul', { class: 'plain-list' }, briefing.tafs.map(t => h('li', {}, h('b', {}, `${t.ident}, ${formatClock(t.time)} UTC`), h('code', {}, splitTaf(t.raw))))) : h('p', { class: 'secondary-text' }, 'No airfield forecasts near these airfields, or they could not be loaded.'),
            briefing.foehn != null && h('p', { class: 'small secondary-text' }, `Pressure Lugano minus Zurich: ${briefing.foehn} hPa. From 4 on, expect foehn.`)),
        h('div', { class: 'card' },
            h('h3', {}, 'Forecast at your time'),
            briefing.forecasts.length ? h('ul', { class: 'plain-list' }, briefing.forecasts.map(f => h('li', {},
                h('b', {}, `${f.name}, ${formatDay(f.time)}, ${formatClock(f.time)} UTC`),
                h('span', {}, [
                    `Ground wind ${formatWind(f.surfaceWind)}`, f.wind && `${format('altitude', f.altitude ?? app.flight.altitude)} ${formatWind(f.wind)}`,
                    f.visibility !== null && formatVisibility(f.visibility), `low cloud ${f.lowCloud}%`, `mid cloud ${f.midCloud}%`,
                    f.precipitation > 0 ? `rain ${f.precipitation} mm/h` : 'dry', f.freezingLevel !== null && `0 °C at ${format('altitude', f.freezingLevel)}`
                ].filter(Boolean).join(', '))))) : h('p', { class: 'secondary-text' }, 'No forecast for this time, it reaches about 15 days ahead.'),
            h('p', { class: 'small secondary-text' }, 'Computer model of Open-Meteo, not an aviation forecast. Valleys and fog can be very different.'))
    );
}

function renderChecks(root) {
    const { checks } = app.flight;
    root.replaceChildren(
        h('h3', {}, 'Official sources'),
        h('p', { class: 'secondary-text small' }, 'Open each one, read it, then tick it off here.'),
        h('ul', { class: 'check-list' }, OFFICIAL_CHECKS.map(({ id, name, hint, url, label = 'Open' }) => h('li', {},
            h('label', {},
                h('input', {
                    type: 'checkbox', class: 'tick', 'data-place': `check-${id}`, checked: isCheckedHere(app.flight, id),
                    onchange: e => updateFlight({ checks: setCheck(app.flight, id, e.target.checked) })
                }),
                h('span', {}, name, h('small', { class: 'secondary-text' }, hint), checks[id] && !isCheckedHere(app.flight, id) && h('small', { class: 'error-text' }, 'You checked this for other airfields.'), isCheckedHere(app.flight, id) && h('small', { class: 'secondary-text' }, `Checked ${checks[id].slice(0, 10)} ${formatClock(checks[id])} UTC`))),
            url && h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, label))))
    );
}

function createDaylight() {
    const { flight } = app;
    const destination = flight.route.at(-1);
    const arrival = computePlan().arrival;
    const { sunrise, sunset, dusk } = sunTimes(arrival || new Date(flight.offBlock), destination);
    const clock = (date) => (date ? `${formatClock(date)} UTC` : 'none');
    return h('div', { class: 'card' },
        h('h3', {}, `Daylight at ${destination.name}`),
        h('div', { class: 'value-row' }, h('span', {}, 'Sunrise'), h('b', {}, clock(sunrise))),
        arrival && h('div', { class: 'value-row' }, h('span', {}, 'Your arrival'), h('b', {}, clock(arrival))),
        h('div', { class: 'value-row' }, h('span', {}, 'Sunset'), h('b', {}, clock(sunset))),
        h('div', { class: 'value-row' }, h('span', {}, 'End of civil twilight'), h('b', {}, clock(dusk))));
}

function createAirfieldCards() {
    const { route, alternate } = app.flight;
    const briefing = getBriefing(app.flight);
    const list = [['departure', route[0]], ['destination', route.at(-1)], [null, alternate]].filter(([, w]) => getField(w));
    return list.filter(([, w], i) => list.findIndex(([, other]) => other.name === w.name) === i).map(([which, waypoint]) => {
        const airfield = getField(waypoint);
        const report = getReports(briefing).find(m => m.ident === airfield.ident);
        const wind = report?.wind?.dir != null ? report.wind : briefing?.places?.[which]?.surfaceWind;
        return h('div', { class: 'card' }, h('h3', {}, `${airfield.ident} ${airfield.name}`), createFieldDetails(airfield, wind), getNote(airfield.ident)?.text && h('p', { class: 'phase-notes' }, getNote(airfield.ident).text),
            button('Forecast of the next days', { iconName: 'brief', onClick: () => openForecast(airfield, airfield.ident) }));
    });
}

/**
 * Elevation, runways (with wind components if the wind is known) and frequencies
 */
export function createFieldDetails(airfield, wind) {
    return [
        airfield.elevation !== null && h('p', { class: 'secondary-text' }, `Elevation ${format('altitude', airfield.elevation)}`),
        h('ul', { class: 'plain-list' }, airfield.runways.map(r => h('li', {},
            h('b', {}, `Runway ${r.ends.map(e => e.ident).join('/')}`),
            h('span', {}, `${formatNumber('length', r.length)} × ${format('length', r.width)}, ${describeSurface(r.surface)}`),
            r.ends.filter(e => e.tora != null || e.lda != null).map(e => h('span', {},
                `${e.ident}: ${[['TORA', e.tora], ['LDA', e.lda]].filter(([, v]) => v != null).map(([name, v]) => `${name} ${v ? format('length', v) : 'not usable'}`).join(', ')}`)),
            wind && r.ends.filter(e => e.heading !== null).map((end) => {
                const { headwind, crosswind } = windComponents(end.heading, wind);
                return h('span', { class: headwind < -0.5 ? 'secondary-text' : '' },
                    `${end.ident}: ${headwind < -0.5 ? 'tailwind' : 'headwind'} ${format('speed', Math.abs(headwind))}, crosswind ${format('speed', Math.abs(crosswind))}`);
            })))),
        airfield.frequencies.length > 0 && h('p', {}, airfield.frequencies.map(f => `${f.name || f.type} ${f.mhz.toFixed(3)}`).join(', ')),
        ...createFacts(airfield.aip),
        airfield.link && h('a', { href: /^https?:/.test(airfield.link) ? airfield.link : `https://${airfield.link}`, target: '_blank', rel: 'noopener' }, 'Website'),
        createSources(airfield)
    ];
}

// What else the AIP charts of the pilot say
function createFacts(aip) {
    if (!aip) return [];
    const { isPpr, overflight, hours, phone, fuel, rules } = aip;
    return [
        (isPpr || overflight) && h('p', {}, [isPpr && t('Prior permission required (PPR).'), overflight && `To fly over it: at least ${format('altitude', overflight)}.`].filter(Boolean).join(' ')),
        hours && h('p', {}, `Operating hours: ${hours}`),
        fuel && h('p', {}, `Fuel: ${fuel}`),
        phone && h('p', {}, h('a', { href: `tel:${phone.replace('(0)', '').replaceAll(' ', '')}` }, phone)),
        rules?.length > 0 && h('details', {}, h('summary', {}, 'Local rules'), h('ul', { class: 'plain-list' }, rules.map(r => h('li', {}, r))))
    ].filter(Boolean);
}

function createSources(airfield) {
    const { official, isPartly } = describeSources(airfield);
    return h('p', { class: 'small secondary-text' }, official.length > 0 && `${official.join('. ')}. `,
        isPartly && t(official.length ? 'The rest is from volunteers (OurAirports, open flightmaps), check it with the AIP.' : 'From OurAirports, TORA and LDA from open flightmaps. Not official, check the AIP.'));
}

function renderFiling(root) {
    const { flight } = app;
    const text = buildFlightPlanText();
    root.replaceChildren(h('h3', {}, 'ICAO flight plan'));
    if (!text) return root.append(h('p', { class: 'secondary-text' }, 'Needs an aircraft with a cruise speed.'));
    root.append(
        h('pre', {}, text),
        h('p', { class: 'small secondary-text' }, 'Check equipment and times before you file it.'),
        h('div', { class: 'button-row' },
            button('Copy', {
                onClick: async () => {
                    try {
                        await navigator.clipboard.writeText(text);
                        toast('Flight plan copied');
                    } catch {
                        toast('Could not copy. Select the text instead.', { type: 'error' });
                    }
                }
            }),
            h('a', { class: 'btn', href: 'https://www.skybriefing.com/', target: '_blank', rel: 'noopener' }, 'File at skybriefing')),
        h('label', { class: 'check-line' }, h('input', {
            type: 'checkbox', class: 'tick', 'data-place': 'filed', checked: Boolean(flight.checks.filed),
            onchange: e => updateFlight({ checks: setCheck(flight, 'filed', e.target.checked) })
        }), h('span', {}, 'Filed. Remind me to close it after landing.'))
    );
}
