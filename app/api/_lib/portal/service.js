// Holder portal logic over a store (see store.js). No HTTP here: handlers in ../portal.js call these.
// Rules that matter:
//  - A holder only ever gets their own snapshot: every read goes through a session whose holderId was
//    set at sign-in, and the snapshot is looked up by that id, never by anything the client sends.
//  - Invite tokens and session ids are random; only their SHA-256 is stored. Passwords use scrypt.
//  - Five wrong passwords or codes lock the account for 15 minutes.
import { sha256, randomToken, newId, hashPassword, verifyPassword, dummyVerify } from './crypto.js';
import { sendCode, takeCode } from './emailCodes.js';
import { newSecret, otpauthUri, verifyTotp } from '../../../src/totp.js';
import { multiplyMoney } from '../../../src/money.js';
import { windowShut } from '../../../src/exerciseWindow.js';
import { canMove, requestKind } from './requestStates.js';
import { tellNotices, withNotices, withoutNotices } from './outbox.js';
import { outdatedPage } from './identity.js';

export class PortalError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (m, code = 'invalid_request') => new PortalError(400, code, m);

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
export const SESSION_TTL_MS = 12 * 3600 * 1000;
export const MAX_FAILS = 5;
export const LOCK_MS = 15 * 60 * 1000;
export const MAX_SNAPSHOT_BYTES = 1024 * 1024;
export const MIN_PASSWORD = 10;

export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 254;
const validId = (s) => typeof s === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(s);

// ---------- company scope ----------
// Admin calls take scope = {companyId, defaultCompanyId}. A row belongs to value.companyId, or to the default
// company when it has none (rows from before accounts existed). No scope = unscoped (tests, legacy callers).
export const rowCompany = (v, scope) => (v && v.companyId) || scope?.defaultCompanyId || '';
export const inScope = (v, scope) => !scope || rowCompany(v, scope) === (scope.companyId || '');
const scopeTag = (scope) => scope ? { companyId: scope.companyId || null } : {};
async function holderInScope(store, holderId, scope) {
  if (!scope) return true;
  for (const t of ['snapshots', 'accounts', 'invites']) for (const r of await store.list(t, { holderId })) if (!inScope(r.value, scope)) return false;
  return true;
}
const OTHER = () => new PortalError(409, 'holder_in_other_company', 'That holder id is already used by another company on this server.');
export const checkPassword = (p) => { if (typeof p !== 'string' || p.length < MIN_PASSWORD) throw bad(`Use at least ${MIN_PASSWORD} characters for the password.`); if (p.length > 200) throw bad('That password is too long.'); };

// ---------- admin: publish, revoke ----------
// entries = [{holderId, snapshot}]. The snapshot is stored under its holder and nothing else.
export async function publishSnapshots(store, entries, now = Date.now(), scope) {
  if (!Array.isArray(entries) || !entries.length) throw bad('Nothing to publish.');
  if (entries.length > 5000) throw bad('Too many holders in one publish.');
  const seen = new Set();
  for (const e of entries) {
    if (!validId(e?.holderId)) throw bad('Each snapshot needs a holderId.');
    if (seen.has(e.holderId)) throw bad('Duplicate holderId ' + e.holderId);
    seen.add(e.holderId);
    if (!e.snapshot || typeof e.snapshot !== 'object' || e.snapshot.holder?.id !== e.holderId) throw bad(`Snapshot for ${e.holderId} does not belong to that holder.`);
    if (JSON.stringify(e.snapshot).length > MAX_SNAPSHOT_BYTES) throw bad(`Snapshot for ${e.holderId} is too large.`);
  }
  for (const e of entries) if (!(await holderInScope(store, e.holderId, scope))) throw OTHER();
  for (const e of entries) await store.put('snapshots', e.holderId, { holderId: e.holderId, ...scopeTag(scope), publishedAt: now, snapshot: e.snapshot }, { holderId: e.holderId });
  return { published: entries.length };
}

