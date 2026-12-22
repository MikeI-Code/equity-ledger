// Reads text out of a chosen PDF or image, entirely in the browser. This file is thin glue: the decision
// logic and text clean-up are in ocrText.js (tested). It is imported lazily from main.js only when a file is
// chosen, and it loads pdf.js and tesseract.js lazily as well, so none of it is in the main bundle.
//
// Every runtime asset is served from this app's own origin (public/ocr/), never from a CDN, because these
// documents are confidential and the server may have no internet access:
//   worker.min.js, tesseract-core-*-lstm.wasm.js, eng.traineddata.gz, pdf.worker.min.mjs
import { choosePageSource } from './ocrText.js';

const OCR_DPI = 300;
const MAX_SIDE = 7000; // keeps a huge page from exhausting canvas memory
export const ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';

const assetBase = () => new URL('./ocr/', document.baseURI).href;
const abortError = () => new DOMException('Cancelled', 'AbortError');

// onProgress({ message, pct }) where pct is 0-100 or null when unknown. signal is an AbortSignal for Cancel.
export async function extractText(file, { onProgress = () => {}, signal } = {}) {
  const base = assetBase();
  let worker = null, current = { page: 0, pages: 1 };
  const check = () => { if (signal?.aborted) throw abortError(); };
  // Terminating the worker leaves its pending job unsettled, so every long wait is raced against Cancel.
  const cancelled = new Promise((_, rej) => { if (signal?.aborted) rej(abortError()); else signal?.addEventListener('abort', () => rej(abortError()), { once: true }); });
  cancelled.catch(() => {});
  const guard = (p) => Promise.race([p, cancelled]);
  const say = (message, pct = null) => onProgress({ message, pct });

  // The tesseract worker is only created when a page actually needs OCR.
  const ocr = async (image) => {
    if (!worker) {
      say('Loading the text recognition engine…');
      const { createWorker } = await guard(import('tesseract.js'));
      check();
      const made = createWorker('eng', 1, {
        workerPath: base + 'worker.min.js', corePath: base, langPath: base, workerBlobURL: false, gzip: true, cacheMethod: 'none',
        logger: (m) => { if (m.status === 'recognizing text') say(pageLabel(current) + ' (recognizing text)', Math.round(m.progress * 100)); },
      });
      made.then((w) => { if (signal?.aborted) w.terminate().catch(() => {}); }, () => {});
      worker = await guard(made);
      check();
    }
    const { data } = await guard(worker.recognize(image));
    return data.text;
  };
  const onAbort = () => { if (worker) worker.terminate().catch(() => {}); };
  signal?.addEventListener('abort', onAbort);

  try {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      current = { page: 1, pages: 1 };
      say('Reading the image…', 0);
      const text = await ocr(file);
      check();
      return { text, pages: [{ source: 'ocr' }] };
    }
    const pdfjs = await import('pdfjs-dist/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
    check();
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    const pdf = await guard(task.promise);
    const parts = [], pages = [];
    try {
      for (let n = 1; n <= pdf.numPages; n++) {
        check();
        current = { page: n, pages: pdf.numPages };
        say(pageLabel(current) + '…', 0);
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        const layer = content.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('');
        if (choosePageSource(layer) === 'text') { parts.push(layer); pages.push({ source: 'text' }); page.cleanup(); continue; }
        const base1 = page.getViewport({ scale: 1 });
        const scale = Math.min(OCR_DPI / 72, MAX_SIDE / Math.max(base1.width, base1.height));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        await guard(page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise);
        check();
        parts.push(await ocr(canvas)); pages.push({ source: 'ocr' });
        canvas.width = canvas.height = 0; page.cleanup();
      }
    } finally { task.destroy(); }
    check();
    return { text: parts.join('\n\n'), pages };
  } catch (e) {
    if (signal?.aborted) throw abortError();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (worker) await worker.terminate().catch(() => {}); // free the worker and its memory
  }
}

const pageLabel = ({ page, pages }) => pages > 1 ? `Reading page ${page} of ${pages}` : 'Reading the page';

// A PDF opened for showing on screen: {numPages, getPage(n), destroy()}. The bytes are copied (pdf.js may take them over).
export async function openPdf(bytes) {
  const pdfjs = await import('pdfjs-dist/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = assetBase() + 'pdf.worker.min.mjs';
  const task = pdfjs.getDocument({ data: Uint8Array.from(bytes) });
  const pdf = await task.promise;
  return { numPages: pdf.numPages, getPage: (n) => pdf.getPage(n), destroy: () => task.destroy() };
}

// The text layer of a PDF and nothing else (no text recognition). For machine-made PDFs such as a SignuDoc certificate of
// completion, whose text is drawn as text. The bytes are copied because pdf.js may take ownership of what it is given.
export async function readPdfTextLayer(bytes, { maxPages = 80 } = {}) {
  const pdfjs = await import('pdfjs-dist/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = assetBase() + 'pdf.worker.min.mjs';
  const task = pdfjs.getDocument({ data: Uint8Array.from(bytes) });
  try {
    const pdf = await task.promise, parts = [];
    for (let n = 1; n <= Math.min(pdf.numPages, maxPages); n++) {
      const page = await pdf.getPage(n); const content = await page.getTextContent();
      parts.push(content.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('')); page.cleanup();
    }
    return parts.join('\n\n');
  } finally { task.destroy(); }
}
