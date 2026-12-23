// @ts-check
// node src/saveGuard.test.js : the save check has the last word on a holder's request or offer answer, by whichever
// path an entry carrying one reaches the records, and nothing in the portal changes between that check and the save.
import assert from 'node:assert/strict';
import { COMPANY, TOKEN } from './testOfferServer.js';
import { tx } from './testCompany.js';
import { answerEntry } from './offerRows.js';
import { requestServer, requestCompany, grantOf } from './testRequestCompany.js';

/** @typedef {Awaited<ReturnType<typeof requestServer>>} Server */
const ada = (/** @type {Server} */ t) => t.signIn('ada', 'ada@example.test');
const problemsOf = (/** @type {any} */ res) => (res.body.error?.problems || []).map((/** @type {any} */ p) => p.code);
const refusedFor = (/** @type {any} */ res, /** @type {string} */ code, /** @type {string} */ why) => {
  assert.equal(res.status, 422, `${why}: ${JSON.stringify(res.body)}`);
  assert(problemsOf(res).includes(code), `${why}: ${problemsOf(res)}`);
};
const reprice = tx('rp', 'reprice', '2026-12-23', { grantId: 'g1', strike: 0.5, reason: 'x', approvalRef: 'y' });
const split = tx('sp', 'split', '2026-12-23', { classId: 'all', numerator: 2, denominator: 1, rounding: 'down' });
const correct = (/** @type {string} */ id, /** @type {string} */ targetId, /** @type {object} */ entry) => (
  tx(id, 'correction', '2026-12-23', { targetId, action: 'replace', reason: 'Typing mistake', entry }));

/** A request for 100 units, approved, paid and confirmed, whose entry is not saved yet. */
async function confirmed(entries = [grantOf('g1', 'ada', 480)]) {
  const t = await requestServer(requestCompany(entries));
  const cookie = await ada(t);
  const id = await t.ask(cookie, { grantId: 'g1', shares: 100 });
  assert.equal((await t.decide(id, { decision: 'approved' })).status, 200);
  await t.post(`/requests/${id}/payment`, { reference: 'W1' }, cookie);
  const { entry } = (await t.act(id, 'confirm')).json;
  return { t, id, cookie, entry };
}

// XL-3: an entry held from the first confirmation does not save once the signed terms have moved
for (const change of [reprice, split]) {
  const { t, entry } = await confirmed();
  assert.equal((await t.put(change)).status, 200);
  refusedFor(await t.put(entry), 'terms_changed', `held entry after a ${change.type}`);
}
{
  const { t, entry } = await confirmed();
  refusedFor(await t.put(reprice, entry), 'terms_changed', 'the change and the entry in one save');
}
// nor one that says something else than what was signed
for (const change of [{ shares: 200 }, { id: 'tx_other' }, { method: 'net', fmv: 4, withheldShares: 25 }]) {
  const { t, entry } = await confirmed();
  refusedFor(await t.put({ ...entry, ...change }), 'request_mismatch', JSON.stringify(change));
}

// XL-6: a correction cannot bring in a request that was called off, however many corrections deep
{
  const old = tx('tx_old', 'exercise', '2026-12-01', { grantId: 'g1', shares: 100 });
  const { t, id, entry } = await confirmed([grantOf('g1', 'ada', 480), old]);
  await t.act(id, 'reopen');
  await t.act(id, 'reopen');
  assert.equal((await t.act(id, 'cancel')).status, 200);
  refusedFor(await t.put(correct('c1', 'tx_old', entry)), 'request_closed', 'a correction carrying it');
  assert.equal((await t.put(correct('c2', 'tx_old', { ...old, note: 'fine' }))).status, 200);
  refusedFor(await t.put(correct('c3', 'c2', { targetId: 'tx_old', action: 'replace', entry })), 'request_closed',
    'a correction of a correction');
}

