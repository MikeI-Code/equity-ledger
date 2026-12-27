// @ts-check
// Rules of company accounts that hold whatever else is going on: proving an address, two-step secrets as stored, what
// ends a key, how much one request may ask for, and saves by someone whose access ended meanwhile.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handleApi } from '../api/_lib/publicApi.js';
import { handleMcp, MAX_BATCH } from '../api/_lib/mcp.js';
import { _resetLimiter } from '../api/_lib/portal.js';
import { isPrivateAddress } from '../api/_lib/accounts/signedPull.js';
import { openSecret, accountOwner, isSealed, sealSecret } from '../api/_lib/twoStepSecret.js';
import { loadKeys } from '../api/_lib/accounts/datakey.js';
import { withCompanyLock } from '../api/_lib/companyLock.js';
import { attachment } from '../api/_lib/cookies.js';
import { parseRole } from './accessModel.js';
import { REPORTS } from './reports.js';
import { accountClient, ORIGIN } from './testAccounts.js';
import { asserter, company, tx } from './testCompany.js';
import { totp } from './totp.js';

/** @typedef {any} Any */
const check = asserter();
const PW = 'a-long-password';
const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
const keys = loadKeys(env);

/** @type {{ to: string, subject: string, text: string }[]} */
let mails = [];
const notify = {
  links: { app: ORIGIN, portal: ORIGIN + '/portal.html' },
  send: async (/** @type {string} */ to, /** @type {string} */ subject, /** @type {string} */ text) => {
    mails.push({ to, subject, text });
  },
};
/** A server; `email` says whether it can send mail. */
function world(email = false) {
  _resetLimiter();
  mails = [];
  const store = /** @type {Any} */ (new MemoryAccountStore());
  const portalStore = new MemoryStore();
  const handle = (/** @type {Request} */ req, /** @type {Any} */ e, /** @type {Any} */ deps) => (
    handleAccount(req, e, { portalStore, notify: email ? notify : null, ...deps }));
  return { store, client: accountClient(handle, env, store) };
}
const codeIn = (/** @type {string} */ text) => /\b\d{6}\b/.exec(text)?.[0] || '';
const actions = async (/** @type {Any} */ store, /** @type {string} */ id) => (
  (await store.listAudit(id, 5000)).map((/** @type {Any} */ a) => a.action));

// ---------- an address is proven before it has an account ----------
{
  const { store, client } = world(true);
  const first = await client.person().post('/signup', { name: 'Ada', email: 'ada@example.test', password: PW });
  check(first.status === 200 && first.cookie && mails.length === 0,
    'the first person sets up the server without a code');
  const bo = { name: 'Bo', email: 'bo@example.test', password: PW };
  const asked = await client.person().post('/signup', bo);
  check(asked.status === 200 && asked.body.needsCode && !asked.cookie && !(await store.getUserByEmail(bo.email)),
    'the next one is asked for a code, and has no account yet');
  check(mails.length === 1 && mails[0].to === bo.email && !mails[0].text.includes('http'), 'the email holds no link');
  const code = codeIn(mails[0].text);
  const { ticket } = asked.body;
  const other = code === '000000' ? '000001' : '000000';
  const wrong = await client.person().post('/signup', { ...bo, code: other, codeTicket: ticket });
  check(wrong.status === 400 && wrong.body.error.code === 'bad_code', 'a wrong code makes no account');
  const swapped = await client.person().post('/signup', { ...bo, email: 'cy@example.test', code, codeTicket: ticket });
  check(swapped.status === 400, 'a code counts for its own address only');
  const right = await client.person().post('/signup', { ...bo, code, codeTicket: ticket });
  check(right.status === 200 && !!right.cookie && !!(await store.getUserByEmail(bo.email)).emailProvenAt,
    'the right code makes the account');
  check((await client.person().post('/signup', bo)).body.error.code === 'email_in_use' && mails.length === 1,
    'an address that has an account gets no code');

  const cy = { ...bo, email: 'cy@example.test' };
  const again = (await client.person().post('/signup', cy)).body.ticket;
  const cyCode = codeIn(mails[1].text);
  const miss = cyCode === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i += 1) await client.person().post('/signup', { ...cy, code: miss, codeTicket: again });
  check((await client.person().post('/signup', { ...cy, code: cyCode, codeTicket: again })).status === 429,
    'after five wrong codes the right one is refused too');
  const statuses = [];
  for (let i = 0; i < 6; i += 1) statuses.push((await client.person().post('/signup', cy)).status);
  check(statuses.filter((s) => s === 200).length === 4 && statuses.at(-1) === 429,
    'five emails an hour to one address');
}
{
  const { client, store } = world();
  await client.signUp('ada@example.test');
  await client.signUp('bo@example.test');
  check(!('emailProvenAt' in await store.getUserByEmail('bo@example.test')), 'without email there is no code');
}
{
  const { store, client } = world();
  const both = await Promise.all(['ada', 'bo'].map((n) => client.person().post('/signup',
    { name: n, email: n + '@example.test', password: PW })));
  check(both.map((r) => r.status).sort().join() === '200,409' && await store.countUsers() === 1,
    'of two people setting up a server at once, one does');
}