export async function revokeHolder(store, holderId, scope) {
  if (!validId(holderId)) throw bad('holderId is required.');
  if (!(await holderInScope(store, holderId, scope))) return { revoked: false };
  let n = 0;
  for (const t of ['sessions', 'invites', 'accounts', 'snapshots']) for (const r of await store.list(t, { holderId })) { await store.del(t, r.key); n++; }
  // pending exercise requests are kept for the admin to see, but closed. An answer to an offer is not a request: the
  // holder has given it, and it stays until it is recorded.
  // a request the holder has paid on, or whose payment the company confirmed, is money to account for: it stays too
  const unpaid = (v) => v.status === 'pending' || (v.tracked && !v.confirmed && ['approved', 'awaiting_payment'].includes(v.status));
  for (const r of await store.list('requests', { holderId })) {
    const v = r.value;
    if (requestKind(v) === 'offer' || !unpaid(v)) continue;
    // only the row that was read: a payment reported in the meantime is kept
    const cancelled = { ...v, status: 'cancelled', decidedAt: Date.now(), note: 'Access revoked', ...(v.tracked ? { rev: (v.rev || 0) + 1, reason: 'access' } : {}) };
    const kind = requestKind(v) === 'cashout' ? 'cashout.decided' : 'exercise.cancelled';
    const next = withNotices(cancelled, [{ kind, companyId: v.companyId || scope?.companyId || '', holderId, subject: v.id, data: { grantId: v.grantId, status: 'cancelled' }, at: cancelled.decidedAt }]);
    if (!(await store.replaceIf('requests', r.key, v, next, { holderId }))) continue;
    await tellNotices({ store }, next);
  }
  return { revoked: n > 0 };
}

// ---------- invites ----------
export async function createInvite(store, { holderId, email, name }, now = Date.now(), scope, { guest = false } = {}) {
  if (!validId(holderId)) throw bad('holderId is required.');
  if (!(await holderInScope(store, holderId, scope))) throw OTHER();
  email = normEmail(email);
  if (!validEmail(email)) throw bad('A valid email address is required.');
  for (const r of await store.list('invites', { holderId })) await store.del('invites', r.key); // one live invite per holder
  const token = randomToken(32);
  const expiresAt = now + INVITE_TTL_MS;
  await store.put('invites', sha256(token), { holderId, ...scopeTag(scope), ...(guest ? { guest: true } : {}), email, name: String(name || '').slice(0, 200), createdAt: now, expiresAt, usedAt: null }, { holderId, expiresAt });
  return { token, expiresAt, email };
}
// A guest (outside counsel, an accountant) holds nothing and may only send files in. The id is made here, and the same
// email keeps its id, so a second invitation is a password reset and not a second person.
export async function createGuestInvite(store, { email, name }, now = Date.now(), scope) {
  email = normEmail(email); name = String(name || '').trim();
  if (!validEmail(email)) throw bad('A valid email address is required.');
  if (!name) throw bad('Enter their name.');
  const acct = await store.get('accounts', email);
  if (acct && !inScope(acct, scope)) throw new PortalError(409, 'email_in_use', 'This email is already used on this server.');
  if (acct && !acct.guest) throw new PortalError(409, 'email_in_use', 'This email already belongs to a stakeholder. They can upload documents from their own page.');
  const prev = acct || (await store.list('invites')).map(r => r.value).find(v => v.guest && v.email === email && inScope(v, scope));
  const holderId = prev?.holderId || newId('gst');
  return { ...await createInvite(store, { holderId, email, name }, now, scope, { guest: true }), holderId };
}
async function findInvite(store, token, now) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new PortalError(400, 'invalid_invite', 'This invitation link is not valid.');
  const inv = await store.get('invites', sha256(token));
  if (!inv || inv.usedAt) throw new PortalError(400, 'invalid_invite', 'This invitation link is not valid or was already used.');
  if (inv.expiresAt < now) throw new PortalError(410, 'invite_expired', 'This invitation has expired. Ask the company to send a new one.');
  return inv;
}
export async function inspectInvite(store, token, now = Date.now()) {
  const inv = await findInvite(store, token, now);
  const acct = await store.get('accounts', inv.email);
  return { email: inv.email, name: inv.name, existing: !!acct, guest: !!inv.guest };
}
// Sets the password (a new invite for an existing holder is also how a forgotten password is reset;
// two-step sign-in stays on). Returns a new session.
// samePerson(invite) answers with every record id that is the invited person today (merged records included).
export async function acceptInvite(store, { token, password }, now = Date.now(), { samePerson } = {}) {
  checkPassword(password);
  const inv = await findInvite(store, token, now);
  const other = await store.get('accounts', inv.email);
  const merged = other && other.holderId !== inv.holderId && (other.companyId || '') === (inv.companyId || '')
    && !!(await samePerson?.(inv))?.has(other.holderId);
  if (other && other.holderId !== inv.holderId && !merged) throw new PortalError(409, 'email_in_use', 'This email is already used by another person here. Ask the company to remove the older access first.');
  // an older account for the same holder under a different email is replaced
  for (const r of await store.list('accounts', { holderId: inv.holderId })) if (r.key !== inv.email) await store.del('accounts', r.key);
  const prev = other || {};
  const acct = { holderId: inv.holderId, ...(inv.companyId ? { companyId: inv.companyId } : {}), ...(inv.guest ? { guest: true } : {}), email: inv.email, name: inv.name, passwordHash: await hashPassword(password), totpSecret: prev.totpSecret || null, recovery: prev.recovery || [], ...(prev.emailCodes ? { emailCodes: true } : {}), lastCode: null, failed: 0, lockedUntil: 0, createdAt: prev.createdAt || now, acceptedAt: now };
  await store.put('accounts', inv.email, acct, { holderId: inv.holderId });
  await store.put('invites', sha256(token), { ...inv, usedAt: now }, { holderId: inv.holderId, expiresAt: inv.expiresAt });
  for (const id of merged ? [inv.holderId, other.holderId] : [inv.holderId]) for (const r of await store.list('sessions', { holderId: id })) if (id === inv.holderId || r.value.email === inv.email) await store.del('sessions', r.key); // a reset signs out old sessions
  // with two-step on, the link and a new password are not enough: the holder signs in with a code as usual
  if (acct.totpSecret || acct.emailCodes) return { needsCode: true, email: acct.email };
  return startSession(store, acct, now);
}

