// @ts-check
// Sign-in under pressure: many requests at once, and changes made while a sign-in is under way. Company accounts
// first, then the holder portal.
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import * as portal from '../api/_lib/portal/service.js';
import { accountClient } from './testAccounts.js';
import { asserter } from './testCompany.js';
import { totp } from './totp.js';

const check = asserter();
const PW = 'a-long-password';
const NEW = 'another-long-password';
const count = (/** @type {any[]} */ list) => list.reduce((all, x) => ({ ...all, [x]: (all[x] || 0) + 1 }), {});
const same = (/** @type {any} */ got, /** @type {any} */ want, /** @type {string} */ message) => (
  check(JSON.stringify(got) === JSON.stringify(want), `${message} (${JSON.stringify(got)})`)
);
const times = (/** @type {number} */ n, /** @type {(i: number) => any} */ fn) => (
  Promise.all(Array.from({ length: n }, (_, i) => fn(i)))
);

// The next call of store[name] waits until release() is called.
function hold(/** @type {any} */ store, /** @type {string} */ name) {
  const real = store[name];
  /** @type {any} */
  let release;
  /** @type {any} */
  let reached;
  const waiting = new Promise((r) => { reached = r; });
  const go = new Promise((r) => { release = r; });
  store[name] = async (/** @type {any[]} */ ...args) => {
    store[name] = real;
    reached();
    await go;
    return real.apply(store, args);
  };
  return { waiting, release };
}

