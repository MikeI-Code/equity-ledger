// @ts-check
// node src/sarValue.test.js : an old SAR exercise with no stored value can be given one, so that a backdated
// valuation can then be recorded.
import { previewEntries, checkSave } from './ledgerCheck.js';
import { changedEntry, replaceForm } from './correctionsUi.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const data = company({
  fmvs: [{ id: 'v1', date: '2024-01-01', value: 2 }],
  ledger: [
    tx('g', 'grant', '2024-01-01', {
      holderId: 'ada', poolId: 'plan', shares: 100, strike: 1, awardType: 'SAR', label: 'SAR-1',
      vestStart: '2023-01-01',
      months: 12,
    }),
    tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 100 }),
    tx('x', 'exercise', '2025-01-01', { grantId: 'g', shares: 10 }),
  ],
});
const exercise = data.ledger[2];
const backdated = { ...data, fmvs: [...data.fmvs, { id: 'v2', date: '2024-06-01', value: 3 }] };
assert(checkSave(data, backdated).map((p) => p.code).join() === 'history_rewritten',
  'a valuation that would change the payment is refused');
assert(replaceForm(exercise, data).includes('name="fmv"'), 'the correction form offers the value per share');
assert(!replaceForm(data.ledger[1], data).includes('name="fmv"'), 'only for an SAR exercise');

/** @type {(typed: Record<string, string>) => any} */
const form = (typed) => ({ get: (/** @type {string} */ key) => typed[key] ?? String(exercise[key] ?? '') });
const next = changedEntry(exercise, form({ fmv: '2' }), data);
assert(next?.fmv === 2, 'the typed value is stored as a number');
const cleared = changedEntry({ ...exercise, fmv: 2 }, form({ fmv: '' }), data);
assert(cleared && !('fmv' in cleared), 'a cleared value is removed, not stored as blank');

const fix = tx('k', 'correction', '2025-02-01', { targetId: 'x', action: 'replace', reason: 'x', entry: next });
assert(!previewEntries(data, [fix]).length, 'the correction is accepted');
const fixed = { ...data, ledger: [...data.ledger, fix] };
assert(!checkSave(fixed, { ...fixed, fmvs: backdated.fmvs }).length, 'then the valuation is accepted');
assert(!checkSave(data, { ...fixed, fmvs: backdated.fmvs }).length, 'both can arrive in one save');
