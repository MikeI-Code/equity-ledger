// @ts-check
// Uses the main exports of model.js as a checked module would, so that `npm run typecheck` fails when their
// declared types and the way they are used drift apart. The asserts check that the declared shapes are real.
import assert from 'node:assert/strict';
import {
  capTable,
  consentTally,
  deadlines,
  deriveState,
  elections83b,
  equityStatement,
  modelRound,
  runScenario,
  sbcExpense,
  waterfall,
} from './model.js';
import { richCompany } from './testFixture.js';

/** @typedef {import('./types.js').LedgerEntry} LedgerEntry */

/** @type {(entry: LedgerEntry) => number} the shares an entry names, through the discriminated union */
function sharesNamed(entry) {
  switch (entry.type) {
    case 'issue':
    case 'grant':
    case 'exercise':
    case 'pool':
    case 'transfer':
      return entry.shares;
    case 'cash_out':
      return entry.units;
    case 'split':
      return entry.numerator / entry.denominator;
    default:
      return 0;
  }
}

const data = richCompany();
assert.ok(data.ledger.reduce((sum, entry) => sum + sharesNamed(entry), 0) > 0);

const state = deriveState(data, '2026-12-23');
assert.ok(state.grants.every((grant) => grant.outstanding >= 0 && grant.exercisable >= 0));
assert.ok(state.pools.every((pool) => pool.available === pool.reservedTotal - pool.granted + pool.returned));

const table = capTable(data, state);
assert.equal(table.fullyDiluted, table.outstanding + table.optionsOut + table.poolAvailable);

const round = modelRound(data, state, { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1 });
assert.ok(round.price > 0 && round.newShares > 0);
assert.ok(waterfall(data, state, 50000000).holders.every((holder) => holder.total >= 0));

for (const scenario of data.scenarios || []) {
  const run = runScenario(data, scenario);
  assert.ok(run.type === 'round' ? run.round.post > 0 : run.net >= 0);
}
const [consent] = data.consents || [];
assert.equal(consentTally(data, state, consent).status, 'circulating');
assert.ok(equityStatement(data, state, data.stakeholders[2].id, { exitValues: [1] }).grants.length > 0);
assert.ok(deadlines(data, state).every((deadline) => deadline.date.length === 10));
assert.ok(elections83b(data, state).every((election) => election.due > election.date));
assert.ok(sbcExpense(data, state).byYear.length > 0);
console.log('types: ok');
