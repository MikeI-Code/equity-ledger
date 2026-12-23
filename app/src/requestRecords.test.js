// @ts-check
// What a company can rely on after an exercise request or an offer answer: an audit entry for each decision, terms and
// deadlines that are still true, and saves that cannot record what was called off or give away held units.
import assert from 'node:assert/strict';
import { COMPANY } from './testOfferServer.js';
import { requestServer, requestCompany, grantOf } from './testRequestCompany.js';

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

console.log('requestRecords: ok');
