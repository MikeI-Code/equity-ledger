// @ts-check
// What a company can rely on after an exercise request or an offer answer: an audit entry for each decision, terms and
// deadlines that are still true, and saves that cannot record what was called off or give away held units.
import assert from 'node:assert/strict';
import { COMPANY, TOKEN } from './testOfferServer.js';
import { tx } from './testCompany.js';
import { requestServer, requestCompany, grantOf } from './testRequestCompany.js';

const DAY = 24 * 3600 * 1000;
const ada = async (/** @type {Awaited<ReturnType<typeof requestServer>>} */ t) => (
  t.signIn('ada', 'ada@example.test'));

// ---------- SEC-5: decisions are audited, and an undone confirmation is kept ----------
{
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  const cookie = await ada(t);
  const actions = async () => (await t.accounts.listAudit(COMPANY, 100))
    .filter((/** @type {any} */ a) => a.action.startsWith('request.')).reverse();
  const id = await t.ask(cookie, { grantId: 'g1', shares: 100 });
  await t.decide(id, { decision: 'approved' });
  await t.decide(id, { decision: 'approved' });
  await t.post(`/requests/${id}/payment`, { reference: 'WIRE-1' }, cookie);
  await t.act(id, 'confirm', { reference: 'BANK-9' });
  await t.act(id, 'confirm');
  await t.act(id, 'reopen');
  await t.act(id, 'reopen', { note: 'Not received' });
  const back = await t.row(id);
  assert.equal(back.undone[0].confirmed.reference, 'BANK-9', 'who confirmed the money is kept');
  assert.equal(back.undone[0].confirmed.by, 'admin token');
  assert.equal(back.undone[1].payment.reference, 'WIRE-1', 'and the report that was set aside');
  await t.act(id, 'cancel');
  const other = await t.ask(cookie, { grantId: 'g1', shares: 10 });
  await t.decide(other, { decision: 'declined' });
  const log = await actions();
  assert.deepEqual(log.map((/** @type {any} */ a) => a.action), ['request.approved', 'request.payment_confirmed',
    'request.confirmation_undone', 'request.confirmation_undone', 'request.cancelled', 'request.declined']);
  assert.deepEqual(log[0].detail, { requestId: id, via: 'admin token' });
  assert(!JSON.stringify(log).includes('BANK-9') && !JSON.stringify(log).includes('WIRE-1'), 'ids only');
  assert.equal((await t.row(other)).decidedBy, 'admin token');
}

// the simpler flow, where the server cannot read the records, is audited too
{
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  t.save(/** @type {any} */ ({ company: { name: 'Acme Test Inc.' } }));
  await t.store.put('requests', 'xr_simple', { id: 'xr_simple', companyId: COMPANY, holderId: 'ada', grantId: 'g1',
    shares: 1, status: 'pending', createdAt: t.clock.now }, { holderId: 'ada' });
  assert.equal((await t.decide('xr_simple', { decision: 'declined' })).status, 200);
  const log = await t.accounts.listAudit(COMPANY, 100);
  assert(log.some((/** @type {any} */ a) => a.action === 'request.declined' && a.detail.requestId === 'xr_simple'));
}

// ---------- XL-3: confirming again checks the signed terms again ----------
/** A request paid for and confirmed, whose entry was never saved. */
async function confirmedUnsaved() {
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  const cookie = await ada(t);
  const id = await t.ask(cookie, { grantId: 'g1', shares: 100 });
  await t.decide(id, { decision: 'approved' });
  await t.post(`/requests/${id}/payment`, { reference: 'W1' }, cookie);
  assert.equal((await t.act(id, 'confirm')).status, 200);
  return { t, id };
}
const split = (/** @type {string} */ date) => tx('sp', 'split', date,
  { classId: 'all', numerator: 2, denominator: 1, rounding: 'down' });
for (const change of [tx('rp', 'reprice', '2026-12-23',
  { grantId: 'g1', strike: 0.5, reason: 'x', approvalRef: 'y' }), split('2026-12-23'), split('2026-06-01')]) {
  const { t, id } = await confirmedUnsaved();
  assert.equal((await t.put(change)).status, 200);
  const again = await t.act(id, 'confirm');
  assert.equal(again.json.error?.code, 'terms_changed', `${change.type} dated ${change.date}`);
}
{
  const { t, id } = await confirmedUnsaved();
  t.clock.now += 3 * DAY;
  assert.equal((await t.put(split('2026-12-26'))).status, 200);
  const again = await t.act(id, 'confirm');
  assert.equal(again.status, 200, 'a split dated after the money arrived replays correctly');
  assert.equal((await t.put(again.json.entry)).status, 200);
}

// ---------- XL-4: nobody is asked to pay after the window has closed ----------
const DEPARTED = (/** @type {string} */ until, date = '2026-12-23') => tx('dep', 'terminate', date,
  { holderId: 'ada', reason: 'resignation', exercisableUntil: until });
/** A request approved with a month to pay. */
async function awaiting() {
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  const cookie = await ada(t);
  const id = await t.ask(cookie, { grantId: 'g1', shares: 100 });
  const approved = await t.decide(id, { decision: 'approved', payBy: '2027-01-22' });
  assert.equal(approved.json.request.payBy, '2027-01-22');
  return { t, id, cookie };
}
{
  const { t, id, cookie } = await awaiting();
  assert.equal((await t.put(DEPARTED('2026-12-30'))).status, 200);
  const me = (await t.call('/me', { cookie })).json;
  assert.equal(me.requests[0].payBy, '2026-12-30', 'the last day to pay follows the window');
  // a departure taken back gives the chosen day back
  assert.equal((await t.put(tx('undo', 'correction', '2026-12-23',
    { targetId: 'dep', action: 'void', reason: 'Recorded by mistake' }))).status, 200);
  assert.equal((await t.call('/me', { cookie })).json.requests[0].payBy, '2027-01-22');
  assert.equal((await t.put({ ...DEPARTED('2026-12-30'), id: 'dep2' })).status, 200);
  t.clock.now += 14 * DAY;
  const late = await t.signIn('ada', 'ada@example.test');
  const report = await t.post(`/requests/${id}/payment`, { reference: 'W1' }, late);
  assert.equal(report.status, 409, 'no payment is taken for shares that cannot be issued');
  const row = await t.row(id);
  assert.equal(row.status, 'cancelled');
  assert.match(row.decisionNote, /window closed/);
}
{
  const { t, id, cookie } = await awaiting();
  await t.post(`/requests/${id}/payment`, { reference: 'W1' }, cookie);
  assert.equal((await t.put(DEPARTED('2026-12-23'))).status, 200);
  t.clock.now += 3 * DAY;
  const listed = (await t.call('/requests', { token: TOKEN })).json.requests;
  assert.equal(listed[0].status, 'payment_reported', 'a payment already reported stays for the admin');
  assert.equal(listed[0].payment.reference, 'W1');
}

console.log('requestRecords: ok');
