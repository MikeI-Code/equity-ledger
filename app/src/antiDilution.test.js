// @ts-check
// node src/antiDilution.test.js : price protection in the round model and as a recorded adjustment.
//
// Method (NVCA model charter): CP2 = CP1 x (A + B) / (A + C). A = shares outstanding before the issue (broad-based:
// common plus preferred as converted plus options; narrow-based here: without options), B = money raised / CP1,
// C = shares the money buys. Full ratchet: CP2 = the new price. Every expected figure below is worked by hand.
import { asserter, company, tx, withEntries } from './testCompany.js';
import { adjustedPrice } from './antiDilution.js';
import { capTable, deriveState, modelRound, runScenario, safeScenario, waterfall } from './model.js';
import { classesAt } from './equityEvents.js';
import { closedRound } from './roundClose.js';
import { checkSave } from './ledgerCheck.js';
import { toOCF } from './ocf.js';

const check = asserter();
const near = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ by = 1e-6) => (
  Math.abs(a - b) <= by
);

// ---------- the formula ----------
// A = 10,000,000, CP1 = 1, 1,000,000 raised at 0.50: B = 1,000,000, C = 2,000,000, CP2 = 11/12 = 0.916667
const sale = { price: 0.5, investment: 1000000 };
check(adjustedPrice('broad', 1, { ...sale, base: 10000000 }) === 0.916667, 'broad-based weighted average');
// A = 2,000,000: (2 + 1) / (2 + 2) = 0.75
check(adjustedPrice('narrow', 1, { ...sale, base: 2000000 }) === 0.75, 'narrow base');
check(adjustedPrice('ratchet', 1, { ...sale, base: 2000000 }) === 0.5, 'full ratchet takes the new price');
check(adjustedPrice('ratchet', 1, { price: 1, investment: 1, base: 1 }) === 1, 'the same price changes nothing');
check(adjustedPrice('broad', 1, { price: 2, investment: 1, base: 1 }) === 1, 'an up round changes nothing');

// ---------- in the round model ----------
// 8,000,000 common, 1,000,000 seed at 1.00, 1,000,000 options: broad A = 10,000,000, narrow A = 9,000,000
const base = (/** @type {string} */ term) => company({
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 50000000 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 5000000, issuePrice: 1,
      conversionRatio: 1, liqPref: 1, ...(term ? { antiDilution: term } : {}) },
  ],
  ledger: [
    tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 1000000 }),
    tx('c', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 8000000, price: 0.001 }),
    tx('s', 'issue', '2024-02-01', { holderId: 'bo', classId: 'seed', shares: 1000000, price: 1 }),
    tx('g', 'grant', '2024-03-01', {
      label: 'G1', holderId: 'ada', poolId: 'plan', awardType: 'ISO', shares: 1000000, strike: 0.1,
      vestStart: '2024-03-01', months: 48, cliffMonths: 0, every: 1,
    }),
  ],
});
const model = (/** @type {any} */ data, /** @type {object} */ input) => modelRound(
  data, deriveState(data, '2026-01-01'),
  { preMoney: 5000000, investment: 1000000, targetPoolPct: 0, antiDilutionInPreMoney: false, ...input },
);

// shares left out of the pre-money: price = 5,000,000 / 10,000,000 = 0.50 and 2,000,000 new shares
// broad: 1,000,000 / 0.916667 = 1,090,908.7, rounded down, so 90,908 more
const broad = model(base('broad'), {});
check(broad.price === 0.5 && broad.newShares === 2000000, 'the price without the extra shares');
check(broad.antiDilution?.rows[0].priceAfter === 0.916667 && broad.antiDilution.total === 90908, 'broad effect');
check(broad.post === 10000000 + 2000000 + 90908, 'post counts the extra shares');
check(broad.antiDilution?.byHolder.bo === 90908, 'per holder');
// narrow: (9 + 1) / (9 + 2) = 0.909091; 1,000,000 / 0.909091 = 1,099,999.9, rounded down, so 99,999 more
const narrow = model(base('narrow'), {});
check(narrow.antiDilution?.rows[0].priceAfter === 0.909091 && narrow.antiDilution.total === 99999, 'narrow effect');
const ratchet = model(base('ratchet'), {});
check(ratchet.antiDilution?.total === 1000000, 'ratchet doubles the seed shares at half the price');
const none = model(base(''), {});
check(!('antiDilution' in none) && none.price === 0.5 && none.post === 12000000, 'no terms: as before');

// shares in the pre-money, full ratchet: price P = 5,000,000 / (10,000,000 + 1,000,000 / P - 1,000,000)
// so 9,000,000 P + 1,000,000 = 5,000,000 and P = 4/9
const inside = model(base('ratchet'), { antiDilutionInPreMoney: true });
check(near(inside.price, 4 / 9, 1e-6), 'the price solved with the extra shares in the pre-money');
check(near(inside.antiDilution?.total || 0, 1250000, 3), 'extra = 1,000,000 / (4/9) - 1,000,000');
// the protected shares alone are worth 1,000,000, so a pre-money below that has no price
const impossible = model(base('ratchet'), { preMoney: 900000, antiDilutionInPreMoney: true });
check(impossible.antiDilution?.infeasible === true && Number.isFinite(impossible.price)
  && impossible.antiDilution.total === 0, 'no positive price is reported, not shown as a number');

