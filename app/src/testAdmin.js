// @ts-check
// A small invented company for the administrator screen tests, and helpers to drive the app with it. Test support only.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { company, tx } from './testCompany.js';
import { checkSave } from './ledgerCheck.js';
import { forgetDrafts } from './formKit.js';

/** @type {(id: string, holderId: string, shares: number, rest?: object) => import('./types.js').RawEntry} */
export const grantOf = (id, holderId, shares, rest = {}) => tx(id, 'grant', '2024-01-01', {
  label: id.toUpperCase(), holderId, poolId: 'plan', awardType: 'ISO', optionType: 'ISO', shares, strike: 1,
  vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 1, ...rest,
});

/** Ada holds an option, Bo restricted stock, with a plan of 1,000 and a value per share of 4. */
export const adminCompany = () => company({
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 1000, issuePrice: 2, conversionRatio: 1 },
  ],
  fmvs: [{ id: 'fmv', date: '2026-01-01', value: 4, type: 'appraisal' }],
  ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 1000 }),
    grantOf('g1', 'ada', 480),
    tx('pref', 'issue', '2024-01-01', { holderId: 'bo', classId: 'seed', shares: 100, price: 2 }),
    grantOf('r1', 'bo', 120, { awardType: 'RSA', optionType: 'RSA', strike: 0 }),
  ],
});

/**
 * @param {any} data the company to start with
 * @returns the booted app, with helpers for the forms
 */
export async function bootAdmin(data) {
  const app = await bootApp(data);
  return {
    app,
    /** The page at an address, drawn now. */
    show: (/** @type {string} */ hash) => app.show('#/' + hash),
    html: () => app.app.innerHTML,
    ledger: () => app.data().ledger,
    /** Loads a company again, as another test case. */
    reset: (/** @type {any} */ next) => {
      forgetDrafts();
      app.load(next);
      app.show('#/dashboard');
    },
    /** Everything saved since the company given is accepted by the save check. */
    accepted: (/** @type {any} */ before) => assert.deepEqual(checkSave(before, app.data()), []),
  };
}
