// @ts-check
// Tender offers: the company, or a named buyer, offers to buy shares of one class at one price for a set time.
// Holders say how many they would sell; if more is offered than wanted, each is cut back in proportion. The result
// is recorded as ordinary ledger entries: a buyback by the company, or a transfer to the buyer. Shared by the
// server, which checks every election, and the app, which settles.
import { deriveState, todayLocal } from './model.js';
import { effectiveLedger } from './corrections.js';
import { isDay } from './ledgerRules.js';
import { roundPrice, multiplyMoney } from './money.js';

/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} Offer
 * @property {string} id
 * @property {string} name
 * @property {string} classId
 * @property {number} price per share, in the reporting currency
 * @property {string} buyer 'company', or the stakeholder id of the buyer
 * @property {string} opensOn
 * @property {string} closesOn the last day elections are taken
 * @property {number} maxShares the most the buyer takes in all
 * @property {number} perHolderLimit the most one holder may offer; 0 for no limit
 * @property {string[]} holderIds who may take part; empty for everyone holding the class
 * @property {boolean} [cancelled]
 */

export const BUYER_COMPANY = 'company';

const list = (/** @type {Row} */ data, /** @type {string} */ name) => /** @type {Row[]} */ (data[name] || []);

/** @returns {Row[]} the ledger entries that settled an offer */
export const settlementOf = (/** @type {Row} */ data, /** @type {string} */ offerId) => (
  /** @type {Row[]} */ (effectiveLedger(/** @type {any} */ (data))).filter((e) => e.tenderId === offerId)
);

/**
 * @param {Row} data
 * @param {Offer} offer
 * @param {string} today
 * @returns {'cancelled'|'settled'|'upcoming'|'open'|'closed'}
 */
export function offerState(data, offer, today) {
  if (settlementOf(data, offer.id).length) return 'settled';
  if (offer.cancelled) return 'cancelled';
  if (today < offer.opensOn) return 'upcoming';
  return today <= offer.closesOn ? 'open' : 'closed';
}

const whole = (/** @type {unknown} */ n) => Number.isSafeInteger(n) && Number(n) >= 0;

/**
 * What is wrong with an offer, or ''.
 * @param {Row} data
 * @param {Offer} offer
 */
export function offerProblem(data, offer) {
  const known = (/** @type {string} */ id) => list(data, 'stakeholders').some((s) => s.id === id);
  const checks = /** @type {[boolean, string][]} */ ([
    [!!offer.name?.trim(), 'Give the offer a name.'],
    [list(data, 'classes').some((c) => c.id === offer.classId), 'Choose a share class.'],
    [Number.isFinite(offer.price) && offer.price > 0, 'Enter a price per share above zero.'],
    [offer.buyer === BUYER_COMPANY || known(offer.buyer), 'Choose who is buying.'],
    [isDay(offer.opensOn) && isDay(offer.closesOn) && offer.opensOn <= offer.closesOn,
      'Give an opening date and a closing date on or after it.'],
    [whole(offer.maxShares) && offer.maxShares > 0, 'Enter how many shares will be bought at most.'],
    [whole(offer.perHolderLimit), 'The limit per holder is a whole number, or empty.'],
    [Array.isArray(offer.holderIds) && offer.holderIds.every(known), 'Choose holders from this company.'],
  ]);
  return checks.find(([ok]) => !ok)?.[1] || '';
}

/**
 * The stakeholder a record is now, following merges.
 * @param {Row} data
 * @param {string} holderId
 */
export function keptHolder(data, holderId) {
  let id = holderId;
  const seen = new Set();
  const merges = list(data, 'ledger').filter((e) => e.type === 'holder_merge');
  for (let next = merges.find((m) => m.fromId === id); next && !seen.has(id);
    next = merges.find((m) => m.fromId === id)) {
    seen.add(id);
    id = next.toId;
  }
  return id;
}

/**
 * The certificates a holder could sell from: the offer's class, with nothing left unvested, oldest first.
 * @param {Row} data
 * @param {Offer} offer
 * @param {string} holderId
 * @param {string} asOf
 * @returns {Row[]} empty when the holder may not take part
 */
export function sellableCertificates(data, offer, holderId, asOf) {
  const holder = keptHolder(data, holderId);
  const invited = !offer.holderIds.length || offer.holderIds.some((id) => keptHolder(data, id) === holder);
  if (!invited || holder === offer.buyer) return [];
  const { certs } = deriveState(/** @type {any} */ (data), asOf);
  return /** @type {Row[]} */ (certs)
    .filter((c) => c.holderId === holder && c.classId === offer.classId && c.status === 'outstanding'
      && !(c.unvested > 0))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.label).localeCompare(String(b.label)));
}

