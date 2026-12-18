// Loads the maps and the terrain along the route, so the service worker stores them for use without a connection

import { toMercator } from './../chartGeometry.js';
import { toast } from './../ui.js';
import { app } from './context.js';
import { destination, samplePath } from './nav.js';
import { TERRAIN_ZOOM, terrainUrl } from './terrain.js';

const PARALLEL = 6;

export async function storeRouteOffline(element) {
    if (!navigator.serviceWorker?.controller) {
        toast('This browser can\'t store maps. Install the app on the home screen.', { type: 'error' });
        return;
    }
    const label = element.lastChild;
    const text = label.textContent;
    element.disabled = true;
    const urls = getUrls();
    let done = 0;
    let failed = 0;
    const work = async () => {
        while (urls.length) {
            try {
                const response = await fetch(urls.pop());
                // Outside Switzerland there is no ICAO chart (400, 404), that is not a failure
                if (response.status >= 500) failed++;
                await response.arrayBuffer();
            } catch {
                failed++;
            }
            done++;
            label.textContent = `Storing… ${Math.round((done / (done + urls.length)) * 100)}%`;
        }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
    label.textContent = text;
    element.disabled = false;
    if (failed) toast(`${failed} map parts could not be loaded. Try again.`, { type: 'error' });
    else toast('Maps and terrain of this route are stored');
}

function getUrls() {
    const { route, alternate } = app.flight;
    const way = samplePath(alternate ? [...route, alternate] : route, 2);
    const ends = [route[0], route.at(-1), ...(alternate ? [alternate] : [])];
    const urls = new Set();
    const add = (points, zoom, width, getUrl) => {
        for (const point of points) {
            for (const offset of [null, 0, 45, 90, 135, 180, 225, 270, 315]) {
                const p = offset === null ? point : destination(point, offset, width);
                const [x, y] = toMercator([p.lng, p.lat]).map(v => Math.floor(v * 2 ** zoom));
                urls.add(getUrl(zoom, x, y));
            }
        }
    };
    const base = app.map.getBaseTileUrl();
    if (base) {
        for (let zoom = 5; zoom <= 11; zoom++) add(way, zoom, 5, base);
        for (let zoom = 12; zoom <= 14; zoom++) add(ends, zoom, 1, base);
    }
    for (let zoom = 7; zoom <= 12; zoom++) add(way, zoom, zoom < 12 ? 5 : 2, app.map.getChartTileUrl);
    add(way, TERRAIN_ZOOM, 5, (zoom, x, y) => terrainUrl(x, y));
    return [...urls];
}
