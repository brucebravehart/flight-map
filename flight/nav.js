// Navigation maths. Positions are { lng, lat }, distances in NM, directions in degrees true,
// altitudes in feet, speeds in knots. No access to the page or the network.

const EARTH_RADIUS = 3440.065;
export const FEET = 3.28084; // per meter
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
export const normalize = (d) => ((d % 360) + 360) % 360;
// Difference between two directions, -180..180
export const turn = (from, to) => normalize(to - from + 180) - 180;

export function distance(a, b) {
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a, b) {
    const dLng = rad(b.lng - a.lng);
    const y = Math.sin(dLng) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLng);
    return normalize(deg(Math.atan2(y, x)));
}

export function destination(from, direction, nm) {
    const d = nm / EARTH_RADIUS;
    const b = rad(direction);
    const lat1 = rad(from.lat);
    const lat = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
    const lng = rad(from.lng) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat));
    return { lng: deg(lng), lat: deg(lat) };
}

// Points along a route every "step" NM: { lng, lat, d: distance from the start, leg }
export function samplePath(route, step) {
    const samples = [];
    let start = 0;
    for (let i = 1; i < route.length; i++) {
        const length = distance(route[i - 1], route[i]);
        const direction = bearing(route[i - 1], route[i]);
        const count = Math.max(1, Math.ceil(length / step));
        for (let k = 0; k < count; k++) {
            const d = (k / count) * length;
            samples.push({ ...destination(route[i - 1], direction, d), d: start + d, leg: i - 1, direction });
        }
        start += length;
        if (i === route.length - 1) samples.push({ lng: route[i].lng, lat: route[i].lat, d: start, leg: i - 1, direction });
    }
    return samples;
}

/**
 * @param {{ dir: number, speed: number }} wind - Where it blows from
 * @returns {{ heading: number, groundSpeed: number }|null} null if the wind is too strong to hold the course
 */
export function windTriangle(course, tas, wind) {
    const angle = rad(wind.dir - course);
    const cross = wind.speed * Math.sin(angle);
    if (Math.abs(cross) >= tas) return null;
    const correction = Math.asin(cross / tas);
    const groundSpeed = tas * Math.cos(correction) - wind.speed * Math.cos(angle);
    return groundSpeed > 0 ? { heading: normalize(course + deg(correction)), groundSpeed } : null;
}

// Positive headwind is from the front, positive crosswind from the right
export function windComponents(runwayHeading, wind) {
    const angle = rad(wind.dir - runwayHeading);
    return { headwind: wind.speed * Math.cos(angle), crosswind: wind.speed * Math.sin(angle) };
}

/**
 * Sunrise, sunset and civil twilight as Date, null if it doesn't happen on this day.
 * Method of the Almanac for Computers, good to about 2 minutes.
 */
export function sunTimes(date, { lng, lat }) {
    const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const day = Math.floor((midnight - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000);
    const event = (isRise, zenith) => {
        const t = day + ((isRise ? 6 : 18) - lng / 15) / 24;
        const anomaly = 0.9856 * t - 3.289;
        const sun = normalize(anomaly + 1.916 * Math.sin(rad(anomaly)) + 0.02 * Math.sin(rad(2 * anomaly)) + 282.634);
        let ascension = normalize(deg(Math.atan(0.91764 * Math.tan(rad(sun)))));
        ascension = (ascension + Math.floor(sun / 90) * 90 - Math.floor(ascension / 90) * 90) / 15;
        const sinDec = 0.39782 * Math.sin(rad(sun));
        const cosHour = (Math.cos(rad(zenith)) - sinDec * Math.sin(rad(lat))) / (Math.cos(Math.asin(sinDec)) * Math.cos(rad(lat)));
        if (Math.abs(cosHour) > 1) return null;
        const hour = (isRise ? 360 - deg(Math.acos(cosHour)) : deg(Math.acos(cosHour))) / 15;
        const utc = (((hour + ascension - 0.06571 * t - 6.622 - lng / 15) % 24) + 24) % 24;
        return new Date(midnight + utc * 3600000);
    };
    return { dawn: event(true, 96), sunrise: event(true, 90.833), sunset: event(false, 90.833), dusk: event(false, 96) };
}

export function isNight(date, position) {
    const { dawn, dusk } = sunTimes(date, position);
    return Boolean(dawn && dusk) && (date < dawn || date > dusk);
}

export const isaTemperature = (altitude) => 15 - 1.98 * (altitude / 1000);

/**
 * How much lower than shown the aircraft is in cold air (ICAO Doc 8168), 0 if it isn't colder than standard
 * @param {number} altitude - ft, with the QNH of the airfield
 * @param {number} elevation - ft, of the airfield
 * @param {number} temperature - °C at the airfield
 */
export function coldAirError(altitude, elevation, temperature) {
    const height = altitude - elevation;
    const atSeaLevel = temperature + 0.00198 * elevation;
    if (height <= 0 || atSeaLevel >= 15) return 0;
    return (height * (15 - atSeaLevel)) / (273 + atSeaLevel - 0.5 * 0.00198 * (height + elevation));
}

export function densityAltitude(elevation, temperature, qnh) {
    const pressureAltitude = elevation + (1013.25 - qnh) * 27;
    return pressureAltitude + 118.8 * (temperature - isaTemperature(pressureAltitude));
}

// polygon: [[lng, lat], ...]
export function isInside({ lng, lat }, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i];
        const [xj, yj] = polygon[j];
        if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

// --- Text ---

const pad = (value, length = 2) => String(Math.floor(value)).padStart(length, '0');
export const formatDirection = (d) => pad(Math.round(normalize(d)) || 360, 3);

// 10:05
export function formatClock(date) {
    const d = new Date(date);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

// 1:05
export function formatDuration(minutes) {
    const total = Math.round(minutes);
    return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

// 4712N00852E, as used in flight plans
export function formatIcaoPosition({ lng, lat }) {
    const part = (value, digits, letters) => {
        const total = Math.round(Math.abs(value) * 60);
        return pad(total / 60, digits) + pad(total % 60) + letters[value < 0 ? 1 : 0];
    };
    return part(lat, 2, 'NS') + part(lng, 3, 'EW');
}

// "4712N00852E", "47.2, 8.87" or "47 12.3 N 8 52 E"
export function parsePosition(text) {
    const icao = text.trim().toUpperCase().match(/^(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])$/);
    if (icao) {
        return {
            lat: (Number(icao[1]) + icao[2] / 60) * (icao[3] === 'S' ? -1 : 1),
            lng: (Number(icao[4]) + icao[5] / 60) * (icao[6] === 'W' ? -1 : 1)
        };
    }
    const part = '(-?\\d+(?:\\.\\d+)?)(?:[°\\s]+(\\d+(?:\\.\\d+)?))?[\'′\\s]*';
    const match = text.trim().toUpperCase().match(new RegExp(`^${part}([NS])?[,;\\s]+${part}([EW])?$`));
    if (!match) return null;
    const value = (whole, minutes, isNegative) => (Number(whole) + (minutes ? minutes / 60 : 0)) * (isNegative ? -1 : 1);
    const position = { lat: value(match[1], match[2], match[3] === 'S'), lng: value(match[4], match[5], match[6] === 'W') };
    return Math.abs(position.lat) <= 90 && Math.abs(position.lng) <= 180 ? position : null;
}
