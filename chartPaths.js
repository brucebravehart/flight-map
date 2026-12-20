// Reads the lines and areas that are drawn on a page of a PDF

const CURVE = { curveTo: 6, curveTo2: 4, curveTo3: 4 };
const known = new WeakMap(); // Reading a page takes a moment, and several readers need the same one

/**
 * @param {object} page - Of pdf.js
 * @returns {Promise<{ points: number[][], hasCurves: boolean, isFill: boolean, isLine: boolean, fill: number[], stroke: number[] }[]>}
 *   One for each part of a path. Points from the upper left corner of the page, of curves only their ends. Colors up to 255.
 */
export function readPaths(page) {
    if (!known.has(page)) known.set(page, collect(page));
    return known.get(page);
}

async function collect(page) {
    const { OPS, Util } = pdfjsLib;
    const viewport = page.getViewport({ scale: 1 });
    const { fnArray, argsArray } = await page.getOperatorList();
    const curves = new Map(Object.entries(CURVE).map(([name, count]) => [OPS[name], count]));
    const fills = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const lines = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const stack = [];
    const found = [];
    let state = { matrix: [1, 0, 0, 1, 0, 0], fill: [0, 0, 0], stroke: [0, 0, 0] };
    const set = (change) => { state = { ...state, ...change }; };
    fnArray.forEach((fn, i) => {
        const args = argsArray[i];
        if (fn === OPS.save) stack.push(state);
        else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) state = stack.pop() || state;
        else if (fn === OPS.transform) set({ matrix: Util.transform(state.matrix, args) });
        else if (fn === OPS.setFillRGBColor) set({ fill: Array.from(args) });
        else if (fn === OPS.setStrokeRGBColor) set({ stroke: Array.from(args) });
        else if (fn === OPS.paintFormXObjectBegin) {
            stack.push(state);
            if (args[0]) set({ matrix: Util.transform(state.matrix, args[0]) });
        } else if (fn === OPS.constructPath) {
            const { fill, stroke, matrix } = state;
            const isFill = fills.has(fnArray[i + 1]);
            const isLine = lines.has(fnArray[i + 1]);
            const corner = (x, y) => viewport.convertToViewportPoint(...Util.applyTransform([x, y], matrix));
            let part = null;
            const begin = (points) => { part = { points, hasCurves: false, isFill, isLine, fill, stroke }; found.push(part); };
            const [operations, values] = args;
            let k = 0;
            const take = (count) => { k += count; return values.slice(k - count, k); };
            for (const operation of operations) {
                if (operation === OPS.rectangle) {
                    const [x, y, w, h] = take(4);
                    begin([corner(x, y), corner(x + w, y), corner(x + w, y + h), corner(x, y + h)]);
                    part = null;
                } else if (operation === OPS.moveTo) begin([corner(...take(2))]);
                else if (operation === OPS.lineTo) {
                    const at = corner(...take(2));
                    part?.points.push(at);
                } else if (curves.has(operation)) {
                    const at = corner(...take(curves.get(operation)).slice(-2));
                    if (part) part.hasCurves = part.points.push(at) > 0;
                }
            }
        }
    });
    // Closed areas often end where they began
    for (const { points } of found) {
        const [first, last] = [points[0], points.at(-1)];
        if (points.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.1) points.pop();
    }
    return found;
}

// [left, top, right, bottom]
export function getBox(points) {
    const [xs, ys] = [points.map(p => p[0]), points.map(p => p[1])];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
