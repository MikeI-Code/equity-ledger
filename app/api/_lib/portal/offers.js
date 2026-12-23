// @ts-check
// Offers of awards, as the portal server sees them. Every step is checked against the company's records as they are
// now, never against the published snapshot. A holder's answer is kept here, one row per award; the admin's app
// writes it into the ledger and the answer counts as recorded once that entry is found in the saved records.
import { deriveState, todayLocal } from '../../../src/model.js';
import { isAccepted, offerStatus } from '../../../src/awardEvents.js';
import {
  NOTICE_TYPES, awardKind, offerTerms, offerableAwards, termsChangedSince,
} from '../../../src/offerTerms.js';
import { sameHolder } from '../../../src/corrections.js';
import { emitEvent } from '../events.js';
import { acceptedOffers } from './acceptedOffers.js';
import { companyDocuments } from './companyDocuments.js';
import { offerDocuments } from './offerTemplates.js';
import { sha256 } from './crypto.js';
import { tellNotices, withNotices, withoutNotices } from './outbox.js';
import { canMove, requestKind } from './requestStates.js';
import { actor } from './requests.js';
import { PortalError, inScope } from './service.js';

/** @typedef {Record<string, any>} Row */

/**
 * @typedef {object} OfferContext
 * @property {any} store the portal store
 * @property {Row} data the company's records, normalised
 * @property {string} companyId
 * @property {{ accounts: any, keys: any, companyId: string }} [company] for the company's own documents
 * @property {number} now
 * @property {boolean} signingOn whether signature requests work on this server
 * @property {any} [signing] the signing store, when there is one
 * @property {(envelopeId: string) => Promise<Row | null>} [refresh] asks the signing service how an envelope stands
 * @property {Record<string, any>} [events] passed on to listeners
 */

const MAX_NAME = 200;
const todayOf = (/** @type {OfferContext} */ ctx) => todayLocal(new Date(ctx.now));
const stateOf = (/** @type {OfferContext} */ ctx) => /** @type {Row} */ (
  deriveState(/** @type {any} */ (ctx.data), todayOf(ctx))
);
const rowKey = (/** @type {OfferContext} */ ctx, /** @type {string} */ grantId) => `of_${ctx.companyId}_${grantId}`;
const hashOf = (/** @type {Row} */ terms) => sha256(JSON.stringify(terms));

const tell = (/** @type {OfferContext} */ ctx, /** @type {any} */ kind, /** @type {string} */ holderId,
  /** @type {string} */ subject, /** @type {Record<string, any>} */ data) => (
  emitEvent(ctx.events || {}, { kind, companyId: ctx.companyId, holderId, subject, data })
);

/** What the holder is asked to accept: the terms from the records and the company's own documents for the award. */
async function askedTerms(/** @type {OfferContext} */ ctx, /** @type {Row} */ state, /** @type {Row} */ g) {
  const options = NOTICE_TYPES.includes(awardKind(state, g));
  // the wording and the date the offer was sent with, however long it waits for its answer
  const sent = await offerDocuments(ctx, g);
  const documents = await companyDocuments(ctx.company, ctx.data,
    ['grant_notice', ...(options ? ['option_agreement'] : [])], { recordId: g.id, today: sent.today }, sent.pick);
  const terms = offerTerms(ctx.data, state, g);
  return documents.length ? { ...terms, documents } : terms;
}

/** The answers kept for this company. */
async function answers(/** @type {OfferContext} */ ctx) {
  const rows = /** @type {Row[]} */ (await ctx.store.list('requests'));
  return rows.map((r) => r.value)
    .filter((r) => requestKind(r) === 'offer' && inScope(r, { companyId: ctx.companyId }));
}

/** The holder's awards that carry an offer. */
function mine(/** @type {OfferContext} */ ctx, /** @type {Row} */ state, /** @type {Row} */ session) {
  const ids = sameHolder(ctx.data, session.holderId);
  return offerableAwards(state).filter((g) => g.offer && ids.has(g.holderId));
}

const statusOf = (/** @type {OfferContext} */ ctx, /** @type {Row} */ g) => offerStatus(g.offer, todayOf(ctx));
const open = (/** @type {OfferContext} */ ctx, /** @type {Row} */ g) => (
  statusOf(ctx, g) === 'offered' && !g.terminatedOn
);

/** Whether the holder has to sign the grant notice to accept this award. */
const needsSignature = (/** @type {OfferContext} */ ctx, /** @type {Row} */ state, /** @type {Row} */ g) => (
  ctx.signingOn && NOTICE_TYPES.includes(awardKind(state, g))
);

