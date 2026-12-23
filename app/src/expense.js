// @ts-check
// What the expense estimate values, and which awards it cannot value. The method itself is sbcExpense in model.js.
import { isRefused } from './awardEvents.js';

/** @typedef {Record<string, any>} Row */

/**
 * The awards to expense, in the order granted: options, units and warrants, restricted stock awards (from the record
 * of the award, not its certificates) and phantom units, which are only listed. Refused offers cost nothing.
 * @param {Row} state derived state
 * @returns {Row[]}
 */
export function expensedAwards(state) {
  const stock = state.rsaAwards.map((/** @type {Row} */ a) => ({
    ...a, awardType: 'RSA', ...a.restricted, shares: a.shares, terminatedOn: a.terminatedOn,
  }));
  return [...state.grants, ...state.phantoms, ...stock].filter((g) => !isRefused(g, state.asOf));
}

/**
 * Why an award cannot be valued, or ''. Options and stock units need a value per share on the grant date; phantom
 * units are a cash liability that this estimate does not measure.
 * @param {string} type award type
 * @param {{ value: number } | null} fmv the value in force on the grant date
 * @returns {'' | 'no_value' | 'cash_settled'}
 */
export function unvalued(type, fmv) {
  if (type === 'PHANTOM') return 'cash_settled';
  return type !== 'WARRANT' && !(fmv && fmv.value > 0) ? 'no_value' : '';
}

/** Units cancelled because a performance result was not met, unless the condition was a market one. */
export function reversedUnits(/** @type {Row} */ g) {
  return (g.conditions || []).filter((/** @type {Row} */ c) => c.kind !== 'market' && g.outcomes?.[c.id])
    .map((/** @type {Row} */ c) => {
      const covered = c.units ?? Math.floor((g.shares * c.pct) / 100);
      return { date: g.outcomes[c.id].date, units: Math.max(0, covered - g.outcomes[c.id].units) };
    })
    .filter((/** @type {{ units: number }} */ r) => r.units > 0)
    .sort((/** @type {{ date: string }} */ a, /** @type {{ date: string }} */ b) => a.date.localeCompare(b.date));
}
