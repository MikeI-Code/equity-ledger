// @ts-check
// Adding a file is all or nothing: a save the server turns down is taken back here; a lost connection keeps it.
import assert from 'node:assert/strict';
import { addAndSave } from './sheetApply.js';
import { company } from './testCompany.js';

const table = [['Name', 'Email'], ['Cy Example', 'cy@example.test']];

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
  const result = await addAndSave(ctx, 'people', table);
  assert.equal(result.added, false);
  assert.match(result.message, /^Nothing was added\. state is/);
  assert.deepEqual(data.stakeholders.map((/** @type {{ name: string }} */ s) => s.name), ['Ada Example']);
  assert.equal(saves.count, 2, 'the withdrawal is saved too, so that it is not sent later');
}
for (const state of ['saved', 'idle', 'offline']) {
  const { ctx, data } = contextFor(state);
  const result = await addAndSave(ctx, 'people', table);
  assert.equal(result.added, true);
  assert.equal(data.stakeholders.length, 2);
  assert.equal(result.message.startsWith('Added 1 rows'), state !== 'offline');
}
console.log('sheet apply ok');
