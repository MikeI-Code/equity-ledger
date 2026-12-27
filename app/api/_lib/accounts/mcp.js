// AI assistant access (MCP): personal access tokens and pending imports. No HTTP here: ../accounts.js serves the
// token and import routes for the app, ../mcp.js serves /api/mcp for assistants.
//  - A token looks like "elmcp_<43 random chars>", is shown once, and only its SHA-256 is stored (same as sessions).
//  - Each token is for one company and one member. Its scope is 'read' or 'draft', and a token can never do more than
//    the member's role allows *now*: draft needs owner/admin, and that is checked again on every call.
//  - Pending imports are drafts an assistant staged. The payload is encrypted per company (AES-256-GCM, AAD
//    "company:<id>|mcp-import:<import id>"), and nothing in it touches company data until a person accepts it in the app.
import { sha256, randomToken, newId } from '../portal/crypto.js';
import { encryptBytes, decryptBytes } from './datakey.js';
import { AccountError, requireRole, ROLES } from './service.js';

export const TOKEN_PREFIX = 'elmcp_';
export const SCOPES = ['read', 'draft'];
export const MAX_TOKENS_PER_USER = 20;
export const MAX_PENDING = 20;
export const MAX_PENDING_BYTES = 5 * 1024 * 1024;
const WRITE = ['owner', 'admin'];
const DAY = 24 * 3600 * 1000;
const bad = (m) => new AccountError(400, 'invalid_request', m);
const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
const audit = (store, a, now) => store.addAudit({ companyId: a.companyId || null, userId: a.userId || null, action: a.action, detail: a.detail || {}, at: now });

const status = (t, now) => t.revokedAt ? 'revoked' : t.expiresAt && t.expiresAt <= now ? 'expired' : 'active';
const pub = (t, now, email = '') => ({ id: t.id, name: t.name, scope: t.scope, hint: t.hint, createdAt: t.createdAt, expiresAt: t.expiresAt || null, lastUsedAt: t.lastUsedAt || null, revokedAt: t.revokedAt || null, status: status(t, now), userId: t.userId, email });

// ---------- tokens (managed by a signed-in member) ----------
// API keys (apiKeys.js) share the table and are never listed, counted or revoked here
const assistantTokens = async (store, companyId) => (await store.listMcpTokens(companyId)).filter(t => t.kind !== 'api');
export async function createToken(store, auth, companyId, { name, scope, expiresInDays }, now = Date.now()) {
  const m = await requireRole(store, auth.user.id, companyId, ROLES);
  name = cleanName(name); scope = String(scope || 'read');
  if (!name) throw bad('Give the token a name, for example the assistant or computer it is for.');
  if (!SCOPES.includes(scope)) throw bad('Scope must be "read" or "draft".');
  if (scope === 'draft' && !WRITE.includes(m.role)) throw new AccountError(403, 'forbidden', 'A token cannot do more than your own role. Viewers can only create read-only tokens.');
  let expiresAt = null;
  if (expiresInDays !== undefined && expiresInDays !== null && expiresInDays !== '') {
    const d = Number(expiresInDays);
    if (!Number.isFinite(d) || d < 1 || d > 365) throw bad('Expiry must be between 1 and 365 days, or left empty for no expiry.');
    expiresAt = now + Math.round(d * DAY);
  }
  const mine = (await assistantTokens(store, companyId)).filter(t => t.userId === auth.user.id && status(t, now) === 'active');
  if (mine.length >= MAX_TOKENS_PER_USER) throw bad(`You already have ${MAX_TOKENS_PER_USER} active tokens for this company. Revoke one first.`);
  const token = TOKEN_PREFIX + randomToken(32);
  const rec = { key: sha256(token), id: newId('mt'), companyId, userId: auth.user.id, name, scope, hint: token.slice(0, TOKEN_PREFIX.length + 4) + '…', createdAt: now, expiresAt, lastUsedAt: null, revokedAt: null };
  await store.putMcpToken(rec);
  await audit(store, { companyId, userId: auth.user.id, action: 'mcp.token_created', detail: { tokenId: rec.id, name, scope, expiresAt } }, now);
  return { token, record: pub(rec, now, auth.user.email) };
}
// Members see their own tokens; owners and admins see everyone's for the company.
export async function listTokens(store, auth, companyId, now = Date.now()) {
  const m = await requireRole(store, auth.user.id, companyId, ROLES);
  const emails = new Map((await store.listMembers(companyId)).map(x => [x.userId, x.email]));
  const all = (await assistantTokens(store, companyId)).filter(t => WRITE.includes(m.role) || t.userId === auth.user.id);
  return { tokens: all.map(t => pub(t, now, emails.get(t.userId) || '')).reverse(), role: m.role };
}
export async function revokeToken(store, auth, companyId, tokenId, now = Date.now()) {
  const m = await requireRole(store, auth.user.id, companyId, ROLES);
  const t = (await assistantTokens(store, companyId)).find(x => x.id === tokenId);
  if (!t || (t.userId !== auth.user.id && !WRITE.includes(m.role))) throw new AccountError(404, 'not_found', 'Token not found.');
  if (!t.revokedAt) { await store.putMcpToken({ ...t, revokedAt: now }); await audit(store, { companyId, userId: auth.user.id, action: 'mcp.token_revoked', detail: { tokenId: t.id, name: t.name } }, now); }
  return { ok: true };
}

