// @ts-check
// node src/expenseReport.test.js : the expense reports. Every expected figure is worked by hand from the published
// method (ASC 718 / IFRS 2): cost = units x grant-date fair value, spread by calendar day over the service period.
import assert from 'node:assert/strict';
import { asserter, company, tx, withEntries } from './testCompany.js';
import { adminCompany, bootAdmin } from './testAdmin.js';
import { buildReport, byCostCentre, disclosure, journalEntries, lockThrough, measured, periodsBetween }
  from './expenseReport.js';
import { cumulativeCost, served } from './expenseCalc.js';
import { callValue, simplifiedTerm } from './expenseValue.js';
import { expenseAwards } from './expenseAwards.js';
import { checkSave } from './ledgerCheck.js';
import { roundCents } from './money.js';

/** @typedef {import('./types.js').ExpenseReport} Report */

const check = asserter();
const near = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ by = 0.006) => (
  Math.abs(a - b) <= by
);

// ---------- values ----------
// textbook call: S = K = 100, 1 year, 5%, 20% volatility = 10.4506; with a 2% dividend yield = 9.2270
const call = { price: 100, strike: 100, term: 1, rate: 0.05, volatility: 0.2, yield: 0 };
check(near(callValue(call), 10.4506, 0.0001), 'Black-Scholes');
check(near(callValue({ ...call, yield: 0.02 }), 9.227, 0.0001), 'Black-Scholes with a dividend yield');
// simplified term, 10-year contract. Four annual tranches: average vesting 2.5 years, (2.5 + 10) / 2 = 6.25
const annual = [1, 2, 3, 4].map((y) => ({ date: `${2025 + y}-01-01`, units: 1 }));
const frame = { start: '2025-01-01', date: '2025-01-01', expires: '2035-01-01' };
check(near(simplifiedTerm({ ...frame, tranches: annual }), 6.25, 1e-9), 'term, annual');
// 12 of 48 at month 12, then 1 a month: (12 x 12 + (13 + 48) x 36 / 2) / 48 = 25.875 months = 2.15625 years
const monthly = [{ date: '2026-01-01', units: 12 }, ...Array.from({ length: 36 }, (_, i) => ({
  date: `${2026 + Math.floor((i + 1) / 12)}-${String(((i + 1) % 12) + 1).padStart(2, '0')}-01`, units: 1,
}))];
check(near(simplifiedTerm({ ...frame, tranches: monthly }), (2.15625 + 10) / 2, 1e-9), 'term, cliff then monthly');
check(served('2025-01-01', '2026-01-01', '2025-03-31') === 90 / 365, 'days served');

// ---------- 4,000 stock units worth 10.00, vesting 1,000 a year from 2025-01-01 ----------
const unit = (/** @type {object} */ rest = {}) => tx('g', 'grant', '2025-01-01', {
  label: 'RSU-1', holderId: 'ada', poolId: 'plan', awardType: 'RSU', shares: 4000, strike: 0,
  vestStart: '2025-01-01', months: 48, cliffMonths: 12, every: 12, ...rest,
});
const firm = (/** @type {any[]} */ ledger, /** @type {object} */ over = {}) => company({
  stakeholders: [{ id: 'ada', name: 'Ada Example', costCenter: 'Engineering' }, { id: 'bo', name: 'Bo Example' }],
  fmvs: [{ id: 'f', date: '2024-06-01', value: 10, type: 'independent' }],
  ledger: [tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 100000 }), ...ledger],
  ...over,
});
/** @type {(over?: Partial<Report>) => Report} */
const report = (over = {}) => ({
  id: 'r', name: 'FY', standard: 'asc718', from: '2025-01-01', to: '2026-12-31', granularity: 'year',
  attribution: 'straight', forfeiture: 'actual', forfeitureRate: 0, volatility: 60, riskFree: 4, dividendYield: 0,
  ...over,
});
const at = (/** @type {any} */ data, /** @type {Report} */ r, /** @type {string} */ date, id = 'g') => {
  const award = /** @type {any} */ (expenseAwards(data).awards.find((a) => a.id === id));
  return cumulativeCost(award, date, measured(data, r, award).policy);
};

