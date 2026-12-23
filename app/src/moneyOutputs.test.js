// @ts-check
// Every money figure the app shows, stores or sums, frozen for the sample company and the two test companies,
// so that a change in rounding shows up as a list of changed numbers.
// After an intended change: UPDATE_SNAPSHOTS=1 node src/moneyOutputs.test.js, then read the diff.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { freezeTimeAndRandom } from './testDom.js';
import { moneyOutputs } from './testMoneyOutputs.js';

const SNAPSHOT = new URL('./moneyOutputs.snapshot.json', import.meta.url);

const restartRandom = freezeTimeAndRandom();
const { sampleCompany } = await import('./model.js');
const { richCompany } = await import('./testFixture.js');
const { awkwardCompany } = await import('./testMoneyFixture.js');

restartRandom();
const sample = sampleCompany();
restartRandom();
const rich = richCompany();
const outputs = {
  sample: await moneyOutputs(sample),
  rich: await moneyOutputs(rich),
  awkward: await moneyOutputs(awkwardCompany()),
};
const text = JSON.stringify(outputs, null, 1) + '\n';
if (process.env.UPDATE_SNAPSHOTS) writeFileSync(SNAPSHOT, text);
const expected = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
assert.deepEqual(JSON.parse(text), expected);
console.log('money outputs: unchanged');
