// @ts-check
// node src/newPages.test.js : the Currency and Tender offers forms, from typing to what is saved.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';

const before = adminCompany();
const { app, show, html, ledger, reset, accepted } = await bootAdmin(structuredClone(before));
const count = before.ledger.length;

// ---------- currency ----------
assert.match(show('currency'), /data-form="fx-deal"/);
const deal = {
  kind: 'issue', holderId: 'bo', currency: 'EUR', date: '2026-06-01', original: '2', classId: 'common', shares: '10',
  cap: '', discount: '',
};
await app.submit({ form: 'fx-deal' }, deal);
assert.match(html(), /Record a rate for EUR/);
assert.equal(ledger().length, count, 'nothing is recorded without a rate');
await app.submit({ form: 'fx-rate' }, { currency: 'EUR', rate: '1.1', date: '2026-05-01', source: 'Bank' });
assert.equal(app.data().fxRates.length, 1);
show('currency');
await app.submit({ form: 'fx-deal' }, deal);
const entry = ledger()[count];
assert.deepEqual([entry.price, entry.fx], [2.2, { currency: 'EUR', original: 2, rate: 1.1, rateDate: '2026-05-01' }]);
accepted(before);
assert.match(show('currency'), /Deals in other currencies/);
assert.match(html(), /It cannot\s+change/);

// ---------- a change of reporting currency shows at once ----------
reset(structuredClone(before));
show('currency');
await app.submit({ form: 'fx-reporting' }, { currency: 'GBP' });
assert.equal(app.data().company.currency, 'GBP');
assert.match(show('rounds'), /£/);
assert.doesNotMatch(show('rounds'), /\$\d/);
const report = {
  name: 'FY26', standard: 'asc718', from: '2026-01-01', to: '2026-12-31', periodMonths: '12', volatility: '50',
  riskFree: '4', dividendYield: '0', forfeitureRate: '0',
};
assert.match(show('expense'), /data-form="ex-new"/);
await app.submit({ form: 'ex-new' }, report);
const [made] = app.data().expenseReports || [];
assert.ok(made, `an expense report is made: ${html().slice(-600)}`);
assert.match(show(`expense/${made.id}`), /£\d/);
assert.doesNotMatch(html(), /\$\d/);
reset(structuredClone(before));

// ---------- tender offers ----------
assert.match(show('tenders'), /data-form="tender-new"/);
const offer = {
  name: 'Offer A', classId: 'seed', price: '5', buyer: 'company', opensOn: '2026-12-23', closesOn: '2027-01-31',
  maxShares: '50', perHolderLimit: '', h_bo: 'on',
};
await app.submit({ form: 'tender-new' }, { ...offer, price: '' });
assert.match(html(), /price per share above zero/);
await app.submit({ form: 'tender-new' }, offer);
const saved = app.data().tenderOffers;
assert.equal(saved.length, 1);
assert.deepEqual([saved[0].price, saved[0].holderIds, saved[0].maxShares], [5, ['bo'], 50]);
assert.match(show('tenders'), /Offer A[\s\S]*Cancel offer/);
// ---------- settling a closed offer from the page ----------
const closed = {
  id: 'to_b', name: 'Offer B', classId: 'seed', price: 5, buyer: 'company', opensOn: '2026-11-01',
  closesOn: '2026-11-30', maxShares: 50, perHolderLimit: 0, holderIds: [],
};
const ready = { ...structuredClone(before), tenderOffers: [closed] };
reset(ready);
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url) => {
  assert.match(url, /\/admin\/tenders\/to_b$/);
  return new Response(JSON.stringify({ elections: [{ holderId: 'bo', shares: 80 }] }));
});
show('tenders');
await app.click({ act: 'tender-preview', id: 'to_b' });
assert.match(html(), /Record\s+settlement/);
await app.click({ act: 'tender-settle', id: 'to_b' });
const bought = ledger().slice(count);
assert.deepEqual(bought.map((/** @type {any} */ e) => [e.type, e.shares, e.tenderId]), [['repurchase', 50, 'to_b']]);
assert.ok(bought[0].by && bought[0].recorded, 'signed and timed');
accepted(ready);
assert.match(show('tenders'), /Settled/);
console.log('Currency and tender pages: all checks passed');