const plain = firm([unit()]);
// straight-line: 40,000 over 2025-01-01 to 2029-01-01 = 1,461 days; 365 served in 2025
check(near(at(plain, report(), '2025-12-31'), (40000 * 365) / 1461), 'straight-line, first year');
// on the first vest date the 10,000 vested is less than the line (40,000 x 366 / 1461 = 10,020.53)
check(near(at(plain, report(), '2026-01-01'), (40000 * 366) / 1461), 'straight-line above the vested floor');
check(near(at(plain, report(), '2029-01-01'), 40000), 'all of it by the end');
// graded: 10,000 x (365/365 + 365/730 + 365/1095 + 365/1461) = 52.08% of the total
const graded = report({ attribution: 'graded' });
check(near(at(plain, graded, '2025-12-31'), 10000 * (1 + 1 / 2 + 1 / 3 + 365 / 1461)), 'graded, first year');
check(near(at(plain, report({ standard: 'ifrs2' }), '2025-12-31'), at(plain, graded, '2025-12-31')),
  'IFRS 2 is always by tranche');

// Ada leaves on 2026-06-30: only the first 1,000 units had vested, so 10,000 in the end
const left = firm([unit(), tx('t', 'terminate', '2026-06-30', { grantId: 'g', reason: 'resignation' })]);
check(near(at(left, report(), '2026-12-31'), 10000), 'unvested cost is reversed');
check(near(at(left, report(), '2025-12-31'), (40000 * 365) / 1461), 'what was known in 2025 is unchanged');
// estimate at 10% a year, then true-up: 10,000 x (0.9, 0.81, 0.729, 0.6561) = 30,951 expected at the start
const guess = report({ forfeiture: 'estimate', forfeitureRate: 10 });
check(near(at(plain, guess, '2025-12-31'), (30951 * 365) / 1461), 'expected forfeitures');
check(near(at(plain, guess, '2029-01-01'), 40000), 'trued up to what vested');
check(near(at(left, guess, '2026-12-31'), 10000), 'trued up after a departure');

// giving up 1,000 unvested units while still serving is a cancellation: their 10,000 is recognised at once
const gave = firm([unit(), tx('x', 'forfeit', '2026-06-30', { grantId: 'g', shares: 1000 })]);
// by tranche on 2026-06-30 (546 days): 10,000 + 10,000 x 546/730 + 10,000 x 546/1095 + 10,000 (cancelled)
check(near(at(gave, graded, '2026-06-30'), 10000 * (1 + 546 / 730 + 546 / 1095 + 1)), 'cancelled: recognised now');
// treated as a forfeiture instead, the last tranche is reversed
check(near(at(gave, report({ attribution: 'graded', treatments: { x: 'forfeiture' } }), '2026-06-30'),
  10000 * (1 + 546 / 730 + 546 / 1095)), 'forfeiture: reversed');

// ---------- a repricing ----------
// 1,000 options, entered fair value 3.00, 250 a year. On 2026-07-01 the price goes from 10 to 4 with shares at 8.
// With no volatility and no interest a call is worth price less strike: old 0, new 4, so 4.00 extra per unit.
const option = unit({ awardType: 'NSO', shares: 1000, strike: 10 });
const repriced = firm([option, tx('rp', 'reprice', '2026-07-01', { grantId: 'g', strike: 4, reason: 'reset' })], {
  fmvs: [{ id: 'f', date: '2024-06-01', value: 10 }, { id: 'f2', date: '2026-06-01', value: 8 }],
});
const entered = report({ attribution: 'graded', volatility: 0, riskFree: 0, assumptions: { g: {
  method: 'entered', price: 10, fairValue: 3, volatility: 0, riskFree: 0, dividendYield: 0, term: 6, source: 'x',
  reviewed: true,
} } });
const without = firm([option]);
// to 2026-12-31: tranche 1 was vested (1,000.00 at once); tranches 2 to 4 (1,000.00 each) run from 2026-07-01 to
// 2027-01-01 (184 days), 2028-01-01 (549) and 2029-01-01 (915); 184 days have passed
check(near(at(repriced, entered, '2026-12-31') - at(without, entered, '2026-12-31'),
  1000 + 1000 * (1 + 184 / 549 + 184 / 915)), 'incremental cost of a repricing');
