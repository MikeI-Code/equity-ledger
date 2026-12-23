// @ts-check
// node src/apiKeys.test.js : the read API and its keys, against the real handlers with a memory store. A key reads
// only what it was given, never more than its creator may, and never anything once revoked, expired or the creator
// lost access. Assistant tokens and API keys do not work at each other's door.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handleApi } from '../api/_lib/publicApi.js';
import { handleMcp } from '../api/_lib/mcp.js';
import { authenticateToken } from '../api/_lib/accounts/mcp.js';
import { REPORTS } from './reports.js';
import { sha256 } from '../api/_lib/portal/crypto.js';
import { company, tx, asserter } from './testCompany.js';
import { accountClient, ORIGIN } from './testAccounts.js';

const check = asserter();
const env = {
  NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN,
  DATABASE_URL: '',
};
const store = new MemoryAccountStore();
const client = accountClient(handleAccount, env, store);

const person = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ department) => (
  { id, name, department, email: id + '@example.test', type: 'individual' }
);
const seed = company({
  stakeholders: [person('ada', 'Ada Example', 'Engineering'), person('zed', 'Zed Hidden', 'Sales')],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000, issuePrice: 0.1 }],
  ledger: [
    tx('i1', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 100, price: 1 }),
    tx('i2', 'issue', '2024-01-02', { holderId: 'zed', classId: 'common', shares: 300, price: 1 }),
  ],
});

const owner = await client.signUp('owner@example.test');
const made = await owner.post('/companies', { name: 'Acme Test Inc.', data: seed });
const base = `/companies/${made.body.company.id}`;

const read = async (/** @type {string} */ key, /** @type {string} */ path, /** @type {any} */ init = {}) => {
  const headers = { ...(key ? { authorization: 'Bearer ' + key } : {}), ...init.headers };
  const res = await handleApi(new Request(ORIGIN + '/api/v1' + path, { ...init, headers }), env, { store });
  return { status: res.status, body: /** @type {any} */ (await res.json()), headers: res.headers };
};
const newKey = async (/** @type {object} */ body) => owner.post(base + '/api-keys', body);

const full = await newKey({
  name: 'Warehouse', expiresInDays: 30, drafts: true,
  permissions: Object.fromEntries(['captable', 'people', 'awards', 'exercises', 'fundraising', 'reports', 'settings']
    .map((a) => [a, ['view']])),
});
check(full.status === 200 && /^elak_/.test(full.body.key), 'the key is returned when it is made');
const stored = await store.listMcpTokens(made.body.company.id);
check(stored[0].key === sha256(full.body.key) && !JSON.stringify(stored).includes(full.body.key),
  'only the hash of the key is stored');
const listed = await owner.get(base + '/api-keys');
check(listed.body.keys.length === 1 && !JSON.stringify(listed.body).includes(full.body.key), 'and it is not listed');

const narrow = (await newKey({
  name: 'Eng', permissions: { captable: ['view'], people: ['view'] }, departments: ['Engineering'],
})).body.key;
const people = await read(narrow, '/people');
check(people.body.people.length === 1 && people.body.people[0].name === 'Ada Example', 'a department key sees its own');
const table = await read(narrow, '/captable');
check(!JSON.stringify(table.body).includes('Zed') && table.body.captable.totals.shares === 100,
  'and its totals count only them');
for (const path of ['/awards', '/transactions', '/reports', '/company', '/reports/captable-summary']) {
  check((await read(narrow, path)).status === 403, `the narrow key is refused ${path}`);
}

check((await read(full.body.key, '/captable')).body.captable.totals.shares === 400, 'the full key sees everyone');
check((await read(full.body.key, '/captable?asOf=2024-01-01')).body.captable.totals.shares === 100, 'as of a date');
check((await read(full.body.key, '/captable?asOf=yesterday')).status === 400, 'a bad date is refused');
check((await read(full.body.key, '/transactions?limit=1')).body.total === 2, 'transactions are paged');
const report = await read(full.body.key, '/reports/captable-summary');
check(report.status === 200 && report.body.rows.length >= 2, 'a library report runs');
check((await read(full.body.key, '/company')).body.name === 'Acme Test Inc.', 'the company profile');
check((await read(full.body.key, '/company')).headers.get('access-control-allow-origin') === null, 'no CORS');
check((await read('', '/company')).status === 401, 'no key, no answer');
check((await read(full.body.key, '/captable', { method: 'POST' })).status === 405, 'only drafts take POST');

