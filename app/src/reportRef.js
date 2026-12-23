// @ts-check
// The report a schedule points at, for the server that runs it and the page its email links to.
import { REPORTS, runReport } from './reports.js';
import { isBuilderDef, runCustom } from './reportBuilder.js';

/** @typedef {Record<string, any>} Row */

/**
 * The report behind `lib:<report id>` or `saved:<saved report id>`.
 * @param {Row} data the company
 * @param {string} ref
 * @returns {{ name: string, run: (asOf: string) => { columns: [string, string][], rows: Row[] } } | null}
 */
export function findReport(data, ref) {
  const [type, id] = String(ref).split(':');
  const saved = type === 'saved' ? (data.customReports || []).find((/** @type {Row} */ c) => c.id === id) : null;
  if (type === 'saved' && !saved) return null;
  if (saved && isBuilderDef(saved)) {
    const run = (/** @type {string} */ asOf) => (
      /** @type {any} */ (runCustom(/** @type {any} */ (data), { ...saved, asOf })));
    return { name: saved.name, run };
  }
  const report = REPORTS.find((r) => r.id === (saved ? saved.base : id));
  if (!report) return null;
  return {
    name: saved ? saved.name : report.name,
    run: (asOf) => /** @type {any} */ (runReport(/** @type {any} */ (data), report, { ...saved?.opts, asOf })),
  };
}

/**
 * @param {Row} data
 * @returns {[string, string][]} reference and name of every report that can be scheduled
 */
export function reportChoices(data) {
  return [
    ...(data.customReports || []).map((/** @type {Row} */ c) => (
      /** @type {[string, string]} */ ([`saved:${c.id}`, `${c.name} (your report)`]))),
    ...REPORTS.map((r) => /** @type {[string, string]} */ ([`lib:${r.id}`, r.name])),
  ];
}
