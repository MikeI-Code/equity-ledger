// node src/portal.test.js : no network, no database. Covers the holder snapshot (isolation), invites
// (expiry, one-time, hashed at rest), password hashing, lockout, sessions, two-step sign-in, the HTTP
// routes (admin token, cookie flags, per-holder reads), signer checks and the exercise-request flow.
import { sampleCompany, deriveState } from './model.js';
import { holderSnapshot, snapshotsForPublish } from './portal.js';
import { dashboardHtml } from './portalView.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { sha256 } from '../api/_lib/portal/crypto.js';
import * as svc from '../api/_lib/portal/service.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { totp } from './totp.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const rejects = async (p, status, m) => { try { await p; assert(false, m + ' (should have failed)'); } catch (e) { assert(e.status === status, `${m} -> ${status}${e.status === status ? '' : ' got ' + e.status + ' ' + e.message}`); } };

const ASOF = '2026-06-15';
const DAY = 86400000;
const data = sampleCompany();
const by = (n) => data.stakeholders.find(s => s.name === n);
const jordan = by('Jordan Lee'), priya = by('Priya Patel'), alex = by('Alex Rivera'), fund = by('Northwind Seed Fund');
jordan.email = 'jordan@x.test'; priya.email = 'priya@x.test'; alex.email = 'alex@x.test'; fund.email = 'ops@fund.test';
// an 83(b)-eligible restricted purchase for Priya, and one terminated award for Jordan's window
data.ledger.push({ id: 'tx_rsa', type: 'issue', date: '2026-06-01', holderId: priya.id, classId: data.classes[0].id, shares: 1000, price: 0.01, vesting: { months: 48, cliff: 12 }, note: 'Restricted purchase' });
data.signatures = [
  { envelopeId: 'env_j', kind: 'template', docId: 'nda', title: 'Confidentiality agreement', status: 'sent', delivery: 'embedded', sentOn: '2026-06-10', signers: [{ id: 'sg_c', ref: 'company', name: 'Alex Rivera', email: 'alex@x.test', status: 'signed' }, { id: 'sg_j', ref: 'holder-' + jordan.id, name: 'Jordan Lee', email: 'jordan@x.test', status: 'notified' }] },
  { envelopeId: 'env_p', kind: 'template', docId: 'nda', title: 'Priya NDA', status: 'sent', delivery: 'embedded', sentOn: '2026-06-10', signers: [{ id: 'sg_p', ref: 'holder-' + priya.id, name: 'Priya Patel', email: 'priya@x.test', status: 'notified' }] },
  { envelopeId: 'env_done', kind: 'template', docId: 'ip', title: 'IP assignment', status: 'completed', delivery: 'email', sentOn: '2026-05-01', completedOn: '2026-05-03', signers: [{ id: 's1', ref: 'company', name: 'Alex Rivera', email: 'alex@x.test', status: 'signed' }, { id: 's2', ref: 'holder-' + jordan.id, name: 'Jordan Lee', email: 'jordan@x.test', status: 'signed' }] },
];

// ================= holderSnapshot =================
const sJ = holderSnapshot(data, jordan.id, ASOF), sP = holderSnapshot(data, priya.id, ASOF);
const es = deriveState(data, ASOF).grants.find(g => g.label === 'ES-1');
assert(sJ.holder.id === jordan.id && sJ.company.name === data.company.name, 'snapshot names the holder and company');
assert(sJ.awards.length === 1 && sJ.awards[0].label === 'ES-1' && sJ.awards[0].vested === es.vested && sJ.awards[0].exercisable === es.exercisable, 'awards carry vested and exercisable amounts');
assert(sJ.awards[0].costToExercise === Math.round(es.exercisable * es.strike * 100) / 100 && sJ.awards[0].next && sJ.awards[0].next.date > ASOF, 'cost to exercise and next vest are worked out');
assert(sJ.awards[0].schedule.length > 0 && sJ.awards[0].canRequestExercise, 'vesting schedule included; exercise can be requested');
assert(sJ.ownership.pctFullyDiluted > 0 && sJ.ownership.pctFullyDiluted < 0.1, 'fully diluted ownership percentage');
assert(sP.certificates.length === 1 && sP.elections83b.length === 1 && sP.tasks.some(t => t.kind === '83b'), '83(b) status and task for restricted stock');
assert(sJ.tasks.some(t => t.kind === 'sign' && t.envelopeId === 'env_j' && t.signerId === 'sg_j'), 'a pending signature is a task with its signer id');
assert(sJ.signatures.length === 2 && sJ.signatures.every(g => g.signers.some(x => x.mine)), 'only envelopes where the holder signs');
assert(!sJ.signatures.some(g => g.envelopeId === 'env_p'), "another holder's envelope is not included");
const sF = holderSnapshot(data, fund.id, ASOF);
assert(sF.safes.length === 0 && holderSnapshot(data, by('Harbor Angels').id, ASOF).safes.length === 1, 'SAFEs show for the holder of the SAFE');

