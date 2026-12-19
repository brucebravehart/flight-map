// Layer of the map that draws the shapes of the 3D view at their real altitude above sea level. The layers of MapLibre
// can't do that: they measure from the ground below each part, which bends everything that is in the air over a slope.

const SOLID = {
    stride: 7,
    attributes: [['a_position', 3], ['a_color', 4]],
    vertex: `
        uniform mat4 u_matrix;
        attribute vec3 a_position;
        attribute vec4 a_color;
        varying vec4 v_color;
        void main() {
            v_color = a_color;
            gl_Position = u_matrix * vec4(a_position, 1.0);
        }`,
    fragment: `
        precision mediump float;
        varying vec4 v_color;
        void main() { gl_FragColor = vec4(v_color.rgb * v_color.a, v_color.a); }`
};

// Two triangles for each line, as wide on the screen as wanted. Dashes have the same length on the screen at every distance.
const LINE = {
    stride: 15,
    attributes: [['a_from', 3], ['a_to', 3], ['a_corner', 2], ['a_color', 4], ['a_width', 2], ['a_dashed', 1]],
    vertex: `
        uniform mat4 u_matrix;
        uniform vec2 u_size;
        uniform float u_scale;
        attribute vec3 a_from;
        attribute vec3 a_to;
        attribute vec2 a_corner;
        attribute vec4 a_color;
        attribute vec2 a_width;
        attribute float a_dashed;
        varying vec4 v_color;
        varying vec3 v_dash;
        void main() {
            v_color = a_color;
            vec4 a = u_matrix * vec4(a_from, 1.0);
            vec4 b = u_matrix * vec4(a_to, 1.0);
            float near = 1.0;
            if (a.w < near && b.w < near) {
                gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                return;
            }
            if (a.w < near) a = mix(b, a, (b.w - near) / (b.w - a.w));
            if (b.w < near) b = mix(a, b, (a.w - near) / (a.w - b.w));
            vec4 p = a_corner.x < 0.5 ? a : b;
            vec2 way = (b.xy / b.w - a.xy / a.w) * u_size;
            vec2 side = length(way) > 0.0 ? normalize(vec2(-way.y, way.x)) : vec2(1.0, 0.0);
            float width = max(a_width.x, a_width.y * u_scale / p.w);
            p.xy += side * a_corner.y * width / u_size * p.w;
            // Pixels along the line. Times w and divided by it again, or the perspective would stretch the dashes.
            v_dash = vec3(a_corner.x * length(way) * 0.5 * p.w, p.w, a_dashed);
            gl_Position = p;
        }`,
    fragment: `
        precision highp float;
        varying vec4 v_color;
        varying vec3 v_dash;
        void main() {
            if (v_dash.z > 0.5 && mod(v_dash.x / v_dash.y, 13.0) > 8.0) discard;
            gl_FragColor = vec4(v_color.rgb * v_color.a, v_color.a);
        }`
};

