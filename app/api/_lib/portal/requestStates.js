// @ts-check
// One state machine for everything a holder asks or answers in the portal: exercise requests, cash-out requests and
// answers to an offer. They share the `requests` table; `kind` tells them apart and rows from before it are exercises.

export const REQUEST_STATES = /** @type {const} */ ([
  'pending', 'approved', 'awaiting_payment', 'payment_reported', 'completed', 'declined', 'cancelled', 'expired',
]);

/** @typedef {typeof REQUEST_STATES[number]} RequestState */

/** @type {Record<RequestState, RequestState[]>} */
const NEXT = {
  // an offer answer goes straight from pending to completed once it is in the company's saved records
  pending: ['approved', 'awaiting_payment', 'completed', 'declined', 'cancelled', 'expired'],
  approved: ['awaiting_payment', 'completed', 'cancelled', 'expired'],
  awaiting_payment: ['payment_reported', 'completed', 'cancelled', 'expired'],
  // a reported payment that did not arrive goes back to waiting for it
  payment_reported: ['awaiting_payment', 'completed', 'cancelled'],
  completed: [],
  declined: [],
  cancelled: [],
  expired: [],
};

/** @param {{ kind?: string }} request */
export const requestKind = (request) => request.kind || 'exercise';

/**
 * @param {string} from
 * @param {string} to
 * @returns {boolean}
 */
export const canMove = (from, to) => (NEXT[/** @type {RequestState} */ (from)] || [])
  .includes(/** @type {RequestState} */ (to));