// ---------- a test email says nothing its sender chose ----------
{
  const { client } = world(true);
  const ada = await client.signUp('ada@example.test');
  const made = await ada.post('/companies', { name: 'Chosen By Sender Inc.', data: company() });
  const base = `/companies/${made.body.company.id}/notices`;
  const sent = await ada.post(base + '/test', { kind: 'vesting' });
  check(sent.status === 200 && mails.length === 1 && !JSON.stringify(mails).includes('Chosen By Sender'),
    'the test email does not name the company');
  const preview = await ada.get(base + '/preview?kind=vesting');
  check(JSON.stringify(preview.body).includes('Chosen By Sender'), 'the preview on the page does');
}

// ---------- two-step secrets are stored encrypted ----------
{
  const { store, client } = world();
  const ada = await client.signUp('ada@example.test');
  const stored = () => store.getUserByEmail('ada@example.test');
  const { secret } = (await ada.post('/2fa/start', {})).body;
  check(/^[A-Z2-7]+$/.test(secret) && isSealed((await stored()).pendingSecret)
    && !JSON.stringify(await stored()).includes(secret), 'the key is shown once and stored encrypted');
  check((await ada.post('/2fa/enable', { code: await totp(secret, Date.now()) })).status === 200, 'and turns on');
  const user = await stored();
  check(isSealed(user.totpSecret) && openSecret(keys, accountOwner(user), user.totpSecret) === secret, 'encrypted');
  assert.throws(() => openSecret(keys, 'user:someone-else', user.totpSecret), 'and tied to its account');

  const signIn = async (/** @type {number} */ step) => {
    const { ticket } = (await client.person().post('/login', { email: user.email, password: PW })).body;
    return client.person().post('/login/verify', { ticket, code: await totp(secret, Date.now() + step) });
  };
  check((await signIn(30000)).status === 200, 'the code signs in');
  await store.changeUser(user.id, (/** @type {Any} */ u) => {
    Object.assign(u, { totpSecret: secret, usedCodes: [], lastCode: null });
  });
  check((await signIn(0)).status === 200 && isSealed((await stored()).totpSecret),
    'one stored plain before still works, and is encrypted by the sign-in');
  check(sealSecret(null, 'x', secret) === secret && openSecret(null, 'x', secret) === secret, 'no key: as it is');
}

// ---------- keys end with the access they were made with ----------
{
  const { store, client } = world();
  const owner = await client.signUp('owner@example.test');
  const made = await owner.post('/companies', { name: 'Acme Test Inc.', data: company() });
  const { id } = made.body.company;
  const base = `/companies/${id}`;
  const admin = await client.invite(owner, base, 'admin@example.test', 'admin');
  const adminId = (await store.getUserByEmail('admin@example.test')).id;
  const newKey = async () => (
    await admin.post(base + '/api-keys', { name: 'k', permissions: { people: ['view'] } })).body.key;
  const newToken = async () => (await admin.post(base + '/mcp-tokens', { name: 't', scope: 'read' })).body.token;
  const read = async (/** @type {string} */ key) => (await handleApi(new Request(ORIGIN + '/api/v1/people', {
    headers: { authorization: 'Bearer ' + key } }), env, /** @type {Any} */ ({ store }))).status;
  const ping = async (/** @type {string} */ token) => (await handleMcp(new Request(ORIGIN + '/api/mcp', {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
  }), env, /** @type {Any} */ ({ store }))).status;
  const key = await newKey();
  const token = await newToken();
  check(await read(key) === 200 && await ping(token) === 200, 'the key and the token work');
  await owner.patch(`${base}/members/${adminId}`, { role: 'viewer' });
  await owner.patch(`${base}/members/${adminId}`, { role: 'admin' });
  check(await read(key) === 401 && await ping(token) === 200,
    'an API key ends with the admin role and stays ended; an assistant token needs only membership');
  const key2 = await newKey();
  await owner.del(`${base}/members/${adminId}`);
  await new Promise((r) => { setTimeout(r, 5); });
  const { token: invite } = (await owner.post(base + '/invites', { email: 'admin@example.test', role: 'admin' })).body;
  check((await admin.post('/invites/accept', { token: invite })).status === 200, 'removed and invited again');
  check(await read(key2) === 401 && await ping(token) === 401, 'keys and tokens of the first time stay ended');
  await store.putMcpToken({ ...(await store.listMcpTokens(id)).at(-1), revokedAt: null });
  check(await read(key2) === 401, 'also one from before removals ended them');
  check(await read(await newKey()) === 200, 'a new key works');
  check((await actions(store, id)).filter((/** @type {string} */ a) => a === 'api.key_revoked').length === 2, 'logged');
}

