// @ts-check
// Rules of the holder portal that hold whatever else is going on: files sent at once, what a merge can reach, the
// two-step secret as stored, and requests that are not written properly.
import { MemoryStore } from '../api/_lib/portal/store.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { encryptJson, loadKeys } from '../api/_lib/accounts/datakey.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import * as svc from '../api/_lib/portal/service.js';
import { MAX_WAITING, reviewFile } from '../api/_lib/portal/uploads.js';
import { isSealed } from '../api/_lib/twoStepSecret.js';
import { readZipEntries } from './ocfImport.js';
import { analyzeDocument, extractFields } from './docTypes.js';
import { zipStore } from './zipWrite.js';
import { asserter, company, tx } from './testCompany.js';
import { totp } from './totp.js';

/** @typedef {any} Any */
const check = asserter();
const ORIGIN = 'https://portal.test';
const PW = 'a-long-password';
const env = {
  PORTAL_ADMIN_TOKEN: 'admin-token-0123456789', PORTAL_URL: ORIGIN, DATA_ENCRYPTION_KEY: 'ab'.repeat(32),
};
const keys = loadKeys(env);
const store = /** @type {Any} */ (new MemoryStore());
const accounts = /** @type {Any} */ (new MemoryAccountStore());
const NOW = Date.parse('2026-12-23T17:00:00Z');

const save = (/** @type {string} */ id, /** @type {Any} */ data) => {
  accounts.d.companies[id] = { id, name: data.company.name, createdAt: 1 };
  accounts.d.data[id] = { companyId: id, version: 1, ...encryptJson(keys, id, data) };
};
const call = async (/** @type {string} */ path,
  /** @type {Any} */ { method, body, cookie, raw, headers = {} } = {}) => {
  _resetLimiter();
  const res = await handlePortal(new Request(ORIGIN + '/api/portal' + path, {
    method: method || (body || raw ? 'POST' : 'GET'), body: raw ?? (body && JSON.stringify(body)),
    headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie: 'portal_session=' + cookie } : {}), ...headers },
  }), env, /** @type {Any} */ ({ store, accounts, now: NOW, notify: null }));
  return { status: res.status, body: /** @type {Any} */ (await res.json().catch(() => ({}))) };
};
/** Publishes a holder's page, invites them and has them join. */
const join = async (/** @type {string} */ companyId, /** @type {string} */ holderId,
  /** @type {Any} */ snapshot = {}) => {
  const scope = { companyId, defaultCompanyId: 'coA' };
  const page = { holder: { id: holderId, name: holderId }, awards: [], signatures: [], ...snapshot };
  await svc.publishSnapshots(store, [{ holderId, snapshot: page }], NOW, scope);
  const person = { holderId, email: holderId + '@example.test', name: holderId };
  const { token } = await svc.createInvite(store, person, NOW, scope);
  return /** @type {Any} */ (await svc.acceptInvite(store, { token, password: PW }, NOW)).sessionId;
};

const grants = (/** @type {string} */ holderId) => [
  tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 900 }),
  tx('g1', 'grant', '2024-01-01', { label: 'G1', holderId, poolId: 'plan', awardType: 'ISO', optionType: 'ISO',
    shares: 480, strike: 1, vestStart: '2022-01-01', months: 12, cliffMonths: 0, every: 1 })];
save('coA', company({ company: { name: 'A Test Inc.' }, stakeholders: [{ id: 'sh_ada', name: 'Ada Example' }],
  ledger: grants('sh_ada'), fmvs: [{ id: 'f', date: '2026-06-01', value: 4, type: 'appraisal' }] }));
const ada = await join('coA', 'sh_ada',
  { awards: [{ id: 'g1', label: 'G1', type: 'ISO', exercisable: 300, strike: 1, canRequestExercise: true }] });

