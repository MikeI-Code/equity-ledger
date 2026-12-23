// @ts-check
// node src/holderPages.test.js : the Holder views page saves a value range that the save check accepts, and the
// holder's own page shows the value view, downloads, cap table and beneficiaries it is given, escaped.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';
import { holderSnapshot } from './portal.js';
import { dashboardHtml } from './portalView.js';
import { beneficiariesHtml, emptyExtras, holderExtrasHtml, shownPrice } from './holderExtrasView.js';

const { app, show, reset, accepted } = await bootAdmin(adminCompany());

const before = structuredClone(app.data());
assert.match(show('holder-access'), /Show the value view/);
assert.match(show('holder-access'), /need company accounts/, 'no server: levels are not offered');
await app.submit({ form: 'holder-value' }, { on: 'on', min: '5', max: '2' });
assert.equal(app.data().holderValueView, undefined, 'a range the wrong way round is refused');
await app.submit({ form: 'holder-value' }, { on: 'on', min: '1', max: '40' });
assert.deepEqual(app.data().holderValueView, { min: 1, max: 40 });
accepted(before);
assert.match(show('holder-access'), /checked/);

const company = structuredClone(app.data());
const snapshot = holderSnapshot(company, 'ada', '2026-01-01');
const view = { snapshot, requests: [], publishedAt: 1, canUpload: true };
const page = holderExtrasHtml(view, emptyExtras());
assert.match(page, /An illustration, not a valuation/);
assert.match(page, /value after exercise cost and before tax/);
const bought = holderExtrasHtml({ ...view, snapshot: holderSnapshot(company, 'bo', '2026-01-01') }, emptyExtras());
assert.match(bought, /Shares you own<\/th>[^]*?<td class="r">—<\/td>/, 'shares already owned show no gain');
assert.match(page, /type="range" min="1" max="40"/);
assert.match(page, /Download equity statement/);
assert.match(page, /Show or change your beneficiaries/);
assert.doesNotMatch(page, /Cap table<\/h2>/);
assert.equal(shownPrice(/** @type {any} */ (snapshot).valueView, 1000), 40, 'a price stays inside the range');

const capTable = {
  asOf: '2026-01-01', level: 'full', fullyDiluted: 10, columns: ['Common'], classes: [],
  holders: [{ name: '<img src=x>', shares: [10], awards: 0, fullyDiluted: 10, pctFD: 1 }],
};
const full = holderExtrasHtml({ ...view, capTable }, emptyExtras());
assert.match(full, /&lt;img src=x&gt;/, 'names are escaped');

const named = beneficiariesHtml({
  price: null, message: '', beneficiaries: [{ name: '"><b>', relationship: '', contact: '', percent: 100 }],
});
assert.doesNotMatch(named, /"><b>/);
assert.match(named, /data-beneficiary-total>100</);

// with no cap table access the server leaves the percentages out, and the page must not invent them
const stripped = structuredClone(snapshot);
for (const key of ['pctOutstanding', 'pctFullyDiluted', 'fullyDiluted']) {
  delete (/** @type {any} */ (stripped.ownership))[key];
}
const html = dashboardHtml({ ...view, snapshot: stripped });
assert.doesNotMatch(html, /Ownership \(|NaN|undefined/);

reset(adminCompany());
await app.submit({ form: 'holder-value' }, { min: '1', max: '40' });
assert.equal(app.data().holderValueView, undefined, 'not ticked: off');
console.log('holder pages ok');
process.exit(0);
