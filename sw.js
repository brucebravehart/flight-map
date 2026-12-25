const VERSION = '0.0.53'
// One app cache per version, so an update can't overwrite the files of the running version
const CACHE_PREFIX = 'flight-tracker-';
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
// Map data is kept across app updates
const MAP_CACHE = `${CACHE_PREFIX}map`;
const TILE_CACHE = `${CACHE_PREFIX}tiles`;
const MAX_TILES = 3000;
// Official charts and terrain, refreshed when they are used after a week
const CHART_CACHE = `${CACHE_PREFIX}charts`;
const CHART_HOSTS = ['wmts.geo.admin.ch', 's3.amazonaws.com'];
const MAX_CHART_TILES = 5000;
const CHART_AGE = 7 * 24 * 3600 * 1000;
// Maps that the pilot stores on purpose, see flight/areas.js. One cache for each area, never trimmed.
const AREA_PREFIX = `${CACHE_PREFIX}area-`;
const MAP_HOST = 'tiles.openfreemap.org';
// Add all local assets you want instantly available offline
const REPO_NAME = self.location.pathname.substring(0, location.pathname.lastIndexOf('/') + 1);
console.log('Repo Name: ' + REPO_NAME)
console.log('Version: ' + VERSION)

const ASSETS_TO_CACHE = [
    REPO_NAME, // Caches the base path (github.io/projectname/)
    `${REPO_NAME}index.html`,
    `${REPO_NAME}style.css`,
    `${REPO_NAME}app.js`,
    `${REPO_NAME}theme.css`,
    `${REPO_NAME}ui.js`,
    `${REPO_NAME}units.js`,
    `${REPO_NAME}aircraftPicture.js`,
    `${REPO_NAME}options.js`,
    `${REPO_NAME}pdf.js`,
    `${REPO_NAME}translate.js`,
    `${REPO_NAME}translations.js`,
    `${REPO_NAME}data/obstacles.json`,
    `${REPO_NAME}data/official.json`,
    `${REPO_NAME}data/webcams.json`,
    `${REPO_NAME}flight/activity.js`,
    `${REPO_NAME}flight/advice.js`,
    `${REPO_NAME}flight/areas.js`,
    `${REPO_NAME}flight/assist.js`,
    `${REPO_NAME}flight/live.js`,
    `${REPO_NAME}flight/neighbours.js`,
    `${REPO_NAME}flight/notam.js`,
    `${REPO_NAME}flight/obstacles.js`,
    `${REPO_NAME}flight/official.js`,
    `${REPO_NAME}flight/compare.js`,
    `${REPO_NAME}flight/currency.js`,
    `${REPO_NAME}flight/endorsements.js`,
    `${REPO_NAME}flight/folder.js`,
    `${REPO_NAME}flight/freshness.js`,
    `${REPO_NAME}flight/instruments.js`,
    `${REPO_NAME}flight/marks.js`,
    `${REPO_NAME}flight/reader.js`,
    `${REPO_NAME}flight/reminders.js`,
    `${REPO_NAME}flight/split.js`,
    `${REPO_NAME}flight/pending.js`,
    `${REPO_NAME}flight/undo.js`,
    `${REPO_NAME}flight/papers.js`,
    `${REPO_NAME}flight/performance.js`,
    `${REPO_NAME}flight/places.js`,
    `${REPO_NAME}flight/routes.js`,
    `${REPO_NAME}flight/simulator.js`,
    `${REPO_NAME}flight/speech.js`,
    `${REPO_NAME}flight/statistics.js`,
    `${REPO_NAME}flight/view3d.js`,
    `${REPO_NAME}flight/scene3d.js`,
    `${REPO_NAME}flight/mesh.js`,
    `${REPO_NAME}settings/aircraft/scan.js`,
    `${REPO_NAME}tutorial/index.html`,
    `${REPO_NAME}gps.js`,
    `${REPO_NAME}flight/airfields.js`,
    `${REPO_NAME}flight/airspaces.js`,
    `${REPO_NAME}flight/brief.js`,
    `${REPO_NAME}flight/chartFacts.js`,
    `${REPO_NAME}flight/circuits.js`,
    `${REPO_NAME}flight/calculations.js`,
    `${REPO_NAME}flight/charts.js`,
    `${REPO_NAME}flight/context.js`,
    `${REPO_NAME}flight/flightData.js`,
    `${REPO_NAME}flight/flights.js`,
    `${REPO_NAME}flight/fly.js`,
    `${REPO_NAME}flight/ink.js`,
    `${REPO_NAME}flight/log.js`,
    `${REPO_NAME}flight/mapCard.js`,
    `${REPO_NAME}flight/nav.js`,
    `${REPO_NAME}flight/notes.js`,
    `${REPO_NAME}flight/phaseEditor.js`,
    `${REPO_NAME}flight/phases.js`,
    `${REPO_NAME}flight/prepare.js`,
    `${REPO_NAME}flight/plan.js`,
    `${REPO_NAME}flight/preflight.js`,
    `${REPO_NAME}flight/recorder.js`,
    `${REPO_NAME}flight/clock.js`,
    `${REPO_NAME}flight/forecastMap.js`,
    `${REPO_NAME}flight/placeForecast.js`,
    `${REPO_NAME}flight/shade.js`,
    `${REPO_NAME}flight/shadeWorker.js`,
    `${REPO_NAME}flight/sideView.js`,
    `${REPO_NAME}flight/tasks.js`,
    `${REPO_NAME}flight/terrain.js`,
    `${REPO_NAME}flight/tiles.js`,
    `${REPO_NAME}flight/weather.js`,
    `${REPO_NAME}settings/style.css`,
    `${REPO_NAME}settings/pilot/index.html`,
    `${REPO_NAME}settings/pilot/app.js`,
    `${REPO_NAME}settings/display/index.html`,
    `${REPO_NAME}settings/display/app.js`,
    `${REPO_NAME}settings/backup/index.html`,
    `${REPO_NAME}settings/backup/app.js`,
    `${REPO_NAME}settings/about/index.html`,
    `${REPO_NAME}settings/about/app.js`,
    `${REPO_NAME}settings/storage/index.html`,
    `${REPO_NAME}settings/storage/style.css`,
    `${REPO_NAME}settings/storage/app.js`,
    `${REPO_NAME}settings/storage/usage.js`,
    `${REPO_NAME}settings/storage/coverage.js`,
    `${REPO_NAME}settings/aircraft/index.html`,
    `${REPO_NAME}settings/aircraft/app.js`,
    `${REPO_NAME}settings/aircraft/form.js`,
    `${REPO_NAME}settings/aircraft/form.css`,
    `${REPO_NAME}mapManager.js`,
    `${REPO_NAME}chartCircuits.js`,
    `${REPO_NAME}chartPaths.js`,
    `${REPO_NAME}chartPoints.js`,
    `${REPO_NAME}chartGeometry.js`,
    `${REPO_NAME}storageManager.js`,
    `${REPO_NAME}manifest.json`,
    `${REPO_NAME}setup/index.html`,
    `${REPO_NAME}setup/style.css`,
    `${REPO_NAME}setup/app.js`,
    `${REPO_NAME}settings/index.html`,
    `${REPO_NAME}settings/app.js`,
    `${REPO_NAME}settings/documents/index.html`,
    `${REPO_NAME}settings/documents/style.css`,
    `${REPO_NAME}settings/documents/app.js`,
    `${REPO_NAME}settings/overlays/queue.js`,
    `${REPO_NAME}settings/overlays/edit/index.html`,
    `${REPO_NAME}settings/overlays/edit/style.css`,
    `${REPO_NAME}settings/overlays/edit/app.js`,
    `${REPO_NAME}settings/overlays/edit/chartDetection.js`,
    `${REPO_NAME}settings/overlays/edit/chartPages.js`,
    `${REPO_NAME}settings/overlays/edit/findings.js`,
    // images
    `${REPO_NAME}img/icon192.png`,
    `${REPO_NAME}img/icon512.png`,
    // Third-party MapLibre CDN assets
    'https://unpkg.com/maplibre-gl@4.5.0/dist/maplibre-gl.css',
    'https://unpkg.com/maplibre-gl@4.5.0/dist/maplibre-gl.js',
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js'
];

