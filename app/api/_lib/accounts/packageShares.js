// Share links for document packages (server mode). No HTTP here: ../accounts.js serves the owner/admin routes and
// ../packagesPublic.js serves the public /p/<token> route.
//  - One share = one recipient's link to one built package (a zip made in the browser and uploaded here).
//  - The token is 32 random bytes (base64url). Only its SHA-256 is stored; the token is returned once, at creation.
//  - The zip and a small description (package name, company name, file list) are AES-256-GCM ciphertexts with the company
//    id and share id as associated data. They are decrypted only for a request that proves a valid token.
//  - A link works until it expires (default 14 days, at most 90) or is revoked. Revoking deletes the stored zip.
//  - Only owners and admins create, list, read the log of, or revoke shares. Viewers and non-members cannot.
import { createHash, randomBytes } from 'node:crypto';
import { newId } from '../portal/crypto.js';
import { encryptBytes, decryptBytes } from './datakey.js';
import { AccountError, requireRole } from './service.js';

export const DEFAULT_DAYS = 14, MAX_DAYS = 90;
export const MAX_ZIP_BYTES = 150 * 1024 * 1024;
const MANAGE = ['owner', 'admin'];
const DAY = 86400000;
const bad = (m, code = 'invalid_request') => new AccountError(400, code, m);
const zipScope = (id) => `share:${id}:zip`, metaScope = (id) => `share:${id}:meta`;
const clip = (v, n) => String(v ?? '').slice(0, n);
const audit = (store, a, now) => store.addAudit({ companyId: a.companyId, userId: a.userId, action: a.action, detail: a.detail || {}, at: now });

export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const validShareId = (id) => typeof id === 'string' && /^shr_[\w-]{8,24}$/.test(id);

// 'pending' (no zip uploaded yet), 'active', 'expired' or 'revoked'
export function shareStatus(row, now = Date.now()) {
  if (!row) return 'revoked';
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt <= now) return 'expired';
  if (!row.zip && !row.hasZip) return 'pending';
  return 'active';
}
const summary = (row, now, counts = {}) => ({
  id: row.id, packageId: row.packageId, recipientName: row.recipientName, recipientEmail: row.recipientEmail, createdAt: row.createdAt, createdBy: row.createdBy,
  expiresAt: row.expiresAt, revokedAt: row.revokedAt || null, status: shareStatus(row, now), size: row.size || 0, zipSha256: row.zipSha256 || '', ...counts,
});

function cleanMeta(m, recipientName) {
  if (!m || typeof m !== 'object') throw bad('Describe the package: name, company and files.');
  const files = (Array.isArray(m.files) ? m.files : []).slice(0, 500).map(f => ({ name: clip(f?.name, 200), size: Math.max(0, Math.floor(+f?.size || 0)), sha256: /^[0-9a-f]{64}$/.test(f?.sha256) ? f.sha256 : '' })).filter(f => f.name);
  return { packageName: clip(m.packageName, 120), companyName: clip(m.companyName, 160), recipientName: clip(recipientName, 120), note: clip(m.note, 1000), preparedAt: clip(m.preparedAt, 40), zipName: clip(m.zipName, 160).replace(/[^\w.\- ]+/g, '_') || 'package.zip', files };
}

// Step 1: the link exists but serves nothing until its zip is uploaded. -> { share, token } (the token is shown once).
export async function createShare(store, keys, auth, companyId, input, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const packageId = clip(input.packageId, 80); if (!packageId) throw bad('Say which package this link is for.');
  let days = input.days == null || input.days === '' ? DEFAULT_DAYS : Math.floor(+input.days);
  if (!Number.isFinite(days) || days < 1 || days > MAX_DAYS) throw bad(`The link may last 1 to ${MAX_DAYS} days.`);
  const id = newId('shr'), token = newToken();
  const meta = cleanMeta(input.meta, input.recipientName);
  const row = {
    id, companyId, packageId, tokenHash: hashToken(token), recipientName: clip(input.recipientName, 120), recipientEmail: clip(input.recipientEmail, 200),
    createdBy: auth.user.id, createdAt: now, expiresAt: now + days * DAY, revokedAt: null, revokedBy: null, size: null, zipSha256: null, zip: null,
    meta: encryptBytes(keys, companyId, Buffer.from(JSON.stringify(meta), 'utf8'), metaScope(id)),
  };
  await store.putShare(row);
  await audit(store, { companyId, userId: auth.user.id, action: 'package.share_created', detail: { shareId: id, packageId, expiresAt: row.expiresAt } }, now);
  return { share: summary(row, now), token };
}

