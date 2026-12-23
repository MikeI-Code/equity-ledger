// @ts-check
// node src/portalOffered.test.js : on a holder's page, vested and not yet vested units add up to the award, also while
// the award waits to be accepted.
import assert from 'node:assert/strict';
import { deriveState, equityStatement } from './model.js';
import { holderSnapshot } from './portal.js';
import { company, tx } from './testCompany.js';

const asOf = '2026-01-01';
const award = (/** @type {object[]} */ more = []) => {
  const data = company({ ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 1000 }),
    tx('g1', 'grant', '2024-01-01', {
      label: 'ES-1', holderId: 'ada', poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 480, strike: 1,
      vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 1,
    }), ...more,
  ] });
  const snapshot = /** @type {any} */ (holderSnapshot(data, 'ada', asOf));
  const shown = (snapshot.awards || snapshot.grants)[0];
  // the statement a holder downloads says the same
  const { options } = equityStatement(data, deriveState(data, asOf), 'ada');
  assert.deepEqual([options.vested, options.unvested], [shown.vested, shown.unvested]);
  return shown;
};
const offer = tx('o1', 'offer', '2025-12-20', { grantId: 'g1', status: 'offered', expiresOn: '2026-02-01' });

const waiting = award([offer]);
assert.deepEqual([waiting.vested, waiting.unvested, waiting.exercisable], [240, 240, 0]);
const taken = award([offer, tx('o2', 'offer', '2025-12-21', { grantId: 'g1', status: 'accepted' })]);
assert.deepEqual([taken.vested, taken.unvested, taken.exercisable], [240, 240, 240]);
console.log('pass  an offered award adds up');
