// @ts-check
// node src/proForma.test.js : the pro forma cap table, with every figure worked out by hand.
import assert from 'node:assert/strict';
import { asserter, company, tx } from './testCompany.js';
import { proForma, proFormaRows } from './proForma.js';
import { adminCompany, bootAdmin } from './testAdmin.js';

const check = asserter();
// 800,000 common to Ada; a plan of 200,000 with 100,000 options to Bo (all vested), 100,000 unallocated;
// fully diluted 1,000,000. Bo also has a SAFE of 100,000 with a cap of 5,000,000 and a 20% discount.
const data = company({
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 5000000 }],
  ledger: [
    tx('p', 'pool', '2023-01-01', { poolId: 'plan', shares: 200000 }),
    tx('c', 'issue', '2023-01-01', { holderId: 'ada', classId: 'common', shares: 800000, price: 0.001 }),
    tx('g', 'grant', '2023-01-01', {
      label: 'G1', holderId: 'bo', poolId: 'plan', awardType: 'NSO', shares: 100000, strike: 1,
      vestStart: '2023-01-01', months: 12, cliffMonths: 0, every: 1,
    }),
    tx('s', 'safe', '2025-01-01', { holderId: 'bo', amount: 100000, cap: 5000000, discount: 0.2, label: 'SAFE-1' }),
  ],
});
const terms = (/** @type {object} */ over) => ({ id: 'x', name: 'x', date: '2026-01-01', convert: {}, exercise: {},
  ...over });
const run = (/** @type {object} */ over) => proForma(data, terms(over), '2026-01-01');
const bo = (/** @type {ReturnType<typeof run>} */ r) => r.rows.find((x) => x.holderId === 'bo');

const nothing = run({});
check(nothing.after.fullyDiluted === 1000000 && nothing.today.fullyDiluted === 1000000, 'nothing chosen: as today');

// cap price: the shares n solve n = 100,000 / (5,000,000 / (1,000,000 + n)), so n = 0.02 (1,000,000 + n),
// n = 20,000 / 0.98 = 20,408.16
const capped = run({ convert: { s: {} } });
check(capped.conversions[0].shares === 20408 && capped.after.fullyDiluted === 1020408, 'cap price');
// at a price of 2 the discounted price is 1.60, below the cap price of about 4.90: 100,000 / 1.60 = 62,500
const discounted = run({ price: 2, convert: { s: {} } });
check(discounted.conversions[0].shares === 62500, 'discount price');
check(run({ convert: { s: { price: 4 } } }).conversions[0].shares === 25000, 'a typed price wins');

// a cash exercise moves units from options to shares and leaves fully diluted alone
const cash = run({ exercise: { g: {} } });
check(cash.after.fullyDiluted === 1000000 && cash.after.outstanding === 900000 && cash.after.options === 0, 'cash');
check(cash.cash === 100000 && bo(cash)?.shares === 100000, 'exercise money and shares');
// net at 4 a share: 100,000 x 1 / 4 = 25,000 withheld, 75,000 issued; fully diluted falls by 25,000
const net = run({ price: 4, exercise: { g: { net: true } } });
check(net.exercises[0].issued === 75000 && net.after.fullyDiluted === 975000, 'net exercise');
check(run({ exercise: { g: { net: true } } }).problems.length === 1, 'net needs a price');
check(run({ exercise: { g: { units: 40000 } } }).after.options === 60000, 'part of an award');
check(run({ exercise: { g: { units: 1.5 } } }).problems.length === 1, 'units must be whole');

const all = run({ price: 2, convert: { s: {} }, exercise: { g: {} } });
const total = all.rows.reduce((sum, r) => sum + r.pct, 0) + all.after.pool / all.after.fullyDiluted;
check(Math.abs(total - 1) < 1e-9, 'holders and pool are the whole');
const out = proFormaRows(all, (id) => (id === 'ada' ? '=Ada' : id));
check(out.rows.length === all.rows.length + 2 && out.head.length === out.rows[0].length, 'export rows');

// a note accrues simple interest to the date: 100,000 at 10% for 365 days = 110,000; at 1.00 = 110,000 shares
const noted = company({ ledger: [
  tx('n', 'safe', '2025-01-01', { kind: 'note', holderId: 'bo', amount: 100000, rate: 0.1, label: 'N1' }),
  tx('c', 'issue', '2023-01-01', { holderId: 'ada', classId: 'common', shares: 500, price: 0.001 }),
] });
check(proForma(noted, terms({ convert: { n: { price: 1 } } }), '2026-01-01').conversions[0].shares === 110000,
  'note interest to the date');
check(proForma(noted, terms({ convert: { n: {} } }), '2026-01-01').problems.length === 1,
  'no cap and no price is reported');

// a cap of 90,000 for 100,000 invested has no solution, and says so
const greedy = company({ ledger: [
  tx('s', 'safe', '2025-01-01', { holderId: 'bo', amount: 100000, cap: 90000, label: 'S' }),
  tx('c', 'issue', '2023-01-01', { holderId: 'ada', classId: 'common', shares: 500, price: 0.001 }),
] });
const stuck = proForma(greedy, terms({ convert: { s: {} } }), '2026-01-01');
check(stuck.conversions.length === 0 && stuck.problems.length === 1, 'an impossible cap is reported');

// ---------- the pages: create, choose, export ----------
const { app, show, html, reset } = await bootAdmin(structuredClone(adminCompany()));
await app.submit({ form: 'pf-new' }, { name: '<b>One</b>', date: '2026-12-01' });
const id = app.data().proFormas[0].id;
assert.match(show('proforma/' + id), /data-form="pf-terms"/);
assert.doesNotMatch(html(), /<b>One<\/b>/);
await app.submit({ form: 'pf-terms', id }, { name: 'One', date: '2026-12-01', price: '4', award: 'g1',
  'units:g1': '100' });
assert.deepEqual(app.data().proFormas[0].exercise, { g1: { units: 100 } });
assert.match(html(), /100 units, 100 shares issued/);
await app.click({ act: 'pf-csv', id });
assert.equal(app.record.downloads.length, 1);
await app.click({ act: 'pf-del', id });
assert.equal(app.data().proFormas.length, 0);
reset(adminCompany());
assert.match(show('proforma'), /None saved yet/);
console.log('ok pro forma pages');
process.exit(process.exitCode || 0);
