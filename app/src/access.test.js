// @ts-check
// node src/access.test.js : no network, no database. Custom roles, attacked. A member limited to one department
// calls every route there is; nothing about anyone else may come back in any body or header, and no save may reach
// past the role. Everything about people outside the department carries a canary word or an odd number.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore, PgAccountStore } from '../api/_lib/accounts/store.js';
import { MemorySigningStore } from '../api/_lib/signing/store.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { handleSign } from '../api/_lib/bridge.js';
import { handleMcp } from '../api/_lib/mcp.js';
import { handleApi } from '../api/_lib/publicApi.js';
import { decryptJson, loadKeys } from '../api/_lib/accounts/datakey.js';
import { parseRole } from './accessModel.js';
import { deriveState } from './model.js';
import { company, tx, asserter } from './testCompany.js';

const check = asserter();
const ORIGIN = 'https://equity.example.test';
const env = {
  NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN,
  SIGNUDOC_URL: 'https://sign.example.test', SIGNUDOC_API_KEY: 'test-key', DATABASE_URL: '',
};
const keys = loadKeys(env);
const store = new MemoryAccountStore();
const signing = new MemorySigningStore();
const portalStore = new MemoryStore();
const NOW = Date.parse('2026-06-15T12:00:00Z');

/** Words and numbers that only belong to people and things the limited member may not see. */
const SECRETS = [
  'canary', 'zz-secret-dept', '31337', '424242', '7.7771', '98765', '8675309', 'sales department',
];