// The map can't start without these, so fetch them up front
const MAP_ASSETS_TO_CACHE = [
    `https://${MAP_HOST}/styles/bright`,
    `https://${MAP_HOST}/planet`
];

// 1. Install Event: Cache the App Shell
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(async (cache) => {
            //return cache.addAll(ASSETS_TO_CACHE);
            console.log("=== STARTING CACHE DEPLOYMENT ===");

            // Loop through each file individually instead of using cache.addAll()
            for (const url of ASSETS_TO_CACHE) {
                try {
                    // Try fetching and caching the asset
                    // 'reload' skips the HTTP cache, which may still hold the previous version's files
                    await cache.add(new Request(url, { cache: 'reload' }));
                    console.log(`✅ Cached successfully: ${url}`);
                } catch (err) {
                    // This will tell you EXACTLY which file path is breaking your app!
                    console.error(`❌ CRITICAL BREAK: Failed to cache asset -> "${url}". Make sure this file exists on GitHub and the casing matches perfectly!`, err);
                }
            }

            const mapCache = await caches.open(MAP_CACHE);
            for (const url of MAP_ASSETS_TO_CACHE) {
                try {
                    await mapCache.add(url);
                } catch (err) {
                    console.error(`Failed to cache map asset -> "${url}"`, err);
                }
            }

            console.log("=== CACHE DEPLOYMENT COMPLETED ===");
        })

    );
    //self.skipWaiting();
});

