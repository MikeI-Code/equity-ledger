// Server-side accounts and companies over an account store (store.js). No HTTP here: ../accounts.js calls these.
// Rules that matter:
//  - Every company read/write goes through requireRole(userId, companyId, ...) which looks up the membership
//    server-side. No membership -> 404 (the same answer as a company that does not exist, so ids cannot be probed).
//  - viewer = read only; admin = write data, rename, manage admins/viewers; owner = everything incl. delete.
//  - Session ids, second-step tickets and invite tokens are random 256-bit values; only SHA-256 is stored.
//  - Passwords: scrypt (shared with the holder portal). 5 wrong passwords or codes -> 15 minute lockout. Every guess is
//    counted before it is checked, so guesses sent together count one by one.
//  - An account changes only through store.changeUser, which works on the record as it is at that moment. What was
//    checked before (a password, a code) is compared again there.
//  - Company data is encrypted at rest (datakey.js) with the company id as AAD; writes are compare-and-set on version.
import { sha256, randomToken, newId, hashPassword, verifyPassword, dummyVerify, safeEqual, useCode } from '../portal/crypto.js';
import { newSecret, otpauthUri, verifyTotp } from '../../../src/totp.js';
import { encryptJson, decryptJson } from './datakey.js';
import { stampFormat } from './dataFormat.js';
import { ConflictError } from './store.js';
import { checkNewCompany } from '../../../src/ledgerCheck.js';
import { refused, refusalDetail } from './ledgerWrites.js';
import { withCompanyLock } from '../companyLock.js';
import { openSecret, sealSecret, isSealed, accountOwner } from '../twoStepSecret.js';

export class AccountError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; if (extra) this.extra = extra; }
}
const bad = (m, code = 'invalid_request') => new AccountError(400, code, m);

export const SESSION_IDLE_MS = 12 * 3600 * 1000;
export const SESSION_MAX_MS = 7 * 24 * 3600 * 1000;
export const TICKET_TTL_MS = 5 * 60 * 1000;
export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
export const MAX_FAILS = 5;
export const LOCK_MS = 15 * 60 * 1000;
export const MIN_PASSWORD = 10;
export const MAX_DATA_BYTES = 5 * 1024 * 1024;
export const ROLES = ['owner', 'admin', 'viewer'];

export const normEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 254;
export const validId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(s);
const checkPassword = (p) => { if (typeof p !== 'string' || p.length < MIN_PASSWORD) throw bad(`Use at least ${MIN_PASSWORD} characters for the password.`); if (p.length > 200) throw bad('That password is too long.'); };
const cleanName = (s, max = 120) => String(s || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
export const audit = (store, a, now) => store.addAudit({ companyId: a.companyId || null, userId: a.userId || null, action: a.action, detail: a.detail || {}, at: now });
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name });

// ---------- sign-up ----------
// SIGNUP=off closes sign-up, except: the very first user (with SETUP_TOKEN when that is set), and someone
// holding a live company invitation for that same email.
export async function signupStatus(store, env) {
  const n = await store.countUsers();
  if (n === 0) return { open: true, firstUser: true, needsSetupToken: !!env.SETUP_TOKEN };
  return { open: String(env.SIGNUP || '').toLowerCase() !== 'off', firstUser: false, needsSetupToken: false };
}
const IN_USE = () => new AccountError(409, 'email_in_use', 'An account with this email already exists. Sign in instead.');
// prove: asks for a code sent to the address; answers null once it is right. None on a server without email.
export async function signUp(store, env, { name, email, password, setupToken, inviteToken }, now = Date.now(), meta = {}, prove = null) {
  email = normEmail(email);
  if (!validEmail(email)) throw bad('Enter a valid email address.');
  checkPassword(password);
  const st = await signupStatus(store, env);
  if (st.firstUser && st.needsSetupToken && !safeEqual(String(setupToken || ''), env.SETUP_TOKEN)) throw new AccountError(403, 'setup_token_required', 'The first account needs the setup token from the server configuration.');
  if (!st.open) {
    const inv = inviteToken ? await liveInvite(store, inviteToken, now).catch(() => null) : null;
    if (!inv || inv.email !== email) throw new AccountError(403, 'signup_closed', 'Sign-up is closed on this server. Ask an administrator for an invitation.');
  }
  if (await store.getUserByEmail(email)) throw IN_USE();
  // whoever sets up the server holds it already, and its email may not work yet
  const waiting = prove && !st.firstUser ? await prove(email) : null;
  if (waiting) return waiting;
  const user = { id: newId('u'), email, name: cleanName(name) || email, passwordHash: await hashPassword(password), totpSecret: null, pendingSecret: null, recovery: [], lastCode: null, failed: 0, lockedUntil: 0, createdAt: now, lastLogin: now, ...(prove && !st.firstUser ? { emailProvenAt: now } : {}) };
  try {
    // two people setting up a new server at once: the second one is no longer the first
    if (st.firstUser) await withCompanyLock(store, 'first-user', async () => { if (await store.countUsers()) throw new AccountError(409, 'try_again', 'Someone else just set up this server. Try again.'); await store.insertUser(user); });
    else await store.insertUser(user);
  } catch (e) { if (e instanceof ConflictError) throw IN_USE(); throw e; }
  await audit(store, { userId: user.id, action: 'account.signup' }, now);
  return { user: publicUser(user), session: await startSession(store, user, now, meta) };
}

