// @ts-check
// node src/awardEvents.test.js : offers, conditions, phantom units, net and early exercise and cash-outs, through the
// replay, the save check and every consumer of the ledger.
import {
  deriveState, capTable, securityRows, sbcExpense, healthChecks, equityStatement, elections83b,
} from './model.js';
import { previewEntries } from './ledgerCheck.js';
import { unusedReserve } from './reserve.js';
import { holderSnapshot } from './portal.js';
import { toOCF } from './ocf.js';
import { ocfToLedger, draftData } from './ocfImport.js';
import { REPORTS, runReport } from './reports.js';
import { SOURCES, newDef, runCustom } from './reportBuilder.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
const same = (/** @type {unknown} */ a, /** @type {unknown} */ b, /** @type {string} */ m) =>
  assert(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)}`);
const award = (/** @type {string} */ id, /** @type {string} */ awardType, extra = {}) => tx(id, 'grant', '2024-01-01', {
  label: id, holderId: 'ada', poolId: 'plan', awardType, optionType: awardType, shares: 480, strike: 1,
  vestStart: '2024-01-01',
  months: 48, cliffMonths: 0, every: 1, ...extra,
});
const firm = (/** @type {any[]} */ ledger, pool = {}) => company({
  pools: [{ id: 'plan', name: 'Plan', classId: 'common', ...pool }],
  fmvs: [{ id: 'f', date: '2023-06-01', value: 4, classId: 'common' }],
  ledger: [tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 5000 }), ...ledger],
});
const grantOf = (/** @type {any} */ data, /** @type {string} */ id, asOf = '2025-01-01') => {
  const s = deriveState(data, asOf);
  return /** @type {any} */ ([...s.grants, ...s.phantoms].find((g) => g.id === id));
};
const codes = (/** @type {any} */ data, /** @type {any[]} */ entries) => previewEntries(data, entries)
  .map((p) => p.code);

// ---- offers ----
const offered = firm([award('o', 'ISO', { offer: { status: 'offered', expiresOn: '2024-02-01' } })]);
assert(grantOf(offered, 'o', '2024-02-01').offerStatus === 'offered', 'open through its last day');
assert(grantOf(offered, 'o', '2024-02-01').exercisable === 0, 'nothing to exercise before acceptance');
assert(deriveState(offered, '2024-02-01').pools[0].available === 4520, 'reserved while offered');
assert(grantOf(offered, 'o', '2024-02-02').offerStatus === 'expired', 'expired the day after');
assert(deriveState(offered, '2024-02-02').pools[0].available === 5000, 'and back in the plan');
const declined = withEntries(offered, [tx('d', 'offer', '2024-01-15', { grantId: 'o', status: 'declined' })]);
assert(grantOf(declined, 'o').offerStatus === 'declined', 'declined');
assert(deriveState(declined, '2025-01-01').pools[0].available === 5000, 'declined units return');
const accepted = withEntries(offered, [tx('a', 'offer', '2024-01-15', { grantId: 'o', status: 'accepted' })]);
assert(grantOf(accepted, 'o').offerStatus === 'accepted' && grantOf(accepted, 'o').exercisable === 120, 'accepted');
assert(codes(offered, [tx('x', 'exercise', '2024-01-20', { grantId: 'o', shares: 1 })]).includes('offer_open'),
  'the server refuses an exercise before acceptance');
assert(codes(offered, [tx('a', 'offer', '2024-03-01', { grantId: 'o', status: 'accepted' })]).includes('offer_closed'),
  'and a late acceptance');
assert(grantOf(firm([award('o', 'ISO')]), 'o').offerStatus === undefined, 'old grants have no offer');

// ---- performance ----
const conditions = [{ id: 'c1', name: 'Revenue', kind: 'target', units: 240, minPct: 50, maxPct: 100,
  due: '2024-12-31' }];
const perf = firm([award('p1', 'RSU', { conditions })]);
assert(grantOf(perf, 'p1').vested === 60, 'only the time part vests before a result');
const half = tx('r', 'performance', '2024-06-01', { grantId: 'p1', conditionId: 'c1', pct: 50 });
assert(grantOf(withEntries(perf, [half]), 'p1').vested === 180, 'the earned half vests with the time part');
assert(deriveState(withEntries(perf, [half]), '2025-01-01').pools[0].available === 4640, 'the rest returns');
assert(codes(perf, [{ ...half, pct: 40 }]).includes('performance_unavailable'), 'below the minimum is refused');
assert(codes(withEntries(perf, [half]), [{ ...half, id: 'r2' }]).length > 0, 'one result per condition');
assert(healthChecks(perf, deriveState(perf, '2025-02-01')).some((i) => i.text.includes('"Revenue"')), 'overdue');

// ---- phantom ----
const phantom = firm([award('ph', 'PHANTOM')]);
const ps = deriveState(phantom, '2025-01-01');
assert(ps.grants.length === 0 && ps.phantoms.length === 1, 'kept apart');
assert(ps.pools[0].available === 5000 && capTable(phantom, ps).rows.every((r) => !r.options), 'never shares');
assert(securityRows(phantom, ps).some((r) => JSON.stringify(r).includes('Phantom')),
  'listed as phantom');
assert(codes(phantom, [tx('x', 'exercise', '2025-01-01', { grantId: 'ph', shares: 1 })]).includes('phantom_shares'),
  'no shares from phantom units');
const cash = tx('c', 'cash_out', '2025-01-01', { grantId: 'ph', units: 100, pricePerUnit: 3.5, amount: 350 });
same(codes(phantom, [cash]), [], 'cash-out accepted');
assert(codes(phantom, [{ ...cash, amount: 340 }]).length > 0, 'amount must be units times price');
assert(codes(phantom, [{ ...cash, units: 121, amount: 423.5 }]).includes('cash_out_over'), 'only vested units');
const paid = withEntries(phantom, [cash]);
assert(grantOf(paid, 'ph').exercisable === 20 && grantOf(paid, 'ph').outstanding === 380, 'units cancelled');
assert(equityStatement(paid, deriveState(paid, '2025-01-01'), 'ada').cashOuts?.length === 1, 'on the statement');
const ocfText = JSON.stringify(toOCF(paid, { asOf: '2025-01-01' }));
assert(!ocfText.includes('sec_ph'), 'phantom units are not securities in OCF');

// ---- net exercise ----
const nso = firm([award('n', 'NSO')]);
const net = tx('x', 'exercise', '2025-01-01', {
  grantId: 'n', shares: 100, method: 'net', fmv: 3, withheldToPool: true,
});
same(codes(nso, [net]), [], 'net exercise accepted');
assert(codes(nso, [{ ...net, fmv: 1 }]).includes('exercise_net'), 'refused when the value is not above the price');
const netted = withEntries(nso, [net]);
const ns = deriveState(netted, '2025-01-01');
same([ns.exercises[0].units, ns.exercises[0].withheld, ns.exercises[0].issued], [100, 34, 66], 'rounded up');
assert(ns.certs[0].shares === 66 && ns.certs[0].price === 0, 'no cash paid');
assert(ns.pools[0].available === 5000 - 480 + 34, 'withheld units return to the plan');
assert(unusedReserve(ns, 'common') === 5000 - 66, 'reserve covers everything not yet issued');
assert(!healthChecks(netted, ns).some((i) => /price/i.test(i.text) && i.text.includes(ns.certs[0].label)),
  'no missing-price warning');
const exerciseReport = runReport(netted, /** @type {any} */ (REPORTS.find((r) => r.id === 'exercises')), {
  asOf: '2025-01-01', from: '2025-01-01', to: '2025-12-31',
});
assert(exerciseReport.columns.some((/** @type {string[]} */ c) => c[0] === 'withheld'),
  'the report shows what was withheld');

// ---- early exercise ----
const early = firm([award('e', 'NSO', { allowEarlyExercise: true })]);
const buy = tx('x', 'exercise', '2024-07-01', { grantId: 'e', shares: 480, early: true });
same(codes(early, [buy]), [], 'early exercise accepted');
assert(codes(firm([award('e', 'NSO')]), [buy]).includes('early_not_allowed'), 'only when the grant or plan allows');
const bought = withEntries(early, [buy]);
const es = deriveState(bought, '2025-01-01');
assert(es.certs[0].vested === 120 && es.certs[0].unvested === 360, 'original schedule');
const election = elections83b(bought, deriveState(bought, '2024-07-10'));
assert(election.some((i) => i.txId === 'x' && i.holderId === 'ada' && JSON.stringify(i).includes('2024-07-31')),
  'the 83(b) clock runs from the exercise');

// ---- tags, departments, expense ----
assert(codes(nso, [{ ...net, tags: [''] }]).length > 0, 'empty tags are refused');
const tagged = withEntries(nso, [{ ...net, tags: ['board'] }]);
tagged.stakeholders = [{ id: 'ada', name: 'Ada Example', department: 'Sales', extra: { Office: 'North' } }];
const builder = runCustom(tagged, {
  ...newDef('stakeholders'), columns: ['name', 'department', 'extra'],
});
assert(builder.rows.some((/** @type {any} */ r) => r.department === 'Sales' && r.extra === 'Office: North'),
  'people details');
assert(SOURCES.some((s) => s.fields.some((f) => f.key === 'tags')), 'tags can be reported');
const snap = holderSnapshot(tagged, 'ada', '2025-01-01');
assert(!JSON.stringify(snap).includes('North'), 'the portal does not carry internal details');
const unaccepted = holderSnapshot(offered, 'ada', '2024-01-10');
assert(JSON.stringify(unaccepted).includes('Awaiting acceptance'), 'the portal says an offer is open');

const mixed = firm([award('iso', 'ISO'), award('rsa', 'RSA', { strike: 1 }), award('ph', 'PHANTOM')]);
const expense = sbcExpense(mixed, deriveState(mixed, '2025-01-01'));
assert(expense.grants.some((g) => g.awardType === 'RSA' && g.fairValue === 1440), 'restricted stock is expensed');
const unpriced = { ...mixed, fmvs: [] };
const missing = sbcExpense(unpriced, deriveState(unpriced, '2025-01-01'));
assert(missing.missing === 2 && !JSON.stringify(missing).includes('NaN'), 'missing values are marked');
same(missing.byYear, [], 'and left out of the total');

// ---- OCF there and back ----
const source = withEntries(firm([award('n', 'NSO'), award('e', 'NSO', { allowEarlyExercise: true })]), [
  { ...buy, id: 'x2', grantId: 'e' }, net,
]);
const read = ocfToLedger(toOCF(source, { asOf: '2025-01-01' }));
const back = draftData(read.draft, company());
const bs = deriveState(back, '2025-01-01');
same(bs.certs.map((c) => [c.shares, c.price, c.unvested || 0]).sort(), es.certs.length ? [[480, 1, 360], [66, 0, 0]]
  .sort() : [], 'net and early exercise survive export and import');

// ---- a split afterwards, and a correction that voids an entry ----
const split = tx('sp', 'split', '2025-02-01', {
  classId: 'all', numerator: 2, denominator: 1, rounding: 'down',
});
const after = deriveState(withEntries(paid, [split]), '2025-03-01');
assert(after.phantoms[0].outstanding === 760 && after.phantoms[0].cashedOut === 200, 'cash-out units split');
const perfSplit = grantOf(withEntries(perf, [half, split]), 'p1', '2025-03-01');
assert(perfSplit.vested === 380 && perfSplit.performanceMissed === 240, 'results split');
const voided = (/** @type {string} */ id) => tx('v_' + id, 'correction', '2025-03-01', {
  targetId: id, action: 'void', reason: 'typo',
});
assert(grantOf(withEntries(paid, [voided('c')]), 'ph').outstanding === 480, 'voiding a cash-out restores it');
assert(grantOf(withEntries(declined, [voided('d')]), 'o', '2024-01-20').offerStatus === 'offered', 'and an offer');
