// @ts-check
// node src/removeEntry.test.js : removing an entry asks about a payment that would no longer match. The company may
// be read again while that question is open, and the removal has to be made on what is there then.
import { bootApp, freezeTimeAndRandom } from './testDom.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
freezeTimeAndRandom();
const start = company({ ledger: [
  tx('pl', 'pool', '2023-06-01', { poolId: 'plan', shares: 500 }),
  tx('g', 'grant', '2024-01-01', {
    holderId: 'ada', poolId: 'plan', label: 'G-1', awardType: 'NSO', shares: 100, strike: 2,
    vestStart: '2024-01-01', months: 1, cliffMonths: 0, every: 1,
  }),
  tx('rp', 'reprice', '2024-03-01', { grantId: 'g', strike: 1, reason: 'board', approvalRef: 'R-1' }),
  tx('x', 'exercise', '2024-04-01', { grantId: 'g', shares: 10, payment: { amount: 10, method: 'wire' } }),
] });
const meanwhile = tx('other', 'issue', '2024-05-01', { holderId: 'bo', classId: 'common', shares: 5, price: 1 });
const app = await bootApp(start);
const ids = () => app.data().ledger.map((/** @type {any} */ e) => e.id);
const voids = () => app.data().ledger.filter((/** @type {any} */ e) => e.action === 'void');

/** Removes the repricing; `change` is what arrives while the second question, about the payment, is open. */
const remove = async (/** @type {any} */ change) => {
  app.load(start);
  app.show('#/ledger');
  app.answer('entered in error');
  let asked = 0;
  app.meanwhile(() => {
    asked += 1;
    if (asked !== 2) return;
    app.load(change);
    app.show('#/ledger');
  });
  await app.click({ corr: 'void', id: 'rp' });
  return asked;
};

assert(await remove(withEntries(start, [meanwhile])) === 2, 'the payment question is asked');
assert(ids().includes('other'), 'what arrived while the question was open is kept');
assert(voids().length === 1 && voids()[0].targetId === 'rp', 'and the removal is saved with it');

// someone else removed it first
const gone = tx('theirs', 'correction', '2024-05-01', { targetId: 'rp', action: 'void', reason: 'theirs' });
await remove(withEntries(start, [gone]));
assert(voids().length === 1 && voids()[0].id === 'theirs', 'an entry already removed is not removed twice');

// the payment at stake changed: ask again with the new figures
const second = tx('y', 'exercise', '2024-04-02', { grantId: 'g', shares: 20, payment: { amount: 20 } });
assert(await remove(withEntries(start, [second])) === 3, 'new figures are put to the person before saving');
assert(ids().includes('y') && voids().length === 1, 'and then the removal is saved');

// a replacement waits on the same question
app.load(start);
app.show('#/ledger');
app.meanwhile(() => {
  app.load(withEntries(start, [gone]));
  app.show('#/ledger');
});
await app.submit({ corrForm: '', id: 'rp' }, { date: '2024-03-01', strike: '1.5', reason: 'typo' });
assert(!app.data().ledger.some((/** @type {any} */ e) => e.action === 'replace'),
  'an entry removed meanwhile is not replaced');

// nor is someone else's correction of the same entry written over
const theirs = tx('theirs', 'correction', '2024-05-01', {
  targetId: 'rp', action: 'replace', reason: 'theirs', entry: { ...Object(start.ledger[2]), note: 'their note' },
});
app.load(start);
app.show('#/ledger');
app.meanwhile(() => {
  app.load(withEntries(start, [theirs]));
  app.show('#/ledger');
});
await app.submit({ corrForm: '', id: 'rp' }, { date: '2024-03-01', strike: '1.5', reason: 'typo' });
assert(app.data().ledger.filter((/** @type {any} */ e) => e.action === 'replace').length === 1,
  'a correction made meanwhile is left standing');
process.exit(process.exitCode || 0);
