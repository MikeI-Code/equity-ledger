// @ts-check
// node src/formKit.test.js : a change the server turns down is taken back and explained; typed values are kept.
import assert from 'node:assert/strict';
import {
  commitEntries, draftOf, input, isBusy, keepDraft, once, problemBox, forgetDrafts, record, refuse,
} from './formKit.js';

const data = /** @type {any} */ ({ ledger: [{ id: 'old' }] });
let saved = 0;
let status = { state: 'saved', message: '' };
const ctx = /** @type {any} */ ({
  data, save: () => { saved += 1; }, flush: async () => {}, syncStatus: () => status,
});

assert.deepEqual(await commitEntries(ctx, [{ id: 'new' }]), []);
assert.equal(data.ledger.length, 2);

status = /** @type {any} */ ({ state: 'refused', message: 'Not saved.', problems: [{ message: 'Too many.' }] });
assert.deepEqual(await commitEntries(ctx, [{ id: 'bad' }]), ['Too many.']);
assert.deepEqual(data.ledger.map((/** @type {any} */ e) => e.id), ['old', 'new'], 'the refused entry is gone');
assert.equal(saved, 3, 'the restored company is saved again');

status = { state: 'readonly', message: 'You can only view this company.' };
assert.deepEqual(await commitEntries(ctx, [{ id: 'no' }]), ['You can only view this company.']);
assert.equal(data.ledger.length, 2);

// the app may read its copy again while the server answers: the undo must reach the copy in use then
const reread = /** @type {any} */ ({
  data: { ledger: [{ id: 'old' }] }, save: () => {},
  flush: async () => {
    reread.data = structuredClone(reread.data);
  },
  syncStatus: () => ({ state: 'refused', message: 'no', problems: [] }),
});
assert.deepEqual(await commitEntries(reread, [{ id: 'late' }]), ['no']);
assert.deepEqual(reread.data.ledger.map((/** @type {any} */ e) => e.id), ['old']);

// a save that did not happen is not reported as one
for (const state of ['conflict', 'error']) {
  const company = /** @type {any} */ ({ ledger: [] });
  let now = { state: 'saved', message: '' };
  /** @type {string[]} */
  const said = [];
  const stuck = /** @type {any} */ ({
    data: company, save: () => {}, render: () => {}, toast: (/** @type {string} */ t) => said.push(t),
    flush: async () => {
      now = { state, message: 'This company was changed elsewhere.' };
    },
    syncStatus: () => now,
  });
  const form = /** @type {any} */ ({ form: { closest: () => null }, error: () => {} });
  const press = () => record(stuck, form, 'stuck', [{ id: 'e' + company.ledger.length }], 'Recorded.');
  // formValues reads the form through FormData
  const Native = globalThis.FormData;
  globalThis.FormData = /** @type {any} */ (class {
    *[Symbol.iterator]() {
      yield ['name', 'kept'];
    }
  });
  assert.equal(await press(), false, state);
  assert.equal(await press(), false, state + ' again');
  globalThis.FormData = Native;
  assert.deepEqual(said, [], state + ': no success message');
  assert.equal(company.ledger.length, 1, state + ': the change is kept for a retry, once');
  assert.match(String(draftOf('stuck')?.problems), /changed elsewhere/);
  forgetDrafts();
}
{
  /** @type {string[]} */
  const said = [];
  const away = /** @type {any} */ ({
    data: { ledger: [] }, save: () => {}, flush: async () => {}, render: () => {},
    toast: (/** @type {string} */ t) => said.push(t), syncStatus: () => ({ state: 'offline', message: '' }),
  });
  assert.equal(await record(away, /** @type {any} */ ({}), 'away', [{ id: 'o' }], 'Recorded.'), true);
  assert.match(said[0], /Not saved yet/);
}

// a dialog shows a refusal itself and leaves nothing behind for the page underneath
{
  const Native = globalThis.FormData;
  globalThis.FormData = /** @type {any} */ (class {
    *[Symbol.iterator]() {
      yield ['shares', '999'];
    }
  });
  let shown = '';
  refuse(ctx, /** @type {any} */ ({
    form: { closest: () => ({}) }, error: (/** @type {string} */ m) => {
      shown = m;
    },
  }), 'dialog', ['Too many.']);
  globalThis.FormData = Native;
  assert.equal(shown, 'Too many.');
  assert.equal(draftOf('dialog'), undefined);
}

let runs = 0;
let release = () => {};
const first = once('form', () => new Promise((resolve) => {
  runs += 1;
  release = () => resolve(undefined);
}));
assert.ok(isBusy('form'));
await once('form', async () => {
  runs += 1;
});
release();
await first;
assert.equal(runs, 1, 'a second press while saving does nothing');
assert.ok(!isBusy('form'));

keepDraft('k', { name: 'A "quoted" <value>' }, { problems: ['<b>no</b>'] });
assert.match(input('k', 'name', 'Name'), /value="A &quot;quoted&quot; &lt;value&gt;"/);
assert.match(problemBox('k'), /&lt;b&gt;no&lt;\/b&gt;/);
forgetDrafts();
assert.equal(draftOf('k'), undefined);
console.log('pass  form kit');
