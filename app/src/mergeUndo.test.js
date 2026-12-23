// @ts-check
// node src/mergeUndo.test.js : undoing merges that were chained (A into B, then B into C), in either order.
import { mergeStakeholders } from './model.js';
import { unmerge } from './mergeUndo.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const person = (/** @type {string} */ id, /** @type {object} */ over = {}) => (
  { id, name: id.toUpperCase() + ' Example', email: '', title: '', address: '', ...over }
);
const start = () => company({
  stakeholders: [
    person('a', { email: 'a@example.test', title: 'Engineer' }), person('b', { address: '1 Test Road' }),
    person('c', { title: 'Adviser' }),
  ],
  promised: [{ id: 'p1', holderId: 'a' }, { id: 'p2', holderId: 'b' }],
  drafts: [{ id: 'd', rows: [{ holderId: 'a', shares: 1 }, { holderId: 'b', shares: 2 }] }],
});

/** Merges a into b and b into c, then voids the two merges in the order given (0 is the first merge). */
const run = (/** @type {number[]} */ order) => {
  let data = mergeStakeholders(mergeStakeholders(start(), 'b', 'a'), 'c', 'b');
  const merges = data.ledger.filter((/** @type {any} */ e) => e.type === 'holder_merge');
  for (const i of order) {
    data = unmerge(data, merges[i]);
    data.ledger = [...data.ledger, tx('v' + i, 'correction', '2025-01-01', {
      targetId: merges[i].id, action: 'void', reason: 'x',
    })];
  }
  return data;
};
/** The people, promises and draft rows, in a fixed order. */
const shape = (/** @type {any} */ d) => JSON.stringify([
  [...d.stakeholders].sort((x, y) => x.id.localeCompare(y.id)), d.promised, d.drafts,
]);

const original = shape(start());
for (const order of [[0, 1], [1, 0]]) {
  const got = shape(run(order));
  assert(got === original, `voiding in order ${order.join(' then ')} restores everyone: ${got}`);
}
const firstOnly = run([0]);
const c = firstOnly.stakeholders.find((/** @type {any} */ s) => s.id === 'c');
assert(c.email === '' && c.title === 'Adviser' && c.address === '1 Test Road',
  'the details of the unmerged record leave the final record; the others stay');
assert(firstOnly.promised[0].holderId === 'a' && firstOnly.promised[1].holderId === 'c',
  'its promises return to it');

{
  // A into B, undone, made again, then B into C: undoing the last keeps what the second A-into-B gave B
  const undo = (/** @type {any} */ data, /** @type {any} */ merge, /** @type {string} */ id) => {
    const out = unmerge(data, merge);
    out.ledger = [...out.ledger, tx(id, 'correction', '2025-01-01', {
      targetId: merge.id, action: 'void', reason: 'x',
    })];
    return out;
  };
  const merges = (/** @type {any} */ d) => d.ledger.filter((/** @type {any} */ e) => e.type === 'holder_merge');
  let data = mergeStakeholders(start(), 'b', 'a');
  data = undo(data, merges(data)[0], 'v1');
  data = mergeStakeholders(mergeStakeholders(data, 'b', 'a'), 'c', 'b');
  data = undo(data, merges(data)[2], 'v2');
  const b = data.stakeholders.find((/** @type {any} */ s) => s.id === 'b');
  assert(b.email === 'a@example.test' && b.title === 'Engineer', 'a merge undone earlier does not strip the record');
}