// ---------- sessions ----------
export async function startSession(store, acct, now = Date.now()) {
  const id = randomToken(32);
  const expiresAt = now + SESSION_TTL_MS;
  await store.put('sessions', sha256(id), { holderId: acct.holderId, email: acct.email, createdAt: now, expiresAt }, { holderId: acct.holderId, expiresAt });
  return { sessionId: id, expiresAt, holderId: acct.holderId };
}
// -> {holderId, email, key} or null. A revoked holder's sessions are gone; expired ones are deleted here.
export async function getSession(store, sessionId, now = Date.now()) {
  if (typeof sessionId !== 'string' || sessionId.length < 20 || sessionId.length > 200) return null;
  const key = sha256(sessionId);
  const s = await store.get('sessions', key);
  if (!s || s.kind) return null; // a password-reset link is stored here too and is not a session
  if (s.expiresAt < now) { await store.del('sessions', key); return null; }
  const acct = await store.get('accounts', s.email);
  if (!acct || acct.holderId !== s.holderId) { await store.del('sessions', key); return null; }
  return { holderId: s.holderId, email: s.email, key, name: acct.name || '', companyId: acct.companyId || '', guest: !!acct.guest };
}
export const endSession = (store, sessionId) => typeof sessionId === 'string' ? store.del('sessions', sha256(sessionId)) : null;

// ---------- sign-in ----------
// One sign-in at a time per account, so guesses sent together are counted one by one.
const busy = new Map();
export async function withAccount(email, fn) {
  const before = busy.get(email) || Promise.resolve(), run = before.then(fn, fn), done = run.catch(() => {});
  busy.set(email, done);
  try { return await run; } finally { if (busy.get(email) === done) busy.delete(email); }
}
// code: the password was right and the code was not. Kept until a full sign-in, see resetPassword.
export async function fail(store, acct, now = Date.now(), code = false) {
  if (code) acct.codeFails = (acct.codeFails || 0) + 1;
  acct.failed = (acct.failed || 0) + 1;
  if (acct.failed >= MAX_FAILS) { acct.lockedUntil = now + LOCK_MS; acct.failed = 0; }
  await store.put('accounts', acct.email, acct, { holderId: acct.holderId });
}
const BAD_LOGIN = () => new PortalError(401, 'bad_credentials', 'Email or password is incorrect.');
const LOCKED = () => new PortalError(429, 'locked', 'Too many attempts. Try again in 15 minutes.');

