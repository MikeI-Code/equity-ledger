// @ts-check
// node src/tender.test.js : proration in whole shares, who may sell what, and a settlement that the ledger accepts,
// for a company buyback and for a named buyer.
import { prorate, offerProblem, offerState, sellingLimit, settlement } from './tender.js';
import { checkSave } from './ledgerCheck.js';
import { deriveState, capTable } from './model.js';
import { company, tx, asserter } from './testCompany.js';

const check = asserter();
const sum = (/** @type {number[]} */ a) => a.reduce((x, y) => x + y, 0);

check(prorate([10, 20], 100).join() === '10,20', 'nothing is cut when it all fits');
check(prorate([100, 100, 100], 100).join() === '34,33,33', 'left over shares go to the earlier rows');
check(prorate([1, 999999999], 500000000).join() === '1,499999999', 'large numbers stay exact');
for (let cap = 1; cap < 40; cap += 1) {
  const offered = [7, 0, 13, 19, 1];
  const taken = prorate(offered, cap);
  check(sum(taken) === Math.min(cap, sum(offered)) && taken.every((n, i) => Number.isInteger(n) && n <= offered[i]),
    'parts add to the cap and none is above what was offered: ' + cap);
}

const bare = company({
  stakeholders: [{ id: 'ada', name: 'Ada' }, { id: 'bo', name: 'Bo' }, { id: 'fund', name: 'Acme Fund' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
  ledger: [
    tx('a1', 'issue', '2023-01-01', { holderId: 'ada', classId: 'common', shares: 100, price: 1 }),
    tx('a2', 'issue', '2023-02-01', { holderId: 'ada', classId: 'common', shares: 50, price: 1 }),
    tx('b1', 'issue', '2023-01-01', { holderId: 'bo', classId: 'common', shares: 300, price: 1 }),
    tx('b2', 'issue', '2024-01-01', {
      holderId: 'bo', classId: 'common', shares: 400, price: 1,
      restricted: { vestStart: '2024-01-01', months: 120, cliffMonths: 0, every: 1 },
    }),
  ],
});
const offerFields = {
  id: 'to1', name: '2026 offer', classId: 'common', price: 5, buyer: 'company', opensOn: '2026-11-01',
  closesOn: '2026-11-30', maxShares: 200, perHolderLimit: 250, holderIds: [],
};
const offer = offerFields;
const data = /** @type {any} */ ({ ...bare, tenderOffers: [offer] });

check(offerProblem(data, offer) === '', 'a good offer');
check(!!offerProblem(data, { ...offer, price: 0 }), 'a price is needed');
check(offerState(data, offer, '2026-10-31') === 'upcoming', 'before it opens');
check(offerState(data, offer, '2026-11-30') === 'open', 'open on its last day');
check(offerState(data, offer, '2026-12-01') === 'closed', 'then closed');
check(sellingLimit(data, offer, 'ada', '2026-11-10') === 150, 'what she holds');
check(sellingLimit(data, offer, 'bo', '2026-11-10') === 250, 'unvested shares do not count, and the limit applies');
check(sellingLimit(data, { ...offer, holderIds: ['ada'] }, 'bo', '2026-11-10') === 0, 'only those invited');
check(sellingLimit(data, { ...offer, buyer: 'bo' }, 'bo', '2026-11-10') === 0, 'the buyer does not sell to himself');

let n = 0;
const newId = () => 'tn' + (n += 1);
const elections = [{ holderId: 'ada', shares: 120 }, { holderId: 'bo', shares: 280 }];
check(!!settlement(data, offer, elections, { today: '2026-11-30', newId }).problem, 'not before it closes');
for (const buyer of ['company', 'fund']) {
  const held0 = { ...data, tenderOffers: [{ ...offer, buyer }] };
  const made = settlement(held0, { ...offer, buyer }, elections, { today: '2026-12-01', newId });
  check(made.problem === '', 'settles: ' + made.problem);
  check(made.rows.map((r) => r.accepted).join() === '65,135', 'cut back in proportion to what was eligible: '
    + made.rows.map((r) => r.accepted));
  const next = { ...held0, ledger: [...data.ledger, ...made.entries] };
  const problems = checkSave(held0, next);
  check(!problems.length, 'the ledger takes it: ' + problems.map((p) => p.message));
  const state = deriveState(/** @type {any} */ (next), '2026-12-02');
  const table = capTable(/** @type {any} */ (next), state);
  const held = (/** @type {string} */ id) => table.rows.find((/** @type {any} */ r) => r.holderId === id)?.shares || 0;
  check(held('ada') === 85 && held('bo') === 565, `what is left: ${held('ada')} and ${held('bo')}`);
  check(held('fund') === (buyer === 'fund' ? 200 : 0), 'the buyer holds what was taken');
  check(table.outstanding === (buyer === 'fund' ? 850 : 650), 'bought back shares are no longer outstanding');
  check(offerState(next, { ...offer, buyer }, '2026-12-02') === 'settled', 'and it reads as settled');
  check(!!settlement(next, { ...offer, buyer }, elections, { today: '2026-12-02', newId }).problem, 'only once');
}

// an ordinary buyback still takes back only unvested shares
const plain = tx('r1', 'repurchase', '2026-12-01', { certId: 'a1', shares: 10, price: 5 });
check(checkSave(data, { ...data, ledger: [...data.ledger, plain] }).length > 0, 'vested shares need the offer');
const unvested = tx('r2', 'repurchase', '2026-12-01', { certId: 'b2', shares: 400, price: 5, tenderId: 'to1' });
check(checkSave(data, { ...data, ledger: [...data.ledger, unvested] }).length > 0, 'an offer cannot take unvested');

// a tender entry must fit its offer
const good = settlement(data, offer, elections, { today: '2026-12-01', newId }).entries;
const refusedFor = (/** @type {object} */ change, /** @type {object} */ offers = {}) => {
  const from = { ...data, tenderOffers: [{ ...offer, ...offers }] };
  return checkSave(from, { ...from, ledger: [...from.ledger, { ...good[0], ...change }] })
    .some((p) => p.code === 'bad_tender');
};
check(!refusedFor({}), 'as made');
check(refusedFor({ tenderId: 'nothing' }), 'the offer must exist');
check(refusedFor({ price: 50 }), 'at the offer price');
check(refusedFor({ date: '2026-11-30' }), 'after the last day');
check(refusedFor({}, { cancelled: true }), 'not cancelled');
check(refusedFor({}, { classId: 'other' }), 'of the offered class');
check(refusedFor({}, { buyer: 'fund' }), 'by the buyer named');

// two records merged after both answered are one holder
const merged = { ...data, ledger: [...data.ledger,
  tx('m', 'holder_merge', '2026-11-20', { fromId: 'ada', toId: 'bo', fromName: 'Ada', toName: 'Bo' })] };
const one = settlement(merged, offer, elections, { today: '2026-12-01', newId });
check(one.rows.length === 1 && one.rows[0].accepted === 200, 'one row: ' + JSON.stringify(one.rows));
check(!checkSave(merged, { ...merged, ledger: [...merged.ledger, ...one.entries] }).length, 'and it saves');

const split = tx('s', 'split', '2026-11-15', { classId: 'all', numerator: 2, denominator: 1, rounding: 'down' });
check(/split/.test(settlement({ ...data, ledger: [...data.ledger, split] }, offer, elections,
  { today: '2026-12-01', newId }).problem), 'a split since it opened stops settlement');
console.log('Tender offers: all checks passed');