check(near(at(repriced, entered, '2029-01-01'), 3000 + 4000), 'original cost stays, incremental adds');

// ---------- performance and market conditions ----------
const conditions = [{ id: 'c', name: 'Ship', kind: 'event', due: '2027-01-01', units: 1000 }];
const perf = firm([unit({ shares: 1000, months: 0, cliffMonths: 0, every: 1, conditions })]);
const assessed = report({ probability: { 'g:c': [{ date: '2025-07-01', probable: true, pct: 80 }] } });
check(at(perf, report(), '2026-06-30') === 0, 'not assessed: nothing');
check(at(perf, assessed, '2025-06-30') === 0, 'not yet probable: nothing');
// probable at 80% from 2025-07-01: 8,000 over 730 days, caught up: 546 days served on 2026-06-30
check(near(at(perf, assessed, '2026-06-30'), (8000 * 546) / 730), 'probable: caught up');
const missed = withEntries(perf, [tx('o', 'performance', '2026-09-01', { grantId: 'g', conditionId: 'c', pct: 0 })]);
check(at(missed, assessed, '2026-09-30') === 0, 'not met: reversed');
const market = firm([unit({ shares: 1000, months: 0, cliffMonths: 0, every: 1,
  conditions: [{ ...conditions[0], kind: 'market' }] }),
tx('o', 'performance', '2026-09-01', { grantId: 'g', conditionId: 'c', pct: 0 })]);
const marketReport = report({ assumptions: { g: {
  method: 'entered', price: 10, fairValue: 10, marketValue: 6, volatility: 0, riskFree: 0, dividendYield: 0,
  term: 1, source: 'Monte Carlo', reviewed: true,
} } });
check(near(at(market, marketReport, '2027-01-01'), 6000), 'market condition not met: still recognised');
check(buildReport(market, report()).byAward[0].missing === 'no_market_value', 'needs an entered value');

// ---------- vesting that began before the grant ----------
// vesting from 2025-01-01, granted 2025-07-01: under ASC 718 service starts at grant, 1,280 days to 2029-01-01
const dated = firm([{ ...unit(), date: '2025-07-01' }]);
check(near(at(dated, report(), '2025-12-31'), (40000 * 184) / 1280), 'no catch-up on the grant date');
check(near(at(dated, report(), '2026-01-01'), 10000), 'the vested floor still applies');
// IFRS 2 starts with vesting: tranche k of 10,000 over k years, caught up to 2025-07-01 (182 days)
check(near(at(dated, report({ standard: 'ifrs2' }), '2025-07-01'),
  10000 * (182 / 365 + 182 / 730 + 182 / 1095 + 182 / 1461)), 'IFRS 2: service before grant');

// ---------- repricing on the straight line, after a cash-out, and what follows ----------
// vested 1,000 at once, the other 3,000 on one line from 2026-07-01 to 2029-01-01: 184 of 915 days
const lineReport = { ...entered, attribution: /** @type {const} */ ('straight') };
check(near(at(repriced, lineReport, '2026-12-31') - at(without, lineReport, '2026-12-31'),
  1000 + (3000 * 184) / 915), 'repricing on the straight line');
// 100 units bought back before the repricing are not repriced: 3,000 + 900 x 4
const bought = withEntries(repriced, [tx('co', 'cash_out', '2026-02-01', { grantId: 'g', units: 100, amount: 0 })]);
check(near(at(bought, entered, '2029-01-01'), 6600), 'units cashed out are not repriced');
// after the repricing a unit is worth 8 - 4 = 4: paying 600 for 100 is 200 of further cost
const paid = withEntries(repriced, [tx('co', 'cash_out', '2027-02-01', { grantId: 'g', units: 100, amount: 600 })]);
check(near(at(paid, entered, '2029-01-01') - at(repriced, entered, '2029-01-01'), 200), 'excess at the new price');
const later = report({ from: '2026-01-01' });
const prices = disclosure(repriced, later, buildReport(repriced, later)).options;
check(prices[0].price === 10 && prices.find((x) => x.line === 'closing')?.price === 4, 'opening keeps its price');
check(simplifiedTerm({ ...frame, type: 'RSU', tranches: annual }) === 2.5, 'stock units: time to vest');

