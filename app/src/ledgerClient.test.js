// @ts-check
// node src/ledgerClient.test.js : the browser side. A refused change stays on screen and is never written; "keep my
// version" adds my entries on top of someone else's; clearing is the owner's operation; a viewer saves nothing.
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { rebase } from './rebase.js';

let failed = 0;
const assert = (/** @type {unknown} */ c, /** @type {string} */ m) => {
  if (!c) {
    failed += 1;
    console.error('FAIL', m);
  } else console.log('ok', m);
};
const ORIGIN = 'https://equity.example.test';
const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
const server = new MemoryAccountStore();
const clone = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

const issue = (/** @type {string} */ id, /** @type {number} */ shares, /** @type {object} */ rest = {}) => (
  // the server only accepts new entries in the saver's name, recorded just now
  { id, type: 'issue', date: '2024-01-01', recorded: new Date().toISOString(), by: 'ada@example.test', holderId: 'sh1',
    classId: 'cs', shares, price: 1, ...rest }
);
const start = {
  company: { name: 'Acme Test Inc.' },
  stakeholders: [{ id: 'sh1', name: 'Ada Example' }],
  classes: [{ id: 'cs', name: 'Common', kind: 'common', authorized: 1000 }],
  pools: [],
  ledger: [issue('a', 100)],
};

// ---------- the merge on its own ----------
const grant = (/** @type {string} */ id, /** @type {string} */ label) => (
  { id, type: 'grant', date: '2024-01-01', holderId: 'sh1', shares: 1, label }
);
const mine = clone(start);
mine.ledger.push(grant('mine', 'ES-1'));
mine.company.name = 'My name';
mine.stakeholders.push({ id: 'sh2', name: 'Bo Example' });
const theirs = clone(start);
theirs.ledger.push(grant('theirs', 'ES-1'));
theirs.stakeholders[0].email = 'ada@example.test';
theirs.classes[0].authorized = 2000;
const both = /** @type {any} */ (rebase(start, mine, theirs));
const ids = (/** @type {{ id: string }[]} */ entries) => entries.map((e) => e.id).join();
assert(ids(both.ledger) === 'a,theirs,mine', 'my entries go on top of theirs');
assert(both.ledger[2].label === 'ES-2', 'a grant number both picked is moved up on the unsaved one');
assert(both.company.name === 'My name' && both.classes[0].authorized === 2000, 'each side keeps what it changed');
assert(both.stakeholders.length === 2 && both.stakeholders[0].email === 'ada@example.test', 'records are merged by id');

// ---------- the store against the real handler ----------
const jar = { cookie: '' };
/** @type {(who: { cookie: string }, url: string, init?: any) => Promise<Response>} */
const call = async (who, url, init = {}) => {
  const headers = { ...init.headers };
  if ((init.method || 'GET') !== 'GET') headers.origin = ORIGIN;
  if (who.cookie) headers.cookie = 'account_session=' + who.cookie;
  const res = await handleAccount(new Request(ORIGIN + url, { ...init, headers }), env, { store: server });
  who.cookie = res.headers.get('set-cookie')?.match(/^account_session=([^;]*)/)?.[1] ?? who.cookie;
  return res;
};
globalThis.fetch = (url, init) => call(jar, String(url), init);
const memory = () => {
  const m = new Map();
  return /** @type {any} */ ({
    getItem: (/** @type {string} */ k) => m.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => m.set(k, String(v)),
    removeItem: (/** @type {string} */ k) => m.delete(k),
  });
};
globalThis.localStorage = memory();
globalThis.sessionStorage = memory();
globalThis.window = /** @type {any} */ ({ addEventListener: () => {} });
const store = await import('./store.js');

await store.initStore();
const email = await store.signUp({ name: 'Ada', email: 'ada@example.test', password: 'password-12345' });
const co = (await store.createCompany('Acme Test Inc.', start)).id;
const saved = async () => (await (await call(jar, `/api/account/companies/${co}/data`)).json());
const change = async (/** @type {(data: any) => unknown} */ fn) => {
  const data = store.loadData(email);
  fn(data);
  store.saveData(email, data);
  await store.flush();
};

await change((d) => d.ledger.push(issue('b', 50)));
assert(store.syncStatus().state === 'saved' && (await saved()).data.ledger.length === 2, 'a new entry saves');

await change((d) => { d.ledger[0].shares = 500; });
assert(store.syncStatus().state === 'refused' && store.syncStatus().message.startsWith('Not saved.'),
  'an edited entry is refused with a message');
