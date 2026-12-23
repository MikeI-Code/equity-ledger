// @ts-check
// A notice is written on the portal row in the same write as the change it tells of, and taken off once a listener
// has it. A server that stops in between finds it there: when the row is next looked at, or in the notices check.
import { deliverEvent } from '../events.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {import('../events.js').AppNotice & { at: number }} Pending */

/**
 * The row with notices added to it, ready to be written.
 * @param {Row} row
 * @param {Pending[]} events
 * @returns {Row}
 */
export const withNotices = (row, events) => (
  events.length ? { ...row, outbox: [...(row.outbox || []), ...events] } : row
);

/** A row as anybody outside the server sees it. */
export const withoutNotices = (/** @type {Row} */ row) => (
  Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'outbox'))
);

/**
 * Takes notices off a written row. A row somebody else has changed since keeps them, and they are told again: the
 * delivery claims each notice once.
 * @param {any} store the portal store
 * @param {Row} row as written
 * @param {Pending[]} left what stays
 * @returns {Promise<Row>} the row as it now is, with the same rev
 */
export async function keepNotices(store, row, left) {
  if (left.length === (row.outbox || []).length) return row;
  const next = left.length ? { ...row, outbox: left } : withoutNotices(row);
  await store.replaceIf('requests', row.id, row, next, { holderId: row.holderId });
  return next;
}

/**
 * Tells what a written row still has to tell.
 * @param {{ store: any, events?: Record<string, any> }} ctx
 * @param {Row} row
 * @returns {Promise<Row>} the row without what was taken
 */
export async function tellNotices(ctx, row) {
  if (!row.outbox?.length) return row;
  /** @type {Pending[]} */
  const left = [];
  for (const pending of /** @type {Pending[]} */ (row.outbox)) {
    const { at, ...event } = pending;
    // told as of when it happened, so that telling it again on a later day is not a second notice
    if ((await deliverEvent({ ...ctx.events, now: at }, event)).failed) left.push(pending);
  }
  return keepNotices(ctx.store, row, left);
}