// 2. Activate Event: Clean old cache versions safely
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((key) => {
                    // Other projects on the same github.io origin have caches too, leave those alone
                    const isOurs = key.startsWith(CACHE_PREFIX);
                    if (isOurs && !key.startsWith(AREA_PREFIX) && ![CACHE_NAME, MAP_CACHE, TILE_CACHE, CHART_CACHE].includes(key)) return caches.delete(key);
                })
            );
        })
    );
    self.clients.claim();
});

// 3. Fetch Event
self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;

    const url = new URL(event.request.url);
    const keep = event.request.headers.get('X-Keep');
    if (keep?.startsWith(AREA_PREFIX)) {
        event.respondWith(keepTile(url, keep));
    } else if (CHART_HOSTS.includes(url.hostname)) {
        event.respondWith(respondWithChartTile(event));
    } else if (url.hostname !== MAP_HOST) {
        event.respondWith(respondFromApp(event.request, url));
    } else if (/\/\d+\/\d+\/\d+\.\w+$/.test(url.pathname)) {
        event.respondWith(respondWithTile(event, url));
    } else if (/^\/(sprites|fonts)\//.test(url.pathname)) {
        event.respondWith(respondWithMapAsset(event));
    } else {
        event.respondWith(respondWithMapConfig(event));
    }
});

// App files: cache first
async function respondFromApp(request, url) {
    const cache = await caches.open(CACHE_NAME);
    let cached;
    if (url.origin === self.location.origin) {
        // Folder links are stored as their index.html, and ?configId= etc. doesn't change the file
        const path = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname;
        cached = await cache.match(path, { ignoreSearch: true });
    } else {
        cached = await cache.match(request);
    }
    return cached || fetch(request);
}

// Sprites and fonts: cache first
async function respondWithMapAsset(event) {
    const cache = await caches.open(MAP_CACHE);
    const cached = await cache.match(event.request);
    if (cached) return cached;

    const response = await fetch(event.request);
    if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
    return response;
}

