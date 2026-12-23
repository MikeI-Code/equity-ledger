// @ts-check
// node src/savedConfirm.test.js : nothing is confirmed, published or sent to a holder until the server has the change.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { tx } from './testCompany.js';
import { adminCompany } from './testAdmin.js';
import { addDays, todayLocal } from './model.js';

const RealFormData = FormData;
const app = await bootApp(null);
// the screen stand-in reads forms; a FormData built empty, as for an upload, is the real one
const ScreenFormData = /** @type {any} */ (globalThis.FormData);
globalThis.FormData = /** @type {any} */ (function AnyFormData(/** @type {unknown} */ form) {
  return form ? new ScreenFormData(form) : new RealFormData();
});
/** @type {'ok' | 'offline' | 'conflict' | 'down' | 'demoted'} */
let mode = 'ok';
let role = 'owner';
let signing = false;
const start = adminCompany();
start.stakeholders = start.stakeholders.map((/** @type {any} */ s) => (
  { ...s, email: `${s.id}@example.test`, portalInvited: true }
));
start.tenderOffers = [{
  id: 'to_1', name: 'Buyback', classId: 'seed', price: 2, buyer: 'company',
  opensOn: '2026-01-01', closesOn: '2026-02-01',
  maxShares: 100, perHolderLimit: 100, holderIds: ['bo'],
}];
start.ledger.push(tx('g2row', 'grant', '2024-01-01', {
  label: 'ES-9', holderId: 'bo', poolId: 'plan', awardType: 'NSO', shares: 24, strike: 1, vestStart: '2024-01-01',
  months: 48, cliffMonths: 12, every: 1,
}));
let stored = /** @type {any} */ (null);
let version = 1;
/** What reached the server, in order. */
const calls = /** @type {{ path: string, body: any }[]} */ ([]);
const sent = (/** @type {string} */ path) => calls.filter((c) => c.path === path);
const reply = (/** @type {number} */ status, /** @type {object} */ body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});
/** What the portal routes answer. */
function portalReply(/** @type {string} */ path, /** @type {any} */ body) {
  const answers = /** @type {Record<string, () => object>} */ ({
    '/api/portal/admin/offers': () => ({ signing, answers: [] }),
    '/api/portal/admin/offers/notify': () => ({ notified: body.grantIds, delivering: true }),
    // the connection drops as soon as the notice is out
    '/api/sign/envelopes': () => {
      mode = 'down';
      return { id: 'env1', status: 'sent', signers: [] };
    },
    '/api/portal/publish': () => ({ published: body.snapshots.length }),
    '/api/portal/admin/tenders/to_1': () => ({ elections: [{ holderId: 'bo', shares: 10 }] }),
    '/api/portal/admin/requests/x1/confirm': () => (
      { entry: { id: 'tx_x1', type: 'exercise', date: todayLocal(), grantId: 'g2row', shares: 1 } }
    ),
    '/api/portal/admin/requests/x1/complete': () => ({}),
  });
  return answers[path] ? reply(200, answers[path]())
    : reply(404, { error: { code: 'not_found', message: 'Not found.' } });
}
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
  const path = url.replace('/api/account', '');
  const method = init.method || 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  if (method !== 'GET') calls.push({ path, body });
  if (path === '/config') return reply(200, { server: true });
  if (path === '/me') return reply(200, { user: { id: 'u1', email: 'ada@example.test' }, twoStep: {} });
  if (path === '/companies') return reply(200, { companies: [{ id: 'co_1', name: 'Acme Test Inc.', role }] });
  if (path === '/companies/co_1/data' && method === 'GET') return reply(200, { role, version, data: stored });
  if (path === '/companies/co_1/data') {
    if (mode === 'offline' || mode === 'down') return reply(500, { error: { code: 'error', message: 'Broken.' } });
    if (mode === 'conflict') return reply(409, { error: { code: 'conflict', message: 'Changed.', version } });
    if (mode === 'demoted') {
      role = 'viewer';
      return reply(403, { error: { code: 'forbidden', message: 'You have view-only access.' } });
    }
    stored = body.data;
    version += 1;
    return reply(200, { version });
  }
  return portalReply(path, body);
});
stored = start;
// by address, so that the type checker does not follow this into the unchecked modules
const store = await import(new URL('./store.js', import.meta.url).href);
await store.initStore();
const wait = async () => {
  for (let i = 0; i < 60; i += 1) await new Promise((r) => setImmediate(r));
};
const open = async (/** @type {string} */ page) => {
  app.show('#/' + page);
  await wait();
  return app.show('#/' + page);
};
/** Messages shown since the last call. */
let seen = 0;
const said = () => {
  const all = app.toasts();
  const fresh = all.slice(seen).join(' | ');
  seen = all.length;
  return fresh;
};
const fresh = async (/** @type {typeof mode} */ next) => {
  mode = 'ok';
  role = 'owner';
  await store.reloadCompany();
  calls.length = 0;
  said();
  mode = next;
};
const tasks = () => store.loadData('ada@example.test').tasks || [];
const remind = async () => {
  await open('compliance');
  await app.submit({ form: 'task-add' }, { title: 'File the report', date: '2027-01-15' });
  await wait();
  return said();
};

