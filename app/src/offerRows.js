// @ts-check
// Offers as the admin sees them, and the ledger entries that make, extend and answer them.
import { deriveState, uid } from './model.js';
import { previewEntries } from './ledgerCheck.js';
import { awardKind, offerableAwards } from './offerTerms.js';

/** @typedef {Record<string, any>} Row */

/**
 * Every award with an offer, and those that could be offered or have no recorded approval.
 * @param {Row} data
 * @param {string} today
 * @returns {{ offers: Row[], offerable: Row[], unapproved: Row[] }}
 */
export function offerOverview(data, today) {
  const state = deriveState(/** @type {any} */ (data), today);
  const all = offerableAwards(state).map((g) => ({
    id: g.id, label: g.label || '', holderId: g.holderId, type: awardKind(state, g), units: g.shares,
    status: g.offerStatus || '', expiresOn: g.offer?.expiresOn || '', envelopeId: g.offer?.envelopeId || '',
    exercised: g.exercised || 0, terminated: !!g.terminatedOn, expired: !!g.expired, approval: g.approval,
  }));
  return {
    offers: all.filter((a) => a.status).sort((a, b) => a.expiresOn.localeCompare(b.expiresOn)),
    offerable: all.filter((a) => !a.status && !a.exercised && !a.terminated && !a.expired),
    unapproved: all.filter((a) => !a.approval && !['declined', 'expired'].includes(a.status)),
  };
}

/** Offers still waiting for an answer. */
export const isWaiting = (/** @type {Row} */ offer) => offer.status === 'offered' && !offer.terminated;

/**
 * The entry that offers an award, moves its last day or attaches its grant notice.
 * @param {string} by
 * @param {string} today
 * @param {{ grantId: string, expiresOn: string, envelopeId?: string, templates?: Record<string, string> }} offer
 *   templates: the template versions the award was sent with; left out when only the last day moves
 * @returns {Row}
 */
export function offerEntry(by, today, { grantId, expiresOn, envelopeId, templates }) {
  return {
    id: uid('tx'), recorded: new Date().toISOString(), by, type: 'offer', date: today, grantId, status: 'offered',
    expiresOn, ...(envelopeId ? { envelopeId } : {}), ...(templates ? { templates } : {}),
  };
}

const METHOD_WORDS = /** @type {Record<string, string>} */ ({
  typed: 'by typing their name', signature: 'after signing the grant notice', decline: '',
});

/**
 * A holder's answer as a ledger entry. It is dated the day they answered, so that an answer on the last day still
 * counts when it is recorded later, and it keeps the terms they were shown.
 * @param {string} by
 * @param {Row} answer from the portal server
 * @returns {Row}
 */
export function answerEntry(by, answer) {
  const accepted = answer.response === 'accept';
  const how = accepted ? ` ${METHOD_WORDS[answer.method] || ''}` : '';
  return {
    id: answer.entryId, recorded: new Date().toISOString(), by, type: 'offer', date: answer.answeredOn,
    grantId: answer.grantId, status: accepted ? 'accepted' : 'declined', answeredAt: answer.answeredAt,
    note: `${accepted ? 'Accepted' : 'Declined'} in the portal by ${answer.holderName}${how}, ${answer.answeredAt}.`,
    acceptance: {
      email: answer.email, name: answer.name, method: answer.method, at: answer.answeredAt,
      termsHash: answer.termsHash, terms: answer.terms,
    },
  };
}

/** Why the ledger would refuse an entry, or nothing. */
export const problemsWith = (/** @type {Row} */ data, /** @type {Row} */ entry) => (
  previewEntries(/** @type {any} */ (data), /** @type {any} */ ([entry])).map((p) => p.message)
);

/** Whether the ledger holds an entry already. */
export const isRecorded = (/** @type {Row} */ data, /** @type {string} */ entryId) => (
  data.ledger.some((/** @type {Row} */ e) => e.id === entryId)
);

/**
 * Why a new last day to accept will not do, or ''.
 * @param {Row} offer a row of offerOverview
 * @param {string} date
 * @param {string} today
 * @returns {string}
 */
export function extensionProblem(offer, date, today) {
  if (!isWaiting(offer)) return `${offer.label}: only an offer that is still waiting can be extended.`;
  if (date < today) return 'The new date cannot be in the past.';
  return date > offer.expiresOn ? '' : `${offer.label}: give a date after ${offer.expiresOn}.`;
}