// ---------- using a token ----------
// -> { ok: true, token, user, role, canDraft } | { ok: false, reason, token? }. Reasons: malformed, unknown, revoked, expired,
// no_longer_member (the member left, was removed, or the company is gone).
export async function authenticateToken(store, bearer, now = Date.now()) {
  if (typeof bearer !== 'string' || !bearer.startsWith(TOKEN_PREFIX) || bearer.length < 20 || bearer.length > 200) return { ok: false, reason: 'malformed' };
  const t = await store.getMcpToken(sha256(bearer));
  if (!t) return { ok: false, reason: 'unknown' };
  if (t.revokedAt) return { ok: false, reason: 'revoked', token: t };
  if (t.expiresAt && t.expiresAt <= now) return { ok: false, reason: 'expired', token: t };
  const user = await store.getUser(t.userId);
  const m = user && await store.getMembership(t.userId, t.companyId);
  // a token belongs to the membership it was made in: being invited again does not bring it back
  if (!m || m.createdAt > t.createdAt || !(await store.getCompany(t.companyId))) return { ok: false, reason: 'no_longer_member', token: t };
  // the tools read the whole company, so a token made before the move to a custom role stops working
  if (!ROLES.includes(m.role)) return { ok: false, reason: 'role_has_no_assistant_access', token: t };
  // the one field only: writing the whole record back would undo a revocation made since it was read
  if (!t.lastUsedAt || now - t.lastUsedAt > 60000) { t.lastUsedAt = now; await store.touchMcpToken(t.key, now); }
  return { ok: true, token: t, user, role: m.role, canDraft: t.scope === 'draft' && WRITE.includes(m.role) };
}

// ---------- pending imports ----------
const scopeOf = (id) => 'mcp-import:' + id;
export async function stagePending(store, keys, who, companyId, { kind, target, payload, counts, extra }, now = Date.now()) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  if (bytes.length > MAX_PENDING_BYTES) throw new AccountError(413, 'payload_too_large', 'This import is larger than 5 MB. Stage it in smaller parts.');
  if ((await store.listPending(companyId)).length >= MAX_PENDING) throw bad(`There are already ${MAX_PENDING} pending imports. Ask an owner or admin to accept or discard some.`);
  const id = newId('imp');
  const enc = encryptBytes(keys, companyId, bytes, scopeOf(id));
  const meta = { kind, target, createdBy: who.user.id, createdByEmail: who.user.email, tokenId: who.token.id, tokenName: who.token.name, counts: counts || {}, ...(extra || {}) };
  await store.putPending({ id, companyId, createdAt: now, meta, ...enc });
  return { id, createdAt: now, meta };
}
const pubPending = (p) => ({ id: p.id, createdAt: p.createdAt, kind: p.meta.kind, target: p.meta.target, by: p.meta.createdByEmail || '', via: p.meta.tokenName || '', counts: p.meta.counts || {} });
export async function listPendingImports(store, auth, companyId) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  return { imports: (await store.listPending(companyId)).map(pubPending).reverse() };
}
export async function getPendingImport(store, keys, auth, companyId, id) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const p = await store.getPending(companyId, String(id));
  if (!p) throw new AccountError(404, 'not_found', 'Pending import not found. It may have been accepted or discarded already.');
  return { ...pubPending(p), payload: JSON.parse(decryptBytes(keys, companyId, p, scopeOf(p.id)).toString('utf8')) };
}
// action 'accept' is called by the app after it has applied the import; 'discard' removes it without applying.
// A 'signed' import (signedImport.js) is a batch of imported signed envelopes: accepting files the ones listed in body.keep and deletes the
// others, discarding deletes all of them. The files are settled before the pending row is removed, so a failure leaves it to try again.
export async function resolvePendingImport(store, auth, companyId, id, action, now = Date.now(), body = {}, keys = null) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const p = await store.getPending(companyId, String(id));
  if (p && p.meta.kind === 'signed') {
    const { settleSignedBatch } = await import('./signedImport.js');
    await settleSignedBatch(store, auth, companyId, p.id, p.meta.signedImportIds || [], action === 'accept' && Array.isArray(body.keep) ? body.keep.map(String) : []);
  }
  if (p && p.meta.kind === 'formation') {
    // a staged formation import's documents were stored with status 'pending': accept files them, discard deletes them
    const { settleFormationBatch } = await import('./formationImport.js');
    await settleFormationBatch(store, keys, auth, companyId, p.id, p.meta.formationDocIds || [], action === 'accept' ? 'accept' : 'discard', now, action === 'accept' ? body?.docIds : []);
  }
  if (!p || !(await store.deletePending(companyId, p.id))) throw new AccountError(404, 'not_found', 'Pending import not found. It may have been accepted or discarded already.');
  await audit(store, { companyId, userId: auth.user.id, action: action === 'accept' ? 'mcp.import_accepted' : 'mcp.import_discarded', detail: { importId: p.id, kind: p.meta.kind, target: p.meta.target, via: p.meta.tokenName || '', counts: p.meta.counts || {} } }, now);
  return { ok: true };
}
