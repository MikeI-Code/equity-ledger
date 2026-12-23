// @ts-check
// node src/portalScale.test.js : the holder page states the true fully diluted total when a preferred class
// converts into more than one common share, and does not guess one for a snapshot published without it.
import { holderSnapshot } from './portal.js';
import { dashboardHtml } from './portalView.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const data = company({
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 100000 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 100000, conversionRatio: 3 },
  ],
  ledger: [
    tx('a', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 700, price: 0.001 }),
    tx('b', 'issue', '2024-06-01', { holderId: 'bo', classId: 'seed', shares: 100, price: 1 }),
  ],
});
const snapshot = holderSnapshot(data, 'bo', '2025-01-01');
assert(snapshot.ownership.shares === 100, 'the shares owned are the certificates');
assert(snapshot.ownership.asConverted === 300 && snapshot.ownership.fullyDiluted === 1000,
  'the snapshot carries the holding as common and the fully diluted total');
const page = (/** @type {any} */ s) => dashboardHtml({ snapshot: s, publishedAt: '2025-01-01T00:00:00Z' });
const shown = page(snapshot);
assert(shown.includes('300 of 1,000 shares'), 'the scale shows the holding as common out of the true total');
assert(shown.includes('Your shares, counted as common'), 'and says that they are counted as common');

// published before these figures were kept: the ratio is unknown, so no total is worked out
const ownership = Object.fromEntries(Object.entries(snapshot.ownership)
  .filter(([key]) => key !== 'asConverted' && key !== 'fullyDiluted'));
const old = page({ ...snapshot, ownership });
assert(!/of [\d,]+ shares/.test(old) && !old.includes('data-gauge'), 'an older snapshot states no total');
assert(old.includes('30.00%'), 'and keeps the percentage, which was right');
// with no shares, only awards, the total follows from the percentage
const awards = page({ ...snapshot, ownership: { shares: 0, options: 50, pctOutstanding: 0, pctFullyDiluted: 0.05 } });
assert(awards.includes('50 of 1,000 shares'), 'an older snapshot with awards only still shows the scale');
