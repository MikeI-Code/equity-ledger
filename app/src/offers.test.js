// @ts-check
// node src/offers.test.js : answering an offer in the portal, what the server checks, how an answer reaches the
// ledger once, and the link between a board consent and the grants it approved. No network, no database.
import { deriveState } from './model.js';
import { checkSave } from './ledgerCheck.js';
import { answerEntry, offerEntry, offerOverview, extensionProblem } from './offerRows.js';
import { setApproval, setFingerprint, withApproval } from './approvals.js';
import { awardChecks } from './awardViews.js';
import { offersHtml } from './offerPortalView.js';
import { asserter, company, tx } from './testCompany.js';
import { grantOf } from './testAdmin.js';
import { COMPANY, TOKEN, offerServer } from './testOfferServer.js';
import { onEvent, emitEvent } from '../api/_lib/events.js';
import { canMove, REQUEST_STATES, requestKind } from '../api/_lib/portal/requestStates.js';
import { PgStore } from '../api/_lib/portal/store.js';
import { holderRoute } from '../server/public-portal.mjs';
import { MemorySigningStore } from '../api/_lib/signing/store.js';

const assert = asserter();
const TODAY = '2026-12-23';
const DAY = 86400000;
const ADA = 'ada@example.test';
const BO = 'bo@example.test';

/** @type {Record<string, any>[]} */
const heard = [];
onEvent((_, event) => heard.push(event));
const kinds = () => heard.map((e) => e.kind);

const base = () => company({
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
  fmvs: [{ id: 'fmv', date: '2026-01-01', value: 4, type: 'appraisal' }],
  ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 1000 }),
    grantOf('g1', 'ada', 480),
    grantOf('g2', 'bo', 100),
  ],
});
const offered = (expiresOn = '2026-12-31') => {
  const data = base();
  data.ledger.push(
    /** @type {any} */ (tx('o1', 'offer', '2026-12-01', { grantId: 'g1', status: 'offered', expiresOn })),
    /** @type {any} */ (tx('o2', 'offer', '2026-12-01', { grantId: 'g2', status: 'offered', expiresOn })),
  );
  return data;
};
const grant = (/** @type {any} */ data, /** @type {string} */ id, date = TODAY) => /** @type {any} */ (
  deriveState(data, date).grants.find((g) => g.id === id)
);

// ---------- the state machine ----------
assert(requestKind({}) === 'exercise' && canMove('pending', 'completed') && canMove('payment_reported', 'completed'),
  'rows without a kind are exercises, and the payment states lead to completed');
assert(REQUEST_STATES.filter((s) => ['completed', 'declined', 'cancelled', 'expired'].includes(s))
  .every((from) => REQUEST_STATES.every((to) => !canMove(from, to))), 'finished states lead nowhere');

// ---------- events ----------
const stop = onEvent(() => {
  throw new Error('delivery is down');
});
assert(await emitEvent({}, { kind: 'offer.sent', companyId: 'c', subject: 's', data: {} }) === 1,
  'a listener that fails does not fail the action');
stop();
heard.length = 0;

// ---------- what the holder sees, and who may answer ----------
const data = offered();
const server = offerServer(data);
const ada = await server.signIn('ada', ADA);
const bo = await server.signIn('bo', BO);
const me = async (/** @type {string} */ cookie) => (await server.call('/me', { cookie })).json;
const answer = (/** @type {string} */ cookie, /** @type {string} */ id, /** @type {object} */ body) => (
  server.call(`/offers/${id}`, { method: 'POST', cookie, body: /** @type {any} */ (body) })
);
let view = await me(ada);
assert(view.offers.length === 1 && view.offers[0].grantId === 'g1' && view.offers[0].terms.units === 480
  && view.offers[0].acceptBy === '2026-12-31' && !view.offers[0].needsSignature,
  'the holder sees their own offer only, with terms from the saved records and not the snapshot');
