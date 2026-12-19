// Shared maths for placing a chart page on the map.
// Used by the main map and the overlay editor, so both always draw a chart in the same place.
//
// Page positions are fractions of the page: [0, 0] is the top left, [1, 1] the bottom right.
// Map positions are [lng, lat]. "aspect" is page width / page height.

const EARTH_CIRCUMFERENCE = 40075016.686;
const toRad = (degrees) => (degrees * Math.PI) / 180;

// Web Mercator, 0..1 across the world, y pointing down like the page
export function toMercator([lng, lat]) {
    return [
        (lng + 180) / 360,
        (1 - Math.log(Math.tan(Math.PI / 4 + toRad(lat) / 2)) / Math.PI) / 2
    ];
}

export function fromMercator([x, y]) {
    return [x * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI];
}

// Swiss grid LV95 [easting, northing] <-> [lng, lat]
// Approximate formulas by swisstopo, good to about 1 m within Switzerland
export function toSwissGrid([lng, lat]) {
    const l = (lng * 3600 - 26782.5) / 10000;
    const p = (lat * 3600 - 169028.66) / 10000;
    return [
        2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p ** 2 - 44.54 * l ** 3,
        1200147.07 + 308807.95 * p + 3745.25 * l ** 2 + 76.63 * p ** 2 - 194.56 * l ** 2 * p + 119.79 * p ** 3
    ];
}

export function fromSwissGrid([easting, northing]) {
    const y = (easting - 2600000) / 1e6;
    const x = (northing - 1200000) / 1e6;
    return [
        (2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x ** 2 - 0.0436 * y ** 3) / 0.36,
        (16.9023892 + 3.238272 * x - 0.270978 * y ** 2 - 0.002528 * x ** 2 - 0.0447 * y ** 2 * x - 0.014 * x ** 3) / 0.36
    ];
}

// A chart on the Swiss grid: { origin: [easting, northing] of the top left page corner, size: [width, height] in meters }
export function gridPosition({ origin, size }, [x, y]) {
    return [origin[0] + x * size[0], origin[1] - y * size[1]];
}

export function getGridCorners(grid) {
    return [[0, 0], [1, 0], [1, 1], [0, 1]].map(p => fromSwissGrid(gridPosition(grid, p)));
}

/**
 * Places a page of known size on the Swiss grid. Size and direction are fixed, only the position is
 * averaged, so a single landmark is enough.
 */
export function fitSwissChart(points, size) {
    if (!points.length) return null;
    const origins = points.map(({ page: [x, y], map }) => {
        const [easting, northing] = toSwissGrid(map);
        return [easting - x * size[0], northing + y * size[1]];
    });
    const origin = [0, 1].map(k => origins.reduce((sum, o) => sum + o[k], 0) / origins.length);
    const grid = { origin, size };
    return {
        grid,
        corners: getGridCorners(grid),
        errors: origins.map(o => Math.hypot(o[0] - origin[0], o[1] - origin[1]))
    };
}

/**
 * Places a page with north at the top from one landmark and its size
 * @param {{ page: number[], map: number[] }} point
 * @param {number[]} size - Width and height of the page in meters on the ground
 */
export function fitScaledChart({ page: [x, y], map }, [width, height]) {
    const [mx, my] = toMercator(map);
    const perMeter = 1 / (EARTH_CIRCUMFERENCE * Math.cos(toRad(map[1])));
    return {
        corners: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([cx, cy]) => fromMercator([mx + (cx - x) * width * perMeter, my + (cy - y) * height * perMeter])),
        errors: [0]
    };
}

/**
 * Corners (top left, top right, bottom right, bottom left) of a stored chart config
 */
export function getChartCorners(config, aspect) {
    if (config.grid) return getGridCorners(config.grid);
    const fit = config.points && fitChart(config.points, aspect);
    return fit ? fit.corners : getManualCorners(config, aspect);
}

/**
 * Corners from a manual placement. Scale is half the longer page side, in degrees of latitude.
 */
export function getManualCorners({ center: [cx, cy], scale, orientation }, aspect) {
    const rad = toRad(orientation);
    const halfWidth = scale * Math.min(1, aspect);
    const halfHeight = scale / Math.max(1, aspect);
    const lngStretch = Math.cos(toRad(cy));

    return [
        [-halfWidth, halfHeight],
        [halfWidth, halfHeight],
        [halfWidth, -halfHeight],
        [-halfWidth, -halfHeight]
    ].map(([x, y]) => [
        cx + (x * Math.cos(rad) - y * Math.sin(rad)) / lngStretch,
        cy + x * Math.sin(rad) + y * Math.cos(rad)
    ]);
}

/**
 * Best fit (least squares) of a page onto the map from matched landmarks.
 * Only moves, turns and resizes the page. Charts are drawn to one scale in every direction,
 * so allowing any stretching would only turn small tapping errors into distortion.
 *
 * @param {{page: number[], map: number[]}[]} points - At least two matched landmarks
 * @returns {object|null} null if the points can't place the page
 */
export function fitChart(points, aspect) {
    if (points.length < 2) return null;

    // Page in units of its height, so both axes have the same length unit
    const from = points.map(({ page: [x, y] }) => [x * aspect, y]);
    const to = points.map(({ map }) => toMercator(map));
    const mean = (list, axis) => list.reduce((sum, p) => sum + p[axis], 0) / list.length;
    const [fx, fy, tx, ty] = [mean(from, 0), mean(from, 1), mean(to, 0), mean(to, 1)];

    let a = 0, b = 0, spread = 0;
    from.forEach(([x, y], i) => {
        const [px, py, mx, my] = [x - fx, y - fy, to[i][0] - tx, to[i][1] - ty];
        a += px * mx + py * my;
        b += px * my - py * mx;
        spread += px * px + py * py;
    });
    // Landmarks on (nearly) the same spot say nothing about size and direction
    if (spread < 1e-6 || Math.hypot(a, b) === 0) return null;
    a /= spread;
    b /= spread;

    const place = ([x, y]) => [
        tx + a * (x - fx) - b * (y - fy),
        ty + b * (x - fx) + a * (y - fy)
    ];
    const center = fromMercator(place([aspect / 2, 0.5]));

    return {
        corners: [[0, 0], [aspect, 0], [aspect, 1], [0, 1]].map(p => fromMercator(place(p))),
        // Distance between each landmark on the chart and on the map, in meters
        errors: from.map((p, i) => {
            const [x, y] = place(p);
            return Math.hypot(x - to[i][0], y - to[i][1]) * EARTH_CIRCUMFERENCE * Math.cos(toRad(points[i].map[1]));
        }),
        // The same placement as manual values
        center,
        scale: (Math.hypot(a, b) * Math.max(1, aspect) / 2) * 360 * Math.cos(toRad(center[1])),
        orientation: (-Math.atan2(b, a) * 180) / Math.PI
    };
}
