// @ts-check
// node src/moneyFindings.test.js : money figures that the review found wrong, each worked from the ledger.
import { asserter, company, tx } from './testCompany.js';
import { expenseAwards } from './expenseAwards.js';
import { lotsAt } from './expenseCalc.js';
import { measured, buildReport, disclosure } from './expenseReport.js';
import { deriveState, isoSplit, form3921, capTable } from './model.js';
import { form3921Export } from './form3921Export.js';
import { proForma } from './proForma.js';
import { runReport, REPORTS } from './reports.js';
import { prepareElection } from './election83b.js';
import { checkSave } from './ledgerCheck.js';

/** @typedef {import('./types.js').ExpenseReport} Report */

const check = asserter();
const firm = (/** @type {any[]} */ ledger, /** @type {object} */ over = {}) => company({
  stakeholders: [{ id: 'ada', name: 'Ada Example', address: '1 Example Street' }, { id: 'bo', name: 'Bo Example' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000000 }],
  fmvs: [{ id: 'f', date: '2025-06-01', value: 1, type: 'independent' }],
  ledger: [tx('p', 'pool', '2025-01-01', { poolId: 'plan', shares: 1000000 }), ...ledger],
  ...over,
});
const grant = (/** @type {object} */ rest = {}) => tx('g', 'grant', '2026-01-15', {
  label: 'G1', holderId: 'ada', poolId: 'plan', awardType: 'NSO', shares: 4800, strike: 1,
  vestStart: '2026-01-15', months: 48, cliffMonths: 12, every: 1, ...rest,
});
/** @type {(over?: Partial<Report>) => Report} */
const report = (over = {}) => /** @type {Report} */ ({
  id: 'r', name: 'FY', standard: 'asc718', from: '2026-01-01', to: '2029-12-31', granularity: 'year',
  attribution: 'straight', forfeiture: 'actual', forfeitureRate: 0, volatility: 60, riskFree: 4, dividendYield: 0,
  ...over,
});
const award = (/** @type {any} */ data) => /** @type {any} */ (expenseAwards(data).awards.find((a) => a.id === 'g'));
const total = (/** @type {any} */ data) => buildReport(data, report()).totals
  .reduce((sum, t) => sum + t.amount, 0).toFixed(2);
const disclosed = (/** @type {any} */ data) => disclosure(data, report(), buildReport(data, report()));
const line = (/** @type {{ line: string, units: number, price: number | null }[]} */ rows,
  /** @type {string} */ name) => (
  rows.find((r) => r.line === name) || { units: 0, price: null }
);

// ---------- M2: acceleration does not take units of an unmet performance condition ----------
const conditional = firm([
  grant({ awardType: 'RSU', strike: 0, acceleration: 'single', conditions: [
    { id: 'c1', name: 'Launch', kind: 'event', due: '2028-06-30', pct: 50 }] }),
  tx('sale', 'change_of_control', '2027-01-20', {}),
  tx('perf', 'performance', '2028-04-07', { grantId: 'g', conditionId: 'c1', pct: 0 }),
]);
const vestedUnits = lotsAt(award(conditional), '2029-12-31', measured(conditional, report(), award(conditional)).policy)
  .filter((l) => !l.gone).reduce((sum, l) => sum + l.units, 0);
const held = deriveState(conditional, '2029-12-31').grants[0];
check(held.vested === 2400 && vestedUnits === 2400, `M2: expense units match the ledger: ${vestedUnits}`);

// ---------- M3: early exercise makes every unit first exercisable at grant ----------
const iso = (/** @type {object} */ rest, /** @type {object} */ plan = {}) => firm(
  [grant({ awardType: 'ISO', optionType: 'ISO', shares: 400000, ...rest })],
  { pools: [{ id: 'plan', name: 'Plan', classId: 'common', ...plan }] });
const splitOf = (/** @type {any} */ data) => {
  const [row] = isoSplit(data, deriveState(data, '2026-06-01'));
  return `${row.isoShares}/${row.nsoShares}`;
};
check(splitOf(iso({ allowEarlyExercise: true })) === '100000/300000', 'M3: the grant allows it');
check(splitOf(iso({}, { allowEarlyExercise: true })) === '100000/300000', 'M3: the plan allows it');
check(splitOf(iso({ allowEarlyExercise: false }, { allowEarlyExercise: true })) === '308334/91666',
  'M3: the grant overrides the plan');