const signerRef = (/** @type {string} */ id) => 'holder-' + id.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 60);

// a notice sent before a merge names the record the holder was then
const isHolder = (/** @type {OfferContext} */ ctx, /** @type {Row} */ signer, /** @type {Row} */ session) => (
  [...sameHolder(ctx.data, session.holderId)].some((id) => signer.ref === signerRef(id))
  || String(signer.email || '').trim().toLowerCase() === session.email
);

/**
 * The holder's place on the grant notice sent for this award, or null when none was. The signing store is the
 * authority: nothing from the browser or the snapshot counts.
 */
async function notice(/** @type {OfferContext} */ ctx, /** @type {Row} */ session, /** @type {Row} */ g) {
  const id = g.offer.envelopeId;
  if (!id || !ctx.signing) return null;
  let row = await ctx.signing.getEnvelope(id);
  if (!row || row.companyId !== ctx.companyId || row.docRef !== `grant:${g.id}`) return null;
  const find = (/** @type {Row} */ r) => (r.signers || []).find((/** @type {Row} */ s) => isHolder(ctx, s, session));
  if (find(row) && find(row).status !== 'signed' && ctx.refresh) row = (await ctx.refresh(id)) || row;
  const signer = find(row);
  if (!signer) return null;
  return {
    envelopeId: id, signerId: signer.id, signed: signer.status === 'signed', sentAt: Number(row.createdAt) || 0,
    signedAt: signer.signedAt || null, dead: ['declined', 'voided', 'expired'].includes(row.status),
    outdated: termsChangedSince(ctx.data, g.id, Number(row.createdAt) || 0),
  };
}

/**
 * Brings the signing record of an award's grant notice up to date, when the holder has not signed it yet.
 * @param {OfferContext} ctx
 * @param {Row} session
 * @param {string} grantId
 */
export async function refreshNotice(ctx, session, grantId) {
  const state = stateOf(ctx);
  const g = mine(ctx, state, session).find((x) => x.id === grantId);
  if (g && needsSignature(ctx, state, g)) await notice(ctx, session, g);
}

const publicAnswer = (/** @type {Row | null | undefined} */ row) => (row && row.status !== 'cancelled'
  ? { response: row.response, name: row.name, answeredAt: row.answeredAt, status: row.status } : null);

/**
 * What the holder's page shows: offers waiting for an answer, and answers not yet in the company's records.
 * @param {OfferContext} ctx
 * @param {Row} session
 * @returns {Promise<Row[]>}
 */
export async function holderOffers(ctx, session) {
  await sweepExpiredOffers(ctx);
  const state = stateOf(ctx);
  const rows = await answers(ctx);
  const list = [];
  for (const g of mine(ctx, state, session)) {
    const row = rows.find((r) => r.grantId === g.id);
    const waiting = row?.status === 'pending';
    if (!open(ctx, g) && !waiting) continue;
    const terms = await askedTerms(ctx, state, g);
    const signature = needsSignature(ctx, state, g) ? await notice(ctx, session, g) : null;
    list.push({
      grantId: g.id, acceptBy: g.offer.expiresOn || '', terms, termsHash: hashOf(terms),
      needsSignature: needsSignature(ctx, state, g), signature, answer: publicAnswer(row),
    });
  }
  return list;
}

/** Why an acceptance cannot be taken yet, as the error to answer with. Returns how it was accepted otherwise. */
async function acceptanceMethod(/** @type {OfferContext} */ ctx, /** @type {Row} */ session,
  /** @type {Row} */ state, /** @type {Row} */ g) {
  if (!needsSignature(ctx, state, g)) return { method: 'typed' };
  const sent = await notice(ctx, session, g);
  if (!sent || sent.dead) {
    throw new PortalError(409, 'notice_missing', 'The company has not sent your grant notice for signature yet.');
  }
  if (sent.outdated) {
    throw new PortalError(409, 'notice_outdated',
      'The terms changed after your grant notice was sent. Ask the company to send a new one.');
  }
  if (!sent.signed) throw new PortalError(409, 'not_signed', 'Sign the grant notice first.');
  return { method: 'signature', envelopeId: sent.envelopeId, signedAt: sent.signedAt };
}

