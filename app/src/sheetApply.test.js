// @ts-check
// Adding a file is all or nothing: a save the server turns down is taken back here; a lost connection keeps it.
import assert from 'node:assert/strict';
import { addAndSave, shownAs } from './sheetApply.js';
import { checkImport, applyImport } from './sheetImport.js';
import { company, tx } from './testCompany.js';

const table = [['Name', 'Email'], ['Cy Example', 'cy@example.test']];
const add = (/** @type {any} */ ctx, kind = 'people', rows = table) =>
  addAndSave(ctx, kind, rows, shownAs(ctx.data, checkImport(ctx.data, kind, rows, 'admin@example.test')));

/** A context whose save ends in the given sync state. */
function contextFor(/** @type {string} */ state) {
  const data = company({ stakeholders: [{ id: 'ada', name: 'Ada Example' }] });
  const saves = { count: 0 };
  const ctx = /** @type {any} */ ({
    data,
    user: { email: 'admin@example.test' },
    save: () => {
      saves.count += 1;
    },
    flush: async () => {},
    syncStatus: () => ({ state, message: `state is ${state}` }),
  });
  return { ctx, data, saves };
}

for (const state of ['refused', 'conflict', 'readonly']) {
  const { ctx, data, saves } = contextFor(state);
  const result = await add(ctx);
  assert.equal(result.added, false);
  assert.match(result.message, /^Nothing was added\. state is/);
  assert.deepEqual(data.stakeholders.map((/** @type {{ name: string }} */ s) => s.name), ['Ada Example']);
  assert.equal(saves.count, 2, 'the withdrawal is saved too, so that it is not sent later');
}
for (const state of ['saved', 'idle', 'offline']) {
  const { ctx, data } = contextFor(state);
  const result = await add(ctx);
  assert.equal(result.added, true);
  assert.equal(data.stakeholders.length, 2);
  assert.equal(result.saved, state !== 'offline');
}
// imported, voided, imported again and refused: only the new records go, the saved history stays
const issues = [['Stakeholder', 'Share class', 'Shares', 'Issue date'], ['Ada Example', 'Common', '10', '2024-03-01']];
const again = contextFor('refused');
again.data.classes = [{ id: 'common', name: 'Common', kind: 'common', authorized: 1000 }];
const [first] = applyImport(again.data, 'issues', issues, 'a').entries;
again.data.ledger.push(tx('v', 'correction', '2024-04-01', { targetId: first.id, action: 'void', reason: 'wrong' }));
const history = JSON.stringify(again.data.ledger);
assert.equal((await add(again.ctx, 'issues', issues)).added, false);
assert.equal(JSON.stringify(again.data.ledger), history);

// records that changed after the preview are shown again, not added
const moved = contextFor('saved');
const stale = shownAs(moved.data, checkImport(moved.data, 'issues', issues, 'a'));
moved.data.classes = [{ id: 'common', name: 'Common', kind: 'common', authorized: 1000 }];
applyImport(moved.data, 'issues', [issues[0], ['Ada Example', 'Common', '10', '2024-03-01']], 'a');
const before = moved.data.ledger.length;
const changed = await addAndSave(moved.ctx, 'issues', issues, stale);
assert.equal(changed.added, false);
assert.equal(moved.data.ledger.length, before);
console.log('sheet apply ok');
