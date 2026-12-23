// @ts-check
// Tender offer elections (src/tender.js). The offer lives in the company's data; how many shares a holder would
// sell is kept here, one record per holder and offer. Every election is checked against the company's records as
// they are now: the window by the server's date, who is invited, the limit and the shares held. A holder sees an
// offer's terms and their own election, never anyone else's.
import { decryptJson } from '../accounts/datakey.js';
import { audit } from '../accounts/service.js';
import { PortalError } from './service.js';
import { companyDocument } from './companyDocuments.js';
import { normalizeData, todayLocal } from '../../../src/model.js';
import { offerState, sellingLimit, keptHolder, BUYER_COMPANY } from '../../../src/tender.js';
import { sameHolder } from '../../../src/corrections.js';
import { reportingCurrency } from '../../../src/currency.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {{accounts: any, keys: object, companyId: string}} Context */

const TABLE = 'elections';
const key = (/** @type {string} */ companyId, /** @type {string} */ offerId, /** @type {string} */ holderId) => (
  `te_${companyId}_${offerId}_${holderId}`
);

async function companyData(/** @type {Context} */ ctx) {
  const record = await ctx.accounts.getData(ctx.companyId);
  const data = record ? decryptJson(ctx.keys, ctx.companyId, record) : null;
  return data ? /** @type {Row} */ (normalizeData(data)) : null;
}

const named = (/** @type {Row[]} */ list, /** @type {string} */ id) => list?.find((r) => r.id === id)?.name || '';

/** One offer as a holder may see it. */
function offerView(/** @type {Row} */ data, /** @type {any} */ offer, /** @type {string} */ holderId,
  /** @type {Row | null} */ own, /** @type {string} */ today) {
  return {
    id: offer.id, name: offer.name, className: named(data.classes, offer.classId), price: offer.price,
    currency: reportingCurrency(data), opensOn: offer.opensOn, closesOn: offer.closesOn,
    maxShares: offer.maxShares, state: offerState(data, offer, today),
    buyer: offer.buyer === BUYER_COMPANY ? data.company?.name || 'The company'
      : named(data.stakeholders, keptHolder(data, offer.buyer)),
    limit: sellingLimit(data, offer, holderId, today), elected: own?.shares || 0,
  };
}

/**
 * A person's answer to one offer. Each is kept under the account that made it, so that an undone merge gives every
 * record its own back; while two records are one person, theirs are read together.
 * @param {any} store portal store
 * @param {string} companyId
 * @param {string} offerId
 * @param {Set<string>} ids the records that are this person
 * @returns {Promise<{ ids: string[], shares: number } | null>} the row keys and the shares offered in all
 */
async function ownElection(store, companyId, offerId, ids) {
  const found = await Promise.all([...ids].map(async (holderId) => {
    const id = key(companyId, offerId, holderId);
    return { id, value: await store.get(TABLE, id) };
  }));
  const rows = found.filter((r) => r.value);
  if (!rows.length) return null;
  return { ids: rows.map((r) => r.id), shares: rows.reduce((sum, r) => sum + r.value.shares, 0) };
}

/**
 * The offers a signed-in holder may see: open or coming ones they could sell into, and any they answered.
 * @param {Context} ctx
 * @param {any} store portal store
 * @param {Row} session
 * @param {number} now
 */
export async function holderTenders(ctx, store, session, now) {
  const data = await companyData(ctx);
  if (!data?.tenderOffers?.length || session.guest) return [];
  const today = todayLocal(new Date(now));
  const holder = keptHolder(data, session.holderId);
  const out = [];
  for (const offer of data.tenderOffers) {
    const own = await ownElection(store, ctx.companyId, offer.id, sameHolder(data, session.holderId));
    const view = offerView(data, offer, holder, own, today);
    const couldSell = (view.state === 'open' || view.state === 'upcoming') && view.limit > 0;
    if (!own && !couldSell) continue;
    const notice = view.state === 'open' || view.state === 'upcoming' ? await companyDocument(ctx, data,
      'tender_notice', { recordId: holder, today, inputs: { tenderId: offer.id } }) : null;
    out.push(notice ? { ...view, documents: [notice] } : view);
  }
  return out;
}

/**
 * Record, change or (with 0) withdraw an election while the offer is open.
 * @param {Context} ctx
 * @param {any} store portal store
 * @param {Row} session
 * @param {{offerId: string, shares: unknown}} change
 * @param {number} now
 */
export async function elect(ctx, store, session, { offerId, shares }, now) {
  const data = await companyData(ctx);
  const offer = data?.tenderOffers?.find((/** @type {Row} */ o) => o.id === offerId);
  if (!data || !offer) throw new PortalError(404, 'not_found', 'No such offer.');
  const today = todayLocal(new Date(now));
  const holder = keptHolder(data, session.holderId);
  const id = key(ctx.companyId, offer.id, session.holderId);
  const own = await ownElection(store, ctx.companyId, offer.id, sameHolder(data, session.holderId));
  const limit = sellingLimit(data, offer, holder, today);
  // someone who was never offered it learns nothing about it
  if (!own && limit === 0) throw new PortalError(404, 'not_found', 'No such offer.');
  if (offerState(data, offer, today) !== 'open') {
    throw new PortalError(409, 'not_open', 'This offer is not open for elections.');
  }
  if (typeof shares !== 'number' || !Number.isSafeInteger(shares) || shares < 0) {
    throw new PortalError(400, 'invalid_request', 'Enter a whole number of shares, or 0 to withdraw.');
  }
  if (shares > limit) throw new PortalError(400, 'over_limit', `You may offer at most ${limit} shares.`);
  // the new answer stands for the whole person, so that nothing is counted twice at settlement
  for (const old of own?.ids || []) await store.del(TABLE, old);
  if (shares) {
    const election = { companyId: ctx.companyId, offerId: offer.id, holderId: session.holderId, shares, at: now };
    await store.put(TABLE, id, election, { holderId: session.holderId });
  }
  const detail = { offerId: offer.id, holderId: holder, shares };
  await audit(ctx.accounts, { companyId: ctx.companyId, action: 'tender.election', detail }, now);
  return { elected: shares };
}

/**
 * Every election for one offer, for owners and admins.
 * @param {any} store portal store
 * @param {string} companyId
 * @param {string} offerId
 */
export async function listElections(store, companyId, offerId) {
  const rows = await store.list(TABLE);
  return rows.map((/** @type {Row} */ r) => r.value)
    .filter((/** @type {Row} */ v) => v.companyId === companyId && v.offerId === offerId)
    .map((/** @type {Row} */ v) => ({ holderId: v.holderId, shares: v.shares, at: v.at }));
}
