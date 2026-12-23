// @ts-check
// A portal server with company accounts holding an invented company, for the offer tests. Test support only.
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { encryptJson, loadKeys } from '../api/_lib/accounts/datakey.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import * as svc from '../api/_lib/portal/service.js';

/** @typedef {Record<string, any>} Row */

export const COMPANY = 'co_test';
export const TOKEN = 'test-admin-token-0123456789';
export const BASE_ENV = {
  PORTAL_ADMIN_TOKEN: TOKEN, PORTAL_DEFAULT_COMPANY_ID: COMPANY, APP_ORIGIN: 'https://app.test',
  DATA_ENCRYPTION_KEY: 'ab'.repeat(32),
};

/**
 * @param {Row} data the company as saved
 * @param {{ env?: Record<string, string>, signing?: any, notify?: any }} [options]
 */
export function offerServer(data, { env = {}, signing, notify = null } = {}) {
  const all = { ...BASE_ENV, ...env };
  const keys = loadKeys(all);
  const accounts = /** @type {any} */ (new MemoryAccountStore());
  const store = new MemoryStore();
  // local noon, so that "today" is 23 December in whatever time zone the tests run
  const clock = { now: new Date(2026, 11, 23, 12).getTime() };
  let version = 0;
  /** Saves the company, as the admin's app does. */
  const save = (/** @type {Row} */ next) => {
    version += 1;
    accounts.d.companies[COMPANY] = { id: COMPANY, name: next.company.name, createdAt: 1 };
    accounts.d.data[COMPANY] = { companyId: COMPANY, version, ...encryptJson(keys, COMPANY, next) };
  };
  save(data);
  const call = async (/** @type {string} */ path, { method = 'GET', body = /** @type {Row | undefined} */ (undefined),
    cookie = '', token = '' } = {}) => {
    _resetLimiter();
    const headers = /** @type {Record<string, string>} */ ({ origin: 'https://app.test' });
    if (body) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = `portal_session=${cookie}`;
    if (token) headers.authorization = `Bearer ${token}`;
    const request = new Request('https://app.test/api/portal' + path,
      { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    const deps = /** @type {any} */ ({ store, accounts, signing, now: clock.now, notify, mail: null });
    const response = await handlePortal(request, all, deps);
    return { status: response.status, json: /** @type {any} */ (await response.json()) };
  };
  /** A signed-in holder; returns the session cookie value. */
  const signIn = async (/** @type {string} */ holderId, /** @type {string} */ email) => {
    await svc.publishSnapshots(store, [{ holderId, snapshot: { holder: { id: holderId } } }], clock.now,
      { companyId: COMPANY, defaultCompanyId: COMPANY });
    const invite = await svc.createInvite(store, { holderId, email, name: holderId }, clock.now,
      { companyId: COMPANY, defaultCompanyId: COMPANY });
    const session = await svc.acceptInvite(store, { token: invite.token, password: 'a-long-password' }, clock.now);
    return String(/** @type {Row} */ (session).sessionId);
  };
  return { store, accounts, clock, save, call, signIn };
}
