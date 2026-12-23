// @ts-check
// node src/pageReplays.test.js : drawing a page replays the whole ledger the same number of times however many rows it
// lists, and reads the corrections once, so that a large company does not wait many times longer for a page.
import assert from 'node:assert/strict';
import { bootAdmin, adminCompany, grantOf } from './testAdmin.js';
import { tx } from './testCompany.js';
import { replays } from './model.js';
import { correctionReads } from './corrections.js';

/** The company with this many more awards and certificates, one of them corrected. */
function grown(/** @type {number} */ extra) {
  const data = adminCompany();
  for (let i = 0; i < extra; i += 1) {
    data.ledger.push(grantOf(`x${i}`, 'ada', 1), tx(`c${i}`, 'issue', '2024-02-01', {
      label: `CS-${i + 1}`, holderId: 'bo', classId: 'common', shares: 1, price: 1,
      restricted: { months: 48, cliffMonths: 12, every: 1, vestStart: '2024-02-01' },
    }));
  }
  data.ledger.push(tx('fix', 'correction', '2026-01-01', { targetId: 'c0', action: 'void', reason: 'Typo' }));
  return data;
}

const { show, reset } = await bootAdmin(grown(1));
const PAGES = ['manage', 'manage?tab=givenup', 'ledger', 'certificates', 'grants', 'dashboard', 'captable', 'offers',
  'exercises', 'stakeholder/ada'];

/** @returns {Record<string, number[]>} replays and correction reads for each page */
function costs(/** @type {number} */ extra) {
  reset(grown(extra));
  return Object.fromEntries(PAGES.map((page) => {
    const before = [replays.total, correctionReads.total];
    show(page);
    return [page, [replays.total - before[0], correctionReads.total - before[1]]];
  }));
}

const few = costs(2);
const many = costs(40);
for (const page of PAGES) {
  assert.equal(many[page][0], few[page][0], `${page}: replays grow with the rows`);
  assert.equal(many[page][1], few[page][1], `${page}: corrections are read once a row`);
}
assert.match(show('manage'), /href="#\/grant\/g1">Net exercise/, 'the award links are still there');
console.log('pass  page replays');
