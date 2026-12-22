// node src/emailCodes.test.js : emailed sign-in codes and "Forgot password" on the holder portal.
import { MemoryStore } from '../api/_lib/portal/store.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { holderRoute } from '../server/public-portal.mjs';
import { authHtml, securityHtml } from './portalView.js';
import { totp } from './totp.js';
let failed = 0;
const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? 'ok   ' : 'FAIL ') + msg + (ok ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)); if (!ok) failed++; };
const O = 'https://portal.test', T = 'admin-token-0123456789', PW = 'a-long-password';
const env = { PORTAL_ADMIN_TOKEN: T, PORTAL_URL: O, PORTAL_REQUIRE_TWO_STEP: '1', PORTAL_DEFAULT_COMPANY_ID: 'co1' };
const store = new MemoryStore(), box = []; let mail = async (m) => { box.push(m); }, now = Date.UTC(2026, 11, 22, 12);
const call = async (path, body, { cookie, method = 'POST', token, ip = '1.1.1.1' } = {}) => { const r = await handlePortal(new Request(O + '/api/portal' + path, { method, headers: { origin: O, 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}), ...(token ? { authorization: 'Bearer ' + T } : {}), ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, body: method === 'POST' ? JSON.stringify(body || {}) : undefined }), env, { store, accounts: {}, notify: null, mail, now }); return { status: r.status, json: await r.json(), code: null, cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const min = (n) => { now += n * 60000; _resetLimiter(); }, tick = () => new Promise(r => setTimeout(r, 20));
const last = () => box.at(-1), codeIn = (m) => m.text.match(/\b\d{6}\b/)[0], wrong = (c) => String((+c + 1) % 1e6).padStart(6, '0');
const invite = async (email, id) => (await call('/guests', { name: 'Person', email }, { token: true })).json.token;
const join = async (email) => (await call('/invite/accept', { token: await invite(email), password: PW })).cookie;
const login = (email, code, password = PW, o) => call('/login', { email, password, ...(code ? { code } : {}) }, o);

// ---- choosing emailed codes
const ann = await join('ann@x.test'); let me = (await call('/me', null, { cookie: ann, method: 'GET' })).json;
eq([me.mustSetUpTwoStep, me.twoStep.canEmail, me.twoStep.enabled], [true, true, false], 'both kinds are offered before anything opens');
eq((await call('/2fa/email/start', {})).status, 401, 'setting up needs a sign-in');
eq((await call('/2fa/email/start', {}, { cookie: ann })).json, { sent: true, email: 'ann@x.test' }, 'a code goes to the account address');
let c = codeIn(last()); eq([last().to, last().subject.includes(c)], ['ann@x.test', false], 'and the code is not in the subject');
eq(JSON.stringify(store.t).includes(c), false, 'the code itself is not stored');
eq([(await call('/2fa/email/start', {}, { cookie: ann })).json.sent, box.length], [false, 1], 'asking again within a minute sends nothing');
eq((await call('/2fa/email/enable', { code: wrong(c) }, { cookie: ann })).status, 400, 'a wrong code does not turn it on');
eq((await call('/2fa/email/enable', { code: c }, { cookie: ann })).status, 200, 'the right one does');
me = (await call('/me', null, { cookie: ann, method: 'GET' })).json; eq([me.mustSetUpTwoStep || false, me.twoStep.by], [false, 'email'], 'and the page opens');

// ---- signing in
eq([(await login('ann@x.test', '', 'wrong-password')).status, box.length], [401, 1], 'a wrong password sends no code');
let r = await login('ann@x.test'); eq([r.json, r.cookie], [{ needsCode: true, by: 'email', sent: true }, ''], 'the password alone does not sign in'); c = codeIn(last());
eq((await login('ann@x.test', c, 'wrong-password')).status, 401, 'nor does the code without the password');
eq(!!(await login('ann@x.test', c)).cookie, true, 'both together do'); eq((await login('ann@x.test', c)).status, 401, 'a code works once');
min(2); await login('ann@x.test'); c = codeIn(last()); min(11); eq((await login('ann@x.test', c)).status, 401, 'and only for ten minutes');
min(2); await login('ann@x.test'); const old = codeIn(last()); min(2); await login('ann@x.test'); c = codeIn(last()); if (old !== c) eq((await login('ann@x.test', old)).status, 401, 'a newer code replaces the older one');
eq(!!(await login('ann@x.test', c)).cookie, true, 'the newest works');
min(2); await login('ann@x.test'); c = codeIn(last());
const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => login('ann@x.test', String((+c + 1 + i) % 1e6).padStart(6, '0'), PW, { ip: '2.2.2.' + i })));
eq([burst.filter(x => x.status === 401).length, burst.filter(x => x.status === 429).length], [5, 7], 'guesses sent together still lock the account after five');
eq((await login('ann@x.test', c)).status, 429, 'then even the right code waits');

