// @ts-check
// node src/holderMerge.test.js : one answer to "which holder is this now". A merge, chained merges and undone merges,
// as the portal, tender offers, permissions, beneficiaries, notices and publishing see them.
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { cancelExerciseRequest } from '../api/_lib/portal/service.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { withAliases } from '../api/_lib/notices/deliver.js';
import { keptHolder, sameHolder } from './corrections.js';
import { mergeStakeholders, deriveState } from './model.js';
import { unmerge } from './mergeUndo.js';
import { settlement, sellingLimit } from './tender.js';
import { snapshotsForPublish } from './portal.js';
import { company, tx, asserter } from './testCompany.js';
import { accountClient, ORIGIN } from './testAccounts.js';

const check = asserter();
const set = (/** @type {Set<string>} */ s) => [...s].sort().join();

const merge = (/** @type {string} */ id, /** @type {string} */ fromId, /** @type {string} */ toId) => (
  tx(id, 'holder_merge', '2026-01-01', { fromId, toId, fromName: fromId }));
const undo = (/** @type {string} */ id, /** @type {string} */ targetId) => (
  tx(id, 'correction', '2026-01-02', { targetId, action: 'void', reason: 'not the same person' }));

const chain = { ledger: [merge('m1', 'a', 'b'), merge('m2', 'b', 'c')] };
check(keptHolder(chain, 'a') === 'c' && set(sameHolder(chain, 'a')) === 'a,b,c', 'a chain is followed');
check(set(sameHolder(chain, 'c')) === 'a,b,c', 'and read from the kept end');
const firstUndone = { ledger: [...chain.ledger, undo('v1', 'm1')] };
check(keptHolder(firstUndone, 'a') === 'a' && set(sameHolder(firstUndone, 'c')) === 'b,c', 'first link undone');
const secondUndone = { ledger: [...chain.ledger, undo('v2', 'm2')] };
check(keptHolder(secondUndone, 'a') === 'b' && set(sameHolder(secondUndone, 'c')) === 'c', 'second link undone');
const again = { ledger: [...firstUndone.ledger, merge('m3', 'a', 'd')] };
check(keptHolder(again, 'a') === 'd', 'merged elsewhere after an undo');

// ---------- a company ----------
const offer = {
  id: 'to1', name: '2026 offer', classId: 'common', price: 5, buyer: 'company', opensOn: '2026-11-01',
  closesOn: '2026-11-30', maxShares: 1000, perHolderLimit: 0, holderIds: [],
};
const person = (/** @type {string} */ id, /** @type {string} */ name) => (
  { id, name, email: `${id}@example.test`, type: 'individual', relationship: 'employee' });
const base = company({
  stakeholders: [person('ada', 'Ada Example'), person('bo', 'Bo Example')],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common', reserved: 10000 }],
  ledger: [
    tx('a', 'issue', '2023-01-01', { holderId: 'ada', classId: 'common', shares: 100, price: 1 }),
    tx('b', 'issue', '2023-01-01', { holderId: 'bo', classId: 'common', shares: 400, price: 1 }),
    tx('g1', 'grant', '2023-01-01', {
      holderId: 'ada', label: 'G-1', poolId: 'plan', shares: 480, strike: 1, optionType: 'NSO', vestStart: '2023-01-01',
      months: 48, cliffMonths: 0, every: 1,
    }),
  ],
});
base.tenderOffers = [offer];
base.stakeholders[0].portalInvited = true;

const merged = mergeStakeholders(base, 'bo', 'ada', { by: 'owner@example.test', date: '2026-10-01' });
const mergeEntry = merged.ledger.at(-1);
const unmerged = unmerge(merged, mergeEntry);
const undone = {
  ...unmerged,
  ledger: [...unmerged.ledger, undo('v', mergeEntry.id)],
};

// ---------- tender offers ----------
check(sellingLimit(undone, offer, 'bo', '2026-11-10') === 400, 'after the undo Bo can sell only Bo\'s shares');
check(sellingLimit(undone, offer, 'ada', '2026-11-10') === 100, 'and Ada only Ada\'s');
let n = 0;
const settled = settlement(undone, offer, [{ holderId: 'ada', shares: 100 }],
  { today: '2026-12-01', newId: () => `t${n += 1}` });
check(settled.entries.map((e) => e.certId).join() === 'a', 'Ada\'s election takes Ada\'s certificate');

const naming = { ...offer, holderIds: ['ada', 'bo'] };
const afterMerge = settlement(merged, naming, [{ holderId: 'ada', shares: 50 }],
  { today: '2026-12-01', newId: () => `u${n += 1}` });
check(!afterMerge.problem && afterMerge.entries.length === 1, 'an offer naming a merged holder settles: '
  + afterMerge.problem);
