// node src/accounts.test.js : no network, no database. Server-side accounts and companies through the HTTP
// handler (api/_lib/accounts.js) over a MemoryAccountStore: sign-up rules, sign-in, lockout, TOTP and backup
// codes, session idle/absolute expiry and revoke, CSRF/origin refusal, membership isolation, viewer read-only,
// version conflicts, encryption at rest, invites, and the holder portal admin routes via an account session.
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import * as svc from '../api/_lib/accounts/service.js';
import { loadKeys, encryptJson, decryptJson } from '../api/_lib/accounts/datakey.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { totp } from './totp.js';
import { randomBytes } from 'node:crypto';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };

const ORIGIN = 'https://equity.example.test';
const KEY = randomBytes(32).toString('hex');
const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: KEY, APP_ORIGIN: ORIGIN, PORTAL_ADMIN_TOKEN: 'legacy-admin-token-0123456789' };
const store = new MemoryAccountStore();
const H = 3600 * 1000, DAY = 24 * H;
let NOW = Date.parse('2026-06-15T12:00:00Z');

// tiny client: keeps its own cookie, sends JSON + Origin like the app does
function client(name) {
  const c = { name, cookie: '' };
  c.call = async (method, path, body, { origin = ORIGIN, ctype = 'application/json', headers = {}, now = NOW, e = env, handler = 'account', portalStore } = {}) => {
    const h = { ...headers };
    if (method !== 'GET') { if (ctype) h['content-type'] = ctype; if (origin) h.origin = origin; }
    if (c.cookie) h.cookie = 'account_session=' + c.cookie;
    const url = (handler === 'portal' ? 'https://equity.example.test/api/portal' : 'https://equity.example.test/api/account') + path;
    const req = new Request(url, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const res = handler === 'portal' ? await handlePortal(req, e, { store: portalStore, accounts: store, now }) : await handleAccount(req, e, { store, now });
    const sc = res.headers.get('set-cookie');
    if (sc) { c.setCookie = sc; const v = sc.match(/^account_session=([^;]*)/)?.[1]; if (v !== undefined) c.cookie = v; }
    let out = {}; try { out = await res.json(); } catch { /* none */ }
    return { status: res.status, body: out, headers: res.headers };
  };
  return c;
}
const A = client('alice'), B = client('bob'), V = client('vera'), X = client('mallory');

// ================= config, first user, SETUP_TOKEN, SIGNUP=off =================
const envSetup = { ...env, SETUP_TOKEN: 'first-user-setup-token', SIGNUP: 'off' };
let r = await A.call('GET', '/config', null, { e: envSetup });
assert(r.status === 200 && r.body.server === true && r.body.signup.firstUser && r.body.signup.needsSetupToken, 'config reports server mode and first-user setup');
r = await A.call('POST', '/signup', { name: 'Alice', email: 'alice@x.test', password: 'alice-password-1' }, { e: envSetup });
assert(r.status === 403 && r.body.error.code === 'setup_token_required', 'first user needs SETUP_TOKEN when it is set');
r = await A.call('POST', '/signup', { name: 'Alice', email: 'Alice@X.test ', password: 'alice-password-1', setupToken: 'first-user-setup-token' }, { e: envSetup });
assert(r.status === 200 && r.body.user.email === 'alice@x.test', 'first user signs up with the setup token');
assert(/HttpOnly/.test(A.setCookie) && /Secure/.test(A.setCookie) && /SameSite=Lax/.test(A.setCookie) && /Path=\/api;/.test(A.setCookie) && /Max-Age=604800/.test(A.setCookie), 'session cookie is HttpOnly, Secure, SameSite=Lax, Path=/api, 7 days');
r = await B.call('POST', '/signup', { name: 'Bob', email: 'bob@x.test', password: 'bob-password-12' }, { e: envSetup });
assert(r.status === 403 && r.body.error.code === 'signup_closed', 'SIGNUP=off closes sign-up for everyone else');
r = await B.call('POST', '/signup', { name: 'Bob', email: 'bob@x.test', password: 'short' });
assert(r.status === 400, 'short password refused');
r = await B.call('POST', '/signup', { name: 'Bob', email: 'bob@x.test', password: 'bob-password-12' });
assert(r.status === 200, 'sign-up open by default');
r = await X.call('POST', '/signup', { name: 'Dup', email: 'bob@x.test', password: 'another-password' });
assert(r.status === 409, 'duplicate email refused');
await X.call('POST', '/signup', { name: 'Mallory', email: 'mallory@x.test', password: 'mallory-password' });
const rawUsers = JSON.stringify(store.d.users);
assert(!rawUsers.includes('alice-password-1') && rawUsers.includes('scrypt$'), 'passwords stored as scrypt hashes only');
assert(!JSON.stringify(store.d.sessions).includes(A.cookie), 'session ids stored only as hashes');

// ================= CSRF / origin =================
r = await A.call('POST', '/companies', { name: 'Evil' }, { origin: 'https://evil.test' });
assert(r.status === 403 && r.body.error.code === 'forbidden_origin', 'foreign Origin refused');
r = await A.call('POST', '/companies', { name: 'Evil' }, { origin: '' });
assert(r.status === 403, 'missing Origin refused on a state-changing call');
r = await A.call('POST', '/companies', { name: 'Evil' }, { ctype: 'text/plain' });
assert(r.status === 415, 'non-JSON content type refused (form posts cannot reach the API)');
r = await A.call('POST', '/login', { email: 'alice@x.test', password: 'alice-password-1' }, { origin: 'https://evil.test' });
assert(r.status === 403, 'login refused from a foreign origin');
assert((await A.call('GET', '/companies')).body.companies.length === 0, 'no company was created by refused calls');

// ================= companies, isolation =================
r = await A.call('POST', '/companies', { name: 'Acme, Inc.' });
const acme = r.body.company.id;
assert(r.status === 200 && r.body.company.role === 'owner' && r.body.version === 1, 'create company: creator is owner, version 1');
r = await B.call('POST', '/companies', { name: 'Bobco', data: { company: { name: 'Bobco' }, ledger: [], secret: 'BOB-SECRET-123' } });
const bobco = r.body.company.id;
assert((await A.call('GET', '/companies')).body.companies.map(c => c.id).join() === acme, 'A lists only her own company');
assert((await B.call('GET', '/companies')).body.companies.map(c => c.id).join() === bobco, 'B lists only his own company');
for (const [m, p, b] of [['GET', `/companies/${bobco}/data`], ['PUT', `/companies/${bobco}/data`, { data: { x: 1 }, version: 1 }], ['PATCH', `/companies/${bobco}`, { name: 'Mine' }], ['DELETE', `/companies/${bobco}`], ['GET', `/companies/${bobco}/members`], ['POST', `/companies/${bobco}/invites`, { email: 'alice@x.test', role: 'owner' }], ['GET', `/companies/${bobco}/versions`], ['GET', `/companies/${bobco}/audit`], ['DELETE', `/companies/${bobco}/members/${(await store.getUserByEmail('bob@x.test')).id}`]]) {
  r = await A.call(m, p, b);
  assert(r.status === 404 && !JSON.stringify(r.body).includes('BOB-SECRET'), `A cannot ${m} ${p.replace(bobco, ':bobco')} (404, nothing leaked)`);
}
for (const guess of ['co_aaaaaaaaaaaa', 'co_' + bobco.slice(3, -1) + 'x', '../companies', 'x']) {
  r = await A.call('GET', `/companies/${encodeURIComponent(guess)}/data`);
  assert(r.status === 404, `guessed id ${guess} -> 404`);
}
assert((await B.call('GET', `/companies/${bobco}/data`)).body.data.secret === 'BOB-SECRET-123', 'B still reads his own data');

// ================= encryption at rest =================
const rec = store.d.data[bobco];
const rawAll = JSON.stringify(store.d);
assert(!rawAll.includes('BOB-SECRET-123'), 'nothing in the store contains the plaintext');
assert(!JSON.stringify(store.d.data).includes('BOB-SECRET') && !JSON.stringify(store.d.versions).includes('BOB-SECRET'), 'neither the current row nor versions contain plaintext');
assert(rec.iv && rec.tag && rec.ciphertext && Buffer.from(rec.iv, 'base64').length === 12 && Buffer.from(rec.tag, 'base64').length === 16, 'AES-GCM record has a 12-byte IV and 16-byte tag');
const keys = loadKeys(env);
const ct = Buffer.from(rec.ciphertext, 'base64'); ct[0] ^= 1;
let threw = false; try { decryptJson(keys, bobco, { ...rec, ciphertext: ct.toString('base64') }); } catch { threw = true; }
assert(threw, 'tampered ciphertext fails to decrypt');
threw = false; try { decryptJson(keys, acme, rec); } catch { threw = true; }
assert(threw, "ciphertext moved to another company's id fails (company id is the AAD)");
store.d.data[bobco] = { ...rec, ciphertext: ct.toString('base64') };
r = await B.call('GET', `/companies/${bobco}/data`);
assert(r.status === 500 && !JSON.stringify(r.body).includes('BOB'), 'tampered row -> 500, no data returned');
store.d.data[bobco] = rec;
const enc2 = encryptJson(keys, 'co_x', { a: 1 }), enc3 = encryptJson(keys, 'co_x', { a: 1 });
assert(enc2.iv !== enc3.iv && enc2.ciphertext !== enc3.ciphertext, 'fresh IV per write');
const rotated = loadKeys({ ...env, DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'), DATA_ENCRYPTION_KEYS_OLD: KEY });
assert(decryptJson(rotated, bobco, rec).secret === 'BOB-SECRET-123', 'after key rotation the old key still decrypts (DATA_ENCRYPTION_KEYS_OLD)');
threw = false; try { loadKeys({ NODE_ENV: 'production' }); } catch (e) { threw = e.status === 503; }
assert(threw, 'production without DATA_ENCRYPTION_KEY refuses');
r = await A.call('GET', '/config', null, { e: { ...env, DATA_ENCRYPTION_KEY: '' } });
assert(r.status === 503, 'API answers 503 in production without a key');
threw = false; try { loadKeys({ NODE_ENV: 'production', DATA_ENCRYPTION_KEY: 'abc' }); } catch { threw = true; }
assert(threw, 'malformed key refused');

// ================= data versions, If-Match, conflicts =================
r = await A.call('GET', `/companies/${acme}/data`);
assert(r.status === 200 && r.body.data === null && r.body.version === 1 && r.headers.get('etag') === '"1"', 'new company has empty data at version 1');
r = await A.call('PUT', `/companies/${acme}/data`, { data: { company: { name: 'Acme' }, ledger: [1] } }, { headers: { 'if-match': '"1"' } });
assert(r.status === 200 && r.body.version === 2, 'PUT with If-Match 1 -> version 2');
r = await A.call('PUT', `/companies/${acme}/data`, { data: { company: { name: 'Acme' }, ledger: [1, 2] } });
assert(r.status === 428, 'PUT without If-Match refused');
r = await A.call('PUT', `/companies/${acme}/data`, { data: { company: { name: 'stale' } } }, { headers: { 'if-match': '"1"' } });
assert(r.status === 409 && r.body.error.code === 'version_conflict' && r.body.error.version === 2, 'stale If-Match -> 409 with the server version');
assert((await A.call('GET', `/companies/${acme}/data`)).body.data.company.name === 'Acme', 'the conflicting write changed nothing');
r = await A.call('PUT', `/companies/${acme}/data`, { data: [1, 2] }, { headers: { 'if-match': '2' } });
assert(r.status === 400, 'data must be an object');
for (let i = 0; i < 25; i++) await A.call('PUT', `/companies/${acme}/data`, { data: { company: { name: 'Acme' }, n: i } }, { headers: { 'if-match': String(2 + i) } });
r = await A.call('GET', `/companies/${acme}/versions`);
assert(r.body.versions.length === 20 && r.body.versions[0].version === 27, 'only the last 20 versions are kept');
r = await A.call('POST', `/companies/${acme}/versions/20/restore`, {});
assert(r.status === 200 && r.body.version === 28, 'restore writes a new version');
assert((await A.call('GET', `/companies/${acme}/data`)).body.data.n === 17, 'restored the old content');
r = await A.call('GET', `/companies/${acme}/audit`);
const auditBlob = JSON.stringify(r.body);
assert(r.body.events.some(e => e.action === 'data.restored') && r.body.events.some(e => e.action === 'data.updated' && e.detail.version === 2), 'audit records who changed what, when');
assert(!auditBlob.includes('"ledger"') && !JSON.stringify(store.d.audit).includes('BOB-SECRET'), 'audit holds no data payloads');

// ================= invites, roles, viewer read-only =================
r = await A.call('POST', `/companies/${acme}/invites`, { email: 'vera@x.test', role: 'viewer' });
const vInv = r.body;
assert(r.status === 200 && vInv.link === `${ORIGIN}/#/invite/${vInv.token}` && vInv.expiresAt === NOW + 7 * DAY, 'invite link (7 days) built from APP_ORIGIN');
assert(!JSON.stringify(store.d.invites).includes(vInv.token), 'invite token stored only as a hash');
r = await V.call('POST', '/invites/inspect', { token: vInv.token });
assert(r.status === 200 && r.body.company === 'Acme, Inc.' && r.body.existing === false && r.body.role === 'viewer', 'inspect shows company and role');
// sign-up closed but the invited email may join
r = await V.call('POST', '/signup', { name: 'Vera', email: 'vera@x.test', password: 'vera-password-1', inviteToken: vInv.token }, { e: { ...env, SIGNUP: 'off' } });
assert(r.status === 200, 'invited email can sign up while SIGNUP=off');
r = await X.call('POST', '/invites/accept', { token: vInv.token });
assert(r.status === 403 && r.body.error.code === 'wrong_account', "another account cannot accept someone else's invite");
r = await V.call('POST', '/invites/accept', { token: vInv.token });
assert(r.status === 200 && r.body.company.id === acme && r.body.company.role === 'viewer', 'invite accepted');
r = await V.call('POST', '/invites/accept', { token: vInv.token });
assert(r.status === 400, 'invite works only once');
r = await A.call('POST', `/companies/${acme}/invites`, { email: 'late@x.test', role: 'admin' });
const late = r.body.token;
r = await A.call('POST', '/invites/inspect', { token: late }, { now: NOW + 7 * DAY + 1 });
assert(r.status === 410, 'invite expires after 7 days');
r = await V.call('GET', `/companies/${acme}/data`);
assert(r.status === 200 && r.body.role === 'viewer' && r.body.data.n === 17, 'viewer can read');
r = await V.call('PUT', `/companies/${acme}/data`, { data: { hacked: true } }, { headers: { 'if-match': '28' } });
assert(r.status === 403, 'viewer cannot write data');
for (const [m, p, b] of [['PATCH', `/companies/${acme}`, { name: 'V' }], ['DELETE', `/companies/${acme}`], ['POST', `/companies/${acme}/invites`, { email: 'z@x.test', role: 'viewer' }], ['POST', `/companies/${acme}/versions/20/restore`, {}]]) {
  r = await V.call(m, p, b); assert(r.status === 403, `viewer cannot ${m} ${p.replace(acme, ':acme')}`);
}
const vera = (await store.getUserByEmail('vera@x.test')).id, alice = (await store.getUserByEmail('alice@x.test')).id, bob = (await store.getUserByEmail('bob@x.test')).id;
r = await V.call('PATCH', `/companies/${acme}/members/${vera}`, { role: 'owner' });
assert(r.status === 403, 'viewer cannot promote herself');
r = await A.call('PATCH', `/companies/${acme}/members/${vera}`, { role: 'admin' });
assert(r.status === 200, 'owner makes the viewer an admin');
r = await V.call('PUT', `/companies/${acme}/data`, { data: { company: { name: 'Acme' }, by: 'vera' } }, { headers: { 'if-match': '28' } });
assert(r.status === 200 && r.body.version === 29, 'admin can write');
r = await V.call('DELETE', `/companies/${acme}`);
assert(r.status === 403, 'admin cannot delete the company');
r = await V.call('PATCH', `/companies/${acme}/members/${alice}`, { role: 'viewer' });
assert(r.status === 403, 'admin cannot demote an owner');
r = await V.call('POST', `/companies/${acme}/invites`, { email: 'o@x.test', role: 'owner' });
assert(r.status === 403, 'admin cannot invite an owner');
r = await A.call('PATCH', `/companies/${acme}/members/${alice}`, { role: 'admin' });
assert(r.status === 409, 'the last owner cannot step down');
r = await A.call('GET', `/companies/${acme}/members`);
assert(r.status === 200 && r.body.members.length === 2 && r.body.invites.some(i => i.email === 'late@x.test'), 'members and live invites listed');
r = await A.call('DELETE', `/companies/${acme}/members/${vera}`);
assert(r.status === 200 && (await V.call('GET', `/companies/${acme}/data`)).status === 404, 'removed member loses access at once');
r = await A.call('PATCH', `/companies/${bobco}/members/${bob}`, { role: 'viewer' });
assert(r.status === 404, "A cannot change roles in B's company");

// ================= sign-in, lockout, TOTP, backup codes =================
const L = client('login');
r = await L.call('POST', '/login', { email: 'nobody@x.test', password: 'whatever-123' });
assert(r.status === 401 && r.body.error.code === 'bad_credentials', 'unknown email: same answer as wrong password');
for (let i = 0; i < 5; i++) r = await L.call('POST', '/login', { email: 'mallory@x.test', password: 'wrong-password-' + i });
r = await L.call('POST', '/login', { email: 'mallory@x.test', password: 'mallory-password' });
assert(r.status === 429 && r.body.error.code === 'locked', 'five wrong passwords lock the account, even for the right password');
r = await L.call('POST', '/login', { email: 'mallory@x.test', password: 'mallory-password' }, { now: NOW + 15 * 60 * 1000 + 1 });
assert(r.status === 200, 'lock lifts after 15 minutes');
_resetLimiter();

r = await A.call('POST', '/2fa/start', {});
const secret = r.body.secret;
assert(r.status === 200 && /^[A-Z2-7]{32}$/.test(secret) && r.body.uri.startsWith('otpauth://'), '2fa start gives a secret');
r = await A.call('POST', '/2fa/enable', { code: '000000' });
assert(r.status === 400, 'wrong code does not enable 2fa');
r = await A.call('POST', '/2fa/enable', { code: await totp(secret, NOW) });
const backups = r.body.backupCodes;
assert(r.status === 200 && backups.length === 8, '2fa enabled with 8 backup codes');
assert(!JSON.stringify(store.d.users).includes(backups[0]), 'backup codes stored only as hashes');
assert((await A.call('GET', '/me')).body.twoStep.enabled, '/me reports two-step on');
const A2 = client('alice-phone');
r = await A2.call('POST', '/login', { email: 'alice@x.test', password: 'alice-password-1' });
assert(r.status === 200 && r.body.needsCode && r.body.ticket && !A2.cookie, 'password alone gives a ticket, not a session');
const ticket = r.body.ticket;
r = await A2.call('POST', '/login/verify', { ticket, code: await totp(secret, NOW) }, { now: NOW + 1000 });
assert(r.status === 401, 'the code used to enable 2fa cannot be replayed');
r = await A2.call('POST', '/login/verify', { ticket, code: await totp(secret, NOW + 60000) }, { now: NOW + 60000 });
assert(r.status === 200 && !!A2.cookie, 'a fresh TOTP code completes sign-in');
r = await A2.call('POST', '/login/verify', { ticket, code: backups[0] }, { now: NOW + 61000 });
assert(r.status === 401, 'a ticket works once');
const A3 = client('alice-laptop');
r = await A3.call('POST', '/login', { email: 'alice@x.test', password: 'alice-password-1' });
r = await A3.call('POST', '/login/verify', { ticket: r.body.ticket, code: backups[1].toLowerCase() });
assert(r.status === 200, 'a backup code works (case-insensitive)');
const A4 = client('again');
r = await A4.call('POST', '/login', { email: 'alice@x.test', password: 'alice-password-1' });
r = await A4.call('POST', '/login/verify', { ticket: r.body.ticket, code: backups[1] });
assert(r.status === 401, 'each backup code works once');
r = await A4.call('POST', '/login', { email: 'alice@x.test', password: 'alice-password-1' }, { now: NOW + 10 * 60000 });
r = await A4.call('POST', '/login/verify', { ticket: r.body.ticket, code: await totp(secret, NOW + 10 * 60000) }, { now: NOW + 16 * 60000 });
assert(r.status === 401 && r.body.error.code === 'ticket_expired', 'a ticket expires after 5 minutes');
_resetLimiter();

// ================= sessions: list, revoke, idle and absolute expiry, password change =================
r = await A.call('GET', '/sessions');
assert(r.status === 200 && r.body.sessions.length >= 3 && r.body.sessions.filter(s => s.current).length === 1, 'list my sessions, current one marked');
const phone = r.body.sessions.find(s => !s.current);
r = await B.call('POST', `/sessions/${phone.id}/revoke`, {});
assert(r.status === 404, "cannot revoke another user's session");
r = await A.call('POST', `/sessions/${phone.id}/revoke`, {});
assert(r.status === 200, 'revoke one of my sessions');
const stillA2 = (await A2.call('GET', '/me')).status, stillA3 = (await A3.call('GET', '/me')).status;
assert([stillA2, stillA3].filter(s => s === 401).length === 1, 'the revoked session is signed out at once');
const I = client('idle');
await I.call('POST', '/login', { email: 'bob@x.test', password: 'bob-password-12' });
assert((await I.call('GET', '/me', null, { now: NOW + 11 * H })).status === 200, 'active within 12 hours');
assert((await I.call('GET', '/me', null, { now: NOW + 22 * H })).status === 200, 'activity extends the idle window');
assert((await I.call('GET', '/me', null, { now: NOW + 34 * H + 1 })).status === 401, 'idle for 12 hours -> signed out');
const K = client('keepalive');
await K.call('POST', '/login', { email: 'bob@x.test', password: 'bob-password-12' });
let alive = true; for (let t = 10; t < 7 * 24; t += 10) alive = alive && (await K.call('GET', '/me', null, { now: NOW + t * H })).status === 200;
assert(alive && (await K.call('GET', '/me', null, { now: NOW + 7 * DAY + 1 })).status === 401, 'absolute limit of 7 days even when active');
const B2 = client('bob2');
await B2.call('POST', '/login', { email: 'bob@x.test', password: 'bob-password-12' });
r = await B.call('POST', '/password', { current: 'nope-nope-nope', password: 'bob-password-new' });
assert(r.status === 401, 'password change needs the current password');
r = await B.call('POST', '/password', { current: 'bob-password-12', password: 'bob-password-new' });
assert(r.status === 200 && (await B2.call('GET', '/me')).status === 401 && (await B.call('GET', '/me')).status === 200, 'password change signs out other sessions, keeps this one');
r = await B.call('POST', '/logout', {});
assert(r.status === 200 && (await B.call('GET', '/me')).status === 401, 'sign out ends the session server-side');
r = await A.call('POST', '/2fa/disable', { password: 'wrong-wrong-wrong' });
assert(r.status === 401, '2fa disable needs the password');
r = await A.call('POST', '/2fa/disable', { password: 'alice-password-1' });
assert(r.status === 200 && !(await A.call('GET', '/me')).body.twoStep.enabled, '2fa turned off');

// ================= holder portal admin via account session, scoped to its company =================
_resetLimiter();
const portalStore = new MemoryStore();
const snap = (id) => ({ holder: { id, name: 'H ' + id }, awards: [] });
const P = (c, m, p, b, headers) => c.call(m, p, b, { handler: 'portal', portalStore, headers });
await B.call('POST', '/login', { email: 'bob@x.test', password: 'bob-password-new' });
r = await P(A, 'POST', '/publish', { snapshots: [{ holderId: 'h_alice1', snapshot: snap('h_alice1') }] }, { 'x-company-id': acme });
assert(r.status === 200 && r.body.published === 1, 'owner publishes portal snapshots for her company with her session');
r = await P(B, 'POST', '/publish', { snapshots: [{ holderId: 'h_bob1', snapshot: snap('h_bob1') }] }, { 'x-company-id': bobco });
assert(r.status === 200, 'B publishes for his company');
r = await P(A, 'GET', '/admin/status', null, { 'x-company-id': acme });
assert(r.status === 200 && r.body.holders.map(h => h.holderId).join() === 'h_alice1' && r.body.companyId === acme, "portal status lists only her company's holders");
r = await P(A, 'GET', '/admin/status', null, { 'x-company-id': bobco });
assert(r.status === 401, "A's session cannot act on B's company in the portal");
r = await P(A, 'POST', '/publish', { snapshots: [{ holderId: 'h_bob1', snapshot: snap('h_bob1') }] }, { 'x-company-id': acme });
assert(r.status === 409, "A cannot overwrite B's holder by reusing its id");
r = await P(A, 'POST', '/revoke', { holderId: 'h_bob1' }, { 'x-company-id': acme });
assert(r.status === 200 && r.body.revoked === false && !!(await portalStore.get('snapshots', 'h_bob1')), "A cannot revoke B's holder");
r = await P(A, 'POST', '/invites', { holderId: 'h_bob1', email: 'evil@x.test' }, { 'x-company-id': acme });
assert(r.status === 409, "A cannot invite into B's holder");
await V.call('POST', '/login', { email: 'vera@x.test', password: 'vera-password-1' });
r = await A.call('POST', `/companies/${acme}/invites`, { email: 'vera@x.test', role: 'viewer' });
await V.call('POST', '/invites/accept', { token: r.body.token });
r = await P(V, 'GET', '/admin/status', null, { 'x-company-id': acme });
assert(r.status === 401, 'a viewer cannot use the portal admin routes');
r = await P(X, 'GET', '/requests', null, {});
assert(r.status === 401, 'no token and no company: refused');
// legacy token path still works; it acts on the default company (oldest company here: acme)
const tokenH = { authorization: 'Bearer ' + env.PORTAL_ADMIN_TOKEN };
r = await P(client('t'), 'GET', '/admin/status', null, tokenH);
assert(r.status === 200 && r.body.via === 'token' && r.body.holders.map(h => h.holderId).join() === 'h_alice1', 'PORTAL_ADMIN_TOKEN still works, scoped to the default company');
r = await P(client('t'), 'GET', '/admin/status', null, { authorization: 'Bearer wrong-token-wrong-token' });
assert(r.status === 401, 'wrong admin token refused');
r = await client('t').call('GET', '/admin/status', null, { handler: 'portal', portalStore, headers: tokenH, e: { ...env, PORTAL_DEFAULT_COMPANY_ID: bobco } });
assert(r.status === 200 && r.body.holders.map(h => h.holderId).join() === 'h_bob1', 'PORTAL_DEFAULT_COMPANY_ID picks the token-path company');
await portalStore.put('snapshots', 'h_legacy', { holderId: 'h_legacy', publishedAt: 1, snapshot: snap('h_legacy') }, { holderId: 'h_legacy' });
r = await P(A, 'GET', '/admin/status', null, { 'x-company-id': acme });
assert(r.body.holders.some(h => h.holderId === 'h_legacy'), 'rows from before accounts belong to the default company');
r = await P(B, 'GET', '/admin/status', null, { 'x-company-id': bobco });
assert(!r.body.holders.some(h => h.holderId === 'h_legacy'), '...and not to any other company');

// ================= delete =================
r = await B.call('DELETE', `/companies/${bobco}`, {});
assert(r.status === 200 && !store.d.data[bobco] && !store.d.versions[bobco] && (await B.call('GET', '/companies')).body.companies.length === 0, 'owner deletes the company with its data and versions');
assert(store.d.audit.some(a => a.companyId === bobco && a.action === 'company.deleted'), 'deletion is audited');

console.log(failed ? `\n${failed} FAILED` : '\nall account tests passed');
process.exit(failed ? 1 : 0);
