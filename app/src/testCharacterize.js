// @ts-check
// Everything the ledger replay says about a company, on dates that matter, and a plain comparison of two such
// readings. Test support only.
import { deriveState, capTable, securityRows } from './model.js';
import { REPORTS, runReport } from './reports.js';

/** The dates each company is read on: before, on and after a 90th day, and the far future. */
export const DATES = ['2025-06-30', '2026-05-02', '2026-05-03', '2026-12-23', '9999-12-31'];

/**
 * @param {import('./types.js').CompanyData} data
 * @returns {Record<string, unknown>} by date
 */
export function reading(data) {
  return Object.fromEntries(DATES.map((asOf) => {
    const state = deriveState(data, asOf);
    // monthly columns are counted from the date, which the far future cannot do
    const reports = asOf.startsWith('9999') ? [] : REPORTS.map((r) => [r.id, runReport(data, r, { asOf }).rows]);
    return [asOf, {
      state, capTable: capTable(data, state), securities: securityRows(data, state),
      reports: Object.fromEntries(reports),
    }];
  }));
}

/**
 * What differs from the older reading. Keys that only the newer one has are not differences: they are new figures.
 * @param {unknown} before
 * @param {unknown} after
 * @param {string} [path]
 * @param {string[]} [out]
 * @returns {string[]} 'path: old -> new'
 */
export function differences(before, after, path = '', out = []) {
  const both = before && after && typeof before === 'object' && typeof after === 'object';
  if (!both) {
    if (before !== after) out.push(`${path}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    return out;
  }
  const old = /** @type {Record<string, unknown>} */ (before);
  const now = /** @type {Record<string, unknown>} */ (after);
  if (Array.isArray(before) && before.length !== /** @type {unknown[]} */ (after).length) {
    out.push(`${path}.length: ${before.length} -> ${/** @type {unknown[]} */ (after).length}`);
  }
  for (const key of Object.keys(old)) {
    // a row is named by its id, so that the list of differences can be read
    const item = /** @type {{ id?: string, holderId?: string }} */ (old[key]);
    const name = Array.isArray(before) ? item?.id || item?.holderId || key : key;
    differences(old[key], now[key], path ? `${path}.${name}` : name, out);
  }
  return out;
}