// a completed request's entry can be voided or have its date and note put right, but not what was signed
{
  const { t, id, entry } = await confirmed();
  assert.equal((await t.put(entry)).status, 200);
  assert.equal((await t.act(id, 'complete')).status, 200);
  const other = await t.put(correct('c1', entry.id, { ...entry, shares: 10 }));
  refusedFor(other, 'request_mismatch', 'other units');
  const said = JSON.stringify(other.body);
  assert.match(said, /void the entry and record a new one/, 'says what can be done');
  assert.doesNotMatch(said, /or cancel the request/, 'a completed request cannot be cancelled');
  assert.equal((await t.put(correct('c2', entry.id, { ...entry, note: 'Paid by cheque' }))).status, 200);
  assert.equal((await t.put(tx('c3', 'correction', '2026-12-23',
    { targetId: entry.id, action: 'void', reason: 'Entered twice' }))).status, 200);
}

// an imported history is held to the same rule
{
  const { t, id, entry } = await confirmed();
  await t.act(id, 'reopen');
  await t.act(id, 'reopen');
  await t.act(id, 'cancel');
  const full = { ...(await t.saved()).data };
  const res = await t.clearAndImport({ ...full, ledger: [...full.ledger, { ...entry, by: 'x', recorded: 'x' }] });
  refusedFor(res, 'request_closed', 'history import');
}

// and so is an earlier version put back
{
  const { t, id, entry } = await confirmed();
  // a version that the server keeps: the first one here was written straight into the store
  await t.put(tx('more', 'pool', '2026-12-23', { poolId: 'plan', shares: 1 }));
  const before = (await t.saved()).version;
  assert.equal((await t.put(entry)).status, 200);
  const withEntry = (await t.saved()).version;
  assert.equal((await t.restore(before)).status, 200);
  await t.act(id, 'reopen');
  await t.act(id, 'reopen');
  assert.equal((await t.act(id, 'cancel')).status, 200);
  refusedFor(await t.restore(withEntry), 'request_closed', 'restored version');
}

// OPEN-unlabelled: a grant with no label can be approved
{
  const bare = grantOf('g1', 'ada', 480);
  delete bare.label;
  const t = await requestServer(requestCompany([bare]));
  const id = await t.ask(await ada(t), { grantId: 'g1', shares: 100 });
  const decided = await t.decide(id, { decision: 'approved' });
  assert.equal(decided.status, 200, JSON.stringify(decided.json));
}

// an offer answer is recorded as given, about the terms it was given on
async function answered(response = 'accept') {
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 480, { date: '2026-12-01' }),
    tx('o1', 'offer', '2026-12-01', { grantId: 'g1', status: 'offered', expiresOn: '2026-12-31' })]));
  const cookie = await ada(t);
  const { offers } = (await t.call('/me', { cookie })).json;
  const body = { response, name: 'Ada Example', termsHash: offers[0].termsHash };
  assert.equal((await t.post('/offers/g1', body, cookie)).status, 200);
  const [answer] = (await t.call('/admin/offers', { token: TOKEN })).json.answers;
  return { t, cookie, entry: answerEntry('owner@example.test', answer) };
}
{
  const { t, entry } = await answered('decline');
  refusedFor(await t.put({ ...entry, status: 'accepted' }), 'answer_mismatch', 'a refusal recorded as acceptance');
  refusedFor(await t.put({ ...entry, id: 'tx_by_hand' }), 'answer_closed', 'the answer under another id');
  assert.equal((await t.put(entry)).status, 200);
}
{
  const { t, entry } = await answered();
  t.clock.now += 1000;
  assert.equal((await t.put(reprice)).status, 200);
  refusedFor(await t.put(entry), 'terms_changed', 'accepted before a repricing');
}