// ---------- periods, cost centres, journal, roll-forward ----------
check(periodsBetween('2025-02-15', '2025-07-01', 'quarter').map((p) => p.key).join() === '2025-Q1,2025-Q2,2025-Q3',
  'quarters');
check(periodsBetween('2025-01-01', '2025-12-31', 'month').length === 12, 'months');
const two = firm([unit(), unit({ label: 'RSU-2', holderId: 'bo' })].map((e, i) => (
  i ? { ...e, id: 'h' } : e)));
const quarterly = report({ granularity: 'quarter' });
const built = buildReport(two, quarterly);
const sum = (/** @type {number[]} */ n) => roundCents(n.reduce((a, b) => a + b, 0));
check(built.periods.length === 8, 'eight quarters');
check(sum(built.totals.map((t) => t.amount)) === sum(built.byAward.map((r) => r.closing - r.opening)),
  'periods add to the cumulative cost');
const centres = byCostCentre(built);
check(centres.map((c) => c.centre).join() === 'Engineering,Not set'
  && centres.every((c) => near(sum(c.amounts), at(two, quarterly, '2026-12-31', c.centre === 'Not set' ? 'h' : 'g'))),
'cost centres');
const journal = journalEntries(built, quarterly);
check(sum(journal.map((l) => l.amount)) === sum(built.totals.map((t) => t.amount)), 'journal ties to expense');
const reversal = journalEntries(buildReport(left, quarterly), quarterly).find((l) => l.period === '2026-Q2');
check(!!reversal && reversal.debit === 'Additional paid-in capital', 'a net reversal swaps the sides');
const rolled = buildReport(left, report()).rollForward;
check(near(rolled.opening + rolled.charged + rolled.reversed + rolled.prior, rolled.closing), 'opening to closing');
const note = disclosure(left, report(), buildReport(left, report()));
const line = (/** @type {{ line: string, units: number }[]} */ rows, /** @type {string} */ name) => (
  rows.find((r) => r.line === name)?.units
);
check(line(note.nonvested, 'granted') === 4000 && line(note.nonvested, 'vested') === 1000
  && line(note.nonvested, 'forfeited') === 3000 && line(note.nonvested, 'closing') === 0, 'nonvested roll-forward');
check(note.unrecognised === 0 && note.expense === 10000, 'nothing left to recognise');
const open = disclosure(plain, report(), buildReport(plain, report()));
// 40,000 less the straight line to 2026-12-31 (730 days of 1,461)
check(near(open.unrecognised, 40000 - (40000 * 730) / 1461), 'unrecognised cost');
const options = disclosure(without, report(), buildReport(without, report())).options;
check(line(options, 'opening') === 0 && line(options, 'granted') === 1000 && line(options, 'closing') === 1000
  && line(options, 'exercisable') === 250 && options[1].price === 10, 'option roll-forward with prices');

// ---------- locked periods ----------
const yearly = report();
const stored = { ...plain, expenseReports: [yearly] };
const locked = lockThrough(plain, yearly, '2025-12-31', { by: 'ada@example.test', on: '2026-02-01' });
check('report' in locked, 'locks 2025');
if ('report' in locked) {
  const held = { ...plain, expenseReports: [locked.report] };
  check(checkSave(stored, held).length === 0, 'a new lock saves');
  const before = JSON.stringify(buildReport(held, locked.report).periods[0].rows);
  // the departure is then recorded back in 2025: before any unit vested
  const late = withEntries(held, [tx('t', 'terminate', '2025-11-30', { grantId: 'g', reason: 'resignation' })]);
  const after = buildReport(late, locked.report);
  check(JSON.stringify(after.periods[0].rows) === before && after.periods[0].locked, 'the locked year is unchanged');
  const booked = roundCents((40000 * 365) / 1461);
  check(after.totals[1].amount === -booked && after.totals[1].prior === -booked, 'the difference is in 2026');
  check(after.rollForward.closing === 0 && after.rollForward.prior === -booked, 'closing ties');
  // the award itself removed: the locked figure reverses in the open period
  const gone = withEntries(held, [tx('v', 'correction', '2026-01-05', { targetId: 'g', action: 'void',
    reason: 'entered twice' })]);
  check(buildReport(gone, locked.report).totals[1].amount === -booked, 'a voided award reverses');
  const edited = structuredClone(locked.report);
  /** @type {any} */ (edited.locks)[0].periods[0].rows[0].amount = 1;
  const refused = (/** @type {any[]} */ reports) => checkSave(held, { ...held, expenseReports: reports })
    .some((p) => p.code === 'locked_period');
  check(refused([edited]), 'an edited lock is refused');
  check(refused([]), 'deleting a report with a lock is refused');
  check(refused([{ ...locked.report, locks: [] }]), 'removing a lock is refused');
  check(refused([{ ...locked.report, granularity: 'month' }]), 'changing the period length is refused');
  check(!refused([{ ...locked.report, to: '2027-12-31' }]), 'a later end date is allowed');
  const again = lockThrough(plain, locked.report, '2025-12-31', { by: 'x', on: '2026-02-01' });
  check('problem' in again, 'a locked period is not locked twice');
  const next = lockThrough(plain, locked.report, '2026-12-31', { by: 'x', on: '2027-02-01' });
  check('report' in next && next.report.locks?.length === 2 && !refused([next.report]), 'the next year locks');
}
check('problem' in lockThrough(plain, yearly, '2025-12-31', { by: 'x', on: '2025-12-31' }), 'not before it ends');
check('problem' in lockThrough(plain, yearly, '2025-06-30', { by: 'x', on: '2026-12-01' }), 'only a period end');

