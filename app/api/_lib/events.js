// @ts-check
// Things a person should hear about. Code that makes something happen calls emitEvent; whoever delivers messages
// subscribes with onEvent. The list lives in this process only. An event carries ids, dates and counts, never message
// text, so that a listener reads what it needs under its own access rules.

export const EVENT_KINDS = /** @type {const} */ ([
  'offer.sent', 'offer.reminder', 'offer.accepted', 'offer.declined', 'offer.expired',
  'exercise.requested', 'exercise.approved', 'exercise.declined', 'exercise.payment_due', 'exercise.payment_reported',
  'exercise.completed', 'exercise.cancelled', 'cashout.requested', 'cashout.decided', 'window.closing',
  'vesting.vested', 'report.ready', 'announcement.published',
]);

/**
 * @typedef {object} AppNotice
 * @property {typeof EVENT_KINDS[number]} kind
 * @property {string} companyId
 * @property {string} [holderId] the person it concerns
 * @property {string} subject the id of the thing it is about
 * @property {Record<string, string | number | boolean>} data
 */

/** @typedef {(ctx: Record<string, any>, event: AppNotice) => unknown} Listener */

/** @type {Set<Listener>} */
const listeners = new Set();

/**
 * @param {Listener} listener
 * @returns {() => void} stops listening
 */
export function onEvent(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether anything in this process delivers messages. */
export const delivers = () => listeners.size > 0;

/**
 * Tells every listener. It reports something that has already happened, so a listener that fails is logged and never
 * fails the action.
 * @param {Record<string, any>} ctx what the caller knows: env, now
 * @param {AppNotice} event
 * @returns {Promise<{ taken: number, failed: number }>} taken: listeners that will deliver it. failed: listeners
 *   that could not take it, so it has to be told again
 */
export async function deliverEvent(ctx, event) {
  if (!EVENT_KINDS.includes(event.kind)) throw new Error(`Unknown event kind: ${event.kind}`);
  let taken = 0;
  let failed = 0;
  for (const listener of listeners) {
    try {
      // a listener answers false when it will send nothing (the kind is switched off)
      if (await listener(ctx, event) !== false) taken += 1;
    } catch (e) {
      failed += 1;
      console.error('[events]', event.kind, 'not delivered:', e instanceof Error ? e.message : e);
    }
  }
  return { taken, failed };
}

/**
 * @param {Record<string, any>} ctx
 * @param {AppNotice} event
 * @returns {Promise<number>} how many listeners will deliver it: 0 means no message goes out
 */
export async function emitEvent(ctx, event) {
  return (await deliverEvent(ctx, event)).taken;
}
