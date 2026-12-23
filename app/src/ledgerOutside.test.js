// @ts-check
// node src/ledgerOutside.test.js : classes, plans and values the ledger depends on cannot rewrite what was issued.
import { checkSave } from './ledgerCheck.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const clone = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));
/** @type {(data: any, change: (next: any) => unknown) => string} */
const codes = (data, change) => {
  const next = clone(data);
  change(next);
  return checkSave(data, next).map((p) => p.code).join();
};

const issued = company({
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 1000 },
    { id: 'cb', name: 'Common B', kind: 'common', prefix: 'B', authorized: 1000 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', prefix: 'PSA', authorized: 1000 },
  ],
  pools: [{ id: 'plan', name: 'Plan', classId: 'cb' }],
  fmvs: [{ id: 'f', date: '2024-01-01', value: 2 }],
  ledger: [
    tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 500 }),
    tx('g', 'grant', '2024-01-02', {
      holderId: 'ada', poolId: 'plan', shares: 100, strike: 1, awardType: 'SAR', vestStart: '2023-01-01', months: 1,
      settleIn: 'shares', label: 'ES-1',
    }),
    tx('e', 'exercise', '2024-02-01', { grantId: 'g', shares: 100 }),
    tx('i', 'issue', '2024-02-02', { holderId: 'bo', classId: 'common', shares: 5 }),
  ],
});
assert(codes(issued, (d) => d.classes.splice(1, 1)).includes('unknown_reference'), 'a class a plan uses stays');
assert(codes(issued, (d) => { d.pools[0].classId = 'seed'; }).includes('class_in_use'), 'a used plan keeps its class');
assert(codes(issued, (d) => { d.classes[1].prefix = 'ZZ'; }).includes('history_rewritten'),
  'a prefix change cannot renumber certificates');
assert(codes(issued, (d) => { d.classes[1].kind = 'preferred'; }).includes('class_in_use'),
  'a used class keeps its kind');
assert(codes(issued, (d) => { d.fmvs[0].value = 100; }).includes('history_rewritten'),
  'a value change cannot alter issued shares');
assert(codes(issued, (d) => { d.fmvs = []; }).includes('history_rewritten'), 'nor can removing it');
assert(!codes(issued, (d) => d.fmvs.push({ id: 'h', date: '2025-01-01', value: 9 })), 'a later value can be added');
assert(!codes(issued, (d) => { d.classes[2].name = 'Series A'; }), 'a class with its own prefix can be renamed');
assert(!codes(issued, (d) => { d.classes[0].authorized = 2000; }), 'authorized shares can be raised');
const planOnly = company({ ledger: [
  tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 100 }),
  tx('g', 'grant', '2024-01-02', { holderId: 'ada', poolId: 'plan', shares: 10, strike: 1, label: 'ES-1' }),
] });
assert(codes(planOnly, (d) => { d.classes[0].kind = 'preferred'; }) === 'class_in_use',
  'a class used only through a plan keeps its kind');
const unpriced = clone(issued);
unpriced.fmvs = [];
assert(!codes(unpriced, (d) => d.fmvs.push({ id: 'h', date: '2024-01-01', value: 2 })),
  'adding the value an exercise was missing is allowed');
