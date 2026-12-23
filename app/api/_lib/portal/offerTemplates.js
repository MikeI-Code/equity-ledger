// @ts-check
// Which wording an offered award is shown with: what was sent, so that what the holder reads, what they sign and what
// is recorded are one version. A later upload reaches a waiting offer only when the notice is sent again.
import { todayLocal } from '../../../src/model.js';
import { effectiveLedger } from '../../../src/corrections.js';
import { templateAt } from '../../../src/wordDocs.js';

/** @typedef {Record<string, any>} Row */

/** The entry the award was last sent with: offers that only moved the last day sent nothing. */
function sentEntry(/** @type {Row} */ data, /** @type {string} */ grantId) {
  const offered = /** @type {Row[]} */ (effectiveLedger(/** @type {any} */ (data))).filter((t) => (
    (t.id === grantId && t.offer) || (t.type === 'offer' && t.grantId === grantId && t.status === 'offered')));
  return offered.filter((t) => t.templates || t.envelopeId).pop() || offered[0];
}

/** When the grant notice went out for signature, or 0 when none did. */
async function signedCopySentAt(/** @type {import('./offers.js').OfferContext} */ ctx, /** @type {Row} */ g) {
  const row = g.offer.envelopeId && await ctx.signing?.getEnvelope(g.offer.envelopeId);
  return row && row.companyId === ctx.companyId ? Number(row.createdAt) || 0 : 0;
}

/** When the offer was made, going by the signature request and then by the records. */
function sentTime(/** @type {number} */ envelope, /** @type {Row | undefined} */ entry, /** @type {number} */ now) {
  const recorded = Date.parse(entry?.recorded || '') || Date.parse(`${entry?.date}T23:59:59Z`);
  return envelope || recorded || now;
}

/** The recorded version with its template's name; the id stands even when the list no longer has it. */
function recorded(/** @type {Row} */ data, /** @type {string} */ purpose, /** @type {string} */ id) {
  const template = (data.wordTemplates || []).find((/** @type {Row} */ t) => (
    t.versions.some((/** @type {Row} */ v) => v.id === id)));
  return { template: { name: template?.name || purpose.replace('_', ' ') }, version: { id } };
}

/**
 * @param {import('./offers.js').OfferContext} ctx
 * @param {Row} g the offered award
 * @returns {Promise<{ today: string, pick: (purpose: string) => import('./companyDocuments.js').Found }>}
 *   today: the date the documents carry
 */
export async function offerDocuments(ctx, g) {
  const entry = sentEntry(ctx.data, g.id);
  const at = sentTime(await signedCopySentAt(ctx, g), entry, ctx.now);
  const kept = entry?.templates && typeof entry.templates === 'object' ? entry.templates : null;
  const pick = (/** @type {string} */ purpose) => {
    // offers made before the versions were kept: the one that was in use when the offer was made
    if (!kept) return templateAt(/** @type {any} */ (ctx.data), purpose, new Date(at).toISOString());
    return kept[purpose] ? recorded(ctx.data, purpose, String(kept[purpose])) : null;
  };
  return { today: todayLocal(new Date(at)), pick };
}
