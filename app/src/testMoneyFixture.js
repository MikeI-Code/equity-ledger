// @ts-check
// A company whose prices and amounts fall on the awkward cases of binary floating point: half cents, sums of
// tenths and very small founder prices. Test support only.
import { normalizeData } from './model.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').LedgerEntry} LedgerEntry */

/**
 * @returns {CompanyData} invented people and prices
 */
export function awkwardCompany() {
  const person = (/** @type {string} */ id, /** @type {string} */ name, relationship = 'employee') => ({
    id,
    name,
    relationship,
    type: 'individual',
    email: '',
    title: '',
    address: '',
  });
  const common = {
    id: 'cls_c', name: 'Common', kind: /** @type {const} */ ('common'), prefix: 'CS', authorized: 20000000,
    issuePrice: 0.0001, liqPref: 0, participating: false, seniority: 0, conversionRatio: 1,
  };
  const preferred = {
    id: 'cls_p', name: 'Series Test Preferred', kind: /** @type {const} */ ('preferred'), prefix: 'PS',
    authorized: 3000000, issuePrice: 1.005, liqPref: 1, participating: false, seniority: 1, conversionRatio: 1,
  };
  const grant = { type: 'grant', poolId: 'pool_1', vestStart: '2024-01-01', months: 12, cliffMonths: 0, every: 1 };
  const entries = [
    { type: 'issue', date: '2024-01-02', holderId: 'sh_a', classId: 'cls_c', shares: 4500001, price: 0.00001 },
    { type: 'issue', date: '2024-01-02', holderId: 'sh_b', classId: 'cls_c', shares: 3, price: 0.1 },
    { type: 'issue', date: '2024-01-03', holderId: 'sh_b', classId: 'cls_c', shares: 3, price: 0.335 },
    { type: 'issue', date: '2024-02-01', holderId: 'sh_c', classId: 'cls_p', shares: 1001, price: 1.005 },
    { type: 'issue', date: '2024-02-02', holderId: 'sh_c', classId: 'cls_p', shares: 107, price: 2.675 },
    {
      type: 'issue', date: '2024-02-03', holderId: 'sh_d', classId: 'cls_c', shares: 1000, price: 0.07,
      vesting: { months: 48, cliff: 12 },
    },
    { type: 'repurchase', date: '2025-03-01', certId: 'tx_5', shares: 101, price: 0.335 },
    { type: 'pool', date: '2024-01-01', poolId: 'pool_1', shares: 100000 },
    { ...grant, date: '2024-01-10', label: 'ES-1', holderId: 'sh_d', shares: 1005, strike: 0.335, optionType: 'ISO' },
    { ...grant, date: '2024-01-11', label: 'ES-2', holderId: 'sh_d', shares: 107, strike: 0.075, optionType: 'NSO' },
    { ...grant, date: '2024-01-12', label: 'SA-1', holderId: 'sh_b', shares: 3, strike: 0.1, awardType: 'SAR' },
    { type: 'exercise', date: '2025-02-01', grantId: 'tx_8', shares: 201 },
    { type: 'exercise', date: '2025-02-02', grantId: 'tx_10', shares: 3, fmv: 0.335, settleIn: 'cash' },
    { type: 'safe', date: '2025-05-01', holderId: 'sh_c', amount: 100000.005, cap: 10000000, label: 'SAFE-1' },
    {
      type: 'safe', kind: 'note', date: '2025-06-01', holderId: 'sh_c', amount: 100000, cap: 12000000, rate: 0.05,
      maturity: '2027-06-01', label: 'NOTE-1',
    },
  ];
  return normalizeData({
    company: { name: 'Acme Test Inc.', state: 'Delaware', incorporated: '2024-01-01' },
    stakeholders: [
      person('sh_a', 'Ada Example', 'founder'),
      person('sh_b', 'Bo Example'),
      person('sh_c', 'Cy Capital', 'investor'),
      person('sh_d', 'Dee Example'),
    ],
    classes: [common, preferred],
    pools: [{ id: 'pool_1', name: 'Test plan', classId: 'cls_c' }],
    ledger: entries.map((entry, index) => /** @type {LedgerEntry} */ ({ id: 'tx_' + index, ...entry })),
    fmvs: [{ id: 'fmv_1', date: '2024-01-01', value: 0.335, source: 'Test value' }],
  });
}
