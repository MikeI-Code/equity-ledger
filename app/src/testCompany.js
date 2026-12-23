// @ts-check
// A small invented company and helpers shared by the ledger rule tests. Test support only.
import { normalizeData } from './model.js';

/** @typedef {import('./types.js').RawEntry} Entry */

/**
 * @returns {(condition: unknown, message: string) => void} an assert that fails the process
 */
export function asserter() {
  return (condition, message) => {
    if (!condition) {
      process.exitCode = 1;
      console.error('FAIL', message);
    } else console.log('ok', message);
  };
}

/** @type {(id: string, type: string, date: string, rest?: object) => Entry} */
export const tx = (id, type, date, rest = {}) => (
  { id, type, date, recorded: date + 'T00:00:00Z', by: 'ada@example.test', ...rest }
);

/**
 * @param {object} [over] lists that replace the empty ones
 * @returns {any} a company with two holders, common and preferred classes and a plan
 */
export const company = (over = {}) => normalizeData(/** @type {any} */ ({
  company: { name: 'Acme Test Inc.', incorporated: '2023-01-01' },
  stakeholders: [{ id: 'ada', name: 'Ada Example' }, { id: 'bo', name: 'Bo Example' }],
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 1000 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 1000, issuePrice: 1 },
  ],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  fmvs: [],
  ledger: [],
  ...over,
}));

/** @type {(data: any, entries: Entry[]) => any} */
export const withEntries = (data, entries) => ({ ...data, ledger: [...data.ledger, ...entries] });