// Map style and tile index: network first, but don't hang on a weak connection
async function respondWithMapConfig(event) {
    const cache = await caches.open(MAP_CACHE);
    const cached = await cache.match(event.request);
    const controller = new AbortController();
    const timer = cached && setTimeout(() => controller.abort(), 3000);
    try {
        const response = await fetch(event.request, { signal: controller.signal });
        if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
        return response.ok || !cached ? response : cached;
    } catch (err) {
        if (cached) return cached;
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

// Tiles: the map provider puts a build date in the URL (/planet/<build>/z/x/y.pbf) and changes it regularly.
// Store tiles without it, so an older build's tile still works offline once the date has changed.
const getTileKey = (url) => url.origin + url.pathname.replace(/^\/planet\/[^/]+\//, '/planet/');

// Charts and terrain remember when they were stored
async function withDate(response) {
    const headers = { 'Content-Type': response.headers.get('Content-Type') || 'image/png', 'X-Stored': String(Date.now()) };
    return new Response(await response.blob(), { headers });
}

async function keepTile(url, name) {
    const isChart = CHART_HOSTS.includes(url.hostname);
    const response = await fetch(url.href);
    if (!response.ok) return response;
    try {
        const cache = await caches.open(name);
        await cache.put(isChart ? url.href : getTileKey(url), isChart ? await withDate(response.clone()) : response.clone());
        return response;
    } catch (err) {
        console.error('The tile could not be stored:', err);
        return new Response(null, { status: 507 }); // No space left, the page has to know
    }
}

async function findKept(key) {
    for (const name of await caches.keys()) {
        const response = name.startsWith(AREA_PREFIX) && await caches.match(key, { cacheName: name });
        if (response) return { name, response };
    }
    return null;
}

async function respondWithTile(event, url) {
    const cache = await caches.open(TILE_CACHE);
    const key = getTileKey(url);
    const cached = await cache.match(key) || (await findKept(key))?.response;
    if (cached && cached.url === event.request.url) return cached;

    try {
        const response = await fetch(event.request);
        if (response.ok) event.waitUntil(storeTile(cache, key, response.clone()));
        return response.ok || !cached ? response : cached;
    } catch (err) {
        if (cached) return cached;
        throw err;
    }
}

async function respondWithChartTile(event) {
    const cache = await caches.open(CHART_CACHE);
    const own = await cache.match(event.request);
    const kept = own ? null : await findKept(event.request);
    const cached = own || kept?.response;
    const load = async () => {
        const response = await fetch(event.request);
        if (response.ok) {
            const copy = await withDate(response.clone());
            if (!kept) await storeTile(cache, event.request, copy, MAX_CHART_TILES);
            else if (await caches.has(kept.name)) await (await caches.open(kept.name)).put(event.request, copy);
        }
        return response;
    };
    if (!cached) return load();
    if (Date.now() - cached.headers.get('X-Stored') > CHART_AGE) event.waitUntil(load().catch(() => { }));
    return cached;
}

let tilesSinceTrim = 0;
async function storeTile(cache, key, response, maxTiles = MAX_TILES) {
    await cache.put(key, response);
    // Listing the cache is slow, so only trim now and then
    if (++tilesSinceTrim < 100) return;
    tilesSinceTrim = 0;
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - maxTiles)).map(k => cache.delete(k)));
}

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

self.addEventListener('message', (event) => {
    // Check if the page is asking for the constant
    if (event.data && event.data.type === 'GET_VERSION') {
        // Send the data back to the specific tab/page that asked for it
        event.ports[0].postMessage({
            status: 'success',
            version: VERSION
        });
    }
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        // Forces the waiting service worker to become the active service worker
        self.clients.claim().then(() => {
            console.log('Service Worker successfully claimed all subfolder clients!');
        })
    );
});