// @ts-check
// node src/roundClose.test.js : closing a priced round is one change, all or nothing, with or without a plan.
import { scenarioFeature } from './scenarioPages.js';
import { checkSave } from './ledgerCheck.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const start = (/** @type {object} */ over = {}) => company({
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 2000000 }],
  ledger: [tx('a', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 1000000 })],
  ...over,
});
/** Presses "Close this round" on a company and returns what happened. */
const close = async (/** @type {any} */ data, /** @type {any} */ reloaded = undefined) => {
  const seen = { saves: 0, asked: '', told: '' };
  const ui = { asOf: '2026-01-01', roundForm: {
    preMoney: 1e6, investment: 2e5, targetPoolPct: 10, includeSafes: true,
    className: 'Series A Preferred', investor: 'New Lead Example',
  } };
  const ctx = /** @type {any} */ ({
    data, ui, user: { email: 'ada@example.test' }, today: () => '2026-01-01', price: String, num: String,
    save: () => { seen.saves += 1; },
    addTx: (/** @type {object} */ entry) => {
      data.ledger.push({ id: 'n' + data.ledger.length, ...entry });
      seen.saves += 1;
    },
    sure: async (/** @type {string} */ message) => {
      seen.asked = message;
      if (reloaded) ctx.data = reloaded;
      return true;
    },
    alert: (/** @type {string} */ message) => { seen.told = message; },
    go: () => {}, render: () => {},
  });
  try {
    await /** @type {any} */ (scenarioFeature(ctx).actions).applyround();
  } catch (e) {
    seen.told = 'threw ' + /** @type {Error} */ (e).message;
  }
  return seen;
};

{
  const data = start({ pools: [] });
  const before = structuredClone(data);
  const seen = await close(data);
  assert(!seen.told && seen.saves === 1, `it closes in one save without a plan: ${seen.told} ${seen.saves}`);
  assert(data.pools.length === 1 && data.pools[0].classId === 'common', 'a plan is made for the pool top-up');
  assert(seen.asked.includes('plan'), 'and the person is told before agreeing');
  assert(!checkSave(before, data).length, 'the save check accepts it');
}
{
  // a SAFE whose holder is gone: the shares it converts into would name nobody, so the save check refuses
  const data = start({ ledger: [
    tx('a', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 1000000 }),
    tx('s', 'safe', '2024-02-01', { holderId: 'gone', amount: 1000, cap: 1e6, label: 'SAFE-1' }),
  ] });
  const before = JSON.stringify(data);
  const seen = await close(data);
  assert(seen.told && !seen.saves, `a refused round says why and saves nothing: ${seen.told} ${seen.saves}`);
  assert(JSON.stringify(data) === before, 'and leaves no class, investor or entry behind');
}
{
  // the company is reloaded with more shares while the question is open: the price is no longer the one agreed to
  const other = start({ ledger: [tx('a', 'issue', '2024-01-01', {
    holderId: 'ada', classId: 'common', shares: 1500000,
  })] });
  const kept = JSON.stringify(other);
  const seen = await close(start(), other);
  assert(/changed/.test(seen.told) && !seen.saves && JSON.stringify(other) === kept,
    `a price nobody agreed to is not recorded: ${seen.told}`);
}