assert(view.requests.length === 0, 'no request yet');
const hash = view.offers[0].termsHash;
const accept = { response: 'accept', name: 'Ada Example', termsHash: hash };
assert((await answer(bo, 'g1', accept)).status === 404, "another holder's offer is not found");
assert((await answer('', 'g1', accept)).status === 401, 'answering needs a session');
assert((await answer(ada, 'g1', { ...accept, name: ' ' })).status === 400, 'accepting needs a typed name');
assert((await answer(ada, 'g1', { ...accept, response: 'maybe' })).status === 400, 'only accept or decline');
assert((await answer(ada, 'g1', { ...accept, termsHash: 'x' })).json.error.code === 'terms_changed',
  'the answer names the terms that were read');

const repriced = offered();
repriced.ledger.push(/** @type {any} */ (tx('rp', 'reprice', '2026-12-10',
  { grantId: 'g1', strike: 2, reason: 'New value' })));
server.save(repriced);
assert((await answer(ada, 'g1', accept)).json.error.code === 'terms_changed',
  'terms changed since they were shown are refused, though the snapshot never changed');
server.save(data);

const both = await Promise.all([answer(ada, 'g1', accept), answer(ada, 'g1', { ...accept, response: 'decline' })]);
assert(both.filter((r) => r.status === 200).length === 1 && both.filter((r) => r.status === 409).length === 1,
  'two answers sent together: one is taken');
assert(kinds().filter((k) => k === 'offer.accepted' || k === 'offer.declined').length === 1, 'and said once');
const taken = String(both.find((r) => r.status === 200)?.json.answer.response);

// an earlier answer that is finished (the award was offered again) is replaced once, not by both of two answers
const rowNow = await server.store.get('requests', `of_${COMPANY}_g1`);
await server.store.put('requests', rowNow.id, { ...rowNow, status: 'cancelled' }, { holderId: 'ada' });
server.clock.now += 1000;
const again = await Promise.all([answer(ada, 'g1', accept), answer(ada, 'g1', { ...accept, response: 'decline' })]);
assert(again.map((r) => r.status).sort().join() === '200,409', 'again two answers sent together: one is taken');
assert((await server.store.get('requests', rowNow.id)).response
  === again.find((r) => r.status === 200)?.json.answer.response, 'and it is the one kept');

// ---------- requests stay apart from offer answers ----------
const listed = await server.call('/requests', { token: TOKEN });
assert(listed.json.requests.length === 0, 'the exercise request list does not show offer answers');
const rowId = `of_${COMPANY}_g1`;
const decide = await server.call(`/requests/${rowId}/decide`,
  { method: 'POST', token: TOKEN, body: { decision: 'approved' } });
assert(decide.status === 404, 'an answer cannot be approved as a request');
assert((await server.call(`/requests/${rowId}/cancel`, { method: 'POST', cookie: ada, body: {} })).status === 404,
  'or cancelled');

// ---------- a last-day answer recorded days later ----------
const late = offered(TODAY);
const lateServer = offerServer(late);
const lateAda = await lateServer.signIn('ada', ADA);
const lateView = (await lateServer.call('/me', { cookie: lateAda })).json;
const lateAccept = { response: 'accept', name: 'Ada Example', termsHash: lateView.offers[0].termsHash };
const onLastDay = await lateServer.call('/offers/g1', { method: 'POST', cookie: lateAda, body: lateAccept });
assert(onLastDay.status === 200, 'the last day still counts');
lateServer.clock.now += 3 * DAY;
heard.length = 0;
let admin = (await lateServer.call('/admin/offers', { token: TOKEN })).json;
assert(admin.answers.length === 1 && admin.answers[0].answeredOn === TODAY, 'the answer waits to be recorded');
assert(!heard.some((e) => e.kind === 'offer.expired' && e.subject === 'g1'),
  'an answered offer is not announced as expired while it waits to be recorded');
