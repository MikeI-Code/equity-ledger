// @ts-check
// The rules of exercising and cashing out that the admin app, the portal server and the tests share: what an award
// allows, the company's settings, deadlines and the labelled tax estimate. It does not import model.js; the caller
// passes awards and values it has already worked out.
import { multiplyMoney } from './money.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ label: string, rate: number }} TaxRate */
/**
 * @typedef {object} CashOutWindow
 * @property {string} opensOn
 * @property {string} closesOn
 * @property {number} pricePerShare
 * @property {string[]} types award types that may be cashed out
 * @property {boolean} inServiceOnly
 */
/**
 * @typedef {object} ExerciseSettings
 * @property {string} instructions how to pay the company
 * @property {string} instructionsUpdatedOn
 * @property {string} instructionsUpdatedBy
 * @property {number} payDays days to pay after approval
 * @property {boolean} netAllowed holders may ask for a net exercise
 * @property {boolean} netToPool withheld shares return to the plan
 * @property {TaxRate[]} taxRates withholding rates for the estimate, as fractions
 * @property {CashOutWindow | null} cashOut
 */

export const DEFAULT_PAY_DAYS = 30;
/** Award types a holder can ask to exercise. */
export const EXERCISE_TYPES = ['ISO', 'NSO', 'WARRANT'];
/** Award types whose vested units can be paid out. */
export const CASH_OUT_TYPES = ['ISO', 'NSO', 'WARRANT', 'RSU', 'PHANTOM'];
/** Request states that still hold units. */
export const OPEN_STATES = ['pending', 'approved', 'awaiting_payment', 'payment_reported'];

/**
 * The company's settings with everything filled in. Older company files have none.
 * @param {Row | null | undefined} data
 * @returns {ExerciseSettings}
 */
export function exerciseSettings(data) {
  const s = data?.exerciseSettings || {};
  const days = Number(s.payDays);
  return {
    instructions: String(s.instructions || ''),
    instructionsUpdatedOn: String(s.instructionsUpdatedOn || ''),
    instructionsUpdatedBy: String(s.instructionsUpdatedBy || ''),
    payDays: Number.isInteger(days) && days > 0 && days <= 365 ? days : DEFAULT_PAY_DAYS,
    netAllowed: !!s.netAllowed,
    netToPool: !!s.netToPool,
    taxRates: (Array.isArray(s.taxRates) ? s.taxRates : [])
      .filter((/** @type {Row} */ r) => Number(r.rate) > 0 && Number(r.rate) < 1)
      .map((/** @type {Row} */ r) => ({ label: String(r.label), rate: Number(r.rate) })),
    cashOut: s.cashOut && Number(s.cashOut.pricePerShare) > 0 ? {
      opensOn: String(s.cashOut.opensOn || ''), closesOn: String(s.cashOut.closesOn || ''),
      pricePerShare: Number(s.cashOut.pricePerShare),
      types: (s.cashOut.types || []).filter((/** @type {string} */ t) => CASH_OUT_TYPES.includes(t)),
      inServiceOnly: !!s.cashOut.inServiceOnly,
    } : null,
  };
}

/** Whether an award may be exercised before it vests. */
export function earlyRule(/** @type {Row} */ g, /** @type {Row | undefined} */ plan) {
  return ['ISO', 'NSO'].includes(g.awardType) && !g.conditions?.length && !g.terminatedOn
    && !!(g.allowEarlyExercise ?? plan?.allowEarlyExercise);
}

/**
 * @param {string} date
 * @param {number} days
 * @returns {string}
 */
export function addDays(date, days) {
  const at = new Date(date + 'T00:00:00Z');
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The 83(b) election has to reach the IRS within 30 days of the exercise. */
export const election83bDue = (/** @type {string} */ exercisedOn) => addDays(exercisedOn, 30);

/**
 * The last day a payment may be made: the company's number of days, but never past the day the award closes.
 * @param {string} today
 * @param {number} days
 * @param {...(string | undefined)} closing window and expiry dates of the award
 * @returns {string}
 */
export function paymentDeadline(today, days, ...closing) {
  return [addDays(today, days), ...closing.filter(Boolean).map(String)].sort()[0];
}

/**
 * Units of an award already spoken for by requests that are not finished.
 * @param {Row[]} requests the holder's requests
 * @param {string} grantId
 * @returns {number}
 */
export const unitsHeld = (requests, grantId) => requests
  .filter((r) => r.grantId === grantId && OPEN_STATES.includes(r.status) && r.kind !== 'offer')
  // a request approved the old way is already in the ledger
  .filter((r) => r.tracked || r.status === 'pending')
  .reduce((sum, r) => sum + r.shares, 0);

/**
 * What one cashed-out unit pays: the settlement price, less the exercise price where the award has one.
 * @param {Row} g
 * @param {number} pricePerShare
 * @returns {number}
 */
export function payoutPerUnit(g, pricePerShare) {
  const strike = ['RSU', 'PHANTOM'].includes(g.awardType) ? 0 : Number(g.strike) || 0;
  return Math.max(0, Math.round((pricePerShare - strike) * 1e6) / 1e6);
}

/**
 * Why an award cannot be cashed out today, or ''.
 * @param {Row} g
 * @param {ExerciseSettings} settings
 * @param {string} today
 * @returns {string}
 */
export function cashOutBar(g, settings, today) {
  const window = settings.cashOut;
  if (!window) return 'The company has no cash-out open.';
  if (today < window.opensOn || today > window.closesOn) {
    return `Cash-outs can be asked for from ${window.opensOn} to ${window.closesOn}.`;
  }
  if (!window.types.includes(g.awardType)) return 'This kind of award is not part of the cash-out.';
  if (window.inServiceOnly && g.terminatedOn) return 'The cash-out is for people still in service.';
  if (g.expired || !['', undefined, 'accepted'].includes(g.offerStatus)) return 'This award is not open.';
  return payoutPerUnit(g, window.pricePerShare) > 0 ? ''
    : 'The settlement price is not above the price of this award.';
}

/**
 * An estimate of the tax on an exercise. It is for planning only. Only an NSO gain is ordinary income at exercise; an
 * ISO gain may count for the alternative minimum tax (AMT).
 * @param {{ type: string, units: number, strike: number, fmv: number, rates: TaxRate[] }} exercise fmv is 0 when
 *   there is no current value
 * @returns {Row} kind 'nso', 'iso' or 'none'
 */
export function taxEstimate({ type, units, strike, fmv, rates }) {
  if (!['ISO', 'NSO'].includes(type)) return { kind: 'none' };
  const kind = type.toLowerCase();
  if (!(fmv > 0)) return { kind, gain: null };
  const gain = multiplyMoney(units, Math.max(0, Math.round((fmv - strike) * 1e6) / 1e6));
  if (kind === 'iso') return { kind, gain, fmv };
  const lines = rates.map((r) => ({ label: r.label, rate: r.rate, amount: multiplyMoney(gain, r.rate) }));
  const withholding = Math.round(lines.reduce((sum, line) => sum + line.amount, 0) * 100) / 100;
  return { kind, gain, fmv, lines, withholding: lines.length ? withholding : null };
}