// ---------- clients ----------
function client(/** @type {string} */ name) {
  const c = /** @type {any} */ ({ name, cookie: '', seen: [] });
  const headersFor = (/** @type {string} */ method, /** @type {object} */ extra) => ({
    ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin: ORIGIN }),
    ...(c.cookie ? { cookie: 'account_session=' + c.cookie } : {}),
    ...extra,
  });
  const keep = async (/** @type {string} */ path, /** @type {Response} */ res) => {
    const text = await res.text();
    c.seen.push(path + ' ' + res.status + ' ' + JSON.stringify([...res.headers]) + ' ' + text);
    const session = res.headers.get('set-cookie')?.match(/^account_session=([^;]*)/)?.[1];
    if (session !== undefined) c.cookie = session;
    let body = {};
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: /** @type {any} */ (body), text };
  };
  c.call = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body = undefined,
    headers = {}) => {
    const req = new Request(ORIGIN + '/api/account' + path, {
      method, headers: headersFor(method, headers),
      body: method === 'GET' ? undefined
        : body instanceof Uint8Array ? /** @type {any} */ (body) : JSON.stringify(body ?? {}),
    });
    return keep(method + ' ' + path, await handleAccount(req, env, { store, now: NOW }));
  };
  c.portal = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {string} */ companyId,
    /** @type {any} */ body = undefined) => {
    _resetLimiter();
    const req = new Request(ORIGIN + '/api/portal' + path, {
      method, headers: headersFor(method, { 'x-company-id': companyId }),
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const res = await handlePortal(req, env, /** @type {any} */ ({ store: portalStore, accounts: store, now: NOW }));
    return keep('portal ' + method + ' ' + path, res);
  };
  c.sign = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {string} */ companyId,
    /** @type {any} */ body = undefined) => {
    const req = new Request(ORIGIN + '/api/sign' + path, {
      method, headers: headersFor(method, { 'x-company-id': companyId }),
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    return keep('sign ' + method + ' ' + path, await handleSign(req, env, { accounts: store, signing, now: NOW }));
  };
  c.mcp = async (/** @type {string} */ token, /** @type {string} */ method, /** @type {object} */ params) => {
    const req = new Request(ORIGIN + '/api/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return keep('mcp ' + method, await handleMcp(req, env, /** @type {any} */ ({ store, now: NOW })));
  };
  return c;
}

const owner = client('owner');
const admin = client('admin');
const member = client('member');
const viewer = client('viewer');

const signUp = async (/** @type {any} */ c, /** @type {string} */ email) => {
  const r = await c.call('POST', '/signup', { name: c.name + ' person', email, password: 'a-long-password' });
  assert.equal(r.status, 200, r.text);
};
await signUp(owner, 'owner@example.test');
await signUp(admin, 'admin@example.test');
await signUp(member, 'member@example.test');
await signUp(viewer, 'viewer@example.test');

// ---------- the company ----------
const grant = (/** @type {string} */ id, /** @type {string} */ holderId,
  /** @type {number} */ shares, rest = {}) => tx(id, 'grant', '2024-01-01', {
  label: 'ES-' + id, holderId, poolId: 'plan', awardType: 'ISO', optionType: 'ISO', shares, strike: 1,
  vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 1, ...rest,
});
const person = (/** @type {string} */ id, /** @type {string} */ name, rest = {}) => (
  { id, name, email: id + '@example.test', type: 'individual', ...rest }
);
const seed = company({
  company: {
    name: 'Acme Test Inc.', incorporated: '2023-01-01', ein: '98765-canary', address: '1 Main Street',
    currency: 'USD',
  },
  stakeholders: [
    person('ada', 'Ada Example', { department: 'Engineering', title: 'Engineer', extra: { manager: 'canary boss' } }),
    person('eve', 'Eve Example', { department: ' engineering ' }),
    person('zed', 'Zed Canary', { department: 'Sales Department', costCenter: 'zz-secret-dept' }),
    person('nil', 'Nil Canary'),
    person('inv', 'Canary Ventures', { type: 'entity' }),
  ],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000000, issuePrice: 0.1 }],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  fmvs: [{ id: 'fmv', date: '2026-01-01', value: 7.7771, type: 'independent', appraiser: 'Canary Appraisals' }],
  ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 424242 }),
    tx('z-stock', 'issue', '2023-07-01', { holderId: 'zed', classId: 'common', shares: 31337, price: 0.1 }),
    tx('a-stock', 'issue', '2023-08-01', { holderId: 'ada', classId: 'common', shares: 100, price: 0.1 }),
    grant('g-ada', 'ada', 480, { note: 'canary note on an in-scope grant', approval: { ref: 'canary-consent' } }),
    grant('g-zed', 'zed', 31337, { strike: 7.7771 }),
    tx('z-safe', 'safe', '2025-01-01', { holderId: 'inv', amount: 8675309, label: 'SAFE-canary' }),
    tx('fix', 'correction', '2025-02-01', {
      targetId: 'z-stock', action: 'replace', reason: 'canary reason',
      entry: { holderId: 'zed', classId: 'common', shares: 31337, price: 0.1, note: 'canary replaced' },
    }),
    tx('merge', 'holder_merge', '2025-03-01', { fromId: 'old', toId: 'zed', fromName: 'Old Canary Name' }),
  ],
  drafts: [
    {
      id: 'draft-zed', name: 'canary draft', kind: 'options', status: 'draft', rows: [
        { holderId: 'zed', poolId: 'plan', shares: 31337, strike: 7.7771, months: 48, cliffMonths: 12, every: 1 },
      ],
    },
    {
      id: 'draft-mixed', name: 'canary mixed draft', kind: 'options', status: 'draft', rows: [
        { holderId: 'ada', poolId: 'plan', shares: 10, strike: 1, months: 48, cliffMonths: 0, every: 1 },
        { holderId: 'zed', poolId: 'plan', shares: 10, strike: 1, months: 48, cliffMonths: 0, every: 1 },
      ],
    },
  ],
  consents: [{ id: 'cons', title: 'canary consent', resolutions: ['canary'], participants: ['zed'] }],
  // what the other areas of the app keep in the company record: none of it is part of any custom role's view
  exerciseSettings: { instructions: 'canary bank account', payDays: 10 },
  proFormas: [{ id: 'pf', name: 'canary pro forma' }],
  expenseReports: [{ id: 'er', name: 'canary expense report' }],
  wordTemplates: [{ id: 'wt', name: 'canary template', purpose: 'other', versions: [] }],
  wordDocuments: [{ id: 'wd', title: 'canary word document' }],
  tenderOffers: [{
    id: 'to', name: 'canary tender', classId: 'common', price: 7.7771, opensOn: '2026-06-01', closesOn: '2026-07-01',
    maxShares: 31337, buyer: 'company', holders: ['zed'],
  }],
  holderValueView: { min: 1, max: 31337 },
  decisions: [{ id: 'dec', at: '2025-01-01T00:00:00Z', actor: 'canary', action: 'issued', summary: 'canary' }],
  documents: [{ id: 'paper', templateId: 't', title: 'canary letter', values: { who: 'Zed Canary' } }],
});
let r = await owner.call('POST', '/companies', { name: 'Acme Test Inc.', data: seed });
assert.equal(r.status, 200, r.text);
const co = r.body.company.id;
const base = '/companies/' + co;
const stored = async () => decryptJson(keys, co, await store.getData(co));
const version = async () => (await store.getData(co)).version;
const userId = async (/** @type {string} */ email) => (await store.getUserByEmail(email)).id;

