// @ts-check
// The exercise window by leaving reason, as typed on the plan editor and the grant form. Each box takes a number of
// days, "expiry" to run until the award expires, or nothing to leave that reason to what comes next.
import { TERMINATION_REASONS } from './model.js';
import { isWindow } from './exerciseWindow.js';
import { input, text } from './formKit.js';

/** @typedef {import('./formKit.js').Values} Values */
/** @typedef {import('./types.js').ExerciseWindow} ExerciseWindow */

const REASONS = /** @type {[string, string][]} */ ([['default', 'Any other reason'],
  ...Object.entries(TERMINATION_REASONS).filter(([key]) => key !== 'other'), ['other', 'Reason "other"']]);

/** What a box shows for a stored number of days. */
export const windowText = (/** @type {number | null | undefined} */ days) => (
  days === undefined ? '' : String(days ?? 'expiry')
);

/**
 * The starting values of the boxes for a stored window.
 * @param {ExerciseWindow | undefined} window
 * @returns {Record<string, string>} by field name
 */
export const windowValues = (window) => Object.fromEntries(REASONS.map(([key]) => (
  [`window_${key}`, windowText(/** @type {any} */ (window)?.[key])]
)));

/**
 * @param {string} key the form
 * @param {ExerciseWindow | undefined} window shown until something is typed
 * @returns {string} HTML
 */
export function windowFields(key, window) {
  const initial = windowValues(window);
  const boxes = REASONS.map(([reason, label]) => input(key, `window_${reason}`, label, {
    value: initial[`window_${reason}`], attrs: 'inputmode="numeric" autocomplete="off"',
  })).join('');
  return `<fieldset style="grid-column:1/-1"><legend>Days to exercise options after leaving</legend>
    <p class="muted">A number of days, or "expiry" to keep them until the award expires. Blank: the plan's figure, then
    90 days. Restricted stock units and warrants are not affected.</p>${boxes}</fieldset>`;
}

/**
 * @param {Values} values
 * @returns {{ window?: ExerciseWindow, problem: string }} no window when every box is blank
 */
export function windowFrom(values) {
  /** @type {Record<string, number | null>} */
  const window = {};
  for (const [reason, label] of REASONS) {
    const typed = text(values, `window_${reason}`).toLowerCase();
    if (!typed) continue;
    if (typed !== 'expiry' && !/^\d+$/.test(typed)) {
      return { problem: `${label}: enter a whole number of days, "expiry", or leave it blank.` };
    }
    window[reason] = typed === 'expiry' ? null : Number(typed);
  }
  if (!Object.keys(window).length) return { problem: '' };
  return isWindow(window)
    ? { window: /** @type {ExerciseWindow} */ (window), problem: '' }
    : { problem: 'The exercise window is too long.' };
}