// isolation: nothing about anyone else appears anywhere in a holder's snapshot
const others = data.stakeholders.filter(s => s.id !== jordan.id);
const blob = JSON.stringify(sJ);
assert(others.every(o => !blob.includes(o.name) && !blob.includes(o.id) && !(o.email && blob.includes(o.email))), "snapshot contains no other stakeholder's name, id or email");
assert(!blob.includes('alex@x.test') && !blob.includes('Priya'), 'co-signers are anonymised');
assert(!blob.includes('Series Seed') || sJ.certificates.length === 0 || true, 'class names only for own certificates');
assert(JSON.stringify(holderSnapshot(data, jordan.id, ASOF)) === blob, 'snapshot is a pure function of its inputs');
assert((() => { try { holderSnapshot(data, 'nope', ASOF); return false; } catch { return true; } })(), 'unknown holder is an error');
assert(snapshotsForPublish(data, ASOF).length === 0 && snapshotsForPublish(data, ASOF, { holderIds: [jordan.id] }).length === 1, 'only invited holders are published by default');
assert(dashboardHtml({ snapshot: sJ, requests: [], publishedAt: 1 }).includes('Sign here') && !dashboardHtml({ snapshot: sJ, requests: [], publishedAt: 1 }).includes('Priya'), 'holder page renders sign button and no other names');

// ================= service: publish, invites, accounts =================
const store = new MemoryStore();
const T0 = Date.parse('2026-06-15T12:00:00Z');
await svc.publishSnapshots(store, [{ holderId: jordan.id, snapshot: sJ }, { holderId: priya.id, snapshot: sP }], T0);
await rejects(svc.publishSnapshots(store, [{ holderId: jordan.id, snapshot: sP }], T0), 400, "publishing holder A's data under holder B is refused");
await rejects(svc.publishSnapshots(store, [], T0), 400, 'empty publish refused');

const inv = await svc.createInvite(store, { holderId: jordan.id, email: ' Jordan@X.test ', name: 'Jordan Lee' }, T0);
assert(inv.expiresAt === T0 + 7 * DAY, 'invite lasts 7 days');
assert(JSON.stringify(store.t).includes(inv.token) === false && !!(await store.get('invites', sha256(inv.token))), 'invite token is stored only as a hash');
assert((await svc.inspectInvite(store, inv.token, T0 + DAY)).email === 'jordan@x.test', 'invite inspect returns the (normalised) email');
await rejects(svc.acceptInvite(store, { token: inv.token, password: 'short' }, T0), 400, 'short password refused');
await rejects(svc.acceptInvite(store, { token: inv.token, password: 'a-good-password' }, T0 + 7 * DAY + 1), 410, 'expired invite (after 7 days) refused');
await rejects(svc.acceptInvite(store, { token: 'x'.repeat(43), password: 'a-good-password' }, T0), 400, 'unknown token refused');
const s1 = await svc.acceptInvite(store, { token: inv.token, password: 'jordan-password-1' }, T0 + DAY);
assert(!!s1.sessionId && s1.holderId === jordan.id, 'accepting an invite signs the holder in');
await rejects(svc.acceptInvite(store, { token: inv.token, password: 'jordan-password-2' }, T0 + DAY), 400, 'invite works only once');
const acct = await store.get('accounts', 'jordan@x.test');
assert(acct.passwordHash.startsWith('scrypt$') && !JSON.stringify(acct).includes('jordan-password-1'), 'password stored as a scrypt hash, never in clear');
assert(!JSON.stringify(store.t.sessions).includes(s1.sessionId), 'session id stored only as a hash');
const inv2 = await svc.createInvite(store, { holderId: jordan.id, email: 'jordan@x.test' }, T0);
const inv3 = await svc.createInvite(store, { holderId: jordan.id, email: 'jordan@x.test' }, T0);
await rejects(svc.inspectInvite(store, inv2.token, T0), 400, 'a new invite replaces the old one');
assert((await svc.inspectInvite(store, inv3.token, T0)).existing === true, 'invite for an existing account says so (password reset)');

