// @ts-check
// node src/exercises.test.js : exercise and cash-out requests. Signing the terms, approval, payment, the deadline,
// shares issued only once the entry is saved, net and early exercise, the tax estimate and who sees the bank details.
// No network, no database, no money: the app only records payments.
import { deriveState } from './model.js';
import { checkSave } from './ledgerCheck.js';
import { toOCF } from './ocf.js';
import { holderSnapshot } from './portal.js';
import { asserter, company, tx } from './testCompany.js';
import { grantOf } from './testAdmin.js';
import { TOKEN, offerServer } from './testOfferServer.js';
import { onEvent } from '../api/_lib/events.js';
import { sweepAllDeadlines } from '../api/_lib/portal/requestRoutes.js';
import { recordRequest } from './exerciseFlow.js';
import { exerciseFeature, settingsFrom } from './exercisePages.js';
import { forgetDrafts, keepDraft } from './formKit.js';
import { currentQuote, submitExerciseForm } from './exercisePortal.js';
import { awardRequestHtml, requestsHtml } from './exercisePortalView.js';
import { cashOutBar, exerciseSettings, payoutPerUnit, paymentDeadline, taxEstimate } from './exerciseTerms.js';
import { holderRoute } from '../server/public-portal.mjs';

const assert = asserter();
const DAY = 86400000;
const BANK = 'Acme Test Bank, account 000-TEST-123';

/** @type {Record<string, any>[]} */
const heard = [];
onEvent((_, event) => heard.push(event));
const kinds = () => heard.map((e) => e.kind).join(' ');

// ---------- the rules on their own ----------
assert(paymentDeadline('2026-12-23', 30) === '2027-01-22'
  && paymentDeadline('2026-12-23', 30, '2027-01-02', '') === '2027-01-02',
  'the last day to pay never passes the day the award closes');
const rates = [{ label: 'Federal', rate: 0.22 }, { label: 'State', rate: 0.05 }];
const nso = taxEstimate({ type: 'NSO', units: 100, strike: 1, fmv: 4, rates });
assert(nso.gain === 300 && nso.lines[0].amount === 66 && nso.withholding === 81, 'NSO: gain and withholding');
assert(taxEstimate({ type: 'NSO', units: 100, strike: 1, fmv: 4, rates: [] }).withholding === null,
  'no withholding figure without rates an admin entered');
const iso = taxEstimate({ type: 'ISO', units: 100, strike: 1, fmv: 4, rates });
assert(iso.kind === 'iso' && iso.gain === 300 && !iso.lines, 'ISO: the spread for the AMT note, no withholding');
assert(taxEstimate({ type: 'NSO', units: 1, strike: 1, fmv: 0, rates }).gain === null, 'no value, no figure');
assert(payoutPerUnit({ awardType: 'ISO', strike: 1 }, 5) === 4 && payoutPerUnit({ awardType: 'RSU' }, 5) === 5
  && payoutPerUnit({ awardType: 'NSO', strike: 9 }, 5) === 0, 'a cash-out pays the price less the exercise price');
const windowed = exerciseSettings({ exerciseSettings: { cashOut: {
  opensOn: '2026-12-01', closesOn: '2026-12-31', pricePerShare: 5, types: ['ISO'], inServiceOnly: true,
} } });
assert(cashOutBar({ awardType: 'ISO', strike: 1 }, windowed, '2026-12-23') === ''
  && /from 2026-12-01 to 2026-12-31/.test(cashOutBar({ awardType: 'ISO', strike: 1 }, windowed, '2027-01-01'))
  && /still in service/.test(cashOutBar({ awardType: 'ISO', strike: 1, terminatedOn: 'x' }, windowed,
    '2026-12-23'))
  && /no cash-out/.test(cashOutBar({ awardType: 'ISO' }, exerciseSettings({}), '2026-12-23')), 'cash-out eligibility');

// ---------- a company ----------
const base = (/** @type {Record<string, any>} */ settings = {}) => {
  const data = company({
    classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
    fmvs: [{ id: 'fmv', date: '2026-06-01', value: 4, type: 'appraisal' }],
    ledger: [
      tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 2000 }),
      grantOf('g1', 'ada', 480),
      grantOf('n1', 'bo', 480, { awardType: 'NSO', optionType: 'NSO' }),
      grantOf('e1', 'ada', 400, { vestStart: '2026-12-01', date: '2026-12-01', allowEarlyExercise: true }),
    ],
  });
  data.exerciseSettings = { instructions: BANK, payDays: 10, netAllowed: true,
    taxRates: [{ label: 'Federal', rate: 0.22 }], ...settings };
  return data;
};

