// @ts-check
// node src/characterize.test.js : old files keep their numbers. The baseline was recorded before the exercise window,
// splits and conversions existed, and is never regenerated; what has been meant to change since is listed here.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { freezeTimeAndRandom } from './testDom.js';

const BASELINE = new URL('./characterize.baseline.json', import.meta.url);
// Every figure that now reads differently: awards of departed holders, lapsed when their exercise window closed.
const CHANGES = new URL('./characterize.changes.json', import.meta.url);

const restartRandom = freezeTimeAndRandom();
const { sampleCompany } = await import('./model.js');
const { richCompany } = await import('./testFixture.js');
const { awkwardCompany } = await import('./testMoneyFixture.js');
const { leaverCompany } = await import('./testLeaverFixture.js');
const { reading, differences } = await import('./testCharacterize.js');

restartRandom();
const sample = sampleCompany();
restartRandom();
const rich = richCompany();
const companies = { sample, rich, awkward: awkwardCompany(), leaver: leaverCompany() };
const current = JSON.parse(JSON.stringify(Object.fromEntries(
  Object.entries(companies).map(([name, data]) => [name, reading(data)]),
)));
// only for recording it the first time, on the code whose numbers are to be kept
if (process.env.RECORD_BASELINE) writeFileSync(BASELINE, JSON.stringify(current) + '\n');
const changed = differences(JSON.parse(readFileSync(BASELINE, 'utf8')), current);
if (process.env.PRINT_CHANGES) writeFileSync(CHANGES, JSON.stringify(changed, null, 1) + '\n');
assert.deepEqual(changed, JSON.parse(readFileSync(CHANGES, 'utf8')));
console.log('old files: numbers as recorded');