const CLOSED = () => new AccountError(409, 'share_closed', 'This link has been revoked or has expired.');
// Step 2: store the zip (encrypted). The hash is computed here, not taken from the client.
export async function putShareFile(store, keys, auth, companyId, shareId, bytes, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const row = validShareId(shareId) ? await store.getShare(companyId, shareId) : null;
  if (!row) throw new AccountError(404, 'not_found', 'Share not found.');
  if (row.revokedAt || row.expiresAt <= now) throw CLOSED();
  if (!bytes || !bytes.length) throw bad('The package is empty.');
  if (bytes.length > MAX_ZIP_BYTES) throw new AccountError(413, 'payload_too_large', 'A shared package may be at most 150 MB.');
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw bad('That is not a zip file.', 'unsupported_file');
  const file = { size: bytes.length, zipSha256: createHash('sha256').update(bytes).digest('hex'), zip: encryptBytes(keys, companyId, bytes, zipScope(row.id)) };
  if (!(await store.setShareFile(companyId, row.id, file))) throw CLOSED();
  return { id: row.id, size: bytes.length };
}

export async function revokeShare(store, auth, companyId, shareId, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const row = validShareId(shareId) ? await store.getShare(companyId, shareId) : null;
  if (!row) throw new AccountError(404, 'not_found', 'Share not found.');
  if (await store.revokeShare(companyId, row.id, { at: now, by: auth.user.id })) {
    await audit(store, { companyId, userId: auth.user.id, action: 'package.share_revoked', detail: { shareId: row.id, packageId: row.packageId } }, now);
  }
  return { ok: true, id: row.id };
}

export async function listShares(store, auth, companyId, packageId = '', now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const rows = await store.listShares(companyId, packageId || undefined);
  const out = [];
  for (const r of rows) {
    const log = await store.listShareAccess(companyId, r.id, 1000);
    out.push(summary(r, now, { views: log.filter(a => a.action === 'view').length, downloads: log.filter(a => a.action === 'download').length, lastAccessAt: log[0]?.at || null }));
  }
  return { shares: out };
}
export async function shareLog(store, auth, companyId, shareId) {
  await requireRole(store, auth.user.id, companyId, MANAGE);
  const row = validShareId(shareId) ? await store.getShare(companyId, shareId) : null;
  if (!row) throw new AccountError(404, 'not_found', 'Share not found.');
  return { log: (await store.listShareAccess(companyId, row.id, 500)).map(a => ({ at: a.at, action: a.action, ip: a.ip, userAgent: a.userAgent })) };
}

// ---------------------------------------------------------------- the public side
// token -> the row, or null for anything that is not a live link: wrong format, unknown, revoked, expired, no zip yet.
export async function findLiveShare(store, token, now = Date.now()) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  const row = await store.getShareByTokenHash(hashToken(token));
  return row && shareStatus(row, now) === 'active' ? row : null;
}
// The row again with its zip, or null when the link has been withdrawn since.
export async function withZip(store, row, now = Date.now()) {
  const full = await store.getShare(row.companyId, row.id);
  return shareStatus(full, now) === 'active' ? full : null;
}
export function readShareMeta(keys, row) { return JSON.parse(decryptBytes(keys, row.companyId, row.meta, metaScope(row.id)).toString('utf8')); }
export function readShareZip(keys, row) { return decryptBytes(keys, row.companyId, row.zip, zipScope(row.id)); }
export const recordAccess = (store, row, action, { ip = '', userAgent = '' } = {}, now = Date.now()) => store.addShareAccess({ shareId: row.id, companyId: row.companyId, at: now, action, ip: clip(ip, 64), userAgent: clip(userAgent, 200) });
