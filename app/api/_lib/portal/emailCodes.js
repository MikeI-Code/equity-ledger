// Sign-in codes sent by email, and "Forgot password". Both need a mail function; without one neither is offered.
//  - A code is 6 random digits, works once and for 10 minutes. Five wrong ones lock the account for 15 minutes.
//  - Someone who uses an authenticator app is never offered a code by email instead: that would make the app pointless.
//  - A reset link works once and for 30 minutes, sets the password only, and signs out every device. The second step stays.
import { randomInt } from 'node:crypto';
import { sha256, randomToken, hashPassword, safeEqual } from './crypto.js';
import { PortalError, checkPassword, normEmail, countCode, signedInFully, startSession, withAccount } from './service.js';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_GAP_MS = 60 * 1000; // asking again sooner does not send another
export const RESET_TTL_MS = 30 * 60 * 1000;
const hashOf = (a, purpose, code) => sha256(`${purpose}:${a.holderId}:${a.emailCode?.salt}:${code}`);

// Emails a new code unless one went out under a minute ago. -> true when one was sent.
export async function sendCode(store, a, purpose, mail, now = Date.now()) {
  if (!mail) throw new PortalError(503, 'email_unavailable', 'Codes cannot be emailed right now. Please contact the company.');
  const code = String(randomInt(0, 1e6)).padStart(6, '0');
  let before = null;
  const saved = await store.change('accounts', a.email, (x) => {
    const cur = x.emailCode;
    if (cur && cur.purpose === purpose && now - cur.sentAt < CODE_GAP_MS) return false;
    before = cur || null;
    x.emailCode = { salt: randomToken(12), purpose, sentAt: now, expiresAt: now + CODE_TTL_MS };
    x.emailCode.hash = hashOf(x, purpose, code);
  });
  if (!saved) return false;
  try {
    await mail({ to: a.email, subject: 'Your Equity Ledger code', text: `Your code is ${code}\n\nIt works once and expires in 10 minutes. Never share it: nobody from the company will ask for it.\n\n${purpose === 'login' ? 'If you are not signing in, someone else may know your password. Use "Forgot password" on the sign-in page to change it.' : 'If you did not ask for this, you can ignore it.'}\n` });
  } catch (e) {
    console.error('[email] code not sent:', e.message);
    await store.change('accounts', a.email, (x) => { if (x.emailCode?.hash !== saved.emailCode.hash) return false; x.emailCode = before; });
    throw new PortalError(503, 'email_failed', 'The code could not be emailed. Try again in a minute.');
  }
  return true;
}
// Checks and uses up a code. The caller saves the account.
export function takeCode(a, purpose, code, now = Date.now()) {
  const c = a.emailCode, plain = String(code || '').replace(/\s/g, '');
  if (!c || c.purpose !== purpose || c.expiresAt < now || !/^\d{6}$/.test(plain) || !safeEqual(c.hash, hashOf(a, purpose, plain))) return false;
  a.emailCode = null; return true;
}

// ---------- choosing emailed codes as the second step ----------
export const startEmailStep = (store, session, mail, now = Date.now()) => withAccount(session.email, async () => {
  const a = await store.get('accounts', session.email);
  if (a.totpSecret || a.emailCodes) throw new PortalError(409, 'already_enabled', 'Two-step sign-in is already on.');
  return { sent: await sendCode(store, a, 'setup', mail, now), email: a.email };
});
export const enableEmailStep = async (store, session, code, now = Date.now()) => {
  let right = false;
  const saved = await store.change('accounts', session.email, (a) => {
    if (a.totpSecret) throw new PortalError(409, 'already_enabled', 'Two-step sign-in is already on.');
    if (a.lockedUntil > now) throw new PortalError(429, 'locked', 'Too many attempts. Try again in 15 minutes.');
    right = takeCode(a, 'setup', code, now);
    if (right) { a.emailCodes = true; a.pendingSecret = null; signedInFully(a); } else countCode(a, now);
  });
  if (!saved || !right) throw new PortalError(400, 'bad_code', 'That code is not right or has expired. Use the newest one we sent.');
  return { ok: true };
};

// ---------- forgot password ----------
// Links are kept with the sessions, marked kind:'reset', so revoking access or changing the password ends them too.
const resetKey = (token) => sha256('reset:' + token);
export async function requestReset(store, email, { mail, portal }, now = Date.now()) {
  const a = await store.get('accounts', normEmail(email)); if (!a) return false;
  const token = randomToken(32), expiresAt = now + RESET_TTL_MS;
  await store.put('sessions', resetKey(token), { kind: 'reset', holderId: a.holderId, email: a.email, createdAt: now, expiresAt }, { holderId: a.holderId, expiresAt });
  await mail({ to: a.email, subject: 'Reset your Equity Ledger password', text: `Someone asked to reset the password for this address. If it was you, open this link within 30 minutes:\n\n${portal}/portal.html#reset=${token}\n\nIt works once. If it was not you, ignore this email: your password has not changed.\n` });
  return true;
}
export async function resetPassword(store, { token, password }, { mail } = {}, now = Date.now()) {
  const BAD = () => new PortalError(400, 'invalid_reset', 'This link has expired or was already used. Ask for a new one.');
  checkPassword(password);
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw BAD();
  const found = await store.get('sessions', resetKey(token)); if (found?.kind !== 'reset') throw BAD();
  const passwordHash = await hashPassword(password);
  return withAccount(found.email, async () => {
    // the link is used up in one step, so that two people holding it cannot both use it
    const r = await store.change('sessions', resetKey(token), (x) => { if (x.usedAt || x.expiresAt < now) return false; x.usedAt = now; });
    const a = r && await store.change('accounts', r.email, (x) => {
      if (x.holderId !== r.holderId) return false;
      x.passwordHash = passwordHash; x.emailCode = null; x.guesses = {};
      if (!x.codeFails) { x.failed = 0; x.lockedUntil = 0; } // a lock from guessing codes stays, or this would be a way round it
    });
    if (!a) throw BAD();
    for (const s of await store.list('sessions', { holderId: a.holderId })) await store.del('sessions', s.key); // every device, and every other link
    if (mail) Promise.resolve(mail({ to: a.email, subject: 'Your Equity Ledger password was changed', text: 'The password for this address was just changed, and every device was signed out.\n\nIf this was not you, contact the company right away.\n' })).catch((e) => console.error('[email] not sent:', e.message));
    if (a.totpSecret || a.emailCodes) return { needsCode: true, email: a.email };
    return startSession(store, a, now);
  });
}