const toAda = settlement(merged, { ...offer, buyer: 'ada', holderIds: [] }, [],
  { today: '2026-12-01', newId: () => `u${n += 1}` });
check(toAda.problem !== 'Choose who is buying.', 'a merged buyer is still a buyer: ' + toAda.problem);

// ---------- publishing ----------
const published = snapshotsForPublish(merged, '2026-11-10');
const adaPage = published.find((p) => p.holderId === 'ada')?.snapshot;
check(adaPage?.holder.id === 'ada' && adaPage.awards.length === 1,
  'the merged account is still published: ' + published.map((p) => p.holderId).join());
check(snapshotsForPublish(merged, '2026-11-10', { holderIds: ['ada'] }).length === 1,
  'publishing by the old id does not fail');

// ---------- notices ----------
const emails = new Map([['ada', 'ada@example.test']]);
const reached = withAliases(merged, emails, new Map([['ada', ['vesting']]]));
check(reached.holders.get('bo') === 'ada@example.test' && reached.optedOut.get('bo')?.includes('vesting'),
  'mail for the kept record reaches the merged account, with its choices');
check(!withAliases(undone, emails, new Map()).holders.has('bo'), 'and not after the undo');

// ---------- the portal ----------
const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN, DATABASE_URL: '' };
const accounts = new MemoryAccountStore();
const store = new MemoryStore();
const client = accountClient(handleAccount, env, accounts);
const owner = await client.signUp('owner@example.test');
const companyId = (await owner.post('/companies', { name: 'Acme Test Inc.' })).body.company.id;
let version = (await owner.get(`/companies/${companyId}/data`)).body.version;
const stamp = (/** @type {any} */ data) => ({
  ...data,
  ledger: data.ledger.map((/** @type {any} */ e) => ({ ...e, by: 'owner@example.test' })),
});
async function save(/** @type {any} */ data) {
  const res = await owner.put(`/companies/${companyId}/data`, { data }, { 'if-match': String(version) });
  check(res.status === 200, 'saved: ' + JSON.stringify(res.body).slice(0, 200));
  version = (await owner.get(`/companies/${companyId}/data`)).body.version;
  return (await owner.get(`/companies/${companyId}/data`)).body.data;
}
const now = () => new Date().toISOString();
const start = stamp(base);
start.ledger = start.ledger.map((/** @type {any} */ e) => ({ ...e, recorded: now() }));
let data = await save(start);

const DURING = Date.parse('2026-11-10T12:00:00Z');
async function portal(/** @type {string} */ path, /** @type {any} */ options = {}) {
  _resetLimiter();
  const { body, cookie = '', headers = {}, method = body ? 'POST' : 'GET' } = options;
  const req = new Request(ORIGIN + '/api/portal' + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}), cookie, ...headers },
  });
  const deps = /** @type {any} */ ({ store, accounts, now: DURING, mail: null, notify: null });
  const res = await handlePortal(req, env, deps);
  const sent = res.headers.get('set-cookie');
  return { status: res.status, body: await res.json(), cookie: sent ? sent.split(';')[0] : '' };
}
const admin = { cookie: owner.cookie, headers: { 'x-company-id': companyId } };
async function holder(/** @type {string} */ id) {
  const invite = await portal('/invites', { ...admin,
    body: { holderId: id, email: `${id}@example.test`, name: id } });
  const accepted = await portal('/invite/accept', {
    body: { token: invite.body.token, password: 'a long enough password 1' },
  });
  return accepted.cookie;
}
const ada = await holder('ada');
const bo = await holder('bo');
const level = (/** @type {string} */ holderId, /** @type {string} */ value) => portal('/admin/holder-settings',
  { ...admin, body: { holderId, level: value } });
await level('ada', 'none');
await portal('/beneficiaries', { cookie: ada,
  body: { beneficiaries: [{ name: 'Cy Example', percent: 100 }] } });
const quote = await portal('/requests/quote', { cookie: ada, body: { grantId: 'g1', shares: 10, kind: 'exercise' } });
const asked = await portal('/requests', { cookie: ada, body: {
  grantId: 'g1', shares: 10, kind: 'exercise', name: 'Ada Example', termsHash: quote.body.quote.termsHash } });
check(asked.status === 200, 'Ada asks to exercise: ' + JSON.stringify(asked.body).slice(0, 200));
await portal('/tenders/to1/election', { cookie: ada, body: { shares: 60 } });

const signed = { envelopeId: 'env1', title: 'Notice', status: 'sent', delivery: 'embedded',
  signers: [{ id: 's1', ref: 'holder-ada', status: 'sent' }] };