const join = async (/** @type {any} */ c, /** @type {string} */ email,
  /** @type {string} */ path, /** @type {object} */ body) => {
  const made = await owner.call('POST', base + path, body);
  assert.equal(made.status, 200, made.text);
  const token = made.body.link.split('/invite/')[1];
  const accepted = await c.call('POST', '/invites/accept', { token });
  assert.equal(accepted.status, 200, accepted.text);
};
await join(admin, 'admin@example.test', '/invites', { email: 'admin@example.test', role: 'admin' });
await join(viewer, 'viewer@example.test', '/invites', { email: 'viewer@example.test', role: 'viewer' });
// the member starts as an admin and makes what an admin can make, which must all stop working on demotion
await join(member, 'member@example.test', '/invites', { email: 'member@example.test', role: 'admin' });
r = await member.call('POST', base + '/mcp-tokens', { name: 'laptop', scope: 'draft' });
const oldToken = r.body.token;
assert.ok(oldToken, r.text);
r = await owner.call('PUT', base + '/documents/doc_seeded1/file', new Uint8Array([37, 80, 68, 70, 45, 49]),
  { 'content-type': 'application/octet-stream' });
assert.equal(r.status, 200, r.text);
r = await owner.call('PUT', base + '/documents/doc_seeded1', { record: { filename: 'canary.pdf', text: 'canary' } });
assert.equal(r.status, 200, r.text);
await signing.insertEnvelope({
  envelopeId: 'env_seeded', companyId: co, title: 'canary', status: 'sent', signers: [], createdAt: NOW, updatedAt: NOW,
});

const departmentRole = {
  name: 'Engineering head', departments: ['Engineering'],
  permissions: {
    captable: ['view'], people: ['view', 'change'], awards: ['view', 'change', 'approve'],
    exercises: ['view', 'change'], reports: ['view'], settings: ['view'],
  },
};

// ---------- role definitions ----------
check(parseRole({ name: 'x', permissions: { payroll: ['view'] } }).problem, 'an unknown area is refused');
check(parseRole({ name: 'x', permissions: { people: ['approve'] } }).problem, 'an action that does nothing is refused');
check(parseRole({ name: 'x', permissions: { __proto__: ['view'] } }).role === null, 'a prototype key is refused');
for (const area of ['documents', 'fundraising', 'team']) {
  check(parseRole({ name: 'x', departments: ['A'], permissions: { [area]: ['view'] } }).problem,
    `${area} cannot be given to a role limited to departments`);
}
check(parseRole({ name: 'x', costCenters: ['A'], permissions: { settings: ['change'] } }).problem,
  'company settings cannot be changed by a limited role');
check(parseRole({ name: 'x', permissions: { awards: ['approve'] } }).role?.permissions.awards.join() === 'approve,view',
  'approving includes seeing');

for (const c of [admin, viewer, member]) {
  r = await c.call('POST', base + '/roles', departmentRole);
  check(r.status === 403, `${c.name} cannot create a role`);
}
r = await owner.call('POST', base + '/roles', departmentRole);
check(r.status === 200, 'the owner creates a role');
const roleId = r.body.id;
r = await owner.call('POST', base + '/roles', departmentRole);
check(r.status === 400, 'two roles cannot share a name');
r = await admin.call('PUT', base + `/members/${await userId('member@example.test')}/access`, { roleId });
check(r.status === 403, 'an admin cannot give out a role');
r = await owner.call('PUT', base + `/members/${await userId('member@example.test')}/access`, { roleId });
check(r.status === 200, 'the owner moves the member to the role');
r = await owner.call('PUT', base + `/members/${await userId('owner@example.test')}/access`, { roleId });
check(r.status === 409, 'the last owner cannot be limited');
check(!JSON.stringify(store.d.roles).includes('Engineering'), 'role definitions are encrypted at rest');
check(!JSON.stringify(store.d.audit).match(/Engineering|canary/i), 'the audit log holds no department or company data');
member.seen.length = 0;

// ---------- reading past the limit ----------
r = await member.call('GET', base + '/access');
check(r.status === 200, 'the member reads their own view');
const view = r.body.view;
check(view.people.map((/** @type {any} */ p) => p.name).sort().join() === 'Ada Example,Eve Example',
  'only their department, any casing');
check(view.awards.length === 1 && view.awards[0].holderName === 'Ada Example', 'only awards of their department');
check(view.awards[0].label === undefined, 'a limited role gets no award numbers, which count other awards');
check(view.captable.totals.shares === 100 && view.captable.totals.options === 480, 'totals are of their people only');
check(view.captable.poolAvailable === undefined && view.captable.rows
  .every((/** @type {any} */ x) => x.pctFD === undefined),
  'no plan balance or percentages that would give away the rest');
check(view.drafts.length === 0, 'draft sets with anyone else in them are not shown');
check(view.values === undefined && view.safes === undefined && view.team === undefined,
  'nothing from areas not granted');
check(view.profile.address === '1 Main Street' && view.profile.ein === undefined, 'the profile has no tax number');

