// Encryption at rest for company data: AES-256-GCM, 12-byte random IV, 16-byte tag, company id as AAD
// (so a ciphertext copied onto another company's row will not decrypt). Node only.
//
// DATA_ENCRYPTION_KEY: 32 bytes as 64 hex characters or base64/base64url. Required in production.
// DATA_ENCRYPTION_KEYS_OLD: optional comma-separated older keys, tried for decryption only (key rotation).
// Outside production with no key, a random dev key is created once in server/.account-dev-key (mode 0600).
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { assertReadableFormat } from './dataFormat.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export function parseKey(s) {
  s = String(s || '').trim();
  if (!s) return null;
  let b = null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) b = Buffer.from(s, 'hex');
  else { try { b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); } catch { b = null; } }
  if (!b || b.length !== 32) throw Object.assign(new Error('DATA_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64).'), { status: 503, code: 'not_configured' });
  return b;
}
export const keyId = (key) => createHash('sha256').update(key).digest('hex').slice(0, 12);

export const isProduction = (env) => env.NODE_ENV === 'production' || !!env.VERCEL;

// -> {current:{id,key}, all: Map(id -> key)}. Throws in production when no key is set.
const cache = new Map();
export function loadKeys(env = process.env) {
  const ck = [env.DATA_ENCRYPTION_KEY || '', env.DATA_ENCRYPTION_KEYS_OLD || '', env.ACCOUNT_DEV_KEY_FILE || '', isProduction(env)].join('|');
  if (cache.has(ck)) return cache.get(ck);
  let key = parseKey(env.DATA_ENCRYPTION_KEY);
  if (!key) {
    if (isProduction(env)) throw Object.assign(new Error('Set DATA_ENCRYPTION_KEY (32 bytes, hex or base64) on the server.'), { status: 503, code: 'not_configured' });
    const file = env.ACCOUNT_DEV_KEY_FILE || fileURLToPath(new URL('../../../server/.account-dev-key', import.meta.url));
    try { key = parseKey(readFileSync(file, 'utf8')); } catch { /* none yet */ }
    if (!key) { key = randomBytes(32); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, key.toString('hex'), { mode: 0o600 }); }
  }
  const all = new Map([[keyId(key), key]]);
  for (const s of String(env.DATA_ENCRYPTION_KEYS_OLD || '').split(',').map(x => x.trim()).filter(Boolean)) { const k = parseKey(s); all.set(keyId(k), k); }
  const out = { current: { id: keyId(key), key }, all };
  cache.set(ck, out);
  return out;
}

// value -> {ciphertext, iv, tag, keyId} (all base64 strings except keyId)
export function encryptJson(keys, companyId, value) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keys.current.key, iv);
  c.setAAD(Buffer.from('company:' + companyId));
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(value ?? null), 'utf8')), c.final()]);
  return { ciphertext: ct.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), keyId: keys.current.id };
}
export function decryptJson(keys, companyId, rec) {
  // every reader of company data comes through here, so a newer format is refused in one place
  return assertReadableFormat(openJson(keys, companyId, rec));
}
function openJson(keys, companyId, rec) {
  const candidates = rec.keyId && keys.all.has(rec.keyId) ? [keys.all.get(rec.keyId)] : [...keys.all.values()];
  for (const key of candidates) {
    try {
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(rec.iv, 'base64'));
      d.setAAD(Buffer.from('company:' + companyId));
      d.setAuthTag(Buffer.from(rec.tag, 'base64'));
      const pt = Buffer.concat([d.update(Buffer.from(rec.ciphertext, 'base64')), d.final()]);
      return JSON.parse(pt.toString('utf8'));
    } catch { /* try the next key */ }
  }
  throw Object.assign(new Error('Company data could not be decrypted (wrong key or tampered data).'), { status: 500, code: 'decrypt_failed' });
}

// Binary files (signed PDFs). The AAD starts with the company id, so another company's ciphertext will not open.
// bytes -> {ciphertext, iv, tag, keyId} (base64 strings except keyId). `scope` extends the AAD, e.g. 'sign:ENV:signed'.
export function encryptBytes(keys, companyId, bytes, scope = '') {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keys.current.key, iv);
  c.setAAD(Buffer.from('company:' + companyId + (scope ? '|' + scope : '')));
  const ct = Buffer.concat([c.update(Buffer.from(bytes)), c.final()]);
  return { ciphertext: ct.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), keyId: keys.current.id };
}
export function decryptBytes(keys, companyId, rec, scope = '') {
  const candidates = rec.keyId && keys.all.has(rec.keyId) ? [keys.all.get(rec.keyId)] : [...keys.all.values()];
  for (const key of candidates) {
    try {
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(rec.iv, 'base64'));
      d.setAAD(Buffer.from('company:' + companyId + (scope ? '|' + scope : '')));
      d.setAuthTag(Buffer.from(rec.tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(rec.ciphertext, 'base64')), d.final()]);
    } catch { /* try the next key */ }
  }
  throw Object.assign(new Error('File could not be decrypted (wrong key, wrong company or tampered data).'), { status: 500, code: 'decrypt_failed' });
}
