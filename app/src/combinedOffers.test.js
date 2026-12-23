// @ts-check
// node src/combinedOffers.test.js : the other places the lanes meet. A company template that cannot be filled stops the
// step it belongs to; tender offers and option agreements use the templates; the default email settings send one email
// per answer; a role cannot exercise an unaccepted offer; and reports and exports name the new records.
import { docx, para } from './testDocx.js';
import { asserter, company, tx } from './testCompany.js';
import { grantOf } from './testAdmin.js';
import { TOKEN, COMPANY, offerServer } from './testOfferServer.js';
import { offerEntry } from './offerRows.js';
import { REPORTS, runReport } from './reports.js';
import { SOURCES } from './reportBuilder.js';
import { toOCF } from './ocf.js';
import { parseOCF, ocfToLedger } from './ocfImport.js';
import { applyOperation } from '../api/_lib/accounts/accessOps.js';
import { encryptBytes, loadKeys } from '../api/_lib/accounts/datakey.js';
import { startNotices } from '../api/_lib/notices/job.js';

const assert = asserter();
const version = (/** @type {string} */ id) => ({ id, number: 1, at: '2026-01-01T00:00:00Z', fields: [] });
const template = (/** @type {string} */ id, /** @type {string} */ purpose) => (
  { id: 'wt_' + id, name: id, purpose, versions: [version(id)] }
);

const data = company({
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
  fmvs: [{ id: 'fmv', date: '2026-06-01', value: 4, type: 'appraisal' }],
  ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 2000 }),
    tx('s1', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 300, price: 0.1 }),
    grantOf('g1', 'ada', 480),
    grantOf('n1', 'bo', 480, { awardType: 'NSO', optionType: 'NSO' }),
  ],
});
data.exerciseSettings = { instructions: 'Acme Test Bank', payDays: 10 };
data.tenderOffers = [{
  id: 'to1', name: 'Winter offer', classId: 'common', price: 5, buyer: 'company', opensOn: '2026-12-01',
  closesOn: '2026-12-31', maxShares: 200, perHolderLimit: 250, holderIds: [],
}];
data.wordTemplates = [
  template('tpl_tender', 'tender_notice'), template('tpl_option', 'option_agreement'),
  template('tpl_bad_notice', 'grant_notice'), template('tpl_bad_exercise', 'exercise_agreement'),
];

/** @type {string[]} */
const mails = [];
const notify = /** @type {any} */ ({
  send: async (/** @type {string} */ to, /** @type {string} */ subject) => mails.push(`${to}: ${subject}`),
  links: { app: 'https://app.test', portal: 'https://portal.test' },
  exerciseAsked: () => mails.push('team: asked to exercise'),
  exerciseAnswered: (/** @type {unknown} */ _, /** @type {string} */ email) => mails.push(`${email}: answered`),
});

const server = offerServer(data, { notify });
const { accounts, store, clock } = server;
const env = { DATA_ENCRYPTION_KEY: 'ab'.repeat(32), APP_ORIGIN: 'https://app.test' };
const keys = loadKeys(env);
const word = (/** @type {string} */ id, /** @type {string} */ text) => accounts.insertWordFile({
  id, companyId: COMPANY, size: 1, createdAt: 1,
  file: encryptBytes(keys, COMPANY, Buffer.from(docx(para(text))), `wordtpl:${id}:file`),
});
await word('tpl_tender', 'TENDER {{tender.name}} at {{tender.price}}');
await word('tpl_option', 'OPTION AGREEMENT for {{holder.name}}');
await word('tpl_bad_notice', 'Sent to {{holder.address}}');
await word('tpl_bad_exercise', 'Sent to {{holder.address}}');

const ada = await server.signIn('ada', 'ada@example.test');
const bo = await server.signIn('bo', 'bo@example.test');
const post = (/** @type {string} */ path, /** @type {object} */ body, /** @type {string} */ cookie) => (
  server.call(path, { method: 'POST', cookie, body: /** @type {any} */ (body) }));
const admin = (/** @type {string} */ path, /** @type {object} */ body) => (
  server.call(path, { method: 'POST', token: TOKEN, body: /** @type {any} */ (body) }));
const add = (/** @type {Record<string, any>} */ entry) => {
  data.ledger.push({ ...entry, recorded: new Date(clock.now).toISOString(), by: 'owner@example.test' });
  server.save(data);
};
const me = async (/** @type {string} */ cookie) => (await server.call('/me', { cookie })).json;

// ---------- the tender offer notice ----------
const tender = (await me(ada)).tenders[0];
assert(/TENDER Winter offer at \$5/.test(tender?.documents?.[0]?.html || ''),
  `the company's notice is shown with the tender offer: ${JSON.stringify(tender?.documents)}`);

// ---------- a document that cannot be filled stops the step ----------
add({ id: 'off1', ...offerEntry('owner@example.test', '2026-12-23', { grantId: 'n1', expiresOn: '2027-01-15' }) });
let offer = (await me(bo)).offers[0];
assert(offer.terms.documents.map((/** @type {any} */ d) => d.purpose).join() === 'grant_notice,option_agreement'
  && /OPTION AGREEMENT for Bo/.test(offer.terms.documents[1].html) && offer.terms.documents[0].problem,
`an option offer carries both documents: ${JSON.stringify(offer.terms.documents)}`);
let answer = await post('/offers/n1', { response: 'accept', name: 'Bo', termsHash: offer.termsHash }, bo);
assert(answer.status === 409 && answer.json.error.code === 'document_not_ready', 'it cannot be accepted');
const choice = { grantId: 'g1', shares: 10 };
let quote = (await post('/requests/quote', choice, ada)).json.quote;
const refused = await post('/requests', { ...choice, name: 'Ada', termsHash: quote.termsHash }, ada);
assert(refused.status === 409 && refused.json.error.code === 'document_not_ready',
  `nor can an exercise be requested: ${JSON.stringify(refused.json)}`);

