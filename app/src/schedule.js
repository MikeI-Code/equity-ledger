// @ts-check
// When something that repeats last fell due. Dates are YYYY-MM-DD strings; the arithmetic is done in UTC so that
// it never depends on the server's time zone.

/**
 * @typedef {{ frequency: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly', weekday?: number,
 *   monthday?: number }} Repeat
 */

export const REPORT_FREQUENCIES = ['daily', 'weekly', 'monthly'];
export const STATEMENT_FREQUENCIES = ['monthly', 'quarterly', 'yearly'];

const DAY = 86400000;
const MONTHS_APART = { monthly: 1, quarterly: 3, yearly: 12 };
const iso = (/** @type {number} */ time) => new Date(time).toISOString().slice(0, 10);

/**
 * @param {string} from
 * @param {string} to
 * @returns {number} whole days from one date to another
 */
export function daysUntil(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY);
}

/** The chosen day of a month, or its last day when the month is shorter. `month` may run past December. */
function inMonth(/** @type {number} */ year, /** @type {number} */ month, /** @type {number} */ day) {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return iso(Date.UTC(year, month, Math.min(day, last)));
}

/**
 * The latest date on or before `today` on which the repeat falls. Quarters start in January, April, July and
 * October; a yearly repeat is in January.
 * @param {Repeat} repeat
 * @param {string} today
 * @returns {string}
 */
export function latestDue({ frequency, weekday = 1, monthday = 1 }, today) {
  if (frequency === 'daily') return today;
  const time = Date.parse(today);
  if (frequency === 'weekly') return iso(time - ((new Date(time).getUTCDay() - weekday + 7) % 7) * DAY);
  const apart = MONTHS_APART[frequency];
  const year = new Date(time).getUTCFullYear();
  const month = Math.floor(new Date(time).getUTCMonth() / apart) * apart;
  const now = inMonth(year, month, monthday);
  return now <= today ? now : inMonth(year, month - apart, monthday);
}
