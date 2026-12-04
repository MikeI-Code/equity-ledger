// Copies the OCR runtime files from node_modules into public/ocr so the app serves them itself.
// Nothing is fetched from a third-party host at runtime. Run after changing the pinned versions: npm run ocr-assets
import { copyFileSync, mkdirSync } from 'node:fs';
const out = new URL('../public/ocr/', import.meta.url);
mkdirSync(out, { recursive: true });
const nm = (p) => new URL('../node_modules/' + p, import.meta.url);
const files = [
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js'],
  ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz'],
  ['pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
];
for (const [from, to] of files) { copyFileSync(nm(from), new URL(to, out)); console.log('copied', to); }