async function setup(/** @type {Record<string, any>} */ settings = {}) {
  const data = base(settings);
  const server = offerServer(data);
  const ada = await server.signIn('ada', 'ada@example.test');
  const bo = await server.signIn('bo', 'bo@example.test');
  const post = (/** @type {string} */ path, /** @type {object} */ body, /** @type {string} */ cookie) => (
    server.call(path, { method: 'POST', cookie, body: /** @type {any} */ (body) }));
  const admin = (/** @type {string} */ path, /** @type {object} */ body = {}) => (
    server.call(path, { method: 'POST', token: TOKEN, body: /** @type {any} */ (body) }));
  const list = async () => (await server.call('/requests', { token: TOKEN })).json.requests;
  const me = async (/** @type {string} */ cookie) => (await server.call('/me', { cookie })).json;
  /** Quote, sign and send. */
  const ask = async (/** @type {string} */ cookie, /** @type {Record<string, any>} */ choice) => {
    const quote = await post('/requests/quote', choice, cookie);
    if (quote.status !== 200) return quote;
    return post('/requests', { ...choice, name: 'Signed Name', termsHash: quote.json.quote.termsHash }, cookie);
  };
  /** The admin's app writing an entry and saving. */
  const record = (/** @type {Record<string, any>} */ entry) => {
    const next = structuredClone(data);
    next.ledger.push({ ...entry, recorded: new Date(server.clock.now).toISOString(), by: 'admin@example.test' });
    const problems = checkSave(data, next);
    if (!problems.length) {
      data.ledger.push(next.ledger[next.ledger.length - 1]);
      server.save(data);
    }
    return problems;
  };
  const decide = (/** @type {string} */ id, /** @type {object} */ body) => admin(`/requests/${id}/decide`, body);
  const act = (/** @type {string} */ id, /** @type {string} */ action, /** @type {object} */ body = {}) => (
    admin(`/admin/requests/${id}/${action}`, body));
  return { data, server, ada, bo, post, me, ask, record, decide, act, list };
}