// -> {session} | {needsCode:true, by:'app'|'email', sent?}. A correct password with two-step on needs `code` (an
// authenticator code, a backup code, or the one just emailed); wrong codes count toward the same lockout.
export const login = (store, body, now = Date.now(), o = {}) => withAccount(normEmail(body.email), () => signIn(store, body, now, o));
async function signIn(store, { email, password, code }, now, { mail = null } = {}) {
  email = normEmail(email);
  const acct = await store.get('accounts', email);
  if (!acct) { await dummyVerify(String(password || '')); throw BAD_LOGIN(); }
  if (acct.lockedUntil > now) throw LOCKED();
  if (!(await verifyPassword(String(password || ''), acct.passwordHash))) { await fail(store, acct, now); throw BAD_LOGIN(); }
  if (acct.totpSecret) {
    if (!code) return { needsCode: true, by: 'app' };
    const c = String(code).trim();
    let ok = false;
    if (/^\d{6}$/.test(c.replace(/\s/g, ''))) {
      const plain = c.replace(/\s/g, '');
      ok = plain !== acct.lastCode && await verifyTotp(acct.totpSecret, plain, now);
      if (ok) acct.lastCode = plain; // a code works once
    } else {
      const h = sha256(c.toUpperCase());
      const i = (acct.recovery || []).indexOf(h);
      if (i >= 0) { acct.recovery.splice(i, 1); ok = true; }
    }
    if (!ok) { await fail(store, acct, now, true); throw new PortalError(401, 'bad_code', 'That code is not right. Check your authenticator app and try again.'); }
  } else if (acct.emailCodes) {
    if (!code) return { needsCode: true, by: 'email', sent: await sendCode(store, acct, 'login', mail, now) };
    if (!takeCode(acct, 'login', code, now)) { await fail(store, acct, now, true); throw new PortalError(401, 'bad_code', 'That code is not right or has expired. Use the newest one we sent.'); }
  }
  acct.codeFails = 0; acct.failed = 0; acct.lockedUntil = 0; acct.lastLogin = now;
  await store.put('accounts', acct.email, acct, { holderId: acct.holderId });
  return { session: await startSession(store, acct, now) };
}

// ---------- two-step sign-in ----------
export async function twoStepStatus(store, session) {
  const a = await store.get('accounts', session.email);
  return { enabled: !!(a?.totpSecret || a?.emailCodes), by: a?.totpSecret ? 'app' : a?.emailCodes ? 'email' : null, backupLeft: (a?.recovery || []).length };
}
export async function startTwoStep(store, session) {
  const a = await store.get('accounts', session.email);
  if (a.totpSecret) throw new PortalError(409, 'already_enabled', 'Two-step sign-in is already on.');
  const secret = newSecret();
  a.pendingSecret = secret;
  await store.put('accounts', a.email, a, { holderId: a.holderId });
  return { secret, uri: otpauthUri(secret, a.email, 'Equity Ledger') };
}
export async function enableTwoStep(store, session, code, now = Date.now()) {
  const a = await store.get('accounts', session.email);
  if (!a.pendingSecret) throw bad('Start two-step setup first.');
  if (!(await verifyTotp(a.pendingSecret, code, now))) throw new PortalError(400, 'bad_code', 'That code does not match. Check the key and try the newest code.');
  const codes = Array.from({ length: 8 }, () => randomToken(6).replace(/[^A-Za-z0-9]/g, 'x').slice(0, 8).toUpperCase());
  a.totpSecret = a.pendingSecret; a.pendingSecret = null; a.emailCodes = false; a.emailCode = null; a.lastCode = String(code).replace(/\s/g, '');
  a.recovery = codes.map(c => sha256(c));
  await store.put('accounts', a.email, a, { holderId: a.holderId });
  return { backupCodes: codes };
}
export async function disableTwoStep(store, session, password) {
  const a = await store.get('accounts', session.email);
  if (!(await verifyPassword(String(password || ''), a.passwordHash))) { await fail(store, a); throw BAD_LOGIN(); }
  a.totpSecret = null; a.pendingSecret = null; a.recovery = []; a.emailCodes = false; a.emailCode = null;
  await store.put('accounts', a.email, a, { holderId: a.holderId });
}

