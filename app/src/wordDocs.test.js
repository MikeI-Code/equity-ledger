// @ts-check
// The values that go into legal documents, for every purpose a template can have.
import assert from 'node:assert/strict';
import { makeDocument, templateForPurpose, inspectTemplate } from './wordDocs.js';
import { recordsFor, fieldsFor, PURPOSES } from './wordFields.js';
import { buildEnvelope } from './esign.js';
import { company, tx } from './testCompany.js';
import { docx, para } from './testDocx.js';

const TODAY = '2026-12-23';
const data = company({
  company: { name: 'Acme Test Inc.', state: 'Delaware',
    signatories: [{ name: 'Cy Example', title: 'President', email: 'cy@example.test' }] },
  stakeholders: [{ id: 'ada', name: 'Ada Example', email: 'ada@example.test', relationship: 'employee' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000 }],
  pools: [{ id: 'plan', name: 'Acme Plan', classId: 'common' }],
  ledger: [tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 10000 }),
    tx('g1', 'grant', '2024-01-01', { label: 'ES-1', holderId: 'ada', poolId: 'plan', awardType: 'NSO',
      optionType: 'NSO', shares: 4800, strike: 0.25, vestStart: '2024-01-01', months: 48, cliffMonths: 12,
      every: 12 }),
    tx('i1', 'issue', '2024-02-01', { holderId: 'ada', classId: 'common', shares: 1000, price: 0.001 })],
});

/** Every field of the purpose but the vesting row and signature marks, one a line. */
const all = (/** @type {string} */ purpose) => docx(fieldsFor(purpose)
  .filter((f) => !/^(vesting|signature)\./.test(f.name)).map((f) => para(`${f.name}={{${f.name}}};`)).join(''));
const make = (/** @type {string} */ purpose, /** @type {string[]} */ names, /** @type {any} */ more = {}) =>
  makeDocument(data, docx(names.map((n) => para(`{{${n}}}`)).join('')), {
    purpose, recordId: recordsFor(data, purpose, TODAY)[0].id, today: TODAY, ...more,
  });

// every field of every purpose is accepted by the check that runs at upload
for (const purpose of Object.keys(PURPOSES)) {
  assert.deepEqual((await inspectTemplate(all(purpose), purpose)).problems, [], purpose);
}

const award = await make('grant_notice', ['holder.name', 'award.number', 'award.shares', 'award.price',
  'award.total_price', 'award.type', 'plan.name', 'company.signer_name']);
assert.deepEqual(award.missing, []);
assert.deepEqual([award.values['award.shares'], award.values['award.total_price'], award.values['company.signer_name']],
  ['4,800', '$1,200.00', 'Cy Example'], JSON.stringify(award.values));

const exercise = (/** @type {any} */ inputs) =>
  make('exercise_agreement', ['exercise.date', 'exercise.shares', 'exercise.total_price'], { inputs });
const good = await exercise({ date: '2026-12-23', shares: '1000' });
assert.deepEqual([good.missing, good.values['exercise.shares'], good.values['exercise.total_price']],
  [[], '1,000', '$250.00']);
for (const shares of ['', '0', '-1', '1.5', '2401', 'all']) { // 2,400 had vested
  assert.deepEqual((await exercise({ date: '2026-12-23', shares })).missing,
    ['exercise.shares', 'exercise.total_price'], shares);
}
assert.deepEqual((await exercise({ date: '23/12/2026', shares: '10' })).missing, ['exercise.date']);
assert.equal((await exercise({})).docx, null, 'nothing is made with a value missing');

const cert = await make('certificate', ['certificate.number', 'certificate.shares', 'certificate.class',
  'certificate.price_per_share', 'certificate.total_paid', 'holder.name']);
assert.deepEqual(cert.missing, []);
assert.deepEqual([cert.values['certificate.shares'], cert.values['certificate.price_per_share'],
  cert.values['certificate.total_paid'], cert.values['certificate.class']], ['1,000', '$0.001', '$1.00', 'Common']);

const plan = await make('plan_document', ['plan.name', 'plan.share_class', 'plan.reserve', 'signature.company']);
assert.deepEqual([plan.missing, plan.holderId, plan.values['plan.reserve']], [[], '', '10,000']);
const request = /** @type {any} */ (
  { docId: 'word-plan_document', recordId: 'wd_1', html: plan.html, title: plan.title, parties: { party: '' } });
const envelope = await buildEnvelope(data, request);
assert.deepEqual(envelope.request.signers.map((s) => s.email), ['cy@example.test'], 'a plan has no holder to sign');

const other = await make('other', ['holder.name', 'holder.relationship', 'today']);
assert.deepEqual([other.missing, other.holderId, other.values.today], [[], 'ada', TODAY]);
assert.deepEqual((await make('other', ['holder.address'])).missing, ['holder.address']);

// a document made again from what it was sent with does not follow later changes to the records
const template = docx(para('{{holder.name}} {{award.shares}}'));
const sent = await makeDocument(data, template, { purpose: 'grant_notice', recordId: 'g1', today: TODAY });
data.stakeholders[0].name = 'Ada Renamed';
const again = await makeDocument(data, template,
  { purpose: 'grant_notice', recordId: 'g1', today: '2027-01-01', frozen: sent });
assert.equal(again.html, sent.html);
assert.equal(again.title, sent.title);

const version = (/** @type {string} */ at) => ({
  id: at, number: 1, fileName: 'a.docx', size: 1, sha256: '', fields: [], at,
});
data.wordTemplates = [
  { id: 'old', name: 'Old', purpose: 'other', versions: [version('2025-01-01')] },
  { id: 'gone', name: 'Gone', purpose: 'other', retired: true, versions: [version('2026-01-01')] },
];
assert.equal(templateForPurpose(data, 'other')?.template.id, 'old', 'a retired template is not offered');
assert.equal(templateForPurpose(data, 'certificate'), null);
console.log('word documents ok');
