// @ts-check
// Downloading an OCF file names what it cannot hold before it is saved.
import assert from 'node:assert/strict';
import { exportOcf } from './ocfExportUi.js';
import { company, tx } from './testCompany.js';

const holders = { stakeholders: [{ id: 'ada', name: 'Ada Example' }], classes: [
  { id: 'common', name: 'Common', kind: 'common', authorized: 10000 }] };
const plain = company({ ...holders, ledger: [
  tx('i', 'issue', '2024-01-02', { holderId: 'ada', classId: 'common', shares: 100, price: 1 })] });
const gaps = company({ ...holders, ledger: [...plain.ledger, tx('c', 'change_of_control', '2025-01-01', {})] });

/** Runs the download with an answer to the question, and says what happened. */
async function attempt(/** @type {any} */ data, /** @type {boolean} */ answer) {
  /** @type {string[]} */
  const asked = [];
  let saved = 0;
  const done = await exportOcf(data, {}, {
    confirm: async (_title, options) => {
      asked.push(/** @type {{ text?: string }} */ (options)?.text || '');
      return answer;
    },
    download: () => { saved += 1; return 'file.json'; },
  });
  return { done, saved, asked };
}

assert.deepEqual(await attempt(plain, true), { done: true, saved: 1, asked: [] }, 'nothing missing: no question');
const stopped = await attempt(gaps, false);
assert.deepEqual([stopped.done, stopped.saved], [false, 0], 'saying no saves nothing');
assert.match(stopped.asked[0], /change of control/);
assert.equal((await attempt(gaps, true)).saved, 1);
console.log('ocf export ok');
