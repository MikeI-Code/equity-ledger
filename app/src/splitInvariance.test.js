// @ts-check
// node src/splitInvariance.test.js : a 10-for-1 split changes no sum of money anywhere in the app. Every money
// figure of four companies is collected before and after; a per-share price may only be a tenth of what it was.
import { freezeTimeAndRandom } from './testDom.js';
import { moneyOutputs } from './testMoneyOutputs.js';
import { asserter } from './testCompany.js';

const restartRandom = freezeTimeAndRandom();
const { sampleCompany, deriveState, capTable } = await import('./model.js');
const { richCompany } = await import('./testFixture.js');
const { awkwardCompany } = await import('./testMoneyFixture.js');
const { leaverCompany } = await import('./testLeaverFixture.js');

const assert = asserter();
const AS_OF = '2026-12-23';
// vesting-forecast totals are share counts that happen to be called 'total'; the split's own row is new
const skip = (/** @type {string} */ key) => key.startsWith('reports[6]') || /^builder\[3\].*\.(price|amount)$/.test(key);
/** With preferred counts left alone the order of holders changes, so figures are matched by value, not by row. */
const byValue = (/** @type {Record<string, number>} */ all) => {
  const groups = new Map();
  for (const [key, value] of Object.entries(all).filter(([k, v]) => v !== 0 && !skip(k))) {
    const at = key.replace(/\[\d+\]/g, '[]');
    groups.set(at, [...(groups.get(at) || []), value]);
  }
  const ascending = (/** @type {number} */ x, /** @type {number} */ y) => x - y;
  return Object.fromEntries([...groups].flatMap(([at, v]) => (
    v.sort(ascending).map((/** @type {number} */ n, /** @type {number} */ i) => [at + i, n])
  )));
};
const close = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) <= Math.max(1, Math.abs(a) * 2e-5);

for (const [name, make] of Object.entries({ sampleCompany, richCompany, awkwardCompany, leaverCompany })) {
  restartRandom();
  const data = /** @type {any} */ (make());
  const common = data.classes.find((/** @type {any} */ c) => c.kind === 'common').id;
  const before = await moneyOutputs(data);
  for (const classId of ['all', common]) {
    const entry = { id: 'sp', type: 'split', date: AS_OF, classId, numerator: 10, denominator: 1, rounding: 'down' };
    const split = { ...data, ledger: [...data.ledger, entry] };
    const read = classId === 'all' ? (/** @type {Record<string, number>} */ all) => all : byValue;
    const [then, later] = [read(before), read(await moneyOutputs(split))];
    const changed = Object.keys({ ...then, ...later }).filter((key) => {
      // these two count a preferred share as one common share, like the cap table (see below)
      if (skip(key) || (classId !== 'all' && /byPrice|sharesValueAtFmv/.test(key))) return false;
      const [was, now] = [then[key], later[key]];
      return was === undefined || now === undefined || !(close(was, now) || close(was / 10, now));
    });
    assert(!changed.length, `${name}, ${classId === 'all' ? 'all classes' : 'common only'}: money is unchanged`);
    for (const key of changed.slice(0, Number(process.env.SHOW || 0))) console.log(key, then[key], later[key]);
    const [a, b] = [data, split].map((d) => capTable(d, deriveState(d, AS_OF)).rows.map((r) => r.pctFD.toFixed(6)));
    // the cap table counts a preferred share as one share whatever it converts into, so a common-only split
    // moves its percentages
    if (classId === 'all') assert(a.join() === b.join(), `${name}: percentages are unchanged`);
  }
}