// ---------- M4: a repurchase that says service ended is a departure from the grant ----------
const bought = tx('x', 'exercise', '2026-02-01', { grantId: 'g', shares: 2000, early: true });
const back = tx('rp', 'repurchase', '2027-07-15', { certId: 'x', shares: 1000, price: 1 });
const flagged = firm([grant({ allowEarlyExercise: true }), bought, { ...back, terminated: true }]);
const explicit = firm([grant({ allowEarlyExercise: true }), bought,
  tx('t', 'terminate', '2027-07-15', { grantId: 'g' }), back]);
const figures = (/** @type {any} */ data) => {
  const g = deriveState(data, '2029-12-31').grants[0];
  return JSON.stringify([g.terminatedOn, g.vested, g.cancelled, g.outstanding, g.exercisable]);
};
check(figures(flagged) === figures(explicit), `M4: the grant ends: ${figures(flagged)} ${figures(explicit)}`);
check(total(flagged) === total(explicit), `M4: expense is reversed: ${total(flagged)} ${total(explicit)}`);
const both = firm([grant({ allowEarlyExercise: true }), bought,
  tx('t', 'terminate', '2027-07-15', { grantId: 'g' }), { ...back, date: '2027-08-01', terminated: true }]);
check(figures(both) === figures(explicit) && total(both) === total(explicit), 'M4: both recorded, counted once');
const shares = (/** @type {any} */ data) => deriveState(data, '2029-12-31').certs
  .filter((c) => c.status === 'outstanding').reduce((sum, c) => sum + c.shares, 0);
check(shares(both) === shares(explicit), 'M4: and the departure date of the shares stands');
// the free text of a repurchase is not why the person left
const worded = firm([grant({ allowEarlyExercise: true }), bought,
  { ...back, terminated: true, reason: 'company buyback', terminationReason: 'without_cause' }]);
const departure = award(worded).events.find((/** @type {{ type: string }} */ e) => e.type === 'terminate');
check(departure.reason === 'without_cause', `M4: the reason of the departure: ${departure.reason}`);
// one unvested share bought back without a departure is a forfeiture of that unit, not of the grant
const oneBack = firm([grant({ allowEarlyExercise: true }), bought, back]);
check(total(oneBack) < total(firm([grant({ allowEarlyExercise: true }), bought])), 'M4: bought back units reverse');

// ---------- M5: a cash-settled SAR in the pro forma issues nothing ----------
const sar = firm([grant({ awardType: 'SAR' })]);
const made = proForma(sar, { id: 'x', name: 'x', date: '2028-01-15', price: 4, convert: {}, exercise: { g: {} } },
  '2028-01-15');
const units = made.exercises[0].units;
const replayed = { ...sar, fmvs: [...sar.fmvs, { id: 'f2', date: '2028-01-01', value: 4, type: 'independent' }],
  ledger: [...sar.ledger, tx('x', 'exercise', '2028-01-15', { grantId: 'g', shares: units })] };
const table = capTable(replayed, deriveState(replayed, '2028-01-15'));
check(made.exercises[0].issued === 0 && made.exercises[0].payout === units * 3, 'M5: paid in cash');
check(made.after.outstanding === table.outstanding && made.after.fullyDiluted === table.fullyDiluted
  && made.after.pool === table.poolAvailable, 'M5: as the ledger would read it');

// ---------- M10, M11: the option roll-forward ----------
const exercised = firm([grant(),
  tx('x', 'exercise', '2027-03-01', { grantId: 'g', shares: 1000 }),
  tx('rp', 'reprice', '2028-03-01', { grantId: 'g', strike: 0.4, reason: 'r', approvalRef: 'b' })]);
check(line(disclosed(exercised).options, 'exercised').price === 1, 'M10: at the price on the day');
const thenSplit = firm([...exercised.ledger.slice(1),
  tx('s', 'split', '2028-06-01', { classId: 'all', numerator: 4, denominator: 1, rounding: 'down' })]);
const after = line(disclosed(thenSplit).options, 'exercised');
check(after.units === 4000 && after.price === 0.25, `M10: restated for a split: ${JSON.stringify(after)}`);

