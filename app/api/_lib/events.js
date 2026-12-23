// @ts-check
// Things that happened that a person should hear about. Whoever makes something happen calls emitEvent; delivery
// (api/_lib/notices) subscribes. In one process only: a listener that must not lose an event stores it itself.

export const EVENT_KINDS = /** @type {const} */ ([
  'offer.sent', 'offer.reminder', 'offer.accepted', 'offer.declined', 'offer.expired',
  'exercise.requested', 'exercise.approved', 'exercise.declined', 'exercise.payment_due',
  'exercise.payment_reported', 'exercise.completed', 'exercise.cancelled',
  'cashout.requested', 'cashout.decided', 'window.closing', 'vesting.vested', 'report.ready', 'announcement.published',
]);

/**
 * @typedef {object} AppEventNotice
 * @property {typeof EVENT_KINDS[number]} kind
 * @property {string} companyId
 * @property {string} [holderId] the stakeholder it is about
 * @property {string} subject the id of the grant, request or other record it happened to
 * @property {Record<string, string | number | null>} [data] ids, dates and counts, never message text
 */

/** @typedef {(ctx: any, event: AppEventNotice) => unknown} EventListener */

/** @type {Set<EventListener>} */
const listeners = new Set();

/**
 * @param {EventListener} listener
 * @returns {() => void} stops listening
 */
export function onEvent(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Tells every listener. A listener that fails is logged and never fails the action that emitted the event.
 * @param {unknown} ctx whatever the caller has: listeners may read `now` from it
 * @param {AppEventNotice} event
 * @returns {Promise<void>}
 */
export async function emitEvent(ctx, event) {
  for (const listener of listeners) {
    try {
      await listener(ctx, event);
    } catch (e) {
      const why = /** @type {{ code?: string, name?: string }} */ (e);
      console.error('[events]', event.kind, 'not handled:', why?.code || why?.name || 'error');
    }
  }
}