// ---------- the default email settings: one email for each answer ----------
data.wordTemplates = [];
server.save(data);
const notices = startNotices(env, { notify, accounts, portal: store, kickMs: 3600000 });
for (const decision of ['approved', 'declined']) {
  quote = (await post('/requests/quote', choice, ada)).json.quote;
  const made = await post('/requests', { ...choice, name: 'Ada', termsHash: quote.termsHash }, ada);
  await notices.run({ now: clock.now });
  mails.length = 0;
  await admin(`/requests/${made.json.request.id}/decide`, { decision });
  await notices.run({ now: clock.now });
  assert(mails.length === 1 && mails[0].startsWith('ada@example.test'), `${decision}: ${mails.join(' | ')}`);
}
await notices.stop();

// ---------- a role cannot exercise an award that waits for its holder ----------
const role = { name: 'x', permissions: { exercises: ['view', 'change'] }, departments: [], costCenters: [] };
const exercise = () => applyOperation('exercise.record', /** @type {any} */ ({
  data, role, args: { grantId: 'n1', shares: 1 }, email: 'member@example.test', now: clock.now, today: '2026-12-23',
}));
const attempt = () => {
  try {
    return exercise().ids.length ? 'recorded' : '';
  } catch (e) {
    return /** @type {Error} */ (e).message;
  }
};
assert(attempt() === 'Ask an owner or admin about this one.', `refused while offered: ${attempt()}`);
offer = (await me(bo)).offers[0];
answer = await post('/offers/n1', { response: 'accept', name: 'Bo', termsHash: offer.termsHash }, bo);
assert(answer.status === 200, 'accepted once there is no template in the way');
add({ id: 'acc1', type: 'offer', date: '2026-12-23', grantId: 'n1', status: 'accepted' });
assert(attempt() === 'recorded', `allowed once accepted: ${attempt()}`);

// ---------- reports and exports name the new records ----------
add({ id: 'x1', type: 'exercise', date: '2026-12-23', grantId: 'g1', shares: 10,
  payment: { amount: 10, receivedOn: '2026-12-23', reference: 'WIRE-1' } });
add({ id: 'co1', type: 'cash_out', date: '2026-12-23', grantId: 'g1', units: 5, pricePerUnit: 4, amount: 20 });
add({ id: 'buy1', type: 'repurchase', date: '2026-12-23', certId: 's1', shares: 100, price: 5, tenderId: 'to1' });
add({ id: 'ad1', type: 'approval', date: '2026-12-23', grantId: 'g1', ref: 'Consent 1' });
const rows = (/** @type {string} */ id) => runReport(/** @type {any} */ (data),
  /** @type {any} */ (REPORTS.find((r) => r.id === id)), { asOf: '2026-12-31' }).rows;
assert(rows('offer-acceptance').map((/** @type {any} */ r) => r.status).join() === 'Accepted', 'the offers report');
assert(rows('exercise-payments').map((/** @type {any} */ r) => `${r.amount} ${r.reference}`).sort().join()
  === '10 WIRE-1,20 ', `the payments report: ${JSON.stringify(rows('exercise-payments'))}`);
const builder = /** @type {any} */ (SOURCES.find((s) => s.id === 'transactions'))
  .rows(data, '2026-12-31').map((/** @type {any} */ r) => r.event);
assert(builder.length === data.ledger.length && ['Award offer updated', 'Vested units cashed out', 'Grant approved']
  .every((label) => builder.includes(label)), `the report builder lists every entry: ${builder.join()}`);
const ocf = /** @type {any[]} */ (Object.values(toOCF(/** @type {any} */ (data))).flatMap((f) => f.items || []));
const bought = ocf.find((i) => i.id === 'tx_buy1');
assert(bought?.object_type === 'TX_STOCK_REPURCHASE' && bought.quantity === '100' && bought.security_id === 'sec_s1'
  && bought.price.amount === '5', `a tender buyback is exported: ${JSON.stringify(bought)}`);
assert(ocf.some((i) => i.id === 'tx_buy1_bal' && i.quantity === '200'), 'with what the holder keeps');
for (const id of ['x1', 'co1']) assert(ocf.some((i) => i.id === 'tx_' + id), `OCF has ${id}`);

// reading our own file back: the buyback is restored, once
const own = ocfToLedger(parseOCF(toOCF(/** @type {any} */ (data))));
assert(own.draft.entries.filter((/** @type {any} */ e) => e.type === 'repurchase' && e.tenderId === 'to1').length === 1
  && !own.draft.entries.some((/** @type {any} */ e) => e.type === 'issue' && e.shares === 200),
'our own file brings the buyback back');
// a file from elsewhere says nothing about a tender offer: the ledger cannot hold a buyback of vested stock then, so it
// is reported and nothing is doubled
const foreign = /** @type {any} */ (toOCF(/** @type {any} */ (data)));
for (const item of foreign['Transactions.ocf.json'].items) delete item.comments;
const back = ocfToLedger(parseOCF(foreign));
const ofAda = back.draft.entries.filter((/** @type {any} */ e) => e.type === 'issue' && e.holderId === 'ada');
assert(back.report.skipped.some((/** @type {any} */ s) => s.id === 'tx_buy1')
  && ofAda.filter((/** @type {any} */ e) => e.shares === 200).length === 0,
`a skipped buyback takes its balance with it: ${JSON.stringify(ofAda.map((/** @type {any} */ e) => e.shares))}`);
