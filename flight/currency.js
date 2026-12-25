// Own rules for staying current, for example of the club or for an aircraft type: "3 landings in 60 days on the PA28".
// options.rules: [{ id, name, what, count, days, type }], type can be a list of types or registrations, empty for all

const DAY = 86400000;
export const RULE_KINDS = [['landings', 'Landings'], ['nightLandings', 'Landings at night'], ['flights', 'Flights'], ['minutes', 'Flight time']];

const VALUES = {
    landings: e => (e.landingsDay || 0) + (e.landingsNight || 0),
    nightLandings: e => e.landingsNight || 0,
    flights: () => 1,
    minutes: e => e.minutes || 0
};
const clean = (text) => String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * @param {object} item - Logbook entry or aircraft, both have a type and a registration
 */
export function appliesTo(rule, item) {
    const names = (rule.type || '').split(',').map(clean).filter(Boolean);
    return !names.length || names.some(name => [clean(item?.type), clean(item?.registration)].includes(name));
}

/**
 * @returns {{ value: number, isOk: boolean, lastDay: string|null }} lastDay is the last date on which it is met without another flight
 */
export function checkRule(rule, entries, now = Date.now()) {
    const counted = entries.filter(e => appliesTo(rule, e) && Date.parse(e.date) <= now && now - Date.parse(e.date) < rule.days * DAY)
        .sort((a, b) => b.date.localeCompare(a.date));
    let value = 0;
    let until = null;
    for (const e of counted) {
        value += VALUES[rule.what](e);
        if (until === null && value >= rule.count) until = Date.parse(e.date) + (rule.days - 1) * DAY;
    }
    return { value, isOk: value >= rule.count, lastDay: until === null ? null : new Date(until).toISOString().slice(0, 10) };
}

const UNITS = { landings: 'landings', nightLandings: 'landings at night', flights: 'flights', minutes: 'hours' };
const formatHours = (minutes) => String(Math.round(minutes / 6) / 10);

// "2 of 3 landings in 60 days"
export function describeRule(rule, { value }) {
    const show = rule.what === 'minutes' ? formatHours : String;
    return `${show(value)} of ${show(rule.count)} ${UNITS[rule.what]} in ${rule.days} days`;
}

/**
 * Rules for this aircraft that are not met on a day
 * @returns {string[]}
 */
export const findBrokenRules = (rules, aircraft, entries, day) => rules.filter(rule => aircraft && appliesTo(rule, aircraft))
    .map(rule => [rule, checkRule(rule, entries, day)]).filter(([, result]) => !result.isOk).map(([rule, result]) => `${rule.name}: only ${describeRule(rule, result)}`);
