// @ts-check
// Price-based anti-dilution for preferred classes: the terms a class carries, the new conversion price after a
// cheaper round, and what that does to each holder. model.js calls this; it must not import model.js.
// Pay-to-play (losing protection by not buying into the round) is NOT modelled.
import { roundPrice } from './money.js';

/** @typedef {Record<string, any>} Row */

/** The terms a preferred class can carry. A class without one has no price protection. */
export const ANTI_DILUTION_TERMS = /** @type {const} */ ({
  broad: 'Broad-based weighted average',
  narrow: 'Narrow-based weighted average',
  ratchet: 'Full ratchet',
});

/** Conversion prices are kept to the precision prices are stored with. */
const PRICE_PLACES = 6;

const protectedClasses = (/** @type {Row[]} */ classes) => classes.filter(
  (c) => c.kind === 'preferred' && Object.hasOwn(ANTI_DILUTION_TERMS, c.antiDilution || '') && +c.issuePrice > 0,
);

/**
 * The price at which a preferred share converts: the original issue price divided by the conversion ratio.
 * @param {Row} cls
 * @returns {number}
 */
export const conversionPrice = (cls) => roundPrice(+cls.issuePrice / (+cls.conversionRatio || 1), PRICE_PLACES);

/**
 * The conversion price after new shares are sold at `price`. A price at or above the old one changes nothing.
 * Weighted average: CP2 = CP1 x (A + B) / (A + C), where A is the shares counted as outstanding before the sale,
 * B the shares the money would have bought at CP1 and C the shares it actually bought. Full ratchet: CP2 is the
 * new price.
 * @param {string} term a key of ANTI_DILUTION_TERMS
 * @param {number} before CP1
 * @param {{ price: number, investment: number, base: number }} sale base is A
 * @returns {number}
 */
export function adjustedPrice(term, before, { price, investment, base }) {
  const paid = roundPrice(price, PRICE_PLACES);
  if (!(paid > 0) || !(paid < before)) return before;
  if (term === 'ratchet') return paid;
  const wouldBuy = investment / before;
  const bought = investment / price;
  return Math.min(before, roundPrice((before * (base + wouldBuy)) / (base + bought), PRICE_PLACES));
}

/** Common shares a certificate converts into at a ratio, rounded down as a conversion of it would be. */
const converted = (/** @type {number} */ shares, /** @type {number} */ ratio) => (
  ratio === 1 ? shares : Math.floor(shares * ratio + 1e-9)
);

/**
 * What the protected classes would receive in a sale of new stock at a price.
 * @param {object} of
 * @param {Row[]} of.classes the classes as they stand on the date
 * @param {Row[]} of.certs outstanding certificates
 * @param {{ broad: number, narrow: number }} of.bases A for each weighted-average term
 * @returns {null | (((price: number, investment: number) => Adjustment) & {
 *   worthAtNoPrice: (investment: number) => number })} null when no class has terms
 */
export function antiDilution({ classes, certs, bases }) {
  const list = protectedClasses(classes);
  if (!list.length) return null;
  const solve = (/** @type {number} */ price, /** @type {number} */ investment) => {
    /** @type {Record<string, number>} */
    const byHolder = {};
    /** @type {Record<string, number>} */
    const byClass = {};
    const rows = list.map((cls) => {
      const term = /** @type {'broad' | 'narrow' | 'ratchet'} */ (cls.antiDilution);
      const base = term === 'narrow' ? bases.narrow : bases.broad;
      const priceBefore = conversionPrice(cls);
      const priceAfter = adjustedPrice(term, priceBefore, { price, investment, base });
      const ratioBefore = +cls.conversionRatio || 1;
      // the same expression the replay uses, so the preview and the recorded entry round alike
      const ratioAfter = priceAfter < priceBefore ? (ratioBefore * priceBefore) / priceAfter : ratioBefore;
      let extra = 0;
      let held = 0;
      for (const c of certs.filter((x) => x.classId === cls.id)) {
        held += c.shares;
        const more = converted(c.shares, ratioAfter) - converted(c.shares, ratioBefore);
        extra += more;
        byHolder[c.holderId] = (byHolder[c.holderId] || 0) + more;
      }
      byClass[cls.id] = extra;
      return {
        classId: cls.id, name: cls.name, term, base: term === 'ratchet' ? null : base, shares: held, priceBefore,
        priceAfter, ratioBefore, ratioAfter, extra,
      };
    });
    return { rows, byHolder, byClass, total: rows.reduce((sum, r) => sum + r.extra, 0) };
  };
  return Object.assign(solve, {
    // What the extra shares tend to be worth as the price falls towards zero. A pre-money that has to hold them
    // and is no larger than this has no positive share price.
    worthAtNoPrice: (/** @type {number} */ investment) => list.reduce((sum, cls) => {
      const value = certs.filter((c) => c.classId === cls.id).reduce((a, c) => a + c.shares, 0) * +cls.issuePrice;
      if (cls.antiDilution === 'ratchet') return sum + value;
      const wouldBuy = investment / conversionPrice(cls);
      const base = cls.antiDilution === 'narrow' ? bases.narrow : bases.broad;
      return sum + (value * wouldBuy) / (base + wouldBuy);
    }, 0),
  });
}

/**
 * @typedef {object} AdjustmentRow
 * @property {string} classId
 * @property {string} name
 * @property {'broad' | 'narrow' | 'ratchet'} term
 * @property {number | null} base the shares counted as outstanding (A); null for a full ratchet
 * @property {number} shares preferred shares held in the class
 * @property {number} priceBefore
 * @property {number} priceAfter
 * @property {number} ratioBefore
 * @property {number} ratioAfter
 * @property {number} extra additional common shares on conversion
 */
/**
 * @typedef {object} Adjustment
 * @property {AdjustmentRow[]} rows
 * @property {Record<string, number>} byHolder
 * @property {Record<string, number>} byClass
 * @property {number} total
 */

/**
 * Applies a recorded adjustment to the class as the replay has it on that day. It scales the conversion ratio by
 * the change in price and leaves the issue price, which the liquidation preference is worked from, alone.
 * @param {Row} entry
 * @param {Row | undefined} cls
 * @returns {boolean} false when it cannot take effect
 */
export function applyAdjustment(entry, cls) {
  if (cls?.kind !== 'preferred' || !(entry.priceAfter > 0) || !(entry.priceBefore > entry.priceAfter)) return false;
  cls.conversionRatio = ((+cls.conversionRatio || 1) * entry.priceBefore) / entry.priceAfter;
  return true;
}