// ---------- request, signature, approval, payment, shares ----------
{
  const t = await setup();
  let view = await t.me(t.ada);
  assert(view.exercise.awards.g1.units === 350 && view.exercise.awards.g1.net && view.exercise.payment === null
    && view.exercise.awards.e1.earlyUnits === 400 && !JSON.stringify(view).includes(BANK),
  'the holder sees what each award allows, and no bank details before an approval');
  const quote = (await t.post('/requests/quote', { grantId: 'g1', shares: 100 }, t.ada)).json.quote;
  assert(quote.terms.amountDue === 100 && quote.estimate.kind === 'iso' && quote.estimate.gain === 300,
    'the terms and the estimate come from the saved records');
  assert((await t.post('/requests', { grantId: 'g1', shares: 100, name: 'A', termsHash: 'x' }, t.ada)).status === 409
    && (await t.post('/requests', { grantId: 'g1', shares: 100, termsHash: quote.termsHash }, t.ada)).status === 400,
  'the request needs the terms read and a typed name');
  assert((await t.post('/requests/quote', { grantId: 'n1', shares: 1 }, t.ada)).status === 404,
    "not on another holder's award");
  heard.length = 0;
  const sent = await t.ask(t.ada, { grantId: 'g1', shares: 100 });
  const { id } = sent.json.request;
  assert(sent.json.request.status === 'pending' && sent.json.request.cost === 100 && /^EX-/.test(
    sent.json.request.reference) && kinds() === 'exercise.requested', 'a signed request waits for the company');
  assert((await t.ask(t.ada, { grantId: 'g1', shares: 251 })).status === 400, 'open requests hold their units');
  assert((await t.act(id, 'confirm')).status === 409, 'nothing to confirm before approval');

  heard.length = 0;
  const approved = await t.decide(id, { decision: 'approved' });
  assert(approved.json.request.status === 'awaiting_payment' && approved.json.request.payBy === '2027-01-02'
    && kinds() === 'exercise.approved exercise.payment_due' && !approved.json.request.ledgerEntryId,
  'approval asks for payment by a deadline and records nothing on the ledger');
  assert((await t.decide(id, { decision: 'approved' })).status === 200 && heard.length === 2,
    'approving again changes nothing and tells nobody twice');
  view = await t.me(t.ada);
  assert(view.exercise.payment.instructions === BANK && view.requests[0].payBy === '2027-01-02',
    'the holder with an approved request sees how to pay');
  const other = await t.me(t.bo);
  assert(other.exercise.payment === null && !JSON.stringify(other).includes(BANK) && !other.requests.length,
    'another holder does not');
  assert((await t.post(`/requests/${id}/payment`, { reference: 'W1' }, t.bo)).status === 404,
    'and cannot report a payment on it');
  assert((await t.post(`/requests/${id}/payment`, { reference: '' }, t.ada)).status === 400, 'a reference is needed');
  assert((await t.post(`/requests/${id}/payment`, { reference: 'W1', uploadId: 'upl_none' }, t.ada)).status === 400,
    'a receipt must be a file they sent');
  heard.length = 0;
  const paid = await t.post(`/requests/${id}/payment`, { reference: 'WIRE-77', paidOn: '2026-12-23' }, t.ada);
  assert(paid.json.request.status === 'payment_reported' && kinds() === 'exercise.payment_reported', 'reported');
  assert((await t.post(`/requests/${id}/cancel`, {}, t.ada)).status === 409, 'not cancellable after paying');
  assert((await t.act(id, 'complete')).status === 409, 'not completed: nothing is on the ledger');
  assert((await t.act(id, 'confirm', { receivedOn: '2027-05-01' })).status === 400, 'no date in the future');

  const confirmed = await t.act(id, 'confirm');
  const { entry } = confirmed.json;
  assert(confirmed.json.request.status === 'payment_reported' && entry.id === `tx_${id}` && entry.shares === 100
    && entry.payment.reference === 'WIRE-77' && entry.method === 'cash', 'confirming gives the entry to record');
  assert((await t.act(id, 'confirm', { receivedOn: '2026-12-22' })).json.entry.date === entry.date,
    'confirming again gives the same entry');
  assert((await t.act(id, 'cancel')).status === 409, 'a confirmed payment is not cancelled by accident');
  assert((await t.list())[0].status === 'payment_reported', 'still not completed until the entry is saved');
  heard.length = 0;
  assert(t.record(entry).length === 0, 'the save check accepts the entry');
  const done = await t.act(id, 'complete');
  assert(done.json.request.status === 'completed' && kinds() === 'exercise.completed', 'now it is completed');
  assert((await t.act(id, 'confirm')).json.entry === null, 'and there is nothing left to record');
  const state = deriveState(t.data, '2026-12-23');
  assert(state.certs.some((c) => c.id === entry.id && c.shares === 100 && c.holderId === 'ada'),
    'the shares are issued with a certificate');
  view = await t.me(t.ada);
  assert(view.exercise.payment === null && view.exercise.awards.g1.units === 250, 'units and instructions follow');
  assert(!JSON.stringify([Object.values(t.server.store.t.requests), heard]).includes(BANK),
    'bank details are never copied into request rows or events');
}

// ---------- a saved entry completes the request even if nobody says so; a reported payment can be undone ----------
{
  const t = await setup();
  const { id } = (await t.ask(t.ada, { grantId: 'g1', shares: 10 })).json.request;
  await t.decide(id, { decision: 'approved', payBy: '2026-12-28' });
  await t.post(`/requests/${id}/payment`, { reference: 'W2' }, t.ada);
  const back = await t.act(id, 'reopen', { payBy: '2026-12-30', note: 'Not received' });
  assert(back.json.request.status === 'awaiting_payment' && back.json.request.payBy === '2026-12-30',
    'a payment that did not arrive goes back to waiting, with a new deadline');
  const { entry } = (await t.act(id, 'confirm')).json;
  t.record(entry);
  assert((await t.list())[0].status === 'completed', 'the list finds the saved entry and completes it');
  assert((await t.act(id, 'reopen')).status === 409 && (await t.act(id, 'cancel')).status === 409,
    'a recorded request stays');
}