const shown = offerOverview(late, '2026-12-26').offers.find((o) => o.id === 'g1');
assert(shown?.status === 'expired' && extensionProblem(shown, '2027-01-31', '2026-12-26') !== '',
  'and cannot be extended or offered again over the waiting answer');
assert((await lateServer.call('/admin/offers', { token: 'wrong-token-wrong-token' })).status === 401,
  'the list of answers is for the admin');
const entry = answerEntry('ada@example.test', admin.answers[0]);
const recorded = { ...late, ledger: [...late.ledger, entry] };
assert(checkSave(late, /** @type {any} */ (recorded)).length === 0, 'the save check accepts the back-dated answer');
const after = grant(recorded, 'g1', '2027-01-15');
assert(after.offerStatus === 'accepted' && after.offer.decidedOn === TODAY
  && after.offer.acceptedAt === admin.answers[0].answeredAt, 'it counts from the day it was given');
assert(entry.acceptance.terms.units === 480 && entry.acceptance.name === 'Ada Example'
  && /by typing their name/.test(entry.note), 'the ledger keeps who accepted, when and the terms shown');
admin = (await lateServer.call('/admin/offers', { token: TOKEN })).json;
assert(admin.answers.length === 1, 'not marked recorded before the entry is in the saved records');
lateServer.save(recorded);
admin = (await lateServer.call('/admin/offers', { token: TOKEN })).json;
assert(admin.answers.length === 0
  && (await lateServer.store.get('requests', rowId)).status === 'completed', 'then it is marked completed');
assert(checkSave(recorded, /** @type {any} */ ({ ...recorded, ledger: [...recorded.ledger, entry] })).length > 0,
  'the same answer cannot be written twice');

// ---------- the day after, and expiry ----------
const gone = offerServer(offered('2026-12-22'));
const goneAda = await gone.signIn('ada', ADA);
heard.length = 0;
const tooLate = await gone.call('/offers/g1', { method: 'POST', cookie: goneAda, body: lateAccept });
assert(tooLate.status === 409 && tooLate.json.error.code === 'offer_expired', 'the day after is too late');
await gone.call('/admin/offers', { token: TOKEN });
await gone.call('/admin/offers', { token: TOKEN });
assert(kinds().filter((k) => k === 'offer.expired').length === 2, 'each expired offer is announced once');
const lapsed = deriveState(offered('2026-12-22'), TODAY);
assert(lapsed.pools[0].available === 1000, 'the units of expired offers are back in the plan');

// ---------- reminders and extension ----------
heard.length = 0;
const notify = (/** @type {object} */ body) => (
  server.call('/admin/offers/notify', { method: 'POST', token: TOKEN, body: /** @type {any} */ (body) })
);
const told = (await notify({ grantIds: ['g1', 'g2', 'nope'], reminder: true })).json;
assert(told.notified.join() === 'g2' && told.skipped.length === 2 && told.delivering,
  'only open, unanswered offers are reminded');
assert(heard.length === 1 && heard[0].kind === 'offer.reminder' && heard[0].holderId === 'bo'
  && !JSON.stringify(heard[0].data).includes('Bo Example'), 'the event carries ids and dates, not words');
assert((await notify({ grantIds: [] })).status === 400, 'nothing chosen');
const rows = offerOverview(data, TODAY).offers;
assert(!extensionProblem(rows[0], '2027-01-31', TODAY) && /after/.test(extensionProblem(rows[0], TODAY, TODAY)),
  'an extension needs a later date');
const extended = [...data.ledger, offerEntry(ADA, TODAY, { grantId: 'g2', expiresOn: '2027-01-31' })];
assert(grant({ ...data, ledger: extended }, 'g2', '2027-01-15').offerStatus === 'offered', 'the offer stays open');