// ---------- company accounts ----------
const accountEnv = {
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  APP_ORIGIN: 'https://equity.example.test',
};
const world = () => {
  _resetLimiter();
  const store = new MemoryAccountStore();
  return { store, client: accountClient(handleAccount, accountEnv, store) };
};
const EMAIL = 'ada@example.test';
{
  const { client } = world();
  const ada = await client.signUp(EMAIL);
  const anyone = client.person();
  const login = (/** @type {string} */ password) => anyone.post('/login', { email: EMAIL, password });
  same(count((await times(20, () => login('wrong-password'))).map((/** @type {any} */ r) => r.status)),
    { 401: 5, 429: 15 }, 'five of twenty guesses sent together are checked');
  same((await login(PW)).status, 429, 'then the right password waits too');
  same((await ada.post('/password', { current: PW, password: NEW })).status, 200,
    'the signed-in owner can still change the password');
  same([(await login(PW)).status, (await login(NEW)).status], [401, 200],
    'which opens the account with the new one only');
  same(count((await times(12, () => ada.post('/2fa/disable', { password: 'wrong-password' })))
    .map((/** @type {any} */ r) => r.status)), { 401: 5, 429: 7 }, 'guesses inside a session are limited too');
  same((await login(NEW)).status, 200, 'and do not close the sign-in page');
}
{
  const { store, client } = world();
  const ada = await client.signUp(EMAIL);
  const anyone = client.person();
  const login = (/** @type {string} */ password) => anyone.post('/login', { email: EMAIL, password });
  let gate = hold(store, 'changeUser');
  let late = login('wrong-password');
  await gate.waiting;
  await ada.post('/password', { current: PW, password: NEW });
  gate.release();
  await late;
  same([(await login(PW)).status, (await login(NEW)).status], [401, 200],
    'a failed sign-in finishing late does not bring the old password back');
  gate = hold(store, 'putSession');
  late = login(NEW);
  await gate.waiting;
  await ada.post('/password', { current: NEW, password: PW });
  gate.release();
  same([(await late).status, Object.keys(store.d.sessions).length], [401, 1],
    'a sign-in with the old password finishing late leaves no session');

  const thief = client.person((await login(PW)).cookie);
  for (const s of Object.values(store.d.sessions)) /** @type {any} */ (s).lastSeenAt -= 120000;
  const other = (await ada.get('/sessions')).body.sessions.find((/** @type {any} */ s) => !s.current);
  gate = hold(store, 'touchSession');
  late = thief.get('/me');
  await gate.waiting;
  await ada.post(`/sessions/${other.id}/revoke`, {});
  gate.release();
  await late;
  same((await thief.get('/me')).status, 401, 'a session ended while in use stays ended');
}
{
  const { store, client } = world();
  const ada = await client.signUp(EMAIL);
  const step = async () => (await client.person().post('/login', { email: EMAIL, password: PW })).body.ticket;
  const verify = (/** @type {string} */ ticket, /** @type {string} */ code) => (
    client.person().post('/login/verify', { ticket, code })
  );
  const { secret } = (await ada.post('/2fa/start', {})).body;
  const { backupCodes } = (await ada.post('/2fa/enable', { code: await totp(secret, Date.now() - 30000) })).body;
  const [one, two] = [await step(), await step()];
  same((await Promise.all([one, two].map((t) => verify(t, backupCodes[0])))).map((r) => r.status).sort(), [200, 401],
    'a backup code sent twice at once works once');
  const now = await totp(secret);
  const next = await totp(secret, Date.now() + 30000);
  same([
    (await verify(await step(), now)).status,
    (await verify(await step(), next)).status,
    (await verify(await step(), now)).status,
  ], [200, 200, 401], 'an authenticator code still in date works once');
  const ticket = await step();
  await ada.post('/password', { current: PW, password: NEW });
  same((await verify(ticket, backupCodes[1])).status, 401, 'changing the password ends a sign-in waiting for its code');
  const user = /** @type {any} */ (await store.getUserByEmail(EMAIL));
  same([user.recovery.length, user.failed], [7, 0], 'and uses nothing up');
}
{
  const { store, client } = world();
  const owner = await client.signUp(EMAIL);
  const base = '/companies/' + (await owner.post('/companies', { name: 'Acme Test Inc.' })).body.company.id;
  const id = async (/** @type {string} */ email) => /** @type {any} */ (await store.getUserByEmail(email)).id;
  const join = async (/** @type {string} */ token, /** @type {string} */ email) => (
    (await (await client.signUp(email)).post('/invites/accept', { token })).status
  );
  const invite = async (/** @type {any} */ by, /** @type {string} */ email, role = 'admin') => (
    (await by.post(base + '/invites', { email, role })).body.token
  );
  const admin = await client.invite(owner, base, 'admin@example.test', 'admin');
  const [left, kept] = [await invite(admin, 'x@example.test'), await invite(owner, 'y@example.test')];
  await owner.del(`${base}/members/${await id('admin@example.test')}`);
  same([await join(left, 'x@example.test'), await join(kept, 'y@example.test')], [400, 200],
    "someone removed takes their unused invitations with them, and nobody else's");
  const second = await client.person(
    (await client.person().post('/login', { email: 'y@example.test', password: PW })).cookie,
  );
  const [asAdmin, asViewer] = [
    await invite(second, 'p@example.test'),
    await invite(second, 'q@example.test', 'viewer'),
  ];
  await owner.patch(`${base}/members/${await id('y@example.test')}`, { role: 'viewer' });
  same([await join(asAdmin, 'p@example.test'), await join(asViewer, 'q@example.test')], [400, 400],
    'so does someone who may no longer invite');
  const other = await client.invite(owner, base, 'owner2@example.test', 'owner');
  const leave = await Promise.all([
    owner.del(`${base}/members/${await id(EMAIL)}`),
    other.del(`${base}/members/${await id('owner2@example.test')}`),
  ]);
  same(leave.map((r) => r.status).sort(), [200, 409], 'of two owners leaving at once, one stays');
}