// drafts wait for a person: nothing in the records changes
const before = await store.getData(made.body.company.id);
const post = { method: 'POST', headers: { 'content-type': 'application/json' } };
const entry = {
  type: 'issue', id: 'new1', date: '2024-02-01', holderId: 'ada', classId: 'common', shares: 5, price: 1,
};
const staged = await read(full.body.key, '/drafts', { ...post, body: JSON.stringify({ entries: [entry] }) });
check(staged.status === 200 && staged.body.status === 'pending', 'a draft is staged: ' + JSON.stringify(staged.body));
check((await store.getData(made.body.company.id)).version === before.version, 'the records are untouched');
check((await owner.get(base + '/imports')).body.imports[0].via === 'Warehouse', 'the app shows which key sent it');
check((await read(narrow, '/drafts', { ...post, body: '{"entries":[]}' })).status === 403, 'not without permission');
const bad = await read(full.body.key, '/drafts', { ...post, body: '{"entries":[{"type":"nope"}]}' });
check(bad.status === 400 || bad.status === 422, 'a bad draft is refused');

// what may be asked for
for (const body of [
  { name: 'x', permissions: { people: ['change'] } }, { name: 'x', permissions: { documents: ['view'] } },
  { name: 'x', permissions: { people: ['view'] }, departments: ['Sales'], drafts: true },
  { name: '', permissions: { people: ['view'] } },
]) check((await newKey(body)).status === 400, 'refused: ' + JSON.stringify(body));

// the two kinds of token stay apart
const mcpToken = (await owner.post(base + '/mcp-tokens', { name: 'assistant' })).body.token;
check((await read(mcpToken, '/company')).status === 401, 'an assistant token is not an API key');
const rpc = new Request(ORIGIN + '/api/mcp', {
  method: 'POST', headers: { authorization: 'Bearer ' + full.body.key }, body: '{}',
});
const rpcRes = await handleMcp(rpc, env, /** @type {any} */ ({ store }));
check(rpcRes.status === 401, 'an API key is not an assistant token');
check((await owner.get(base + '/mcp-tokens')).body.tokens.length === 1, 'keys are not listed as assistant tokens');
const keyId = full.body.record.id;
check((await owner.del(`${base}/mcp-tokens/${keyId}`)).status === 404, 'nor revoked there');

// a revocation that lands while a call is being checked stays: using a key writes only when it was last used
const race = async (/** @type {() => Promise<any>} */ revoke, /** @type {() => Promise<unknown>} */ call) => {
  const read = store.getCompany.bind(store);
  store.getCompany = async (/** @type {string} */ id) => {
    store.getCompany = read;
    await revoke();
    return read(id);
  };
  await call();
  store.getCompany = read;
};
const racedKey = (await newKey({ name: 'raced', permissions: { people: ['view'] } })).body;
await race(() => owner.del(`${base}/api-keys/${racedKey.record.id}`), () => read(racedKey.key, '/people'));
const listedKeys = (await owner.get(base + '/api-keys')).body.keys;
check(listedKeys.find((/** @type {any} */ k) => k.id === racedKey.record.id).status === 'revoked'
  && (await read(racedKey.key, '/people')).status === 401, 'an API key stays revoked');
const racedToken = (await owner.post(base + '/mcp-tokens', { name: 'raced-token' })).body;
const useToken = () => authenticateToken(store, racedToken.token, Date.now());
const tokenId = (await store.listMcpTokens(made.body.company.id)).find((t) => t.name === 'raced-token')?.id;
await race(() => owner.del(`${base}/mcp-tokens/${tokenId}`), useToken);
check((await useToken()).reason === 'revoked', 'an assistant token stays revoked');
const used = (await store.listMcpTokens(made.body.company.id)).find((t) => t.name === 'raced-token');
check(!!used?.lastUsedAt && !!used.revokedAt, 'and both facts are kept');

