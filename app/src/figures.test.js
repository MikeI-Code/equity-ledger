// @ts-check
// node src/figures.test.js : expected figures worked out by hand from the ledger contract and calendar arithmetic,
// without reading the code. The case ids (W, S, V, P, N, E, K, F, H, X, C) are those of that worksheet. Where the
// contract is silent the worksheet offered readings; a comment marks each place the app takes the other one.
import {
  capTable, deriveState, elections83b, modelRound, sbcExpense,
} from './model.js';
import { previewEntries } from './ledgerCheck.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

/** @typedef {Record<string, any>} Row */

const assert = asserter();
let failed = 0;
const eq = (/** @type {unknown} */ got, /** @type {unknown} */ want, /** @type {string} */ name) => {
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (!same) failed += 1;
  if (!same) assert(false, `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
const cents = (/** @type {number} */ n) => Math.round(n * 100) / 100;

const COMMON = { id: 'common', name: 'Common', kind: 'common', authorized: 1e7, par: 0.0001 };
const SEED = { id: 'seed', name: 'Series A', kind: 'preferred', authorized: 1e7, issuePrice: 2, conversionRatio: 1 };

/** A company with one plan reserving 100,000, and whatever entries follow. */
const firm = (/** @type {Row[]} */ ledger = [], /** @type {Row} */ over = {}) => company({
  classes: [COMMON, SEED],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common', ...over.plan }],
  fmvs: over.fmvs || [{ id: 'f', date: '2026-01-01', value: 1 }],
  ledger: [tx('p', 'pool', '2026-01-01', { poolId: 'plan', shares: 100000 }), ...ledger],
});
/** Grant G: 4,800 options over 48 months with a one year cliff. */
const G = (/** @type {Row} */ rest = {}) => tx('g', 'grant', '2026-01-15', {
  label: 'G', holderId: 'ada', poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 4800, strike: 1,
  vestStart: '2026-01-15', months: 48, cliffMonths: 12, every: 1, expiresOn: '2036-01-14',
  exerciseWindow: { default: 90 }, ...rest,
});
const leave = (/** @type {Row} */ rest = {}, date = '2027-07-15') => tx('t', 'terminate', date, {
  grantId: 'g', reason: 'resignation', ...rest,
});
const exercise = (/** @type {string} */ id, /** @type {string} */ date, /** @type {number} */ shares,
  /** @type {Row} */ rest = {}) => tx(id, 'exercise', date, { grantId: 'g', shares, ...rest });
const split = (/** @type {string} */ date, numerator = 2, denominator = 1, /** @type {Row} */ rest = {}) => (
  tx('sp', 'split', date, { classId: 'all', numerator, denominator, rounding: 'down', ...rest })
);
/** A replacement is a whole entry: the one corrected with the changes made. No changes voids it. */
const correct = (/** @type {string} */ id, /** @type {Row} */ target, /** @type {Row | null} */ changes) => (
  tx(id, 'correction', '2029-01-01', {
    targetId: target.id, reason: 'Entered wrongly', action: changes ? 'replace' : 'void',
    ...(changes ? { entry: { ...target, ...changes } } : {}),
  })
);

const at = (/** @type {any} */ data, /** @type {string} */ date) => deriveState(data, date);
const grant = (/** @type {any} */ data, /** @type {string} */ date, id = 'g') => {
  const state = at(data, date);
  return /** @type {any} */ ([...state.grants, ...state.phantoms].find((g) => g.id === id));
};
const free = (/** @type {any} */ data, /** @type {string} */ date) => at(data, date).pools[0].available;
const refused = (/** @type {any} */ data, /** @type {Row[]} */ entries) => (
  previewEntries(data, /** @type {any} */ (entries)).length > 0
);
const held = (/** @type {any} */ data, /** @type {string} */ date, /** @type {string} */ id) => (
  /** @type {any} */ (at(data, date).certs.find((c) => c.id === id))
);

/** The window of G after a departure: the last day can be exercised, the day after cannot. */
function lastDay(/** @type {string} */ name, /** @type {any} */ data, /** @type {string} */ last,
  /** @type {string} */ next, units = 1800) {
  eq(refused(data, [exercise('x', last, units)]), false, `${name}: allowed on ${last}`);
  eq(refused(data, [exercise('x', next, 1)]), true, `${name}: refused on ${next}`);
  eq(grant(data, next).exercisable, 0, `${name}: nothing exercisable on ${next}`);
}

// ---------- A. exercise windows ----------
const T = firm([G(), leave()]);
lastDay('W1 W2', T, '2027-10-13', '2027-10-14');
eq(grant(T, '2027-10-14').lapsed, 1800, 'W2 lapsed');
eq(['2027-07-14', '2027-07-15', '2027-10-13', '2027-10-14'].map((d) => free(T, d)),
  [95200, 98200, 98200, 100000], 'W3 plan balance');
const part = withEntries(T, [exercise('x', '2027-10-01', 500)]);
eq([grant(part, '2027-10-14').outstanding, free(part, '2027-10-14')], [0, 99500], 'W4');
// W5: recycle off only keeps lapsed vested options out of the plan (the plan form says so); unvested units return
const keeps = firm([G(), leave()], { plan: { recycle: false } });
eq([free(keeps, '2027-07-15'), free(keeps, '2027-10-14'), grant(keeps, '2027-10-14').exercisable],
  [98200, 98200, 0], 'W5');
const cause = firm([G({ exerciseWindow: { default: 90, for_cause: 0 } }), leave({ reason: 'for_cause' })]);
lastDay('W6', cause, '2027-07-15', '2027-07-16');
eq(free(cause, '2027-07-16'), 100000, 'W6 plan balance');
const died = firm([G({ exerciseWindow: { default: 90, death: 365 } }), leave({ reason: 'death' })]);
lastDay('W7', died, '2028-07-14', '2028-07-15');
const disabled = (/** @type {number | null} */ days, /** @type {Row} */ rest = {}) => firm([
  G({ exerciseWindow: { default: 90, disability: days }, ...rest }), leave({ reason: 'disability' }),
]);
lastDay('W8', disabled(180), '2028-01-11', '2028-01-12');
eq(refused(disabled(null), [exercise('x', '2033-05-01', 1800)]), false, 'W9 years later');
lastDay('W9', disabled(null), '2036-01-14', '2036-01-15');
eq(refused(disabled(null, { expiresOn: undefined }), [exercise('x', '2045-01-01', 1800)]), false, 'W10');
const planWindow = (/** @type {Row} */ window, /** @type {string} */ reason, /** @type {Row} */ rest = {}) => (
  firm([G({ exerciseWindow: undefined, ...rest }), leave({ reason })], { plan: { exerciseWindow: window } })
);
lastDay('W11', planWindow({ default: 60 }, 'resignation'), '2027-09-13', '2027-09-14');
lastDay('W12', planWindow({ default: 60, death: 180 }, 'death'), '2028-01-11', '2028-01-12');
lastDay('W13', planWindow({ death: 365 }, 'death', { exerciseWindow: { default: 90 } }), '2027-10-13', '2027-10-14');
lastDay('W14', firm([G({ exerciseWindow: undefined }), leave()]), '2027-10-13', '2027-10-14');
lastDay('W15', firm([G(), leave({ exercisableUntil: '2028-01-31' })]), '2028-01-31', '2028-02-01');
lastDay('W16', firm([G(), leave({ exercisableUntil: '2040-01-01' })]), '2036-01-14', '2036-01-15');
const short = firm([G({ expiresOn: '2027-08-31' }), leave()]);
lastDay('W17', short, '2027-08-31', '2027-09-01');
eq(free(short, '2027-09-01'), 100000, 'W17 plan balance');
const rsu = firm([G({ awardType: 'RSU', optionType: 'RSU', strike: 0 }), leave()]);
eq([grant(rsu, '2028-01-01').outstanding, grant(rsu, '2028-01-01').vested, free(rsu, '2028-01-01')],
  [1800, 1800, 98200], 'W18');
const warrant = firm([
  G({ awardType: 'WARRANT', optionType: 'WARRANT', poolId: '', classId: 'common', months: 0, cliffMonths: 0,
    exerciseWindow: undefined }),
  tx('t', 'terminate', '2027-07-15', { holderId: 'ada', reason: 'resignation' }),
]);
eq(grant(warrant, '2027-10-14').exercisable, 4800, 'W19');
const early19 = firm([G(), leave({}, '2027-07-14')]);
eq([grant(early19, '2027-07-14').vested, free(early19, '2027-07-14')], [1700, 98300], 'W20');
lastDay('W20', early19, '2027-10-12', '2027-10-13', 1700);
lastDay('W21', firm([G(), leave({}, '2027-11-30')]), '2028-02-28', '2028-02-29', 2200);
lastDay('W22', firm([G({ exerciseWindow: { default: 60 } }), leave({}, '2027-12-31')]), '2028-02-29', '2028-03-01',
  2300);
const monthEnd = firm([G({ date: '2026-01-31', vestStart: '2026-01-31' })]);
eq(['2027-01-30', '2027-01-31', '2027-02-27', '2027-02-28', '2027-03-28', '2027-03-31', '2028-02-28', '2028-02-29']
  .map((d) => grant(monthEnd, d).vested), [0, 1200, 1200, 1300, 1300, 1400, 2400, 2500], 'W23');

// ---------- B. splits ----------
const founder = tx('cf', 'issue', '2026-01-01', { holderId: 'bo', classId: 'common', shares: 1000000, price: 0.0001 });
const S = firm([founder, G()]);
const S1 = withEntries(S, [split('2027-03-01')]);
const s1 = grant(S1, '2027-03-01');
eq([held(S1, '2027-03-01', 'cf').shares, s1.shares, s1.vested, s1.shares - s1.vested, s1.strike],
  [2000000, 9600, 2600, 7000, 0.5], 'S1 holdings');
const terms = (/** @type {any} */ data, /** @type {string} */ date) => {
  const common = /** @type {any} */ (at(data, date).classes.find((c) => c.id === 'common'));
  return [common.authorized, common.par];
};
eq([at(S1, '2027-03-01').pools[0].reservedTotal, free(S1, '2027-03-01'), ...terms(S1, '2027-03-01')],
  [200000, 190400, 1e7, 0.0001], 'S1 plan and class');
eq([held(S1, '2027-02-28', 'cf').shares, grant(S1, '2027-02-28').shares, grant(S1, '2027-02-28').vested,
  grant(S1, '2027-02-28').strike, free(S1, '2027-02-28')], [1000000, 4800, 1300, 1, 95200], 'S2');
const S3 = withEntries(S, [split('2027-03-01', 2, 1, {
  authorizedBefore: { common: 1e7 }, authorizedAfter: { common: 2e7 }, parBefore: { common: 0.0001 },
  parAfter: { common: 0.00005 },
})]);
eq([terms(S3, '2027-02-28'), terms(S3, '2027-03-01')], [[1e7, 0.0001], [2e7, 0.00005]], 'S3');
eq(grant(S1, '2028-01-15').vested, 4800, 'S4');
const S5 = withEntries(S, [exercise('x', '2027-02-01', 500), split('2027-03-01')]);
eq([held(S5, '2027-03-01', 'x').shares, grant(S5, '2027-03-01').outstanding, grant(S5, '2027-03-01').exercisable,
  at(S5, '2027-03-01').pools[0].reservedTotal, free(S5, '2027-03-01')], [1000, 8600, 1600, 200000, 190400], 'S5');
const S6 = withEntries(firm([founder, tx('cg', 'issue', '2026-01-01', {
  holderId: 'ada', classId: 'common', shares: 1000001, price: 0.0001,
}), G({ strike: 0.5 })], { fmvs: [{ id: 'f', date: '2026-01-01', value: 0.6 }] }), [split('2027-03-01', 1, 3)]);
const s6 = at(S6, '2027-03-01');
eq([held(S6, '2027-03-01', 'cf').shares, held(S6, '2027-03-01', 'cg').shares, s6.grants[0].strike,
  s6.pools[0].reservedTotal], [333333, 333333, 1.5, 33333], 'S6');
eq(s6.splits[0].dropped.filter((d) => d.certId.startsWith('c')).map((d) => Number(d.fraction.toFixed(4))),
  [0.3333, 0.6667], 'S6 dropped fractions');
const S7 = firm([G({ shares: 10000 }), split('2027-07-15', 1, 3)]);
eq([grant(S7, '2027-07-15').shares, grant(S7, '2027-07-15').vested, at(S7, '2027-07-15').pools[0].reservedTotal,
  free(S7, '2027-07-15')], [3333, 1250, 33333, 30000], 'S7');
eq(['2028-01-15', '2029-01-15', '2030-01-15'].map((d) => grant(S7, d).vested), [1666, 2500, 3333], 'S8');
const S9 = firm([G({ shares: 300 }), split('2027-03-01', 3, 2), exercise('x', '2030-01-15', 450)]);
const x9 = /** @type {any} */ (at(S9, '2030-01-15').exercises[0]);
eq([x9.units, Number(x9.strike.toFixed(4)), cents(x9.units * x9.strike)], [450, 0.6667, 300], 'S9');

const series = tx('ps', 'issue', '2026-01-01', { holderId: 'ada', classId: 'seed', shares: 100000, price: 2 });
const S10base = firm([founder, series]);
const commonOnly = split('2027-03-01', 2, 1, { classId: 'common' });
const S10 = withEntries(S10base, [commonOnly]);
const pref = (/** @type {any} */ data, date = '2027-04-01') => {
  const state = at(data, date);
  const cls = /** @type {any} */ (state.classes.find((c) => c.id === 'seed'));
  const shares = state.certs.filter((c) => c.classId === 'seed').reduce((a, c) => a + c.shares, 0);
  return [shares, cls.issuePrice, cls.conversionRatio];
};
eq(pref(S10), [100000, 2, 2], 'S10 preferred terms');
const ownership = (/** @type {any} */ data, /** @type {string} */ holderId, date = '2027-04-01') => {
  const table = capTable(data, at(data, date));
  const row = /** @type {any} */ (table.rows.find((r) => r.holderId === holderId));
  return [row.fd, Number(row.pctFD.toFixed(8))];
};
eq([held(S10, '2027-04-01', 'cf').shares, ownership(S10, 'ada'), ownership(S10base, 'ada')[1]],
  [2000000, [200000, 0.08333333], 0.08333333], 'S10 ownership is unchanged');
const S11 = withEntries(S10, [tx('cv', 'convert_class', '2027-04-01', {
  certId: 'ps', shares: 10000, toClassId: 'common',
})]);
eq([held(S11, '2027-04-01', 'cv').shares, held(S11, '2027-04-01', 'cv_r').shares, ownership(S11, 'ada')[0]],
  [20000, 90000, 200000], 'S11');
const S12 = withEntries(S10base, [split('2027-03-01', 2, 1, { classId: 'seed' })]);
eq([...pref(S12), ownership(S12, 'ada')[0], held(S12, '2027-04-01', 'cf').shares], [200000, 1, 0.5, 100000, 1000000],
  'S12');
const S13 = withEntries(S10base, [split('2027-03-01')]);
eq([...pref(S13), held(S13, '2027-04-01', 'cf').shares], [200000, 1, 1, 2000000], 'S13');

const safe = tx('sf', 'safe', '2026-02-01', { holderId: 'ada', label: 'SAFE-1', amount: 500000, cap: 1e7 });
const S14 = firm([{ ...founder, shares: 9400000 }, safe]);
const converts = (/** @type {any} */ data) => {
  const round = modelRound(data, at(data, '2027-04-01'), { preMoney: 1e8, investment: 1e6, targetPoolPct: 0 });
  return [round.safes[0].shares, round.safes[0].amount, round.safes[0].safe.cap];
};
eq([converts(S14), converts(withEntries(S14, [split('2027-03-01')]))],
  [[500000, 500000, 1e7], [1000000, 500000, 1e7]], 'S14');
const note = tx('n', 'safe', '2026-02-01', {
  holderId: 'ada', label: 'N-1', kind: 'note', amount: 100000, discount: 0.2, cap: 8e6,
});
const n15 = /** @type {any} */ (at(firm([series, note, split('2027-03-01')]), '2027-04-01'));
eq([n15.safes[0].amount, n15.safes[0].discount, n15.safes[0].cap, n15.classes[1].issuePrice],
  [100000, 0.2, 8e6, 1], 'S15');
const S16 = firm([G(), leave(), split('2027-09-01')]);
eq([grant(S16, '2027-10-13').exercisable, grant(S16, '2027-10-13').strike], [3600, 0.5], 'S16 window open');
eq([grant(S16, '2027-10-14').lapsed, free(S16, '2027-10-14')], [3600, 200000], 'S16 lapsed');
const before17 = firm([G(), exercise('x', '2027-03-01', 100), split('2027-03-01')]);
const after17 = firm([G(), split('2027-03-01'), exercise('x', '2027-03-01', 100)]);
const paid = (/** @type {any} */ data) => {
  const x = /** @type {any} */ (at(data, '2027-03-01').exercises[0]);
  return [cents(x.units * x.strike), held(data, '2027-03-01', 'x').shares];
};
eq([paid(before17), paid(after17)], [[100, 200], [50, 100]], 'S17');

// ---------- C. conversion ----------
const P = firm([
  { ...founder, shares: 990000 }, { ...series, id: 'pc', shares: 10000 },
], {});
P.classes = [COMMON, { ...SEED, conversionRatio: 1.5 }];
const convert = (/** @type {number} */ shares, /** @type {Row} */ rest = {}) => (
  tx('cv', 'convert_class', '2027-04-01', { certId: 'pc', shares, toClassId: 'common', ...rest })
);
const after = (/** @type {Row} */ entry, date = '2027-04-01') => {
  const data = withEntries(P, [/** @type {any} */ (entry)]);
  const table = capTable(data, at(data, date));
  return [table.classTotals.seed || 0, table.classTotals.common, table.fullyDiluted - table.poolAvailable];
};
eq(after(convert(10000), '2027-03-31'), [10000, 990000, 1005000], 'V1 before V5');
eq(after(convert(10000)), [0, 1005000, 1005000], 'V1');
eq(after(convert(4000)), [6000, 996000, 1005000], 'V2');
eq(after(convert(1001, { ratio: 1.25 }))[1], 991251, 'V3');
eq(after(convert(4000, { ratio: 2 })), [6000, 998000, 1007000], 'V4');

// ---------- D. repricing ----------
const reprice = (/** @type {number} */ strike) => tx('rp', 'reprice', '2027-06-01', {
  grantId: 'g', strike, reason: 'Under water', approvalRef: 'A1',
});
const D = firm([G(), reprice(0.4), exercise('x1', '2027-05-31', 100), exercise('x2', '2027-06-01', 100)]);
const costs = (/** @type {any} */ data) => at(data, '2027-06-01').exercises
  .map((/** @type {any} */ x) => cents(x.units * x.strike));
eq([costs(D), grant(D, '2027-06-01').shares, free(D, '2027-06-01')], [[100, 40], 4800, 95200], 'P1');
eq([grant(D, '2027-05-31').strike, grant(D, '2027-06-01').strike], [1, 0.4], 'P2');
const D3 = withEntries(D, [split('2027-09-01')]);
eq(['2027-05-31', '2027-08-31', '2027-09-01'].map((d) => grant(D3, d).strike), [1, 0.4, 0.2], 'P3');

// ---------- E. net exercise ----------
const net = (/** @type {number} */ shares, /** @type {number} */ strike, /** @type {number} */ fmv,
  /** @type {Row} */ rest = {}, /** @type {Row} */ plan = {}) => {
  const entry = exercise('x', '2027-07-20', shares, { method: 'net', fmv, ...rest });
  const data = firm([G({ strike })], { plan });
  if (refused(data, [entry])) return 'refused';
  const done = withEntries(data, [entry]);
  const x = /** @type {any} */ (at(done, '2027-07-20').exercises[0]);
  return [x.withheld, x.issued, grant(done, '2027-07-20').outstanding, free(done, '2027-07-20')];
};
eq(net(1000, 2, 10), [200, 800, 3800, 95200], 'N1 N7');
eq(net(1000, 1.75, 6.4), [274, 726, 3800, 95200], 'N2');
eq(net(300, 0.07, 0.21), [100, 200, 4500, 95200], 'N3');
eq([net(1000, 2, 2), net(1000, 2, 1.5)], ['refused', 'refused'], 'N4 N5');
eq(net(1000, 2, 10, { withheldToPool: true }), [200, 800, 3800, 95400], 'N6');
// N8: recycle off governs lapsed options only; the choice on the exercise decides where withheld shares go
eq(net(1000, 2, 10, { withheldToPool: true }, { recycle: false }), [200, 800, 3800, 95400], 'N8');
eq(refused(T, [exercise('x', '2027-10-14', 1000, { method: 'net', fmv: 10 })]), true, 'N9');

// ---------- F. early exercise ----------
const iso = (/** @type {Row} */ rest = {}) => G({
  awardType: 'ISO', optionType: 'ISO', shares: 48000, strike: 0.5, allowEarlyExercise: true, ...rest,
});
const buy = (date = '2026-07-15') => exercise('x', date, 48000, { early: true });
const E1 = firm([iso(), buy()]);
const bought = held(E1, '2026-07-15', 'x');
const due = (/** @type {any} */ data) => elections83b(data, at(data, '2029-01-01'), '2029-01-01').map((e) => e.due);
eq([cents(bought.shares * bought.price), bought.shares, bought.restricted.vestStart, due(E1),
  grant(E1, '2026-07-15').outstanding, free(E1, '2026-07-15')],
[24000, 48000, '2026-01-15', ['2026-08-14'], 0, 52000], 'E1');
eq(refused(firm([iso({ allowEarlyExercise: undefined })]), [buy()]), true, 'E2');
eq(refused(firm([iso({ allowEarlyExercise: false })], { plan: { allowEarlyExercise: true } }), [buy()]), true, 'E3');
const buyBack = (/** @type {any} */ data, /** @type {string} */ date, /** @type {string} */ id = 'x') => {
  const c = held(data, date, id);
  return [c.vested, c.unvested, cents(c.unvested * c.price)];
};
eq(buyBack(E1, '2027-01-15'), [12000, 36000, 18000], 'E4');
const gone = leave({ grantId: undefined, holderId: 'ada' });
const E5 = firm([iso(), buy(), gone]);
eq([buyBack(E5, '2027-07-15'), grant(E5, '2028-01-01').outstanding, free(E5, '2028-01-01')],
  [[18000, 30000, 15000], 0, 52000], 'E5');
const repurchase = tx('rb', 'repurchase', '2027-08-20', { certId: 'x', shares: 30000 });
eq(free(withEntries(E5, [repurchase]), '2028-01-01'), 82000, 'E5 after the repurchase');
const E6 = firm([iso(), buy(), split('2027-03-01'), gone]);
eq([held(E6, '2027-07-15', 'x').shares, held(E6, '2027-07-15', 'x').price, ...buyBack(E6, '2027-07-15').slice(1),
  due(E6)], [96000, 0.25, 60000, 15000, ['2026-08-14']], 'E6');
eq(['2028-01-30', '2027-01-30', '2026-12-15'].map((d) => due(firm([iso(), buy(d)]))[0]),
  ['2028-02-29', '2027-03-01', '2027-01-14'], 'E7');

// ---------- G. cash-out ----------
const cashOut = (/** @type {number} */ units, /** @type {number} */ amount) => tx('co', 'cash_out', '2028-01-15', {
  grantId: 'g', units, pricePerUnit: 3.5, amount,
});
const K = firm([G(), cashOut(1000, 3500)]);
const k = grant(K, '2028-01-15');
eq([at(K, '2028-01-15').cashOuts[0].amount, k.exercisable, k.shares - k.vested - k.cancelled + 1000, k.outstanding,
  at(K, '2028-01-15').certs.length, free(K, '2028-01-15')], [3500, 1400, 3400, 3800, 0, 96200], 'K1');
eq(refused(firm([G()]), [cashOut(2401, 8403.5)]), true, 'K2');
eq([grant(K, '2029-01-15').exercisable, grant(K, '2030-01-15').vested], [2600, 3800], 'K3');
eq(refused(firm([G()]), [cashOut(1000, 3000)]), true, 'K4');

// ---------- H. performance ----------
const cond = (/** @type {string} */ id, /** @type {Row} */ size) => ({
  id, name: id, kind: 'target', due: '2027-12-31', ...size,
});
const perf = (/** @type {Row[]} */ conditions = [cond('c1', { units: 10000 })], shares = 10000) => firm([
  G({ awardType: 'RSU', optionType: 'RSU', strike: 0, shares, conditions }),
]);
const result = (/** @type {number} */ pct) => tx('r', 'performance', '2027-03-01', {
  grantId: 'g', conditionId: 'c1', pct,
});
const outcome = (/** @type {any} */ data) => {
  const g = grant(data, '2027-03-01');
  return [g.vested, g.cancelled, free(data, '2027-03-01')];
};
eq(free(perf(), '2027-03-01'), 90000, 'H before the result');
eq(outcome(withEntries(perf(), [result(60)])), [6000, 4000, 94000], 'F1');
eq(outcome(withEntries(perf(), [result(0)])), [0, 10000, 100000], 'F2');
// F3: results above 100% are not supported (they would take more from the plan than the award), so refused
eq(refused(perf([cond('c1', { units: 10000, maxPct: 150 })]), [result(150)]), true, 'F3');
eq(refused(perf(), [result(120)]), true, 'F4');
eq(refused(perf([cond('c1', { units: 10000, minPct: 50 })]), [result(40)]), true, 'F5');
const two = perf([cond('c1', { pct: 25 }), cond('c2', { pct: 75 })], 20000);
eq([...outcome(withEntries(two, [result(80)])), grant(withEntries(two, [result(80)]), '2027-03-01').undecided],
  [4000, 1000, 81000, 15000], 'F6');
eq([grant(perf(), '2028-06-01').vested, grant(perf(), '2028-06-01').outstanding, free(perf(), '2028-06-01')],
  [0, 10000, 90000], 'F7');

// ---------- I. phantom units ----------
const million = { ...founder, shares: 1000000 };
const phantom = G({ awardType: 'PHANTOM', optionType: 'PHANTOM', shares: 5000, exerciseWindow: undefined });
const fd = (/** @type {any} */ data, date = '2028-01-15') => {
  const table = capTable(data, at(data, date));
  return [table.fullyDiluted - table.poolAvailable, table.fullyDiluted, free(data, date)];
};
const I = firm([million, phantom]);
eq([fd(I), fd(firm([million]))], [[1000000, 1100000, 100000], [1000000, 1100000, 100000]], 'H1');
const paidOut = tx('co', 'cash_out', '2028-01-15', { grantId: 'g', units: 1200, pricePerUnit: 2, amount: 2400 });
const I2 = withEntries(I, [paidOut]);
eq([grant(I2, '2028-01-15').exercisable, at(I2, '2028-01-15').certs.length, ...fd(I2)],
  [1300, 1, 1000000, 1100000, 100000], 'H2');
eq(refused(I, [exercise('x', '2028-01-15', 100)]), true, 'H3');

// ---------- J. corrections ----------
const changed = (/** @type {any} */ data, /** @type {Row[]} */ entries) => (
  withEntries(data, /** @type {any} */ (entries))
);
const X1 = changed(T, [correct('c', leave(), { date: '2027-06-15' })]);
eq([grant(X1, '2027-06-15').vested, grant(X1, '2027-06-15').cancelled], [1700, 3100], 'X1');
lastDay('X1', X1, '2027-09-13', '2027-09-14', 1700);
eq(free(X1, '2027-09-14'), 100000, 'X1 plan balance');
const X2 = changed(T, [correct('c', leave(), null)]);
eq([grant(X2, '2028-01-15').vested, free(X2, '2028-01-15'), grant(X2, '2028-01-15').lapsed], [2400, 95200, undefined],
  'X2');
const X3 = firm([G({ exerciseWindow: { default: 90, for_cause: 0 } }), leave(), exercise('x', '2027-09-01', 200)]);
eq(refused(X3, [correct('c', leave(), { reason: 'for_cause' })]), true, 'X3');
const X4 = changed(T, [correct('c', leave(), { exercisableUntil: '2027-12-31' })]);
eq([refused(T, [correct('c', leave(), { exercisableUntil: '2027-12-31' })]), free(X4, '2027-12-31'),
  free(X4, '2028-01-01')], [false, 98200, 100000], 'X4');
const X5 = changed(S1, [correct('c', split('2027-03-01'), { numerator: 3 })]);
const x5 = grant(X5, '2027-03-01');
eq([held(X5, '2027-03-01', 'cf').shares, x5.shares, Number(x5.strike.toFixed(4)),
  at(X5, '2027-03-01').pools[0].reservedTotal, free(X5, '2027-03-01')],
[3000000, 14400, 0.3333, 300000, 285600], 'X5');
const X6 = changed(S1, [exercise('x', '2027-03-10', 2000)]);
eq(refused(X6, [correct('c', split('2027-03-01'), null)]), true, 'X6');
const X7 = changed(S1, [correct('c', split('2027-03-01'), null)]);
const s7 = grant(X7, '2028-01-15');
eq([refused(S1, [correct('c', split('2027-03-01'), null)]), s7.shares, s7.strike,
  held(X7, '2028-01-15', 'cf').shares, free(X7, '2028-01-15')], [false, 4800, 1, 1000000, 95200], 'X7');
eq(costs(changed(D, [correct('c', reprice(0.4), { strike: 0.45 })])), [100, 45], 'X8');
const V2 = changed(P, [convert(4000)]);
eq(capTable(V2, at(changed(V2, [correct('c', convert(4000), { shares: 2000 })]), '2029-01-01')).classTotals,
  { common: 993000, seed: 8000 }, 'X9');
const netted = exercise('x', '2027-07-20', 1000, { method: 'net', fmv: 10, withheldToPool: true });
const N1 = firm([G({ strike: 2 }), netted]);
const X10 = changed(N1, [correct('c', netted, { fmv: 8 })]);
eq([at(X10, '2027-07-20').exercises[0].withheld, held(X10, '2027-07-20', 'x').shares,
  grant(X10, '2027-07-20').outstanding, free(X10, '2027-07-20')], [250, 750, 3800, 95450], 'X10');
const X11 = changed(E1, [correct('c', buy(), null)]);
eq([at(X11, '2026-07-15').certs.length, due(X11), grant(X11, '2026-07-15').outstanding, free(X11, '2026-07-15')],
  [0, [], 48000, 52000], 'X11');
const later = correct('c', gone, { date: '2027-08-15' });
eq(buyBack(changed(E5, [later]), '2027-08-15'), [19000, 29000, 14500], 'X12');
eq(refused(changed(E5, [repurchase]), [{ ...later, date: '2029-01-02' }]), true, 'X12 recorded repurchase');
const X13 = changed(K, [correct('c', cashOut(1000, 3500), { units: 600, amount: 2100 })]);
eq([at(X13, '2028-01-15').cashOuts[0].amount, grant(X13, '2028-01-15').exercisable,
  grant(X13, '2028-01-15').outstanding, free(X13, '2028-01-15')], [2100, 1800, 4200, 95800], 'X13');
const F1 = changed(perf(), [result(60)]);
const X14 = changed(F1, [correct('c1x', result(60), { pct: 80 })]);
eq(outcome(X14), [8000, 2000, 92000], 'X14');
eq(outcome(changed(X14, [correct('c2x', correct('c1x', result(60), { pct: 80 }), {
  entry: result(70),
})])), [7000, 3000, 93000], 'X15');
eq(outcome(changed(X14, [correct('c2x', correct('c1x', result(60), { pct: 80 }), null)])), [6000, 4000, 94000], 'X16');
eq(refused(firm([G(), exercise('x', '2027-02-01', 500)]), [correct('c', G(), { shares: 400 })]), true, 'X17');
const X18 = changed(I2, [correct('c', paidOut, null)]);
eq([grant(X18, '2028-01-15').exercisable, at(X18, '2028-01-15').cashOuts.length, ...fd(X18)],
  [2500, 0, 1000000, 1100000, 100000], 'X18');

// ---------- K. expense ----------
// The app values options with Black-Scholes, not from a figure typed in. A price of a millionth makes the value of an
// option the value of a share, so the worksheet's fair values can be given as the value per share on each grant date.
const values = [['2026-01-15', 1], ['2026-01-16', 2], ['2026-01-17', 0.6], ['2026-01-18', 0.5]];
const awards = (/** @type {string} */ id, /** @type {string} */ type, /** @type {number} */ shares,
  /** @type {string} */ date, /** @type {number} */ strike) => G({
  id, label: id, awardType: type, optionType: type, shares, date, strike,
});
const rsa = awards('rsa', 'RSA', 12000, '2026-01-15', 0.01);
const unit = awards('rsu', 'RSU', 4800, '2026-01-16', 0);
const option = awards('nso', 'NSO', 4800, '2026-01-17', 0.000001);
const sar = awards('sar', 'SAR', 2400, '2026-01-18', 0.000001);
const books = (/** @type {Row[]} */ entries) => firm(entries, {
  fmvs: values.map(([date, value]) => ({ id: String(date), date, value })),
});
const cost = (/** @type {any} */ data, date = '2028-01-15') => Object.fromEntries(sbcExpense(data, at(data, date))
  .grants.map((g) => [g.grantId, [g.fairValue, g.recognised]]));
const all = books([rsa, unit, option, sar]);
const c = cost(all);
eq([c.rsa, c.rsu, c.nso, c.sar], [[11880, 5940], [9600, 4800], [2880, 1440], [1200, 600]], 'C1-C4');
eq(cost(all, '2027-01-15').rsa[1], 2970, 'C1 month 12');
const sum = (/** @type {any} */ data, /** @type {number} */ i) => cents(Object.values(cost(data))
  .reduce((a, row) => a + (row[i] || 0), 0));
eq([sum(all, 0), sum(all, 1)], [25560, 12780], 'C5');
const stops = (/** @type {Row} */ award, /** @type {string} */ date, id = award.id) => books([
  award, leave({ grantId: id }, date),
]);
eq(cost(stops(option, '2027-07-15'), '2027-07-15').nso[1], 1080, 'C6');
eq(cost(stops(option, '2026-07-15'), '2026-07-15').nso[1], 0, 'C7');
eq(cost(stops(option, '2027-07-15'), '2029-01-01').nso[1], 1080, 'C8 a lapse reverses nothing');
const moved = correct('c', leave({ grantId: 'nso' }), { date: '2027-06-15' });
eq(cost(changed(stops(option, '2027-07-15'), [moved]), '2028-01-01').nso[1], 1020, 'C9');
eq(cost(books([rsa, leave({ grantId: undefined, holderId: 'ada' })]), '2028-01-01').rsa[1], 4455, 'C10');
const noValue = books([rsa, { ...unit, date: '2025-12-01' }, option, sar]);
const c11 = sbcExpense(noValue, at(noValue, '2028-01-15'));
eq([c11.missing, c11.grants.find((g) => g.grantId === 'rsu')?.missing, sum(noValue, 0), sum(noValue, 1)],
  [1, 'no_value', 15960, 7980], 'C11');
eq(cost(changed(books([option]), [split('2027-03-01')])).nso, [2880, 1440], 'C12');

if (!failed) console.log('pass  worked figures');
else console.log(`FAIL  ${failed} worked figures differ`);
