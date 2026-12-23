// @ts-check
// The sheets of an import template: the one to fill in, help for each column, the allowed values behind the
// dropdowns and, when asked for, what is already on record. Only the first sheet is read back.
import { deriveState } from './model.js';
import { IMPORT_KINDS, AWARDS } from './sheetImport.js';
import { LEAVING_REASONS } from './exerciseWindow.js';
import { RELATIONSHIPS } from './personPages.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./xlsx.js').SheetToWrite} SheetToWrite */

/** What a sheet of current records may hold before the file grows past what can be read back. */
const MOST = 10000;

/** Which list each column key offers. */
const LIST_OF = /** @type {Record<string, string>} */ ({
  type: 'Person type', relationship: 'Relationship', shareClass: 'Share class', plan: 'Plan',
  awardType: 'Award type', reason: 'Reason', repurchase: 'Yes or no',
});

const listsFor = (/** @type {CompanyData} */ data) => /** @type {Record<string, string[]>} */ ({
  'Person type': ['individual', 'entity'],
  Relationship: RELATIONSHIPS,
  'Share class': data.classes.map((c) => c.name),
  Plan: data.pools.map((p) => p.name),
  'Award type': AWARDS,
  Reason: LEAVING_REASONS.map((r) => r.replace(/_/g, ' ')),
  'Yes or no': ['yes', 'no'],
});

/** A column letter for the few lists there are. */
const letter = (/** @type {number} */ i) => String.fromCharCode(65 + i);

/** @returns {SheetToWrite} */
const plain = (/** @type {string} */ name, /** @type {string[]} */ headers, /** @type {unknown[][]} */ rows,
  /** @type {import('./xlsx.js').Column['type'][]} */ types = []) => ({
  name,
  columns: headers.map((header, i) => ({ header, width: 24, type: types[i] })),
  rows: rows.slice(0, MOST),
});

/** The records a filled row may name. No tax numbers or other private fields. */
function currentSheets(/** @type {CompanyData} */ data, /** @type {string} */ today) {
  const state = deriveState(data, today);
  const name = (/** @type {string} */ id) => data.stakeholders.find((s) => s.id === id)?.name || '';
  const cls = (/** @type {string} */ id) => data.classes.find((c) => c.id === id)?.name || '';
  return [
    plain('People on record', ['Name', 'Email', 'Relationship'],
      data.stakeholders.map((s) => [s.name, s.email, s.relationship])),
    plain('Grants on record', ['Grant ID', 'Stakeholder', 'Award type', 'Quantity', 'Grant date', 'Outstanding'],
      state.grants.map((g) => [g.label, name(g.holderId), g.awardType || g.optionType, g.shares, g.date,
        g.outstanding]), ['text', 'text', 'text', 'whole', 'date', 'whole']),
    plain('Certificates on record', ['Certificate', 'Stakeholder', 'Share class', 'Shares'],
      state.certs.map((c) => [c.label, name(c.holderId), cls(c.classId), c.shares]),
      ['text', 'text', 'text', 'whole']),
  ];
}

/**
 * @param {CompanyData} data
 * @param {string} kind
 * @param {{ today: string, withRecords?: boolean }} options
 * @returns {SheetToWrite[]}
 */
export function templateSheets(data, kind, { today, withRecords = false }) {
  const spec = IMPORT_KINDS[kind];
  const lists = listsFor(data);
  const used = [...new Set(spec.columns.map((c) => LIST_OF[c.key]).filter((n) => n && lists[n].length))];
  const reference = (/** @type {string} */ name) => {
    const at = letter(used.indexOf(name));
    return `Lists!$${at}$2:$${at}$${lists[name].length + 1}`;
  };
  const longest = Math.max(0, ...used.map((n) => lists[n].length));
  return [
    {
      name: 'Import',
      columns: spec.columns.map((c) => ({
        header: c.header, type: c.type, width: 22,
        ...(used.includes(LIST_OF[c.key]) ? { list: reference(LIST_OF[c.key]) } : {}),
      })),
      rows: [],
    },
    plain('Help', ['Column', 'Needed', 'What to write'],
      spec.columns.map((c) => [c.header, c.required ? 'yes' : '', c.help])),
    ...(used.length ? [plain('Lists', used, Array.from({ length: longest },
      (_, row) => used.map((n) => lists[n][row] ?? '')))] : []),
    ...(withRecords ? currentSheets(data, today) : []),
  ];
}
