// @ts-check
// node src/holderAccess.test.js : cap table levels are applied on the server and at once, beneficiaries are
// encrypted, add up to 100 percent, are audited, and only reach their owner or a signed-in administrator.
// Runs in memory; set HOLDER_TEST_DB to an empty, throwaway database to run it on Postgres as well.
import { readFileSync, readdirSync } from 'node:fs';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { MemoryAccountStore, PgAccountStore } from '../api/_lib/accounts/store.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { checkBeneficiaries } from '../api/_lib/portal/beneficiaries.js';
import { holderRoute } from '../server/public-portal.mjs';
import { holderSnapshot } from './portal.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const O = 'https://portal.test';
const env = {
  PORTAL_ADMIN_TOKEN: 'admin-token-0123456789', PORTAL_URL: O, APP_ORIGIN: 'https://app.test',
  DATA_ENCRYPTION_KEY: 'ab'.repeat(32), SIGNUP: 'on',
};

const data = company({
  stakeholders: [
    { id: 'ada', name: 'Ada Example', email: 'ada@example.test' },
    { id: 'bo', name: 'Bo Sample', email: 'bo@example.test' },
    { id: 'cy', name: 'Cy Placeholder' },
  ],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000 }],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  ledger: [
    tx('r', 'pool', '2024-01-01', { poolId: 'plan', shares: 1000 }),
    tx('a', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 613, price: 0.07 }),
    tx('b', 'issue', '2024-01-01', { holderId: 'bo', classId: 'common', shares: 1299, price: 0.5 }),
    tx('c', 'issue', '2024-01-01', { holderId: 'cy', classId: 'common', shares: 88, price: 0.5 }),
  ],
});

/**
 * @typedef {{ method?: string, body?: object, cookie?: string, headers?: Record<string, string>,
 *   e?: Record<string, string>, acc?: any }} Call
 */

