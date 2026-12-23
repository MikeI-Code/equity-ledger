// @ts-check
// node src/expenseDrafts.test.js : what was typed in a refused expense form stays with that report, and only there.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';

const { app, show, html } = await bootAdmin(structuredClone(adminCompany()));
const fields = {
  name: 'Alpha', standard: 'asc718', from: '2026-01-01', to: '2026-12-31', granularity: 'year',
  attribution: 'straight', forfeiture: 'actual', forfeitureRate: '0', volatility: '60', riskFree: '4',
  dividendYield: '0',
};
await app.submit({ form: 'ex-new' }, fields);
await app.submit({ form: 'ex-new' }, { ...fields, name: 'Beta', from: '2025-01-01', to: '2025-12-31' });
const [alpha, beta] = app.data().expenseReports;

// settings: a refused draft of Alpha is shown on Alpha and never on Beta
await app.submit({ form: 'ex-settings', id: alpha.id }, { ...fields, name: 'Alpha edited', volatility: '900' });
assert.match(show('expense/' + alpha.id), /value="Alpha edited"/);
const other = show('expense/' + beta.id);
assert.doesNotMatch(other, /Alpha edited|value="900"|Volatility %: give/);
assert.match(other, /value="2025-01-01"/);

// assumptions: everything typed stays in the grid after a refusal, ticks included
const typed = {
  'method:g1': 'entered', 'price:g1': '7.77', 'volatility:g1': '9999', 'riskFree:g1': '4', 'dividendYield:g1': '0',
  'term:g1': '6', 'fairValue:g1': '0.5', 'marketValue:g1': '', 'source:g1': 'MYTYPEDSOURCE', reviewed: 'g1',
};
await app.submit({ form: 'ex-assumptions', id: alpha.id }, typed);
const grid = show('expense/' + alpha.id);
assert.match(grid, /name="price:g1" value="7\.77"/);
assert.match(grid, /name="volatility:g1" value="9999"/);
assert.match(grid, /name="source:g1" value="MYTYPEDSOURCE"/);
assert.match(grid, /value="entered" selected/);
assert.match(grid, /name="reviewed" value="g1" checked/);
assert.doesNotMatch(show('expense/' + beta.id), /MYTYPEDSOURCE|7\.77/);

// lock: the refusal belongs to the report it was made on
await app.submit({ form: 'ex-lock', id: alpha.id }, { through: '1999-01-01' });
const lockProblem = /<form[^>]*data-form="ex-lock"[^>]*><p class="error" role="alert" data-formerr>[^<]/;
assert.doesNotMatch(show('expense/' + beta.id), lockProblem);
assert.ok(html().length);
console.log('ok expense drafts stay with their report');
