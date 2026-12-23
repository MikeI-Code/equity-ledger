// @ts-check
// node src/equityEvents.test.js : splits, preferred shares converting and repriced options.
import {
  deriveState, capTable, securityRows, waterfall, rule701, isoSplit, sbcExpense, form3921, fmvAt, equityStatement,
  healthChecks,
} from './model.js';
import { checkSave, previewEntries } from './ledgerCheck.js';
import { REPORTS } from './reports.js';
import { toOCF } from './ocf.js';
import { ocfToLedger } from './ocfImport.js';
import { validateStaged, applyDraftToData } from './pendingImport.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
const base = company({
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 1e6 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 1e6, issuePrice: 4 },
  ],
  fmvs: [{ id: 'f', date: '2024-01-01', value: 1, source: 'board' }],
  ledger: [
    tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 1000 }),
    tx('c', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 1005, price: 0.5 }),
    tx('s', 'issue', '2024-02-01', { holderId: 'ada', classId: 'seed', shares: 300, price: 4 }),
    tx('g', 'grant', '2024-03-01', {
      label: 'ES-1', holderId: 'ada', poolId: 'plan', awardType: 'ISO', optionType: 'ISO', shares: 400, strike: 2,
      vestStart: '2024-03-01', months: 4, cliffMonths: 0, every: 1,
    }),
    tx('x', 'exercise', '2024-09-01', { grantId: 'g', shares: 100 }),
  ],
});
const at = (/** @type {any} */ data, date = '2025-12-31') => deriveState(data, date);
const split = (/** @type {object} */ rest = {}) => tx('sp', 'split', '2025-01-01', {
  classId: 'all', numerator: 10, denominator: 1, rounding: 'down', ...rest,
});

// ---------- split of every class ----------
const ten = withEntries(base, [split()]);
assert(checkSave(base, ten).length === 0, `a split saves: ${checkSave(base, ten).map((p) => p.message)}`);
const [before, after] = [at(base), at(ten)];
assert(after.grants[0].shares === 4000 && after.grants[0].strike === 0.2, 'awards');
assert(after.grants[0].outstanding === 3000 && after.pools[0].available === 6000, 'what is left, and the plan');
assert(after.certs.reduce((a, c) => a + c.shares, 0) === 10 * before.certs.reduce((a, c) => a + c.shares, 0),
  'certificates');
assert(at(ten, '2024-12-31').grants[0].shares === 400, 'earlier dates show the old numbers');
assert(fmvAt(ten, '2025-06-01')?.value === 0.1 && fmvAt(ten, '2024-06-01')?.value === 1, 'value per share');
const figures = (/** @type {any} */ data) => {
  const st = at(data);
  const table = capTable(data, st);
  return {
    pct: table.rows.map((r) => r.pctFD.toFixed(9)),
    exit: waterfall(data, st, 1e6).holders.map((r) => Math.round(r.total)),
    r701: rule701(data, st).sold,
    iso: isoSplit(data, st).map((r) => Math.round(r.isoShares * r.valuePerShare)),
    sbc: sbcExpense(data, st).grants.map((g) => Math.round(Number(g.fairValue))),
    statement: equityStatement(data, st, 'ada').grants.map((g) => [g.costToExercise, g.spreadAtFmv, g.spreadAtRound]),
    health: healthChecks(data, st).map((i) => i.level).join(),
    value: securityRows(data, st).map((r) => Math.round(r.value)),
    form: form3921(data, 2024).map((r) => [r.shares, r.exercisePrice, r.fmvOnExercise]),
    exercises: REPORTS.find((r) => r.id === 'exercises')?.rows(data, { from: '', to: '', asOf: st.asOf }),
  };
};
const [was, now] = [figures(base), figures(ten)];
for (const key of /** @type {(keyof typeof was)[]} */ (Object.keys(was))) {
  assert(JSON.stringify(was[key]) === JSON.stringify(now[key]), `unchanged by a split: ${key}`);
}

// ---------- fractions, one class only, corrections ----------
const third = at(withEntries(base, [split({ numerator: 1, denominator: 10, classId: 'common' })]));
assert(third.certs.find((c) => c.id === 'c')?.shares === 100, 'rounded down');
assert(third.splits[0].dropped.some((d) => d.certId === 'c' && d.fraction === 0.5), 'the fraction is listed');
assert(third.certs.find((c) => c.id === 's')?.shares === 300, 'preferred counts stay');
assert(third.classes.find((c) => c.id === 'seed')?.conversionRatio === 0.1, 'their ratio changes instead');
assert(base.classes.find((/** @type {any} */ c) => c.id === 'seed')?.conversionRatio !== 0.1,
  'the records are not edited');
const terms = split({
  authorizedBefore: { common: 1e6 }, authorizedAfter: { common: 50 }, parAfter: { common: 0.001 },
});
assert(previewEntries(base, [terms]).map((p) => p.code).join().includes('over_authorized'),
  'too few authorized shares after the split is refused');