// ---------- sessions: 12 h idle, 7 days absolute, stored server-side ----------
export async function startSession(store, user, now = Date.now(), { ua = '', ip = '' } = {}) {
  const id = randomToken(32);
  const s = { key: sha256(id), publicId: newId('s'), userId: user.id, createdAt: now, lastSeenAt: now, expiresAt: now + SESSION_MAX_MS, ua: String(ua).slice(0, 200), ip: String(ip).slice(0, 64) };
  await store.putSession(s);
  // a password change ends every other session: also one that was being made for the old password at that moment
  if ((await store.getUser(user.id))?.passwordHash !== user.passwordHash) { await store.deleteSession(s.key); throw BAD_LOGIN(); }
  return { sessionId: id, expiresAt: s.expiresAt, publicId: s.publicId };
}
// -> {user, session} | null
export async function getAuth(store, sessionId, now = Date.now()) {
  if (typeof sessionId !== 'string' || sessionId.length < 20 || sessionId.length > 200) return null;
  const key = sha256(sessionId);
  const s = await store.getSession(key);
  if (!s) return null;
  if (s.expiresAt <= now || s.lastSeenAt + SESSION_IDLE_MS <= now) { await store.deleteSession(key); return null; }
  const user = await store.getUser(s.userId);
  if (!user) { await store.deleteSession(key); return null; }
  if (now - s.lastSeenAt > 60000) { s.lastSeenAt = now; await store.touchSession(key, now); }
  return { user, session: s };
}
export const endSession = (store, sessionId) => typeof sessionId === 'string' && sessionId.length <= 200 ? store.deleteSession(sha256(sessionId)) : null;
export async function listSessions(store, auth, now = Date.now()) {
  return (await store.listSessions(auth.user.id)).filter(s => s.expiresAt > now && s.lastSeenAt + SESSION_IDLE_MS > now)
    .map(s => ({ id: s.publicId, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: Math.min(s.expiresAt, s.lastSeenAt + SESSION_IDLE_MS), ua: s.ua, ip: s.ip, current: s.key === auth.session.key }))
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}
export async function revokeSession(store, auth, publicId, now = Date.now()) {
  const s = (await store.listSessions(auth.user.id)).find(x => x.publicId === publicId);
  if (!s) throw new AccountError(404, 'not_found', 'Session not found.'); // only ever the caller's own sessions
  await store.deleteSession(s.key);
  await audit(store, { userId: auth.user.id, action: 'account.session_revoked' }, now);
  return { ok: true, current: s.key === auth.session.key };
}

// ---------- sign-in ----------
const BAD_LOGIN = () => new AccountError(401, 'bad_credentials', 'Email or password is incorrect.');
const LOCKED = () => new AccountError(429, 'locked', 'Too many attempts. Try again in 15 minutes.');
const loginFailed = (store, userId, now) => audit(store, { userId, action: 'account.login_failed' }, now);

// Guesses at the sign-in page and guesses made inside a session are counted apart: a stranger guessing at the sign-in
// page must not keep the signed-in owner from changing the password.
const SIGN_IN = { n: 'failed', until: 'lockedUntil' }, IN_SESSION = { n: 'confirmFailed', until: 'confirmLockedUntil' };

