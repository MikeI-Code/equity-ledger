// @ts-check
// node src/ledgerLimits.test.js : authorized shares and the plan reserve, on every date a save affects.
import { checkSave, previewEntries, checkNewCompany } from './ledgerCheck.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
/** @type {(data: any, ...entries: import('./types.js').RawEntry[]) => string} */
const codes = (data, ...entries) => previewEntries(data, entries).map((p) => p.code).join();
const issue = (/** @type {string} */ id, /** @type {string} */ date, /** @type {number} */ shares,
  /** @type {object} */ rest = {}) => tx(id, 'issue', date, { holderId: 'ada', classId: 'common', shares, ...rest });
const fix = (/** @type {string} */ id, /** @type {string} */ targetId, /** @type {object | null} */ entry) => (
  tx(id, 'correction', '2025-01-01', {
    targetId, reason: 'x', ...(entry ? { action: 'replace', entry } : { action: 'void' }),
  })
);

// ---------- dates affected by a backdated entry or a void ----------
const history = company({
  ledger: [issue('a', '2024-03-01', 900), tx('c', 'cancel_cert', '2024-04-01', { certId: 'a' })],
});
assert(codes(history, issue('n', '2024-01-01', 600)).includes('over_authorized'),
  'a backdated issue is checked on the later dates it affects');
const twice = company({ ledger: [
  issue('a', '2024-01-01', 900), tx('c', 'cancel_cert', '2024-02-01', { certId: 'a' }),
  issue('b', '2024-03-01', 900), tx('d', 'cancel_cert', '2024-04-01', { certId: 'b' }),
] });
assert(codes(twice, fix('v', 'c', null)).includes('over_authorized'), 'a void is checked from the date it affects');

const corrected = company({ ledger: [
  issue('a', '2024-01-10', 500), issue('b', '2024-02-10', 500), tx('c', 'cancel_cert', '2025-01-01', { certId: 'b' }),
] });
assert(codes(corrected, fix('v', 'a', { ...corrected.ledger[0], shares: 600 })).includes('over_authorized'),
  'a correction is checked on past dates between its own date and the end');

// ---------- the plan reserve on later dates ----------
const planned = company({ ledger: [
  tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 100 }),
  tx('g', 'grant', '2024-03-01', { holderId: 'ada', poolId: 'plan', shares: 100, strike: 1, label: 'ES-1' }),
  tx('f', 'forfeit', '2024-05-01', { grantId: 'g' }),
] });
assert(codes(planned, tx('n', 'grant', '2024-02-01', { holderId: 'bo', poolId: 'plan', shares: 50, strike: 1 }))
  .includes('over_pool'), 'a backdated grant is checked against later grants from the same reserve');

// ---------- the authorized count cannot be switched off ----------
for (const authorized of [undefined, 'abc', {}, null, '']) {
  const next = withEntries(company(), [issue('n', '2025-01-01', 1e12)]);
  next.classes = [{ ...next.classes[0], authorized }, next.classes[1]];
  assert(checkSave(company(), next).length, `authorized ${JSON.stringify(authorized)} does not lift the limit`);
}
for (const authorized of [undefined, 'abc', 1.5, -1]) {
  const next = company();
  next.classes = [...next.classes, { id: 'new', name: 'New', kind: 'common', authorized }];
  assert(checkSave(company(), next).map((p) => p.code).join() === 'bad_authorized',
    `a new class needs a whole authorized count, not ${authorized}`);
}
const none = company();
delete none.classes[0].authorized;
assert(!checkSave(none, withEntries(none, [issue('n', '2025-01-01', 5)])).length,
  'a class that never had an authorized count stays as it is');

// ---------- shares drawn from the plan are not counted twice ----------
const reserve = company({ ledger: [tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 200 })] });
assert(!codes(reserve, issue('a', '2025-01-01', 800), issue('b', '2025-01-01', 100, { poolId: 'plan' })),
  'an issue from the plan reserve uses the reserve, not extra authorized shares');
const drawn = company({ ledger: [...reserve.ledger, issue('a', '2024-02-01', 800)] });
assert(!codes(drawn, issue('n', '2025-01-01', 50, { poolId: 'plan' })), 'a further issue from the reserve is allowed');
assert(!codes(drawn, tx('r', 'grant', '2025-01-01', {
  holderId: 'bo', poolId: 'plan', shares: 200, awardType: 'RSA', strike: 0, months: 12,
}), issue('n', '2025-01-02', 0 + 1, { classId: 'seed' })), 'restricted stock awards draw on the reserve too');
assert(codes(drawn, issue('n', '2025-01-01', 1)) === 'over_reserved', 'an issue outside the plan still cannot use it');

// ---------- a correction obeys the reserve rule ----------
assert(codes(drawn, fix('v', 'a', { ...drawn.ledger[1], shares: 950 })).includes('over_reserved'),
  'a correction that enlarges an issue cannot take the plan reserve');

// ---------- entry types are text ----------
const sneaky = { ...issue('n', '2025-01-01', 5), type: ['issue'] };
assert(codes(company(), /** @type {any} */ (sneaky)) === 'unknown_type', 'a type that is a list is refused');
assert(checkNewCompany({ ledger: [/** @type {any} */ (sneaky)] })[0]?.code === 'unknown_type', 'and on import');
