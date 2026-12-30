// @ts-check
// node src/uploadDownload.test.js : downloading several uploaded documents as one zip.
import { downloadPlan, buildUploadsZip, downloadBar } from './uploadDownload.js';
import { readZipEntries } from './ocfImport.js';
import { asserter, company } from './testCompany.js';
import { bootApp } from './testDom.js';

const assert = asserter();
const bytes = (/** @type {string} */ s) => new TextEncoder().encode(s);
const text = (/** @type {Uint8Array} */ b) => new TextDecoder().decode(b);
const doc = (/** @type {string} */ id, /** @type {string} */ filename) => ({ id, filename, size: 10 });
const refuses = async (/** @type {() => Promise<unknown>} */ run) => {
  try {
    await run();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return '';
};

const docs = [doc('a', '01 Consent.pdf'), doc('b', '02 Agreement.pdf'), doc('c', 'Scan.PNG')];
const envelopes = /** @type {Record<string, { id: string, status: string }[]>} */ ({
  a: [{ id: 'env_new', status: 'voided' }, { id: 'env_a', status: 'completed' }],
  b: [{ id: 'env_b', status: 'sent' }],
});
const envelopesOf = (/** @type {string} */ id) => envelopes[id] || [];

// ---------- which file each document gives ----------
const plan = downloadPlan(docs, envelopesOf);
assert(plan.map((f) => f.name).join('|') === '01 Consent - signed.pdf|02 Agreement.pdf|Scan.png',
  'a fully signed document gives its signed PDF, any other its original, and the name says which');
assert(plan[0].envelopeId === 'env_a' && plan[0].kind === 'signed',
  'the completed envelope is used, not a newer voided one');
assert(plan[1].kind === 'original' && plan[2].kind === 'original',
  'a document still out for signature gives the original');

const withCertificates = downloadPlan(docs, envelopesOf, { certificates: true });
assert(withCertificates.map((f) => f.name).join('|')
  === '01 Consent - signed.pdf|01 Consent - certificate.pdf|02 Agreement.pdf|Scan.png',
'certificates come only with signed documents');

const clash = downloadPlan([doc('x', 'Same.pdf'), doc('y', 'same.pdf'), doc('z', '../e:vil/..\\name.pdf')], () => []);
assert(clash[0].name === 'Same.pdf' && clash[1].name === 'same (2).pdf',
  'two files with one name both stay in the zip');
assert(!/[\\/:]|\.\./.test(clash[2].name), 'a hostile file name cannot leave the folder it is unpacked in');
const long = 'Written Consent of the Sole Director and the Sole Stockholder (Rescission of Awards) - Example Company';
assert(downloadPlan([doc('l', `${long}.pdf`)], () => [])[0].name === `${long}.pdf`,
  'a long legal title is not cut short');

// ---------- the zip ----------
const load = {
  original: async (/** @type {string} */ id) => bytes(`original ${id}`),
  signed: async (/** @type {string} */ id, /** @type {string} */ kind) => bytes(`${kind} ${id}`),
};
const zip = await buildUploadsZip(withCertificates, load, '2026-12-30');
const opened = async (/** @type {Uint8Array} */ packed) => new Map((await readZipEntries(packed))
  .map((entry) => /** @type {[string, string]} */ ([entry.name, text(entry.bytes)])));
const files = await opened(zip);
const read = (/** @type {string} */ name) => files.get(name);
assert(read('01 Consent - signed.pdf') === 'signed env_a'
  && read('01 Consent - certificate.pdf') === 'certificate env_a'
  && read('02 Agreement.pdf') === 'original b' && read('Scan.png') === 'original c',
'every file is in the zip with its own content');

const oneGone = async (/** @type {string} */ id) => {
  if (id === 'b') throw new Error('gone');
  return bytes(id);
};
const missing = await refuses(() => buildUploadsZip(plan, { ...load, original: oneGone }, '2026-12-30'));
assert(missing.includes('02 Agreement.pdf') && /nothing was downloaded/i.test(missing),
  'one missing file stops the zip and is named');
assert((await refuses(() => buildUploadsZip([], load, '2026-12-30'))) !== '', 'nothing chosen is refused');

let live = 0;
let most = 0;
const counted = async (/** @type {string} */ id) => {
  live += 1;
  most = Math.max(most, live);
  await new Promise((resolve) => setImmediate(resolve));
  live -= 1;
  return bytes(id);
};
const dozen = Array.from({ length: 12 }, (_, i) => doc(`d${i}`, `${i}.pdf`));
await buildUploadsZip(downloadPlan(dozen, () => []), { ...load, original: counted }, '2026-12-30');
assert(most > 1 && most <= 4, 'files are fetched a few at a time');

// ---------- the bar above the table ----------
assert(/disabled/.test(downloadBar({ chosen: 0, certificates: false, loading: false })),
  'nothing chosen: the button is off');
const ready = downloadBar({ chosen: 3, certificates: true, loading: false });
assert(ready.includes('Download selected (3)') && !/<button[^>]*disabled/.test(ready)
  && /data-upcert checked/.test(ready), 'the button counts what is chosen');
assert(/<button[^>]*disabled/.test(downloadBar({ chosen: 3, certificates: false, loading: true })),
  'while signature statuses load the button is off, so an original is never taken for a signed copy');

// ---------- the page ----------
/** IndexedDB as far as docStore.js reads it. */
function documentsDb(/** @type {any[]} */ rows) {
  const request = (/** @type {() => unknown} */ work) => {
    const made = /** @type {any} */ ({});
    setImmediate(() => {
      made.result = work();
      made.onsuccess?.();
    });
    return made;
  };
  const table = {
    index: () => ({ getAll: () => request(() => rows) }),
    get: (/** @type {string} */ key) => request(() => rows.find((row) => row.key.endsWith(`|${key.split('|')[1]}`))),
  };
  const transaction = () => {
    const made = /** @type {any} */ ({ objectStore: () => table });
    Object.defineProperty(made, 'oncomplete', {
      set: (/** @type {() => void} */ done) => {
        setImmediate(done);
      },
    });
    return made;
  };
  return { open: () => request(() => ({ close() {}, transaction })) };
}
const stored = (/** @type {string} */ id, /** @type {string} */ filename) => ({
  key: `ada@example.test|${id}`,
  bytes: bytes(`file ${id}`),
  record: {
    id, filename, mime: 'application/pdf', type: 'other', uploadedAt: 1, uploadedBy: 'ada@example.test',
    status: 'filed',
  },
});
const app = await bootApp(company({ company: { name: 'Acme Test Inc.', incorporated: '2023-01-01' } }));
const rows = [stored('one', 'One.pdf'), stored('two', 'Two.pdf'), stored('three', 'Three.pdf')];
Object.assign(globalThis, { indexedDB: documentsDb(rows) });
const until = async (/** @type {() => unknown} */ done, /** @type {string} */ what) => {
  for (let turn = 0; turn < 2000 && !done(); turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert(done(), what);
};
app.show('#/documents');
await until(() => app.app.innerHTML.includes('data-uppick="three"'), 'every uploaded document has a tick box');
await app.change({ dataset: { uppick: 'one' }, checked: true });
await app.change({ dataset: { uppick: 'three' }, checked: true });
app.show('#/documents');
assert(/data-uppick="one"[^>]*checked/.test(app.app.innerHTML)
  && !/data-uppick="two"[^>]*checked/.test(app.app.innerHTML)
  && app.app.innerHTML.includes('Download selected (2)'), 'the ticks survive a redraw');
await app.click({ docimp: 'zip' });
await until(() => app.record.downloads.length, 'the zip is saved');
const blob = app.record.blobs[app.record.blobs.length - 1];
const saved = await opened(new Uint8Array(await blob.arrayBuffer()));
assert(/^Acme Test Inc - documents \d{4}-\d\d-\d\d\.zip$/.test(app.record.downloads[0]),
  'the zip is named after the company and the day');
assert([...saved.keys()].join('|') === 'One.pdf|Three.pdf' && saved.get('Three.pdf') === 'file three',
  'it holds the ticked documents and no other');
await app.change({ dataset: { upall: '' }, checked: true });
app.show('#/documents');
assert(app.app.innerHTML.includes('Download selected (3)'), 'select all takes every document');

// ---------- signature statuses that cannot be checked ----------
const { confirmStatuses } = await import('./signsync.js');
const answer = (/** @type {() => unknown} */ config) => Object.assign(globalThis, {
  fetch: async () => ({ ok: true, json: async () => config() }),
});
assert(/nothing was downloaded/i.test(await refuses(confirmStatuses)), 'no answer from the server stops the download');
answer(() => ({ configured: true, signudocOrigin: 'https://sign.example.test' }));
assert(/nothing was downloaded/i.test(await refuses(confirmStatuses)), 'so do statuses that were never read');
