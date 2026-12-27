// @ts-check
// The key an authenticator app shares with the server, as it is stored: encrypted with the server's data key and tied
// to the account it belongs to. One stored before 1.0.1 is plain; it is read as it is and encrypted at the next
// sign-in, or by `npm run two-step-secrets` (ACCOUNTS.md).
import { encryptBytes, decryptBytes } from './accounts/datakey.js';

const MARK = 'enc1:';
const scope = (/** @type {string} */ owner) => `two-step:${owner}`;

export const isSealed = (/** @type {unknown} */ stored) => typeof stored === 'string' && stored.startsWith(MARK);

/**
 * @param {any} keys the data keys; without them (a holder portal with no data key) the secret stays as it is
 * @param {string} owner the account it belongs to
 * @param {string} secret
 * @returns {string} text, so that two stored values can be compared
 */
export function sealSecret(keys, owner, secret) {
  if (!keys) return secret;
  const sealed = encryptBytes(keys, '', Buffer.from(secret, 'utf8'), scope(owner));
  return MARK + Buffer.from(JSON.stringify(sealed)).toString('base64url');
}

/**
 * @param {any} keys
 * @param {string} owner
 * @param {string} stored
 * @returns {string}
 */
export function openSecret(keys, owner, stored) {
  if (!isSealed(stored)) return stored;
  if (!keys) {
    const missing = new Error('Set DATA_ENCRYPTION_KEY on the server.');
    throw Object.assign(missing, { status: 503, code: 'not_configured' });
  }
  const sealed = JSON.parse(Buffer.from(stored.slice(MARK.length), 'base64url').toString('utf8'));
  return decryptBytes(keys, '', sealed, scope(owner)).toString('utf8');
}

export const accountOwner = (/** @type {{ id: string }} */ user) => `user:${user.id}`;
export const holderOwner = (/** @type {{ email: string }} */ account) => `holder:${account.email}`;