const total = (/** @type {Row[]} */ rows, /** @type {string} */ field) => rows.reduce((a, r) => a + r[field], 0);

/**
 * The most a holder may offer today.
 * @param {Row} data
 * @param {Offer} offer
 * @param {string} holderId
 * @param {string} asOf
 */
export function sellingLimit(data, offer, holderId, asOf) {
  const held = total(sellableCertificates(data, offer, holderId, asOf), 'shares');
  return offer.perHolderLimit > 0 ? Math.min(held, offer.perHolderLimit) : held;
}

/**
 * Shares taken from each when more is offered than the cap: in proportion, in whole shares, adding up to the cap.
 * Shares left after rounding down go one each to the largest remainders (earlier rows first).
 * @param {number[]} offered whole numbers
 * @param {number} cap
 * @returns {number[]}
 */
export function prorate(offered, cap) {
  const all = offered.reduce((a, n) => a + n, 0);
  if (all <= cap) return [...offered];
  const parts = offered.map((n, index) => {
    const scaled = BigInt(n) * BigInt(cap);
    return { index, shares: Number(scaled / BigInt(all)), rest: scaled % BigInt(all) };
  });
  let left = cap - parts.reduce((a, p) => a + p.shares, 0);
  for (const part of [...parts].sort((a, b) => Number(b.rest - a.rest) || a.index - b.index)) {
    if (!left) break;
    part.shares += 1;
    left -= 1;
  }
  return parts.map((p) => p.shares);
}

/** The entries that take one holder's accepted shares from their certificates. */
function entriesFor(/** @type {Offer} */ offer, /** @type {Row[]} */ certs, /** @type {number} */ accepted,
  /** @type {() => string} */ newId, /** @type {string} */ date) {
  const out = [];
  let left = accepted;
  for (const cert of certs) {
    if (!left) break;
    const shares = Math.min(left, cert.shares);
    left -= shares;
    const common = { id: newId(), date, certId: cert.id, shares, tenderId: offer.id };
    out.push(offer.buyer === BUYER_COMPANY
      ? { ...common, type: 'repurchase', price: roundPrice(offer.price), reason: 'Tender offer: ' + offer.name }
      : {
        ...common, type: 'transfer', toHolderId: offer.buyer, pricePerShare: roundPrice(offer.price),
        note: 'Tender offer: ' + offer.name,
      });
  }
  return out;
}

/** Why a closed offer cannot be settled, or ''. */
function settlementProblem(/** @type {Row} */ data, /** @type {Offer} */ offer, /** @type {string} */ today) {
  const state = offerState(data, offer, today);
  if (state === 'settled') return 'This offer has already been settled.';
  if (state !== 'closed') return 'An offer is settled after its closing date.';
  const split = /** @type {Row[]} */ (effectiveLedger(/** @type {any} */ (data)))
    .some((e) => e.type === 'split' && e.date >= offer.opensOn);
  return split ? 'The shares were split after this offer opened, so its price and numbers no longer fit. '
    + 'Cancel it and make a new one.' : offerProblem(data, offer);
}

/**
 * What settling an offer records, worked out from the holdings as they are now.
 * @param {Row} data
 * @param {Offer} offer
 * @param {{holderId: string, shares: number}[]} elections
 * @param {{today?: string, newId: () => string}} options
 * @returns {{problem: string, rows: Row[], entries: Row[]}}
 */
export function settlement(data, offer, elections, { today = todayLocal(), newId }) {
  const problem = settlementProblem(data, offer, today);
  if (problem) return { problem, rows: [], entries: [] };
  const rows = [...elections]
    .sort((a, b) => a.holderId.localeCompare(b.holderId))
    .map((e) => {
      const certs = sellableCertificates(data, offer, e.holderId, today);
      const eligible = Math.min(e.shares, sellingLimit(data, offer, e.holderId, today));
      return { holderId: keptHolder(data, e.holderId), elected: e.shares, eligible, certs };
    });
  const taken = prorate(rows.map((r) => r.eligible), offer.maxShares);
  const entries = rows.flatMap((r, i) => entriesFor(offer, r.certs, taken[i], newId, today));
  const shown = rows.map((r, i) => ({
    holderId: r.holderId, elected: r.elected, eligible: r.eligible, accepted: taken[i],
    amount: multiplyMoney(taken[i], offer.price),
  }));
  return { problem: entries.length ? '' : 'Nobody has shares to sell under this offer.', rows: shown, entries };
}