// ---------- several classes at once ----------
// add 2,000,000 Series A at 2.00 (broad): A = 12,000,000; price = 6,000,000 / 12,000,000 = 0.50
// seed (ratchet): 1,000,000 extra. A: B = 500,000, C = 2,000,000, CP2 = 2 x 12.5 / 14 = 1.785714
// ratio 2 / 1.785714 = 1.120000..., 2,000,000 shares -> 2,240,000 so 240,000 extra
const two = base('ratchet');
two.classes.push({ id: 'a', name: 'Series A', kind: 'preferred', authorized: 5000000, issuePrice: 2,
  antiDilution: 'broad' });
two.ledger.push(tx('a1', 'issue', '2025-01-01', { holderId: 'bo', classId: 'a', shares: 2000000, price: 2 }));
const both = model(two, { preMoney: 6000000 });
check(both.antiDilution?.rows[0].extra === 1000000 && both.antiDilution.rows[1].priceAfter === 1.785714
  && both.antiDilution.rows[1].extra === 240000, 'two classes, two terms');

// ---------- every split of the post-round total includes them ----------
const run = runScenario(base('ratchet'), {
  id: 'x', type: 'round', name: 'x', date: '2026-01-01', preMoney: 5000000, investment: 1000000, poolPct: 0,
});
if (run.type === 'round') {
  const held = run.holders.reduce((sum, h) => sum + h.after * run.round.post, 0);
  check(near(held + run.round.newShares, run.round.post, 2), 'holders + pool (none left) + new money = post');
}
const slice = safeScenario(base('ratchet'), deriveState(base('ratchet'), '2026-01-01'),
  { preMoney: 5000000, investment: 1000000, targetPoolPct: 0 }, 'bo');
check(near(Object.values(slice.parts).reduce((a, b) => a + b, 0), 1, 1e-6) && slice.parts.others >= 0,
  'the SAFE model still adds to the whole');

// ---------- closing a down round records it ----------
const before = base('broad');
const state = deriveState(before, '2026-01-01');
const r = modelRound(before, state, {
  preMoney: 5000000, investment: 1000000, targetPoolPct: 0, antiDilutionInPreMoney: false,
});
const next = closedRound(before, {
  st: state, r, date: '2026-01-01', by: 'ada@example.test',
  f: { preMoney: 5000000, investment: 1000000, targetPoolPct: 0, includeSafes: true, className: 'Series A',
    investor: 'Acme Fund' },
});
check(checkSave(before, next).length === 0, 'the closed round saves');
const entry = /** @type {any} */ (next.ledger.find((e) => e.type === 'anti_dilution'));
check(entry?.classId === 'seed' && entry.priceBefore === 1 && entry.priceAfter === 0.916667, 'recorded entry');
const after = deriveState(next, '2026-01-02');
check(after.splits.length === 0 && near(classesAt(next, after)[1].conversionRatio || 0, 1 / 0.916667, 1e-9),
  'the new ratio applies with no split on record');
check(classesAt(next, after)[1].issuePrice === 1, 'the liquidation preference price is untouched');
const seedAsCommon = (/** @type {string} */ date) => (
  /** @type {any} */ (capTable(next, deriveState(next, date))).converted.bo.seed
);
check(seedAsCommon('2026-01-02') === 1090908, 'the cap table counts the new conversion');
check(seedAsCommon('2025-12-31') === 1000000, 'the day before is unchanged');
const pay = waterfall(next, after, 100000000).classPay.find((c) => c.cls.id === 'seed');
check(!!pay && pay.converted && pay.amount > 0, 'the exit model converts the seed at the new ratio');
// common split 2 for 1 afterwards: each preferred share converts into twice as much
const split = withEntries(next, [tx('sp', 'split', '2026-02-01', {
  classId: 'common', numerator: 2, denominator: 1, rounding: 'down',
})]);
check(near(classesAt(split, deriveState(split, '2026-02-02'))[1].conversionRatio || 0, 2 / 0.916667, 1e-9),
  'a later split composes with the adjustment');
const voided = withEntries(next, [tx('v', 'correction', '2026-01-03', {
  targetId: entry.id, action: 'void', reason: 'entered by mistake',
})]);
check(deriveState(voided, '2026-02-01').adjustments.length === 0, 'voiding it restores the old ratio');

const raise = tx('up', 'anti_dilution', '2026-03-01', { classId: 'seed', priceBefore: 0.9, priceAfter: 0.95 });
check(checkSave(next, withEntries(next, [raise])).some((p) => p.code === 'bad_value'), 'a raise is refused');
const common = tx('cm', 'anti_dilution', '2026-03-01', { classId: 'common', priceBefore: 1, priceAfter: 0.5 });
check(checkSave(next, withEntries(next, [common])).some((p) => p.code === 'adjust_unavailable'),
  'common has no conversion price');

const ocf = JSON.stringify(toOCF(next, { asOf: '2026-02-01' }));
check(ocf.includes('TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT') && ocf.includes('0.916667'), 'exported to OCF');
