// @ts-check
// node src/certLabels.test.js : a certificate keeps its number once it has one, and no number is used twice.
import { deriveState, sampleCompany } from './model.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const labels = (/** @type {any} */ data) => (
  Object.fromEntries(deriveState(data, '9999-12-31').allCerts.map((c) => [c.id, c.label]))
);
const data = company({ ledger: [
  tx('a', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 100 }),
  tx('t', 'transfer', '2024-02-01', { certId: 'a', toHolderId: 'bo', shares: 100 }),
  tx('k', 'correction', '2024-03-01', {
    targetId: 't', action: 'replace', reason: 'x', entry: { certId: 'a', toHolderId: 'bo', shares: 60 },
  }),
] });
const before = labels(data);
assert(before.t === 'CS-2' && before.t_r === 'CS-3', 'the correction gives the balance the next number');
data.ledger.push(tx('n', 'issue', '2024-04-01', { holderId: 'bo', classId: 'common', shares: 5 }));
const after = labels(data);
assert(after.t_r === 'CS-3' && after.n === 'CS-4', `a later issue does not take it: ${JSON.stringify(after)}`);
data.ledger.push(tx('v', 'correction', '2024-05-01', { targetId: 'k', action: 'void', reason: 'x' }));
data.ledger.push(tx('m', 'issue', '2024-06-01', { holderId: 'bo', classId: 'common', shares: 5 }));
const undone = labels(data);
assert(undone.n === 'CS-4' && undone.m === 'CS-5' && !undone.t_r, 'a number that is no longer used is not reissued');

const plain = sampleCompany();
const numbers = deriveState(plain, '9999-12-31').allCerts.map((c) => c.label).join();
assert(numbers === 'CS-1,CS-2,PS-1,PS-2', 'a ledger without corrections numbers as before');
