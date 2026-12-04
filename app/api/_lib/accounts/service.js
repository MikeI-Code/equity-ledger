// Server-side accounts and companies over an account store (store.js). No HTTP here: ../accounts.js calls these.
// Rules that matter:
//  - Every company read/write goes through requireRole(userId, companyId, ...) which looks up the membership
//    server-side. No membership -> 404 (the same answer as a company that does not exist, so ids cannot be probed).
//  - viewer = read only; admin = write data, rename, manage admins/viewers; owner = everything incl. delete.
//  - Session ids, second-step tickets and invite tokens are random 256-bit values; only SHA-256 is stored.
//  - Passwords: scrypt (shared with the holder portal). 5 wrong passwords or codes -> 15 minute lockout.
//  - Company data is encrypted at rest (datakey.js) with the company id as AAD; writes are compare-and-set on version.
import { sha256, randomToken, newId, hashPassword, verifyPassword, dummyVerify, safeEqual } from '../portal/crypto.js';
import { newSecret, otpauthUri, verifyTotp } from '../../../src/totp.js';
import { encryptJson, decryptJson } from './datakey.js';
import { ConflictError } from './store.js';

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
const audit = (store, a, now) => store.addAudit({ companyId: a.companyId || null, userId: a.userId || null, action: a.action, detail: a.detail || {}, at: now });
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name });

// ---------- sign-up ----------
// SIGNUP=off closes sign-up, except: the very first user (with SETUP_TOKEN when that is set), and someone
// holding a live company invitation for that same email.
export async function signupStatus(store, env) {
  const n = await store.countUsers();
  if (n === 0) return { open: true, firstUser: true, needsSetupToken: !!env.SETUP_TOKEN };
  return { open: String(env.SIGNUP || '').toLowerCase() !== 'off', firstUser: false, needsSetupToken: false };
}
export async function signUp(store, env, { name, email, password, setupToken, inviteToken }, now = Date.now(), meta = {}) {
  email = normEmail(email);
  if (!validEmail(email)) throw bad('Enter a valid email address.');
  checkPassword(password);
  const st = await signupStatus(store, env);
  if (st.firstUser && st.needsSetupToken && !safeEqual(String(setupToken || ''), env.SETUP_TOKEN)) throw new AccountError(403, 'setup_token_required', 'The first account needs the setup token from the server configuration.');
  if (!st.open) {
    const inv = inviteToken ? await liveInvite(store, inviteToken, now).catch(() => null) : null;
    if (!inv || inv.email !== email) throw new AccountError(403, 'signup_closed', 'Sign-up is closed on this server. Ask an administrator for an invitation.');
  }
  const user = { id: newId('u'), email, name: cleanName(name) || email, passwordHash: await hashPassword(password), totpSecret: null, pendingSecret: null, recovery: [], lastCode: null, failed: 0, lockedUntil: 0, createdAt: now, lastLogin: now };
  try { await store.insertUser(user); }
  catch (e) { if (e instanceof ConflictError) throw new AccountError(409, 'email_in_use', 'An account with this email already exists. Sign in instead.'); throw e; }
  await audit(store, { userId: user.id, action: 'account.signup' }, now);
  return { user: publicUser(user), session: await startSession(store, user, now, meta) };
}

