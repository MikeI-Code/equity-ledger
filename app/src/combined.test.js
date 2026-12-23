// @ts-check
// node src/combined.test.js : the parts of the app working together. Each step of an exercise, a cash-out and an offer
// sends one email to the people concerned and no more; and the Word templates a company marked for a purpose are what
// holders read and sign. No network, no database: email is a fake.
import { docx, para } from './testDocx.js';
import { asserter, company, tx } from './testCompany.js';
import { grantOf } from './testAdmin.js';
import { TOKEN, COMPANY, offerServer } from './testOfferServer.js';
import { offerEntry } from './offerRows.js';
import { checkSave } from './ledgerCheck.js';
import { buildEnvelope } from './esign.js';
import { toOCF } from './ocf.js';
import { encryptBytes, loadKeys } from '../api/_lib/accounts/datakey.js';
import { noticeStore } from '../api/_lib/notices/store.js';
import { startNotices } from '../api/_lib/notices/job.js';

const assert = asserter();
const version = (/** @type {string} */ id) => ({ id, number: 1, at: '2026-01-01T00:00:00Z', fields: [] });
const template = (/** @type {string} */ id, /** @type {string} */ purpose, /** @type {string} */ name) => (
  { id: 'wt_' + id, name, purpose, versions: [version(id)] }
);

const data = company({
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
  fmvs: [{ id: 'fmv', date: '2026-06-01', value: 4, type: 'appraisal' }],
  ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 2000 }),
    grantOf('g1', 'ada', 480),
    grantOf('n1', 'bo', 480, { awardType: 'NSO', optionType: 'NSO' }),
  ],
});
data.company.currency = 'GBP';
data.exerciseSettings = {
  instructions: 'Acme Test Bank', payDays: 10,
  cashOut: { opensOn: '2026-12-01', closesOn: '2026-12-31', pricePerShare: 5, types: ['ISO'], inServiceOnly: true },
};
data.wordTemplates = [
  template('tpl_exercise', 'exercise_agreement', 'Our exercise agreement'),
  template('tpl_notice', 'grant_notice', 'Our grant notice'),
];

/** @type {string[]} */
const mails = [];
const take = () => mails.splice(0).sort().join(' | ');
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
await word('tpl_exercise', 'EXERCISE DEED {{holder.name}} buys {{exercise.shares}} for {{exercise.total_price}}');
await word('tpl_notice', 'OUR NOTICE to {{holder.name}} of {{award.shares}} at {{award.price}}');
accounts.d.users.u1 = { id: 'u1', email: 'owner@example.test' };
await accounts.putMembership({ userId: 'u1', companyId: COMPANY, role: 'owner', createdAt: 1 });

const switchOn = (/** @type {Record<string, boolean>} */ on) => noticeStore(accounts)
  .put(COMPANY, 'settings', 'company', { on, since: {} });
await switchOn({ offer: true, exercise: true, cashout: true, team: true, exercise_answer: true, exercise_asked: true });
const notices = startNotices(env, { notify, accounts, portal: store, kickMs: 3600000 });
/** Sends what is queued, twice: the second run must find nothing left. */
const deliver = async () => {
  await notices.run({ now: clock.now });
  const first = take();
  await notices.run({ now: clock.now });
  assert(take() === '', 'nothing is sent a second time');
  return first;
};

const ada = await server.signIn('ada', 'ada@example.test');
const bo = await server.signIn('bo', 'bo@example.test');
const post = (/** @type {string} */ path, /** @type {object} */ body, /** @type {string} */ cookie) => (
  server.call(path, { method: 'POST', cookie, body: /** @type {any} */ (body) }));
const admin = (/** @type {string} */ path, /** @type {object} */ body = {}) => (
  server.call(path, { method: 'POST', token: TOKEN, body: /** @type {any} */ (body) }));
const record = (/** @type {Record<string, any>} */ entry) => {
  const next = structuredClone(data);
  next.ledger.push({ ...entry, recorded: new Date(clock.now).toISOString(), by: 'owner@example.test' });
  const problems = checkSave(data, next);
  data.ledger = next.ledger;
  server.save(data);
  return problems;
};
const ask = async (/** @type {string} */ cookie, /** @type {Record<string, any>} */ choice) => {
  const { quote } = (await post('/requests/quote', choice, cookie)).json;
  const sent = await post('/requests', { ...choice, name: 'Signed Name', termsHash: quote.termsHash }, cookie);
  return { quote, request: sent.json.request };
};

