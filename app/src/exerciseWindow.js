// @ts-check
// How long vested options can still be exercised after service ends. The last day of the window is allowed; the day
// after, what is left lapses. Restricted stock units and warrants are not affected.
// Order: the departure's own 'exercisableUntil', the grant's window for the reason, the plan's, then 90 days.
// This module imports nothing, so model.js and the portal server can both use it.

/** @typedef {import('./types.js').Day} Day */
/** @typedef {import('./types.js').ExerciseWindow} ExerciseWindow */

export const DEFAULT_WINDOW_DAYS = 90;
/** Award types that are exercised, and so have a window. */
const WINDOWED = ['ISO', 'NSO', 'SAR'];
/** Why service can end, as TERMINATION_REASONS in model.js names them. */
export const LEAVING_REASONS = [
  'without_cause', 'good_reason', 'for_cause', 'resignation', 'death', 'disability', 'other',
];
const KEYS = ['default', ...LEAVING_REASONS];
/** A hundred years: anything longer is a typing mistake, and would leave the range of dates. */
const MAX_DAYS = 36600;

const isDays = (/** @type {unknown} */ v) => v === null || (Number.isSafeInteger(v) && Number(v) >= 0
  && Number(v) <= MAX_DAYS);

/**
 * Whether a value can be kept as the exercise window of a grant or plan.
 * @param {unknown} value
 * @returns {boolean}
 */
export const isWindow = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.entries(value).every(([key, days]) => KEYS.includes(key) && isDays(days));

/**
 * @param {Day} date
 * @param {number} days
 * @returns {Day}
 */
function daysAfter(date, days) {
  const at = new Date(date + 'T00:00:00Z');
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * The length of the window in days; null runs until the award expires.
 * @param {(ExerciseWindow | undefined)[]} windows the grant's first, then the plan's
 * @param {string} reason why service ended
 * @returns {number | null}
 */
export function windowDays(windows, reason) {
  for (const window of windows) {
    for (const key of /** @type {(keyof ExerciseWindow)[]} */ ([reason, 'default'])) {
      const days = window?.[key];
      if (days !== undefined && isDays(days)) return days;
    }
  }
  return DEFAULT_WINDOW_DAYS;
}

/**
 * The last day a departed holder can exercise, never past the award's expiry.
 * @param {{ awardType?: string, expiresOn?: Day, exerciseWindow?: ExerciseWindow }} grant
 * @param {{ exerciseWindow?: ExerciseWindow } | undefined} pool
 * @param {{ date: Day, reason?: string, exercisableUntil?: Day }} exit the departure
 * @returns {Day} '' when the award has no window: it is not affected, or runs for as long as the award does
 */
export function closingDate(grant, pool, exit) {
  if (!WINDOWED.includes(String(grant.awardType))) return '';
  const days = windowDays([grant.exerciseWindow, pool?.exerciseWindow], exit.reason || 'other');
  const close = exit.exercisableUntil || (days === null ? '' : daysAfter(exit.date, days));
  const expires = grant.expiresOn || '';
  return close && expires && expires < close ? expires : close;
}

/**
 * How many vested, unexercised units have lapsed by a date. Units that only vested after the departure (a sale of the
 * company accelerating them) get a window of their own, counted from the day they vested.
 * @param {object} at
 * @param {Day} at.date the day asked about
 * @param {Day} at.closesOn the window counted from the departure
 * @param {Day} at.laterClosesOn the window of units that vested after it, or ''
 * @param {number} at.unexercised vested units not yet exercised or given up on that day
 * @param {number} at.later how many of the vested units vested after the departure
 * @returns {number}
 */
export function lapsedUnits({ date, closesOn, laterClosesOn, unexercised, later }) {
  if (!closesOn || date <= closesOn) return 0;
  const stillOpen = laterClosesOn && date <= laterClosesOn ? Math.min(unexercised, later) : 0;
  return Math.max(0, unexercised - stillOpen);
}

/**
 * Whether a closing date has passed by the clock of the machine asking.
 * @param {Day | undefined} closesOn
 * @param {number} [now]
 * @returns {boolean}
 */
export function windowShut(closesOn, now = Date.now()) {
  if (!closesOn) return false;
  const d = new Date(now);
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` > closesOn;
}
