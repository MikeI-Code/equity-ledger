// @ts-check
// What a checked file would do: the exact records it adds, and the totals and holdings before and after. The figures
// come from the same replay as the ownership table.
import { deriveState, capTable } from './model.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./sheetImport.js').Plan} Plan */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ label: string, before: number, after: number }} Change */

/** Bookkeeping every record carries; the date and the kind have columns of their own. */
const HIDDEN = new Set(['id', 'type', 'date', 'recorded', 'by', 'importKey', 'departureId']);
const FIELDS = /** @type {Record<string, string>} */ ({
  holderId: 'stakeholder', toHolderId: 'to', classId: 'share class', poolId: 'plan', grantId: 'grant',
  certId: 'certificate', shares: 'shares', price: 'price per share', strike: 'exercise price',
  awardType: 'award type', label: 'grant ID', vestStart: 'vesting from', months: 'vesting months',
  cliffMonths: 'cliff months', every: 'vests every (months)', expiresOn: 'expires', fmv: 'value per share',
  fmvOverride: 'price reason', exercisableUntil: 'last day to exercise', reason: 'reason', note: 'note',
});

/** The company as it would be after the file is added. */
const after = (/** @type {CompanyData} */ data, /** @type {Plan} */ plan) => /** @type {CompanyData} */ ({
  ...data,
  stakeholders: [...data.stakeholders, .../** @type {any[]} */ (plan.people)],
  ledger: [...data.ledger, .../** @type {any[]} */ (plan.entries)],
});

/** Names for the ids an entry holds. */
function namesIn(/** @type {CompanyData} */ data) {
  const state = deriveState(data, '9999-12-31');
  const map = (/** @type {Row[]} */ records, /** @type {string} */ key) => new Map(records.map((r) => [r.id, r[key]]));
  const holders = map(data.stakeholders, 'name');
  return /** @type {Record<string, Map<string, string>>} */ ({
    holderId: holders, toHolderId: holders, classId: map(data.classes, 'name'), poolId: map(data.pools, 'name'),
    grantId: map(state.grants, 'label'), certId: map(state.allCerts, 'label'),
  });
}

/** One field of an entry in words. */
function words(/** @type {Record<string, Map<string, string>>} */ names, /** @type {string} */ field,
  /** @type {unknown} */ value) {
  const shown = field === 'fmvOverride' ? /** @type {Row} */ (value).reason
    : names[field]?.get(String(value)) ?? String(value);
  return `${FIELDS[field] || field}: ${shown}`;
}

/**
 * Each ledger entry and new person, as [row, date, what, details].
 * @param {CompanyData} data
 * @param {Plan} plan
 * @returns {string[][]}
 */
export function recordLines(data, plan) {
  const names = namesIn(after(data, plan));
  const people = plan.people.map((p, i) => [String(plan.personLines[i]), '', 'new stakeholder',
    Object.entries(p).filter(([k, v]) => !HIDDEN.has(k) && v !== '').map(([k, v]) => `${k}: ${v}`).join(', ')]);
  const entries = plan.entries.map((e, i) => [String(plan.lines[i]), e.date, e.type.replace(/_/g, ' '),
    Object.entries(e).filter(([k, v]) => !HIDDEN.has(k) && v !== '' && v !== undefined)
      .map(([k, v]) => words(names, k, v)).join(', ')]);
  return [...people, ...entries].sort((a, b) => Number(a[0]) - Number(b[0]));
}

const totalsOf = (/** @type {ReturnType<typeof capTable>} */ table) => /** @type {[string, number][]} */ ([
  ['Shares issued', table.outstanding],
  ['Options and awards outstanding', table.optionsOut],
  ['Available in plans', table.poolAvailable],
  ['Fully diluted', table.fullyDiluted],
]);

/**
 * The effect on the totals and on each holder's fully diluted shares, on the latest of today and the entry dates.
 * @param {CompanyData} data
 * @param {Plan} plan
 * @param {string} today
 * @returns {{ date: string, totals: Change[], holders: Change[] }}
 */
export function importEffect(data, plan, today) {
  const date = plan.entries.reduce((latest, e) => (e.date > latest ? e.date : latest), today);
  const next = after(data, plan);
  const before = capTable(data, deriveState(data, date));
  const later = capTable(next, deriveState(next, date));
  const then = totalsOf(later);
  const totals = totalsOf(before).map(([label, value], i) => ({ label, before: value, after: then[i][1] }));
  const held = new Map(before.rows.map((r) => [r.holderId, r.fd]));
  const holds = new Map(later.rows.map((r) => [r.holderId, r.fd]));
  const holders = [...new Set([...held.keys(), ...holds.keys()])]
    .map((id) => ({
      label: next.stakeholders.find((s) => s.id === id)?.name || '',
      before: held.get(id) || 0,
      after: holds.get(id) || 0,
    }))
    .filter((c) => c.before !== c.after);
  return { date, totals, holders };
}