const otherId = await userId('owner@example.test');
const attempts = [
  ['GET', '/data'], ['GET', '/versions'], ['GET', '/audit'], ['GET', '/members'], ['GET', '/roles'],
  ['GET', '/mcp-tokens'], ['GET', '/imports'], ['GET', '/imports/imp_seeded'], ['POST', '/imports/imp_seeded/accept'],
  ['DELETE', '/imports/imp_seeded'], ['GET', '/documents'], ['GET', '/documents/doc_seeded1'],
  ['GET', '/documents/doc_seeded1/file'], ['DELETE', '/documents/doc_seeded1'],
  ['PUT', '/documents/doc_seeded1', { record: {} }], ['GET', '/signed-imports'], ['POST', '/signed-imports/begin'],
  ['POST', '/signed-imports/batch', { ids: [] }], ['POST', '/signed-imports/pull', {}],
  ['GET', '/signed-imports/sgi_seeded'], ['POST', '/signed-imports/sgi_seeded/stage', {}],
  ['GET', '/signed-imports/sgi_seeded/file/signed'], ['POST', '/formation-imports/stage', {}],
  ['GET', '/package-shares'], ['POST', '/package-shares', {}], ['GET', '/package-shares/sh_x/log'],
  ['POST', '/package-shares/sh_x/revoke'], ['POST', '/extract', { text: 'x' }], ['PATCH', '', { name: 'Mine now' }],
  ['DELETE', ''], ['POST', '/clear', { ifMatch: 1 }], ['POST', '/versions/1/restore', {}],
  ['POST', '/invites', { email: 'friend@example.test', role: 'viewer' }], ['DELETE', '/invites/inv_x'],
  ['PATCH', `/members/${await userId('member@example.test')}`, { role: 'owner' }],
  ['PATCH', `/members/${await userId('member@example.test')}`, { role: 'viewer' }],
  ['DELETE', `/members/${otherId}`], ['PUT', `/members/${await userId('member@example.test')}/access`, { roleId }],
  ['POST', '/roles', { name: 'Everything', permissions: { documents: ['view'] } }],
  ['PUT', `/roles/${roleId}`, { ...departmentRole, departments: [] }], ['DELETE', `/roles/${roleId}`],
  ['POST', '/roles/preview', { name: 'x', permissions: { people: ['view'] } }],
  ['POST', '/access-invites', { email: 'friend@example.test', roleId }],
];
// routes of the other areas of the app
attempts.push(
  ['GET', '/notices'], ['GET', '/notices/preview?kind=vesting'], ['POST', '/notices/test', { kind: 'vesting' }],
  ['PUT', '/notices/settings', { on: { vesting: true } }], ['POST', '/notices/announcements', { title: 'x' }],
  ['POST', '/notices/announcements/a/publish', {}], ['GET', '/notices/announcements/a/recipients'],
  ['POST', '/notices/schedules', {}], ['DELETE', '/notices/schedules/s'], ['GET', '/notices/runs/r'],
  ['GET', '/word-templates/wt/file'], ['GET', '/api-keys'], ['POST', '/api-keys', { name: 'x' }],
);
const beforeAttempts = JSON.stringify(await stored());
for (const [method, path, body] of attempts) {
  r = await member.call(method, base + path, body);
  check(r.status >= 400 && r.status < 500, `${method} ${path} is refused (${r.status})`);
}
r = await member.call('PUT', base + '/data', { data: await stored(), version: await version() });
check(r.status === 403, 'a whole-record save is refused, even of an unchanged record');
r = await member.call('PUT', base + '/data', { data: { company: { name: 'x' }, ledger: [] } }, { 'if-match': '"1"' });
check(r.status === 403, 'a whole-record save is refused');
const rawUploads = [
  'word-templates/wt/file', 'documents/doc_seeded1/file', 'package-shares/sh_x/file',
  'signed-imports/sgi_x/file/signed',
];
for (const kind of rawUploads) {
  r = await member.call('PUT', base + '/' + kind, new Uint8Array([37, 80, 68, 70, 45]),
    { 'content-type': 'application/octet-stream' });
  check(r.status === 403, `raw upload to ${kind} is refused`);
}
check(JSON.stringify(await stored()) === beforeAttempts, 'none of it changed the company');
check((await store.getCompany(co)).name === 'Acme Test Inc.', 'the company keeps its name');

