// @ts-check
// node src/readOnly.test.js : a view-only user keeps the buttons that only read (download, preview, print) and loses
// every button that writes, including one nobody has listed.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';

await bootApp(null);
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url) => {
  let body = {};
  if (url.endsWith('/config')) body = { server: true };
  else if (url.endsWith('/me')) body = { user: { id: 'u1', email: 'v@example.test' }, twoStep: {} };
  else if (url.endsWith('/companies')) body = { companies: [{ id: 'co_1', name: 'Acme', role: 'viewer' }] };
  else if (url.endsWith('/data')) body = { role: 'viewer', version: 1, data: null };
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
});
const store = await import(new URL('./store.js', import.meta.url).href);
await store.initStore();
assert.equal(store.canWrite(), false);
const { applyReadOnly } = await import(new URL('./companiesUi.js', import.meta.url).href);

const READS = [
  'csv', 'export', 'ct-xlsx', 'ex-csv', 'pf-csv', 'sh-csv', 'sh-xlsx', 'ledger-csv', 'ledger-xlsx', 'rounds-csv',
  'rounds-xlsx', 'rp-gen', 'rp-xlsx', 'rp-print', 'bld-csv-saved', 'bld-xlsx-saved', 'f3921-csv', 'f3921-xlsx',
  'ocf-export', 'journey-svg', 'notice-csv', 'doc', 'pkt-doc', 'fr-print', 'upd-open', 'cs-print', 'slip-open',
  'slip-all', 'val-report', 'val-package', 'val-run-report', 'val-run-package', 'word-original', 'word-again',
  'word-bulk', 'word-preview', 'word-download', 'word-zip',
];
const WRITES = [
  'holder-beneficiaries', 'val-save', 'val-record', 'ex-del', 'pf-del', 'word-retire', 'word-send', 'notice-preview',
  'notice-test', 'pkg-download', 'export-sensitive', 'sample', 'an-action-added-later',
];
const button = (/** @type {string} */ act) => ({ dataset: { act }, disabled: false });
const loose = [...READS, ...WRITES].map(button);
// some of these buttons sit inside a form whose fields a viewer cannot use
const inForm = [button('f3921-csv'), button('val-report'), button('val-save'), { dataset: {}, disabled: false }];
const form = { dataset: { form: 'comp-input' }, querySelectorAll: () => inForm };
const content = {
  insertAdjacentHTML() {},
  querySelectorAll: (/** @type {string} */ selector) => (selector.startsWith('form') ? [form] : [...loose, ...inForm]),
};
applyReadOnly({ querySelector: () => content });

assert.deepEqual(loose.filter((b) => b.disabled).map((b) => b.dataset.act), WRITES);
assert.deepEqual(inForm.map((b) => b.disabled), [false, false, true, true]);
console.log('View-only buttons: all checks passed');
process.exit(0);
