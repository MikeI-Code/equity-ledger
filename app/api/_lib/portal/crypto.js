// Hashing and token helpers for the holder portal. Node only (node:crypto).
import { randomBytes, scrypt, createHash, timingSafeEqual } from 'node:crypto';

export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const newId = (prefix) => prefix + '_' + randomBytes(9).toString('base64url');

// Constant-time string comparison (both sides are hashed first so lengths do not leak).
export function safeEqual(a, b) {
  const x = createHash('sha256').update(String(a)).digest(), y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
}

// scrypt N=2^14, r=8, p=1 (~16 MB per hash). Stored as "scrypt$N$r$p$salt$hash".
const N = 16384, R = 8, P = 1, KEYLEN = 32;
const derive = (password, salt, n, r, p) => new Promise((res, rej) => scrypt(password, salt, KEYLEN, { N: n, r, p, maxmem: 256 * n * r }, (e, k) => e ? rej(e) : res(k)));

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(String(password), salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
export async function verifyPassword(password, stored) {
  const [alg, n, r, p, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !hash) return false;
  const key = await derive(String(password), Buffer.from(salt, 'base64url'), +n, +r, +p);
  const want = Buffer.from(hash, 'base64url');
  return key.length === want.length && timingSafeEqual(key, want);
}
// Burn the same time as a real check when the account does not exist, so timing does not reveal it.
let dummy;
export async function dummyVerify(password) { dummy ||= await hashPassword('not-a-real-password'); await verifyPassword(password, dummy); }

// An authenticator code works once. Codes either side of the current one are accepted too, so a few are remembered.
// Changes the account; the caller saves it. -> false when this code was used already
export function useCode(account, code) {
  const used = account.usedCodes || [];
  if (code === account.lastCode || used.includes(code)) return false;
  account.lastCode = code; account.usedCodes = [code, ...used].slice(0, 5);
  return true;
}
