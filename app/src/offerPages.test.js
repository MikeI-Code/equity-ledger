// @ts-check
// node src/offerPages.test.js : the admin's screens: a draft set sent to the board, grants linked to the consent,
// offering an award, recording the holder's answer once, extending and reminding.
import assert from 'node:assert/strict';
import { addDays, todayLocal } from './model.js';
import { adminCompany, bootAdmin } from './testAdmin.js';
import { TOKEN, offerServer } from './testOfferServer.js';
import { onEvent } from '../api/_lib/events.js';
import { MemorySigningStore } from '../api/_lib/signing/store.js';
import { recordCreated } from '../api/_lib/signing/service.js';
import { encryptBytes, loadKeys } from '../api/_lib/accounts/datakey.js';
import { docx, para } from './testDocx.js';

const today = todayLocal();
const later = addDays(today, 8);
const before = adminCompany();
before.consentSetup = { board: { participants: ['bo'], templates: [] } };
before.stakeholders[0].email = 'ada@example.test';
before.drafts = [{
  id: 'd1', name: 'December grants', kind: 'options', status: 'draft', created: '2026-12-01', updated: '2026-12-01',
  rows: [{ holderId: 'ada', poolId: 'plan', shares: 10, strike: 4, optionType: 'ISO', vestStart: '2026-12-01',
    months: 48, cliffMonths: 12, every: 1 }],
}];
// a company template that is only read in the portal, so the admin's screens need no copy of the file
before.wordTemplates = [{ id: 'wt_opt', name: 'Option agreement', purpose: 'option_agreement', versions: [{
  id: 'wf_option_one', fileName: 'o.docx', size: 1, sha256: 'x', fields: [], at: '2026-01-01T00:00:00.000Z',
  by: 'owner@example.test',
}] }];
const sentWith = { option_agreement: 'wf_option_one' };
const RealFormData = FormData;
const { app, show, html, ledger, accepted } = await bootAdmin(structuredClone(before));
// the screen stand-in reads forms; a FormData built empty, as for an upload, is the real one
const ScreenFormData = /** @type {any} */ (globalThis.FormData);
globalThis.FormData = /** @type {any} */ (function AnyFormData(/** @type {unknown} */ form) {
  return form ? new ScreenFormData(form) : new RealFormData();
});
const set = () => app.data().drafts[0];
const consent = () => app.data().consents[0];

const heard = /** @type {string[]} */ ([]);
onEvent((_, event) => heard.push(event.kind));
const signing = /** @type {any} */ (new MemorySigningStore());
const server = offerServer(app.data(), { env: { SIGNUDOC_URL: 'http://127.0.0.1:9', SIGNUDOC_API_KEY: 'k' }, signing });
await server.accounts.insertWordFile({
  id: 'wf_option_one', companyId: 'co_test', size: 1, createdAt: 1,
  file: encryptBytes(loadKeys({ DATA_ENCRYPTION_KEY: 'ab'.repeat(32) }), 'co_test',
    Buffer.from(docx(para('OPTION AGREEMENT'))), 'wordtpl:wf_option_one:file'),
});
/** @type {any[]} */
const envelopes = [];
/** Stands in for the signing bridge: keeps the envelope with the reference and signers the app sent. */
async function sign(/** @type {string} */ url, /** @type {any} */ init) {
  assert.equal(url, '/api/sign/envelopes');
  const request = JSON.parse(await init.body.get('data'));
  const envelope = {
    id: `env${envelopes.length + 1}`, status: 'sent', title: request.title, createdAt: new Date().toISOString(),
    signers: request.signers.map((/** @type {any} */ s, /** @type {number} */ i) => (
      { ...s, id: `s${i}`, status: 'notified' }
    )),
  };
  const docRef = init.headers['x-doc-ref'];
  envelopes.push({ ...envelope, docRef });
  await recordCreated(signing, envelope, { companyId: 'co_test', docRef, createdBy: 'admin' });
  return new Response(JSON.stringify(envelope), { status: 201 });
}
sessionStorage.setItem('el_portal_admin_token', TOKEN);
let down = false;
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
  if (down) throw new TypeError('offline');
  if (url.startsWith('/api/sign')) return sign(url, init);
  server.save(app.data()); // the server reads what has been saved
  server.clock.now = Date.now(); // the same moment the screens see
  const out = await server.call(url.replace('/api/portal', ''), {
    method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, token: TOKEN,
  });
  return new Response(JSON.stringify(out.json), { status: out.status });
});
const settle = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

// ---------- the board ----------
assert.match(show('draft/d1'), /data-act="board-send"/);
await app.click({ act: 'board-send', id: 'd1' });
assert.equal(set().status, 'awaiting');
assert.equal(set().consentId, consent().id);
assert.match(consent().resolutions[0], /Ada Example: 10 ISO options/);
assert.equal(consent().circulated, today);
assert.match(show('draft/d1'), /Waiting for the directors/);
assert.doesNotMatch(html(), /Add a row|data-act="board-approved"|data-form="dr-issue"/, 'locked while it waits');
await app.click({ act: 'board-approved', id: 'd1' });
assert.equal(set().status, 'awaiting', 'not before the board answers');

show('consent/' + consent().id);
await app.submit({ form: 'cs-resp', id: consent().id, holder: 'bo' }, { date: today },
  { submitter: { value: 'approve' } });