async function saveAnswer(/** @type {OfferContext} */ ctx, /** @type {Row} */ row) {
  if (await ctx.store.putIfAbsent('requests', row.id, row, { holderId: row.holderId })) return;
  const before = await ctx.store.get('requests', row.id);
  // an answer that could not be recorded, or that a correction took back out, may be given again; still only once
  if (before && before.status !== 'pending'
    && await ctx.store.replaceIf('requests', row.id, before, row, { holderId: row.holderId })) return;
  // the first try may have been cut off before the company was told
  if (before) await tellNotices(ctx, before);
  throw new PortalError(409, 'already_answered', 'You have already answered this offer.');
}

/**
 * Takes the holder's answer.
 * @param {OfferContext} ctx
 * @param {Row} session
 * @param {string} grantId
 * @param {{ response?: unknown, name?: unknown, termsHash?: unknown }} body
 * @returns {Promise<Row>}
 */
export async function answerOffer(ctx, session, grantId, body) {
  const { response } = body;
  if (response !== 'accept' && response !== 'decline') {
    throw new PortalError(400, 'invalid_request', 'Answer accept or decline.');
  }
  const state = stateOf(ctx);
  const g = mine(ctx, state, session).find((x) => x.id === grantId);
  if (!g) throw new PortalError(404, 'not_found', 'That offer was not found.');
  if (statusOf(ctx, g) === 'expired') {
    throw new PortalError(409, 'offer_expired', `The offer closed on ${g.offer.expiresOn}.`);
  }
  if (!open(ctx, g)) throw new PortalError(409, 'offer_closed', 'This offer is no longer open.');
  const terms = await askedTerms(ctx, state, g);
  if (body.termsHash !== hashOf(terms)) {
    throw new PortalError(409, 'terms_changed', 'The terms have changed. Read them again before you answer.');
  }
  const name = String(body.name || '').trim().slice(0, MAX_NAME);
  if (response === 'accept' && !name) throw new PortalError(400, 'invalid_request', 'Type your full name to accept.');
  const unready = /** @type {Row[]} */ (/** @type {Row} */ (terms).documents || []).find((d) => d.problem);
  if (response === 'accept' && unready) throw new PortalError(409, 'document_not_ready', unready.problem);
  const how = response === 'accept' ? await acceptanceMethod(ctx, session, state, g) : { method: 'decline' };
  const row = {
    id: rowKey(ctx, g.id), kind: 'offer', status: 'pending', companyId: ctx.companyId, holderId: session.holderId,
    holderName: terms.holder, grantId: g.id, grantLabel: terms.grantNumber, response, name,
    email: session.email, answeredAt: new Date(ctx.now).toISOString(), answeredOn: todayOf(ctx), createdAt: ctx.now,
    terms, termsHash: hashOf(terms), ...how,
  };
  const answered = withNotices(row, [{
    kind: response === 'accept' ? 'offer.accepted' : 'offer.declined', companyId: ctx.companyId, holderId: g.holderId,
    subject: g.id, data: { answeredOn: row.answeredOn }, at: ctx.now,
  }]);
  await saveAnswer(ctx, answered);
  await tellNotices(ctx, answered);
  return /** @type {Row} */ (publicAnswer(row));
}

/** The ledger entry an answer is recorded as. One per answer, so that it cannot be written twice. */
export const answerEntryId = (/** @type {Row} */ row) => `tx_${row.id}_${row.createdAt}`;

/** Where an answer stands against the saved records: '' while it still waits to be recorded. */
function settled(/** @type {OfferContext} */ ctx, /** @type {Row | undefined} */ g, /** @type {Row} */ row) {
  if (ctx.data.ledger.some((/** @type {Row} */ e) => e.id === answerEntryId(row))) return 'completed';
  if (!g?.offer) return 'cancelled';
  const stored = g.offer.status;
  if (stored === 'offered') return '';
  // recorded by hand, the same way or the other way
  return stored === (row.response === 'accept' ? 'accepted' : 'declined') ? 'completed' : 'cancelled';
}

/**
 * For the admin: the answers waiting to be recorded. Answers found in the saved records are marked completed here, so
 * that nothing is called recorded before it is saved.
 * @param {OfferContext} ctx
 * @returns {Promise<{ signing: boolean, answers: Row[], accepted: Row[] }>}
 */
