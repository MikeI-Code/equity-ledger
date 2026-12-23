// @ts-check
// The Word templates page, driven through the app: a template with an unknown field is refused and listed, a good one
// is kept, filled for awards, previewed, downloaded, and sent for signature once.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { company, tx } from './testCompany.js';
import { docx, para, row } from './testDocx.js';
import { openOfficeZip } from './officeZip.js';
import { checkSave } from './ledgerCheck.js';

const RealFormData = globalThis.FormData;

/** IndexedDB as far as wordStore.js uses it. */
function fakeIndexedDb() {
  const files = new Map();
  const request = (/** @type {() => unknown} */ work) => {
    const made = /** @type {any} */ ({});
    setImmediate(() => {
      made.result = work();
      made.onupgradeneeded?.();
      made.onsuccess();
    });
    return made;
  };
  const table = {
    add: (/** @type {unknown} */ value, /** @type {string} */ key) => request(() => files.set(key, value) && key),
    get: (/** @type {string} */ key) => request(() => files.get(key)),
  };
  const db = { createObjectStore() {}, close() {}, transaction: () => ({ objectStore: () => table }) };
  return { open: () => request(() => db), files };
}

const grant = (/** @type {string} */ id, /** @type {string} */ holderId) => tx(id, 'grant', '2024-01-01', {
  label: id.toUpperCase(), holderId, poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 4800, strike: 0.25,
  vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 12,
});
const start = company({
  company: { name: 'Acme Test Inc.', incorporated: '2023-01-01',
    signatories: [{ name: 'Cy Example', title: 'President', email: 'cy@example.test' }] },
  stakeholders: [{ id: 'ada', name: 'Ada Example', email: 'ada@example.test', address: '1 Test Way' },
    { id: 'bo', name: 'Bo Example' }],
  pools: [{ id: 'plan', name: 'Acme Plan', classId: 'common' }],
  ledger: [tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 10000 }), grant('g1', 'ada'),
    grant('g2', 'bo')],
});

const app = await bootApp(start);
const idb = fakeIndexedDb();
Object.assign(globalThis, { indexedDB: idb });
const html = () => app.app.innerHTML;
/** Waits for work that runs on after the event was handled. */
const until = async (/** @type {() => unknown} */ done, /** @type {string} */ what) => {
  for (let turn = 0; turn < 2000 && !done(); turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert(done(), `${what}\n${html().slice(-3000)}`);
};
const file = (/** @type {Uint8Array} */ bytes) => /** @type {any} */ (
  { name: 'agreement.docx', size: bytes.length, arrayBuffer: async () => bytes.slice().buffer });
const upload = (/** @type {Uint8Array} */ bytes) => app.submit({ form: 'word-upload' },
  { name: 'Option agreement', purpose: 'option_agreement', templateId: '', file: file(bytes) });
const templates = () => /** @type {any[]} */ (app.data().wordTemplates || []);

app.show('#/word-templates');
await upload(docx(para('{{holder.nickname}} and {{vesting.date}}')));
await until(() => html().includes('was not saved'), 'refused');
assert(html().includes('{{holder.nickname}} is not a field') && html().includes('must be in a table row'));
assert.equal(templates().length, 0);
assert.equal(idb.files.size, 0, 'a refused file is not kept');

const template = docx(para('{{company.name}} grants {{holder.name}} of {{holder.address}} {{award.shares}} options '
  + 'at {{award.price}}.') + `<w:tbl>${row(['{{vesting.date}}', '{{vesting.shares}}'])}</w:tbl>`
  + para('{{signature.holder}}'));
await upload(template);
await until(() => templates().length === 1, 'saved');
const saved = templates()[0];
assert.equal(saved.versions[0].number, 1);
assert(saved.versions[0].fields.includes('award.price') && saved.versions[0].sha256.length === 64);
assert.deepEqual(checkSave(start, app.data()), [], 'the save check accepts it');

app.show(`#/word-template/${saved.id}`);
await app.submit({ form: 'word-make', id: saved.id }, { record: ['g1', 'g2'] });
await until(() => html().includes('Preview'), 'made');
assert(html().includes('Not made. Fill these in first') && html().includes('<li>Address</li>'),
  'Bo has no address, so nothing is made for Bo');

await app.click({ act: 'word-preview', index: '0' });
assert(html().includes('Acme Test Inc. grants Ada Example of 1 Test Way 4,800 options at $0.25.'), html());
assert(html().includes('<td>2025-01-01</td><td>1,200</td>') && html().includes('layout is simplified'));

app.record.downloads.length = 0;
app.record.blobs.length = 0;
await app.click({ act: 'word-download', index: '0' });
assert(app.record.downloads[0].endsWith('.docx'), String(app.record.downloads));
const word = await openOfficeZip(new Uint8Array(await app.record.blobs[0].arrayBuffer()));
assert(new TextDecoder().decode(word.get('word/document.xml')).includes('______'), 'a line to sign on');

// sending: the bridge is stood in for, and answers with what it was given
/** @type {any[]} */
const requests = [];
Object.assign(globalThis, {
  FormData: RealFormData,
  fetch: async (/** @type {string} */ url, /** @type {any} */ init) => {
    const request = JSON.parse(init.body.get('data'));
    requests.push({ url, request });
    return new Response(JSON.stringify({ object: 'envelope', id: 'env_1', status: 'sent', title: request.title,
      metadata: request.metadata, signers: request.signers, sentAt: '2026-12-23T10:00:00Z' }));
  },
});
await app.click({ act: 'word-send', index: '0' });
await until(() => app.data().wordDocuments?.length, 'sent');
assert.deepEqual(requests[0].request.signers.map((/** @type {any} */ s) => s.email),
  ['cy@example.test', 'ada@example.test'], 'the company and the holder sign');
const sent = /** @type {any} */ (app.data().wordDocuments)[0];
assert.equal(sent.holderId, 'ada');
assert.equal(sent.versionId, saved.versions[0].id);
assert.equal(sent.values['award.shares'], '4,800', 'the values sent are kept');
await app.click({ act: 'word-send', index: '0' });
await app.click({ act: 'word-send', index: '0', delivery: 'embedded' });
for (let turn = 0; turn < 200; turn += 1) await new Promise((resolve) => setImmediate(resolve));
assert.equal(requests.length, 1, 'a document that is out is not sent a second time');
assert.equal(app.data().wordDocuments?.length, 1);

app.record.downloads.length = 0;
await app.click({ act: 'word-bulk', kind: 'grants' });
await until(() => app.record.downloads.length, 'bulk');
const zip = await openOfficeZip(new Uint8Array(await app.record.blobs[app.record.blobs.length - 1].arrayBuffer()));
assert.deepEqual([...zip.keys()], ['001 - G1 Ada Example.pdf', '002 - G2 Bo Example.pdf']);
console.log('word pages ok');
