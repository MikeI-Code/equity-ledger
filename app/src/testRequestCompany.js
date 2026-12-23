// @ts-check
// A portal server with an owner who saves through the real account route, for the request tests. Test support only.
import { handleAccount } from '../api/_lib/accounts.js';
import { decryptJson, loadKeys } from '../api/_lib/accounts/datakey.js';
import { company, tx } from './testCompany.js';
import { BASE_ENV, COMPANY, TOKEN, offerServer } from './testOfferServer.js';
import { accountClient, ORIGIN } from './testAccounts.js';

/** @typedef {Record<string, any>} Row */

const OWNER = 'owner@example.test';

export const grantOf = (/** @type {string} */ id, /** @type {string} */ holderId, /** @type {number} */ shares,
  /** @type {Row} */ more = {}) => tx(id, 'grant', '2024-01-01', {
  holderId, poolId: 'plan', shares, strike: 1, awardType: 'NSO', optionType: 'NSO', label: id.toUpperCase(),
  vestStart: '2022-01-01', months: 12, cliffMonths: 0, ...more,
});

/** An invented company with one plan. */
export function requestCompany(/** @type {Row[]} */ entries, reserve = 2000) {
  const data = company({
    classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
    fmvs: [{ id: 'fmv', date: '2026-06-01', value: 4, type: 'appraisal' }],
    ledger: [tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: reserve }), ...entries],
  });
  data.exerciseSettings = { instructions: 'Invented Bank 000', payDays: 30 };
  return data;
}

/** @param {Row} data as saved */
export async function requestServer(data) {
  const server = offerServer(data);
  const env = { ...BASE_ENV, APP_ORIGIN: ORIGIN, NODE_ENV: 'production', DATABASE_URL: '' };
  const handle = (/** @type {Request} */ req) => handleAccount(req, env,
    { store: server.accounts, portalStore: server.store, now: server.clock.now });
  const client = accountClient(handle, env, server.accounts);
  await client.signUp(OWNER);
  const user = await server.accounts.getUserByEmail(OWNER);
  await server.accounts.putMembership({ userId: user.id, companyId: COMPANY, role: 'owner', createdAt: 1 });

  /** The company as the server holds it now. */
  const saved = async () => {
    const record = await server.accounts.getData(COMPANY);
    return { version: record.version, data: decryptJson(loadKeys(env), COMPANY, record) };
  };
  /** The admin's app adding entries and saving them through PUT /data. */
  const put = async (/** @type {Row[]} */ ...entries) => {
    const now = await saved();
    const next = now.data;
    next.ledger.push(...entries.map((entry) => (
      { ...entry, recorded: new Date(server.clock.now).toISOString(), by: OWNER })));
    // signed in afresh each time: the test clock runs past the end of a session
    const { cookie } = await client.person().post('/login', { email: OWNER, password: 'a-long-password' });
    const res = await client.person(cookie).put(`/companies/${COMPANY}/data`, { data: next, version: now.version }, {});
    if (res.status === 200) data.ledger.splice(0, data.ledger.length, ...next.ledger);
    return res;
  };
  /** An owner's call on the company, signed in afresh. */
  const asOwner = async (/** @type {string} */ path, /** @type {object} */ body) => {
    const { cookie } = await client.person().post('/login', { email: OWNER, password: 'a-long-password' });
    return client.person(cookie).post(`/companies/${COMPANY}${path}`, body);
  };
  const clear = async () => asOwner('/clear', { ifMatch: (await saved()).version });
  const restore = async (/** @type {number} */ version) => (
    asOwner(`/versions/${version}/restore`, { ifMatch: (await saved()).version }));
  /** Empties the company, then saves a whole history into it. */
  const clearAndImport = async (/** @type {Row} */ next) => {
    await clear();
    const { cookie } = await client.person().post('/login', { email: OWNER, password: 'a-long-password' });
    const { version } = await server.accounts.getData(COMPANY);
    return client.person(cookie).put(`/companies/${COMPANY}/data`, { data: next, version, importHistory: true }, {});
  };
  const post = (/** @type {string} */ path, /** @type {object} */ body, /** @type {string} */ cookie) => (
    server.call(path, { method: 'POST', cookie, body: /** @type {any} */ (body) }));
  const admin = (/** @type {string} */ path, /** @type {object} */ body = {}) => (
    server.call(path, { method: 'POST', token: TOKEN, body: /** @type {any} */ (body) }));
  const decide = (/** @type {string} */ id, /** @type {object} */ body) => admin(`/requests/${id}/decide`, body);
  const act = (/** @type {string} */ id, /** @type {string} */ action, /** @type {object} */ body = {}) => (
    admin(`/admin/requests/${id}/${action}`, body));
  /** Quote, sign and send; returns the request id. */
  const ask = async (/** @type {string} */ cookie, /** @type {Row} */ choice) => {
    const { quote } = (await post('/requests/quote', choice, cookie)).json;
    const sent = await post('/requests', { ...choice, name: 'Signed Name', termsHash: quote.termsHash }, cookie);
    return String(sent.json.request.id);
  };
  const row = async (/** @type {string} */ id) => /** @type {Row} */ (await server.store.get('requests', id));
  return { ...server, data, saved, put, restore, clear, clearAndImport, post, admin, decide, act, ask, row };
}