// ---------- what is left out ----------
const other = firm([unit({ awardType: 'PHANTOM' }), { ...unit({ awardType: 'WARRANT', strike: 1 }), id: 'w' }]);
check(buildReport(other, report()).byAward.map((r) => r.missing).join() === 'cash_settled,warrant',
  'cash-settled awards and warrants are listed, not measured');
const unpriced = firm([unit()], { fmvs: [] });
const empty = buildReport(unpriced, report());
check(empty.byAward[0].missing === 'no_value' && empty.rollForward.closing === 0, 'no value: flagged, not NaN');
// a later 2-for-1 split does not change any cost
const split = withEntries(plain, [tx('sp', 'split', '2026-03-01', {
  classId: 'common', numerator: 2, denominator: 1, rounding: 'down',
})]);
check(at(split, report(), '2026-12-31') === at(plain, report(), '2026-12-31'), 'a split changes no cost');

// ---------- the pages: create, store assumptions, lock, export ----------
const { app, show, html } = await bootAdmin(structuredClone(adminCompany()));
assert.match(show('expense'), /An accountant must review/);
const fields = {
  name: '<i>FY</i>', standard: 'asc718', from: '2025-01-01', to: '2026-12-31', granularity: 'year',
  attribution: 'straight', forfeiture: 'actual', forfeitureRate: '0', volatility: '60', riskFree: '4',
  dividendYield: '0',
};
await app.submit({ form: 'ex-new' }, { ...fields, volatility: '-1' });
assert.equal((app.data().expenseReports || []).length, 0);
await app.submit({ form: 'ex-new' }, fields);
assert.match(app.toasts().at(-1) || '', /Report created/);
const { id } = app.data().expenseReports[0];
assert.match(show('expense/' + id), /data-form="ex-assumptions"/);
assert.doesNotMatch(html(), /<i>FY<\/i>/);
await app.submit({ form: 'ex-assumptions', id }, {
  'method:g1': 'entered', 'price:g1': '1', 'volatility:g1': '50', 'riskFree:g1': '4', 'dividendYield:g1': '0',
  'term:g1': '6', 'fairValue:g1': '0.5', 'source:g1': 'Model', reviewed: 'g1',
});
assert.equal(app.data().expenseReports[0].assumptions.g1.fairValue, 0.5);
await app.submit({ form: 'ex-lock', id }, { through: '2025-12-31' });
assert.equal(app.data().expenseReports[0].locks.length, 1);
assert.match(show('expense/' + id), /2025 \(locked\)/);
for (const what of ['periods', 'journal', 'assumptions', 'disclosure']) {
  await app.click({ act: 'ex-csv', id, what });
}
assert.equal(app.record.downloads.length, 4);
await app.click({ act: 'ex-del', id });
assert.equal(app.data().expenseReports.length, 1, 'a report with a locked period stays');
console.log('ok expense pages');
process.exit(process.exitCode || 0);
