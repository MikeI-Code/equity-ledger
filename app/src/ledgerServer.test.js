// @ts-check
// node src/ledgerServer.test.js : the server enforces the ledger. Direct API calls, as a crafted client would make
// them, cannot alter, delete or back-date saved entries; restore and clear belong to owners; refusals are audited.
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { sampleCompany } from './model.js';

let failed = 0;
const assert = (/** @type {unknown} */ c, /** @type {string} */ m) => {
  if (!c) {
    failed += 1;
    console.error('FAIL', m);
  } else console.log('ok', m);
};
const ORIGIN = 'https://equity.example.test';
const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
const store = new MemoryAccountStore();
const clone = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

function client() {
  let cookie = '';
  /** @type {(method: string, path: string, body?: unknown) => Promise<{status: number, body: any}>} */
  const send = async (method, path, body) => {
    /** @type {Record<string, string>} */
    const headers = method === 'GET' ? {} : { 'content-type': 'application/json', origin: ORIGIN };
    if (cookie) headers.cookie = 'account_session=' + cookie;
    const req = new Request(ORIGIN + '/api/account' + path,
      { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const res = await handleAccount(req, env, { store });
    cookie = res.headers.get('set-cookie')?.match(/^account_session=([^;]*)/)?.[1] ?? cookie;
    return { status: res.status, body: await res.json() };
  };
  return send;
}
const owner = client();
const admin = client();
const viewer = client();
const signUp = (/** @type {ReturnType<typeof client>} */ who, /** @type {string} */ name) => (
  who('POST', '/signup', { name, email: `${name}@example.test`, password: 'password-12345' })
);
await signUp(owner, 'ada');
await signUp(admin, 'bo');
await signUp(viewer, 'vi');

const start = {
  company: { name: 'Acme Test Inc.' },
  stakeholders: [{ id: 'sh1', name: 'Secret Person' }],
  classes: [{ id: 'cs', name: 'Common', kind: 'common', authorized: 1000 }],
  pools: [],
  ledger: [
    { id: 'a', type: 'issue', date: '2024-01-01', holderId: 'sh1', classId: 'cs', shares: 100, price: 1 },
    { id: 'b', type: 'issue', date: '2024-02-01', holderId: 'sh1', classId: 'cs', shares: 200, price: 1 },
  ],
};
/** @typedef {ReturnType<typeof client>} Client */
/** @typedef {(ledger: any[], data: any) => unknown} Change */

let r = await owner('POST', '/companies', { name: 'Acme Test Inc.', data: start });
const co = r.body.company.id;
/** @type {[Client, string, string][]} */
const invited = [[admin, 'bo', 'admin'], [viewer, 'vi', 'viewer']];
for (const [who, name, role] of invited) {
  const invite = await owner('POST', `/companies/${co}/invites`, { email: `${name}@example.test`, role });
  await who('POST', '/invites/accept', { token: invite.body.token });
}

const current = async () => (await owner('GET', `/companies/${co}/data`)).body;
/** @type {(who: Client, data: unknown, version?: number) => ReturnType<Client>} */
const put = async (who, data, version) => who('PUT', `/companies/${co}/data`,
  { data, version: version ?? (await current()).version });
const attempt = async (/** @type {Change} */ change, who = admin) => {
  const data = clone((await current()).data);
  const saved = data.ledger.length;
  const result = change(data.ledger, data);
  // what the app does: new entries carry the name of the person saving, and the time
  const by = `${who === owner ? 'ada' : who === admin ? 'bo' : 'vi'}@example.test`;
  for (const entry of data.ledger.slice(saved)) Object.assign(entry, { by, recorded: new Date().toISOString() });
  return put(who, result === null ? null : data);
};
const codes = (/** @type {{ body: any }} */ res) => (
  (res.body.error?.problems || []).map((/** @type {{ code: string }} */ p) => p.code).join()
);

// ---------- direct API calls that rewrite history ----------
/** @type {[string, Change, string][]} */
const rewrites = [
  ['alter an old entry', (l) => { l[0].shares = 999; }, 'entry_changed'],
  ['back-date an old entry', (l) => { l[1].date = '2020-01-01'; }, 'entry_changed'],
  ['delete an old entry', (l) => { l.shift(); }, 'entry_removed'],
  ['delete the newest entry', (l) => { l.pop(); }, 'entry_removed'],
  ['reorder entries', (l) => { l.reverse(); }, 'entry_moved'],
  ['empty the ledger', (l) => { l.length = 0; }, 'entry_removed'],
  ['save null over the company', () => null, 'entry_removed'],
  ['issue beyond authorized', (l) => { l.push({ ...l[0], id: 'c', shares: 701 }); }, 'over_reserved'],
  ['transfer more than held', (l) => {
    l.push({ id: 'c', type: 'transfer', date: '2025-01-01', certId: 'a', toHolderId: 'sh1', shares: 101 });
  }, 'transfer_over'],
];
for (const [what, change, code] of rewrites) {
  for (const who of [admin, owner]) {
    r = await attempt(change, who);
    assert(r.status === 422 && codes(r).includes(code), `${what}: refused (${code}), got ${r.status} ${codes(r)}`);
  }
}
assert(r.body.error.code === 'ledger_rejected' && r.body.error.message.startsWith('Not saved.'),
  'the answer is readable');
assert(JSON.stringify((await current()).data) === JSON.stringify(start) && (await current()).version === 1,
  'nothing was written');
r = await put(admin, { ...start, company: { name: 'x' } }, 7);
assert(r.status === 409, 'a stale version is a conflict before anything else');

/** @type {any[]} */
let audit = (await owner('GET', `/companies/${co}/audit`)).body.events;
const refusals = audit.filter((e) => e.action === 'data.refused');
assert(refusals.length === 18 && refusals.every((e) => e.detail.codes.length && e.userId), 'refused saves are audited');
assert(!JSON.stringify(refusals).includes('Secret') && !JSON.stringify(refusals).includes('shares'),
  'with codes only, no company data');

// ---------- appending, correcting, viewer ----------
r = await attempt((l) => { l.push({ ...l[0], id: 'c', shares: 10 }); });
assert(r.status === 200 && r.body.version === 2, 'an admin can add entries');
r = await attempt((l) => {
  l.push({ id: 'v', type: 'correction', date: '2025-01-01', targetId: 'a', action: 'void', reason: 'entered twice' });
});
assert(r.status === 200, 'and correct old ones with a new entry');
r = await attempt((l) => { l.push({ ...l[0], id: 'd', shares: 1 }); }, viewer);
assert(r.status === 403, 'a viewer cannot save');
r = await viewer('POST', `/companies/${co}/clear`, { ifMatch: 3 });
assert(r.status === 403, 'a viewer cannot clear');

// ---------- who and when ----------
const forged = { id: 'w', type: 'issue', date: '2024-03-01', holderId: 'sh1', classId: 'cs', shares: 1, price: 1 };
const entry = async (/** @type {object} */ rest) => {
  const data = clone((await current()).data);
  data.ledger.push({ ...forged, ...rest });
  return put(admin, data);
};
r = await entry({ by: 'ada@example.test', recorded: new Date().toISOString() });
assert(r.status === 422 && codes(r) === 'wrong_author', 'an admin cannot record an entry in the name of the owner');
r = await entry({ by: 'bo@example.test', recorded: '2020-01-01T00:00:00Z' });
assert(r.status === 422 && codes(r) === 'wrong_time', 'or backdate when it was recorded');

// ---------- restore and clear are for owners ----------
r = await admin('POST', `/companies/${co}/versions/2/restore`, {});
assert(r.status === 403, 'an admin cannot restore an earlier version');
r = await admin('POST', `/companies/${co}/clear`, { ifMatch: 3 });
assert(r.status === 403, 'an admin cannot clear the company');
r = await admin('PUT', `/companies/${co}/data`, { data: start, version: 3, action: 'data.restored', restore: true });
assert(r.status === 422, 'a normal save cannot pose as a restore');
r = await owner('POST', `/companies/${co}/versions/2/restore`, {});
assert(r.status === 200 && (await current()).data.ledger.length === 3, 'an owner restores');
r = await owner('POST', `/companies/${co}/clear`, { ifMatch: 1 });
assert(r.status === 409, 'clearing needs the current version');
r = await owner('POST', `/companies/${co}/clear`, { ifMatch: 4 });
assert(r.status === 200 && (await current()).data === null, 'an owner clears');
audit = (await owner('GET', `/companies/${co}/audit`)).body.events;
assert(audit.some((e) => e.action === 'data.restored' && e.detail.restored === 2)
  && audit.some((e) => e.action === 'data.cleared'), 'both are audited');

// ---------- an empty ledger is no way round who and when ----------
const history = start.ledger.map((e) => ({ ...e, by: 'someone@example.test', recorded: '2020-01-01T00:00:00Z' }));
const emptied = (await current()).version;
r = await admin('PUT', `/companies/${co}/data`, { data: { ...start, ledger: history }, version: emptied });
assert(r.status === 422 && codes(r) === 'wrong_author,wrong_author', `forged history is refused: ${codes(r)}`);
r = await admin('PUT', `/companies/${co}/data`,
  { data: { ...start, ledger: history }, version: emptied, importHistory: 'yes' });
assert(r.status === 422, 'only an explicit true asks for an import');
r = await viewer('PUT', `/companies/${co}/data`,
  { data: { ...start, ledger: history }, version: emptied, importHistory: true });
assert(r.status === 403, 'a viewer cannot import history');
r = await admin('PUT', `/companies/${co}/data`,
  { data: { ...start, ledger: history }, version: emptied, importHistory: true });
assert(r.status === 200, 'history can be imported into an empty ledger when asked for');
audit = (await owner('GET', `/companies/${co}/audit`)).body.events;
assert(audit.some((e) => e.action === 'data.history_imported' && e.detail.entries === 2 && e.userId),
  'and the import is audited, with the number of entries');
r = await admin('PUT', `/companies/${co}/data`, {
  data: { ...start, ledger: [...history, { ...history[0], id: 'z', shares: 1 }] },
  version: (await current()).version, importHistory: true,
});
assert(r.status === 422 && codes(r) === 'wrong_author', 'the flag does nothing once there are entries');

// ---------- creating a company with imported data ----------
r = await owner('POST', '/companies', { name: 'Sample', data: sampleCompany() });
assert(r.status === 200, 'the sample company imports');
const overIssued = clone(start);
overIssued.classes[0].authorized = 1;
r = await owner('POST', '/companies', { name: 'Old file', data: overIssued });
assert(r.status === 200, 'an old file with faults still imports');
const oldId = r.body.company.id;
r = await owner('PUT', `/companies/${oldId}/data`,
  { data: { ...overIssued, company: { name: 'Old file renamed' } }, version: 1 });
assert(r.status === 200, 'and its owner is not locked out');
const unreadable = { ...start, ledger: [{ id: 'a', type: 'from_the_future', date: '2024-01-01' }] };
r = await owner('POST', '/companies', { name: 'Bad', data: unreadable });
assert(r.status === 422 && codes(r) === 'unknown_type' && r.body.error.message.includes('newer version'),
  'unreadable entries are refused on import');

process.exit(failed ? 1 : 0);
