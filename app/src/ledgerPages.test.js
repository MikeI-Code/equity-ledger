// @ts-check
// node src/ledgerPages.test.js : the pages in the feature modules read the corrected ledger, and what closing a
// round writes from there is accepted by the save check.
import { bootApp, freezeTimeAndRandom } from './testDom.js';
import { checkSave } from './ledgerCheck.js';
import { normalizeData } from './model.js';

let failed = 0;
const assert = (/** @type {unknown} */ condition, /** @type {string} */ message) => {
  if (!condition) {
    failed += 1;
    console.error('FAIL', message);
  } else console.log('ok', message);
};

freezeTimeAndRandom();
const issue = (/** @type {string} */ id, /** @type {number} */ shares) => (
  { id, type: 'issue', date: '2026-03-01', holderId: 'ada', classId: 'common', shares, price: 1 }
);
const company = normalizeData(/** @type {any} */ ({
  company: { name: 'Acme Test Inc.' },
  stakeholders: [{ id: 'ada', name: 'Ada Example' }, { id: 'bo', name: 'Bo Example' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000000 }],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  ledger: [
    issue('a', 1111111),
    issue('b', 2222222),
    { id: 'v', type: 'correction', date: '2026-04-01', targetId: 'b', action: 'void', reason: 'entered twice' },
    {
      id: 'r', type: 'correction', date: '2026-04-01', targetId: 'a', action: 'replace', reason: 'typo',
      entry: { ...issue('a', 3333333) },
    },
    // too small to buy one share at the round price
    { id: 's', type: 'safe', date: '2026-05-01', holderId: 'bo', amount: 0.01, cap: 1000000, label: 'S1' },
  ],
}));
const app = await bootApp(company);

const report = app.show('#/report/share-issuance');
assert(report.includes('3,333,333'), 'a report shows the replaced figure');
assert(!report.includes('1,111,111') && !report.includes('2,222,222'), 'and neither the old nor the voided one');

// the correction form: the dialog is mounted inside the app, so its submit reaches the handler there
const stored = () => JSON.parse(String(localStorage.getItem('el_data_ada@example.test')));
const values = { date: '2026-03-01', shares: '4444444', price: '1' };
app.show('#/ledger');
await app.submit({ corrForm: '', id: 'a' }, { ...values, reason: '' });
assert(stored().ledger.length === company.ledger.length, 'a correction without a reason records nothing');
await app.submit({ corrForm: '', id: 'a' }, { ...values, reason: 'miscounted' });
const corrected = stored().ledger;
const added = corrected[corrected.length - 1];
assert(added.type === 'correction' && added.targetId === 'a' && added.entry.shares === 4444444,
  'saving the form appends a correction');
assert(corrected[0].shares === 1111111, 'and leaves the original entry alone');
assert(app.show('#/report/share-issuance').includes('4,444,444'), 'the report follows the newest correction');

app.show('#/round');
await app.click({ act: 'applyround' });
const after = stored();
assert(after.ledger.length > corrected.length, 'closing the round recorded entries');
assert(!after.ledger.some((/** @type {{ shares?: number }} */ e) => e.shares === 0), 'none of them for zero shares');
const problems = checkSave(company, after);
assert(!problems.length, `and the save check accepts them ${problems.map((p) => p.message).join(' ')}`);

process.exit(failed ? 1 : 0);