// ---------- sessions: 12 h idle, 7 days absolute, stored server-side ----------
export async function startSession(store, user, now = Date.now(), { ua = '', ip = '' } = {}) {
  const id = randomToken(32);
  const s = { key: sha256(id), publicId: newId('s'), userId: user.id, createdAt: now, lastSeenAt: now, expiresAt: now + SESSION_MAX_MS, ua: String(ua).slice(0, 200), ip: String(ip).slice(0, 64) };
  await store.putSession(s);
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
  if (now - s.lastSeenAt > 60000) { s.lastSeenAt = now; await store.putSession(s); }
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
async function fail(store, user, now) {
  user.failed = (user.failed || 0) + 1;
  if (user.failed >= MAX_FAILS) { user.lockedUntil = now + LOCK_MS; user.failed = 0; }
  await store.updateUser(user);
  await audit(store, { userId: user.id, action: 'account.login_failed' }, now);
}
async function succeed(store, user, now, meta) {
  user.failed = 0; user.lockedUntil = 0; user.lastLogin = now;
  await store.updateUser(user);
  await audit(store, { userId: user.id, action: 'account.login' }, now);
  return { user: publicUser(user), session: await startSession(store, user, now, meta) };
}
// -> {user, session} | {needsCode, ticket}
export async function login(store, { email, password }, now = Date.now(), meta = {}) {
  const user = await store.getUserByEmail(normEmail(email));
  if (!user) { await dummyVerify(String(password || '')); throw BAD_LOGIN(); }
  if (user.lockedUntil > now) throw LOCKED();
  if (!(await verifyPassword(String(password || ''), user.passwordHash))) { await fail(store, user, now); throw BAD_LOGIN(); }
  if (user.totpSecret) {
    const ticket = randomToken(32);
    await store.putTicket({ key: sha256(ticket), userId: user.id, kind: 'mfa', expiresAt: now + TICKET_TTL_MS });
    return { needsCode: true, ticket };
  }
  return succeed(store, user, now, meta);
}
// Second step: an authenticator code (each works once) or a backup code (each works once).
export async function verifySecondStep(store, { ticket, code }, now = Date.now(), meta = {}) {
  const key = sha256(String(ticket || ''));
  const t = typeof ticket === 'string' && ticket.length <= 200 ? await store.getTicket(key) : null;
  if (!t || t.kind !== 'mfa' || t.expiresAt <= now) throw new AccountError(401, 'ticket_expired', 'Start again from the sign-in page.');
  const user = await store.getUser(t.userId);
  if (!user || !user.totpSecret) throw new AccountError(401, 'ticket_expired', 'Start again from the sign-in page.');
  if (user.lockedUntil > now) throw LOCKED();
  const c = String(code || '').trim();
  let ok = false;
  const plain = c.replace(/\s/g, '');
  if (/^\d{6}$/.test(plain)) {
    ok = plain !== user.lastCode && await verifyTotp(user.totpSecret, plain, now);
    if (ok) user.lastCode = plain;
  } else if (c) {
    const i = (user.recovery || []).indexOf(sha256(c.toUpperCase().replace(/[\s-]/g, '')));
    if (i >= 0) { user.recovery.splice(i, 1); ok = true; }
  }
  if (!ok) { await fail(store, user, now); throw new AccountError(401, 'bad_code', 'That code is not right. Check your authenticator app and try again.'); }
  await store.deleteTicket(key);
  return succeed(store, user, now, meta);
}

// ---------- account settings ----------
export function me(auth) {
  const u = auth.user;
  return { user: publicUser(u), twoStep: { enabled: !!u.totpSecret, backupLeft: (u.recovery || []).length } };
}
export async function changePassword(store, auth, { current, password }, now = Date.now()) {
  const u = await store.getUser(auth.user.id);
  if (u.lockedUntil > now) throw LOCKED();
  if (!(await verifyPassword(String(current || ''), u.passwordHash))) { await fail(store, u, now); throw new AccountError(401, 'bad_credentials', 'Your current password is not right.'); }
  checkPassword(password);
  u.passwordHash = await hashPassword(password); u.failed = 0;
  await store.updateUser(u);
  await store.deleteSessions(u.id, { exceptKey: auth.session.key }); // other devices are signed out
  await audit(store, { userId: u.id, action: 'account.password_changed' }, now);
  return { ok: true };
}
export async function startTwoStep(store, auth) {
  const u = await store.getUser(auth.user.id);
  if (u.totpSecret) throw new AccountError(409, 'already_enabled', 'Two-step sign-in is already on.');
  u.pendingSecret = newSecret();
  await store.updateUser(u);
  return { secret: u.pendingSecret, uri: otpauthUri(u.pendingSecret, u.email, 'Equity Ledger') };
}
export async function enableTwoStep(store, auth, code, now = Date.now()) {
  const u = await store.getUser(auth.user.id);
  if (!u.pendingSecret) throw bad('Start two-step setup first.');
  if (!(await verifyTotp(u.pendingSecret, code, now))) throw new AccountError(400, 'bad_code', 'That code does not match. Check the key and try the newest code.');
  const codes = Array.from({ length: 8 }, () => randomToken(8).replace(/[^A-Za-z0-9]/g, '').slice(0, 10).toUpperCase().padEnd(10, 'X'));
  u.totpSecret = u.pendingSecret; u.pendingSecret = null; u.lastCode = String(code).replace(/\s/g, '');
  u.recovery = codes.map(c => sha256(c));
  await store.updateUser(u);
  await audit(store, { userId: u.id, action: 'account.2fa_enabled' }, now);
  return { backupCodes: codes };
}
export async function disableTwoStep(store, auth, password, now = Date.now()) {
  const u = await store.getUser(auth.user.id);
  if (u.lockedUntil > now) throw LOCKED();
  if (!(await verifyPassword(String(password || ''), u.passwordHash))) { await fail(store, u, now); throw new AccountError(401, 'bad_credentials', 'Your password is not right.'); }
  u.totpSecret = null; u.pendingSecret = null; u.recovery = []; u.lastCode = null;
  await store.updateUser(u);
  await audit(store, { userId: u.id, action: 'account.2fa_disabled' }, now);
  return { ok: true };
}

// ---------- companies ----------
// Membership check. Not a member -> 404 so another company's id reveals nothing.
export async function requireRole(store, userId, companyId, roles = ROLES) {
  if (!validId(companyId)) throw new AccountError(404, 'not_found', 'Company not found.');
  const m = await store.getMembership(userId, companyId);
  if (!m || !(await store.getCompany(companyId))) throw new AccountError(404, 'not_found', 'Company not found.');
  if (!roles.includes(m.role)) throw new AccountError(403, 'forbidden', m.role === 'viewer' ? 'You have view-only access to this company.' : 'Only an owner can do that.');
  return m;
}
const WRITE = ['owner', 'admin'];

export const listCompanies = async (store, auth) => ({ companies: (await store.listUserCompanies(auth.user.id)).map(c => ({ id: c.id, name: c.name, role: c.role, createdAt: c.createdAt })) });

function checkData(value) {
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
  const id = newId('co');
  const enc = encryptJson(keys, id, data ?? null);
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
// PUT with If-Match: expected version. Mismatch -> 409 with the server's current version (the client says "changed elsewhere").
export async function putCompanyData(store, keys, auth, companyId, { data, ifMatch }, now = Date.now(), action = 'data.updated') {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const expected = Number(ifMatch);
  if (!Number.isInteger(expected) || expected < 1) throw new AccountError(428, 'precondition_required', 'Send If-Match with the version you edited.');
  const bytes = checkData(data);
  const rec = { companyId, version: expected + 1, ...encryptJson(keys, companyId, data), updatedAt: now, updatedBy: auth.user.id };
  if (!(await store.casData(companyId, expected, rec))) {
    const cur = await store.getData(companyId);
    throw new AccountError(409, 'version_conflict', 'This company was changed elsewhere. Reload to get the latest version.', { version: cur?.version ?? null, updatedAt: cur?.updatedAt ?? null });
  }
  await audit(store, { companyId, userId: auth.user.id, action, detail: { version: rec.version, bytes } }, now);
  return { version: rec.version, updatedAt: now };
}
export async function listVersions(store, auth, companyId) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  return { versions: await store.listVersions(companyId) };
}
export async function restoreVersion(store, keys, auth, companyId, version, ifMatch, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const old = await store.getVersion(companyId, Number(version));
  if (!old) throw new AccountError(404, 'not_found', 'That version is no longer kept.');
  const data = decryptJson(keys, companyId, old);
  const cur = await store.getData(companyId);
  return putCompanyData(store, keys, auth, companyId, { data, ifMatch: ifMatch ?? cur.version }, now, 'data.restored');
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
  return inv;
}
export async function inspectInvite(store, token, now = Date.now()) {
  const inv = await liveInvite(store, token, now);
  const c = await store.getCompany(inv.companyId);
  return { email: inv.email, role: inv.role, company: c.name, existing: !!(await store.getUserByEmail(inv.email)) };
}
// The signed-in user's email must be the invited email. Single use.
export async function acceptInvite(store, auth, token, now = Date.now()) {
  const inv = await liveInvite(store, token, now);
  if (inv.email !== auth.user.email) throw new AccountError(403, 'wrong_account', `This invitation is for ${inv.email}. Sign in with that email to accept it.`);
  const had = await store.getMembership(auth.user.id, inv.companyId);
  if (!had) await store.putMembership({ userId: auth.user.id, companyId: inv.companyId, role: inv.role, createdAt: now });
  await store.putInvite({ ...inv, usedAt: now, usedBy: auth.user.id });
  await audit(store, { companyId: inv.companyId, userId: auth.user.id, action: 'member.joined', detail: { role: had ? had.role : inv.role } }, now);
  const c = await store.getCompany(inv.companyId);
  return { company: { id: c.id, name: c.name, role: had ? had.role : inv.role } };
}
async function owners(store, companyId) { return (await store.listMembers(companyId)).filter(m => m.role === 'owner').length; }
export async function changeRole(store, auth, companyId, userId, role, now = Date.now()) {
  const actor = await requireRole(store, auth.user.id, companyId, WRITE);
  const target = await store.getMembership(String(userId), companyId);
  if (!target) throw new AccountError(404, 'not_found', 'Member not found.');
  if (!mayAssign(actor.role, role) || (actor.role !== 'owner' && target.role === 'owner')) throw new AccountError(403, 'forbidden', 'Only an owner can change an owner or make someone an owner.');
  if (target.role === 'owner' && role !== 'owner' && (await owners(store, companyId)) <= 1) throw new AccountError(409, 'last_owner', 'A company needs at least one owner.');
  await store.putMembership({ ...target, role });
  await audit(store, { companyId, userId: auth.user.id, action: 'member.role_changed', detail: { member: target.userId, role } }, now);
  return { ok: true };
}
export async function removeMember(store, auth, companyId, userId, now = Date.now()) {
  userId = String(userId);
  const self = userId === auth.user.id;
  const actor = await requireRole(store, auth.user.id, companyId, self ? ROLES : WRITE); // anyone may leave
  const target = await store.getMembership(userId, companyId);
  if (!target) throw new AccountError(404, 'not_found', 'Member not found.');
  if (!self && actor.role !== 'owner' && target.role === 'owner') throw new AccountError(403, 'forbidden', 'Only an owner can remove an owner.');
  if (target.role === 'owner' && (await owners(store, companyId)) <= 1) throw new AccountError(409, 'last_owner', 'A company needs at least one owner. Delete the company or make someone else owner first.');
  await store.deleteMembership(userId, companyId);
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
