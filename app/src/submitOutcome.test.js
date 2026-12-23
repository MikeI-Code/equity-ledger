// @ts-check
// node src/submitOutcome.test.js : "Saved." is said only after something was saved, and never before a save that
// takes time has finished.
import assert from 'node:assert/strict';
import { settleSubmit } from './registry.js';
import { adminCompany, bootAdmin } from './testAdmin.js';

// ---------- the rule ----------
/** @type {string[]} */
let said = [];
const saved = () => said.push('saved');
const failed = (/** @type {string} */ words) => said.push('failed: ' + words);
for (const [result, expected] of /** @type {[unknown, string[]][]} */ ([
  [undefined, ['saved']], [true, ['saved']], [false, []],
])) {
  said = [];
  await settleSubmit(result, saved, failed);
  assert.deepEqual(said, expected, `a handler answering ${result} at once`);
}
for (const [result, expected] of /** @type {[unknown, string[]][]} */ ([
  [undefined, []], [false, []], [true, ['saved']],
])) {
  said = [];
  let finish = (/** @type {unknown} */ _value) => {};
  const done = settleSubmit(new Promise((resolve) => { finish = resolve; }), saved, failed);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(said, [], 'nothing is said or redrawn while the work is running');
  finish(result);
  await done;
  assert.deepEqual(said, expected, `a slow handler answering ${result}`);
}
said = [];
await settleSubmit(Promise.reject(new Error('the disk is full')), saved, failed);
assert.deepEqual(said, ['failed: the disk is full'], 'a handler that fails says so');

// ---------- in the app ----------
const before = adminCompany();
const { app, show, reset } = await bootAdmin(structuredClone(before));
const toasts = () => app.toasts().join(' ');
const report = {
  name: 'FY26', standard: 'asc718', from: '2026-01-01', to: '2026-12-31', granularity: 'quarter',
  attribution: 'straight', forfeiture: 'actual', forfeitureRate: '0', volatility: '50', riskFree: '4',
  dividendYield: '0',
};

show('expense');
await app.submit({ form: 'ex-new' }, { ...report, to: '2025-01-01' });
assert.equal((app.data().expenseReports || []).length, 0);
assert.doesNotMatch(toasts(), /Saved/, 'a refused report');

await app.submit({ form: 'ex-new' }, report);
const [made] = app.data().expenseReports;
assert.ok(made);
show('expense/' + made.id);
const through = /<form[^>]*data-form="ex-lock"[\s\S]*?<option value="([^"]+)"/.exec(app.app.innerHTML)?.[1];
assert.ok(through, 'there is a period to lock');
const shown = app.toasts().length;
app.decline();
await app.submit({ form: 'ex-lock', id: made.id }, { through });
assert.equal(app.data().expenseReports[0].locks, undefined);
assert.equal(app.toasts().length, shown, 'a declined lock says nothing');

await app.submit({ form: 'ex-lock', id: made.id }, { through });
assert.equal(app.data().expenseReports[0].locks.length, 1);
assert.equal(app.toasts().length, shown + 1, 'a slow save is confirmed once');
assert.match(app.toasts().at(-1) || '', /Locked through/);

reset(structuredClone(before));
for (const [page, form] of [['import-sheet', 'imp-check'], ['word-templates', 'word-upload']]) {
  show(page);
  const count = app.toasts().length;
  await app.submit({ form }, { kind: 'people' });
  assert.equal(app.toasts().length, count, `${form} with no file says nothing was saved`);
  assert.match(app.formError(), /Choose/, `${form} says what is missing, and the message stays`);
}
console.log('Submit outcomes: all checks passed');
