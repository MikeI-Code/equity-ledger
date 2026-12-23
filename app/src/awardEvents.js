// @ts-check
// The later life of an award: offers and approval, performance conditions, net exercise, cash-outs and phantom units.
// model.js applies these while it replays the ledger. This module must not import model.js.

/** @typedef {Record<string, any>} Row */

/** Phantom units are paid in cash: never shares, never in fully diluted totals or a plan reserve. */
export const isPhantom = (/** @type {Row} */ g) => (
  String(g.awardType || g.optionType || '').toUpperCase() === 'PHANTOM'
);

/**
 * Where an offer stands on a date. No offer means the award counts as accepted ('' here). An offer is open through its
 * last day and has expired the day after.
 * @param {Row | undefined | null} offer
 * @param {string} date
 * @returns {'' | 'offered' | 'accepted' | 'declined' | 'expired'}
 */
export function offerStatus(offer, date) {
  if (!offer) return '';
  if (offer.status === 'offered' && offer.expiresOn && date > offer.expiresOn) return 'expired';
  return offer.status;
}

/** Whether the holder may act on the award: accepted, or never offered. */
export const isAccepted = (/** @type {Row} */ g, /** @type {string} */ date) => (
  ['', 'accepted'].includes(offerStatus(g.offer, date))
);
/** Whether the offer was turned down or ran out, which returns the units to the plan. */
export const isRefused = (/** @type {Row} */ g, /** @type {string} */ date) => (
  ['declined', 'expired'].includes(offerStatus(g.offer, date))
);

/**
 * The offer after an 'offer' entry, or null when the entry cannot take effect: a closed offer stays closed, and an
 * award that was accepted (or already used) cannot be offered again.
 * @param {Row} entry
 * @param {Row | undefined} g the award
 * @returns {Row | null}
 */
export function nextOffer(entry, g) {
  if (!g) return null;
  const now = offerStatus(g.offer, entry.date);
  const fresh = now === '' && entry.status === 'offered' && !g.exercised;
  if (now !== 'offered' && !fresh) return null;
  return {
    ...g.offer, status: entry.status,
    ...(entry.expiresOn ? { expiresOn: entry.expiresOn } : {}),
    ...(entry.envelopeId ? { envelopeId: entry.envelopeId } : {}),
    // an answer given in the portal is recorded later than it was given, and the 83(b) clock starts when it was
    ...(entry.status === 'accepted' ? { acceptedAt: entry.answeredAt || entry.recorded || entry.date } : {}),
    ...(entry.status === 'offered' ? {} : { decidedOn: entry.date }),
  };
}

/**
 * The approval an 'approval' entry records.
 * @param {Row} entry
 * @returns {Row}
 */
export const approvalFrom = (entry) => Object.fromEntries(
  ['consentId', 'approvedOn', 'ref'].filter((key) => entry[key]).map((key) => [key, entry[key]]),
);

// ---------- performance conditions ----------
/** How many units of an award one condition covers. */
export const conditionUnits = (/** @type {Row} */ condition, /** @type {number} */ shares) => (
  condition.units ?? Math.floor((shares * condition.pct) / 100)
);
/** The units of an award that vest on conditions instead of time. */
export const conditionalUnits = (/** @type {Row} */ g) => Math.min(g.shares, (g.conditions || [])
  .reduce((/** @type {number} */ sum, /** @type {Row} */ c) => sum + conditionUnits(c, g.shares), 0));

/** The part of an award that vests with time. Acceleration applies to this part only. */
export const timeOnly = (/** @type {Row} */ g) => ({
  ...g, shares: g.shares - conditionalUnits(g), conditions: undefined, outcomes: undefined,
  // the schedule kept from before a split has conditions of its own to take out
  ...(g.vestBasis ? {
    vestBasis: { ...g.vestBasis, conditions: undefined, shares: g.vestBasis.shares - conditionalUnits(g.vestBasis) },
  } : {}),
});

/**
 * The outcomes recorded by a date, with the units each one earned.
 * @param {Row} g
 * @param {string} asOf
 * @returns {{ date: string, units: number }[]} in date order
 */