// ---------- reads for the signed-in holder ----------
export async function holderView(store, session, { requireTwoStep = false, canEmail = false } = {}) {
  const twoStep = { ...await twoStepStatus(store, session), required: requireTwoStep, canEmail };
  // nothing about the holding leaves the server before the required second step is set up
  if (requireTwoStep && !twoStep.enabled) return { email: session.email, guest: !!session.guest, snapshot: null, publishedAt: null, requests: [], twoStep, mustSetUpTwoStep: true };
  if (session.guest) return { email: session.email, name: session.name, guest: true, snapshot: null, publishedAt: null, requests: [], twoStep };
  const rec = await store.get('snapshots', session.holderId); // keyed by the session's holder, nothing else
  const requests = (await store.list('requests', { holderId: session.holderId })).map(r => r.value)
    .filter(r => r.holderId === session.holderId && requestKind(r) === 'exercise').sort((a, b) => b.createdAt - a.createdAt).map(publicRequest);
  return { email: session.email, snapshot: rec ? rec.snapshot : null, publishedAt: rec ? rec.publishedAt : null, requests, twoStep };
}
const publicRequest = (r) => ({ id: r.id, grantId: r.grantId, grantLabel: r.grantLabel, shares: r.shares, cost: r.cost, status: r.status, createdAt: r.createdAt, decidedAt: r.decidedAt || null, note: r.note || '', decisionNote: r.decisionNote || '' });

/** The holder's published page, unless it is outdated. session.holderIds is set by ../portal.js. */
async function ownPage(store, session) {
  const rec = await store.get('snapshots', session.holderId);
  return rec && !outdatedPage(rec.snapshot, session.holderIds) ? rec : null;
}

// Which signing envelope/signer pairs the holder may open: only those in their own snapshot, marked theirs.
export async function holderSigner(store, session, envelopeId, signerId) {
  const rec = await ownPage(store, session);
  const sig = (rec?.snapshot?.signatures || []).find(s => s.envelopeId === envelopeId);
  const signer = sig?.signers?.find(x => x.id === signerId && x.mine);
  return sig && signer ? { signature: sig, signer } : null;
}
export async function holderOwnsEnvelope(store, session, envelopeId) {
  const rec = await ownPage(store, session);
  return (rec?.snapshot?.signatures || []).some(s => s.envelopeId === envelopeId && s.signers?.some(x => x.mine));
}

export async function holderEmail(store, holderId) {
  return (await store.list('accounts')).map(r => r.value).find(a => a.holderId === holderId)?.email || '';
}

// ---------- exercise requests ----------
function refuseClosedWindow(award, now) {
  if (windowShut(award?.windowCloses, now)) {
    throw new PortalError(409, 'window_closed', `The exercise window for this award closed on ${award.windowCloses}.`);
  }
}
export async function createExerciseRequest(store, session, { grantId, shares, note }, now = Date.now()) {
  const rec = await ownPage(store, session);
  const award = (rec?.snapshot?.awards || []).find(a => a.id === grantId);
  if (!award) throw new PortalError(404, 'not_found', 'That award was not found.');
  // the published numbers may be older than the closing date, so it is compared with today
  refuseClosedWindow(award, now);
  if (!award.canRequestExercise) throw bad('This award cannot be exercised online.');
  shares = Number(shares);
  if (!Number.isInteger(shares) || shares < 1) throw bad('Enter a whole number of units to exercise.');
  const mine = (await store.list('requests', { holderId: session.holderId })).map(r => r.value)
    .filter(r => requestKind(r) === 'exercise');
  const text = String(note || '').slice(0, 500);
  // the same thing sent again while it still waits (a second press of the button) is that request
  const again = mine.find(r => r.status === 'pending' && r.grantId === grantId && r.shares === shares && r.note === text);
  if (again) return { ...publicRequest(again), repeated: true };
  // units already asked for and not yet reflected in the published numbers
  const held = mine.filter(r => r.grantId === grantId && (r.status === 'pending' || (r.status === 'approved' && r.decidedAt > rec.publishedAt))).reduce((a, r) => a + r.shares, 0);
  const room = Math.max(0, award.exercisable - held);
  if (shares > room) throw bad(room ? `You can request up to ${room} units now.` : 'There is nothing left to request on this award.');
  const r = { id: newId('xr'), holderId: session.holderId, ...(rec.companyId ? { companyId: rec.companyId } : {}), holderName: rec.snapshot.holder.name, grantId, grantLabel: award.label, awardType: award.type, shares, strike: award.strike, cost: multiplyMoney(shares, award.strike), note: text, status: 'pending', createdAt: now, decidedAt: null, decisionNote: '', ledgerEntryId: null };
  await store.put('requests', r.id, r, { holderId: session.holderId });
  return publicRequest(r);
}
export async function cancelExerciseRequest(store, session, id, now = Date.now()) {
  const r = await store.get('requests', String(id));
  // session.holderIds is every record that is this person: the list shows requests made under any of them
  const own = session.holderIds || [session.holderId];
  if (!r || !own.includes(r.holderId) || requestKind(r) !== 'exercise') throw new PortalError(404, 'not_found', 'Request not found.');
  if (r.status !== 'pending' || !canMove(r.status, 'cancelled')) throw new PortalError(409, 'not_pending', 'Only a pending request can be cancelled.');
  const next = { ...r, status: 'cancelled', decidedAt: now };
  if (!(await store.replaceIf('requests', r.id, r, next, { holderId: r.holderId }))) throw new PortalError(409, 'not_pending', 'This request changed meanwhile.');
  return publicRequest(next);
}

