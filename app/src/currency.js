// @ts-check
// A company keeps its figures in one reporting currency. A transaction agreed in another currency also keeps what
// was agreed: `fx` on the entry holds the currency, the original price or amount and the rate used, and the entry's
// own price or amount is that converted. A rate is always reporting units for one unit of the original currency. The
// rate is copied into the entry, so changing the rate list never changes what was recorded.
// This module must not import model.js: the ledger check imports it.
import { roundCents, roundPrice } from './money.js';
import { isDay } from './ledgerRules.js';

/** @typedef {Record<string, any>} Row */

export const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'SGD', 'INR'];

const PREFIXES = /** @type {Record<string, string>} */ ({
  USD: '$', CAD: 'CA$', GBP: '£', EUR: '€', SGD: 'S$', INR: '₹',
});

/** The money field of each kind of entry that may have been agreed in another currency. */
export const FX_FIELDS = /** @type {Record<string, string>} */ ({
  issue: 'price', repurchase: 'price', safe: 'amount',
});

/** @returns {string} the company's reporting currency */
export const reportingCurrency = (/** @type {Row | null | undefined} */ data) => data?.company?.currency || 'USD';

/** What is written before an amount in a currency. */
export const prefixOf = (/** @type {string} */ code) => {
  if (Object.hasOwn(PREFIXES, code)) return PREFIXES[code];
  return /^[A-Z]{3}$/.test(code) ? code + ' ' : '? ';
};

let shown = '$';

/**
 * The currency screens and documents write amounts in: set from the open company before anything is drawn.
 * @param {string | undefined} code
 */
export function setDisplayCurrency(code) {
  shown = prefixOf(code || 'USD');
}

export const displayPrefix = () => shown;

/**
 * Runs something that writes amounts in one company's currency, then puts the display back. For a server, which
 * serves several companies from one process; the work must not wait for anything.
 * @template T
 * @param {string} code
 * @param {() => T} work
 * @returns {T}
 */
export function inCurrency(code, work) {
  const before = shown;
  shown = prefixOf(code);
  try {
    return work();
  } finally {
    shown = before;
  }
}

/**
 * An original price or amount in the reporting currency.
 * @param {string} type entry type
 * @param {number} original
 * @param {number} rate
 * @returns {number}
 */
export const converted = (type, original, rate) => (
  FX_FIELDS[type] === 'amount' ? roundCents(original * rate) : roundPrice(original * rate)
);

const positive = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * What is wrong with the currency record of an entry, or ''.
 * @param {Row} entry
 * @returns {string}
 */
export function fxProblem(entry) {
  const { fx } = entry;
  if (fx === undefined || fx === null) return '';
  const field = Object.hasOwn(FX_FIELDS, entry.type) ? FX_FIELDS[entry.type] : '';
  if (!field) return 'this kind of entry cannot keep another currency.';
  if (typeof fx !== 'object' || !CURRENCIES.includes(fx.currency) || !positive(fx.original) || !positive(fx.rate)
    || !isDay(fx.rateDate)) {
    return 'the currency record needs a currency, the original figure, a rate and the date of the rate.';
  }
  return entry[field] === converted(entry.type, fx.original, fx.rate) ? ''
    : `the ${field} does not match the original figure and the rate. Void it and record it again.`;
}

const withFx = (/** @type {Row} */ data) => (data?.ledger || [])
  .flatMap((/** @type {Row} */ e) => [e, e.entry]).filter((/** @type {Row} */ e) => e?.fx);

/**
 * Rules about the whole company: the reporting currency stays put once conversions into it are recorded, and a
 * converted entry is not in the reporting currency itself.
 * @param {Row} previous
 * @param {Row} next
 * @returns {{code: string, message: string, entryId: string}[]}
 */
export function currencyProblems(previous, next) {
  const now = reportingCurrency(next);
  const problem = (/** @type {string} */ code, /** @type {string} */ message, entryId = '') => (
    [{ code, message, entryId }]
  );
  if (now !== reportingCurrency(previous) && withFx(previous).length) {
    return problem('currency_locked', 'The reporting currency cannot change: recorded transactions were converted '
      + 'into it.');
  }
  const saved = previous.ledger?.length || 0;
  const same = withFx({ ledger: (next.ledger || []).slice(saved) })
    .find((/** @type {Row} */ e) => e.fx.currency === now);
  return same ? problem('bad_value', 'A transaction in the reporting currency needs no rate.', same.id) : [];
}

/**
 * The latest rate recorded for a currency on or before a day.
 * @param {Row} data
 * @param {string} currency
 * @param {string} date
 * @returns {Row | null}
 */
export function rateOn(data, currency, date) {
  const usable = (data.fxRates || []).filter((/** @type {Row} */ r) => r.currency === currency && r.date <= date);
  return usable.sort((/** @type {Row} */ a, /** @type {Row} */ b) => a.date.localeCompare(b.date)).at(-1) || null;
}