// ---------- signing the grant notice ----------
const signing = /** @type {any} */ (new MemorySigningStore());
const signedData = offered();
signedData.ledger.push(/** @type {any} */ (tx('o3', 'offer', '2026-12-02',
  { grantId: 'g1', status: 'offered', expiresOn: '2026-12-31', envelopeId: 'env1' })));
const env = { SIGNUDOC_URL: 'http://127.0.0.1:9', SIGNUDOC_API_KEY: 'test-key' };
const signServer = offerServer(signedData, { env, signing });
const signAda = await signServer.signIn('ada', ADA);
const signBo = await signServer.signIn('bo', BO);
const signView = async (/** @type {string} */ cookie) => (await signServer.call('/me', { cookie })).json.offers[0];
const boOffer = await signView(signBo);
const boAnswer = await signServer.call('/offers/g2', { method: 'POST', cookie: signBo,
  body: { response: 'accept', name: 'Bo Example', termsHash: boOffer.termsHash } });
assert(boOffer.needsSignature && boAnswer.json.error.code === 'notice_missing',
  'with signing set up, typing a name is not enough for an option');
const envelope = (/** @type {string} */ status, createdAt = Date.parse('2026-12-02T00:00:00Z')) => ({
  envelopeId: 'env1', companyId: COMPANY, docRef: 'grant:g1', status: 'sent', createdAt, updatedAt: createdAt,
  signers: [{ id: 's1', ref: 'holder-ada', email: ADA, status }],
});
signing.d.envelopes.env1 = envelope('notified');
let mine = await signView(signAda);
const sign = { response: 'accept', name: 'Ada Example', termsHash: mine.termsHash };
const trySign = () => signServer.call('/offers/g1', { method: 'POST', cookie: signAda, body: sign });
assert(mine.signature.signed === false && (await trySign()).json.error.code === 'not_signed', 'not signed yet');
signing.d.envelopes.env1 = { ...envelope('signed'), docRef: 'grant:g2' };
assert((await trySign()).json.error.code === 'notice_missing', "another award's notice does not count");
signing.d.envelopes.env1 = envelope('signed');
const newPrice = structuredClone(signedData);
newPrice.ledger.push(/** @type {any} */ (tx('rp2', 'reprice', '2026-12-10',
  { grantId: 'g1', strike: 2, reason: 'New value' })));
signServer.save(newPrice);
sign.termsHash = (await signView(signAda)).termsHash;
assert((await trySign()).json.error.code === 'notice_outdated', 'a notice older than a change does not count');
signServer.save(signedData);
sign.termsHash = mine.termsHash;
mine = await signView(signAda);
assert(mine.signature.signed && /Grant notice signed/.test(offersHtml({ offers: [mine] })), 'signed');
assert((await trySign()).status === 200, 'accepted after signing');
assert((await signServer.store.get('requests', rowId)).method === 'signature', 'and recorded as signed');

// ---------- the holder page ----------
view = await me(bo);
const page = offersHtml(view);
assert(/Award offered to you: G2/.test(page) && /Type your full name/.test(page) && !page.includes('Ada Example'),
  'the card shows the terms and the two answers');
assert(offersHtml({}) === '' && offersHtml({ offers: [] }) === '', 'nothing offered, nothing shown');
const evil = structuredClone(view);
evil.offers[0].terms.company = '<img src=x>';
assert(!offersHtml(evil).includes('<img'), 'values are escaped');
assert(holderRoute('POST', '/offers/g1') && !holderRoute('GET', '/admin/offers')
  && !holderRoute('POST', '/admin/offers/notify'), 'the public portal lets holders answer and nothing more');
assert(taken === 'accept' || taken === 'decline', 'one of the two answers was taken');

// ---------- no accounts on the server ----------
const bare = offerServer(data);
const bareAda = await bare.signIn('ada', ADA);
delete bare.accounts.d.data[COMPANY];
assert((await bare.call('/me', { cookie: bareAda })).json.offers.length === 0
  && (await bare.call('/offers/g1', { method: 'POST', cookie: bareAda, body: accept })).status === 503,
  'without saved records nothing is offered and nothing is taken from the snapshot');

