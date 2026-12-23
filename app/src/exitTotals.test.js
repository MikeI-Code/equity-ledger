// @ts-check
// node src/exitTotals.test.js : the exit payout by class and by holder are the same money.
import { deriveState, waterfall, capTable, capOverview, topInvestors, stakeholderRefs } from './model.js';
import { sumMoney } from './money.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const DAY = '2026-01-01';
const classes = [
  { id: 'common', name: 'Common', kind: 'common', authorized: 100000 },
  { id: 'a', name: 'Series A', kind: 'preferred', authorized: 1000, issuePrice: 1, liqPref: 1, seniority: 1 },
  { id: 'b', name: 'Series B', kind: 'preferred', authorized: 1000, issuePrice: 1, liqPref: 1, seniority: 1 },
];
const issue = (/** @type {string} */ id, /** @type {string} */ holderId, /** @type {string} */ classId,
  /** @type {number} */ shares, price = 1) => tx(id, 'issue', '2024-01-01', { holderId, classId, shares, price });
/** @type {(data: any, exit: number) => { byClass: number, byHolder: number, result: any }} */
const paid = (data, exit) => {
  const result = waterfall(data, deriveState(data, DAY), exit);
  return {
    result,
    byClass: sumMoney([result.commonPay, ...result.classPay.map((c) => c.amount),
      ...result.safePay.map((s) => s.amount)]),
    byHolder: sumMoney(result.holders.map((h) => h.total)),
  };
};
const equal = company({ classes, ledger: [issue('i', 'ada', 'a', 1000), issue('j', 'bo', 'b', 1000)] });
const split = paid(equal, 100.01);
assert(split.byClass === 100.01 && split.byHolder === 100.01, `two equal preferences add up: ${split.byClass}`);
for (const c of split.result.classPay) {
  const holder = c.cls.id === 'a' ? 'ada' : 'bo';
  assert(split.result.holders.find((/** @type {any} */ h) => h.holderId === holder)?.total === c.amount,
    `${c.cls.name} shows what its holder gets`);
}
const withOptions = company({ classes, ledger: [
  issue('i', 'ada', 'a', 1000), issue('c', 'bo', 'common', 333), issue('d', 'ada', 'common', 334),
  tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 100 }),
  tx('g', 'grant', '2024-01-02', { holderId: 'bo', poolId: 'plan', shares: 100, strike: 0.33, label: 'ES-1' }),
] });
const mixed = paid(withOptions, 2000.01);
assert(mixed.byHolder === 2000.01, 'holders add up to the exit value');
assert(mixed.byClass === sumMoney([2000.01, 33]), `common includes what option holders pay in: ${mixed.byClass}`);

// ---------- totals keep going past a missing amount ----------
assert(sumMoney([500, /** @type {any} */ (null)]) === 500, 'a missing amount counts as nothing');
assert(sumMoney([500, /** @type {any} */ ('20')]) === 520, 'an amount typed as text is added');
assert(Number.isNaN(sumMoney([500, /** @type {any} */ (undefined)])), 'an unreadable one stays visible');
const noAmount = company({ ledger: [
  issue('i', 'ada', 'common', 100, 5), tx('s', 'safe', '2024-01-01', { holderId: 'ada', amount: null }),
] });
assert(capTable(noAmount, deriveState(noAmount, DAY)).rows[0].cash === 500, 'the cap table keeps the cash');

// ---------- investors who paid less than a cent ----------
const founder = company({ ledger: [issue('i', 'ada', 'common', 101, 0.00001)] });
const state = deriveState(founder, DAY);
assert(capOverview(founder, state).investors === 1 && topInvestors(founder, state).length === 1,
  'a founder who paid a fraction of a cent is still counted');

// ---------- a corrected entry is one entry ----------
const fixed = company({ ledger: [issue('i', 'ada', 'common', 10), tx('k', 'correction', '2025-01-01', {
  targetId: 'i', action: 'replace', reason: 'x', entry: { holderId: 'ada', classId: 'common', shares: 11 },
})] });
assert(stakeholderRefs(fixed, 'ada') === 1, 'a replaced entry counts once');
