// @ts-check
// node src/outbox.test.js : a server that stops right after a change was written still tells of it, on the next try or
// at the next notices check, and only once.
import assert from 'node:assert/strict';
import { createNotifier } from '../api/_lib/notify.js';
import { startNotices } from '../api/_lib/notices/job.js';
import { noticeStore } from '../api/_lib/notices/store.js';
import { BASE_ENV, COMPANY, TOKEN } from './testOfferServer.js';
import { tx } from './testCompany.js';
import { requestServer, requestCompany, grantOf } from './testRequestCompany.js';

/** @typedef {Awaited<ReturnType<typeof requestServer>>} Server */
const env = { ...BASE_ENV, APP_ORIGIN: 'https://app.test', DATABASE_URL: '' };

/** A server with its notices running, and the mail they send. */
async function world(/** @type {any[]} */ entries) {
  const t = await requestServer(requestCompany(entries));
  /** @type {{ to: string, subject: string }[]} */
  const sent = [];
  const notify = createNotifier(env, /** @type {any} */ ({ send: async (/** @type {any} */ m) => sent.push(m) }));
  await noticeStore(t.accounts).put(COMPANY, 'settings', 'company', { on: { exercise: true, team: true } });
  const cookie = await t.signIn('ada', 'ada@example.test');
  const notices = startNotices(env, { notify, accounts: t.accounts, portal: t.store, kickMs: 60000 });
  const mail = async (/** @type {RegExp} */ subject) => {
    await notices.run({ now: t.clock.now });
    await notify?.flush();
    return sent.filter((m) => subject.test(m.subject)).length;
  };
  return { t, cookie, notices, mail };
}

/** The next write of a matching row happens, and then the process is gone before anything else. */
function stopAfter(/** @type {Server} */ t, /** @type {'replaceIf' | 'putIfAbsent'} */ method,
  /** @type {(row: any) => boolean} */ when) {
  const store = /** @type {any} */ (t.store);
  const real = store[method].bind(store);
  store[method] = async (/** @type {any[]} */ ...args) => {
    const row = method === 'replaceIf' ? args[3] : args[2];
    const out = await real(...args);
    if (!when(row)) return out;
    store[method] = real;
    throw new Error('the server stopped');
  };
}

for (const retry of [true, false]) {
  const how = retry ? 'approved again' : 'left alone';
  const { t, cookie, notices, mail } = await world([grantOf('g1', 'ada', 480)]);
  const id = await t.ask(cookie, { grantId: 'g1', shares: 100 });
  stopAfter(t, 'replaceIf', (row) => row.status === 'awaiting_payment');
  assert.equal((await t.decide(id, { decision: 'approved' })).status, 500);
  if (retry) {
    t.clock.now += 86400000;
    assert.equal((await t.decide(id, { decision: 'approved' })).status, 200);
  }
  assert.equal(await mail(/payment due/), 1, how);
  assert.equal(await mail(/payment due/), 1, `${how}: once`);
  assert(!(await t.row(id)).outbox, `${how}: taken off the row`);
  await notices.stop();
}

// an offer answer: the retry is refused as already answered, and the company is told all the same
for (const retry of [true, false]) {
  const { t, cookie, notices, mail } = await world([grantOf('g1', 'ada', 480, { date: '2026-12-01' }),
    tx('o1', 'offer', '2026-12-01', { grantId: 'g1', status: 'offered', expiresOn: '2026-12-31' })]);
  const { offers } = (await t.call('/me', { cookie })).json;
  const body = { response: 'accept', name: 'Ada Example', termsHash: offers[0].termsHash };
  stopAfter(t, 'putIfAbsent', (row) => row.kind === 'offer');
  assert.equal((await t.post('/offers/g1', body, cookie)).status, 500);
  if (retry) assert.equal((await t.post('/offers/g1', body, cookie)).status, 409);
  assert.equal(await mail(/accepted an award offer/), 1, retry ? 'answered again' : 'left alone');
  const listed = (await t.call('/admin/offers', { token: TOKEN })).json.answers;
  assert(listed.length === 1 && !listed[0].outbox, 'the admin list carries no notices');
  await notices.stop();
}
console.log('outbox: ok');