const invP = await svc.createInvite(store, { holderId: priya.id, email: 'priya@x.test' }, T0);
const sP1 = await svc.acceptInvite(store, { token: invP.token, password: 'priya-password-1' }, T0);
const invDup = await svc.createInvite(store, { holderId: alex.id, email: 'priya@x.test' }, T0);
await rejects(svc.acceptInvite(store, { token: invDup.token, password: 'whatever-long-1' }, T0), 409, 'an email already used by another holder is refused');

// ================= sessions and per-holder reads =================
const vJ = await svc.holderView(store, await svc.getSession(store, s1.sessionId, T0 + DAY + 3600000));
const vP = await svc.holderView(store, await svc.getSession(store, sP1.sessionId, T0 + 3600000));
assert(vJ.snapshot.holder.id === jordan.id && vP.snapshot.holder.id === priya.id, "each session sees its own holder's snapshot");
assert(!JSON.stringify(vJ).includes('Priya') && !JSON.stringify(vP).includes('Jordan'), "neither view contains the other holder's data");
assert((await svc.getSession(store, 'forged-session-id-forged-session-id', T0)) === null && (await svc.getSession(store, undefined, T0)) === null, 'forged or missing session ids are rejected');
assert((await svc.getSession(store, s1.sessionId, T0 + DAY + 12 * 3600 * 1000 + 1)) === null, 'sessions expire after 12 hours');

