// Turns a tile of terrain heights into a transparent picture with light and shadow. Runs beside the app, so the map
// and the displays never wait for it.

const SIZE = 256;
const LIGHT = { azimuth: 320, altitude: 45 }; // Degrees. The direction was measured in the official ICAO chart.
const DETAIL_ZOOM = 10; // Below it the slopes are flattened by the size of the pixels, so they are raised a little
const DARK = { strength: 0.45, max: 0.4 };
const BRIGHT = { strength: 0.6, max: 0.4 };
const RAD = Math.PI / 180;

const canvas = new OffscreenCanvas(SIZE, SIZE);
const context = canvas.getContext('2d', { willReadFrequently: true });

async function readHeights(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Terrain: ${response.status}`);
    // The colors are numbers, so nothing may correct them
    const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    context.drawImage(image, 0, 0);
    image.close();
    const pixels = context.getImageData(0, 0, SIZE, SIZE).data;
    const heights = new Float32Array(SIZE * SIZE);
    // The bottom of the sea is not shown
    for (let i = 0, k = 0; i < heights.length; i++, k += 4) heights[i] = Math.max(0, pixels[k] * 256 + pixels[k + 1] + pixels[k + 2] / 256 - 32768);
    return heights;
}

function shade(heights, z, y) {
    const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
    const meters = (2 * Math.PI * 6378137 * Math.cos(latitude)) / (SIZE * 2 ** z);
    const factor = 1.35 ** Math.max(0, DETAIL_ZOOM - z) / meters;
    const flat = Math.sin(LIGHT.altitude * RAD);
    const east = Math.sin(LIGHT.azimuth * RAD) * Math.cos(LIGHT.altitude * RAD);
    const north = Math.cos(LIGHT.azimuth * RAD) * Math.cos(LIGHT.altitude * RAD);
    const image = new ImageData(SIZE, SIZE);
    for (let row = 0, i = 0; row < SIZE; row++) {
        const up = row > 0 ? SIZE : 0;
        const down = row < SIZE - 1 ? SIZE : 0;
        for (let column = 0; column < SIZE; column++, i++) {
            const left = column > 0 ? 1 : 0;
            const right = column < SIZE - 1 ? 1 : 0;
            const toEast = ((heights[i + right] - heights[i - left]) / (left + right)) * factor;
            const toNorth = ((heights[i - up] - heights[i + down]) / ((up + down) / SIZE)) * factor;
            // 0 on flat ground, so the plains keep the color of the map
            const light = (flat - toEast * east - toNorth * north) / Math.sqrt(1 + toEast * toEast + toNorth * toNorth) / flat - 1;
            const { strength, max } = light < 0 ? DARK : BRIGHT;
            const k = i * 4;
            image.data[k] = image.data[k + 1] = image.data[k + 2] = light < 0 ? 0 : 255;
            image.data[k + 3] = Math.min(max, Math.abs(light) * strength) * 255;
        }
    }
    return image;
}

self.onmessage = async ({ data: { id, url, z, y } }) => {
    try {
        const image = await createImageBitmap(shade(await readHeights(url), z, y));
        self.postMessage({ id, image }, [image]);
    } catch (err) {
        self.postMessage({ id, error: err.message });
    }
};