assert.match(show('draft/d1'), /data-act="board-approved"/);
await app.click({ act: 'board-approved', id: 'd1' });
assert.equal(set().status, 'approved');
show('draft/d1');
await app.submit({ form: 'dr-issue', id: 'd1' }, { date: today, fmvOverride: '' });
const grant = ledger().find((/** @type {any} */ e) => e.draftSet === 'd1');
assert.deepEqual(grant.approval, { consentId: consent().id, approvedOn: today });
accepted(before);
assert.match(show('grant/' + grant.id), new RegExp(`December grants</a>, approved ${today}`));

// ---------- recording an approval by hand ----------
assert.match(show('grant/g1'), /Not recorded\./);
await app.submit({ form: 'grant-approval', id: 'g1' }, { consentId: '', approvedOn: '', ref: '' });
assert.match(html(), /Choose a consent, or give the date/);
await app.submit({ form: 'grant-approval', id: 'g1' }, { consentId: '', approvedOn: '2024-01-01', ref: 'Minutes 3' });
assert.match(show('grant/g1'), /Minutes 3, approved 2024-01-01/);
accepted(before);

// ---------- offering ----------
show('offers');
await settle();
assert.match(show('offers'), /data-form="offer-new"/);
assert.match(html(), /with board approval not recorded/);
await app.submit({ form: 'offer-new' }, { grantId: grant.id, expiresOn: addDays(today, -1) });
assert.match(html(), /today or later/);
await app.submit({ form: 'offer-new' }, { grantId: grant.id, expiresOn: later });
await settle();
const offer = ledger().find((/** @type {any} */ e) => e.type === 'offer');
assert.deepEqual([offer.grantId, offer.status, offer.expiresOn], [grant.id, 'offered', later]);
assert.ok(heard.includes('offer.sent'));
assert.deepEqual(offer.templates, sentWith, 'the offer keeps the versions it was made with');
accepted(before);
assert.match(show('offers'), /Awaiting acceptance/);

await app.click({ act: 'offer-remind', id: grant.id });
await settle();
assert.ok(heard.includes('offer.reminder'));

await app.submit({ form: 'offer-bulk' }, { ids: [grant.id], expiresOn: addDays(later, 15) },
  { submitter: { value: 'extend' } });
await settle();
assert.equal(ledger().filter((/** @type {any} */ e) => e.type === 'offer').at(-1).expiresOn, addDays(later, 15));
assert.equal(ledger().filter((/** @type {any} */ e) => e.type === 'offer').at(-1).templates, undefined,
  'moving the last day sends nothing');
accepted(before);

// ---------- the holder's answer ----------
server.save(app.data());
const cookie = await server.signIn('ada', 'ada@example.test');
const view = (await server.call('/me', { cookie })).json;
const sent = await server.call(`/offers/${grant.id}`, { method: 'POST', cookie,
  body: { response: 'decline', termsHash: view.offers[0].termsHash } });
assert.equal(sent.status, 200);
await app.click({ act: 'offers-refresh' });
await settle();
assert.match(show('offers'), /Record\s+1 answer</);
assert.match(html(), /answered, not yet recorded/);
const count = ledger().length;
await app.click({ act: 'offers-record' });
await settle();
assert.equal(ledger().length, count + 1);
assert.equal(ledger().at(-1).status, 'declined');
accepted(before);
assert.doesNotMatch(show('offers'), /data-act="offers-record"/);
await app.click({ act: 'offers-record' });
await settle();
assert.equal(ledger().length, count + 1, 'recorded once');

// ---------- the grant notice: what the admin sends is what the server looks for ----------
show('offers');
await app.submit({ form: 'offer-new' }, { grantId: 'g1', expiresOn: later });
await settle();
const noticed = () => ledger().filter((/** @type {any} */ e) => e.type === 'offer' && e.grantId === 'g1').at(-1);
assert.equal(noticed()?.envelopeId, envelopes.at(-1)?.id, 'the offer names the notice that was sent');
assert.deepEqual(noticed().templates, sentWith, 'the entry naming the notice keeps the versions it was made from');
assert.equal(envelopes.at(-1).docRef, 'grant:g1');
await app.click({ act: 'offer-notice', id: 'g1' });
await settle();
assert.equal(noticed().envelopeId, envelopes.at(-1).id, 'sending again moves the offer to the new notice');
assert.equal(noticed().expiresOn, later);
assert.deepEqual(noticed().templates, sentWith, 'sending again keeps the versions sent with it');
accepted(before);

server.save(app.data());
const mine = async () => (
  (await server.call('/me', { cookie })).json.offers.find((/** @type {any} */ o) => o.grantId === 'g1')
);
const take = async () => (await server.call('/offers/g1', { method: 'POST', cookie,
  body: { response: 'accept', name: 'Ada Example', termsHash: (await mine()).termsHash } }));
assert.equal((await take()).json.error.code, 'not_signed');
assert.equal((await mine()).signature.signerId, 's0', 'the holder is found among the signers');
await signing.mutate(envelopes.at(-1).id, (/** @type {any} */ row) => ({
  ...row, signers: row.signers.map((/** @type {any} */ s) => ({ ...s, status: 'signed' })),
}));
assert.equal((await take()).status, 200);

// ---------- without the portal server ----------
down = true;
await app.click({ act: 'offers-refresh' });
await settle();
assert.match(show('offers'), /The portal server could not be asked/);

console.log('pass  offer pages');
