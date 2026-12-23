// @ts-check
// The offers a holder accepted, with the terms as they were stored at that moment, so that either side can read them
// again. Nothing here is worked out from today's records.
import { requestKind } from './requestStates.js';

/** @typedef {Record<string, any>} Row */

/**
 * @param {Row[]} rows answers kept on the server
 * @returns {Row[]} the acceptances that still stand, newest first
 */
export const acceptedOffers = (rows) => rows
  .filter((r) => requestKind(r) === 'offer' && r.response === 'accept' && r.status !== 'cancelled' && r.terms)
  .sort((a, b) => b.createdAt - a.createdAt)
  .map((r) => ({
    grantId: r.grantId, grantLabel: r.grantLabel, holderName: r.holderName,
    signed: { name: r.name, at: r.answeredAt, terms: r.terms },
  }));
