// PDF.js, only loaded when a PDF has to be read. Also makes a PDF from a photo.

const PDF_JS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';

let pdfJs = null;
export function loadPdfJs() {
    pdfJs ??= new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `${PDF_JS}pdf.min.js`;
        script.crossOrigin = 'anonymous';
        script.onload = () => {
            pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDF_JS}pdf.worker.min.js`;
            resolve(pdfjsLib);
        };
        script.onerror = () => {
            pdfJs = null;
            reject(new Error('pdf.js could not be loaded'));
        };
        document.head.append(script);
    });
    return pdfJs;
}

/**
 * Draws a page, or only a part of it
 * @param {number[]|null} clip - [left, top, right, bottom] as fractions of the page
 * @param {number} size - Of the longer side in pixels
 * @returns {Promise<{ canvas: HTMLCanvasElement, width: number, height: number }>} Width and height on paper, in points
 */
export async function drawPage(page, clip, size) {
    const whole = page.getViewport({ scale: 1 });
    const [left, top, right, bottom] = clip || [0, 0, 1, 1];
    const [width, height] = [(right - left) * whole.width, (bottom - top) * whole.height];
    const scale = size / Math.max(width, height);
    const viewport = page.getViewport({ scale, offsetX: -left * whole.width * scale, offsetY: -top * whole.height * scale });
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    await page.render({ canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport }).promise;
    return { canvas, width, height };
}

/**
 * Photo as JPEG, not larger than needed
 * @returns {Promise<{ blob: Blob, width: number, height: number }>}
 */
export async function shrinkImage(file, maxSize = 2400, quality = 0.85) {
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('The picture could not be read');
    return { blob, width: canvas.width, height: canvas.height };
}

// A PDF with one page that only holds the picture, so photos of charts work like every other chart
export async function imageToPdf(file) {
    const { blob, width, height } = await shrinkImage(file);
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    const encoder = new TextEncoder();
    const parts = [];
    const offsets = [];
    let length = 0;
    const add = (data) => {
        const bytes = typeof data === 'string' ? encoder.encode(data) : data;
        parts.push(bytes);
        length += bytes.length;
    };
    const object = (number, ...content) => {
        offsets[number] = length;
        add(`${number} 0 obj\n`);
        content.forEach(add);
        add('\nendobj\n');
    };
    // Half a point for every pixel, the app draws pages at twice their size
    const [w, h] = [width / 2, height / 2];
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im Do Q`;
    add('%PDF-1.4\n');
    object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R /Resources << /XObject << /Im 5 0 R >> >> >>`);
    object(4, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    object(5, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream');
    const start = length;
    add(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
}
