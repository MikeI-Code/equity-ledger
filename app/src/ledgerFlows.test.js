// @ts-check
// node src/ledgerFlows.test.js : what the app's bigger flows write is accepted by the save check: an OCF import, both
// as a new company and merged into one, and closing a priced round.
import { checkSave } from './ledgerCheck.js';
import { ocfToLedger, draftData } from './ocfImport.js';
import { toOCF } from './ocf.js';
import { applyDraftToData } from './pendingImport.js';
import { approveRequest } from './portalAdmin.js';
import {
  sampleCompany, emptyCompany, normalizeData, modelRound, proRataRights, deriveState, todayLocal, uid,
} from './model.js';

let failed = 0;
const assert = (/** @type {unknown} */ c, /** @type {string} */ m) => {
  if (!c) {
    failed += 1;
    console.error('FAIL', m);
  } else console.log('ok', m);
};
const accepted = (/** @type {any} */ before, /** @type {any} */ after, /** @type {string} */ name) => {
  const got = checkSave(before, after);
  assert(!got.length, `${name} ${got.map((p) => p.message).join(' ')}`);
};

// ---------- OCF ----------
/** @type {any} */
const sample = normalizeData(sampleCompany());
const file = toOCF(sample);
/** @type {any} */
const empty = normalizeData(emptyCompany('Acme Test Inc.'));
const report = { mapped: 1, warnings: [], skipped: [], reconciliation: { mismatches: 0 } };
const meta = { files: [], report };
const fresh = ocfToLedger(file).draft;
assert(fresh.entries.length > 5, 'the export reads back');
accepted(null, draftData(fresh, structuredClone(empty)), 'an OCF import as a new company is accepted');
const onto = structuredClone(empty);
applyDraftToData(onto, fresh, meta, { by: 'owner@example.test' });
accepted(empty, onto, 'an OCF import into an empty company is accepted');

const after = structuredClone(sample);
applyDraftToData(after, ocfToLedger(file, { existing: sample }).draft, meta, { by: 'owner@example.test' });
assert(after.ledger.length > sample.ledger.length, 'the merge added entries');
accepted(sample, after, 'an OCF merge into a company with records is accepted');

// ---------- closing a round, as scenarioPages.js writes it ----------
for (const proRataTake of [false, true]) {
  const data = structuredClone(sample);
  const state = deriveState(data);
  const round = modelRound(data, state, { preMoney: 2e7, investment: 5e6, targetPoolPct: 0.1, includeSafes: true });
  const cls = {
    id: 'cls_round', name: 'Series A Preferred', kind: 'preferred', issuePrice: round.price,
    authorized: round.newShares + round.safes.reduce((a, s) => a + s.shares, 0),
  };
  data.classes.push(cls);
  data.stakeholders.push({ id: 'sh_lead', name: 'New Lead Example', type: 'entity', relationship: 'investor' });
  const date = todayLocal();
  const add = (/** @type {object} */ entry) => data.ledger.push({ id: uid('tx'), date, ...entry });
  if (round.poolAdd > 0) add({ type: 'pool', poolId: data.pools[0].id, shares: round.poolAdd });
  for (const s of round.safes.filter((x) => x.shares > 0)) {
    add({ type: 'issue', holderId: s.safe.holderId, classId: cls.id, shares: s.shares, price: s.price });
    add({ type: 'safe_convert', safeId: s.safe.id, shares: s.shares });
  }
  const rights = proRataRights(data, state, round);
  const take = proRataTake && rights.rows.length;
  for (const x of take ? rights.rows.filter((r) => r.maxShares > 0) : []) {
    add({ type: 'issue', holderId: x.holderId, classId: cls.id, shares: x.maxShares, price: round.price });
  }
  add({ type: 'issue', holderId: 'sh_lead', classId: cls.id, shares: take ? rights.leadShares : round.newShares });
  accepted(sample, data, `closing a round${proRataTake ? ' with pro-rata' : ''} is accepted`);
}

// ---------- a portal approval while the app reloads its copy ----------
{
  let live = structuredClone(sample);
  // the award exists: the sample company has exercisable options
  const award = /** @type {any} */ (deriveState(live).grants.find((g) => g.exercisable > 0));
  globalThis.fetch = async () => {
    live = structuredClone(live); // a re-render read the data again while the server was answering
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const count = live.ledger.length;
  await approveRequest(live, { id: 'q', grantId: award.id, shares: 1 }, { current: () => live });
  assert(live.ledger.length === count + 1, 'the exercise is written to the copy the app is using now');
}

process.exit(failed ? 1 : 0);