// ---------- exercise ----------
const exercise = await ask(ada, { grantId: 'g1', shares: 100 });
const deed = exercise.quote.terms.agreement;
assert(deed.title.startsWith('Exercise agreement') && /EXERCISE DEED \S.* buys 100 for £100\.00/.test(deed.html),
  `the company's agreement is read before signing, in its currency: ${deed.html || deed.problem}`);
assert(exercise.request.signed.terms.agreement.html === deed.html, 'and kept with the signature');
const { id } = exercise.request;
assert(await deliver() === 'team: asked to exercise', 'the team hears of the request once');
await admin(`/requests/${id}/decide`, { decision: 'approved' });
let got = await deliver();
assert(/^ada@example\.test: .*payment due/.test(got) && !got.includes('|'), `approval sends one email: ${got}`);
await post(`/requests/${id}/payment`, { reference: 'W1' }, ada);
got = await deliver();
assert(got.startsWith('owner@example.test: ') && !got.includes('|'), `a reported payment tells the team: ${got}`);
const { entry } = (await admin(`/admin/requests/${id}/confirm`)).json;
assert(record(entry).length === 0, 'the entry is saved');
await admin(`/admin/requests/${id}/complete`);
got = await deliver();
assert(/^ada@example\.test: .*complete/.test(got) && !got.includes('|'), `completion sends one email: ${got}`);

// ---------- cash-out ----------
const cash = await ask(ada, { grantId: 'g1', shares: 10, kind: 'cashout' });
assert(cash.quote.terms.agreement === undefined, 'a cash-out is not an exercise agreement');
got = await deliver();
assert(got.startsWith('owner@example.test: ') && !got.includes('|'), `a cash-out request tells the team: ${got}`);
await admin(`/requests/${cash.request.id}/decide`, { decision: 'approved' });
got = await deliver();
assert(got.startsWith('ada@example.test: ') && !got.includes('|'), `the decision tells the holder once: ${got}`);

// ---------- offer ----------
assert(record({ id: 'off1', ...offerEntry('owner@example.test', '2026-12-23',
  { grantId: 'n1', expiresOn: '2027-01-15' }) }).length === 0, 'the award is offered');
let told = (await admin('/admin/offers/notify', { grantIds: ['n1'] })).json;
got = await deliver();
assert(told.delivering && got.startsWith('bo@example.test: ') && !got.includes('|'), `one email per offer: ${got}`);
const offer = (await server.call('/me', { cookie: bo })).json.offers[0];
assert(/OUR NOTICE to \S.* of 480 at £/.test(offer.terms.documents[0].html), "the company's grant notice is shown");
const answer = await post('/offers/n1', { response: 'accept', name: 'Bo', termsHash: offer.termsHash }, bo);
assert(answer.status === 200, `accepted: ${JSON.stringify(answer.json)}`);
got = await deliver();
assert(got.startsWith('owner@example.test: ') && !got.includes('|'), `the answer tells the team once: ${got}`);

await switchOn({ offer: false, offer_reminder: false });
told = (await admin('/admin/offers/notify', { grantIds: ['n1'], reminder: true })).json;
assert(told.delivering === false, 'nothing is said to be on its way when the email is switched off');

await notices.stop();

// ---------- a notice sent again after it was declined is a new envelope ----------
const signers = { company: { ...data.company, signatories: [{ name: 'Cy Signer', email: 'cy@example.test' }] } };
const notice = { kind: 'grant', docId: 'n1', recordId: 'n1', html: '<p>Notice</p>', parties: { party: 'bo' } };
const send = (/** @type {Record<string, any>[]} */ signatures) => buildEnvelope(
  { ...data, ...signers, signatures }, /** @type {any} */ (notice));
for (const person of /** @type {Record<string, any>[]} */ (data.stakeholders)) {
  person.email ||= `${person.id}@example.test`;
}
const first = (await send([])).idempotencyKey;
const declined = { kind: 'grant', docId: 'n1', recordId: 'n1', status: 'declined' };
assert((await send([{ ...declined, status: 'sent' }])).idempotencyKey === first, 'a retry reuses the key');
assert((await send([declined])).idempotencyKey !== first, 'after a refusal the key changes');

// ---------- the OCF export names the company's currency on every amount ----------
const events = { ...data, ledger: [...data.ledger, { ...tx('rp', 'reprice', '2026-12-23',
  { grantId: 'n1', strike: 0.5, reason: 'test' }) }] };
const ocf = JSON.stringify(toOCF(events));
assert(ocf.includes('"currency":"GBP"') && !ocf.includes('"currency":"USD"'), 'no amount is called dollars');