/** @param {any} accounts */
async function setUp(accounts) {
  const store = new MemoryStore();
  _resetLimiter();
  let ip = 0;
  const call = async (/** @type {string} */ path, /** @type {Call} */ options = {}) => {
    const { method = 'GET', body, cookie, headers = {}, e = env, acc = accounts } = options;
    const r = await handlePortal(new Request(O + '/api/portal' + path, {
      method,
      headers: {
        origin: O, 'x-forwarded-for': '10.0.0.' + (ip++ % 200),
        ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers,
      },
      body: body && JSON.stringify(body),
    }), e, /** @type {any} */ ({ store, accounts: acc }));
    const text = await r.text();
    /** @type {any} */
    let json = {};
    try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: r.status, text, json, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const account = async (
    /** @type {string} */ path, /** @type {object} */ body, /** @type {string} */ cookie = '',
  ) => {
    const r = await handleAccount(new Request('https://app.test/api/account' + path, {
      method: 'POST',
      headers: { origin: 'https://app.test', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }), env, { store: accounts });
    return { json: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const email = `owner${Date.now()}${Math.random()}@example.test`.replace('0.', '');
  const owner = await account('/signup', { name: 'Owner', email, password: 'owner-password-1' });
  const made = await account('/companies', { name: 'Acme Test Inc.', data }, owner.cookie);
  const companyId = made.json.company?.id || made.json.id;
  const admin = (/** @type {string} */ path, /** @type {Call} */ o = {}) => call(path, {
    ...o, cookie: owner.cookie, headers: { 'x-company-id': companyId },
  });
  const join = async (
    /** @type {string} */ holderId, /** @type {string} */ mail, /** @type {string} */ name,
  ) => {
    const inv = await admin('/invites', { method: 'POST', body: { holderId, email: mail, name } });
    const done = await call('/invite/accept', {
      method: 'POST', body: { token: inv.json.token, password: 'a-long-password' },
    });
    return done.cookie;
  };
  const snapshot = holderSnapshot(data, 'ada', '2025-06-01');
  await admin('/publish', { method: 'POST', body: { snapshots: [{ holderId: 'ada', snapshot }] } });
  const ada = await join('ada', `ada-${companyId}@example.test`, 'Ada Example');
  const me = () => call('/me', { cookie: ada });
  const setLevel = (/** @type {string} */ level) => admin('/admin/holder-settings', {
    method: 'POST', body: { holderId: 'ada', level },
  });
  return { accounts, companyId, call, admin, join, ada, me, setLevel };
}

/** @param {Awaited<ReturnType<typeof setUp>>} world */
async function levels({ accounts, call, me, setLevel, ada }) {
  // things only someone else's record holds
  const OTHERS = ['Bo Sample', 'Cy Placeholder', 'bo@example.test', '1299', '"bo"', '"cy"'];
  const leaks = (/** @type {string} */ text) => OTHERS.filter((word) => text.includes(word));

  let view = await me();
  assert(view.json.capTableLevel === 'own' && !view.json.capTable, 'the default is own holdings only');
  assert(view.json.snapshot.ownership.pctFullyDiluted > 0, 'own percentages are shown, as before');
  assert(leaks(view.text).length === 0, 'own: nobody else ' + leaks(view.text));

  assert((await setLevel('none')).status === 200, 'an owner sets a level');
  view = await me();
  const ownership = view.json.snapshot.ownership;
  assert(view.json.capTableLevel === 'none' && !view.json.capTable, 'none applies at once, without publishing');
  assert(ownership.shares === 613 && ownership.fullyDiluted === undefined && ownership.pctFullyDiluted === undefined
    && ownership.pctOutstanding === undefined, 'none: own shares but no percentage or total');
  assert(!view.text.includes('"fullyDiluted"') && leaks(view.text).length === 0, 'none: nothing about the company');

  await setLevel('summary');
  view = await me();
  assert(view.json.capTable.fullyDiluted === 3000 && view.json.capTable.classes[0].shares === 2000,
    'summary: totals by class and the pool');
  assert(!view.json.capTable.holders && !/holderId|"cash"|"price"/.test(JSON.stringify(view.json.capTable)),
    'summary: no holders, ids or amounts');
  assert(['Bo Sample', 'Cy Placeholder', '1299'].every((word) => !view.text.includes(word)), 'summary: no names');

  await setLevel('full');
  view = await me();
  const table = view.json.capTable;
  assert(table.holders.length === 3 && table.holders[0].name === 'Bo Sample' && table.holders[0].shares[0] === 1299,
    'full: every holder by name');
  assert(!view.text.includes('bo@example.test') && !/holderId|"cash"|"price"|"bo"/.test(JSON.stringify(table)),
    'full: still no contacts, ids or amounts paid');
  await setLevel('own');
  view = await me();
  assert(!view.json.capTable && leaks(view.text).length === 0, 'lowering the level takes it away at once');

  // a level that cannot be read shows the least
  const broken = Object.create(accounts);
  broken.getCapTableLevel = async () => { throw new Error('down'); };
  view = await call('/me', { cookie: ada, acc: broken });
  assert(view.json.capTableLevel === 'none' && !view.text.includes('"fullyDiluted"'), 'fails closed');

  assert((await setLevel('everything')).status === 400, 'an unknown level is refused');
  assert((await call('/admin/holder-settings', { cookie: ada })).status === 401, 'a holder cannot set levels');
  const token = { authorization: 'Bearer ' + env.PORTAL_ADMIN_TOKEN };
  assert((await call('/admin/holder-beneficiaries', { headers: token })).status === 403,
    'the shared token cannot export beneficiaries');

}

/** @param {Awaited<ReturnType<typeof setUp>>} world */
async function beneficiaries({ accounts, companyId, call, admin, join, ada, me, setLevel }) {
  const save = (/** @type {object[]} */ beneficiaries, cookie = ada) => call('/beneficiaries', {
    method: 'POST', cookie, body: { beneficiaries },
  });
  assert((await call('/beneficiaries')).status === 401, 'sign in first');
  assert((await save([{ name: 'Dee', percent: 60 }])).status === 400, 'shares must add to 100');
  const list = [
    { name: '=HYPERLINK("x")', relationship: 'sibling', percent: 33.33 },
    { name: 'Dee Example', contact: 'dee@example.test', percent: 33.33 },
    { name: 'Eve Example', percent: 33.34 },
  ];
  assert((await save(list)).status === 200, '33.33 + 33.33 + 33.34 is 100');
  const stored = await accounts.getBeneficiaries(companyId, 'ada');
  assert(stored.entries === 3 && !JSON.stringify(stored).includes('Dee'), 'stored encrypted');
  const own = await call('/beneficiaries', { cookie: ada });
  assert(own.json.beneficiaries.length === 3 && own.json.beneficiaries[1].name === 'Dee Example', 'read back');
  assert(!(await me()).text.includes('Dee Example'), 'not part of the page data');

  const csv = await admin('/admin/holder-beneficiaries');
  assert(csv.status === 200 && csv.text.includes('"Dee Example"') && csv.text.includes('"Ada Example"'), 'export');
  assert(csv.text.includes('"\'=HYPERLINK(""x"")"'), 'a formula is exported as text');
  const audit = await accounts.listAudit(companyId, 200);
  const actions = audit.map((/** @type {any} */ a) => a.action);
  for (const action of ['portal.beneficiaries_saved', 'portal.beneficiaries_read', 'portal.beneficiaries_exported',
    'portal.cap_table_level']) assert(actions.includes(action), 'audited: ' + action);
  assert(!JSON.stringify(audit).includes('Dee'), 'the audit holds no beneficiary details');

  // a record moved under another person does not open
  await accounts.putBeneficiaries({ ...stored, holderId: 'bo' });
  const moved = await admin('/admin/holder-beneficiaries');
  assert(moved.status === 500 && !moved.text.includes('Dee'), 'a moved record is refused');
  await accounts.putBeneficiaries({ ...stored, holderId: 'bo', entries: 0 });

  const bo = await join('bo', `bo-${companyId}@example.test`, 'Bo Sample');
  assert((await call('/beneficiaries', { cookie: bo })).status === 500, 'nor does the holder see it');
  await accounts.putBeneficiaries({ ...stored, holderId: 'cy' });
  const guest = await admin('/guests', { method: 'POST', body: { name: 'Counsel', email: `law-${companyId}@x.test` } });
  const guestCookie = (await call('/invite/accept', {
    method: 'POST', body: { token: guest.json.token, password: 'a-long-password' },
  })).cookie;
  assert((await call('/beneficiaries', { cookie: guestCookie })).status === 403, 'not for contributors');

  await setLevel('full');
  await admin('/revoke', { method: 'POST', body: { holderId: 'ada' } });
  assert(await accounts.getCapTableLevel(companyId, 'ada') === null, 'removing access resets the level');
  assert((await accounts.getBeneficiaries(companyId, 'ada')).entries === 3, 'and keeps the beneficiaries');

  // two-step required: nothing before it is set up
  const strict = { ...env, PORTAL_REQUIRE_TWO_STEP: '1' };
  assert((await call('/beneficiaries', { cookie: bo, e: strict })).status === 403, 'two-step comes first');
  const gated = await call('/me', { cookie: bo, e: strict });
  assert(!gated.json.capTable && !gated.json.snapshot, 'no cap table before two-step');
}

/** @param {any} accounts */
async function scenario(accounts) {
  const world = await setUp(accounts);
  await levels(world);
  await beneficiaries(world);
  return world.companyId;
}

assert(holderRoute('GET', '/beneficiaries') && holderRoute('POST', '/beneficiaries'), 'on the public portal');
assert(!holderRoute('GET', '/admin/holder-beneficiaries') && !holderRoute('POST', '/admin/holder-settings'),
  'the administrator routes are not');
assert(checkBeneficiaries([]).length === 0, 'naming nobody is allowed');
const refused = (/** @type {unknown} */ input) => {
  try {
    checkBeneficiaries(input);
    return false;
  } catch {
    return true;
  }
};
for (const [bad, why] of /** @type {[any, string][]} */ ([
  [[{ name: '', percent: 100 }], 'no name'],
  [[{ name: 'A', percent: 0 }, { name: 'B', percent: 100 }], 'zero share'],
  [[{ name: 'A', percent: 99.999 }], 'three decimals'],
  [[{ name: 'A', percent: 100, contact: '123-45-6789' }], 'a Social Security number'],
  [Array.from({ length: 21 }, () => ({ name: 'A', percent: 1 })), 'too many'],
  ['A', 'not a list'],
])) {
  assert(refused(bad), 'refused: ' + why);
}

await scenario(new MemoryAccountStore());

if (process.env.HOLDER_TEST_DB) {
  const pg = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString: process.env.HOLDER_TEST_DB, ssl: false });
  const dir = new URL('../server/migrations/', import.meta.url);
  for (let run = 0; run < 2; run++) { // twice: the migrations must be safe to repeat
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      await pool.query(readFileSync(new URL(f, dir), 'utf8'));
    }
  }
  console.log('on Postgres');
  const accounts = new PgAccountStore(pool);
  const companyId = await scenario(accounts);
  await accounts.deleteCompany(companyId);
  assert((await accounts.listBeneficiaries(companyId)).length === 0, 'deleting a company deletes them');
  await pool.end();
}
