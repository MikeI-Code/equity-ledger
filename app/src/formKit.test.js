// @ts-check
// node src/formKit.test.js : a change the server turns down is taken back and explained; typed values are kept.
import assert from 'node:assert/strict';
import { commitEntries, draftOf, input, keepDraft, problemBox, forgetDrafts } from './formKit.js';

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

keepDraft('k', { name: 'A "quoted" <value>' }, { problems: ['<b>no</b>'] });
assert.match(input('k', 'name', 'Name'), /value="A &quot;quoted&quot; &lt;value&gt;"/);
assert.match(problemBox('k'), /&lt;b&gt;no&lt;\/b&gt;/);
forgetDrafts();
assert.equal(draftOf('k'), undefined);
console.log('pass  form kit');