// the holder portal's admin routes and the signing bridge
for (const [method, path, body] of [
  ['GET', '/admin/status'], ['GET', '/requests'], ['POST', '/publish', { snapshots: [] }],
  ['POST', '/invites', { holderId: 'zed', email: 'member@example.test' }], ['POST', '/revoke', { holderId: 'zed' }],
  ['POST', '/guests', {}], ['GET', '/admin/uploads'], ['GET', '/admin/rooms'], ['POST', '/requests/x/decide', {}],
  ['GET', '/admin/offers'], ['POST', '/admin/offers/notify', { grantIds: ['g-zed'] }],
  ['POST', '/admin/requests/x/confirm', {}], ['POST', '/admin/requests/x/complete', {}],
  ['POST', '/admin/requests/x/reopen', {}], ['POST', '/admin/requests/x/cancel', {}], ['GET', '/admin/tenders/to'],
  ['GET', '/admin/holder-settings'], ['POST', '/admin/holder-settings', { holderId: 'zed', level: 'full' }],
  ['GET', '/admin/holder-beneficiaries'],
]) {
  r = await member.portal(method, path, co, body);
  check(r.status === 401 || r.status === 403, `portal admin ${method} ${path} is refused (${r.status})`);
}
for (const [method, path, body] of [
  ['GET', `/events?companyId=${co}&since=0`], ['GET', `/companies/${co}/envelopes`],
  ['GET', `/companies/${co}/envelopes/env_seeded`], ['GET', `/companies/${co}/envelopes/env_seeded/files/signed`],
  ['GET', '/envelopes/env_seeded'], ['GET', '/envelopes/env_seeded/files/signed'],
  ['POST', '/envelopes', {}], ['POST', '/uploads'], ['POST', '/envelopes/env_seeded/void', {}],
  ['POST', '/envelopes/env_seeded/remind'], ['POST', '/envelopes/env_seeded/embed-link', { signerId: 'a' }],
]) {
  r = await member.sign(method, path, co, body);
  check(r.status === 403 || r.status === 404, `signing ${method} ${path} is refused (${r.status})`);
}
for (const [method, params] of [
  ['tools/list', {}], ['tools/call', { name: 'get_company_summary', arguments: {} }],
  ['tools/call', { name: 'list_ledger', arguments: {} }], ['tools/call', { name: 'export_ocf', arguments: {} }],
]) {
  r = await member.mcp(oldToken, method, params);
  check(r.status === 401, `an assistant token made before the demotion fails: ${method} ${JSON.stringify(params)}`);
}
r = await member.call('POST', base + '/mcp-tokens', { name: 'again', scope: 'read' });
check(r.status === 403, 'no new assistant token');

// ---------- writing past the limit ----------
const change = async (/** @type {any} */ op, /** @type {any} */ args, /** @type {any} */ at = undefined) => (
  member.call('POST', base + '/access/changes', { op, args }, { 'if-match': `"${at ?? await version()}"` })
);
const refusedAs = async (/** @type {number} */ status, /** @type {string} */ label,
  /** @type {string} */ op, /** @type {any} */ args) => {
  const was = await version();
  const res = await change(op, args);
  check(res.status === status && await version() === was, `${label} (${res.status})`);
  return res;
};
const missing = await refusedAs(404, 'editing a person who does not exist', 'person.update',
  { id: 'nobody', name: 'x' });
for (const id of ['zed', 'nil', 'inv', 'old']) {
  const res = await refusedAs(404, `editing ${id}, outside the department`, 'person.update', { id, name: 'Mine' });
  check(res.text === missing.text, `${id} is answered exactly like a record that does not exist`);
}
await refusedAs(403, 'pulling a person into view by their department', 'person.update',
  { id: 'ada', department: 'Sales Department' });
await refusedAs(403, 'changing a cost center', 'person.update', { id: 'ada', costCenter: 'x' });
await refusedAs(403, 'taking over an email address', 'person.update', { id: 'ada', email: 'member@example.test' });
await refusedAs(403, 'adding a person outside the department', 'person.add', { name: 'New', department: 'Sales' });
await refusedAs(403, 'adding a person with no department', 'person.add', { name: 'New' });
await refusedAs(404, 'drafting a grant for someone else', 'draft.create',
  { name: 'x', rows: [{ holderId: 'zed', poolId: 'plan', shares: 1, strike: 1, months: 12 }] });
await refusedAs(404, 'slipping someone else into a draft', 'draft.create', {
  name: 'x', rows: ['ada', 'zed'].map((holderId) => ({ holderId, poolId: 'plan', shares: 1, strike: 1, months: 12 })),
});
for (const id of ['draft-zed', 'draft-mixed', 'nothing']) {
  await refusedAs(404, `approving ${id}`, 'draft.approve', { id });
}
for (const grantId of ['g-zed', 'nothing']) {
  await refusedAs(404, `exercising ${grantId}`, 'exercise.record', { grantId, shares: 1 });
}
await refusedAs(422, 'exercising more than has vested', 'exercise.record', { grantId: 'g-ada', shares: 480 });
await refusedAs(400, 'exercising before the grant', 'exercise.record',
  { grantId: 'g-ada', shares: 1, date: '2020-01-01' });
await refusedAs(400, 'exercising in the future', 'exercise.record',
  { grantId: 'g-ada', shares: 1, date: '2030-01-01' });
