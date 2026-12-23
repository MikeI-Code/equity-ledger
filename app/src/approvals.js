// @ts-check
// The board approval of awards: which consent approved a draft set, and what is recorded on each grant. A grant with no
// approval is shown as "not recorded"; nothing is refused for it.
import { consentTally, deriveState } from './model.js';
import { effectiveLedger } from './corrections.js';

/** @typedef {Record<string, any>} Row */

/** What a consent was asked to approve, so that a set changed afterwards is not taken as approved. */
export const setFingerprint = (/** @type {Row} */ set) => JSON.stringify([set.kind, set.rows]);

/** The consent a draft set was sent to the board as, if it is still on file. */
export const consentOfSet = (/** @type {Row} */ data, /** @type {Row} */ set) => /** @type {Row | undefined} */ (
  (data.consents || []).find((/** @type {Row} */ c) => c.id === set.consentId)
);

/**
 * How a consent stands.
 * @param {Row} data
 * @param {Row | undefined} consent
 * @param {string} today
 * @returns {'missing' | 'draft' | 'circulating' | 'passed' | 'failed' | 'withdrawn'}
 */
export function consentStanding(data, consent, today) {
  if (!consent) return 'missing';
  const tally = consentTally(/** @type {any} */ (data), deriveState(/** @type {any} */ (data), today),
    /** @type {any} */ (consent));
  return tally.status;
}

/** The day a passed consent was approved: the last answer in favour. */
export function approvalDay(/** @type {Row} */ consent) {
  return Object.values(/** @type {Record<string, Row>} */ (consent.responses || {}))
    .filter((r) => r.answer === 'approve').map((r) => String(r.date)).sort().at(-1) || '';
}

/** What a grant records when a consent approved it. */
export const approvalOf = (/** @type {Row} */ consent) => ({
  consentId: consent.id, ...(approvalDay(consent) ? { approvedOn: approvalDay(consent) } : {}),
});

/**
 * The approval the grants of a set get when it is issued, or null when the board has not approved it as it is now.
 * @param {Row} data
 * @param {Row} set
 * @param {string} today
 * @returns {Row | null}
 */
export function setApproval(data, set, today) {
  const consent = consentOfSet(data, set);
  if (!consent || consent.setFingerprint !== setFingerprint(set)) return null;
  return consentStanding(data, consent, today) === 'passed' ? approvalOf(consent) : null;
}

/** An entry issued from a set, with the approval on it when it is a grant the board approved. */
export function withApproval(/** @type {Row} */ data, /** @type {Row} */ set, /** @type {Row} */ entry,
  /** @type {string} */ today) {
  const approval = entry.type === 'grant' ? setApproval(data, set, today) : null;
  return approval ? { ...entry, approval } : entry;
}

/** The grants issued from a set that have no approval recorded. */
export function unapprovedOfSet(/** @type {Row} */ data, /** @type {Row} */ set, /** @type {string} */ today) {
  const state = deriveState(/** @type {any} */ (data), today);
  const fromSet = new Set(effectiveLedger(/** @type {any} */ (data))
    .filter((/** @type {Row} */ e) => e.type === 'grant' && e.draftSet === set.id).map((e) => e.id));
  return /** @type {Row[]} */ ([...state.grants, ...state.phantoms, ...state.rsaAwards])
    .filter((g) => fromSet.has(g.id) && !g.approval);
}

/** Board consents that have passed, for recording an approval by hand. */
export const passedConsents = (/** @type {Row} */ data, /** @type {string} */ today) => /** @type {Row[]} */ (
  (data.consents || []).filter((/** @type {Row} */ c) => c.body === 'board'
    && consentStanding(data, c, today) === 'passed')
);