// ---------- the deadline ----------
{
  const t = await setup();
  const first = (await t.ask(t.ada, { grantId: 'g1', shares: 10 })).json.request;
  // other units: the same signed request sent again is answered with the one already waiting
  const second = (await t.ask(t.ada, { grantId: 'g1', shares: 12 })).json.request;
  await t.decide(first.id, { decision: 'approved' });
  await t.decide(second.id, { decision: 'approved' });
  await t.post(`/requests/${second.id}/payment`, { reference: 'W3' }, t.ada);
  t.server.clock.now += 11 * DAY;
  heard.length = 0;
  const accounts = /** @type {any} */ (t.server.accounts);
  await sweepAllDeadlines({ DATA_ENCRYPTION_KEY: 'ab'.repeat(32) },
    { store: t.server.store, accounts, now: t.server.clock.now });
  const stored = await t.server.store.get('requests', first.id);
  assert(stored.status === 'cancelled', 'the timer cancels it without anybody looking');
  const rows = await t.list();
  const by = (/** @type {string} */ id) => rows.find((/** @type {any} */ r) => r.id === id);
  assert(by(first.id).status === 'cancelled' && by(first.id).reason === 'payment_deadline'
    && kinds() === 'exercise.cancelled' && heard[0].holderId === 'ada' && heard[0].companyId === 'co_test',
  'a missed deadline cancels the request and announces it once');
  assert(by(second.id).status === 'payment_reported', 'a reported payment is never cancelled by the deadline');
  assert((await t.act(first.id, 'confirm')).status === 409, 'the cancelled one cannot be confirmed');
}
{
  const t = await setup();
  const { id } = (await t.ask(t.ada, { grantId: 'g1', shares: 10 })).json.request;
  await t.decide(id, { decision: 'approved' });
  t.server.clock.now += 11 * DAY;
  // signed in afresh: the old session has run out
  const late = await t.server.signIn('ada', 'ada@example.test');
  const answer = await t.post(`/requests/${id}/payment`, { reference: 'W4' }, late);
  assert(answer.status === 409 && /last day to pay/.test(answer.json.error.message), 'too late to report');
}

// ---------- terms that changed after signing ----------
{
  const t = await setup();
  const { id } = (await t.ask(t.ada, { grantId: 'g1', shares: 10 })).json.request;
  t.data.ledger.push(tx('rp', 'reprice', '2026-12-23', { grantId: 'g1', strike: 0.5, reason: 'x', approvalRef: 'y' }));
  t.server.save(t.data);
  const refused = await t.decide(id, { decision: 'approved' });
  assert(refused.status === 409 && refused.json.error.code === 'terms_changed', 'approval checks the signed terms');
  assert((await t.decide(id, { decision: 'declined', note: 'Send again' })).json.request.status === 'declined',
    'it can still be declined');
}

{
  const t = await setup({ cashOut: {
    opensOn: '2026-12-01', closesOn: '2026-12-31', pricePerShare: 5, types: ['ISO'],
  } });
  const { id } = (await t.ask(t.ada, { kind: 'cashout', grantId: 'g1', shares: 10 })).json.request;
  t.data.ledger.push(tx('sp', 'split', '2026-12-23', {
    classId: 'all', numerator: 2, denominator: 1, rounding: 'down', recorded: '2026-12-23T23:00:00Z',
  }));
  t.server.save(t.data);
  assert((await t.decide(id, { decision: 'approved' })).json.error?.code === 'terms_changed',
    'a split after signing stops the approval');
}

// ---------- the bank details stay where they belong ----------
assert(!JSON.stringify(toOCF(/** @type {any} */ (base()))).includes(BANK)
  && !JSON.stringify(holderSnapshot(/** @type {any} */ (base()), 'ada', '2026-12-23')).includes(BANK),
'not in the OCF export or the published snapshot');

// ---------- net exercise ----------
{
  const t = await setup({ netToPool: true });
  const quote = (await t.post('/requests/quote', { grantId: 'n1', shares: 100, method: 'net' }, t.bo)).json.quote;
  assert(quote.terms.withheldShares === 25 && quote.terms.issuedShares === 75 && quote.terms.amountDue === 0
    && quote.estimate.lines[0].amount === 66, 'net: shares withheld, nothing to pay, NSO estimate');
  const { id } = (await t.ask(t.bo, { grantId: 'n1', shares: 100, method: 'net' })).json.request;
  heard.length = 0;
  const approved = await t.decide(id, { decision: 'approved' });
  assert(approved.json.request.status === 'approved' && kinds() === 'exercise.approved', 'no payment step');
  const { entry } = (await t.act(id, 'confirm')).json;
  assert(entry.method === 'net' && entry.fmv === 4 && entry.withheldShares === 25 && entry.withheldToPool
    && t.record(entry).length === 0, 'the net entry passes the save check');
  assert((await t.act(id, 'complete')).status === 200, 'completed');
  const off = await setup({ netAllowed: false });
  assert((await off.post('/requests/quote', { grantId: 'n1', shares: 100, method: 'net' }, off.bo)).status === 400,
    'net exercise only where the company offers it');
}

