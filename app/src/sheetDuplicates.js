// @ts-check
// Once only. A file leaves its key on everything it adds, so that the same file cannot be added twice, and a row that
// looks like something already recorded is pointed out before anything is added.
import { effectiveLedger } from './corrections.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {Record<string, any>} Row */

/** Two independent 32-bit FNV-1a runs. It tells files apart; it protects nothing. */
function digest(/** @type {string} */ text) {
  return [0x811c9dc5, 0x01000193].map((seed) => {
    let hash = seed;
    for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, '0');
  }).join('');
}

/**
 * The key of a file's content: the same for CSV and Excel, and whatever order the rows and columns are in.
 * @param {string} kind
 * @param {Row[]} rows each row's values by column key, as parsed
 * @returns {string}
 */
export function importKey(kind, rows) {
  const lines = rows.map((row) => JSON.stringify(Object.keys(row).filter((k) => row[k] !== undefined).sort()
    .map((k) => [k, typeof row[k] === 'string' ? row[k].toLowerCase() : row[k]]))).sort();
  return `${kind}-${lines.length}-${digest(lines.join('\n'))}`;
}

/**
 * What an earlier import of the same content added and is still on record. Voided entries do not count, so that a
 * file taken back by corrections can be added again.
 * @param {CompanyData} data
 * @param {string} key
 * @returns {Row[]}
 */
export function importedBefore(data, key) {
  return [.../** @type {Row[]} */ (data.stakeholders), .../** @type {Row[]} */ (effectiveLedger(data))]
    .filter((record) => record.importKey === key);
}

/**
 * Takes back what an import added. Only for records the server has not accepted: saved entries are never removed.
 * @param {CompanyData} data changed in place
 * @param {string} key
 * @returns {number} how many records were taken back
 */
export function withdrawImport(data, key) {
  const before = data.ledger.length + data.stakeholders.length;
  const kept = (/** @type {Row} */ record) => record.importKey !== key;
  data.ledger = /** @type {any} */ (/** @type {Row[]} */ (data.ledger).filter(kept));
  data.stakeholders = /** @type {any} */ (/** @type {Row[]} */ (data.stakeholders).filter(kept));
  return before - data.ledger.length - data.stakeholders.length;
}

/** The fields that make two entries of a type look like one event. A departure cannot be recorded twice anyway. */
const ALIKE = /** @type {Record<string, string[]>} */ ({
  issue: ['holderId', 'classId', 'shares', 'date', 'price'],
  grant: ['holderId', 'awardType', 'shares', 'date', 'strike'],
  exercise: ['grantId', 'shares', 'date'],
  transfer: ['certId', 'toHolderId', 'shares', 'date'],
});

const likeness = (/** @type {Row} */ e) => (ALIKE[e.type]
  ? JSON.stringify([e.type, ...ALIKE[e.type].map((field) => e[field] ?? '')]) : '');

/**
 * Rows that look like an entry on record or like a row higher up. Not errors: two alike events can both be real.
 * @param {CompanyData} data the company before the import
 * @param {{ line: number, entry: Row }[]} added
 * @returns {{ row: number, message: string }[]}
 */
export function similarRows(data, added) {
  const recorded = new Set(/** @type {Row[]} */ (effectiveLedger(data)).map(likeness).filter(Boolean));
  /** @type {Map<string, number>} */
  const seen = new Map();
  /** @type {{ row: number, message: string }[]} */
  const found = [];
  for (const { line, entry } of [...added].sort((a, b) => a.line - b.line)) {
    const key = likeness(entry);
    if (!key) continue;
    if (recorded.has(key)) found.push({ row: line, message: `An identical ${entry.type} is already on record.` });
    else if (seen.has(key)) found.push({ row: line, message: `Looks the same as row ${seen.get(key)}.` });
    else seen.set(key, line);
  }
  return found;
}
