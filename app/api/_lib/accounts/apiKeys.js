// @ts-check
// Keys for the read API (publicApi.js). They are kept beside the assistant tokens (mcp.js) and work the same way:
// shown once, only the SHA-256 stored, one company, one creator. A key carries its own permissions, and it stops
// working the moment its creator is no longer an owner or admin of the company.
import { sha256, randomToken, newId } from '../portal/crypto.js';
import { AccountError, requireRole, audit } from './service.js';
import { parseRole, isScoped, grants } from '../../../src/accessModel.js';

/** @typedef {import('./store.js').MemoryAccountStore} Store */
/** @typedef {{ user: { id: string, email: string } }} Auth */
/** @typedef {Record<string, any>} Row */

export const KEY_PREFIX = 'elak_';
export const MAX_KEYS = 20;
export const API_AREAS = [
  'captable', 'people', 'awards', 'exercises', 'fundraising', 'valuation', 'settings', 'reports',
];
const MANAGE = ['owner', 'admin'];
const DAY = 24 * 3600 * 1000;
const invalid = (/** @type {string} */ message) => new AccountError(400, 'invalid_request', message);

const statusOf = (/** @type {Row} */ key, /** @type {number} */ now) => {
  if (key.revokedAt) return 'revoked';
  return key.expiresAt && key.expiresAt <= now ? 'expired' : 'active';
};

const published = (/** @type {Row} */ k, /** @type {number} */ now, email = '') => ({
  id: k.id, name: k.name, hint: k.hint, permissions: k.access.permissions, departments: k.access.departments,
  costCenters: k.access.costCenters, drafts: !!k.drafts, createdAt: k.createdAt, expiresAt: k.expiresAt || null,
  lastUsedAt: k.lastUsedAt || null, revokedAt: k.revokedAt || null, status: statusOf(k, now), email,
});

const apiKeys = async (/** @type {Store} */ store, /** @type {string} */ companyId) => (
  (await store.listMcpTokens(companyId)).filter((t) => t.kind === 'api')
);

/** The permissions asked for, checked by the same rules a custom role is, reading only. */
function parseAccess(/** @type {Row} */ input) {
  const { role, problem } = parseRole({ ...input, name: input.name || '' });
  if (!role) throw invalid(problem);
  for (const [area, actions] of Object.entries(role.permissions)) {
    if (!API_AREAS.includes(area) || actions.some((a) => a !== 'view')) {
      throw invalid('A key can only read, and not documents or the team list.');
    }
  }
  const drafts = input.drafts === true;
  if (drafts && (isScoped(role) || !grants(role, 'captable', 'view'))) {
    // the answer to a staged draft reconciles against the whole cap table
    throw invalid('A key that stages drafts needs the cap table permission and no department limit.');
  }
  return { access: role, drafts };
}

function expiry(/** @type {unknown} */ days, /** @type {number} */ now) {
  if (days === undefined || days === null || days === '') return null;
  const count = Number(days);
  if (!Number.isFinite(count) || count < 1 || count > 365) {
    throw invalid('Expiry must be between 1 and 365 days, or left empty for no expiry.');
  }
  return now + Math.round(count * DAY);
}

/**
 * @param {Store} store
 * @param {Auth} auth
 * @param {string} companyId
 * @param {Row} input {name, permissions, departments?, costCenters?, drafts?, expiresInDays?}
 * @param {number} now
 * @returns {Promise<{key: string, record: Row}>} the only time the key itself is returned
 */
export async function createKey(store, auth, companyId, input, now) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const name = String(input.name ?? '').replace(/\p{Cc}/gu, '').trim().slice(0, 80);
  if (!name) throw invalid('Give the key a name, for example the system it is for.');
  const { access, drafts } = parseAccess({ ...input, name });
  const expiresAt = expiry(input.expiresInDays, now);
  if ((await apiKeys(store, companyId)).filter((k) => statusOf(k, now) === 'active').length >= MAX_KEYS) {
    throw invalid(`A company may have at most ${MAX_KEYS} active keys. Revoke one first.`);
  }
  const key = KEY_PREFIX + randomToken(32);
  const record = {
    key: sha256(key), id: newId('ak'), kind: 'api', companyId, userId: auth.user.id, name, access, drafts,
    hint: key.slice(0, KEY_PREFIX.length + 4) + '…', createdAt: now, expiresAt, lastUsedAt: null, revokedAt: null,
  };
  await store.putMcpToken(record);
  const detail = { keyId: record.id, areas: Object.keys(access.permissions), drafts, expiresAt };
  await audit(store, { companyId, userId: auth.user.id, action: 'api.key_created', detail }, now);
  return { key, record: published(record, now, auth.user.email) };
}

/**
 * @param {Store} store
 * @param {Auth} auth
 * @param {string} companyId
 * @param {number} now
 */
export async function listKeys(store, auth, companyId, now) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const emails = new Map((await store.listMembers(companyId)).map((m) => [m.userId, m.email]));
  const keys = await apiKeys(store, companyId);
  return { keys: keys.map((k) => published(k, now, emails.get(k.userId) || '')).reverse() };
}

/**
 * @param {Store} store
 * @param {Auth} auth
 * @param {string} companyId
 * @param {string} keyId
 * @param {number} now
 */
export async function revokeKey(store, auth, companyId, keyId, now) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const found = (await apiKeys(store, companyId)).find((k) => k.id === keyId);
  if (!found) throw new AccountError(404, 'not_found', 'Key not found.');
  if (!found.revokedAt) {
    await store.putMcpToken({ ...found, revokedAt: now });
    await audit(store, { companyId, userId: auth.user.id, action: 'api.key_revoked', detail: { keyId } }, now);
  }
  return { ok: true };
}

/**
 * @param {Store} store
 * @param {string} bearer
 * @param {number} now
 * @returns {Promise<{ok: true, key: Row, user: Row, role: string} | {ok: false, key?: Row, reason: string}>}
 */
export async function authenticateKey(store, bearer, now) {
  if (!bearer.startsWith(KEY_PREFIX) || bearer.length < 20 || bearer.length > 200) {
    return { ok: false, reason: 'malformed' };
  }
  const key = await store.getMcpToken(sha256(bearer));
  if (!key || key.kind !== 'api') return { ok: false, reason: 'unknown' };
  if (statusOf(key, now) !== 'active') return { ok: false, key, reason: statusOf(key, now) };
  const user = await store.getUser(key.userId);
  const member = user && await store.getMembership(key.userId, key.companyId);
  // someone who was removed and invited again makes new keys: those of the earlier membership stay ended
  if (!member || !MANAGE.includes(member.role) || member.createdAt > key.createdAt
    || !(await store.getCompany(key.companyId))) {
    return { ok: false, key, reason: 'creator_lost_access' };
  }
  if (!key.lastUsedAt || now - key.lastUsedAt > 60000) {
    key.lastUsedAt = now;
    // the one field only: writing the whole record back would undo a revocation made since it was read
    await store.touchMcpToken(key.key, now);
  }
  return { ok: true, key, user, role: member.role };
}
