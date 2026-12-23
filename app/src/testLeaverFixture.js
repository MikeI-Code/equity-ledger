// @ts-check
// A company where people have left: windows open and closed, an exercise saved after 90 days, and every award
// type. Invented people; fixed ids. Test support only.
import { normalizeData } from './model.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').LedgerEntry} LedgerEntry */

const person = (/** @type {string} */ id, /** @type {string} */ name, relationship = 'employee') => (
  { id, name, relationship, type: 'individual', email: '', title: '' }
);
const common = {
  id: 'cls_c', name: 'Common', kind: /** @type {const} */ ('common'), prefix: 'CS', authorized: 10000000,
  issuePrice: 0.001, liqPref: 0, participating: false, seniority: 0, conversionRatio: 1,
};
const vesting = { poolId: 'pool_1', vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 1 };
const grant = (/** @type {string} */ id, /** @type {string} */ holderId, /** @type {string} */ type,
  /** @type {number} */ shares, /** @type {number} */ strike) => ({
  id, type: 'grant', date: '2024-01-01', label: id.toUpperCase(), holderId, awardType: type, optionType: type, shares,
  strike, ...vesting,
});
const leave = (/** @type {string} */ id, /** @type {string} */ date, /** @type {string} */ holderId, why = 'other') => (
  { id, type: 'terminate', date, holderId, reason: why }
);

/** @returns {CompanyData} */
export function leaverCompany() {
  const entries = [
    { id: 'i1', type: 'issue', date: '2024-01-01', holderId: 'sh_f', classId: 'cls_c', shares: 1000000, price: 0.001 },
    { id: 'p1', type: 'pool', date: '2024-01-01', poolId: 'pool_1', shares: 500000 },
    grant('es1', 'sh_a', 'ISO', 4800, 0.1),
    grant('es2', 'sh_b', 'NSO', 4800, 0.2),
    grant('es3', 'sh_c', 'SAR', 4800, 0.5),
    grant('es4', 'sh_c', 'RSU', 4800, 0),
    { ...grant('es5', 'sh_c', 'WARRANT', 4800, 0.3), classId: 'cls_c' },
    leave('t1', '2025-06-15', 'sh_a', 'resignation'),
    { id: 'x1', type: 'exercise', date: '2025-07-01', grantId: 'es1', shares: 100 },
    leave('t2', '2025-03-01', 'sh_b', 'without_cause'),
    // saved by an older version, well after 90 days: it must keep loading
    { id: 'x2', type: 'exercise', date: '2025-09-01', grantId: 'es2', shares: 700 },
    leave('t3', '2026-10-31', 'sh_c'),
  ];
  return normalizeData({
    company: { name: 'Acme Test Inc.', state: 'Delaware', incorporated: '2024-01-01' },
    stakeholders: [
      person('sh_f', 'Fay Founder', 'founder'), person('sh_a', 'Ada Example'), person('sh_b', 'Bo Example'),
      person('sh_c', 'Cy Example'),
    ],
    classes: [common],
    pools: [{ id: 'pool_1', name: 'Test plan', classId: 'cls_c' }],
    ledger: entries.map((entry) => /** @type {LedgerEntry} */ (/** @type {unknown} */ (entry))),
    fmvs: [{ id: 'fmv_1', date: '2024-01-01', value: 1, source: 'Test value' }],
  });
}