// Column by column, like WebGL
function multiply(a, b) {
    const out = new Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return out;
}
const move = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const scale = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const rotate = (angle) => [Math.cos(angle), Math.sin(angle), 0, 0, -Math.sin(angle), Math.cos(angle), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export class Scene3d {
    id = 'view3d-scene';
    type = 'custom';
    renderingMode = '3d';
    parts = new Map(); // name -> { data, origin, isLine, isTransparent, buffer, model }

    /**
     * @param {Function} onFrame - Called after every drawn picture, for the labels
     */
    constructor(onFrame) {
        this.onFrame = onFrame;
    }

    onAdd(map, gl) {
        this.map = map;
        const compile = (type, source) => {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            return shader;
        };
        this.programs = [SOLID, LINE].map(({ vertex, fragment, attributes, stride }) => {
            const program = gl.createProgram();
            gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
            gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`3D view: ${gl.getProgramInfoLog(program)}`);
            const uniform = (name) => gl.getUniformLocation(program, name);
            return {
                program, stride, matrix: uniform('u_matrix'), size: uniform('u_size'), scale: uniform('u_scale'),
                attributes: attributes.map(([name, length]) => ({ place: gl.getAttribLocation(program, name), length }))
            };
        });
        // Also after the view was switched off and on again
        for (const part of this.parts.values()) Object.assign(part, { buffer: null, isNew: true });
    }

    /**
     * @param {Array} data - Of Solids or Lines
     * @param {{ lng, lat }} origin - Where x and y are 0
     */
    set(name, data, origin, { isLine = false, isTransparent = false } = {}) {
        const old = this.parts.get(name);
        this.parts.set(name, { isLine, isTransparent, buffer: old?.buffer, model: old?.model, origin: toOrigin(origin), data: new Float32Array(data), isNew: true });
        this.map?.triggerRepaint();
    }

    // Moves a part without sending its shape again
    place(name, { lng, lat, altitude, direction, size }) {
        const part = this.parts.get(name);
        if (!part) return;
        part.origin = toOrigin({ lng, lat });
        part.model = multiply(multiply(move(0, 0, altitude), rotate((direction * Math.PI) / 180)), scale(size, size, size));
    }

    // From meters around the origin to the screen. "elevation" is the ground in the middle of the map, where MapLibre has its zero.
    getMatrix({ x, y, unit }, matrix = this.map.transform.customLayerMatrix()) {
        const { transform } = this.map;
        const up = maplibregl.MercatorCoordinate.fromLngLat(transform.center, 1).z;
        return multiply(multiply(matrix, move(x, y, 0)), multiply(scale(unit, unit, up), move(0, 0, -transform.elevation)));
    }

    /**
     * @returns {{ x, y, distance }|null} Pixels on the map, null behind the camera
     */
    project({ lng, lat, altitude }) {
        const m = this.getMatrix(toOrigin({ lng, lat }));
        const [x, y, , w] = [0, 1, 2, 3].map(r => m[8 + r] * altitude + m[12 + r]);
        if (w <= 0) return null;
        const { clientWidth, clientHeight } = this.map.getCanvas();
        return { x: ((x / w + 1) / 2) * clientWidth, y: ((1 - y / w) / 2) * clientHeight, distance: w };
    }

    render(gl, matrix) {
        gl.disable(gl.CULL_FACE);
        const draw = (isTransparent) => {
            for (const part of this.parts.values()) {
                if (part.isTransparent !== isTransparent || !part.data.length) continue;
                const { program, stride, attributes, ...uniforms } = this.programs[part.isLine ? 1 : 0];
                part.buffer ??= gl.createBuffer();
                gl.useProgram(program);
                gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
                if (part.isNew) gl.bufferData(gl.ARRAY_BUFFER, part.data, gl.DYNAMIC_DRAW);
                part.isNew = false;
                const placed = this.getMatrix(part.origin, matrix);
                gl.uniformMatrix4fv(uniforms.matrix, false, new Float32Array(part.model ? multiply(placed, part.model) : placed));
                if (part.isLine) {
                    const { width, height } = gl.canvas;
                    const ratio = width / gl.canvas.clientWidth;
                    const { center, cameraToCenterDistance, worldSize } = this.map.transform;
                    gl.uniform2f(uniforms.size, width / ratio, height / ratio);
                    gl.uniform1f(uniforms.scale, cameraToCenterDistance * worldSize * maplibregl.MercatorCoordinate.fromLngLat(center, 1).z);
                }
                let offset = 0;
                for (const { place, length } of attributes) {
                    gl.enableVertexAttribArray(place);
                    gl.vertexAttribPointer(place, length, gl.FLOAT, false, stride * 4, offset * 4);
                    offset += length;
                }
                gl.drawArrays(gl.TRIANGLES, 0, part.data.length / stride);
                for (const { place } of attributes) gl.disableVertexAttribArray(place);
            }
        };
        draw(false);
        gl.depthMask(false); // What is transparent hides nothing
        draw(true);
        this.onFrame();
    }
}

function toOrigin({ lng, lat }) {
    const p = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], 1);
    return { x: p.x, y: p.y, unit: p.z };
}
