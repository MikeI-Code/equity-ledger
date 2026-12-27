// @ts-check
// Showing that an address is one's own before an account is made for it (ACCOUNTS.md). A code goes to the address and
// has to be typed into the page that asked for it. It is never a link: opening one would let whoever started the
// sign-up in, with the password they chose. Nothing is stored: what the server must remember travels with the page as
// a sealed ticket that only this server can read. Without email on the server there is no code.
import { randomInt } from 'node:crypto';
import { newId, randomToken, safeEqual, sha256 } from '../portal/crypto.js';
import { limited } from '../portal.js';
import { decryptBytes, encryptBytes } from './datakey.js';
import { AccountError } from './service.js';

export const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_GUESSES = 5;
const MAX_MAILS = 5;
const HOUR = 3600000;
const SCOPE = 'sign-up';

const hashOf = (/** @type {{ salt: string, email: string }} */ t, /** @type {string} */ code) => (
  sha256(`sign-up:${t.salt}:${t.email}:${code}`)
);
const wrong = () => new AccountError(400, 'bad_code',
  'That code is not right or has expired. Use the newest one, or start again.');

function open(/** @type {any} */ keys, /** @type {unknown} */ ticket) {
  try {
    const sealed = JSON.parse(Buffer.from(String(ticket).slice(0, 2000), 'base64url').toString('utf8'));
    return JSON.parse(decryptBytes(keys, '', sealed, SCOPE).toString('utf8'));
  } catch {
    return null;
  }
}

async function sendCode(/** @type {any} */ c, /** @type {string} */ email) {
  // counted for each address, and not further while refused, so that nobody can fill a stranger's mailbox
  if (limited('signup-mail:' + email, MAX_MAILS, HOUR, c.now, { countRefused: false })) {
    throw new AccountError(429, 'rate_limited', 'Too many codes were sent to that address. Try again in an hour.');
  }
  const code = String(randomInt(0, 1e6)).padStart(6, '0');
  const ticket = { id: newId('su'), email, salt: randomToken(12), until: c.now + CODE_TTL_MS, hash: '' };
  ticket.hash = hashOf(ticket, code);
  try {
    await c.notify.send(email, 'Your Equity Ledger code', [
      `Your code is ${code}`, '',
      'Type it into the page where you are creating your account. It expires in 15 minutes. Never share it.', '',
      'If you are not creating an account, ignore this email: without the code, no account is made for your address.',
    ].join('\n'));
  } catch (e) {
    console.error('[email] sign-up code not sent:', /** @type {Error} */ (e).message);
    throw new AccountError(503, 'email_failed', 'The code could not be emailed. Try again in a minute.');
  }
  const sealed = encryptBytes(c.keys, '', Buffer.from(JSON.stringify(ticket), 'utf8'), SCOPE);
  return { needsCode: true, email, ticket: Buffer.from(JSON.stringify(sealed)).toString('base64url') };
}

/**
 * @param {{ keys: any, notify: any, body: Record<string, unknown>, now: number }} c
 * @returns {((email: string) => Promise<object | null>) | null} asks for the code, or answers null when the one that
 *   came with the request is right; null as a whole when this server sends no email
 */
export function emailProof(c) {
  if (!c.notify?.send) return null;
  return async (email) => {
    if (!c.body.code) return sendCode(c, email);
    const ticket = open(c.keys, c.body.codeTicket);
    if (!ticket || ticket.email !== email || ticket.until <= c.now) throw wrong();
    if (limited('signup-code:' + ticket.id, MAX_GUESSES, CODE_TTL_MS, c.now)) {
      throw new AccountError(429, 'rate_limited', 'Too many wrong codes. Start again to get a new one.');
    }
    if (!safeEqual(ticket.hash, hashOf(ticket, String(c.body.code).replace(/\s/g, '')))) throw wrong();
    return null;
  };
}