export function earnedBy(g, asOf) {
  const list = /** @type {{ date: string, units: number }[]} */ (Object.values(g.outcomes || {}));
  return list.filter((o) => o.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
}

/** Units still waiting for a condition to be decided. */
export const undecidedUnits = (/** @type {Row} */ g) => (g.conditions || [])
  .filter((/** @type {Row} */ c) => !g.outcomes?.[c.id])
  .reduce((/** @type {number} */ sum, /** @type {Row} */ c) => sum + conditionUnits(c, g.shares), 0);

/** Whether a percentage is a result this condition allows: 0 (not met), or between its minimum and maximum. */
export function payoutAllowed(/** @type {Row} */ condition, /** @type {number} */ pct) {
  const low = condition.minPct ?? 0;
  const high = Math.min(100, condition.maxPct ?? 100);
  return pct === 0 || (pct >= low && pct <= high);
}

/**
 * Records the outcome of a condition. What was not earned is cancelled.
 * @param {Row} entry
 * @param {Row | undefined} g
 * @param {number} unvested units of the award that have not vested on that day
 * @returns {number | null} the units cancelled, or null when the outcome cannot be recorded
 */
export function applyOutcome(entry, g, unvested) {
  const condition = (g?.conditions || []).find((/** @type {Row} */ c) => c.id === entry.conditionId);
  if (!g || !condition || g.outcomes?.[condition.id] || !payoutAllowed(condition, entry.pct)) return null;
  if (g.terminatedOn && entry.date > g.terminatedOn) return null;
  const covered = conditionUnits(condition, g.shares);
  const earned = Math.min(Math.floor((covered * entry.pct) / 100), Math.max(0, unvested));
  const missed = Math.max(0, Math.min(covered - earned, unvested - earned));
  g.outcomes = { ...g.outcomes, [condition.id]: { date: entry.date, pct: entry.pct, units: earned } };
  g.performanceMissed += missed;
  g.cancelled += missed;
  return missed;
}

// ---------- rounding once after a split ----------
/**
 * Units carried through the steps of a vesting basis: each split is [numerator, denominator], and so is the part of a
 * certificate that was transferred, [transferred, held]. The part that stayed behind is marked and takes what the
 * transferred part did not, so that the two add up to the whole.
 * @param {number} units
 * @param {[number, number, boolean?][]} steps
 * @returns {number}
 */
export const carried = (units, steps) => steps.reduce((v, [n, d, rest]) => {
  const part = Math.floor((v * n) / d);
  return rest ? v - part : part;
}, units);

/**
 * How many units short the separately rounded time and condition figures are of rounding their sum once. Exercised
 * units are rounded once on the combined figure, so vested has to be too.
 * @param {Row} g an award that has been split
 * @param {number} timeUnsplit units vested with time, on the figures before any split
 * @param {number} separate units vested as the two figures rounded apart give them
 * @param {string} asOf outcomes recorded by this day count
 * @returns {number}
 */
export function roundingShortfall(g, timeUnsplit, separate, asOf) {
  const steps = /** @type {[number, number][]} */ (g.vestBasis.ratios);
  const outcomes = /** @type {Row[]} */ (earnedBy(g, asOf));
  // an outcome recorded after some of the splits is already in the shares of its day
  const recordedAfter = (/** @type {number} */ count) => outcomes
    .filter((o) => (o.after ?? steps.length) === count)
    .reduce((sum, o) => sum + (o.recorded ?? o.units), 0);
  const once = steps.reduce((v, [n, d], i) => Math.floor((v * n) / d) + recordedAfter(i + 1),
    timeUnsplit + recordedAfter(0));
  return Math.max(0, once - separate);
}

// ---------- net exercise ----------
/**
 * Shares held back to cover the exercise price: units x strike / value, rounded up.
 * @param {number} units
 * @param {number} strike
 * @param {number} fmv
 * @returns {number}
 */
export const netWithheld = (units, strike, fmv) => Math.ceil((units * strike) / fmv - 1e-9);

/**
 * What a net exercise gives, or null when it cannot be done: the value must exceed the price, something must be left
 * to issue, and a recorded number of withheld shares must match.
 * @param {Row} entry
 * @param {number} units
 * @param {number} strike
 * @returns {{ fmv: number, withheld: number, issued: number } | null}
 */
export function netExercise(entry, units, strike) {
  const fmv = +entry.fmv;
  if (!(fmv > strike)) return null;
  const withheld = netWithheld(units, strike, fmv);
  if (withheld >= units || (entry.withheldShares != null && entry.withheldShares !== withheld)) return null;
  return { fmv, withheld, issued: units - withheld };
}