// ---------- a limit that cannot be read is refused ----------
for (const departments of ['Engineering', [' '], [''], {}, [null], 5, true]) {
  const { role, problem } = parseRole({ name: 'r', permissions: { people: ['view'] }, departments });
  check(!role && !!problem, 'not a limit: ' + JSON.stringify(departments));
}
for (const departments of [undefined, null, [], ['Engineering']]) {
  check(!!parseRole({ name: 'r', permissions: { people: ['view'] }, departments }).role, 'fine: ' + departments);
}

// ---------- what a cash-out paid follows from the value per share ----------
{
  const { store, client } = world();
  const owner = await client.signUp('owner@example.test');
  const PRICE = 6.77123;
  const made = await owner.post('/companies', { name: 'Acme Test Inc.', data: company({
    ledger: [
      tx('r', 'pool', '2024-01-01', { poolId: 'plan', shares: 500 }),
      tx('g', 'grant', '2024-01-02', { holderId: 'ada', poolId: 'plan', shares: 200, strike: 1, awardType: 'NSO',
        optionType: 'NSO', label: 'ES-1', vestStart: '2022-01-01', months: 12, cliffMonths: 0 }),
      tx('c', 'cash_out', '2024-04-01', { grantId: 'g', shares: 10, units: 10, pricePerUnit: PRICE, amount: 67.71 }),
      tx('x', 'exercise', '2024-05-01', { grantId: 'g', shares: 7, method: 'cash',
        payment: { reference: 'P-1', receivedOn: '2024-05-01', amount: 7 } }),
    ],
  }) });
  check(made.status === 200, 'a company with a cash-out: ' + JSON.stringify(made.body).slice(0, 200));
  const areas = ['captable', 'people', 'awards', 'exercises', 'fundraising', 'reports', 'settings'];
  const read = async (/** @type {string[]} */ granted, /** @type {string} */ path) => {
    _resetLimiter();
    const { key } = (await owner.post(`/companies/${made.body.company.id}/api-keys`, {
      name: 'k', permissions: Object.fromEntries(granted.map((a) => [a, ['view']])) })).body;
    const res = await handleApi(new Request(ORIGIN + '/api/v1' + path, { headers: { authorization: 'Bearer ' + key } }),
      env, /** @type {Any} */ ({ store }));
    const text = await res.text();
    const { keys: made2 } = (await owner.get(`/companies/${made.body.company.id}/api-keys`)).body;
    for (const k of made2) await owner.del(`/companies/${made.body.company.id}/api-keys/${k.id}`);
    return text;
  };
  const shown = (/** @type {string} */ text) => text.includes(String(PRICE)) || text.includes('67.71');
  const pages = ['/company', '/captable', '/people', '/awards', '/exercises', '/fundraising', '/reports'];
  for (const path of [...pages, '/transactions', ...REPORTS.map((r) => `/reports/${r.id}?asOf=2026-01-01`)]) {
    check(!shown(await read(areas, path)), 'without the Valuation permission: ' + path);
  }
  const payments = JSON.parse(await read(areas, '/reports/exercise-payments?asOf=2026-01-01'));
  check(payments.rows.length === 2 && payments.rows.some((/** @type {Any} */ r) => r.amount === 7),
    'the other payments keep their amounts');
  check(shown(await read([...areas, 'valuation'], '/transactions')), 'with it, the price is there');
}