// ---------- early exercise ----------
{
  const t = await setup();
  assert((await t.post('/requests/quote', { grantId: 'g1', shares: 400, early: true }, t.ada)).status === 400,
    'not where the plan and grant do not allow it');
  const quote = (await t.post('/requests/quote', { grantId: 'e1', shares: 400, early: true }, t.ada)).json.quote;
  assert(quote.electionDueIfToday === '2027-01-22' && quote.terms.early, 'the 83(b) deadline is shown before signing');
  const { id } = (await t.ask(t.ada, { grantId: 'e1', shares: 400, early: true })).json.request;
  await t.decide(id, { decision: 'approved' });
  const { entry } = (await t.act(id, 'confirm')).json;
  assert(entry.early && t.record(entry).length === 0, 'recorded as an early exercise');
  const done = (await t.act(id, 'complete')).json.request;
  const cert = /** @type {any} */ (deriveState(t.data, '2026-12-23').certs.find((c) => c.id === entry.id));
  assert(done.electionDue === '2027-01-22' && cert.restricted && cert.unvested === 400,
    'restricted shares on the vesting schedule, with the 83(b) deadline');
}

// ---------- cash-out ----------
{
  const shut = await setup();
  assert((await shut.ask(shut.ada, { kind: 'cashout', grantId: 'g1', shares: 10 })).status === 409, 'none open');
  const t = await setup({ cashOut: {
    opensOn: '2026-12-01', closesOn: '2026-12-31', pricePerShare: 5, types: ['ISO'], inServiceOnly: true,
  } });
  const view = await t.me(t.ada);
  assert(view.exercise.awards.g1.cashOutUnits === 350 && view.exercise.cashOut.pricePerShare === 5, 'eligible units');
  assert((await t.ask(t.bo, { kind: 'cashout', grantId: 'n1', shares: 10 })).status === 409, 'NSOs are not in it');
  heard.length = 0;
  const { id, cost } = (await t.ask(t.ada, { kind: 'cashout', grantId: 'g1', shares: 50 })).json.request;
  assert(cost === 200 && (await t.me(t.ada)).exercise.awards.g1.units === 300, 'the units are held for it');
  const approved = await t.decide(id, { decision: 'approved' });
  assert(approved.json.request.status === 'approved' && kinds() === 'cashout.requested cashout.decided'
    && (await t.me(t.ada)).exercise.payment === null, 'decided; nothing for the holder to pay');
  assert((await t.post(`/requests/${id}/cancel`, {}, t.ada)).status === 409,
    'the holder cannot call off an approved one');
  const { entry } = (await t.act(id, 'confirm', { reference: 'PAY-9' })).json;
  assert(entry.type === 'cash_out' && entry.units === 50 && entry.pricePerUnit === 4 && entry.amount === 200
    && entry.payment.reference === 'PAY-9' && t.record(entry).length === 0, 'the payout and the units, in one entry');
  assert((await t.act(id, 'complete')).json.request.status === 'completed', 'completed');
  const grant = /** @type {any} */ (deriveState(t.data, '2026-12-23').grants.find((g) => g.id === 'g1'));
  assert(grant.cashedOut === 50, 'the units are gone from the award');
}

// ---------- the routes on a public portal ----------
assert(holderRoute('POST', '/requests/quote') && holderRoute('POST', '/requests/xr_1/payment')
  && !holderRoute('POST', '/admin/requests/xr_1/confirm') && !holderRoute('GET', '/requests'),
'only the holder routes are public');