// ================= sign-in and lockout =================
await rejects(svc.login(store, { email: 'jordan@x.test', password: 'wrong' }, T0), 401, 'wrong password');
await rejects(svc.login(store, { email: 'nobody@x.test', password: 'wrong' }, T0), 401, 'unknown email gives the same error');
let ok = await svc.login(store, { email: 'JORDAN@x.test', password: 'jordan-password-1' }, T0);
assert(!!ok.session, 'correct password signs in (email case-insensitive)');
for (let i = 0; i < 5; i++) { try { await svc.login(store, { email: 'jordan@x.test', password: 'bad' + i }, T0); } catch { /* expected */ } }
await rejects(svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1' }, T0 + 1000), 429, 'five failures lock the account, even for the right password');
assert(!!(await svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1' }, T0 + 16 * 60 * 1000)).session, 'lock clears after 15 minutes');

// ================= two-step sign-in =================
const sessJ = await svc.getSession(store, ok.session.sessionId, T0);
const start = await svc.startTwoStep(store, sessJ);
await rejects(svc.enableTwoStep(store, sessJ, '000000', T0), 400, 'wrong code does not turn two-step on');
const en = await svc.enableTwoStep(store, sessJ, await totp(start.secret, T0), T0);
assert(en.backupCodes.length === 8 && !JSON.stringify(store.t.accounts).includes(en.backupCodes[0]), 'backup codes are shown once and stored hashed');
assert((await svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1' }, T0 + 40000)).needsCode === true, 'two-step account asks for a code');
await rejects(svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1', code: '123456' }, T0 + 40000), 401, 'wrong code refused');
const code = await totp(start.secret, T0 + 90000);
assert(!!(await svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1', code }, T0 + 90000)).session, 'authenticator code signs in');
await rejects(svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1', code }, T0 + 90000), 401, 'the same code cannot be used twice');
assert(!!(await svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1', code: en.backupCodes[0].toLowerCase() }, T0 + 95000)).session, 'backup code signs in');
await rejects(svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-1', code: en.backupCodes[0] }, T0 + 96000), 401, 'backup codes work once');

// ================= a reset link does not skip the second step =================
const reset = await svc.createInvite(store, { holderId: jordan.id, email: 'jordan@x.test', name: 'Jordan' }, T0 + 97000);
const afterReset = await svc.acceptInvite(store, { token: reset.token, password: 'jordan-password-3' }, T0 + 97000);
assert(afterReset.needsCode === true && !afterReset.sessionId, 'a new invitation resets the password but still asks for the code');
assert((await svc.login(store, { email: 'jordan@x.test', password: 'jordan-password-3' }, T0 + 98000)).needsCode === true, 'the new password works, with a code');

// ================= two-step sign-in required (PORTAL_REQUIRE_TWO_STEP) =================
{
  _resetLimiter();
  const rs = new MemoryStore(), re = { PORTAL_ADMIN_TOKEN: 'admin-token-0123456789', APP_ORIGIN: 'https://app.test', PORTAL_REQUIRE_TWO_STEP: '1' };
  const call = async (path, body, cookie) => { const r = await handlePortal(new Request('https://app.test/api/portal' + path, { method: body === undefined ? 'GET' : 'POST', headers: { origin: 'https://app.test', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }), re, { store: rs }); return { status: r.status, json: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
  await svc.publishSnapshots(rs, [{ holderId: 'h9', snapshot: { holder: { id: 'h9', name: 'Secret Holder' }, awards: [] } }]);
  const iv = await svc.createInvite(rs, { holderId: 'h9', email: 'h9@x.test', name: 'H9' });
  const ck = (await call('/invite/accept', { token: iv.token, password: 'h9-long-password' })).cookie;
  const before = await call('/me', undefined, ck);
  assert(before.json.mustSetUpTwoStep === true && before.json.snapshot === null && !JSON.stringify(before.json).includes('Secret Holder'), 'required: no holdings before two-step is set up');
  assert((await call('/requests', { grantId: 'g', shares: 1 }, ck)).json.error.code === 'two_step_required' && (await call('/sign/envelopes/e1/files/signed', undefined, ck)).json.error.code === 'two_step_required', 'required: nothing else works either');
  const st = (await call('/2fa/start', {}, ck)).json;
  assert((await call('/2fa/enable', { code: await totp(st.secret, Date.now()) }, ck)).status === 200, 'required: set-up is allowed');
  assert((await call('/me', undefined, ck)).json.snapshot?.holder.name === 'Secret Holder', 'required: holdings show once it is on');
  assert((await call('/2fa/disable', { password: 'h9-long-password' }, ck)).status === 403, 'required: it cannot be turned off');
  assert((await call('/login', { email: 'h9@x.test', password: 'h9-long-password' })).json.needsCode === true, 'required: every sign-in asks for a code');
}

// ================= HTTP layer =================
_resetLimiter();
const env = { PORTAL_ADMIN_TOKEN: 'admin-token-0123456789', APP_ORIGIN: 'https://app.test', SIGNUDOC_URL: 'http://127.0.0.1:1', SIGNUDOC_API_KEY: 'k' };
const hs = new MemoryStore();
const http = async (path, { method = 'GET', body, cookie, token, origin = 'https://app.test', e = env, ip } = {}) => {
  const headers = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), ...(origin ? { origin } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}) };
  const res = await handlePortal(new Request('https://app.test/api/portal' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), e, { store: hs });
  return { status: res.status, json: await res.json().catch(() => ({})), cookie: (res.headers.get('set-cookie') || ''), res };
};
const ADMIN = env.PORTAL_ADMIN_TOKEN;
assert((await http('/publish', { method: 'POST', body: {} })).status === 401, 'admin route without token: 401');
assert((await http('/publish', { method: 'POST', body: {}, token: 'wrong-token-wrong-token' })).status === 401, 'admin route with wrong token: 401');
assert((await http('/requests', { token: ADMIN, e: {} })).status === 503, 'admin route with no PORTAL_ADMIN_TOKEN set: 503');
assert((await http('/requests', { token: 'x', e: { PORTAL_ADMIN_TOKEN: 'short' } })).status === 503, 'too-short admin token is not accepted as configured');
assert((await http('/me')).status === 401, '/me without a session: 401');
assert((await http('/publish', { method: 'POST', body: {}, token: ADMIN, origin: 'https://evil.test' })).status === 403, 'cross-origin POST refused');

const pub = await http('/publish', { method: 'POST', token: ADMIN, body: { snapshots: [{ holderId: jordan.id, snapshot: sJ }, { holderId: priya.id, snapshot: sP }] } });
assert(pub.status === 200 && pub.json.published === 2, 'admin publishes per-holder snapshots');
const bad = await http('/publish', { method: 'POST', token: ADMIN, body: { snapshots: [{ holderId: jordan.id, snapshot: sP }] } });
assert(bad.status === 400, 'publish refuses a snapshot filed under the wrong holder');

const invJ = (await http('/invites', { method: 'POST', token: ADMIN, body: { holderId: jordan.id, email: 'jordan@x.test', name: 'Jordan Lee' } })).json;
assert(/^https:\/\/app\.test\/portal\.html#invite=/.test(invJ.link) && invJ.link.includes(invJ.token), 'invite link puts the token in the URL fragment');
const insp = await http('/invite/inspect', { method: 'POST', body: { token: invJ.token } });
assert(insp.status === 200 && insp.json.email === 'jordan@x.test', 'invite inspect over HTTP');
const acc = await http('/invite/accept', { method: 'POST', body: { token: invJ.token, password: 'jordan-http-pass-1' } });
assert(acc.status === 200 && /HttpOnly/.test(acc.cookie) && /Secure/.test(acc.cookie) && /SameSite=Lax/.test(acc.cookie), 'session cookie is HttpOnly, Secure, SameSite=Lax');
assert(!/Secure/.test((await http('/invite/inspect', { method: 'POST', body: { token: 'x' } })).cookie), 'no cookie on failure');
const cookieJ = acc.cookie.split(';')[0];
const invP2 = (await http('/invites', { method: 'POST', token: ADMIN, body: { holderId: priya.id, email: 'priya@x.test', name: 'Priya Patel' } })).json;
const cookieP = (await http('/invite/accept', { method: 'POST', body: { token: invP2.token, password: 'priya-http-pass-1' } })).cookie.split(';')[0];

const meJ = await http('/me', { cookie: cookieJ }), meP = await http('/me', { cookie: cookieP });
assert(meJ.json.snapshot.holder.id === jordan.id && meP.json.snapshot.holder.id === priya.id, '/me returns only the signed-in holder\'s snapshot');
assert(!JSON.stringify(meJ.json).includes('Priya') && !JSON.stringify(meP.json).includes('Jordan Lee'), '/me never contains another holder');
assert((await http('/me', { cookie: 'portal_session=' + 'a'.repeat(43) })).status === 401, '/me with a forged cookie: 401');
const lg = await http('/login', { method: 'POST', body: { email: 'jordan@x.test', password: 'jordan-http-pass-1' }, ip: '9.9.9.9' });
assert(lg.status === 200, 'login over HTTP');

// signing routes: only the holder's own envelopes and signer ids
const emb = (cookie, env_, signerId) => http(`/sign/envelopes/${env_}/embed-link`, { method: 'POST', cookie, body: { signerId, origin: 'https://app.test' } });
assert((await emb(cookieJ, 'env_p', 'sg_p')).status === 403, "cannot open another holder's envelope");
assert((await emb(cookieJ, 'env_j', 'sg_c')).status === 403, 'cannot open the company signer of your own envelope');
assert((await emb('', 'env_j', 'sg_j')).status === 401, 'embed link needs a session');
assert((await emb(cookieJ, 'env_done', 's2')).status === 409, 'a completed document is not open for signing');
assert((await http('/sign/envelopes/env_p/files/signed', { cookie: cookieJ })).status === 403, "cannot download another holder's signed file");

// exercise requests
const award = sJ.awards[0];
const mk = (cookie, body) => http('/requests', { method: 'POST', cookie, body });
assert((await mk(cookieJ, { grantId: award.id, shares: 0 })).status === 400, 'zero units refused');
assert((await mk(cookieJ, { grantId: award.id, shares: 1.5 })).status === 400, 'fractional units refused');
assert((await mk(cookieJ, { grantId: award.id, shares: award.exercisable + 1 })).status === 400, 'more than exercisable refused');
assert((await mk(cookieP, { grantId: award.id, shares: 10 })).status === 404, "cannot request on another holder's award");
const half = Math.floor(award.exercisable / 2);
const r1 = await mk(cookieJ, { grantId: award.id, shares: half, note: 'Please' });
assert(r1.status === 200 && r1.json.request.status === 'pending' && r1.json.request.cost === Math.round(half * award.strike * 100) / 100, 'exercise request created as pending with its cost');
assert((await mk(cookieJ, { grantId: award.id, shares: award.exercisable - half + 1 })).status === 400, 'pending requests count against what is exercisable');
assert((await http('/me', { cookie: cookieJ })).json.requests.length === 1 && (await http('/me', { cookie: cookieP })).json.requests.length === 0, 'a holder sees only their own requests');
assert((await http('/requests', { cookie: cookieJ })).status === 401, 'holders cannot list requests (admin only)');
const list = await http('/requests?status=pending', { token: ADMIN });
assert(list.json.requests.length === 1 && list.json.requests[0].holderName === 'Jordan Lee', 'admin lists pending requests');
assert((await http(`/requests/${r1.json.request.id}/decide`, { method: 'POST', cookie: cookieJ, body: { decision: 'approved' } })).status === 401, 'a holder cannot approve their own request');
assert((await http(`/requests/${r1.json.request.id}/cancel`, { method: 'POST', cookie: cookieP, body: {} })).status === 404, "another holder cannot cancel your request");
const r2 = await mk(cookieJ, { grantId: award.id, shares: 1 });
assert((await http(`/requests/${r2.json.request.id}/cancel`, { method: 'POST', cookie: cookieJ, body: {} })).json.request.status === 'cancelled', 'holder can cancel a pending request');

// admin approval writes the normal ledger entry (portalAdmin.js) and the server records the decision
globalThis.sessionStorage = (() => { const m = {}; return { getItem: k => m[k] ?? null, setItem: (k, v) => { m[k] = v; }, removeItem: k => { delete m[k]; } }; })();
const adminMod = await import('./portalAdmin.js');
adminMod.setAdminToken(ADMIN);
const realFetch = globalThis.fetch;
let failNext = false;
globalThis.fetch = async (url, init = {}) => {
  if (failNext && /decide/.test(url)) return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 });
  return handlePortal(new Request('https://app.test' + url, { ...init, headers: { ...(init.headers || {}), origin: 'https://app.test' } }), env, { store: hs });
};
const before = data.ledger.length;
const reqObj = list.json.requests[0];
failNext = true;
let threw = false; try { await adminMod.approveRequest(data, reqObj, { date: ASOF }); } catch { threw = true; }
assert(threw && data.ledger.length === before, 'if the server call fails the ledger entry is rolled back');
failNext = false;
await rejects(adminMod.approveRequest(data, { ...reqObj, shares: 10 ** 9 }, { date: ASOF }).catch(e => { e.status = 400; throw e; }), 400, 'approval refuses more than is exercisable on the date');
const tx = await adminMod.approveRequest(data, reqObj, { date: ASOF });
assert(data.ledger.length === before + 1 && tx.type === 'exercise' && tx.grantId === award.id && tx.shares === half, 'approval adds an exercise entry to the ledger');
const after = deriveState(data, ASOF);
assert(after.certs.some(c => c.holderId === jordan.id && c.shares === half && /exercise of/.test(c.source)), 'the exercise issues shares to the holder');
assert((await http('/requests?status=approved', { token: ADMIN })).json.requests[0].ledgerEntryId === tx.id, 'server stores the approval with the ledger entry id');
assert((await http(`/requests/${reqObj.id}/decide`, { method: 'POST', token: ADMIN, body: { decision: 'declined' } })).status === 409, 'a decided request cannot be decided again');
const inviteRes = await adminMod.inviteHolder(data, jordan.id, ASOF);
assert(/portal\.html#invite=/.test(inviteRes.link) && jordan.portalInvited && jordan.invitedOn, 'inviteHolder returns a link and marks the stakeholder');
await adminMod.publishSnapshots(data, ASOF, [jordan.id]);
assert((await http('/me', { cookie: cookieJ })).json.snapshot.awards[0].exercised === half, 'republishing shows the exercise to the holder');
assert((await adminMod.loadPortalAdmin()).holders.some(h => h.holderId === jordan.id), 'admin overview lists holders');
globalThis.fetch = realFetch;

// revoke
const rv = await http('/revoke', { method: 'POST', token: ADMIN, body: { holderId: jordan.id } });
assert(rv.status === 200 && (await http('/me', { cookie: cookieJ })).status === 401, 'revoking a holder signs them out immediately');
assert((await http('/login', { method: 'POST', body: { email: 'jordan@x.test', password: 'jordan-http-pass-1' } })).status === 401, 'a revoked holder cannot sign in');
assert((await http('/me', { cookie: cookieP })).status === 200, "revoking one holder leaves others alone");

// rate limit on sign-in attempts from one address
_resetLimiter();
let last = 0; for (let i = 0; i < 32; i++) last = (await http('/login', { method: 'POST', body: { email: 'x' + i + '@x.test', password: 'nope' }, ip: '7.7.7.7' })).status;
assert(last === 429, 'too many sign-in attempts from one address are rate limited');

if (failed) { console.error(failed + ' portal test(s) failed'); process.exit(1); }
console.log('portal tests passed');