assert(store.loadData(email).ledger[0].shares === 500 && (await saved()).data.ledger[0].shares === 100,
  'the work stays on screen and nothing is written');
let blocked = false;
await store.selectCompany(co).catch(() => {
  blocked = true;
});
assert(blocked && store.loadData(email).ledger[0].shares === 500, 'refused work is not silently dropped');
await store.reloadCompany();
assert(store.loadData(email).ledger[0].shares === 100, 'discarding loads the saved version');

await change((d) => d.ledger.push(issue('c', 5000)));
assert(store.syncStatus().state === 'refused' && /authorized/.test(store.syncStatus().message),
  'over-issuing is explained before it is sent');
await change((d) => d.ledger.pop());
assert(store.syncStatus().state === 'saved', 'removing an entry that was never saved is fine');

// someone else saves first
const other = { cookie: '' };
const post = (/** @type {string} */ url, /** @type {object} */ body, method = 'POST', headers = {}) => (
  call(other, '/api/account' + url,
    { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
);
await post('/signup', { name: 'Bo', email: 'bo@example.test', password: 'password-12345' });
const invite = await (await call(jar, `/api/account/companies/${co}/invites`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'bo@example.test', role: 'admin' }),
})).json();
await post('/invites/accept', { token: invite.token });
const now = await saved();
const theirEntry = issue('theirs', 10, { by: 'bo@example.test' });
await post(`/companies/${co}/data`, { data: { ...now.data, ledger: [...now.data.ledger, theirEntry] } },
  'PUT', { 'if-match': String(now.version) });
await change((d) => d.ledger.push(issue('mine', 20)));
assert(store.syncStatus().state === 'conflict', 'a stale save is a conflict');
await store.keepMine();
assert(store.syncStatus().state === 'saved'
  && ids((await saved()).data.ledger) === 'a,b,theirs,mine', 'keeping mine loses nothing of theirs');

await store.clearData(email);
assert((await saved()).data === null && store.loadData(email) === null, 'the owner clears through its own operation');

// a company file loaded over the emptied ledger keeps the names and times it has, once
const old = { ...start, ledger: [{ ...start.ledger[0], by: 'gone@example.test', recorded: '2020-01-01T00:00:00Z' }] };
store.saveData(email, old, { historyImport: true });
await store.flush();
assert(store.syncStatus().state === 'saved' && (await saved()).data.ledger[0].by === 'gone@example.test',
  'a history import is saved when asked for');
await change((d) => d.ledger.push(issue('new', 1, { by: 'gone@example.test' })));
assert(store.syncStatus().state === 'refused', 'and the next save is an ordinary one');
await store.reloadCompany();

// a viewer
const bo = (await server.getUserByEmail('bo@example.test')).id;
await call(jar, `/api/account/companies/${co}/members/${bo}`, {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'viewer' }),
});
jar.cookie = other.cookie;
await store.initStore();
await store.selectCompany(co);
const before = (await saved()).version;
store.saveData(email, start);
assert(store.syncStatus().state === 'readonly' && (await saved()).version === before, 'a viewer saves nothing');

// a first company that could not be created is still unsaved: closing the tab asks, and signing out refuses
/** @type {(() => unknown)[]} */
const held = [];
jar.cookie = '';
globalThis.window = /** @type {any} */ ({
  addEventListener: (/** @type {string} */ type, /** @type {any} */ listener) => {
    if (type === 'beforeunload') held.push(listener);
  },
});
await store.initStore();
jar.cookie = '';
const third = await call(jar, '/api/account/signup', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Cy', email: 'cy@example.test', password: 'password-12345' }),
});
assert(third.status < 300, 'a third account');
await store.signOut({ discard: true });
await store.signUp({ name: 'Di', email: 'di@example.test', password: 'password-12345' });
const reach = globalThis.fetch;
globalThis.fetch = /** @type {any} */ ((/** @type {string} */ url, /** @type {any} */ init) => (
  String(url).endsWith('/companies') && init?.method === 'POST' ? Promise.reject(new TypeError('offline'))
    : reach(url, init)
));
store.saveData('di@example.test', start);
for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
let asked = false;
const closing = /** @type {any} */ (held[0]);
closing?.({ preventDefault: () => { asked = true; } });
assert(store.syncStatus().state === 'offline' && asked, 'a company that was not created holds the tab open');
let refusal = '';
try {
  await store.signOut();
} catch (e) {
  refusal = String(/** @type {any} */ (e).code);
}
assert(refusal === 'unsaved', 'signing out asks first');

process.exit(failed ? 1 : 0);
