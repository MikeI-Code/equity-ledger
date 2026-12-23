// @ts-check
// Fair value for the expense reports: the assumptions of one award and what one unit was worth under them.
// Percentages are stored as percentages (60 is 60%). The quick estimate (sbcExpense in model.js) does not use this.
import { blackScholesCall, monthsBetween } from './model.js';

/** @typedef {import('./types.js').ExpenseAssumption} Assumption */
/** @typedef {Record<string, any>} Row */

/** How a value per unit is arrived at. */
export const VALUE_METHODS = /** @type {const} */ ({
  black_scholes: 'Black-Scholes', intrinsic: 'Value less price (intrinsic)', entered: 'Entered from another model',
});

/**
 * Black-Scholes value of a call on a share paying a continuous dividend yield, all rates as fractions.
 * A yield lowers the share price by e^(-qT), which leaves the standard formula to do the rest.
 * @param {{ price: number, strike: number, term: number, rate: number, volatility: number, yield: number }} of
 * @returns {number}
 */
export function callValue(of) {
  const share = of.price * Math.exp(-of.yield * of.term);
  return of.strike > 0 ? blackScholesCall(share, of.strike, of.term, of.rate, of.volatility) : share;
}

/** Years between two dates, counted in calendar months so that whole years come out whole. */
export function yearsBetween(/** @type {string} */ from, /** @type {string} */ to) {
  if (to <= from) return 0;
  return Math.max(0, monthsBetween(from, to)) / 12;
}

/**
 * The simplified expected term: the average of the weighted-average time to vest and the contractual life, both
 * from the grant date. Stock units have no exercise, so theirs is the time to vest alone.
 * @param {{ type?: string, date: string, expires: string, tranches: { date: string, units: number }[] }} award
 * @returns {number} years
 */
export function simplifiedTerm(award) {
  const units = award.tranches.reduce((sum, t) => sum + t.units, 0);
  const vesting = units
    ? award.tranches.reduce((sum, t) => sum + t.units * yearsBetween(award.date, t.date), 0) / units : 0;
  if (award.type === 'RSU') return vesting;
  return (vesting + yearsBetween(award.date, award.expires)) / 2;
}

/**
 * The assumptions an award starts from until someone stores and reviews their own.
 * @param {Row} award
 * @param {Row} report the report's default rates
 * @param {{ value: number, date: string, type?: string, source?: string } | null} fmv value in force at grant
 * @returns {Assumption}
 */
export function defaultAssumption(award, report, fmv) {
  const source = fmv
    ? `Value of ${fmv.date} (${[fmv.type, fmv.source].filter(Boolean).join(', ') || 'recorded value'})` : '';
  return {
    method: award.type === 'RSU' || award.type === 'RSA' ? 'intrinsic' : 'black_scholes',
    price: fmv ? fmv.value : null,
    volatility: report.volatility, riskFree: report.riskFree, dividendYield: report.dividendYield,
    term: Math.round(simplifiedTerm(/** @type {any} */ (award)) * 10000) / 10000,
    source, reviewed: false,
  };
}

/**
 * The value of one unit on the grant date, in the shares of that day, or null when it cannot be worked out.
 * @param {Row} award
 * @param {Assumption} a
 * @returns {number | null}
 */
export function unitValue(award, a) {
  if (a.method === 'entered') return Number(a.fairValue) >= 0 && a.fairValue != null ? Number(a.fairValue) : null;
  const price = Number(a.price);
  if (a.price == null || !(price > 0)) return null;
  // stock units and restricted stock are the share itself, less any price paid and dividends not received
  if (award.type === 'RSU') return price * Math.exp((-(a.dividendYield || 0) / 100) * Number(a.term || 0));
  if (award.type === 'RSA' || a.method === 'intrinsic') return Math.max(0, price - award.strike);
  return callValue({
    price, strike: award.strike, term: Number(a.term), rate: Number(a.riskFree) / 100,
    volatility: Number(a.volatility) / 100, yield: Number(a.dividendYield || 0) / 100,
  });
}