// merged: Ada's sign-in reads as the kept record
const joined = mergeStakeholders(data, 'bo', 'ada', { by: 'owner@example.test', date: '2026-10-01' });
data = await save(joined);
let me = (await portal('/me', { cookie: ada })).body;
check(!!me.exercise?.awards.g1, 'merged: Ada still has the award: ' + JSON.stringify(me.exercise?.awards));
check(me.capTableLevel === 'none', 'merged: her restricted level stays: ' + me.capTableLevel);
check(me.requests.length === 1 && me.tenders[0].elected === 60 && me.tenders[0].limit === 500,
  'merged: her request and election are there');
check((await portal('/beneficiaries', { cookie: bo })).body.beneficiaries.length === 1,
  'merged: one person, one list of beneficiaries');
const boSees = (await portal('/me', { cookie: bo })).body;
check(boSees.capTableLevel === 'none' && boSees.requests.length === 1,
  'merged: the kept account is the same person: ' + boSees.capTableLevel);
const approved = await portal(`/requests/${asked.body.request.id}/decide`,
  { ...admin, body: { decision: 'approved' } });
check(approved.status === 200, 'merged: the request can be approved: ' + JSON.stringify(approved.body).slice(0, 200));
await portal('/tenders/to1/election', { cookie: ada, body: { shares: 70 } });
check((await store.list('elections')).length === 1, 'merged: changing an election leaves one answer');

// a page published while merged holds both people's holdings, so it is withheld once the merge is undone
await portal('/publish', { ...admin, body: { snapshots: snapshotsForPublish(data, '2026-11-10', {
  holderIds: ['bo'] }).map((e) => (
  { ...e, snapshot: { ...e.snapshot, signatures: [{ ...signed, signers: [{ id: 's1', mine: true }] }] } })) } });
const openFile = () => portal('/sign/envelopes/env1/files/signed', { cookie: bo });
check((await openFile()).status !== 403, 'merged: the document is hers too');
// the default level set on the kept record holds, and is what the admin is shown
await level('bo', 'own');
check((await portal('/me', { cookie: ada })).body.capTableLevel === 'own', 'merged: the admin restored the default');
const shown = (await portal('/admin/holder-settings', admin)).body.levels;
check(!shown.ada && (shown.bo || 'own') === 'own', 'and is shown it: ' + JSON.stringify(shown));
check(!!(await portal('/me', { cookie: bo })).body.snapshot, 'merged: the page is shown');

const back = unmerge(data, data.ledger.at(-1));
data = await save({ ...back, ledger: [...back.ledger,
  { ...undo('v_portal', data.ledger.at(-1).id), by: 'owner@example.test', recorded: now() }] });
const boNow = (await portal('/me', { cookie: bo })).body;
check(!boNow.exercise.awards.g1 && boNow.requests.length === 0, 'undone: Bo sees nothing of Ada\'s');
check(boNow.tenders[0].limit === 400 && boNow.tenders[0].elected === 0, 'undone: nor her election');
check(boNow.snapshot === null, 'undone: nor the page that included her holdings');
check((await portal('/beneficiaries', { cookie: bo })).body.beneficiaries.length === 0, 'undone: nor beneficiaries');
check((await openFile()).status === 403, 'undone: nor her documents');
check((await portal('/me', { cookie: ada })).body.capTableLevel === 'none', 'undone: her own level returns');
me = (await portal('/me', { cookie: ada })).body;
check(!!me.exercise.awards.g1 && me.tenders[0].elected === 70, 'undone: Ada keeps her own');

// removing the access of a merged person removes every sign-in that person has, and only theirs
data = await save(mergeStakeholders(data, 'bo', 'ada', { by: 'owner@example.test', date: '2026-10-02' }));
const status = (await portal('/admin/status', admin)).body.holders;
check(status.map((/** @type {any} */ h) => h.holderId).join() === 'bo', 'one row for one person');
await portal('/revoke', { ...admin, body: { holderId: 'bo' } });
check((await portal('/me', { cookie: ada })).status === 401 && (await portal('/me', { cookie: bo })).status === 401,
  'revoking the kept record ends the merged sign-in too');
check(deriveState(data, '2026-11-10').grants[0].holderId === 'bo', 'the ledger reads the grant as Bo\'s');

// a request made under the merged record is listed for the person, so they can cancel it too
{
  const rows = new MemoryStore();
  await rows.put('requests', 'xr1', { id: 'xr1', companyId: 'co1', holderId: 'ada', status: 'pending', createdAt: 1 },
    { holderId: 'ada' });
  const person = { holderId: 'bo', holderIds: ['bo', 'ada'], personCompanyId: 'co1' };
  check((await cancelExerciseRequest(rows, person, 'xr1')).status === 'cancelled', 'cancelled under either record');
}
