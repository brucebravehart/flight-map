// Records the track of the flight in the air and detects take-off and landing.
// Track points: [time in ms, lng, lat, altitude ft|null, ground speed kt|null, track deg|null]

import { app, updateFlight } from './context.js';
import { distance, FEET } from './nav.js';
import { getElevation } from './terrain.js';

const MIN_INTERVAL = 1900; // ms between stored points
const SAVE_INTERVAL = 10000;
const CHUNK_SIZE = 60; // Points. While recording only the latest part is written, not the whole track every time.
const MAX_ERROR = 100; // m
const TAKEOFF_SPEED = 40; // kt ground speed
const LANDING_SPEED = 30;
const TAXI_SPEED = 3;
const MIN_HEIGHT = 500; // ft above ground, higher up slow flight is no landing
const KNOTS = 1.94384;

export class FlightRecorder {
    constructor(points = []) {
        this.points = points;
        this.savedCount = points.length; // All before this index are stored for good
        this.fastSince = null;
        this.slowSince = null;
        this.lastSaved = 0;
        this.lastTime = 0;
        this.height = null; // ft above ground
    }

    static async resume() {
        const { id } = app.active;
        const [saved, chunks] = await Promise.all([app.storage.get('tracks', id), app.storage.getByPrefix('tracks', `${id}#`)]);
        return new FlightRecorder([...(saved?.points || []), ...chunks.flatMap(chunk => chunk.points)]);
    }

    get isAirborne() {
        const { takeoff, landing } = app.active?.times || {};
        return Boolean(takeoff) && !landing;
    }

    async add(fix, track) {
        if (fix.time - this.lastTime < MIN_INTERVAL || fix.accuracy > MAX_ERROR) return;
        const last = this.points.at(-1);
        this.lastTime = fix.time;
        let speed = fix.speed === null ? null : fix.speed * KNOTS;
        if (speed === null && last && fix.time - last[0] < 30000) {
            speed = distance({ lng: last[1], lat: last[2] }, fix) / ((fix.time - last[0]) / 3600000);
        }
        const altitude = fix.altitude === null ? null : fix.altitude * FEET;
        this.points.push([
            fix.time, Number(fix.lng.toFixed(6)), Number(fix.lat.toFixed(6)),
            altitude === null ? null : Math.round(altitude), speed === null ? null : Math.round(speed), track === null ? null : Math.round(track)
        ]);

        const ground = await getElevation(fix);
        this.height = ground === null || altitude === null ? null : altitude - ground;
        if (speed !== null) await this._detect(fix.time, speed);
        if (Date.now() - this.lastSaved > SAVE_INTERVAL) await this.save();
    }

    async _detect(time, speed) {
        if (!app.active) return; // Ended meanwhile
        const { times, landings } = app.active;
        const iso = (t) => new Date(t).toISOString();
        if (speed > TAXI_SPEED) {
            this.lastMoved = time;
            if (!times.offBlock) await updateFlight({ times: { ...times, offBlock: iso(time) } }, app.active);
        }
        if (!this.isAirborne) {
            this.fastSince = speed >= TAKEOFF_SPEED ? this.fastSince ?? time : null;
            if (this.fastSince && time - this.fastSince >= 4000) {
                // After a stop on the way the first take-off counts
                await updateFlight({ times: { ...app.active.times, takeoff: times.takeoff || iso(this.fastSince), landing: null } }, app.active);
                this.slowSince = null;
            }
        } else {
            const isLow = this.height === null || this.height < MIN_HEIGHT;
            this.slowSince = speed < LANDING_SPEED && isLow ? this.slowSince ?? time : null;
            if (this.slowSince && time - this.slowSince >= 8000) {
                await updateFlight({ times: { ...app.active.times, landing: iso(this.slowSince) }, landings: landings + 1 }, app.active);
                this.fastSince = null;
            }
        }
    }

    async save() {
        this.lastSaved = Date.now();
        while (this.savedCount < this.points.length) {
            const start = this.savedCount;
            const points = this.points.slice(start, start + CHUNK_SIZE);
            // A chunk that isn't full yet is written again with more points next time
            if (points.length === CHUNK_SIZE) this.savedCount += CHUNK_SIZE;
            await app.storage.put('tracks', { id: `${app.active.id}#${String(start).padStart(7, '0')}`, points });
            if (points.length < CHUNK_SIZE) break;
        }
    }

    async finish() {
        const { id } = app.active;
        await app.storage.mergeInto('tracks', { id, points: this.points }, `${id}#`);
        const { times } = app.active;
        const last = this.lastMoved || this.points.at(-1)?.[0] || Date.now();
        return { ...times, offBlock: times.offBlock || null, onBlock: new Date(last).toISOString() };
    }
}