// ---------- a merge speaks for its own company only ----------
{
  const { quote } = (await call('/requests/quote', { cookie: ada, body: { grantId: 'g1', shares: 77 } })).body;
  const asked = await call('/requests', { cookie: ada,
    body: { grantId: 'g1', shares: 77, name: 'Ada Example', termsHash: quote.termsHash, note: 'a note' } });
  check(asked.status === 200, 'Ada asks to exercise');
  const simple = await svc.createExerciseRequest(store, { holderId: 'sh_ada' }, { grantId: 'g1', shares: 5, note: '' },
    NOW);
  save('coB', company({ company: { name: 'B Test Inc.' }, stakeholders: [{ id: 'mo', name: 'Mo Example' },
    { id: 'sh_ada', name: 'x' }],
  ledger: [tx('m', 'holder_merge', '2026-12-01', { fromId: 'sh_ada', toId: 'mo', fromName: 'x' })] }));
  const mo = await join('coB', 'mo');
  const seen = (await call('/me', { cookie: mo })).body;
  check((seen.requests || []).length === 0 && (seen.acceptances || []).length === 0,
    'another company shows none of it');
  check((await call(`/requests/${simple.id}/cancel`, { cookie: mo, body: {} })).status === 404,
    'and cancels none');
  check((await call('/me', { cookie: ada })).body.requests.length === 2, 'Ada still sees both');
  check((await call(`/requests/${simple.id}/cancel`, { cookie: ada, body: {} })).status === 200,
    'and cancels her own');
}

// ---------- files sent at once ----------
{
  const send = (/** @type {string} */ name) => call('/uploads', { cookie: ada, raw: Buffer.from('%PDF-1.4 x'),
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });
  const odd = await send('a'.repeat(149) + '\u{1F600}.pdf');
  const { filename } = await reviewFile(accounts, keys, 'coA', odd.body.upload.id);
  check(odd.status === 200 && encodeURIComponent(filename).length > 0,
    'a name cut inside a character can be sent back');
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => send(`f${i}.pdf`)));
  check(all.filter((r) => r.status === 200).length === MAX_WAITING - 1
    && all.every((r) => [200, 409].includes(r.status)),
    `at most ${MAX_WAITING} wait, however they arrive`);
}

// ---------- the two-step secret ----------
{
  const { secret } = (await call('/2fa/start', { cookie: ada, body: {} })).body;
  const stored = () => store.get('accounts', 'sh_ada@example.test');
  check(isSealed((await stored()).pendingSecret), 'stored encrypted');
  const code = await totp(secret, NOW);
  check((await call('/2fa/enable', { cookie: ada, body: { code } })).status === 200, 'turns on');
  const login = async (/** @type {number} */ step) => call('/login',
    { body: { email: 'sh_ada@example.test', password: PW, code: await totp(secret, NOW + step) } });
  check((await login(30000)).status === 200, 'signs in');
  await store.change('accounts', 'sh_ada@example.test', (/** @type {Any} */ a) => {
    a.totpSecret = secret;
    a.usedCodes = [];
    a.lastCode = null;
  });
  check((await login(0)).status === 200 && isSealed((await stored()).totpSecret), 'one stored plain is encrypted then');
}
check((await call('/me', { cookie: '%E0%A4%A' })).status === 401, 'a cookie nobody can read: signed out');
check((await call('/sign/envelopes/%E0%A4%A/embed-link', { cookie: ada, body: {} })).status === 400,
  'an address nobody can read: a bad request');

// ---------- files that would take forever to read ----------
{
  const one = zipStore({ 'a.json': '{"a":1}' });
  check((await readZipEntries(one)).length === 1, 'a ZIP');
  // a directory that names the same data three times
  const view = new DataView(one.buffer, one.byteOffset, one.byteLength);
  const end = one.length - 22;
  const from = view.getUint32(end + 16, true);
  const entry = one.slice(from, end);
  const shared = new Uint8Array(from + entry.length * 3 + 22);
  shared.set(one.slice(0, from));
  for (let i = 0; i < 3; i += 1) shared.set(entry, from + entry.length * i);
  shared.set(one.slice(end), from + entry.length * 3);
  const tail = new DataView(shared.buffer, shared.length - 22);
  tail.setUint16(8, 3, true);
  tail.setUint16(10, 3, true);
  tail.setUint32(12, entry.length * 3, true);
  const refused = await readZipEntries(shared).catch((/** @type {Error} */ e) => e.message);
  check(/share the same data/.test(String(refused)), 'files that share their data are refused: ' + refused);

  const started = performance.now();
  for (const piece of ['adopta', 'payment by ', 'File Number  \n', '000 shares ', '  \n', '0,']) {
    const text = piece.repeat(Math.ceil(200000 / piece.length));
    analyzeDocument(text);
    for (const type of ['safe', 'written_consent', 'charter']) extractFields(type, text);
  }
  const ms = performance.now() - started;
  check(ms < 15000, `long runs of the same words are read in good time (${Math.round(ms)} ms)`);
  const real = extractFields('written_consent', 'RESOLVED, that the Board hereby adopts the 409A valuation report.');
  check(/** @type {Any} */ (real.fields).valuation409a_adopted?.value === true,
    'and an ordinary sentence is still read');
}