export async function adminOffers(ctx) {
  await sweepExpiredOffers(ctx);
  const awards = offerableAwards(stateOf(ctx));
  const waiting = [];
  for (const kept of await answers(ctx)) {
    const row = await tellNotices(ctx, kept);
    if (row.status !== 'pending') continue;
    const status = settled(ctx, awards.find((g) => g.id === row.grantId), row);
    if (status && canMove(row.status, status)) {
      await ctx.store.replaceIf('requests', row.id, row, { ...row, status, decidedAt: ctx.now },
        { holderId: row.holderId });
    } else waiting.push({ ...withoutNotices(row), entryId: answerEntryId(row) });
  }
  return { signing: ctx.signingOn, answers: waiting, accepted: acceptedOffers(await answers(ctx)) };
}

/**
 * The company turns down a waiting answer instead of recording it. Its units are no longer held.
 * @param {OfferContext} ctx
 * @param {string} grantId
 * @param {string} by
 * @returns {Promise<{ ok: true }>}
 */
export async function rejectAnswer(ctx, grantId, by) {
  const row = await ctx.store.get('requests', rowKey(ctx, grantId));
  if (!row || !inScope(row, { companyId: ctx.companyId })) {
    throw new PortalError(404, 'not_found', 'That answer was not found.');
  }
  const award = offerableAwards(stateOf(ctx)).find((g) => g.id === grantId);
  const waiting = row.status === 'pending' && !settled(ctx, award, row);
  const next = { ...row, status: 'cancelled', decidedAt: ctx.now, decidedBy: by };
  if (!waiting || !await ctx.store.replaceIf('requests', row.id, row, next, { holderId: row.holderId })) {
    throw new PortalError(409, 'not_pending', 'This answer is no longer waiting. Reload and look again.');
  }
  const { userId, via } = actor(by);
  await ctx.company?.accounts.addAudit({
    companyId: ctx.companyId, userId, action: 'offer.answer_rejected', at: ctx.now,
    detail: { grantId, requestId: row.id, ...(via ? { via } : {}) },
  });
  await sweepExpiredOffers(ctx);
  return { ok: true };
}

/**
 * Says that offers were made, or reminds their holders. Only awards whose offer is open and unanswered count.
 * @param {OfferContext} ctx
 * @param {{ grantIds?: unknown, reminder?: unknown }} body
 * @returns {Promise<{ notified: string[], skipped: string[], delivering: boolean }>}
 */
export async function notifyOffers(ctx, { grantIds, reminder }) {
  if (!Array.isArray(grantIds) || !grantIds.length || grantIds.length > 1000) {
    throw new PortalError(400, 'invalid_request', 'Choose the awards.');
  }
  const awards = offerableAwards(stateOf(ctx));
  const answered = new Set((await answers(ctx)).filter((r) => r.status === 'pending').map((r) => r.grantId));
  /** @type {string[]} */
  const notified = [];
  /** @type {string[]} */
  const skipped = [];
  let taken = 0;
  for (const id of new Set(grantIds.map(String))) {
    const g = awards.find((x) => x.id === id);
    if (!g?.offer || !open(ctx, g) || answered.has(id)) {
      skipped.push(id);
      continue;
    }
    taken += await tell(ctx, reminder ? 'offer.reminder' : 'offer.sent', g.holderId, id,
      { expiresOn: g.offer.expiresOn || '' });
    notified.push(id);
  }
  return { notified, skipped, delivering: taken > 0 };
}

/**
 * Announces offers that ran out, once each. The units are already back in the plan: the ledger replay does that, so
 * nothing is written to it. Runs when offers are looked at; a daily job may call it too.
 * @param {OfferContext} ctx
 * @returns {Promise<number>} how many were announced
 */
export async function sweepExpiredOffers(ctx) {
  const answered = new Set((await answers(ctx)).filter((r) => r.status === 'pending').map((r) => r.grantId));
  let count = 0;
  for (const g of offerableAwards(stateOf(ctx))) {
    if (!g.offer || isAccepted(g, todayOf(ctx)) || statusOf(ctx, g) !== 'expired' || answered.has(g.id)) continue;
    const id = `ofx_${ctx.companyId}_${g.id}_${g.offer.expiresOn}`;
    const row = {
      id, kind: 'offer_expiry', status: 'expired', companyId: ctx.companyId, holderId: g.holderId, grantId: g.id,
      createdAt: ctx.now,
    };
    const marked = withNotices(row, [{
      kind: 'offer.expired', companyId: ctx.companyId, holderId: g.holderId, subject: g.id,
      data: { expiresOn: g.offer.expiresOn }, at: ctx.now,
    }]);
    if (!await ctx.store.putIfAbsent('requests', id, marked, { holderId: g.holderId })) continue;
    await tellNotices(ctx, marked);
    count += 1;
  }
  return count;
}
