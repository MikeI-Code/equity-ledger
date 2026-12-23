// @ts-check
// node src/submitOnce.test.js : pressing a button twice sends one request, on the holder's page and on the server.
import assert from 'node:assert/strict';
import { submitOnce } from './submitOnce.js';
import { TOKEN } from './testOfferServer.js';
import { requestServer, requestCompany, grantOf } from './testRequestCompany.js';

// the page: a second press while the first is being sent does nothing, and the button comes back afterwards
{
  const button = { disabled: false };
  const form = /** @type {any} */ ({ querySelectorAll: () => [button] });
  let sent = 0;
  let release = () => {};
  const send = () => new Promise((resolve) => {
    sent += 1;
    release = () => resolve(undefined);
  });
  const first = submitOnce(form, send);
  assert.equal(button.disabled, true, 'disabled while it is sent');
  await submitOnce(form, send);
  assert.equal(sent, 1);
  release();
  await first;
  assert.equal(button.disabled, false);
  await assert.rejects(submitOnce(form, async () => { throw new Error('no'); }));
  assert.equal(button.disabled, false, 'and after a failure');
}

// the server: the same signed request sent again is answered with the one already waiting
{
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 100)]));
  const cookie = await t.signIn('ada', 'ada@example.test');
  const choice = { grantId: 'g1', shares: 100 };
  const { quote } = (await t.post('/requests/quote', choice, cookie)).json;
  const body = { ...choice, name: 'Ada Example', termsHash: quote.termsHash };
  const both = await Promise.all([t.post('/requests', body, cookie), t.post('/requests', body, cookie)]);
  assert.deepEqual(both.map((r) => r.status), [200, 200], JSON.stringify(both.map((r) => r.json)));
  assert.equal(both[0].json.request.id, both[1].json.request.id);
  const rows = (await t.call('/requests', { token: TOKEN })).json.requests;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reference, both[1].json.request.reference, 'one payment reference');
}
{
  // a part of the award: without the check both would fit and both would be taken
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  const cookie = await t.signIn('ada', 'ada@example.test');
  const first = await t.ask(cookie, { grantId: 'g1', shares: 100 });
  assert.equal(await t.ask(cookie, { grantId: 'g1', shares: 100 }), first);
  assert.notEqual(await t.ask(cookie, { grantId: 'g1', shares: 50 }), first, 'other units are another request');
  assert.equal((await t.decide(first, { decision: 'declined' })).status, 200);
  assert.notEqual(await t.ask(cookie, { grantId: 'g1', shares: 100 }), first, 'once answered, it can be asked again');
}
{
  // the same on a server without company records
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  t.save(/** @type {any} */ ({ company: { name: 'Acme Test Inc.' } }));
  const cookie = await t.signIn('ada', 'ada@example.test');
  const page = await t.store.get('snapshots', 'ada');
  await t.store.put('snapshots', 'ada', { ...page, snapshot: { holder: { id: 'ada', name: 'Ada Example' },
    awards: [{ id: 'g1', label: 'G1', strike: 1, exercisable: 480, canRequestExercise: true }] } },
  { holderId: 'ada' });
  const body = { grantId: 'g1', shares: 100 };
  const first = await t.post('/requests', body, cookie);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal((await t.post('/requests', body, cookie)).json.request.id, first.json.request.id);
}
console.log('submitOnce: ok');