// ---------- one request, a limited number of calls ----------
{
  const { store, client } = world();
  const owner = await client.signUp('owner@example.test');
  const { id } = (await owner.post('/companies', { name: 'Acme Test Inc.', data: company() })).body.company;
  const { token, record } = (await owner.post(`/companies/${id}/mcp-tokens`, { name: 't', scope: 'read' })).body;
  const batch = async (/** @type {number} */ n) => (await handleMcp(new Request(ORIGIN + '/api/mcp', { method: 'POST',
    headers: { authorization: 'Bearer ' + token },
    body: JSON.stringify(Array.from({ length: n }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/list' }))),
  }), env, /** @type {Any} */ ({ store }))).status;
  check(await batch(MAX_BATCH) === 200 && await batch(MAX_BATCH + 1) === 400, 'a batch has a size limit');
  let done = 1;
  while (done < 40 && await batch(MAX_BATCH) === 200) done += 1;
  const rows = async () => (await actions(store, id)).filter((/** @type {string} */ a) => a.startsWith('mcp.')).length;
  check(done <= 15 && await rows() <= 302, `each message counts towards the limit (${done} batches)`);
  await owner.del(`/companies/${id}/mcp-tokens/${record.id}`);
  _resetLimiter();
  const before = await rows();
  const answers = [];
  for (let i = 0; i < 40; i += 1) answers.push(await batch(1));
  check(answers[0] === 401 && answers.at(-1) === 429 && await rows() - before === 20, 'an ended token fills no log');
}

// ---------- a file taken back, and a file replaced ----------
{
  const { store, client } = world();
  const owner = await client.signUp('owner@example.test');
  const { id } = (await owner.post('/companies', { name: 'Acme Test Inc.', data: company() })).body.company;
  const upload = async (/** @type {string} */ path, /** @type {string} */ bytes) => (await handleAccount(
    new Request(`${ORIGIN}/api/account/companies/${id}${path}`, { method: 'PUT', body: Buffer.from(bytes),
      headers: { origin: ORIGIN, cookie: owner.cookie, 'content-type': 'application/octet-stream' } }),
    env, /** @type {Any} */ ({ store }))).status;
  const share = (await owner.post(`/companies/${id}/package-shares`,
    { packageId: 'p1', recipientName: 'Bo', meta: { packageName: 'P', files: [] } })).body.share.id;
  const real = store.setShareFile;
  store.setShareFile = async (/** @type {Any[]} */ ...args) => { // the link is revoked while the file is on its way
    store.setShareFile = real;
    await store.revokeShare(id, share, { at: Date.now(), by: 'someone' });
    return real.apply(store, args);
  };
  check(await upload(`/package-shares/${share}/file`, 'PK\u0003\u0004zip') === 409, 'the upload is refused');
  const row = await store.getShare(id, share);
  check(!!row.revokedAt && !row.zip, 'and the link stays revoked, with no file');

  check(await upload('/documents/doc_12345678/file', '%PDF-1.4 one') === 200, 'a document');
  check(await upload('/documents/doc_12345678/file', '%PDF-1.4 one') === 200
    && !(await actions(store, id)).includes('document.file_replaced'), 'the same file again is no change');
  await upload('/documents/doc_12345678/file', '%PDF-1.4 two');
  const entry = (await store.listAudit(id, 50)).find((/** @type {Any} */ a) => a.action === 'document.file_replaced');
  check(/^[0-9a-f]{64}$/.test(entry?.detail.was) && /^[0-9a-f]{64}$/.test(entry.detail.is)
    && entry.detail.was !== entry.detail.is, 'another file in its place is logged with both hashes');
}

// ---------- a save waits its turn, and is refused when its sender was removed meanwhile ----------
{
  const { store, client } = world();
  const owner = await client.signUp('owner@example.test');
  const { id } = (await owner.post('/companies', { name: 'Acme Test Inc.', data: company() })).body.company;
  const admin = await client.invite(owner, `/companies/${id}`, 'admin@example.test', 'admin');
  const adminId = (await store.getUserByEmail('admin@example.test')).id;
  /** @type {Any} */
  let release;
  const held = withCompanyLock(store, id, () => new Promise((r) => { release = r; }));
  const save = admin.put(`/companies/${id}/data`, { data: company({ company: { name: 'Late' } }), version: 1 }, {});
  await new Promise((r) => { setTimeout(r, 30); });
  await store.deleteMembership(adminId, id);
  release();
  await held;
  check((await save).status === 404 && (await store.getData(id)).version === 1, 'not saved');
}

// ---------- odd requests ----------
{
  const { client } = world();
  const ada = await client.signUp('ada@example.test');
  check((await client.person('account_session=%E0%A4%A').get('/me')).status === 401,
    'a cookie nobody can read: signed out');
  check((await ada.get('/companies/%E0%A4%A/members')).status === 400, 'an address nobody can read: a bad request');
  check(attachment('a\ud83d.pdf').includes('%EF%BF%BD'), 'half a character in a file name is replaced');
}

// ---------- addresses inside a network, however they are written ----------
for (const a of ['127.0.0.1', '::1', '::ffff:7f00:1', '::7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', 'fec0::1',
  'fd00::1', 'fe80::1', '2001:db8::1', '2001::1', '0:0:0:0:0:0:0:1']) check(isPrivateAddress(a), 'private: ' + a);
for (const a of ['8.8.8.8', '2606:4700::1111', '2001:4860:4860::8888', '2a00:1450::1', '::ffff:8.8.8.8']) {
  check(!isPrivateAddress(a), 'public: ' + a);
}
