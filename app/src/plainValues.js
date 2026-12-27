// @ts-check
// Ids, dates, amounts and fixed choices are written by the app, never typed as text, so none of them holds the
// characters web pages are made of. The save check and file imports use this; pages escape what they print as well.
// Text people type (names, notes, labels, the value of a report filter) may hold anything and is not looked at.

/** What does not belong in such a value. */
const MARKUP = /[<>"'`]/;
const KEY_MARKUP = /[<>"`]/;
const MAX_DEPTH = 60;

const CHOICES = `type kind status awardType awardTypes optionType accel acceleration settleIn method terminationReason
  antiDilution currency granularity`;
const DAYS = 'date recorded incorporated due maturity through';
const NUMBERS = `accelPct amount authorized before cap charterAuthorized cliff cliffMonths conversionRatio cost
  daysLeft denominator discount doubleTriggerWindowMonths early every fmv issuePrice level liqPref majorInvestorMin
  maxPct maxShares minPct months numberedFrom numerator original par participating participationCap pct
  perHolderLimit preWindowMonths price pricePerShare pricePerUnit rate ratio seniority shares strike
  units volatility withheldShares years`;
const PLAIN = new Set(`${CHOICES} ${DAYS} ${NUMBERS}`.split(/\s+/));

const isPlainField = (/** @type {string} */ name) => (
  name === 'id' || PLAIN.has(name) || /[a-z](On|At|Date|Start|End|Until)$/.test(name)
  || (/[a-z]Ids?$/.test(name) && name !== 'employeeId'));

/** Whether an id can be used as it is; importers give anything else an id of their own. */
export const isPlainId = (/** @type {unknown} */ id) => typeof id === 'string' && /^[\w.:-]{1,80}$/.test(id);

/**
 * @param {unknown} data
 * @returns {Map<string, string>} each value that is not plain -> the name of its field
 */
function find(data) {
  const found = new Map();
  /** @type {(value: unknown, field: string, depth: number) => void} */
  const walk = (value, field, depth) => {
    if (typeof value === 'string') {
      if (MARKUP.test(value) && isPlainField(field)) found.set(`${field}=${value}`, field);
    } else if (value !== null && typeof value === 'object') {
      if (depth > MAX_DEPTH) {
        found.set('too deep', 'the file');
      } else if (Array.isArray(value)) {
        for (const item of value) walk(item, field, depth + 1);
      } else {
        for (const [key, item] of Object.entries(value)) {
          // the names in `extra` are typed by people
          if (field !== 'extra' && KEY_MARKUP.test(key)) found.set(`key ${key}`, field || 'the file');
          walk(item, field === 'extra' ? '' : key, depth + 1);
        }
      }
    }
  };
  walk(data, '', 0);
  return found;
}

/**
 * The fields whose id, date, amount or choice holds markup. Values the saved data already has are left alone, so an
 * old company can still be saved.
 * @param {unknown} previous what is stored now, or null
 * @param {unknown} next
 * @returns {string[]} field names, each once
 */
export function markedFields(previous, next) {
  const found = find(next);
  if (!found.size) return [];
  const before = find(previous);
  return [...new Set([...found].filter(([value]) => !before.has(value)).map(([, field]) => field))];
}