// Counts one guess, before it is checked. -> the account as it is now
async function countGuess(store, userId, now, c = SIGN_IN) {
  const user = await store.changeUser(userId, (u) => {
    if (u[c.until] > now) throw LOCKED();
    u[c.until] = 0; u[c.n] = (u[c.n] || 0) + 1;
    if (u[c.n] >= MAX_FAILS) { u[c.until] = now + LOCK_MS; u[c.n] = 0; }
  });
  if (!user) throw BAD_LOGIN();
  return user;
}
// The guess was right, but the sign-in is not finished: take back that one guess and nothing else.
const uncountGuess = (store, counted, c = SIGN_IN) => store.changeUser(counted.id, (u) => {
  if (counted[c.until] && u[c.until] === counted[c.until]) { u[c.until] = 0; u[c.n] = MAX_FAILS - 1; } else u[c.n] = Math.max(0, (u[c.n] || 0) - 1);
});
/** Whether the password and the authenticator are still the ones that were checked. */
const sameLogin = (a, b) => a.passwordHash === b.passwordHash && (a.totpSecret || null) === (b.totpSecret || null);

async function succeed(store, checked, now, meta, use = () => true) {
  const user = await store.changeUser(checked.id, (u) => {
    if (!sameLogin(u, checked) || !use(u)) return false;
    u.failed = 0; u.lockedUntil = 0; u.lastLogin = now;
  });
  if (!user) return null;
  const session = await startSession(store, user, now, meta);
  await audit(store, { userId: user.id, action: 'account.login' }, now);
  return { user: publicUser(user), session };
}

// The second step belongs to the password that was given: changing the password ends it.
const ticketFor = (user) => sha256('ticket:' + user.passwordHash);
export async function startSecondStep(store, user, now) {
  const ticket = randomToken(32);
  await store.putTicket({ key: sha256(ticket), userId: user.id, kind: 'mfa', login: ticketFor(user), expiresAt: now + TICKET_TTL_MS });
  return ticket;
}

// -> {user, session} | {needsCode, ticket}
export async function login(store, { email, password }, now = Date.now(), meta = {}) {
  const found = await store.getUserByEmail(normEmail(email));
  if (!found) { await dummyVerify(String(password || '')); throw BAD_LOGIN(); }
  const user = await countGuess(store, found.id, now);
  if (!(await verifyPassword(String(password || ''), user.passwordHash))) { await loginFailed(store, user.id, now); throw BAD_LOGIN(); }
  if (user.totpSecret) {
    await uncountGuess(store, user);
    return { needsCode: true, ticket: await startSecondStep(store, user, now) };
  }
  const done = await succeed(store, user, now, meta);
  if (!done) throw BAD_LOGIN();
  return done;
}
// Second step: an authenticator code (each works once) or a backup code (each works once).
export async function verifySecondStep(store, keys, { ticket, code }, now = Date.now(), meta = {}) {
  const EXPIRED = () => new AccountError(401, 'ticket_expired', 'Start again from the sign-in page.');
  const key = sha256(String(ticket || ''));
  const t = typeof ticket === 'string' && ticket.length <= 200 ? await store.getTicket(key) : null;
  if (!t || t.kind !== 'mfa' || t.expiresAt <= now) throw EXPIRED();
  const found = await store.getUser(t.userId);
  if (!found?.totpSecret || t.login !== ticketFor(found)) throw EXPIRED();
  const user = await countGuess(store, t.userId, now);
  const c = String(code || '').trim(), plain = c.replace(/\s/g, ''), backup = sha256(c.toUpperCase().replace(/[\s-]/g, ''));
  const byApp = /^\d{6}$/.test(plain);
  // using a code up is part of the same step that signs in, so a code sent twice at once works once
  const use = byApp ? (u) => useCode(u, plain) : (u) => {
    const i = (u.recovery || []).indexOf(backup);
    if (i >= 0) u.recovery.splice(i, 1);
    return i >= 0;
  };
  const done = (byApp ? await verifyTotp(openSecret(keys, accountOwner(user), user.totpSecret), plain, now) : !!c) && await succeed(store, user, now, meta, (u) => {
    if (!use(u)) return false;
    if (!isSealed(u.totpSecret)) u.totpSecret = sealSecret(keys, accountOwner(u), u.totpSecret);
    return true;
  });
  if (!done) { await loginFailed(store, user.id, now); throw new AccountError(401, 'bad_code', 'That code is not right. Check your authenticator app and try again.'); }
  await store.deleteTicket(key);
  return done;
}

