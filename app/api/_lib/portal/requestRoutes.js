// @ts-check
// The portal's exercise and cash-out routes. A server that can read the company's records checks everything against
// them (requests.js). One that cannot (browser-only records) keeps the simpler request and approval of service.js:
// there the admin records the exercise in their own browser.
import { createAccountStore } from '../accounts/store.js';
import { loadKeys } from '../accounts/datakey.js';
import { offerContext } from './offerRoutes.js';
import { withCompanyLock } from '../companyLock.js';
import { createStore } from './store.js';
import { withoutNotices } from './outbox.js';
import {
  adminCancel, complete, confirmPayment, createRequest, decide, holderCancel, holderExercise,
  quoteRequest, reopen,
  reportPayment, sweepRequests,
} from './requests.js';
import { PortalError } from './service.js';

/** A row as its holder is answered: without who decided it, or the confirmations and reports that were set aside. */
const forHolder = (/** @type {Row} */ row) => Object.fromEntries(
  Object.entries(row).filter(([key]) => !['undone', 'decidedBy', 'outbox'].includes(key)));

/** @typedef {Record<string, any>} Row */
/** @typedef {import('./offerRoutes.js').Server} Server */

/** The request context, or null when this server cannot read the company's records. */
export async function requestContext(/** @type {Server} */ server) {
  const context = await offerContext(server);
  return context && server.company ? { ...context, company: server.company } : null;
}

/** Every change to the company's rows: one at a time, and never while its records are being saved. */
const locked = (/** @type {Server} */ server, /** @type {() => Promise<any>} */ change) => (
  withCompanyLock(server.store, server.company?.companyId, change)
);

async function required(/** @type {Server} */ server) {
  const context = await requestContext(server);
  if (!context) {
    throw new PortalError(503, 'not_configured', 'This needs company accounts on the server, with records saved.');
  }
  return context;
}

/**
 * The holder's part of /me, or nothing when this server cannot read the records.
 * @param {Server} server
 * @param {Row} session
 */
export async function exerciseForHolder(server, session) {
  try {
    return await locked(server, async () => {
      const context = await requestContext(server);
      return context ? holderExercise(context, session) : {};
    });
  } catch (e) {
    // the rest of the holder's page does not depend on this
    console.error('[portal] exercise details unavailable:', e instanceof Error ? e.message : e);
    return {};
  }
}

/** Completes what is now in the saved records and cancels what is past its deadline, before the admin's list. */
export async function refreshRequests(/** @type {Server} */ server) {
  await locked(server, async () => {
    const context = await requestContext(server);
    if (context) await sweepRequests(context);
  });
}

/**
 * /admin/requests/:id/:action
 * @param {Server} server
 * @param {string} path
 * @param {string} method
 * @param {Row} body
 * @param {string} by who is asking
 * @returns {Promise<Row | null>} null when the path is not one of these routes
 */
export async function adminRequestRoute(server, path, method, body, by) {
  const match = path.match(/^\/admin\/requests\/([A-Za-z0-9_-]{1,80})\/(confirm|complete|reopen|cancel)$/);
  if (!match || method !== 'POST') return null;
  const [, id, action] = match;
  return locked(server, async () => {
    const context = await required(server);
    if (action === 'confirm') {
      const { request, entry } = await confirmPayment(context, id, body, by);
      return { request: withoutNotices(request), entry };
    }
    const run = action === 'complete' ? complete : action === 'reopen' ? reopen : adminCancel;
    return { request: withoutNotices(await run(context, id, body, by)) };
  });
}

/** Whether a stored request went through the checked flow. */
const isTracked = async (/** @type {Server} */ server, /** @type {string} */ id) => (
  !!(await server.store.get('requests', id))?.tracked
);

/**
 * The admin's approval or refusal of a checked request; null when the request is one of the simple ones.
 * @param {Server} server
 * @param {string} id
 * @param {Row} body
 * @param {string} by who is asking
 */
export async function decideTracked(server, id, body, by) {
  if (!await isTracked(server, id)) return null;
  return locked(server, async () => withoutNotices(await decide(await required(server), id, body, by)));
}

/**
 * The holder's quote, request, cancellation and payment report. Null when the simple flow handles the path.
 * @param {Server} server
 * @param {Row} session
 * @param {string} path
 * @param {Row} body
 * @returns {Promise<Row | null>}
 */
export async function holderRequestRoute(server, session, path, body) {
  if (path === '/requests/quote') return { quote: await quoteRequest(await required(server), session, body) };
  if (path === '/requests') {
    return locked(server, async () => {
      const context = await requestContext(server);
      if (context) {
        const { row, repeated } = await createRequest(context, session, body);
        return { request: forHolder(row), repeated };
      }
      if (body.kind === 'cashout') await required(server);
      return null;
    });
  }
  const match = path.match(/^\/requests\/([A-Za-z0-9_.:-]{1,80})\/(cancel|payment)$/);
  if (!match || !await isTracked(server, match[1])) return null;
  const run = match[2] === 'cancel' ? holderCancel : reportPayment;
  return locked(server, async () => (
    { request: forHolder(await run(await required(server), session, match[1], body)) }
  ));
}

/**
 * Cancels every request past its payment deadline, in every company. For a timer: the same happens whenever the
 * holder's page or the admin's list is looked at.
 * @param {Record<string, string | undefined>} env
 * @param {{ store?: any, accounts?: any, now?: number }} [options]
 * @returns {Promise<number>} how many companies were looked at
 */
export async function sweepAllDeadlines(env, { store, accounts, now = Date.now() } = {}) {
  const portal = store || await createStore(env);
  const rows = /** @type {Row[]} */ (await portal.list('requests'));
  const companies = new Set(rows.map((r) => r.value)
    .filter((r) => r.tracked && r.status === 'awaiting_payment').map((r) => r.companyId));
  if (!companies.size) return 0;
  const records = accounts || await createAccountStore(env);
  for (const companyId of companies) {
    try {
      const server = { env, store: portal, now, company: { accounts: records, keys: loadKeys(env), companyId } };
      await refreshRequests(server);
    } catch (e) {
      // the error's text can quote company data
      console.error('[deadlines]', companyId, 'skipped:', /** @type {{ code?: string }} */ (e)?.code || 'error');
    }
  }
  return companies.size;
}

/**
 * Runs sweepAllDeadlines every hour.
 * @param {Record<string, string | undefined>} env
 * @returns {{ stop: () => void }}
 */
export function startDeadlineSweep(env) {
  const run = () => sweepAllDeadlines(env)
    .catch((e) => console.error('[deadlines] check failed:', e?.code || e?.name || 'error'));
  const timer = setInterval(run, 3600000);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