// ---------- a confirmation is for a saved change ----------
for (const [next, words] of /** @type {const} */ ([
  ['offline', /Not saved yet/], ['conflict', /Not saved yet/], ['demoted', /Not saved\. You have view-only access/],
])) {
  await fresh(next);
  const shown = await remind();
  assert.doesNotMatch(shown, /Reminder added/, `${next}: nothing is confirmed`);
  assert.match(shown, words, `${next}: says so`);
}
assert.equal(tasks().length, 0, 'a change turned away for good is not left on screen looking recorded');
assert.equal(store.canWrite(), false, 'and the company is now read only');
await fresh('ok');
assert.match(await remind(), /Reminder added/);
assert.equal(stored.tasks.length, 1);

// ---------- holders hear of nothing that is not saved ----------
const offer = async (grantId = 'g1') => {
  await open('offers');
  calls.length = 0;
  await app.submit({ form: 'offer-new' }, { grantId, expiresOn: addDays(todayLocal(), 8) });
  await wait();
  return said();
};
const toHolders = () => calls.filter((c) => /publish|notify|\/api\/sign/.test(c.path)).map((c) => c.path);
for (const next of /** @type {const} */ (['down', 'conflict'])) {
  await fresh(next);
  const shown = await offer();
  assert.deepEqual(toHolders(), [], `${next}: an offer that is not saved is not published or announced`);
  assert.doesNotMatch(shown, /Offered\./);
  const told = next === 'conflict' ? app.app.innerHTML : shown;
  assert.match(told, /Nothing was sent to holders/, `${next}: says what did not happen`);
}
await fresh('ok');
assert.match(await offer(), /Offered\./);
assert.deepEqual(toHolders(), ['/api/portal/publish', '/api/portal/admin/offers/notify']);

// a notice that went out is never reported as unsent, which would invite a second one
{
  const kept = structuredClone(stored);
  signing = true;
  await fresh('ok');
  await open('offers');
  await app.click({ act: 'offers-refresh' });
  await wait();
  const shown = await offer('g2row');
  assert.deepEqual(toHolders(), ['/api/sign/envelopes'], 'the notice is out; the rest waits for the save');
  assert.match(shown, /notice was sent, but that is not recorded yet\. Not saved yet.*Do not send it again/s);
  assert.doesNotMatch(shown, /Nothing was sent/);
  signing = false;
  stored = kept;
}

// every way of publishing or sending goes through the same check
const portal = await import(new URL('./portalAdmin.js', import.meta.url).href);
const signatures = await import(new URL('./signing.js', import.meta.url).href);
await fresh('down');
await remind();
const unsaved = store.loadData('ada@example.test');
calls.length = 0;
await assert.rejects(portal.publishSnapshots(unsaved), /not saved/);
await assert.rejects(portal.inviteHolder(unsaved, 'bo'), /not saved/);
await assert.rejects(signatures.sendForSignature(unsaved, { kind: 'grant', docId: 'g1', html: '<p>x</p>' }), /not saved/);
await assert.rejects(signatures.sendUploadedPdf(unsaved, {
  bytes: new Uint8Array(1), request: { title: 'x', metadata: {} }, idempotencyKey: 'k',
}), /not saved/);
assert.deepEqual(toHolders(), []);
assert.deepEqual(sent('/api/portal/invites'), []);

// ---------- a payment is not marked done before the entry is saved ----------
const flow = await import(new URL('./exerciseFlow.js', import.meta.url).href);
const record = async () => {
  const data = store.loadData('ada@example.test');
  return flow.recordRequest(/** @type {any} */ ({
    get data() {
      return data;
    },
    user: { email: 'ada@example.test' }, flush: store.flush, syncStatus: store.syncStatus,
    save: () => store.saveData('ada@example.test', data),
  }), 'x1', { receivedOn: todayLocal() });
};
await fresh('down');
assert.match((await record()).join(' '), /Not saved yet.*not marked completed/s);
assert.deepEqual(sent('/api/portal/admin/requests/x1/complete'), []);
await fresh('ok');
assert.deepEqual(await record(), []);
assert.equal(sent('/api/portal/admin/requests/x1/complete').length, 1);

// ---------- a tender settlement reaches the holders' pages ----------
const settle = async () => {
  await open('tenders');
  await app.click({ act: 'tender-preview', id: 'to_1' });
  await wait();
  calls.length = 0;
  await app.click({ act: 'tender-settle', id: 'to_1' });
  await wait();
};
await fresh('down');
await settle();
assert.deepEqual(sent('/api/portal/publish'), [], 'not while it is unsaved');
await fresh('ok');
await settle();
assert.ok(stored.ledger.some((/** @type {any} */ e) => e.tenderId === 'to_1'), 'the settlement is saved');
assert.deepEqual(sent('/api/portal/publish').flatMap((c) => c.body.snapshots.map((/** @type {any} */ s) => s.holderId)),
  ['bo'], 'and the seller is published');
console.log('pass  confirmed saves');
process.exit(0);
