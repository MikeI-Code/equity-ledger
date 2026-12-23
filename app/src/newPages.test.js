// @ts-check
// node src/newPages.test.js : the Currency and Tender offers forms, from typing to what is saved.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';

const before = adminCompany();
const { app, show, html, ledger, accepted } = await bootAdmin(structuredClone(before));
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
console.log('Currency and tender pages: all checks passed');