// ---------- account settings ----------
export function me(auth) {
  const u = auth.user;
  return { user: publicUser(u), twoStep: { enabled: !!u.totpSecret, backupLeft: (u.recovery || []).length } };
}
// Checks the signed-in person's password; five wrong ones stop it for 15 minutes. -> the account as it was checked
async function confirmPassword(store, auth, password, message, now) {
  const u = await countGuess(store, auth.user.id, now, IN_SESSION);
  if (await verifyPassword(String(password || ''), u.passwordHash)) return u;
  await loginFailed(store, u.id, now);
  throw new AccountError(401, 'bad_credentials', message);
}
const CHANGED = () => new AccountError(409, 'account_changed', 'Your account changed in the meantime. Try again.');

export async function changePassword(store, auth, { current, password }, now = Date.now()) {
  const u = await confirmPassword(store, auth, current, 'Your current password is not right.', now);
  try { checkPassword(password); } catch (e) { await uncountGuess(store, u, IN_SESSION); throw e; }
  const passwordHash = await hashPassword(password);
  const saved = await store.changeUser(u.id, (x) => {
    if (x.passwordHash !== u.passwordHash) return false;
    x.passwordHash = passwordHash; x.failed = 0; x.lockedUntil = 0; x.confirmFailed = 0; x.confirmLockedUntil = 0;
  });
  if (!saved) throw CHANGED();
  await store.deleteSessions(u.id, { exceptKey: auth.session.key }); // other devices are signed out
  await audit(store, { userId: u.id, action: 'account.password_changed' }, now);
  return { ok: true };
}
export async function startTwoStep(store, keys, auth) {
  const secret = newSecret();
  const u = await store.changeUser(auth.user.id, (x) => {
    if (x.totpSecret) throw new AccountError(409, 'already_enabled', 'Two-step sign-in is already on.');
    x.pendingSecret = sealSecret(keys, accountOwner(x), secret);
  });
  if (!u) throw CHANGED();
  return { secret, uri: otpauthUri(secret, u.email, 'Equity Ledger') };
}
export async function enableTwoStep(store, keys, auth, code, now = Date.now()) {
  const u = await store.getUser(auth.user.id);
  if (!u?.pendingSecret) throw bad('Start two-step setup first.');
  if (!(await verifyTotp(openSecret(keys, accountOwner(u), u.pendingSecret), code, now))) throw new AccountError(400, 'bad_code', 'That code does not match. Check the key and try the newest code.');
  const codes = Array.from({ length: 8 }, () => randomToken(8).replace(/[^A-Za-z0-9]/g, '').slice(0, 10).toUpperCase().padEnd(10, 'X'));
  const saved = await store.changeUser(u.id, (x) => {
    if (x.pendingSecret !== u.pendingSecret || x.totpSecret) return false;
    x.totpSecret = x.pendingSecret; x.pendingSecret = null; x.usedCodes = [];
    useCode(x, String(code).replace(/\s/g, ''));
    x.recovery = codes.map(c => sha256(c));
  });
  if (!saved) throw CHANGED();
  await audit(store, { userId: u.id, action: 'account.2fa_enabled' }, now);
  return { backupCodes: codes };
}
export async function disableTwoStep(store, auth, password, now = Date.now()) {
  const u = await confirmPassword(store, auth, password, 'Your password is not right.', now);
  const saved = await store.changeUser(u.id, (x) => {
    if (!sameLogin(x, u)) return false;
    x.totpSecret = null; x.pendingSecret = null; x.recovery = []; x.lastCode = null; x.usedCodes = []; x.confirmFailed = 0; x.confirmLockedUntil = 0;
  });
  if (!saved) throw CHANGED();
  await audit(store, { userId: u.id, action: 'account.2fa_disabled' }, now);
  return { ok: true };
}