// ---- forgot password
const forgot = async (email, o) => { const x = await call('/password/forgot', { email }, o); await tick(); return x; }, linkIn = (m) => m.text.match(/#reset=([A-Za-z0-9_-]+)/)?.[1];
let n = box.length; const a1 = await forgot('Ann@X.test '), a2 = await forgot('nobody@x.test'); eq([a1.status, a1.json, a2.status, a2.json, box.length - n], [200, { ok: true }, 200, { ok: true }, 1], 'the answer is the same with and without an account');
let tok = linkIn(last()); eq([last().text.includes(O + '/portal.html#reset='), JSON.stringify(store.t).includes(tok)], [true, false], 'the link points at the portal, and only its hash is stored');
eq((await call('/me', null, { cookie: 'portal_session=' + encodeURIComponent('reset:' + tok), method: 'GET' })).status, 401, 'a reset link cannot be used as a session');
eq((await call('/password/reset', { token: tok, password: 'short' })).status, 400, 'a short password is refused and the link survives');
r = await call('/password/reset', { token: tok, password: 'another-password' }); eq([r.json.needsCode, r.cookie], [true, ''], 'a new password alone does not sign in');
eq((await call('/me', null, { cookie: ann, method: 'GET' })).status, 401, 'every device is signed out'); eq(/changed/.test(last().subject), true, 'and the owner is told');
eq((await call('/password/reset', { token: tok, password: 'third-password' })).json.error.code, 'invalid_reset', 'the link works once');
eq((await login('ann@x.test', '', 'another-password')).status, 429, 'a reset does not lift a lock from guessed codes');
min(16); eq((await login('ann@x.test', '', PW)).status, 401, 'the old password is gone'); eq((await login('ann@x.test', '', 'another-password')).json.needsCode, true, 'the new one works, with a code');
eq(!!(await login('ann@x.test', codeIn(last()), 'another-password')).cookie, true, 'signed in again');
for (let i = 0; i < 5; i++) await login('ann@x.test', '', 'nope-nope-nope'); eq((await login('ann@x.test', '', 'another-password')).status, 429, 'five wrong passwords lock it');
await forgot('ann@x.test'); await call('/password/reset', { token: linkIn(last()), password: PW }); min(0); eq((await login('ann@x.test')).json.needsCode, true, 'and a reset opens that lock');
min(2); await forgot('ann@x.test'); tok = linkIn(last()); min(31); eq((await call('/password/reset', { token: tok, password: PW })).status, 400, 'a link lasts 30 minutes');
n = box.length; for (let i = 0; i < 6; i++) await forgot('ann@x.test', { ip: '3.3.3.' + i }); eq(box.length - n, 3, 'at most three links an hour to one address');

// ---- the authenticator app is not weakened
min(61); const bob = await join('bob@x.test'), st = (await call('/2fa/start', {}, { cookie: bob })).json; await call('/2fa/enable', { code: await totp(st.secret, now) }, { cookie: bob });
n = box.length; eq([(await login('bob@x.test')).json, box.length - n], [{ needsCode: true, by: 'app' }, 0], 'an app user is asked for the app and gets no email');
eq((await call('/2fa/email/start', {}, { cookie: bob })).status, 409, 'and cannot be moved to emailed codes');
await forgot('bob@x.test'); r = await call('/password/reset', { token: linkIn(last()), password: 'bobs-new-password' }); eq([r.json.needsCode, r.cookie], [true, ''], 'a reset by email still needs the app'); min(1);
eq(!!(await login('bob@x.test', await totp(st.secret, now), 'bobs-new-password')).cookie, true, 'the app still works after a reset');
await login('ann@x.test'); const ann2 = (await login('ann@x.test', codeIn(last()))).cookie, s2 = (await call('/2fa/start', {}, { cookie: ann2 })).json;
eq([!!s2.secret, (await login('ann@x.test')).json.by], [true, 'email'], 'moving to the app does not switch until it is confirmed'); min(1);
await call('/2fa/enable', { code: await totp(s2.secret, now) }, { cookie: ann2 }); eq((await login('ann@x.test')).json.by, 'app', 'then only the app counts');

// ---- revoking, and email being down or off
const cy = await join('cy@x.test'); await forgot('cy@x.test'); tok = linkIn(last()); await call('/revoke', { holderId: Object.values(store.t.accounts).find(a => a.value.email === 'cy@x.test').holderId }, { token: true });
eq((await call('/password/reset', { token: tok, password: PW })).status, 400, 'revoking access ends reset links too');
min(61); const di = await join('di@x.test'); const good = mail; mail = async () => { throw new Error('down'); };
const e = console.error; console.error = () => {}; eq((await call('/2fa/email/start', {}, { cookie: di })).status, 503, 'when email is down it says so'); console.error = e; mail = good;
eq((await call('/2fa/email/start', {}, { cookie: di })).json.sent, true, 'and trying again works at once');
mail = null; me = (await call('/me', null, { cookie: di, method: 'GET' })).json; eq([me.twoStep.canEmail, (await forgot('di@x.test')).status], [false, 503], 'without email set up, neither is offered');

// ---- pages
eq(['/password/forgot', '/password/reset', '/2fa/email/start', '/2fa/email/enable'].map(x => [holderRoute('POST', x), holderRoute('GET', x)]).flat(), [true, false, true, false, true, false, true, false], 'the public address lets these through');
const card = securityHtml({ email: 'a@x.test', twoStep: { required: true, canEmail: true } }, null); eq([/authenticator app/.test(card), /Email me a code/.test(card), /Recommended/.test(card)], [true, true, true], 'the page offers both and recommends the app');
eq(/Email me/.test(securityHtml({ email: 'a@x.test', twoStep: { required: true, canEmail: false } }, null)), false, 'but not email when it is off');
eq(['forgot', 'forgot-sent'].some(m => authHtml(m, { email: '<b>x' }).includes('<b>x')), false, 'typed addresses are escaped');
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
