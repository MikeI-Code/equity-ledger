// @ts-check
// node src/tenderServer.test.js : elections in the holder portal. The server checks the window by its own date, who
// is invited and how many shares they hold; a holder sees only their own answer; only an owner reads them all.
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { holderRoute } from '../server/public-portal.mjs';
import { company, tx, asserter } from './testCompany.js';
import { settlement } from './tender.js';
import { accountClient, ORIGIN } from './testAccounts.js';

const check = asserter();
const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN, DATABASE_URL: '' };
const accounts = new MemoryAccountStore();
const store = new MemoryStore();
const client = accountClient(handleAccount, env, accounts);
const owner = await client.signUp('owner@example.test');
const companyId = (await owner.post('/companies', { name: 'Acme Test Inc.' })).body.company.id;

const offer = {
  id: 'to1', name: '2026 offer', classId: 'common', price: 5, buyer: 'company', opensOn: '2026-11-01',
  closesOn: '2026-11-30', maxShares: 200, perHolderLimit: 0, holderIds: ['ada', 'bo'],
};
const data = company({
  stakeholders: [
    { id: 'ada', name: 'Ada Example', email: 'ada@example.test' },
    { id: 'bo', name: 'Bo Example', email: 'bo@example.test' },
    { id: 'cy', name: 'Cy Example', email: 'cy@example.test' },
  ],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
  ledger: ['ada', 'bo', 'cy'].map((id) => tx(`i_${id}`, 'issue', '2023-01-01', {
    holderId: id,
  classId: 'common', shares: 100, price: 1, by: 'owner@example.test', recorded: new Date().toISOString(),
  })),
});
data.company.name = 'Acme Test Inc.';
/** @type {Record<string, any>} */ (data).tenderOffers = [offer];
const version = (await owner.get(`/companies/${companyId}/data`)).body.version;
const save = await owner.put(`/companies/${companyId}/data`, { data }, { 'if-match': String(version) });
check(save.status === 200, 'the company with an offer saves: ' + JSON.stringify(save.body));

const DURING = Date.parse('2026-11-10T12:00:00Z');
const AFTER = Date.parse('2026-12-02T12:00:00Z');
async function portal(/** @type {string} */ path, /** @type {any} */ options = {}) {
  _resetLimiter();
  const { body, cookie = '', headers = {}, now = DURING, method = body ? 'POST' : 'GET' } = options;
  const req = new Request(ORIGIN + '/api/portal' + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}), cookie, ...headers },
  });
  const deps = /** @type {any} */ ({ store, accounts, now, mail: null, notify: null });
  const res = await handlePortal(req, env, deps);
  const sent = res.headers.get('set-cookie');
  return { status: res.status, body: await res.json(), cookie: sent ? sent.split(';')[0] : '' };
}
const adminHeaders = { 'x-company-id': companyId };
const ownerCookie = owner.cookie;

async function holder(/** @type {string} */ id) {
  const invite = await portal('/invites', {
    body: { holderId: id, email: `${id}@example.test`, name: id }, cookie: ownerCookie, headers: adminHeaders,
  });
  const accepted = await portal('/invite/accept', {
    body: { token: invite.body.token, password: 'a long enough password 1' },
  });
  check(accepted.status === 200, 'invited ' + id + ': ' + JSON.stringify(accepted.body));
  return accepted.cookie;
}
const ada = await holder('ada');
const bo = await holder('bo');
const cy = await holder('cy');

const me = await portal('/me', { cookie: ada });
const seen = me.body.tenders?.[0];
check(seen?.limit === 100 && seen.state === 'open' && seen.buyer === 'Acme Test Inc.' && seen.elected === 0,
  'Ada sees the offer: ' + JSON.stringify(me.body.tenders));
check(!('holderIds' in seen), 'and not who else was invited');
check((await portal('/me', { cookie: cy })).body.tenders.length === 0, 'Cy was not invited and sees none');

const path = '/tenders/to1/election';
check((await portal(path, { cookie: cy, body: { shares: 1 } })).status === 404, 'nor can Cy answer it');
check((await portal(path, { body: { shares: 1 } })).status === 401, 'signing in is required');
for (const shares of [101, -1, 1.5, '5', null]) {
  check((await portal(path, { cookie: ada, body: { shares } })).status === 400, 'refused: ' + shares);
}
check((await portal(path, { cookie: ada, body: { shares: 60 } })).status === 200, 'Ada offers 60');
check((await portal(path, { cookie: ada, body: { shares: 80 } })).status === 200, 'and changes it to 80');
check((await portal(path, { cookie: bo, body: { shares: 100 } })).status === 200, 'Bo offers 100');
check((await portal('/me', { cookie: ada })).body.tenders[0].elected === 80, 'her own answer only');

const list = await portal('/admin/tenders/to1', { cookie: ownerCookie, headers: adminHeaders });
check(list.body.elections.map((/** @type {any} */ e) => `${e.holderId}:${e.shares}`).sort().join() === 'ada:80,bo:100',
  'the owner reads them: ' + JSON.stringify(list.body));
check((await portal('/admin/tenders/to1', { cookie: ada, headers: adminHeaders })).status === 401,
  'a holder cannot');

check((await portal(path, { cookie: ada, body: { shares: 0 } })).status === 200, 'withdrawn');
check((await store.list('elections')).length === 1, 'and the record is gone');
check(accounts.d.audit.some((/** @type {any} */ a) => a.action === 'tender.election'), 'audited');
// after the last day, by the server's date
const later = await portal('/login', { body: { email: 'ada@example.test', password: 'a long enough password 1' },
  now: AFTER });
const late = await portal(path, { cookie: later.cookie, body: { shares: 5 }, now: AFTER });
check(late.status === 409, 'closed by date: ' + JSON.stringify(late));
// the whole way: the elections the owner reads become entries the server accepts
const answers = (await portal('/admin/tenders/to1', { cookie: ownerCookie, headers: adminHeaders })).body.elections;
const stored = (await owner.get(`/companies/${companyId}/data`)).body;
let n = 0;
const made = settlement(stored.data, offer, answers, { today: '2026-12-01', newId: () => `tn${n += 1}` });
const stamp = { by: 'owner@example.test', recorded: new Date().toISOString() };
const settled = { ...stored.data, ledger: [...stored.data.ledger, ...made.entries.map((e) => ({ ...e, ...stamp }))] };
const put = await owner.put(`/companies/${companyId}/data`, { data: settled },
  { 'if-match': String(stored.version) });
check(!made.problem && put.status === 200, 'the settlement saves: ' + made.problem + JSON.stringify(put.body));
check(holderRoute('POST', path) && !holderRoute('GET', '/admin/tenders/to1'), 'the public portal allows only this');
console.log('Tender elections: all checks passed');