// OPEN-save-race: what arrives between the save check and the write waits, and then sees the saved records
{
  const { t, id, entry } = await confirmed();
  const write = t.accounts.casData.bind(t.accounts);
  /** @type {Promise<any>[]} */
  const meanwhile = [];
  t.accounts.casData = async (/** @type {any[]} */ ...args) => {
    if (!meanwhile.length) {
      meanwhile.push(t.act(id, 'reopen').then(async (first) => [first, await t.act(id, 'reopen'),
        await t.act(id, 'cancel')]));
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
    return write(...args);
  };
  assert.equal((await t.put(entry)).status, 200);
  await meanwhile[0];
  assert.equal((await t.row(id)).status, 'completed', 'a recorded request is not cancelled');
}

// PG-4: two approvals for the same units, at once: one is given
{
  const t = await requestServer(requestCompany([grantOf('g1', 'ada', 100)]));
  const cookie = await ada(t);
  const first = await t.ask(cookie, { grantId: 'g1', shares: 100 });
  // the same units again, asked for on another server before the first was seen
  const second = 'xr_second';
  await t.store.put('requests', second, { ...await t.row(first), id: second }, { holderId: 'ada' });
  const both = await Promise.all([first, second].map((id) => t.decide(id, { decision: 'approved' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], JSON.stringify(both.map((r) => r.json)));
}
assert(COMPANY);
console.log('saveGuard: ok');

// what was recorded can be got back after the company was cleared, whatever was put right or changed since
{
  const { t, id, entry } = await confirmed();
  assert.equal((await t.put(entry)).status, 200);
  assert.equal((await t.act(id, 'complete')).status, 200);
  assert.equal((await t.put(correct('c1', entry.id, { ...entry, date: '2026-12-22' }))).status, 200);
  const full = { ...(await t.saved()).data };
  const res = await t.clearAndImport(full);
  assert.equal(res.status, 200, `a corrected date, imported again: ${JSON.stringify(res.body)}`);
  const { version } = await t.saved();
  await t.put(tx('more', 'pool', '2026-12-23', { poolId: 'plan', shares: 1 }));
  await t.clear();
  const back = await t.restore(version);
  assert.equal(back.status, 200, `a corrected date, restored: ${JSON.stringify(back.body)}`);
}
{
  const { t, entry } = await answered();
  assert.equal((await t.put(entry)).status, 200);
  await t.call('/admin/offers', { token: TOKEN });
  t.clock.now += 1000;
  assert.equal((await t.put(reprice)).status, 200);
  const { version } = await t.saved();
  await t.put(tx('more', 'pool', '2026-12-23', { poolId: 'plan', shares: 1 }));
  await t.clear();
  const back = await t.restore(version);
  assert.equal(back.status, 200, `a recorded acceptance, then a repricing: ${JSON.stringify(back.body)}`);
}

// a request for the whole award records, paid in cash or out of the shares, and by someone since merged
for (const choice of [{}, { method: 'net' }, { merged: true }]) {
  const { merged, ...how } = /** @type {{ merged?: boolean, method?: string }} */ (choice);
  const option = grantOf('g1', 'ada', 100, { awardType: 'NSO', optionType: 'NSO' });
  const data = requestCompany([option]);
  Object.assign(data.exerciseSettings, { netAllowed: true });
  const t = await requestServer(data);
  const cookie = await ada(t);
  const id = await t.ask(cookie, { grantId: 'g1', shares: 100, ...how });
  assert.equal((await t.decide(id, { decision: 'approved' })).status, 200);
  await t.post(`/requests/${id}/payment`, { reference: 'W1' }, cookie);
  if (merged) {
    const move = { fromId: 'ada', toId: 'bo', fromName: 'Ada Example' };
    const res = await t.put(tx('m', 'holder_merge', '2026-12-23', move));
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  const confirm = await t.act(id, 'confirm');
  assert.equal(confirm.status, 200, `${JSON.stringify(choice)}: ${JSON.stringify(confirm.json)}`);
  const res = await t.put(confirm.json.entry);
  assert.equal(res.status, 200, `the whole award ${JSON.stringify(choice)}: ${JSON.stringify(res.body)}`);
}
console.log('saveGuard: recovery ok');