assert(previewEntries(base, [split({ authorizedBefore: 5, authorizedAfter: 5 })]).map((p) =>
  p.code).join() === 'bad_value',
  'terms are given for each class');
const undone = withEntries(ten, [tx('v', 'correction', '2025-02-01', { targetId: 'sp', action: 'void', reason: 'r' })]);
assert(JSON.stringify(at(undone).certs) === JSON.stringify(before.certs), 'voiding restores the numbers');
assert(at(ten).certs.map((c) => c.label).join() === before.certs.map((c) => c.label).join(), 'numbers are kept');

// ---------- preferred into common ----------
const convert = (/** @type {object} */ rest = {}) => tx('cv', 'convert_class', '2025-02-01', {
  certId: 's', shares: 100, toClassId: 'common', ratio: 2, ...rest,
});
const conv = at(withEntries(base, [convert()]));
const made = conv.certs.find((c) => c.id === 'cv');
assert(made?.shares === 200 && made.price === 2 && made.classId === 'common', 'common at the same money paid');
assert(conv.certs.find((c) => c.id === 'cv_r')?.shares === 200, 'the rest stays preferred');
assert(previewEntries(base, [convert({ shares: 301 })])[0].code === 'convert_unavailable', 'not more than held');
assert(previewEntries(base, [convert({ certId: 'c' })])[0].code === 'convert_unavailable', 'preferred only');

// ---------- repricing ----------
const reprice = (/** @type {object} */ rest = {}) => tx('rp', 'reprice', '2025-03-01', {
  grantId: 'g', strike: 1.5, reason: 'under water', approvalRef: 'Board 3', ...rest,
});
const cheaper = withEntries(base, [reprice()]);
assert(at(cheaper).grants[0].strike === 1.5 && at(cheaper, '2025-01-01').grants[0].strike === 2, 'from its date');
assert(at(cheaper).grants[0].strikeHistory?.[0].from === 2, 'the old price is kept');
assert(form3921(cheaper, 2024)[0].exercisePrice === 2, 'an earlier exercise keeps its price');
assert(sbcExpense(cheaper, at(cheaper)).grants[0].fairValue === sbcExpense(base, at(base)).grants[0].fairValue,
  'expense is measured at grant');
assert(previewEntries(base, [reprice({ reason: '' })])[0].code === 'missing_field', 'a reason is needed');
assert(previewEntries(base, [reprice({ grantId: 'nope' })]).length > 0, 'the grant must exist');

// ---------- OCF round trip ----------
const all = withEntries(base, [split(), convert({ date: '2025-02-01' }), reprice()]);
assert(checkSave(base, all).length === 0, `all three together: ${checkSave(base, all).map((p) => p.message)}`);
const bundle = /** @type {any} */ (toOCF(all));
const items = bundle['Transactions.ocf.json'].items;
const types = items.map((/** @type {any} */ t) => t.object_type);
for (const type of ['TX_STOCK_CLASS_SPLIT', 'TX_STOCK_CONVERSION', 'TX_EQUITY_COMPENSATION_REPRICING']) {
  assert(types.includes(type), `exported: ${type}`);
}
const read = ocfToLedger(bundle);
assert(read.report.reconciliation.ok && read.report.skipped.length === 0,
  `and read back: ${JSON.stringify(read.report.reconciliation)} ${JSON.stringify(read.report.skipped)}`);
for (const type of ['split', 'convert_class', 'reprice']) {
  assert(read.draft.entries.some((/** @type {any} */ e) => e.type === type), `imported: ${type}`);
}

// ---------- certificate numbers with a backdated and a corrected split ----------
const labels = (/** @type {any} */ data) => at(data).allCerts.map((c) => c.label).sort().join();
const moved = tx('tr', 'transfer', '2025-03-01', { certId: 'c', toHolderId: 'bo', shares: 5 });
const transferred = withEntries(base, [moved]);
const backdated = withEntries(transferred, [split({ recorded: '2025-06-01T00:00:00Z' })]);
assert(labels(backdated) === labels(transferred), 'a backdated split keeps the numbers');
const corrected = withEntries(backdated, [tx('fix', 'correction', '2025-07-01', {
  targetId: 'sp', action: 'replace', reason: 'ratio', entry: split({ numerator: 3 }),
})]);
assert(labels(corrected) === labels(transferred), 'and so does a corrected one');
assert(at(corrected).certs.find((c) => c.id === 'tr')?.shares === 5, 'the later transfer reads in its own shares');
assert(at(corrected).certs.find((c) => c.id === 'tr_r')?.shares === 3010, 'with the balance of the split holding');