// ---------- companies ----------
// Membership check. Not a member -> 404 so another company's id reveals nothing.
export async function requireRole(store, userId, companyId, roles = ROLES) {
  if (!validId(companyId)) throw new AccountError(404, 'not_found', 'Company not found.');
  const m = await store.getMembership(userId, companyId);
  if (!m || !(await store.getCompany(companyId))) throw new AccountError(404, 'not_found', 'Company not found.');
  if (!roles.includes(m.role)) {
    const why = m.role === 'viewer' ? 'You have view-only access to this company.'
      : m.role === 'custom' ? 'Your role does not include this.' : 'Only an owner can do that.';
    throw new AccountError(403, 'forbidden', why);
  }
  return m;
}
const WRITE = ['owner', 'admin'];

export const listCompanies = async (store, auth) => ({ companies: (await store.listUserCompanies(auth.user.id)).map(c => ({ id: c.id, name: c.name, role: c.role, createdAt: c.createdAt })) });

export function checkData(value) {
  if (value !== null && (typeof value !== 'object' || Array.isArray(value))) throw bad('Company data must be a JSON object.');
  const size = Buffer.byteLength(JSON.stringify(value ?? null));
  if (size > MAX_DATA_BYTES) throw new AccountError(413, 'payload_too_large', 'Company data is too large (5 MB limit).');
  return size;
}
export async function createCompany(store, keys, auth, { name, data }, now = Date.now()) {
  name = cleanName(name, 200);
  if (!name) throw bad('Give the company a name.');
  if ((await store.listUserCompanies(auth.user.id)).length >= 200) throw bad('Too many companies on this account.');
  const bytes = checkData(data ?? null);
  const problems = checkNewCompany(data ?? null);
  if (problems.length) {
    await audit(store, { userId: auth.user.id, action: 'data.refused', detail: refusalDetail(problems) }, now);
    throw refused(problems);
  }
  const id = newId('co');
  const enc = encryptJson(keys, id, stampFormat(data ?? null));
  await store.insertCompany({ id, name, createdAt: now, createdBy: auth.user.id }, { userId: auth.user.id, companyId: id, role: 'owner', createdAt: now },
    { companyId: id, version: 1, ...enc, updatedAt: now, updatedBy: auth.user.id });
  await audit(store, { companyId: id, userId: auth.user.id, action: 'company.created', detail: { imported: data != null, bytes } }, now);
  return { company: { id, name, role: 'owner', createdAt: now }, version: 1 };
}
export async function renameCompany(store, auth, companyId, name, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  name = cleanName(name, 200);
  if (!name) throw bad('Give the company a name.');
  const c = await store.getCompany(companyId);
  await store.updateCompany({ ...c, name });
  await audit(store, { companyId, userId: auth.user.id, action: 'company.renamed' }, now);
  return { ok: true, name };
}
export async function deleteCompany(store, auth, companyId, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, ['owner']);
  await store.deleteCompany(companyId);
  await audit(store, { companyId, userId: auth.user.id, action: 'company.deleted' }, now);
  return { ok: true };
}

// ---------- company data ----------
export async function getCompanyData(store, keys, auth, companyId) {
  const m = await requireRole(store, auth.user.id, companyId);
  const rec = await store.getData(companyId);
  if (!rec) throw new AccountError(404, 'not_found', 'Company not found.');
  return { data: decryptJson(keys, companyId, rec), version: rec.version, updatedAt: rec.updatedAt, role: m.role };
}
// Every write of company data goes through ledgerWrites.js, which checks it inside the same compare-and-set.
export { putCompanyData, restoreVersion, clearCompanyData } from './ledgerWrites.js';
export async function listVersions(store, auth, companyId) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  return { versions: await store.listVersions(companyId) };
}
export async function listAudit(store, auth, companyId) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const members = new Map((await store.listMembers(companyId)).map(m => [m.userId, m.email]));
  return { events: (await store.listAudit(companyId, 200)).map(a => ({ ...a, email: members.get(a.userId) || '' })) };
}

