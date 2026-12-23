// @ts-check
// node src/portalMergedInvite.test.js : two records merged into one person. Inviting the kept record with the email
// of the merged record's account gives a link that works, and never takes over another person's account.
import assert from 'node:assert/strict';
import { TOKEN } from './testOfferServer.js';
import { tx } from './testCompany.js';
import { requestServer, requestCompany, grantOf } from './testRequestCompany.js';

const merge = tx('merge', 'holder_merge', '2026-12-23', { fromId: 'ada', toId: 'bo', fromName: 'Ada Example' });

/** Invites a record and accepts; returns the answer to the acceptance. */
async function join(/** @type {Awaited<ReturnType<typeof requestServer>>} */ t, /** @type {string} */ holderId,
  /** @type {string} */ email) {
  const invite = await t.call('/invites', { method: 'POST', token: TOKEN, body: { holderId, email, name: holderId } });
  assert.equal(invite.status, 200, JSON.stringify(invite.json));
  return t.call('/invite/accept', { method: 'POST', body: { token: invite.json.token, password: 'another-password' } });
}

{
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  const old = await t.signIn('ada', 'ada@example.test');
  assert.equal((await t.put(merge)).status, 200);
  const accepted = await join(t, 'bo', 'ada@example.test');
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const account = await t.store.get('accounts', 'ada@example.test');
  assert.equal(account?.holderId, 'bo', 'the account is now under the kept record');
  assert.equal((await t.call('/me', { cookie: old })).status, 401, 'the old sign-in ended with the new password');
}

// without a merge the two are different people, and the address stays with its owner
{
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  await t.signIn('ada', 'ada@example.test');
  const refused = await join(t, 'bo', 'ada@example.test');
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error.code, 'email_in_use');
}

// an account of another company is never the same person, whatever the ids say
{
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480)]));
  assert.equal((await t.put(merge)).status, 200);
  await t.signIn('ada', 'ada@example.test');
  const account = await t.store.get('accounts', 'ada@example.test');
  await t.store.put('accounts', 'ada@example.test', { ...account, companyId: 'co_other' }, { holderId: 'ada' });
  const refused = await join(t, 'bo', 'ada@example.test');
  assert.equal(refused.status, 409);
}

console.log('portalMergedInvite: ok');
