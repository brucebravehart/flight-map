// Keeps track of the GPS position and, just as important, of how far it can be trusted

const MAX_AGE = 5000; // ms, an older position counts as lost
const REFRESH_AGE = 2500; // ms, ask actively when no update came for this long
const MAX_ERROR = 50; // m, a less accurate position gets a warning

export class GpsTracker {
    /**
     * @param {Function} onChange - Called with every new position and once per second:
     *   status: 'searching' | 'live' | 'inaccurate' | 'lost' | 'denied' | 'unsupported'
     *   fix: the last position or null, age: its age in ms, track: degrees true or null if unknown
     */
    constructor(onChange) {
        this.onChange = onChange;
        this.fix = null;
        this.track = null;
        this.denied = false;
        this.watchId = null;
        this.refreshing = false;
        // A dead GPS sends no events, so the age has to be checked independently
        setInterval(() => this._tick(), 1000);
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            // The user may have come back from allowing location in the device settings
            if (this.denied) this.start();
            else this._tick();
        });
    }

    start() {
        this.denied = false;
        if ('geolocation' in navigator) {
            if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
            this.watchId = navigator.geolocation.watchPosition(
                (position) => this._update(position),
                (error) => this._fail(error),
                { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
            );
        }
        this._emit();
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
        this._emit();
    }

    _fail(error) {
        // Timeouts and short outages are covered by the age of the last position
        if (error.code === 1) this.denied = true;
        console.warn(`GPS error ${error.code}: ${error.message}`);
        this._emit();
    }

    _tick() {
        // Many devices send nothing while they stand still. Asking again tells that apart from a lost signal.
        const isOld = this.fix && Date.now() - this.fix.time > REFRESH_AGE;
        if (isOld && !this.denied && !this.refreshing && !document.hidden) {
            this.refreshing = true;
            navigator.geolocation.getCurrentPosition(
                (position) => { this.refreshing = false; this._update(position); },
                (error) => { this.refreshing = false; this._fail(error); },
                { enableHighAccuracy: true, maximumAge: 0, timeout: 5000 }
            );
        }
        this._emit();
    }

    _emit() {
        const now = Date.now();
        const age = this.fix ? Math.max(0, now - this.fix.time) : null;
        let status = 'live';
        if (!('geolocation' in navigator)) status = 'unsupported';
        else if (this.denied) status = 'denied';
        else if (!this.fix) status = 'searching';
        else if (age > MAX_AGE) status = 'lost';
        else if (this.fix.accuracy > MAX_ERROR) status = 'inaccurate';
        // Measured against the last position, so a lost aircraft keeps the direction it was flying
        const hasTrack = this.track && this.fix.time - this.track.time <= MAX_AGE;
        this.onChange({ status, age, fix: this.fix, track: hasTrack ? this.track.value : null });
    }
}
