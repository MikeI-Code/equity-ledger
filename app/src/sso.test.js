// @ts-check
// node src/sso.test.js : single sign-on against a fake OpenID Connect provider on this machine. It signs in only an
// account that already belongs to a company, and refuses a forged, stale or misdirected token.
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, randomBytes, sign, createHash, createHmac } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { _resetLimiter } from '../api/_lib/portal.js';
import { newSecret } from './totp.js';
import { asserter } from './testCompany.js';
import { accountClient, ORIGIN } from './testAccounts.js';

const check = asserter();
const CLIENT = 'equity-ledger';
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = (/** @type {any} */ pair, /** @type {object} */ extra) => (
  { ...pair.publicKey.export({ format: 'jwk' }), use: 'sig', ...extra }
);
const keys = [jwk(rsa, { kid: 'r1', alg: 'RS256' }), jwk(ec, { kid: 'e1', alg: 'ES256' })];

/** What the provider will say next. */
const next = {
  drop: false,
  claims: /** @type {Record<string, any>} */ ({}), alg: 'RS256', tamper: false,
  seen: /** @type {URLSearchParams | null} */ (null), authorization: '',
};
let issuer = '';

const encode = (/** @type {object} */ part) => Buffer.from(JSON.stringify(part)).toString('base64url');
function idToken() {
  const { alg } = next;
  const head = encode({ alg, kid: alg === 'ES256' ? 'e1' : 'r1', typ: 'JWT' });
  const body = encode(next.claims);
  const data = Buffer.from(head + '.' + body);
  let signature = Buffer.alloc(0);
  if (alg === 'RS256') signature = sign('sha256', data, rsa.privateKey);
  if (alg === 'ES256') signature = sign('sha256', data, { key: ec.privateKey, dsaEncoding: 'ieee-p1363' });
  if (alg === 'HS256') signature = createHmac('sha256', 'shared').update(data).digest();
  const out = next.tamper ? encode({ ...next.claims, sub: 'someone-else' }) : body;
  return `${head}.${out}.${signature.toString('base64url')}`;
}

const provider = http.createServer((req, res) => {
  const reply = (/** @type {object} */ body) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url === '/.well-known/openid-configuration') {
    return reply({
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      jwks_uri: issuer + '/keys',
    });
  }
  if (req.url === '/keys') return reply({ keys });
  let text = '';
  req.on('data', (c) => { text += c; });
  req.on('end', () => {
    if (next.drop) return res.destroy();
    next.seen = new URLSearchParams(text);
    next.authorization = String(req.headers.authorization || '');
    reply({ id_token: idToken(), access_token: 'unused', token_type: 'Bearer' });
  });
  return undefined;
});
await new Promise((resolve) => { provider.listen(0, '127.0.0.1', () => resolve(undefined)); });
issuer = `http://127.0.0.1:${/** @type {any} */ (provider.address()).port}`;

const env = {
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN, DATABASE_URL: '',
  OIDC_ISSUER: issuer, OIDC_CLIENT_ID: CLIENT, OIDC_CLIENT_SECRET: 's3cret',
};
const store = new MemoryAccountStore();
const client = accountClient(handleAccount, env, store);
const owner = await client.signUp('owner@example.test');
await owner.post('/companies', { name: 'Acme Test Inc.' });
await client.signUp('loner@example.test'); // an account with no company
const userCount = await store.countUsers();

const visit = async (/** @type {string} */ path, cookie = '', /** @type {Record<string, string>} */ with_ = env) => {
  const headers = cookie ? { cookie } : undefined;
  const res = await handleAccount(new Request(ORIGIN + '/api/account' + path, { headers }), with_, { store });
  return {
    status: res.status, location: res.headers.get('location') || '',
    cookie: res.headers.get('set-cookie') || '',
  };
};

/** One whole sign-in; `claims` replaces what the provider would truthfully say. */
async function signIn(/** @type {Record<string, any>} */ claims, /** @type {Record<string, any>} */ how = {}) {
  _resetLimiter(); // the per-address limit is checked on its own below
  const started = await visit('/sso/start');
  const to = new URL(started.location);
  const now = Math.floor(Date.now() / 1000);
  next.alg = how.alg || 'RS256';
  next.tamper = !!how.tamper;
  next.claims = {
    iss: issuer, aud: CLIENT, exp: now + 300, iat: now, nonce: to.searchParams.get('nonce'), ...claims,
  };
  const state = how.state || to.searchParams.get('state');
  const flow = how.noCookie ? '' : started.cookie.split(';')[0];
  return { started, to, done: await visit(`/sso/callback?code=abc&state=${state}`, flow) };
}
const signedIn = (/** @type {{location: string, cookie: string}} */ r) => (
  r.location === ORIGIN + '/' && r.cookie.startsWith('account_session=')
);
const refused = (/** @type {{location: string, cookie: string}} */ r, /** @type {string} */ why) => (
  r.location === `${ORIGIN}/#/login/${why}` && !r.cookie.startsWith('account_session=')
);

check((await visit('/sso/start', '', { ...env, OIDC_ISSUER: '' })).status === 404, 'off unless configured');
const config = await handleAccount(new Request(ORIGIN + '/api/account/config'), env, { store });
check(/** @type {any} */ (await config.json()).sso.label, 'the sign-in page is told it is on');

/** A password sign-in in the browser that holds `cookie`; true when it gave a session. */
async function withPassword(/** @type {string} */ email, /** @type {string} */ cookie) {
  const res = await handleAccount(new Request(ORIGIN + '/api/account/login', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie },
    body: JSON.stringify({ email, password: 'a-long-password' }),
  }), env, { store });
  return res.status === 200 && !!res.headers.get('set-cookie')?.startsWith('account_session=');
}
const linkedTo = async (/** @type {string} */ email) => (await store.getUserByEmail(email))?.sso?.sub;

