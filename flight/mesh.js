// Shapes for the 3D view. All positions are [east, south, up] in meters from an origin, up is above sea level.

/**
 * Splits a polygon without holes into triangles, by cutting off one corner after the other
 * @param {Array} points - [[x, y], ...], not closed
 * @returns {Array} Indexes of the corners, three for each triangle
 */
export function triangulate(points) {
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const area = points.reduce((sum, p, i) => sum + p[0] * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * p[1], 0);
    const left = points.map((_, i) => i);
    if (area < 0) left.reverse();
    const triangles = [];
    const isEar = (i) => {
        const n = left.length;
        const [ia, ib, ic] = [left[(i + n - 1) % n], left[i], left[(i + 1) % n]];
        const [a, b, c] = [points[ia], points[ib], points[ic]];
        if (cross(a, b, c) <= 0) return false;
        return left.every((k) => {
            if (k === ia || k === ib || k === ic) return true;
            const p = points[k];
            return cross(a, b, p) < 0 || cross(b, c, p) < 0 || cross(c, a, p) < 0;
        });
    };
    while (left.length > 3) {
        let i = left.findIndex((_, k) => isEar(k));
        if (i < 0) i = 0; // Lines that touch or cross: rather a small error than an endless loop
        const n = left.length;
        triangles.push(left[(i + n - 1) % n], left[i], left[(i + 1) % n]);
        left.splice(i, 1);
    }
    if (left.length === 3) triangles.push(...left);
    return triangles;
}

export const toColor = (hex, alpha = 1) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).concat(alpha);

// Collects triangles: x, y, z, r, g, b, a for each corner
export class Solids {
    data = [];

    triangle(a, b, c, color) {
        for (const p of [a, b, c]) this.data.push(...p, ...color);
    }

    quad(a, b, c, d, color) {
        this.triangle(a, b, c, color);
        this.triangle(a, c, d, color);
    }

    /**
     * Body between two outlines with the same number of corners. The sides get different shades, so the shape is visible.
     */
    loft(from, to, color, hasEnds = true) {
        const center = (ring) => [0, 1, 2].map(i => ring.reduce((sum, p) => sum + p[i], 0) / ring.length);
        const middle = center([...from, ...to]);
        from.forEach((a, i) => {
            const k = (i + 1) % from.length;
            this.quad(a, from[k], to[k], to[i], shade([a, from[k], to[k]], middle, color));
        });
        if (!hasEnds) return;
        for (const ring of [from, to]) {
            for (let i = 1; i < ring.length - 1; i++) this.triangle(ring[0], ring[i], ring[i + 1], shade(ring, middle, color));
        }
    }

    box([x0, y0, z0], [x1, y1, z1], color) {
        const ring = (z) => [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
        this.loft(ring(z0), ring(z1), color);
    }
}

// Light from above and a little from the left
function shade([a, b, c], middle, [r, g, bl, alpha]) {
    const u = b.map((v, i) => v - a[i]);
    const v = c.map((w, i) => w - a[i]);
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const size = Math.hypot(...normal) || 1;
    const isInward = normal.reduce((sum, n, i) => sum + n * (a[i] - middle[i]), 0) < 0;
    const [x, , z] = normal.map(n => (isInward ? -n : n) / size);
    const light = 0.72 + 0.28 * z - 0.1 * x;
    return [r * light, g * light, bl * light, alpha];
}

// Collects lines with a width in pixels, that is never less than their real width in meters
export class Lines {
    data = [];

    add(a, b, color, pixels, meters = 0, isDashed = false) {
        const corner = (end, side) => this.data.push(...a, ...b, end, side, ...color, pixels, meters, isDashed ? 1 : 0);
        corner(0, -1); corner(0, 1); corner(1, 1);
        corner(0, -1); corner(1, 1); corner(1, -1);
    }

    loop(points, color, pixels, meters) {
        points.forEach((p, i) => this.add(p, points[(i + 1) % points.length], color, pixels, meters));
    }
}

/**
 * Airspace as a transparent body with clear edges
 * @param {Array} ring - [[x, y], ...], not closed
 * @param {Function} lower - (index of the corner) => height in meters, the same for upper
 */
export function addAirspace(solids, lines, ring, lower, upper, color) {
    const [r, g, b] = color;
    const bottom = ring.map((p, i) => [...p, lower(i)]);
    const top = ring.map((p, i) => [...p, upper(i)]);
    ring.forEach((_, i) => {
        const k = (i + 1) % ring.length;
        solids.quad(bottom[i], bottom[k], top[k], top[i], [r, g, b, 0.11]);
    });
    const triangles = triangulate(ring);
    for (let i = 0; i < triangles.length; i += 3) {
        const [p, q, s] = triangles.slice(i, i + 3);
        solids.triangle(bottom[p], bottom[q], bottom[s], [r, g, b, 0.07]);
        solids.triangle(top[p], top[q], top[s], [r, g, b, 0.07]);
    }
    lines.loop(bottom, [r, g, b, 0.95], 2);
    lines.loop(top, [r, g, b, 0.95], 2);
    // Only real corners, not every point of an arc
    ring.forEach((p, i) => {
        const before = ring[(i + ring.length - 1) % ring.length];
        const after = ring[(i + 1) % ring.length];
        const angle = Math.atan2(after[1] - p[1], after[0] - p[0]) - Math.atan2(p[1] - before[1], p[0] - before[0]);
        if (Math.cos(angle) < 0.9) lines.add(bottom[i], top[i], [r, g, b, 0.6], 1.5);
    });
}

/**
 * Light aircraft, nose to the north, 11 m wide. Scaled and turned when it is drawn.
 */
export function createAircraftMesh(body, accent) {
    const solids = new Solids();
    const ring = (y, width, low, high) => [[-width, y, low], [width, y, low], [width, y, high], [-width, y, high]];
    const hull = [ring(-4, 0.25, -0.3, 0.2), ring(-3, 0.55, -0.6, 0.45), ring(-1, 0.6, -0.7, 0.75), ring(1, 0.55, -0.6, 0.75), ring(4, 0.12, 0, 0.35)];
    hull.slice(1).forEach((part, i) => solids.loft(hull[i], part, body, i === 0 || i === hull.length - 2));
    const wing = (side, root, tip, span, low, color) => solids.loft(
        [[0, root[0], low], [0, root[1], low], [0, root[1], low + 0.2], [0, root[0], low + 0.2]],
        [[side * span, tip[0], low + 0.35], [side * span, tip[1], low + 0.35], [side * span, tip[1], low + 0.45], [side * span, tip[0], low + 0.45]], color);
    for (const side of [-1, 1]) {
        wing(side, [-1.4, 0.3], [-1.1, 0], 5.5, -0.55, accent);
        wing(side, [3.2, 4.2], [3.4, 4.2], 1.8, 0.15, accent);
    }
    solids.loft([[-0.08, 3, 0.3], [0.08, 3, 0.3], [0.08, 4.3, 0.3], [-0.08, 4.3, 0.3]], [[-0.05, 3.8, 1.8], [0.05, 3.8, 1.8], [0.05, 4.4, 1.8], [-0.05, 4.4, 1.8]], accent);
    return solids.data;
}
