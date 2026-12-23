// @ts-check
// node src/awardConsumers.test.js : the newer awards through OCF export and import, drafted imports and reports.
import { deriveState, elections83b, securityRows } from './model.js';
import { previewEntries } from './ledgerCheck.js';
import { validateStaged } from './pendingImport.js';
import { toOCF } from './ocf.js';
import { ocfToLedger, draftData } from './ocfImport.js';
import { REPORTS, runReport } from './reports.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
const award = (/** @type {string} */ id, /** @type {string} */ awardType, extra = {}) => tx(id, 'grant', '2024-01-01', {
  label: id, holderId: 'ada', poolId: 'plan', awardType, optionType: awardType, shares: 480, strike: 1,
  vestStart: '2024-01-01', months: 48, cliffMonths: 0, every: 1, ...extra,
});
const firm = (/** @type {any[]} */ ledger) => company({
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000 }],
  fmvs: [{ id: 'f', date: '2023-06-01', value: 4, classId: 'common' }],
  ledger: [tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 5000 }), ...ledger],
});
const ASOF = '2025-03-01';
const split = tx('sp', 'split', '2025-02-01', {
  classId: 'all', numerator: 2, denominator: 1, rounding: 'down',
});

/** Export, import into an empty company and compare what the import says it could not do. */
function roundTrip(/** @type {string} */ name, /** @type {any} */ data) {
  const read = ocfToLedger(toOCF(data, { asOf: ASOF }));
  const skipped = read.report.skipped.map((/** @type {any} */ s) => `${s.id}: ${s.reason}`);
  assert(!skipped.length, `${name}: nothing skipped ${skipped.join('; ')}`);
  const units = (/** @type {any} */ d) => {
    const s = deriveState(d, ASOF);
    return [s.grants.reduce((a, g) => a + g.outstanding, 0), s.certs.reduce((a, c) => a + c.shares, 0)];
  };
  const back = draftData(read.draft, company({ pools: [], classes: [], stakeholders: [] }));
  assert(String(units(back)) === String(units(data)), `${name}: units and shares ${units(back)} / ${units(data)}`);
}

const conditions = [{ id: 'c1', name: 'Revenue', kind: 'target', units: 240, due: '2024-12-31' }];
const option = award('n', 'NSO');
const cash = tx('c', 'cash_out', '2025-01-01', { grantId: 'n', units: 100, pricePerUnit: 3, amount: 300 });
const conditioned = award('r', 'RSU', { conditions });
const missed = tx('m', 'performance', '2024-06-01', { grantId: 'r', conditionId: 'c1', pct: 0 });
const declined = award('d', 'ISO', { offer: { status: 'offered', expiresOn: '2024-03-01' } });
const no = tx('no', 'offer', '2024-01-15', { grantId: 'd', status: 'declined' });
const left = (/** @type {string} */ grantId) => tx('t', 'terminate', '2025-01-01', { grantId });
const early = award('e', 'NSO', { allowEarlyExercise: true });
const buy = tx('b', 'exercise', '2024-07-01', { grantId: 'e', shares: 200, early: true });
const cases = {
  'cash-out': [option, cash],
  'missed result': [conditioned, missed],
  'declined offer': [declined, no],
  'expired offer': [declined],
  'leaving after a result': [conditioned, missed, left('r')],
  'leaving after buying early': [early, buy, left('e')],
};
for (const [name, ledger] of Object.entries(cases)) {
  roundTrip(name, firm(ledger));
  roundTrip(`${name}, then a split`, firm([...ledger, split]));
}

// ---- restricted stock on offer ----
const rsa = firm([award('s', 'RSA', { offer: { status: 'offered', expiresOn: '2024-03-01' } })]);
const open = deriveState(rsa, '2024-02-01');
assert(securityRows(rsa, open).some((r) => r.status === 'Awaiting acceptance'), 'restricted stock says it is on offer');
assert(!elections83b(rsa, open).length, 'no election while the offer is open');
const taken = withEntries(rsa, [tx('a', 'offer', '2024-02-10', { grantId: 's', status: 'accepted' })]);
assert(elections83b(taken, deriveState(taken, '2024-02-11'))[0]?.due === '2024-03-11', 'thirty days from acceptance');
const refused = firm([award('s', 'RSA', { offer: { status: 'declined' } })]);
assert(JSON.stringify(toOCF(refused, { asOf: ASOF })).includes('TX_STOCK_CANCELLATION'), 'refused stock is cancelled');
assert(previewEntries(firm([]), [award('s', 'RSA', { conditions })]).length > 0, 'no conditions on restricted stock');

// ---- what a save accepts ----
const nso = firm([option]);
const net = tx('x', 'exercise', '2025-01-01', { grantId: 'n', shares: 100, method: 'net', fmv: 3 });
assert(!previewEntries(nso, [{ ...net, withheldShares: 34 }]).length, 'the right number withheld');
assert(previewEntries(nso, [{ ...net, withheldShares: 10 }]).length > 0, 'a wrong number is refused');
const paid = tx('x', 'exercise', '2025-01-01', {
  grantId: 'n', shares: 10, requestId: 'req_1', payment: { method: 'wire', amount: 10 },
});
assert(!previewEntries(nso, [paid]).length, 'request and payment details are accepted');
const report = runReport(withEntries(nso, [net]), /** @type {any} */ (REPORTS.find((r) => r.id === 'exercises')), {
  asOf: ASOF, from: '2025-01-01', to: '2025-12-31',
});
const row = /** @type {any} */ (report.rows[0]);
assert(row.withheld === 34 && row.issued === 66 && row.paid === 0, `net exercise row ${JSON.stringify(row)}`);

// ---- drafted entries ----
const drafts = {
  cash_out: [cash, { ...cash, units: 0 }],
  performance: [missed, { ...missed, pct: 'all' }],
  offer: [no, { ...no, status: 'expired' }],
  approval: [tx('ap', 'approval', '2024-01-02', { grantId: 'n', ref: 'Board 1' }),
    tx('ap', 'approval', '2024-01-02', { grantId: 'n' })],
};
for (const [type, [good, bad]] of Object.entries(drafts)) {
  const data = firm([option, conditioned, declined]);
  const errors = (/** @type {any} */ { recorded: _recorded, by: _by, ...e }) => (
    validateStaged({ entries: [e] }, data).errors || []
  );
  assert(!errors(good).length, `${type} can be drafted ${JSON.stringify(errors(good))}`);
  assert(errors(bad).length > 0, `${type} is checked`);
}