// ---------- members and invitations ----------
export async function listMembers(store, auth, companyId, now = Date.now()) {
  const m = await requireRole(store, auth.user.id, companyId);
  const members = await store.listMembers(companyId);
  const invites = WRITE.includes(m.role) ? (await store.listInvites(companyId)).filter(i => !i.usedAt && i.expiresAt > now)
    .map(i => ({ id: i.id, email: i.email, role: i.role, createdAt: i.createdAt, expiresAt: i.expiresAt })) : [];
  return { role: m.role, members, invites };
}
// owner may grant any role; admin may invite/assign admin or viewer only.
const mayAssign = (actorRole, role) => ROLES.includes(role) && (actorRole === 'owner' || (actorRole === 'admin' && role !== 'owner'));
// custom roles are an owner's to give
const mayInvite = (actorRole, role) => role === 'custom' ? actorRole === 'owner' : mayAssign(actorRole, role);
/** Withdraws the unused invitations a member could not send any more, now that their role is `role` (none: they left). */
export async function dropInvitesOf(store, companyId, userId, role) {
  for (const i of await store.listInvites(companyId)) if (!i.usedAt && i.invitedBy === userId && !mayInvite(role, i.role)) await store.deleteInviteById(companyId, i.id);
}
/**
 * Ends the keys a member could not make any more, now that their role is `role` (none: they left): API keys need an
 * owner or admin, an assistant token any built-in role. They stay ended when the person gets the role back.
 */
export async function endKeysOf(store, companyId, userId, role, now) {
  for (const t of await store.listMcpTokens(companyId)) {
    if (t.userId !== userId || t.revokedAt || (t.kind === 'api' ? WRITE : ROLES).includes(role)) continue;
    await store.putMcpToken({ ...t, revokedAt: now });
    await audit(store, { companyId, userId, action: t.kind === 'api' ? 'api.key_revoked' : 'mcp.token_revoked', detail: { ...(t.kind === 'api' ? { keyId: t.id } : { tokenId: t.id }), why: 'member_changed' } }, now);
  }
}
export async function createInvite(store, auth, companyId, { email, role }, now = Date.now()) {
  const m = await requireRole(store, auth.user.id, companyId, WRITE);
  email = normEmail(email); role = String(role || 'viewer');
  if (!validEmail(email)) throw bad('Enter a valid email address.');
  if (!mayAssign(m.role, role)) throw new AccountError(403, 'forbidden', 'Only an owner can invite another owner.');
  if ((await store.listMembers(companyId)).some(x => x.email === email)) throw new AccountError(409, 'already_member', 'That person is already a member.');
  for (const i of await store.listInvites(companyId)) if (i.email === email && !i.usedAt) await store.deleteInviteById(companyId, i.id); // one live invite per email
  const token = randomToken(32);
  const inv = { key: sha256(token), id: newId('inv'), companyId, email, role, invitedBy: auth.user.id, createdAt: now, expiresAt: now + INVITE_TTL_MS, usedAt: null, usedBy: null };
  await store.putInvite(inv);
  await audit(store, { companyId, userId: auth.user.id, action: 'member.invited', detail: { role } }, now);
  return { token, id: inv.id, email, role, expiresAt: inv.expiresAt };
}
export async function revokeInvite(store, auth, companyId, inviteId, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  await store.deleteInviteById(companyId, String(inviteId));
  await audit(store, { companyId, userId: auth.user.id, action: 'member.invite_revoked' }, now);
  return { ok: true };
}
async function liveInvite(store, token, now) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new AccountError(400, 'invalid_invite', 'This invitation link is not valid.');
  const inv = await store.getInvite(sha256(token));
  if (!inv || inv.usedAt) throw new AccountError(400, 'invalid_invite', 'This invitation link is not valid or was already used.');
  if (inv.expiresAt <= now) throw new AccountError(410, 'invite_expired', 'This invitation has expired. Ask for a new one.');
  if (!(await store.getCompany(inv.companyId))) throw new AccountError(400, 'invalid_invite', 'This invitation link is not valid.');
  // an invitation is worth what its sender may still give
  const sender = await store.getMembership(inv.invitedBy, inv.companyId);
  if (!mayInvite(sender?.role, inv.role)) throw new AccountError(400, 'invalid_invite', 'This invitation is no longer valid. Ask for a new one.');
  return inv;
}
export async function inspectInvite(store, token, now = Date.now()) {
  const inv = await liveInvite(store, token, now);
  const c = await store.getCompany(inv.companyId);
  return { email: inv.email, role: inv.role, company: c.name, existing: !!(await store.getUserByEmail(inv.email)) };
}
// The signed-in user's email must be the invited email. Single use.
export async function acceptInvite(store, auth, token, now = Date.now()) {
  const { companyId } = await liveInvite(store, token, now);
  return withCompanyLock(store, companyId, () => join(store, auth, token, now));
}
async function join(store, auth, token, now) {
  const inv = await liveInvite(store, token, now); // again, now that nobody else can use or withdraw it
  if (inv.email !== auth.user.email) throw new AccountError(403, 'wrong_account', `This invitation is for ${inv.email}. Sign in with that email to accept it.`);
  const had = await store.getMembership(auth.user.id, inv.companyId);
  const custom = inv.role === 'custom';
  if (!had && custom && !(await store.getRole(inv.companyId, inv.roleId))) {
    throw new AccountError(400, 'invalid_invite', 'The role for this invitation no longer exists. Ask for a new one.');
  }
  if (!had) await store.putMembership({ userId: auth.user.id, companyId: inv.companyId, role: inv.role, createdAt: now, ...(custom ? { roleId: inv.roleId } : {}) });
  await store.putInvite({ ...inv, usedAt: now, usedBy: auth.user.id });
  await audit(store, { companyId: inv.companyId, userId: auth.user.id, action: 'member.joined', detail: { role: had ? had.role : inv.role } }, now);
  const c = await store.getCompany(inv.companyId);
  return { company: { id: c.id, name: c.name, role: had ? had.role : inv.role } };
}
async function owners(store, companyId) { return (await store.listMembers(companyId)).filter(m => m.role === 'owner').length; }
// Members change one at a time, so that two owners cannot both step down at once and leave none.
export const changeRole = (store, auth, companyId, userId, role, now = Date.now()) => (
  withCompanyLock(store, String(companyId), () => setRole(store, auth, companyId, userId, role, now)));