// ---------- SAFEs on both sides ----------
const safe = (/** @type {string} */ id, /** @type {string} */ date) => [
  tx(id, 'safe', date, { holderId: 'bo', amount: 1000, cap: 1e6, label: id }),
  tx(id + 'i', 'issue', date, { holderId: 'bo', classId: 'seed', shares: 100, price: 10, safeId: id,
    source: 'SAFE conversion' }),
  tx(id + 'c', 'safe_convert', date, { safeId: id, shares: 100 }),
];
const early = withEntries(base, safe('early', '2024-06-01'));
const safes = withEntries(early, [split(), ...safe('late', '2025-04-01')]);
assert(checkSave(early, safes).length === 0, 'SAFE pairs save around a split');
const held = (/** @type {any} */ data, /** @type {string} */ id) => at(data).certs.find((c) => c.id === id)?.shares;
assert(held(safes, 'earlyi') === 1000 && held(safes, 'latei') === 100, 'only the earlier one is split');
assert(at(safes).safes.every((s) => s.status === 'converted' && s.cap === 1e6), 'the dollar cap stays');
const removed = withEntries(safes, ['latei', 'latec'].map((targetId) => (
  tx('v' + targetId, 'correction', '2025-05-01', { targetId, action: 'void', reason: 'r' })
)));
assert(checkSave(safes, removed).length === 0 && held(removed, 'earlyi') === 1000, 'and a pair can be voided');

// ---------- authorized shares on both sides, class edits, two splits ----------
const tight = {
  ...base, classes: base.classes.map((/** @type {any} */ c) => (c.id === 'common' ? { ...c, authorized: 2000 } : c)),
};
const grown = split({ authorizedBefore: { common: 2000 }, authorizedAfter: { common: 25000 } });
const bigger = withEntries(tight, [grown]);
assert(checkSave(tight, bigger).length === 0, 'authorized rises with the split');
const issue = (/** @type {string} */ date, /** @type {number} */ shares) => (
  tx('n', 'issue', date, { holderId: 'bo', classId: 'common', shares, price: 1 })
);
assert(previewEntries(bigger, [issue('2024-12-01', 1000)])[0].code === 'over_authorized', 'old limit before it');
assert(previewEntries(bigger, [issue('2025-02-01', 2000)]).length === 0, 'new limit after it');
const raised = { ...bigger, classes: bigger.classes.map((/** @type {any} */ c) =>
  (c.id === 'common' ? { ...c, authorized: 90000 } : c)) };
assert(at(raised).classes.find((c) => c.id === 'common')?.authorized === 90000, 'a later edit of the class stands');
assert(previewEntries(raised, [issue('2025-02-01', 50000)]).length === 0, 'and is what issues are checked against');
assert(previewEntries(base, [split({ authorizedAfter: { common: 5 } })])[0].code === 'bad_value',
  'the old number must be recorded');
const twice = withEntries(base, [split(), tx('sp2', 'split', '2025-06-01', {
  classId: 'all', numerator: 1, denominator: 2, rounding: 'down',
})]);
assert(at(twice).grants[0].shares === 2000 && at(twice).grants[0].strike === 0.4, 'two splits in a row');
assert(fmvAt(twice, '2025-07-01')?.value === 0.2, 'and the value follows both');

// ---------- a lapse, then a split, through OCF ----------
const lapsedThenSplit = withEntries(base, [
  tx('t', 'terminate', '2024-10-01', { grantId: 'g' }), split(),
]);
const out = /** @type {any} */ (toOCF(lapsedThenSplit, { asOf: '2025-12-31' }));
const lapse = out['Transactions.ocf.json'].items.find((/** @type {any} */ t) => t.id === 'tx_g_lapse');
assert(lapse?.quantity === '300', 'the lapse is in the shares of its own day');
assert(ocfToLedger(out).report.reconciliation.ok, 'and reconciles');

// ---------- through an assistant draft ----------
const staged = validateStaged({
  entries: [split(), convert({ date: '2025-02-01' }), reprice()].map(({ recorded: _r, by: _b, ...e }) => e),
}, /** @type {any} */ (base));
assert(staged.report?.reconciliation.ok, `a draft of all three passes: ${staged.errors}`);
const applied = structuredClone(base);
applyDraftToData(applied, staged.draft, { files: ['x'], report: staged.report });
assert(checkSave(base, applied).length === 0 && at(applied).grants[0].strike === 1.5, 'and saves');
const oldLate = withEntries(base, [
  tx('t', 'terminate', '2024-10-01', { grantId: 'g' }), tx('z', 'exercise', '2025-06-01', { grantId: 'g', shares: 5 }),
]);
const other = validateStaged({
  entries: [{ id: 'dt', type: 'terminate', date: '2025-07-01', holderId: 'bo' }],
}, /** @type {any} */ (oldLate));
assert(other.report?.reconciliation.ok, 'a late exercise already saved is not the draft\'s problem');