// fair market values need the Valuation permission, on every route and in every report
const VALUE = 7.77123;
const OTHER = 9.88456;
const PAID_OUT = '67.71'; // 10 x (VALUE - 1)
const valued = await owner.post('/companies', { name: 'Valued Test Inc.', data: company({
  stakeholders: [person('ada', 'Ada Example', 'Engineering')],
  fmvs: [{ id: 'f1', date: '2024-01-01', value: VALUE, type: 'appraisal', source: 'Invented appraiser' }],
  ledger: [
    tx('r', 'pool', '2024-01-01', { poolId: 'plan', shares: 500 }),
    tx('g', 'grant', '2024-01-02', { holderId: 'ada', poolId: 'plan', shares: 200, strike: 1, awardType: 'NSO',
      optionType: 'NSO', label: 'ES-1', vestStart: '2022-01-01', months: 12, cliffMonths: 0 }),
    tx('x', 'exercise', '2024-03-01', { grantId: 'g', shares: 100, method: 'net', fmv: VALUE, withheldShares: 13,
      payment: { reference: 'P-1', receivedOn: '2024-03-01', amount: 0 } }),
    tx('v', 'exercise', '2024-04-01', { grantId: 'g', shares: 10, method: 'cash' }),
    // done at another value than the 409A record's, which the report remarks on in words
    tx('n', 'exercise', '2024-05-01', { grantId: 'g', shares: 20, method: 'net', fmv: OTHER, withheldShares: 3,
      payment: { reference: 'P-2', receivedOn: '2024-05-01', amount: 0 } }),
    // a SAR paid in cash: what was paid out, units x (value - base), would give the value away as surely
    tx('sg', 'grant', '2024-01-02', { holderId: 'ada', poolId: 'plan', shares: 100, strike: 1, awardType: 'SAR',
      optionType: 'SAR', label: 'SAR-1', vestStart: '2022-01-01', months: 12, cliffMonths: 0 }),
    tx('sx', 'exercise', '2024-06-01', { grantId: 'sg', shares: 10, fmv: VALUE, settleIn: 'cash' }),
  ],
}) });
const areas = ['captable', 'people', 'awards', 'exercises', 'fundraising', 'reports', 'settings'];
const keyWith = async (/** @type {string[]} */ granted) => (await owner.post(
  `/companies/${valued.body.company.id}/api-keys`,
  { name: 'values', permissions: Object.fromEntries(granted.map((a) => [a, ['view']])) })).body.key;
const without = await keyWith(areas);
const paths = ['/company', '/people', '/captable', '/awards', '/transactions?limit=1000', '/reports',
  ...REPORTS.map((r) => `/reports/${r.id}?asOf=2026-01-01`)];
for (const path of paths) {
  const got = await read(without, path);
  const text = JSON.stringify(got.body);
  assert(![VALUE, OTHER, PAID_OUT].some((v) => text.includes(String(v))), 'no fair market value in ' + path);
}
check((await read(without, '/reports/fmv')).status === 403, 'the value history is refused');
check(!(await read(without, '/reports')).body.reports.some((/** @type {any} */ r) => r.id === 'fmv'),
  'and not offered');
const exercises = (await read(without, '/reports/exercises?asOf=2026-01-01')).body;
check(exercises.rows.length === 4
  && !exercises.columns.some((/** @type {any} */ c) => /fmv|spread|valueNote/.test(c[0]))
  && !exercises.rows.some((/** @type {any} */ r) => 'fmv' in r || 'spread' in r || 'valueNote' in r),
'the exercise report comes without its value columns');
const withValues = await keyWith([...areas, 'valuation']);
for (const path of ['/reports/fmv', '/reports/exercises?asOf=2026-01-01', '/transactions']) {
  check(JSON.stringify((await read(withValues, path)).body).includes(String(VALUE)), 'with the permission: ' + path);
}

// who may manage keys, and what ends one
const viewer = await client.invite(owner, base, 'viewer@example.test', 'viewer');
check((await viewer.get(base + '/api-keys')).status === 403, 'a viewer cannot list keys');
check((await viewer.post(base + '/api-keys', { name: 'x', permissions: { people: ['view'] } })).status === 403,
  'or make one');
const admin = await client.invite(owner, base, 'admin@example.test', 'admin');
const admins = (await admin.post(base + '/api-keys', { name: 'Adm', permissions: { people: ['view'] } })).body.key;
check((await read(admins, '/people')).status === 200, "an admin's key works");
const adminId = (await store.getUserByEmail('admin@example.test')).id;
await owner.patch(`${base}/members/${adminId}`, { role: 'viewer' });
check((await read(admins, '/people')).status === 401, 'and stops when the admin is demoted');

const gone = await owner.del(`${base}/api-keys/${keyId}`);
check(gone.status === 200 && (await read(full.body.key, '/company')).status === 401, 'a revoked key stops');
const later = Date.now() + 40 * 24 * 3600 * 1000;
const short = (await newKey({ name: 'short', permissions: { settings: ['view'] }, expiresInDays: 1 })).body.key;
const expired = await handleApi(new Request(ORIGIN + '/api/v1/company', {
  headers: { authorization: 'Bearer ' + short },
}), env, { store, now: later });
check(expired.status === 401, 'an expired key stops');

let limitedAt = 0;
for (let i = 0; i < 130 && !limitedAt; i += 1) if ((await read(narrow, '/people')).status === 429) limitedAt = i;
check(limitedAt > 0, 'calls are rate limited');
const audit = await store.listAudit(made.body.company.id, 1000);
for (const action of ['api.key_created', 'api.call', 'api.auth_failed', 'api.key_revoked']) {
  assert.ok(audit.some((a) => a.action === action), 'audited: ' + action);
}
check(!JSON.stringify(audit).includes(full.body.key), 'the audit log never holds a key');
console.log('API keys: all checks passed');