// ---------- holder portal ----------
const O = 'https://portal.test';
const TOKEN = 'admin-token-0123456789';
const env = { PORTAL_ADMIN_TOKEN: TOKEN, PORTAL_URL: O, PORTAL_DEFAULT_COMPANY_ID: 'co1' };
async function holderWorld() {
  const store = new MemoryStore();
  /** @type {any[]} */
  const box = [];
  let at = Date.UTC(2026, 11, 22, 12);
  const call = async (
    /** @type {string} */ path,
    /** @type {object=} */ body,
    /** @type {{ cookie?: string, ip?: string, admin?: boolean, method?: string }} */
    { cookie, ip = '1.1.1.1', admin, method = 'POST' } = {},
  ) => {
    _resetLimiter();
    const headers = {
      'x-forwarded-for': ip,
      ...(cookie ? { cookie } : {}),
      ...(admin ? { authorization: 'Bearer ' + TOKEN } : { origin: O }),
    };
    const req = new Request(O + '/api/portal' + path, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    const mail = async (/** @type {any} */ m) => { box.push(m); };
    const res = await handlePortal(req, env, /** @type {any} */ ({ store, now: at, notify: null, mail }));
    return {
      status: res.status,
      body: /** @type {any} */ (await res.json()),
      cookie: res.headers.get('set-cookie')?.split(';')[0] || '',
    };
  };
  const invite = async () => (
    (await call('/guests', { name: 'Bo', email: 'bo@x.test' }, { admin: true })).body.token
  );
  const cookie = (await call('/invite/accept', { token: await invite(), password: PW })).cookie;
  const login = (/** @type {string} */ password, /** @type {string | undefined} */ ip = undefined, code = '') => (
    call('/login', { email: 'bo@x.test', password, ...(code ? { code } : {}) }, { ip })
  );
  return {
    store,
    box,
    call,
    invite,
    login,
    cookie,
    later: (/** @type {number} */ minutes) => { at += minutes * 60000; },
    account: () => /** @type {Promise<any>} */ (store.get('accounts', 'bo@x.test')),
    now: () => at,
  };
}
{
  const w = await holderWorld();
  same(count((await times(20, () => w.login('wrong-password', '6.6.6.6'))).map((/** @type {any} */ r) => r.status)),
    { 401: 5, 429: 15 }, 'a holder: five of twenty guesses from one address are checked');
  same([(await w.login(PW, '6.6.6.6')).status, (await w.login(PW, '1.1.1.1')).status], [429, 200],
    'that address waits; the holder at another one signs in');
  w.later(14);
  same((await w.login(PW, '6.6.6.6')).status, 429, 'for fifteen minutes');
  w.later(2);
  same((await w.login(PW, '6.6.6.6')).status, 200, 'and no longer');
  const spread = await times(70, (i) => w.login('wrong-password', `7.7.7.${i % 14}`));
  same(count(spread.map((r) => r.status)), { 401: 50, 429: 20 },
    'fifty wrong ones from all addresses close it for everyone');
  same([(await w.login(PW, '1.1.1.1')).status, (await w.account()).lockedUntil > w.now()], [429, true],
    'the holder included');
}
{
  const w = await holderWorld();
  const { secret } = (await w.call('/2fa/start', {}, { cookie: w.cookie })).body;
  await w.call('/2fa/enable', { code: await totp(secret, w.now() - 30000) }, { cookie: w.cookie });
  const code = await totp(secret, w.now());
  const next = await totp(secret, w.now() + 30000);
  same([
    (await w.login(PW, 'a', code)).status,
    (await w.login(PW, 'a', next)).status,
    (await w.login(PW, 'a', code)).status,
  ], [200, 200, 401], 'a holder code still in date works once');
  same(count((await times(12, (i) => w.login(PW, 'b' + i, '000000'))).map((/** @type {any} */ r) => r.status)),
    { 401: 4, 429: 8 }, 'guessed codes count from every address together');
  w.later(16);
  same(count((await times(9, () => w.call('/2fa/disable', { password: 'nope' }, { cookie: w.cookie })))
    .map((/** @type {any} */ r) => r.status)), { 401: 5, 429: 4 }, 'turning codes off is guarded as well');
}
{
  const w = await holderWorld();
  const gate = hold(w.store, 'put');
  const late = w.login(PW); // the session about to be written
  await gate.waiting;
  const { holderId } = await w.account();
  await portal.revokeHolder(w.store, holderId, { companyId: 'co1' });
  gate.release();
  same([(await late).status, await w.account(), (await w.store.list('sessions')).length], [401, null, 0],
    'access removed during a sign-in stays removed');
}
{
  const w = await holderWorld();
  const first = await w.account();
  const gate = hold(w.store, 'change');
  const late = w.login('wrong-password');
  await gate.waiting;
  await portal.revokeHolder(w.store, first.holderId, { companyId: 'co1' });
  gate.release();
  same([(await late).status, await w.account()], [401, null], 'nor does a failed one bring the account back');
}
{
  const w = await holderWorld();
  await w.call('/password/forgot', { email: 'bo@x.test' });
  await new Promise((r) => { setTimeout(r, 10); });
  const token = w.box.at(-1).text.match(/#reset=([\w-]+)/)[1];
  same((await times(2, (i) => w.call('/password/reset', { token, password: NEW + i })))
    .map((/** @type {any} */ r) => r.status).sort(), [200, 400], 'a reset link used twice at once works once');
  const again = await w.invite();
  same((await times(2, () => w.call('/invite/accept', { token: again, password: PW })))
    .map((/** @type {any} */ r) => r.status).sort(), [200, 400], 'and so does an invitation');
}
