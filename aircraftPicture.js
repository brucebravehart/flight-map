// Small side view of an aircraft, drawn from its ICAO type. Wing, tail, landing gear and color can be changed by hand.

export const COLORS = {
    Blue: '#3f8fe8', Red: '#d8443c', Green: '#2fa36b', Yellow: '#e9b824', Orange: '#e87a2c', Purple: '#8a63d2', Gray: '#7d8994'
};

// Only what is different from a low wing with a nose wheel and a normal tail
const TYPES = [
    [/^(C1[2-9]\d|C20\d|C21\d|C[1278]\dR|P210|PA1[1-9]|PA2[02]|J[35]|HUSK|CH7|CH60|M[4-7]$|MAUL|DHC2|P68|P92|P208|PIVI|C42|BN2|AA5?5|KITF|FOX|RALL$)/, { wing: 'high' }],
    [/^(STMP|BU31|DH82|AN2|PTS|SV4|CAMP)/, { wing: 'bi' }],
    [/^(C1[248]0|C170|C185|PA1[1-8]|J[35]|HUSK|CH7|M[4-7]$|MAUL|DHC2|STMP|BU|DH82|AN2|PTS|SV4|D1[1-9]|D1[1-4]\d|CP[13]0|RV[34678]$|E[23][0-9]0|CAP|P51|SPIT)/, { gear: 'tail' }],
    [/^(DA[246]\d|DV2|PA38|PA44|BE7[67]|P28[TU]|P32T|SF25)/, { tail: 'T' }],
    [/^(P28[RSTU]|P32[RT]|C[178]\dR|C21\d|P210|BE3[356]|BE[5-9]\d|M20|TB?20|TRIN|PA2[347]|PA3[014]|PA4[46]|P46|DA[46]2|C3[0-4]\d|C4[0-2]\d|AC11|SF26|P51|SPIT)/, { gear: 'retract' }]
];

/**
 * @returns {{ wing: 'low'|'high'|'bi', tail: 'normal'|'T', gear: 'nose'|'tail'|'retract', color: string }}
 */
export function getLook({ id = '', type = '', look = {} }) {
    const found = { wing: 'low', tail: 'normal', gear: 'nose' };
    for (const [pattern, change] of TYPES) if (pattern.test(type.toUpperCase())) Object.assign(found, change);
    // Every new aircraft gets another color
    const names = Object.keys(COLORS);
    const number = [...id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 9973, 7);
    found.color = names[number % names.length];
    for (const [key, value] of Object.entries(look || {})) if (value) found[key] = value;
    if (!COLORS[found.color]) found.color = names[0];
    return found;
}

const wheel = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#39434d" stroke="#8b97a3" stroke-width="1.5"/>`;
const leg = (x1, y1, x2, y2) => `<path d="M${x1} ${y1} ${x2} ${y2}" stroke="#8b97a3" stroke-width="2.200"/>`;
const propeller = (x, y, length) => `<ellipse cx="${x}" cy="${y}" rx="1.600" ry="${length}" fill="#c3ccd5" opacity=".75"/><path d="M${x + 5} ${y - 4}q-7 1-7 4t7 4z" fill="var(--paint)"/>`;

/**
 * @returns {SVGElement} The nose points to the left, the registration is on the rear fuselage
 */
export function createAircraftPicture(aircraft) {
    const { wing, tail, gear, color } = getLook(aircraft);
    const isTwin = aircraft.engine === 'ME';
    const isHigh = wing === 'high';
    const roof = isHigh ? 15 : 16;
    // Fuselage from the nose over the roof to the tail, and back along the belly
    const nose = isTwin ? 'M8 36Q14 28 30 27' : 'M13 31Q17 27 24 26.500';
    const back = isTwin ? 'Q18 43 8 36z' : 'L22 42Q13 41 13 31z';
    const cabin = isHigh ? `L44 25 54 ${roof}H88Q98 18 106 24` : `L46 25Q54 ${roof} 66 ${roof}H74Q88 17 100 25`;
    const windows = isHigh ? 'M49 26 57 18H66V27H49zM69 18H85Q92 20 96 26L69 27z' : 'M51 26Q57 19 65 19V27H51zM68 19H74Q84 20 92 26L68 27z';
    const fin = tail === 'T' ? 'M126 28 141 6H152L150 31z' : 'M122 28Q134 24 141 8H151L150 31z';
    const parts = [];

    if (gear === 'nose') parts.push(leg(30, 42, 28, 52), leg(70, 42, 72, 52), wheel(28, 54, 4), wheel(72, 54, 4.5));
    if (gear === 'tail') parts.push(leg(50, 41, 45, 52), leg(140, 34, 144, 39), wheel(45, 53, 5.5), wheel(145, 41, 2.5));
    parts.push(`<path d="${fin}" fill="var(--paint)"/>`);
    if (!isTwin) parts.push(propeller(10, 33.500, 15));
    parts.push(
        `<path d="${nose}${cabin}L148 28Q153 30 150 33L96 43Q84 45 60 44.500${back}" fill="#edf1f4"/>`,
        // Stripe along the side
        `<path d="M14 35.500Q60 39 149 31.500L148.500 33.300 96 40Q60 42 15 38.500z" fill="var(--paint)"/>`,
        `<path d="${windows}" fill="#31465a"/>`
    );
    if (tail === 'T') parts.push('<rect x="134" y="4" width="24" height="4" rx="2" fill="#c3ccd5"/>');
    else parts.push('<rect x="131" y="27" width="25" height="3.600" rx="1.800" fill="#c3ccd5" stroke="#1a2129" stroke-width=".6"/>');
    const lowWing = '<path d="M44 42.500Q46 39.500 54 39.500L92 42Q94 43 92 43.800L52 45.500Q45 45.500 44 42.500z" fill="#c3ccd5" stroke="#1a2129" stroke-width=".8"/>';
    const highWing = '<path d="M45 13Q47 9.500 56 9.500L96 12.500Q98 13.500 96 14.300L54 16Q46 16 45 13z" fill="#c3ccd5" stroke="#1a2129" stroke-width=".8"/>';
    if (isHigh) parts.push('<path d="M70 15 64 42" stroke="#aeb9c3" stroke-width="2"/>', highWing);
    else parts.push(lowWing);
    if (wing === 'bi') parts.push('<path d="M54 8 56 41M82 9 84 42" stroke="#aeb9c3" stroke-width="1.800"/>', highWing.replace('<path', '<path transform="translate(-3 -6)"'));
    if (isTwin) {
        const y = isHigh ? 14 : 40;
        parts.push(propeller(34, y, 13), `<path d="M38 ${y - 4.500}H58Q70 ${y - 3} 74 ${y + 1}L58 ${y + 5}H38z" fill="var(--paint)" stroke="#1a2129" stroke-width=".8"/>`);
    }

    const template = document.createElement('template');
    template.innerHTML = `<svg class="aircraft-picture" viewBox="0 0 162 62" role="img" style="--paint: ${COLORS[color]}"><g fill="none">${parts.join('')}</g>` +
        '<text x="112" y="33.800" text-anchor="middle" font-size="8" font-weight="700" font-family="system-ui, sans-serif" fill="#1a2129"></text></svg>';
    const svg = template.content.firstChild;
    const registration = (aircraft.registration || '').slice(0, 8);
    const text = svg.querySelector('text');
    text.textContent = registration;
    if (registration.length > 6) text.setAttribute('font-size', '6.5');
    svg.setAttribute('aria-label', ['Drawing of', aircraft.registration, aircraft.type].filter(Boolean).join(' '));
    return svg;
}