// ---------- the admin's app: one entry, even when a save fails ----------
{
  const t = await setup();
  const { id } = (await t.ask(t.ada, { grantId: 'g1', shares: 10 })).json.request;
  await t.decide(id, { decision: 'approved' });
  const real = globalThis.fetch;
  globalThis.sessionStorage = /** @type {any} */ ({ getItem: () => TOKEN, setItem() {}, removeItem() {} });
  globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const out = await t.server.call(url.replace('/api/portal', ''), { method: init.method || 'GET', body,
      token: TOKEN });
    return new Response(JSON.stringify(out.json), { status: out.status });
  });
  const app = structuredClone(t.data);
  let outcome = 'refused';
  let state = 'saved';
  const ctx = /** @type {any} */ ({
    get data() {
      return app;
    },
    user: { email: 'admin@example.test' },
    save: () => {},
    flush: async () => {
      state = outcome;
      if (outcome === 'saved') t.server.save(app);
    },
    syncStatus: () => ({ state, message: 'Refused.', problems: [{ message: 'Not saved.' }] }),
  });
  const entries = () => app.ledger.filter((/** @type {any} */ e) => e.requestId === id).length;
  // the server stamps the entry with today's real time
  assert((await recordRequest(ctx, id, {})).join() === 'Not saved.' && entries() === 0,
    'a refused save takes the entry back');
  assert((await t.list())[0].status === 'payment_reported', 'and the request is not completed');
  outcome = 'conflict';
  state = 'saved';
  assert((await recordRequest(ctx, id, {})).length === 1 && entries() === 1, 'a conflict keeps it for keeping');
  // the person settles the conflict, so saving works again
  outcome = 'saved';
  state = 'saved';
  assert((await recordRequest(ctx, id, {})).length === 0 && entries() === 1,
    'pressing again saves the same entry and completes the request');
  assert((await recordRequest(ctx, id, {})).length === 0 && entries() === 1
    && (await t.list())[0].status === 'completed', 'and once more does nothing');
  globalThis.fetch = real;
}

// ---------- settings as typed, and the page ----------
{
  const typed = {
    instructions: BANK, payDays: '14', netAllowed: 'on', taxRates: 'Federal: 22\nState: 5.5%', opensOn: '2026-12-01',
    closesOn: '2026-12-31', pricePerShare: '5', types: ['ISO', 'RSU'],
  };
  const made = settingsFrom(typed, {}, 'admin@example.test', '2026-12-23');
  assert(made.taxRates[1].rate === 0.055 && made.cashOut?.types.length === 2 && made.payDays === 14
    && made.instructionsUpdatedBy === 'admin@example.test', 'settings are read from the form');
  const again = settingsFrom(typed, { exerciseSettings: made }, 'other@example.test', '2027-01-01');
  assert(again.instructionsUpdatedOn === '2026-12-23', 'who changed the bank details is kept until they change');
  for (const wrong of [{ taxRates: 'Federal' }, { payDays: '0' }, { types: '' }, { closesOn: '2026-11-01' }]) {
    let refused = false;
    try {
      settingsFrom({ ...typed, ...wrong, ...(wrong.types === '' ? { types: [] } : {}) }, {}, 'a', '2026-12-23');
    } catch {
      refused = true;
    }
    assert(refused, 'refuses ' + JSON.stringify(wrong));
  }
}

// ---------- the holder's page ----------
{
  const t = await setup();
  const award = { id: 'e1' };
  let view = await t.me(t.ada);
  const start = String(awardRequestHtml(view, award, null));
  assert(/data-portal-form="exercise-quote"/.test(start) && /early exercise, up to 400/.test(start), 'the first form');
  assert(awardRequestHtml({}, award, null) === null && requestsHtml({}) === null,
    'a server without the records keeps the simple request');
  const portal = {
    api: async (/** @type {string} */ path, /** @type {any} */ body) => {
      const out = await t.post(path, body, t.ada);
      if (out.status !== 200) throw new Error(out.json.error.message);
      return out.json;
    },
    sendFile: async () => ({ id: 'upl_none' }),
  };
  const said = await submitExerciseForm(portal, 'exercise-quote', { grant: 'e1' }, { shares: '40', early: 'on' });
  const signing = String(awardRequestHtml(view, award, currentQuote()));
  assert(said === '' && /Exercise agreement/.test(signing) && /83\(b\) election/.test(signing)
    && /estimate, not tax advice/.test(signing) && /data-portal-form="exercise-sign"/.test(signing),
  'the terms to sign, with the 83(b) deadline and a labelled estimate');
  await submitExerciseForm(portal, 'exercise-sign', { grant: 'e1' }, { name: 'Ada Example' });
  assert(currentQuote() === null, 'sent');
  const { id } = (await t.list())[0];
  await t.decide(id, { decision: 'approved' });
  view = await t.me(t.ada);
  const due = String(requestsHtml(view));
  assert(due.includes(BANK) && /Pay \$40\.00 by 2027-01-02/.test(due) && /exercise-payment/.test(due),
    'the amount, the deadline and the bank details');
  await submitExerciseForm(portal, 'exercise-payment', { id }, { reference: 'W9', paidOn: '2026-12-23' });
  assert(!String(requestsHtml(await t.me(t.ada))).includes(BANK), 'reported: the form goes away');
  assert(await submitExerciseForm(portal, 'login', {}, {}) === null, 'other forms are not taken');
}