// admin side
export async function listRequests(store, { status } = {}, scope) {
  return (await store.list('requests')).map(r => r.value).filter(r => ['exercise', 'cashout'].includes(requestKind(r)) && inScope(r, scope) && (!status || r.status === status)).sort((a, b) => b.createdAt - a.createdAt).map(withoutNotices);
}
export async function decideRequest(store, id, { decision, note, ledgerEntryId }, now = Date.now(), scope) {
  if (!['approved', 'declined'].includes(decision)) throw bad('decision must be approved or declined.');
  const r = await store.get('requests', String(id));
  if (!r || !inScope(r, scope) || requestKind(r) !== 'exercise') throw new PortalError(404, 'not_found', 'Request not found.');
  // the same approval sent again (the answer to the first was lost) is answered with the request as it is
  if (decision === 'approved' && r.status === 'approved' && r.ledgerEntryId && r.ledgerEntryId === ledgerEntryId) return r;
  if (r.status !== 'pending' || !canMove(r.status, decision)) throw new PortalError(409, 'not_pending', `This request was already ${r.status}.`);
  if (decision === 'approved') {
    const rec = await store.get('snapshots', r.holderId);
    refuseClosedWindow((rec?.snapshot?.awards || []).find((a) => a.id === r.grantId), now);
  }
  const next = { ...r, status: decision, decidedAt: now, decisionNote: String(note || '').slice(0, 500) };
  if (decision === 'approved') next.ledgerEntryId = String(ledgerEntryId || '').slice(0, 100) || null;
  if (!(await store.replaceIf('requests', r.id, r, next, { holderId: r.holderId }))) throw new PortalError(409, 'not_pending', 'This request changed meanwhile.');
  return next;
}

// admin overview: one row per holder that has an account, a pending invite or a snapshot
export async function holderStatuses(store, now = Date.now(), scope) {
  const rows = new Map();
  const row = (id) => rows.get(id) || rows.set(id, { holderId: id, email: '', accepted: false, invitedAt: null, inviteExpiresAt: null, inviteLive: false, lastLogin: null, twoStep: false, publishedAt: null, guest: false, name: '' }).get(id);
  for (const r of (await store.list('snapshots')).filter(r => inScope(r.value, scope))) row(r.value.holderId).publishedAt = r.value.publishedAt;
  for (const r of (await store.list('invites')).filter(r => inScope(r.value, scope))) { const v = r.value; const x = row(v.holderId); x.email ||= v.email; x.name ||= v.name || ''; x.guest ||= !!v.guest; if (!v.usedAt) { x.invitedAt = v.createdAt; x.inviteExpiresAt = v.expiresAt; x.inviteLive = v.expiresAt > now; } }
  for (const r of (await store.list('accounts')).filter(r => inScope(r.value, scope))) { const v = r.value; const x = row(v.holderId); x.email = v.email; x.name = v.name || x.name; x.guest = !!v.guest; x.accepted = true; x.lastLogin = v.lastLogin || null; x.twoStep = !!(v.totpSecret || v.emailCodes); }
  return [...rows.values()];
}
