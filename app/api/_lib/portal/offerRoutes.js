// @ts-check
// The portal's offer routes: what they need from the server, and which of them answers a path.
import { normalizeData } from '../../../src/model.js';
import { decryptJson } from '../accounts/datakey.js';
import { portalRefreshEnvelope } from '../bridge.js';
import { createSigningStore, signingServerMode } from '../signing/store.js';
import { adminOffers, answerOffer, holderOffers, notifyOffers, refreshNotice, rejectAnswer } from './offers.js';
import { withCompanyLock } from '../companyLock.js';
import { PortalError } from './service.js';

/** @typedef {Record<string, any>} Row */

/**
 * @typedef {object} Server
 * @property {Record<string, string | undefined>} env
 * @property {any} store the portal store
 * @property {{ accounts: any, keys: object, companyId: string } | null} company as uploads see it, or null
 * @property {any} [signing] a signing store to use instead of the environment's
 * @property {number} now
 */

/** The offer context, or null when this server cannot read the company's records. */
export async function offerContext(/** @type {Server} */ { env, store, company, signing, now }) {
  if (!company) return null;
  const record = await company.accounts.getData(company.companyId);
  const data = record && normalizeData(decryptJson(company.keys, company.companyId, record));
  if (!data?.ledger) return null;
  const signingOn = !!(env.SIGNUDOC_URL && env.SIGNUDOC_API_KEY);
  const envelopes = signing || (signingOn && signingServerMode(env) ? await createSigningStore(env) : null);
  return {
    store, data, company, companyId: company.companyId, now, signingOn, signing: envelopes, events: { env, now },
    refresh: envelopes
      ? (/** @type {string} */ id) => portalRefreshEnvelope(env, envelopes, id, now) : undefined,
  };
}

async function required(/** @type {Server} */ server) {
  const context = await offerContext(server);
  if (!context) {
    throw new PortalError(503, 'not_configured', 'Offers need company accounts on the server, with records saved.');
  }
  return context;
}

/**
 * The holder's offers for /me; none when this server cannot read the records.
 * @param {Server} server
 * @param {Row} session
 */
export async function offersForHolder(server, session) {
  try {
    const context = await offerContext(server);
    return context ? await holderOffers(context, session) : [];
  } catch (e) {
    // the rest of the holder's page does not depend on this
    console.error('[portal] offers unavailable:', e instanceof Error ? e.message : e);
    return [];
  }
}

/**
 * @param {Server} server
 * @param {Row} session
 * @param {string} grantId
 * @param {Row} body
 */
export async function answerForHolder(server, session, grantId, body) {
  // the signing service is asked first: nothing may wait for it while the company is locked
  await refreshNotice(await required(server), session, grantId);
  return withCompanyLock(server.store, server.company?.companyId, async () => (
    { answer: await answerOffer({ ...await required(server), refresh: undefined }, session, grantId, body) }
  ));
}

/**
 * @param {Server} server
 * @param {string} path
 * @param {string} method
 * @param {Row} body
 * @param {string} by who is asking
 * @returns {Promise<Row | null>} null when the path is not an offer route
 */
export async function adminOfferRoute(server, path, method, body, by) {
  const locked = (/** @type {() => Promise<Row>} */ change) => (
    withCompanyLock(server.store, server.company?.companyId, change)
  );
  if (path === '/admin/offers' && method === 'GET') return locked(async () => adminOffers(await required(server)));
  if (path === '/admin/offers/notify' && method === 'POST') return notifyOffers(await required(server), body);
  const match = path.match(/^\/admin\/offers\/([A-Za-z0-9_.:-]{1,80})\/reject$/);
  if (match && method === 'POST') return locked(async () => rejectAnswer(await required(server), match[1], by));
  return null;
}