const ada = { sub: 'sub-owner', email: 'Owner@example.test', email_verified: true };
// nothing has ever shown that the person who made an account can read its address: someone else may have made it
// with this address before its owner first came. So the first single sign-on proves the account with its password.
const unproven = (await signIn(ada)).done;
check(refused(unproven, 'sso-link'), 'an account is not linked by its address alone: ' + unproven.location);
check(!await linkedTo('owner@example.test'), 'nothing is linked yet');
check(/HttpOnly/.test(unproven.cookie) && /Path=\/api\/account/.test(unproven.cookie), 'the pending link is kept');
const pending = unproven.cookie.split(';')[0];
await client.signUp('other@example.test');
check(await withPassword('other@example.test', pending) && !await linkedTo('other@example.test')
  && !await linkedTo('owner@example.test'), 'signing in to another account links neither');
check(await withPassword('owner@example.test', 'sso_link=forged') && !await linkedTo('owner@example.test'),
  'a forged pending link does nothing');
check(await withPassword('owner@example.test', pending), 'the password of the account itself');
check(await linkedTo('owner@example.test') === 'sub-owner', 'links it');
const first = await signIn(ada);
check(signedIn(first.done), 'the owner signs in: ' + first.done.location);
const q = first.to.searchParams;
check(q.get('redirect_uri') === ORIGIN + '/api/account/sso/callback' && q.get('code_challenge_method') === 'S256',
  'the redirect address comes from APP_ORIGIN and PKCE is used');
const sent = createHash('sha256').update(next.seen?.get('code_verifier') || '').digest('base64url');
check(sent === q.get('code_challenge'), 'the verifier sent matches the challenge');
check(next.authorization.startsWith('Basic ') && !next.seen?.get('client_secret'), 'the secret goes in the header');
check(/HttpOnly/.test(first.started.cookie) && /SameSite=Lax/.test(first.started.cookie), 'the flow cookie');
const session = first.done.cookie.split(';')[0].split('=')[1];
const me = await handleAccount(new Request(ORIGIN + '/api/account/me', {
  headers: { cookie: 'account_session=' + session },
}), env, { store });
check(me.status === 200, 'the session works');

// after the link the provider's id counts, not the address
check(signedIn((await signIn({ sub: 'sub-owner', email: 'changed@example.test', email_verified: false })).done),
  'linked accounts are matched by issuer and subject');
check(refused((await signIn({ ...ada, sub: 'another-subject' })).done, 'sso-no-access'),
  'another subject with the same address is refused');
check(signedIn((await signIn(ada, { alg: 'ES256' })).done), 'ES256 is accepted');

check(refused((await signIn({ sub: 'n', email: 'nobody@example.test', email_verified: true })).done, 'sso-no-access'),
  'an unknown person is refused');
check(refused((await signIn({ sub: 'l', email: 'loner@example.test', email_verified: true })).done, 'sso-no-access'),
  'an account with no company is refused');
check(await store.countUsers() === userCount + 1, 'no account was created by single sign-on');
check(refused((await signIn({ sub: 'u', email: 'owner@example.test', email_verified: 'true' })).done,
  'sso-unverified'), 'an unverified address is refused');

const past = Math.floor(Date.now() / 1000) - 3600;
for (const [name, claims, how] of [
  ['another issuer', { iss: 'https://evil.example.test' }, {}],
  ['another audience', { aud: 'other' }, {}],
  ['several audiences without azp', { aud: [CLIENT, 'other'] }, {}],
  ['expired', { exp: past }, {}],
  ['another nonce', { nonce: 'x' }, {}],
  ['no signature', {}, { alg: 'none' }],
  ['a shared secret signature', {}, { alg: 'HS256' }],
  ['changed after signing', {}, { tamper: true }],
]) {
  const out = await signIn({ ...ada, .../** @type {object} */ (claims) }, /** @type {object} */ (how));
  check(refused(out.done, 'sso-failed'), 'refused: ' + name);
}
next.drop = true;
check(refused((await signIn(ada)).done, 'sso-failed'), 'a provider that drops the connection sends the browser back');
next.drop = false;
check(refused((await signIn(ada, { state: 'forged' })).done, 'sso-expired'), 'a forged state is refused');
check(refused((await signIn(ada, { noCookie: true })).done, 'sso-expired'), 'another browser is refused');

// lockout and two-step sign-in still apply
const user = await store.getUserByEmail('owner@example.test');
const change = (/** @type {object} */ fields) => (
  store.changeUser(user.id, (/** @type {object} */ u) => { Object.assign(u, fields); }));
await change({ lockedUntil: Date.now() + 60000 });
check(refused((await signIn(ada)).done, 'sso-locked'), 'a locked account stays locked');
await change({ lockedUntil: 0, totpSecret: newSecret() });
const two = (await signIn(ada)).done;
check(two.location.startsWith(ORIGIN + '/#/sso/') && !two.cookie.startsWith('account_session='),
  'two-step sign-in asks for the code, with no session yet');

let limitedAt = 0;
_resetLimiter();
for (let i = 0; i < 40 && !limitedAt; i += 1) if ((await visit('/sso/start')).status === 429) limitedAt = i;
check(limitedAt > 0, 'sign-in attempts are limited per address');

const audit = store.d.audit.map((/** @type {any} */ a) => a.action);
assert.ok(audit.includes('account.sso_linked') && audit.includes('account.sso_refused'), 'audited');
provider.close();
console.log('Single sign-on: all checks passed');
