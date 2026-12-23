// @ts-check
// The admin's side of a confirmed exercise or cash-out: ask the server for the entry, write it to the ledger once,
// save, and only then have the server mark the request completed. Every step may be repeated after a failure.
import { portalCall } from './portalAdmin.js';
import { commitEntries } from './formKit.js';
import { confirmSaved, savedWords } from './saveOutcome.js';
import { isRecorded } from './offerRows.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {Record<string, any>} Row */

// the company the signed-in admin has open (store.js sets it)
const openCompany = () => /** @type {any} */ (globalThis).EQUITY_COMPANY_ID;

const path = (/** @type {string} */ id, /** @type {string} */ action) => (
  `/admin/requests/${encodeURIComponent(id)}/${action}`
);

/**
 * One of the admin's steps on a request.
 * @param {string} id
 * @param {'confirm' | 'complete' | 'reopen' | 'cancel'} action
 * @param {Row} [body]
 * @returns {Promise<Row>}
 */
export const requestStep = (id, action, body = {}) => (
  /** @type {Promise<Row>} */ (portalCall(path(id, action), body))
);

/**
 * Confirms the payment of a request and records it. The server gives the same entry every time, so pressing again
 * after a failed save finishes the job and never records it twice.
 * @param {PageContext} ctx
 * @param {string} id
 * @param {{ receivedOn?: string, reference?: string }} payment
 * @returns {Promise<string[]>} why it is not finished; empty when it is
 */
export async function recordRequest(ctx, id, payment) {
  const company = openCompany();
  const out = await requestStep(id, 'confirm', payment);
  if (!out.entry) return [];
  // another company may have been opened while the server answered
  if (openCompany() !== company) {
    return ['Another company is open now. Open the company of this request and record it there.'];
  }
  if (!isRecorded(ctx.data, out.entry.id)) {
    const entry = { ...out.entry, recorded: new Date().toISOString(), by: ctx.user.email };
    const problems = await commitEntries(ctx, [entry]);
    if (problems.length) return problems;
  }
  if (!await confirmSaved(ctx)) {
    return [`${savedWords(ctx, '')} The request is not marked completed and the holder's page is not updated. Once the `
      + 'entry is saved, record it again to finish.'];
  }
  try {
    await requestStep(id, 'complete');
  } catch (e) {
    return [/** @type {Error} */ (e).message];
  }
  return [];
}