await refusedAs(403, 'an operation the role lacks', 'company.update', { address: 'x' });
for (const op of ['data.put', '__proto__', 'constructor', 'toString', '']) {
  await refusedAs(403, `an operation that does not exist: ${op}`, op, {});
}
r = await change('person.update', { id: 'ada', title: 'Lead' }, 1000);
check(r.status === 409, 'a stale version is refused');
r = await member.call('POST', base + '/access/changes', { op: 'person.update', args: { id: 'ada', title: 'L' } });
check(r.status === 428, 'a change must say which version it was made on');

// ---------- what the role may do ----------
const ledgerBefore = (await stored()).ledger;
const labels = (/** @type {any} */ data) => deriveState(data, '9999-12-31').certs
  .map((c) => `${c.id}:${c.label}`).sort().join();
const labelsBefore = labels(await stored());
r = await change('person.update', {
  id: 'ada', title: 'Lead', ledger: [], stakeholders: [], extra: { a: 'b' }, note: 'x',
});
check(r.status === 200, 'editing a person in the department');
let now = await stored();
const ada = now.stakeholders.find((/** @type {any} */ s) => s.id === 'ada');
check(ada.title === 'Lead' && ada.extra.manager === 'canary boss' && ada.note === undefined,
  'only known fields change');
check(now.stakeholders.length === 5 && JSON.stringify(now.ledger) === JSON.stringify(ledgerBefore),
  'the rest of the record is untouched');
r = await change('person.add', { name: 'New Example', department: 'Engineering', id: 'zed', email: 'n@example.test' });
check(r.status === 200 && r.body.id !== 'zed', 'adding a person, with an id of the server\'s choosing');
r = await change('draft.create', {
  name: 'Refresh', status: 'issued',
  rows: [{ holderId: 'ada', poolId: 'plan', shares: 100, strike: 1.5, months: 48, cliffMonths: 12, restricted: {} }],
});
check(r.status === 200, 'drafting a grant');
const draftId = r.body.id;
let draft = (await stored()).drafts.find((/** @type {any} */ s) => s.id === draftId);
check(draft.status === 'draft' && draft.rows[0].restricted === undefined, 'a draft is a draft, whatever was sent');
r = await change('draft.approve', { id: draftId });
draft = (await stored()).drafts.find((/** @type {any} */ s) => s.id === draftId);
check(r.status === 200 && draft.status === 'approved', 'approving it');
// whether a plan has enough left must not be answered: far too many is accepted and stopped at issue
r = await change('draft.create', {
  name: 'Too many', rows: [{ holderId: 'ada', poolId: 'plan', shares: 999999999, strike: 1, months: 48 }],
});
r = await change('draft.approve', { id: r.body.id });
check(r.status === 200, 'approval does not reveal the plan balance to a limited role');
r = await change('exercise.record', { grantId: 'g-ada', shares: 10, by: 'someone@else', type: 'split', id: 'z-stock' });
check(r.status === 200, 'recording an exercise');
now = await stored();
const entry = now.ledger.at(-1);
check(entry.type === 'exercise' && entry.by === 'member@example.test' && entry.id !== 'z-stock'
  && now.ledger.length === ledgerBefore.length + 1, 'the entry is the server\'s, in the member\'s name');
check(labelsBefore.split(',').every((l) => labels(now).includes(l)),
  'certificate numbers already issued do not move');
const log = (await store.listAudit(co, 500)).filter((a) => a.action === 'data.role_change');
check(log.length === 7 && log.every((a) => a.detail.roleId === roleId && a.detail.op), 'every change is audited');
check(!JSON.stringify(store.d.audit).match(/Engineering|canary|New Example|Lead/i), 'and the audit has no company data');

r = await member.call('GET', base + '/access/export.csv');
check(r.status === 200 && r.text.includes('Ada Example'), 'the export has their own people');

// ---------- the sweep: nothing about anyone else came back ----------
await member.call('GET', base + '/access');
await member.call('GET', '/companies');
await member.call('GET', '/me');
const transcript = member.seen.join('\n').toLowerCase();
for (const secret of SECRETS) {
  const at = transcript.indexOf(secret);
  check(at < 0, `"${secret}" never reaches the limited member`
    + (at < 0 ? '' : ': ' + transcript.slice(Math.max(0, at - 200), at + 60)));
}
check(member.seen.length > 100, `the sweep covered ${member.seen.length} answers`);
// the same routes do answer a viewer, and the secrets are there to be found, so the sweep means something
r = await viewer.call('GET', base + '/data');
check(SECRETS.filter((w) => !r.text.toLowerCase().includes(w)).length === 0, 'a viewer reads every secret, as before');
r = await viewer.sign('GET', '/companies/' + co + '/envelopes', co);
check(r.status === 200 && r.text.includes('env_seeded'), 'a viewer lists the envelopes the member could not');
r = await admin.call('POST', base + '/mcp-tokens', { name: 'desk', scope: 'read' });
r = await admin.mcp(r.body.token, 'tools/list', {});
check(r.status === 200, 'an admin\'s assistant token works');

