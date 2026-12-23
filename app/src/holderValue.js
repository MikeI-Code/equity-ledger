// @ts-check
// What a holding would be worth at a price per common share chosen by the reader. An illustration, not a valuation.
// Runs in the holder's browser, so it imports only the money rules. It rounds as equityStatement() in model.js does:
// each award's outstanding units times (price less exercise price), to the cent, then added up. The unvested part is
// what is left after the vested part, so the two always add up to the statement's figure.

import { multiplyMoney, roundTo, sumMoney } from './money.js';

/**
 * @typedef {{ id: string, label: string, type: string, strike: number, vested: number, unvested: number }} ValueAward
 * `vested` is what could be exercised or settled now; the two add up to the units outstanding.
 *
 * @typedef {{ vested: number, unvested: number }} ShareUnits shares owned, counted as common
 *
 * @typedef {{ min: number, max: number, start: number, shares: ShareUnits, awards: ValueAward[],
 *   phantoms: ValueAward[] }} ValueView what the holder page needs to draw the slider
 *
 * @typedef {{ units: number, value: number, cost: number, gain: number }} Amounts
 * `gain` is what an award is worth over its exercise price. Shares already owned have none: what was paid for them
 * is not taken into account, so their worth is a value and not a gain.
 * @typedef {{ vested: Amounts, unvested: Amounts, total: Amounts }} Split
 */

/** Awards that pay only the rise above their price, so the holder pays nothing for them. */
export const NOTHING_TO_PAY = ['SAR', 'PHANTOM'];

/**
 * @param {Amounts} total
 * @param {Amounts} vested
 * @returns {Split} the two parts and the total; the unvested part is the remainder
 */
function split(total, vested) {
  const rest = (/** @type {keyof Amounts} */ key) => sumMoney([total[key], -vested[key]]);
  return { vested, unvested: { units: total.units - vested.units, value: rest('value'), cost: rest('cost'),
    gain: rest('gain') }, total };
}

/**
 * @param {ValueAward} award
 * @param {number} price
 * @returns {Split}
 */
export function awardAtPrice(award, price) {
  const spread = roundTo(Math.max(0, price - award.strike), 10);
  const at = (/** @type {number} */ units) => ({
    units,
    value: multiplyMoney(units, price),
    cost: multiplyMoney(units, award.strike),
    gain: multiplyMoney(units, spread),
  });
  return split(at(award.vested + award.unvested), at(award.vested));
}

/**
 * @param {Split[]} parts
 * @param {keyof Split} side
 * @returns {Amounts}
 */
function addUp(parts, side) {
  return {
    units: parts.reduce((sum, part) => sum + part[side].units, 0),
    value: sumMoney(parts.map((part) => part[side].value)),
    cost: sumMoney(parts.map((part) => part[side].cost)),
    gain: sumMoney(parts.map((part) => part[side].gain)),
  };
}

/**
 * `net` is the statement's figure: the value of the shares plus what the awards are worth over their exercise price.
 * Phantom units are paid in cash and are not part of the totals, as on the statement.
 * @param {ValueView} view
 * @param {number} price per common share
 */
export function holdingAtPrice(view, price) {
  const worth = (/** @type {number} */ units) => {
    const value = multiplyMoney(units, price);
    return { units, value, cost: 0, gain: 0 };
  };
  const shares = split(worth(view.shares.vested + view.shares.unvested), worth(view.shares.vested));
  const awards = view.awards.map((award) => ({ award, ...awardAtPrice(award, price) }));
  const parts = [shares, ...awards];
  const net = (/** @type {keyof Split} */ side) => sumMoney([shares[side].value, ...awards.map((a) => a[side].gain)]);
  return {
    net: { vested: net('vested'), unvested: net('unvested'), total: net('total') },
    shares,
    awards,
    phantoms: view.phantoms.map((award) => ({ award, ...awardAtPrice(award, price) })),
    total: { vested: addUp(parts, 'vested'), unvested: addUp(parts, 'unvested'), total: addUp(parts, 'total') },
  };
}

/**
 * @param {unknown} range what an administrator saved on the company
 * @returns {{ min: number, max: number } | null} null when the value view is off or the range makes no sense
 */
export function valueRange(range) {
  const { min, max } = /** @type {{ min?: unknown, max?: unknown }} */ (range || {});
  const ok = typeof min === 'number' && typeof max === 'number' && min >= 0 && max > min && max <= 1e9;
  return ok ? { min, max } : null;
}