const paidOut = (/** @type {any[]} */ extra) => firm([grant(),
  tx('co', 'cash_out', '2028-01-15', { grantId: 'g', units: 1000, pricePerUnit: 3, amount: 3000 }), ...extra]);
const rows = disclosed(paidOut([])).options;
check(line(rows, 'forfeited').units === 0 && line(rows, 'settled for cash').units === 1000
  && line(rows, 'settled for cash').price === 1, `M11: settled for cash, not forfeited: ${JSON.stringify(rows)}`);
const splitRows = disclosed(paidOut([
  tx('s', 'split', '2028-06-01', { classId: 'all', numerator: 4, denominator: 1, rounding: 'down' })])).options;
const sumOf = (/** @type {string[]} */ names) => names.reduce((sum, n) => sum + line(splitRows, n).units, 0);
check(line(splitRows, 'settled for cash').units === 4000
  && sumOf(['opening', 'granted']) - sumOf(['exercised', 'settled for cash', 'forfeited', 'expired'])
    === sumOf(['closing']), 'M11: foots after a split');

// ---------- M13: one grant-date fair value per unit ----------
const restated = disclosed(firm([grant(),
  tx('s', 'split', '2027-06-01', { classId: 'all', numerator: 4, denominator: 1, rounding: 'down' })]));
check(Math.abs(Number(restated.grantFairValue) - Number(line(restated.nonvested, 'granted').price)) < 1e-9,
  `M13: ${restated.grantFairValue} ${line(restated.nonvested, 'granted').price}`);

// ---------- M12: the value recorded on an exercise ----------
const net = firm([grant({ awardType: 'ISO', optionType: 'ISO', months: 0, cliffMonths: 0 }),
  tx('x', 'exercise', '2027-03-01', { grantId: 'g', shares: 1000, method: 'net', fmv: 10, withheldShares: 100 })]);
const [row] = form3921(net, 2027);
check(row.fmvOnExercise === 10 && !!row.fmvNote?.includes('1'), `M12: box 4 and the difference: ${row.fmvNote}`);
check(form3921Export(net, 2027).csv.includes(String(row.fmvNote)), 'M12: in the export');
const exerciseReport = runReport(net, /** @type {any} */ (REPORTS.find((r) => r.id === 'exercises')), {});
const reported = JSON.stringify(exerciseReport);
check(reported.includes('409A record') && reported.includes('9000'), 'M12: the report uses it: ' + reported);

// ---------- M14: a cash-out is not an unvested cancellation ----------
const left = firm([grant(),
  tx('co', 'cash_out', '2027-03-01', { grantId: 'g', units: 500, pricePerUnit: 3, amount: 1500 }),
  tx('t', 'terminate', '2027-07-15', { grantId: 'g' })]);
const lapsed = runReport(left, /** @type {any} */ (REPORTS.find((r) => r.id === 'lapsed')), { asOf: '2027-08-01' });
const [ended] = /** @type {any} */ (lapsed).rows;
// 18 of 48 months had vested: 1,800 of 4,800, so 3,000 had not
check(ended.cancelled === 3000, `M14: ${ended.cancelled}`);
// vested units given up are not unvested cancellations either
const gaveUp = firm([grant(), tx('fo', 'forfeit', '2027-07-01', { grantId: 'g', shares: 4000 }),
  tx('t', 'terminate', '2027-07-15', { grantId: 'g' })]);
const [dropped] = /** @type {any} */ (runReport(gaveUp,
  /** @type {any} */ (REPORTS.find((r) => r.id === 'lapsed')), { asOf: '2027-08-01' })).rows;
// 1,700 had vested when 4,000 were given up, so 3,100 of them were unvested
check(dropped.cancelled === 3100, `M14 give-up: ${dropped.cancelled}`);

// ---------- M15: the price paid on an early exercise ----------
const unexercised = firm([grant({ allowEarlyExercise: true })]);
const early = { ...unexercised, ledger: [...unexercised.ledger, bought] };
const refused = checkSave(unexercised, early);
check(refused.length === 0, 'M15: a saved exercise ' + JSON.stringify(refused));
const election = prepareElection(early, 'x', '2026-02-10');
check(election?.values.price === 1 && election.values.shares === 2000, 'M15: ' + JSON.stringify(election?.values));
