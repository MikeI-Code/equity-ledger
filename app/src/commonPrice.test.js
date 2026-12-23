// @ts-check
// node src/commonPrice.test.js : a preferred price is applied to shares counted as common only after it has been
// divided by the class's conversion ratio, once, whatever has been split.
import { capOverview, capTable, deriveState, equityStatement, fundingRounds } from './model.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const AS_OF = '2025-06-01';
// each seed share converts into two common
const classes = [
  { id: 'common', name: 'Common', kind: 'common', authorized: 100000 },
  { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 100000, issuePrice: 4, conversionRatio: 2 },
];
const ledger = [
  tx('a', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 800, price: 0.001 }),
  tx('b', 'issue', '2024-06-01', { holderId: 'bo', classId: 'seed', shares: 100, price: 4 }),
];
// 800 common and 200 as converted, at 4 / 2 = 2 per common share
const read = (/** @type {object[]} */ more) => {
  const data = company({ classes: classes.map((c) => ({ ...c })), ledger: [...ledger, ...more] });
  const state = deriveState(data, AS_OF);
  const statement = equityStatement(data, state, 'bo');
  return {
    overview: capOverview(data, state), statement, fd: capTable(data, state).fullyDiluted,
    post: fundingRounds(data).find((r) => r.kind === 'priced')?.post,
  };
};
const split = (/** @type {string} */ classId) => (
  tx('s', 'split', '2025-01-01', { classId, numerator: 10, denominator: 1, rounding: 'down' })
);

for (const [name, more] of /** @type {[string, object[]][]} */ ([
  ['no split', []], ['all classes split', [split('all')]], ['common split', [split('common')]],
  ['preferred split', [split('seed')]],
])) {
  const { overview, statement, post, fd } = read(more);
  // a preferred-only split leaves what the common is worth and what the preferred converts into unchanged
  assert(overview.byPrice === 2000, `${name}: value at the last round price is ${overview.byPrice}`);
  assert(Math.abs(overview.byPrice / fd - statement.roundPrice) < 1e-9, `${name}: one price per common share`);
  assert(statement.value.sharesAtRound === 400, `${name}: the preferred holding is ${statement.value.sharesAtRound}`);
  assert(post === 2000, `${name}: the round's post-money is ${post}`);
}