export const removeMember = (store, auth, companyId, userId, now = Date.now()) => (
  withCompanyLock(store, String(companyId), () => dropMember(store, auth, companyId, userId, now)));
async function setRole(store, auth, companyId, userId, role, now) {
  const actor = await requireRole(store, auth.user.id, companyId, WRITE);
  const target = await store.getMembership(String(userId), companyId);
  if (!target) throw new AccountError(404, 'not_found', 'Member not found.');
  // custom roles are an owner's to give and to take away
  if (actor.role !== 'owner' && target.role === 'custom') throw new AccountError(403, 'forbidden', 'Only an owner can change a custom role.');
  if (!mayAssign(actor.role, role) || (actor.role !== 'owner' && target.role === 'owner')) throw new AccountError(403, 'forbidden', 'Only an owner can change an owner or make someone an owner.');
  if (target.role === 'owner' && role !== 'owner' && (await owners(store, companyId)) <= 1) throw new AccountError(409, 'last_owner', 'A company needs at least one owner.');
  await store.putMembership({ ...target, role, roleId: undefined });
  await dropInvitesOf(store, companyId, target.userId, role);
  await endKeysOf(store, companyId, target.userId, role, now);
  await audit(store, { companyId, userId: auth.user.id, action: 'member.role_changed', detail: { member: target.userId, role } }, now);
  return { ok: true };
}
async function dropMember(store, auth, companyId, userId, now) {
  userId = String(userId);
  const self = userId === auth.user.id;
  const actor = await requireRole(store, auth.user.id, companyId, self ? [...ROLES, 'custom'] : WRITE); // anyone may leave
  const target = await store.getMembership(userId, companyId);
  if (!target) throw new AccountError(404, 'not_found', 'Member not found.');
  if (!self && actor.role !== 'owner' && target.role === 'owner') throw new AccountError(403, 'forbidden', 'Only an owner can remove an owner.');
  if (target.role === 'owner' && (await owners(store, companyId)) <= 1) throw new AccountError(409, 'last_owner', 'A company needs at least one owner. Delete the company or make someone else owner first.');
  await store.deleteMembership(userId, companyId);
  await dropInvitesOf(store, companyId, userId, null);
  await endKeysOf(store, companyId, userId, null, now);
  await audit(store, { companyId, userId: auth.user.id, action: self ? 'member.left' : 'member.removed', detail: { member: userId } }, now);
  return { ok: true };
}

// ---------- used by the holder portal ----------
// A signed-in owner/admin of `companyId` may use the portal admin routes for that company only.
export async function portalAdminFor(store, sessionId, companyId, now = Date.now()) {
  const auth = await getAuth(store, sessionId, now);
  if (!auth) return null;
  try { await requireRole(store, auth.user.id, companyId, WRITE); } catch { return null; }
  return { userId: auth.user.id, companyId };
}