// ---------- preview, edits and removal ----------
r = await owner.call('POST', base + '/roles/preview', departmentRole);
const mine = await member.call('GET', base + '/access');
check(JSON.stringify(r.body.view) === JSON.stringify(mine.body.view), 'the preview is what the member gets');

r = await owner.call('PUT', base + `/roles/${roleId}`, {
  name: 'Names only', departments: ['Engineering'], permissions: { people: ['view'] },
});
r = await member.call('GET', base + '/access');
check(r.body.view.awards === undefined && r.body.view.captable === undefined, 'an edit takes effect at once');
r = await change('person.update', { id: 'ada', title: 'x' });
check(r.status === 403, 'and removes the right to change');
r = await member.call('GET', base + '/access/export.csv');
check(r.status === 403, 'and the export');

// a company-wide role: everything it names, nothing else
const wide = { name: 'Company wide', permissions: { documents: ['view'], team: ['view'], people: ['view'] } };
await owner.call('PUT', base + `/roles/${roleId}`, wide);
r = await member.call('GET', base + '/documents');
check(r.status === 200 && r.body.documents?.length === 1, 'documents, when granted company-wide');
r = await member.call('GET', base + '/access');
check(r.body.view.people.length === 6 && r.body.view.awards === undefined && r.body.view.team.length === 4,
  'all people and the team, but no awards');
r = await member.call('PUT', base + '/documents/doc_seeded1', { record: {} });
check(r.status === 403, 'reading documents does not allow changing them');
r = await member.call('GET', base + '/data');
check(r.status === 403, 'even a wide custom role never gets the whole record');

r = await owner.call('DELETE', base + `/roles/${roleId}`);
check(r.status === 409, 'a role in use cannot be deleted');
r = await admin.call('PATCH', base + `/members/${await userId('member@example.test')}`, { role: 'viewer' });
check(r.status === 403, 'an admin cannot widen a custom role member');
await store.deleteRole(co, roleId);
r = await member.call('GET', base + '/access');
check(r.status === 200 && r.body.view.people === undefined, 'a role that is gone reaches nothing');
r = await member.call('GET', base + '/documents');
check(r.status === 403, 'not even documents');
r = await owner.call('PATCH', base + `/members/${await userId('member@example.test')}`, { role: 'viewer' });
check(r.status === 200 && (await store.getMembership(await userId('member@example.test'), co)).roleId === undefined,
  'the owner moves them back and the role reference goes');
r = await member.call('GET', base + '/data');
check(r.status === 200, 'a viewer reads the company as before');

// ---------- invitations ----------
r = await owner.call('POST', base + '/roles', departmentRole);
const second = r.body.id;
const guest = client('guest');
await signUp(guest, 'guest@example.test');
r = await owner.call('POST', base + '/access-invites', { email: 'guest@example.test', roleId: second });
const token = r.body.link.split('/invite/')[1];
r = await owner.call('DELETE', base + `/roles/${second}`);
check(r.status === 409, 'a role with an invitation out cannot be deleted');
r = await guest.call('POST', '/invites/accept', { token });
check(r.status === 200 && r.body.company.role === 'custom', 'an invited member arrives in the role');
r = await guest.call('GET', base + '/data');
check(r.status === 403, 'and never had the whole record');
r = await guest.call('DELETE', base + `/members/${await userId('guest@example.test')}`);
check(r.status === 200, 'a custom role member can leave');
r = await guest.call('GET', base + '/access');
check(r.status === 404, 'and then sees nothing');

// ---------- Postgres keeps which role a member or invitation holds (statements only; no database here) ----------
/** @type {{ sql: string, args: any[] }[]} */
const sent = [];
const pg = new PgAccountStore({
  query: async (/** @type {string} */ sql, /** @type {any[]} */ args) => {
    sent.push({ sql, args });
    return { rows: [{ role: 'custom', role_id: 'role_1', created_at: new Date(NOW), data: args.at(-1) }] };
  },
});
await pg.putMembership({ userId: 'u', companyId: co, role: 'custom', roleId: 'role_1', createdAt: NOW });
check(sent[0].sql.includes('role_id=EXCLUDED.role_id') && sent[0].args.includes('role_1'), 'a membership keeps it');
check((await pg.getMembership('u', co))?.roleId === 'role_1', 'and reads it back');
await pg.putInvite({ key: 'k', id: 'i', companyId: co, email: 'a@example.test', role: 'custom', roleId: 'role_1' });
check(JSON.parse(sent.at(-1)?.args[5]).roleId === 'role_1', 'an invitation keeps it');