// ---------- the Postgres store writes once ----------
/** @type {string[]} */
const sql = [];
const pool = { query: async (/** @type {string} */ q) => (sql.push(q), { rowCount: sql.length === 1 ? 1 : 0 }) };
const pg = new PgStore(pool);
assert(await pg.putIfAbsent('requests', 'k', { holderId: 'h' }) === true
  && await pg.putIfAbsent('requests', 'k', { holderId: 'h' }) === false
  && /ON CONFLICT \(key\) DO NOTHING/.test(sql[0]), 'Postgres inserts only when the row is new');
assert(await pg.replaceIf('requests', 'k', { status: 'cancelled', createdAt: 1 }, {}) === false
  && /data->>'status'=\$5 AND data->>'createdAt'=\$6/.test(sql[2]), 'and replaces only the row that was read');

// ---------- restricted stock accepted and recorded late ----------
const rsa = company({
  ledger: [
    tx('r1', 'grant', '2026-11-01', {
      label: 'R-1', holderId: 'ada', classId: 'common', awardType: 'RSA', optionType: 'RSA', shares: 100, strike: 0,
      vestStart: '2026-11-01', months: 48, cliffMonths: 12,
      offer: { status: 'offered', expiresOn: '2026-12-31' },
    }),
    tx('ra', 'offer', '2026-11-05', { grantId: 'r1', status: 'accepted', answeredAt: '2026-11-05T09:00:00.000Z',
      recorded: '2026-12-20T00:00:00Z' }),
  ],
});
const restricted = /** @type {any} */ (deriveState(rsa, TODAY).rsaAwards[0]);
assert(restricted.offer.decidedOn === '2026-11-05' && restricted.offer.acceptedAt === '2026-11-05T09:00:00.000Z',
  'the 83(b) clock starts when the holder accepted, not when it was typed in');

// ---------- the board consent ----------
const set = { id: 'd1', name: 'December grants', kind: 'options', status: 'awaiting', consentId: 'c1',
  rows: [{ holderId: 'ada', poolId: 'plan', shares: 10, strike: 4, months: 48 }] };
const consent = { id: 'c1', body: 'board', title: set.name, threshold: '', participants: ['bo'], circulated: TODAY,
  responses: {}, setFingerprint: setFingerprint(set) };
const withConsent = (/** @type {object} */ over = {}) => ({ ...base(), drafts: [set],
  consents: [{ ...consent, ...over }] });
const passed = { responses: { bo: { answer: 'approve', date: '2026-12-20' } } };
assert(setApproval(withConsent(), set, TODAY) === null, 'not approved while the directors have not answered');
assert(JSON.stringify(setApproval(withConsent(passed), set, TODAY))
  === JSON.stringify({ consentId: 'c1', approvedOn: '2026-12-20' }), 'approved on the day of the last yes');
assert(setApproval(withConsent({ ...passed, withdrawn: TODAY }), set, TODAY) === null, 'not when withdrawn');
assert(setApproval(withConsent(passed), { ...set, rows: [{ ...set.rows[0], shares: 99 }] }, TODAY) === null,
  'not when the set changed after it was sent');
const issued = withApproval(withConsent(passed), set, { type: 'grant', shares: 10 }, TODAY);
assert(issued.approval.consentId === 'c1', 'the grant issued from the set carries the consent');
assert(!('approval' in withApproval(withConsent(passed), set, { type: 'issue' }, TODAY)), 'shares carry none');

// an old company is never warned about approvals it did not record
const old = base();
assert(awardChecks(deriveState(old, TODAY)).length === 0, 'old grants are not flagged in health checks');
assert(offerOverview(old, TODAY).unapproved.length === 2 && offerOverview(old, TODAY).offers.length === 0,
  'the offers page lists them as not recorded; old grants have no offer and count as accepted');
