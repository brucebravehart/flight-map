// Keeps track of the GPS position and, just as important, of how far it can be trusted.
// Nothing runs between two positions except one timer, which notices when the next one is late.

const MAX_AGE = 5000; // ms, an older position counts as lost
const REFRESH_AGE = 2500; // ms, ask actively when no update came for this long
const MAX_ERROR = 50; // m, a less accurate position gets a warning
const LONG_LOST = 60000; // ms, from then on asking less often is enough
export const LONG_TROUBLE = 60000; // ms without a connection, before it matters on the ground
// On the ground the GPS is switched off between single checks
const PARKED_AFTER = 120000; // ms without moving
const PARKED_CHECK = 30000;
const MOVING_SPEED = 2; // m/s
const MOVING_DISTANCE = 50; // m

export class GpsTracker {
    /**
     * @param {Function} onChange - Called with every new position, and when its age matters:
     *   status: 'searching' | 'live' | 'inaccurate' | 'lost' | 'parked' | 'denied' | 'unsupported'
     *   fix: the last position or null, age: its age in ms, track: degrees true or null if unknown,
     *   trouble: for how many ms there has been no connection
     * @param {Function} isNeeded - Returns true while every position counts, also without moving and in the background
     */
    constructor(onChange, isNeeded) {
        this.onChange = onChange;
        this.isNeeded = isNeeded;
        this.fix = null;
        this.track = null;
        this.denied = false;
        this.watchId = null;
        this.refreshing = false;
        this.parked = false;
        this.rest = null; // Where and since when the aircraft stands: { lng, lat, since }
        this.timer = null;
        this.troubleSince = null;
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) this.start(); // Location may also have been allowed in the settings meanwhile
            else if (!this.isNeeded()) this._stop();
        });
    }

    // Also wakes it up from parking
    start() {
        this.denied = false;
        this.parked = false;
        this.rest = null;
        this.troubleSince = null;
        this._watch();
        this._emit();
    }

    _watch() {
        if (!('geolocation' in navigator)) return;
        if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
        this.watchId = navigator.geolocation.watchPosition(
            (position) => this._update(position),
            (error) => this._fail(error),
            { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
        );
    }

    _stop() {
        clearTimeout(this.timer);
        if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
        this.watchId = null;
    }

    _update({ coords, timestamp }) {
        const now = Date.now();
        // Some devices first deliver an old position. Ignore implausible clocks.
        const delay = now - timestamp;
        const valid = (value) => (Number.isFinite(value) ? value : null);
        this.denied = false;
        this.fix = {
            lng: coords.longitude,
            lat: coords.latitude,
            accuracy: coords.accuracy,
            altitude: valid(coords.altitude),
            speed: coords.speed >= 0 ? valid(coords.speed) : null,
            time: delay > 0 && delay < 3600000 ? timestamp : now
        };
        const heading = coords.heading >= 0 ? valid(coords.heading) : null;
        if (heading !== null) this.track = { value: heading, time: this.fix.time };
        this._checkParked(now);
        this._emit();
    }

    _checkParked(now) {
        const { lng, lat, accuracy, speed } = this.fix;
        const isResting = this.rest && !(speed > MOVING_SPEED) &&
            metersBetween(this.rest, this.fix) < Math.max(MOVING_DISTANCE, accuracy);
        if (!isResting || this.isNeeded()) {
            this.rest = { lng, lat, since: now };
            if (this.parked) {
                this.parked = false;
                this._watch();
            }
        } else if (!this.parked && now - this.rest.since > PARKED_AFTER) {
            this.parked = true;
            this._stop();
        }
    }

    _fail(error) {
        // Timeouts and short outages are covered by the age of the last position
        if (error.code === 1) this.denied = true;
        console.warn(`GPS error ${error.code}: ${error.message}`);
        this._emit();
    }

    // Many devices send nothing while they stand still. Asking again tells that apart from a lost signal.
    _refresh() {
        if (this.denied || this.refreshing || document.hidden || !this.fix) return;
        this.refreshing = true;
        navigator.geolocation.getCurrentPosition(
            (position) => { this.refreshing = false; this._update(position); },
            (error) => { this.refreshing = false; this._fail(error); },
            { enableHighAccuracy: true, maximumAge: 0, timeout: 5000 }
        );
    }

    // Exactly one timer, for the next moment at which something changes
    _schedule(age, trouble = 0) {
        clearTimeout(this.timer);
        if (this.denied || (document.hidden && !this.isNeeded())) return;
        const wait = (ms, action) => { this.timer = setTimeout(action, ms); };
        const emit = () => this._emit();
        if (!this.fix) {
            if (trouble < LONG_TROUBLE) wait(LONG_TROUBLE - trouble + 10, emit);
        } else if (this.parked) {
            wait(PARKED_CHECK, () => { this._refresh(); this._schedule(); });
        } else if (age < REFRESH_AGE) {
            wait(REFRESH_AGE - age + 10, () => { this._refresh(); this._schedule(REFRESH_AGE); });
        } else if (age < MAX_AGE) {
            wait(MAX_AGE - age + 10, emit);
        } else {
            // In flight the age is shown
            wait(age > LONG_LOST ? 10000 : this.isNeeded() ? 1000 : 5000, () => { this._refresh(); emit(); });
        }
    }

    _emit() {
        const now = Date.now();
        const age = this.fix ? Math.max(0, now - this.fix.time) : null;
        let status = 'live';
        if (!('geolocation' in navigator)) status = 'unsupported';
        else if (this.denied) status = 'denied';
        else if (!this.fix) status = 'searching';
        else if (this.parked) status = 'parked';
        else if (age > MAX_AGE) status = 'lost';
        else if (this.fix.accuracy > MAX_ERROR) status = 'inaccurate';
        // Measured against the last position, so a lost aircraft keeps the direction it was flying
        const hasTrack = this.track && this.fix.time - this.track.time <= MAX_AGE;
        this.troubleSince = ['lost', 'searching'].includes(status) ? this.troubleSince ?? now : null;
        const trouble = this.troubleSince === null ? 0 : now - this.troubleSince;
        this._schedule(age, trouble);
        this.onChange({ status, age, fix: this.fix, track: hasTrack ? this.track.value : null, trouble });
    }
}

function metersBetween(a, b) {
    const dy = (b.lat - a.lat) * 111320;
    const dx = (b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
    return Math.hypot(dx, dy);
}