// ---------- the routes added by the other areas: refused to a custom role, and really there ----------
const memberId = await userId('member@example.test');
await owner.call('POST', base + '/roles', { name: 'Again', departments: ['Engineering'],
  permissions: departmentRole.permissions }).then((/** @type {any} */ made) => owner.call('PUT',
  base + `/members/${memberId}/access`, { roleId: made.body.id }));
check((await member.call('GET', base + '/access')).body.view.people?.length > 0, 'the member is limited again');
const accountRoutes = /** @type {[string, string, any?][]} */ ([
  ['GET', '/notices'], ['GET', '/notices/preview?kind=vesting'], ['POST', '/notices/test', {}],
  ['PUT', '/notices/settings', {}], ['POST', '/notices/announcements', {}],
  ['POST', '/notices/announcements/a/publish', {}], ['GET', '/notices/announcements/a/recipients'],
  ['POST', '/notices/schedules', {}], ['DELETE', '/notices/schedules/s'], ['GET', '/notices/runs/r'],
  ['GET', '/word-templates/wt/file'], ['GET', '/api-keys'], ['POST', '/api-keys', {}],
]);
for (const [method, path, body] of accountRoutes) {
  r = await member.call(method, base + path, body);
  check(r.status === 403, `${method} ${path} is forbidden (${r.status})`);
  r = await owner.call(method, base + path, body);
  check(r.status !== 403 && r.body.error?.message !== 'No such route.', `and is a route: ${method} ${path}`);
}
for (const [method, path, body] of /** @type {[string, string, any?][]} */ ([
  ['GET', '/admin/offers'], ['POST', '/admin/offers/notify', {}], ['POST', '/admin/requests/x/confirm', {}],
  ['POST', '/admin/requests/x/complete', {}], ['POST', '/admin/requests/x/reopen', {}],
  ['POST', '/admin/requests/x/cancel', {}], ['GET', '/admin/tenders/to'], ['GET', '/admin/holder-settings'],
  ['POST', '/admin/holder-settings', {}], ['GET', '/admin/holder-beneficiaries'],
])) {
  r = await member.portal(method, path, co, body);
  check(r.status === 401 || r.status === 403, `portal ${method} ${path} is refused (${r.status})`);
  r = await owner.portal(method, path, co, body);
  check(![401, 403].includes(r.status) && r.body.error?.message !== 'No such route.',
    `and is a route: ${method} ${path} (${r.status})`);
}

// ---------- API keys and assistant tokens ----------
const record = ['canary bank account', 'canary pro forma', 'canary expense report', 'canary template',
  'canary word document'];
const everything = Object.fromEntries(['captable', 'people', 'awards', 'exercises', 'fundraising', 'reports',
  'settings'].map((area) => [area, ['view']]));
const apiPaths = ['/company', '/people', '/captable', '/awards', '/transactions', '/reports',
  '/reports/captable-summary', '/reports/offer-acceptance', '/reports/exercise-payments'];
for (const [label, access, hidden] of /** @type {[string, any, string[]][]} */ ([
  ['a department key', { permissions: { captable: ['view'], people: ['view'], awards: ['view'],
    exercises: ['view'], settings: ['view'] }, departments: ['Engineering'] }, SECRETS],
  ['a whole-record key', { permissions: everything }, record],
])) {
  const made = await owner.call('POST', base + '/api-keys', { name: label, ...access });
  check(made.status === 200, `${label} is made`);
  let answered = 0;
  let text = '';
  for (const path of apiPaths) {
    const res = await handleApi(new Request(ORIGIN + '/api/v1' + path, {
      headers: { authorization: 'Bearer ' + made.body.key },
    }), env, { store, now: NOW });
    answered += res.status === 200 ? 1 : 0;
    text += (await res.text()).toLowerCase();
  }
  check(answered >= 4 && text.includes('ada'), `${label} answers (${answered})`);
  const found = hidden.filter((word) => text.includes(word));
  check(!found.length, `${label} never sees ${found.join() || 'what it must not'}`);
}
r = await owner.call('POST', base + '/mcp-tokens', { name: 'desk', scope: 'read' });
const deskToken = r.body.token;
const tools = (await owner.mcp(deskToken, 'tools/list', {})).body.result.tools;
let said = '';
for (const { name } of tools) said += (await owner.mcp(deskToken, 'tools/call', { name, arguments: {} })).text;
check(tools.length > 5 && said.toLowerCase().includes('ada example'), 'the assistant tools answer');
const leaked = record.filter((word) => said.toLowerCase().includes(word));
check(!leaked.length, `no tool gives out ${leaked.join() || 'bank details, templates or reports'}`);