// ---------- money that arrived in time, confirmed late ----------
{
  const t = await setup();
  t.data.ledger.push(tx('gone', 'termination', '2026-12-20', {
    stakeholderId: 'ada', exercisableUntil: '2026-12-26', reason: 'resigned',
  }));
  t.server.save(t.data);
  const { id } = (await t.ask(t.ada, { grantId: 'g1', shares: 10 })).json.request;
  await t.decide(id, { decision: 'approved' });
  await t.post(`/requests/${id}/payment`, { reference: 'W1', paidOn: '2026-12-23' }, t.ada);
  t.server.clock.now += 10 * 86400000;
  const late = await t.act(id, 'confirm', { receivedOn: '2026-12-23' });
  assert(late.status === 200 && !!late.json.entry, 'confirmed after the window closed, dated the day it arrived');
  assert(t.record(late.json.entry).length === 0, 'and the save accepts it');
}

// ---------- undoing ----------
{
  const t = await setup();
  const { id } = (await t.ask(t.ada, { grantId: 'g1', shares: 10 })).json.request;
  await t.decide(id, { decision: 'approved' });
  await t.post(`/requests/${id}/payment`, { reference: 'W1', paidOn: '2026-12-23' }, t.ada);
  const entry = (await t.act(id, 'confirm')).json.entry;
  await t.act(id, 'reopen');
  let row = (await t.list())[0];
  assert(row.status === 'payment_reported' && row.confirmed === null && !!row.payment,
    'undoing a confirmation keeps what the holder reported');
  const past = await t.act(id, 'reopen', { payBy: '2026-01-01' });
  assert(past.status === 400, 'a new last day in the past is refused');
  await t.act(id, 'reopen', { payBy: '2027-01-15' });
  row = (await t.list())[0];
  assert(row.status === 'awaiting_payment' && row.payment === null && row.payBy === '2027-01-15',
    'money that did not arrive: waiting again, with the new day');
  assert(t.record(entry).length === 0 && (await t.list())[0].status === 'completed',
    'an entry that reaches the records after an undo still completes the request');
}

// ---------- the early flag, and two records of one person ----------
{
  const t = await setup();
  const first = t.data.ledger.find((/** @type {any} */ e) => e.id === 'g1');
  Object.assign(/** @type {any} */ (first), { allowEarlyExercise: true });
  t.server.save(t.data);
  const within = await t.post('/requests/quote', { grantId: 'g1', shares: 1, early: true }, t.ada);
  assert(within.json.quote.terms.early === false, 'taking only vested units is not an early exercise');
}

// ---------- a refused settings form keeps what was typed ----------
{
  forgetDrafts();
  keepDraft('exercise-settings', { instructions: 'Pay the new account', taxRates: 'oops' });
  globalThis.sessionStorage = /** @type {any} */ ({ getItem: () => '', setItem() {}, removeItem() {} });
  const real = globalThis.fetch;
  globalThis.fetch = /** @type {any} */ (async () => new Response('{"requests":[]}', { status: 200 }));
  const ctx = /** @type {any} */ ({
    data: base(), esc: (/** @type {unknown} */ v) => String(v ?? ''), route: () => [], render: () => {},
  });
  const page = String(/** @type {any} */ (exerciseFeature(ctx).pages).exercises());
  globalThis.fetch = real;
  assert(page.includes('Pay the new account') && page.includes('oops'), 'the typed bank details survive a refusal');
  forgetDrafts();
}
