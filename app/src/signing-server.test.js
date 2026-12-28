// node src/signing-server.test.js : no network, no database. Server-mode signing bridge (api/_lib/bridge.js) over a
// MemoryAccountStore + MemorySigningStore and a fake SignuDoc (globalThis.fetch is replaced): auth and roles,
// server-side metadata, persistence, webhook upsert (idempotent), encrypted files, list filtering, live-status
// long-poll, and the holder portal's stored copy.
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { MemorySigningStore } from '../api/_lib/signing/store.js';
import * as svc from '../api/_lib/accounts/service.js';
import { loadKeys, encryptBytes, decryptBytes } from '../api/_lib/accounts/datakey.js';
import * as sg from '../api/_lib/signing/service.js';
import { handleSign, portalSignedFile, SMALL_PDF_LIMIT } from '../api/_lib/bridge.js';
import { signWebhook, _resetSeen } from '../api/_lib/webhook.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };

const ORIGIN = 'https://equity.example.test';
const SECRET = 'whsec_' + randomBytes(24).toString('base64');
const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN, SIGNUDOC_URL: 'http://sign.test', SIGNUDOC_API_KEY: 'sdk_test', SIGNUDOC_WEBHOOK_SECRET: SECRET };
const keys = loadKeys(env);
const accounts = new MemoryAccountStore(), signing = new MemorySigningStore();
const opts = { accounts, signing };
const PDF = Buffer.from('%PDF-1.4 signed document body ' + 'x'.repeat(500));
const CERT = Buffer.from('%PDF-1.4 certificate of completion');

// ---------------- fake SignuDoc ----------------
const up = { envelopes: {}, calls: [], failFiles: false, down: false, n: 0 };
const mkEnv = (over = {}) => ({ object: 'envelope', id: 'env' + (++up.n), title: 'SAFE', status: 'sent', expired: false, createdAt: '2026-06-01T00:00:00Z', completedAt: null, metadata: {}, files: { signed: null, certificate: null },
  signers: [{ id: 'sg1', ref: 'investor', name: 'Ivy', email: 'ivy@x.test', order: 1, step: 1, role: 'signer', status: 'notified', viewedAt: null, signedAt: null, declinedAt: null },
            { id: 'sg2', ref: 'company', name: 'Cal', email: 'cal@x.test', order: 2, step: 2, role: 'signer', status: 'pending', viewedAt: null, signedAt: null, declinedAt: null }], ...over });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)); const method = init.method || 'GET';
  up.calls.push(method + ' ' + u.pathname);
  if (u.origin !== 'http://sign.test') throw new Error('unexpected network call to ' + u);
  if (up.down) throw new Error('connection refused');
  const J = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  if (method === 'POST' && u.pathname === '/api/v1/uploads' && up.slot) return J(200, { uploadId: 'slot1', url: 'http://sign.test/put' });
  if (method === 'PUT' && u.pathname === '/put') return new Response(null, { status: 200 });
  if (method === 'POST' && u.pathname === '/api/v1/envelopes') {
    let data;
    if (init.body instanceof FormData) data = JSON.parse(String(init.body.get('data'))); else data = JSON.parse(typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body));
    up.lastCreate = data;
    const e = mkEnv({ title: data.title || 'Doc', metadata: data.metadata || {} }); up.envelopes[e.id] = e;
    return J(201, e);
  }
  let m = u.pathname.match(/^\/api\/v1\/envelopes\/([^/]+)$/);
  if (m && method === 'GET') return up.envelopes[m[1]] ? J(200, up.envelopes[m[1]]) : J(404, { error: { code: 'not_found' } });
  m = u.pathname.match(/^\/api\/v1\/envelopes\/([^/]+)\/(void|remind)$/);
  if (m && method === 'POST') { up.voided = m[1]; return J(200, { ok: true }); }
  m = u.pathname.match(/^\/api\/v1\/envelopes\/([^/]+)\/files\/(signed|certificate)$/);
  if (m) { if (up.failFiles) return J(500, { error: { code: 'boom' } }); return new Response(m[2] === 'signed' ? PDF : CERT, { status: 200, headers: { 'content-type': 'application/pdf' } }); }
  return J(404, { error: { code: 'not_found' } });
};

// ---------------- accounts: owner, admin, viewer, outsider ----------------
const mk = async (name) => { const r = await svc.signUp(accounts, { ...env, SIGNUP: undefined }, { name, email: name + '@x.test', password: name + '-password-1' }); return { id: r.user.id, cookie: r.session.sessionId }; };
const alice = await mk('alice'), adam = await mk('adam'), vera = await mk('vera'), mallory = await mk('mallory'), olga = await mk('olga');
const auth = await svc.getAuth(accounts, alice.cookie);
const co = (await svc.createCompany(accounts, keys, auth, { name: 'Acme' })).company.id;
const auth2 = await svc.getAuth(accounts, olga.cookie);
const co2 = (await svc.createCompany(accounts, keys, auth2, { name: 'Other Co' })).company.id;
await accounts.putMembership({ userId: adam.id, companyId: co, role: 'admin', createdAt: 1 });
await accounts.putMembership({ userId: vera.id, companyId: co, role: 'viewer', createdAt: 1 });

// tiny client
const call = async (who, method, path, { body, headers = {}, origin = ORIGIN, form, e = env } = {}) => {
  const h = { ...headers };
  if (who) h.cookie = 'account_session=' + who.cookie;
  if (method !== 'GET' && origin) h.origin = origin;
  let b;
  if (form) b = form; else if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
  const res = await handleSign(new Request('https://equity.example.test/api/sign' + path, { method, headers: h, body: b }), e, opts);
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, json: ct.includes('json') ? await res.json() : null, bytes: ct.includes('pdf') ? Buffer.from(await res.arrayBuffer()) : null };
};
const multipart = (data) => { const f = new FormData(); f.append('file', new Blob([PDF], { type: 'application/pdf' }), 'doc.pdf'); f.append('data', JSON.stringify(data)); return f; };
const create = (who, data = { title: 'SAFE for Ivy', signers: [] }, cid = co, extra = {}) => call(who, 'POST', '/envelopes', { form: multipart(data), headers: { 'x-company-id': cid, ...extra } });

// ================= auth =================
let r = await call(null, 'GET', `/companies/${co}/envelopes`);
assert(r.status === 401 && r.json.error.code === 'not_signed_in', 'no session -> 401 (company list)');
r = await call(null, 'GET', '/envelopes/env1');
assert(r.status === 401, 'no session -> 401 (legacy status route)');
r = await call(null, 'POST', '/envelopes', { form: multipart({ title: 'x' }), headers: { 'x-company-id': co } });
assert(r.status === 401, 'no session -> 401 (create)');
r = await call({ cookie: 'x'.repeat(43) }, 'GET', `/companies/${co}/envelopes`);
assert(r.status === 401, 'bogus session cookie -> 401');
r = await call(mallory, 'GET', `/companies/${co}/envelopes`);
assert(r.status === 403, 'non-member -> 403 (list)');
r = await create(mallory);
assert(r.status === 403 && !up.calls.some(c => c === 'POST /api/v1/envelopes'), 'non-member -> 403 on create, nothing sent upstream');
r = await create(mallory, { title: 'x', metadata: { companyId: co } }, co2);
assert(r.status === 403, 'non-member cannot create into a company by naming it in metadata/header');
r = await call(alice, 'POST', '/envelopes', { form: multipart({ title: 'x' }) });
assert(r.status === 400, 'create without companyId -> 400');
r = await call(alice, 'POST', '/envelopes', { form: multipart({ title: 'x' }), origin: 'https://evil.test', headers: { 'x-company-id': co } });
assert(r.status === 403 && r.json.error.code === 'forbidden_origin', 'CSRF: foreign Origin refused on a state-changing call');
r = await call(alice, 'POST', '/envelopes', { form: multipart({ title: 'x' }), origin: '', headers: { 'x-company-id': co } });
assert(r.status === 403, 'CSRF: missing Origin refused on a state-changing call');
r = await call(alice, 'POST', '/webhook', { body: {} });
assert(r.status === 401 && r.json.error.code === 'invalid_signature', 'webhook is not session-authenticated, only HMAC');
r = await call(null, 'GET', '/config');
assert(r.status === 200 && r.json.server === true && r.json.configured === true && !JSON.stringify(r.json).includes('sdk_test'), '/config needs no session, reports server mode, hides the key');

// ================= create + metadata injection + persistence =================
r = await create(alice, { title: 'SAFE for Ivy', metadata: { companyId: 'co_evil', docRef: 'client-says', source: 'equity-ledger', note: 'kept' } }, co, { 'x-doc-ref': 'safe:42' });
assert(r.status === 201 && r.json.id, 'owner creates an envelope');
const E1 = r.json.id;
assert(up.lastCreate.metadata.companyId === co, 'metadata.companyId is the verified company, not the spoofed one');
assert(up.lastCreate.metadata.docRef === 'safe:42' && up.lastCreate.metadata.note === 'kept' && up.lastCreate.metadata.source === 'equity-ledger', 'docRef from header, other client metadata kept');
let row = await signing.getEnvelope(E1);
assert(row && row.companyId === co && row.docRef === 'safe:42' && row.status === 'sent' && row.createdBy === alice.id && row.signers.length === 2 && row.signers[0].status === 'notified', 'row stored on create with signers and creator');
r = await call(adam, 'POST', `/envelopes?companyId=${co}&docRef=safe:43`, { form: multipart({ title: 'Second', metadata: { docRef: 'ignored-by-query' } }) });
assert(r.status === 201 && up.lastCreate.metadata.docRef === 'safe:43' && up.lastCreate.metadata.companyId === co, 'admin creates via ?companyId & ?docRef; query beats metadata.docRef');
const E2 = r.json.id;
r = await call(alice, 'POST', '/envelopes', { body: { title: 'JSON path', uploadId: 'up1', metadata: { companyId: 'co_evil', docRef: 'from-body' } }, headers: { 'x-company-id': co } });
assert(r.status === 201 && up.lastCreate.metadata.companyId === co && up.lastCreate.metadata.docRef === 'from-body' && up.lastCreate.uploadId === 'up1', 'JSON (uploadId) create is tagged the same way');
const E3 = r.json.id;
r = await create(alice, { title: 'No ref' }, co);
assert(up.lastCreate.metadata.companyId === co && !('docRef' in up.lastCreate.metadata), 'no docRef supplied -> none invented');
const E4 = r.json.id;
r = await create(vera);
assert(r.status === 403, 'viewer cannot create');
const before = up.calls.length;
r = await call(vera, 'POST', '/uploads', { body: {}, headers: { 'x-company-id': co } });
assert(r.status === 403 && up.calls.length === before, 'viewer cannot get an upload slot');

// ================= the emailed code =================
const two = [{ ref: 'a', name: 'Ann', email: 'ann@x.test' }, { ref: 'b', name: 'Bo', email: 'bo@x.test', requireEmailCode: false }];
const codes = () => up.lastCreate.signers.map(s => s.requireEmailCode);
const both = (v) => JSON.stringify(codes()) === JSON.stringify([v, v]);
const emailed = { title: 'Code', signers: two, send: { expiresInDays: 7, permittedUseConfirmed: true } };
const onScreen = { ...emailed, signers: two.map(({ requireEmailCode: _, ...s }) => s), send: { ...emailed.send, delivery: 'embedded' } };
r = await create(alice, emailed);
assert(r.status === 201 && both(true), 'code: every signer of an emailed envelope needs one, even when the request says no');
assert(up.lastCreate.signers[1].email === 'bo@x.test' && up.lastCreate.send.expiresInDays === 7, 'code: the rest of the request is kept');
await create(alice, { ...emailed, send: { ...emailed.send, delivery: 'email' } });
assert(both(true), 'code: also when delivery is given as email');
await call(alice, 'POST', '/envelopes', { body: { ...emailed, uploadId: 'up2' }, headers: { 'x-company-id': co } });
assert(up.lastCreate.uploadId === 'up2' && both(true), 'code: required on the JSON (uploadId) path');
await create(alice, onScreen);
assert(!up.lastCreate.signers.some(s => 'requireEmailCode' in s), 'code: not asked for on screen, where SignuDoc refuses it');
const big = () => { const f = multipart(emailed); f.set('file', new Blob([PDF, new Uint8Array(SMALL_PDF_LIMIT + 1)], { type: 'application/pdf' }), 'big.pdf'); return f; };
r = await call(alice, 'POST', '/envelopes', { form: big(), headers: { 'x-company-id': co } });
assert(r.status === 201 && !up.lastCreate.uploadId && both(true), 'code: required for a large PDF when the install takes it in the form');
up.slot = true;
r = await call(alice, 'POST', '/envelopes', { form: big(), headers: { 'x-company-id': co } });
assert(r.status === 201 && up.lastCreate.uploadId === 'slot1' && both(true), 'code: required for a large PDF sent through an upload slot');
up.slot = false;
const plain = { ...env, SIGNING_AUTH: 'off' };
r = await handleSign(new Request(ORIGIN + '/api/sign/envelopes', { method: 'POST', headers: { origin: ORIGIN }, body: multipart(emailed) }), plain);
assert(r.status === 201 && both(true) && !up.lastCreate.metadata, 'code: required in browser-only mode (form), nothing else added');
r = await handleSign(new Request(ORIGIN + '/api/sign/envelopes', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(emailed) }), plain);
assert(r.status === 201 && both(true), 'code: required in browser-only mode (JSON)');
for (const [name, headers, body] of [['JSON', { 'content-type': 'application/json' }, '{nope'], ['a JSON list', { 'content-type': 'application/json' }, '[]'], ['form', { 'content-type': 'multipart/form-data; boundary=x' }, 'nope']]) {
  const n = up.calls.length;
  r = await handleSign(new Request(ORIGIN + '/api/sign/envelopes', { method: 'POST', headers: { origin: ORIGIN, ...headers }, body }), plain);
  assert(r.status === 400 && up.calls.length === n, `create: ${name} that cannot be read -> 400, nothing sent on`);
}
r = await create(alice, null);
assert(r.status === 400, 'create: an empty data part -> 400');

// ================= roles on the original routes =================
r = await call(vera, 'POST', `/envelopes/${E1}/void`, { body: { reason: 'nope' } });
assert(r.status === 403 && !up.voided, 'viewer cannot void');
r = await call(vera, 'POST', `/envelopes/${E1}/remind`, { body: {} });
assert(r.status === 403, 'viewer cannot remind');
r = await call(vera, 'POST', `/envelopes/${E1}/embed-link`, { body: { signerId: 'sg1' } });
assert(r.status === 403, 'viewer cannot get embed links');
r = await call(vera, 'GET', `/envelopes/${E1}`);
assert(r.status === 200 && r.json.id === E1, 'viewer can read status');
r = await call(mallory, 'GET', `/envelopes/${E1}`);
assert(r.status === 404, 'non-member cannot read another company envelope through the old route (404, no existence leak)');
r = await call(mallory, 'POST', `/envelopes/${E1}/void`, { body: {} });
assert(r.status === 404 && !up.voided, 'non-member cannot void');
r = await call(alice, 'GET', '/envelopes/neverheardof');
assert(r.status === 404, 'unknown envelope (not created through the bridge) -> 404 in server mode');
r = await call(adam, 'POST', `/envelopes/${E1}/void`, { body: { reason: 'oops' } });
assert(r.status === 200 && up.voided === E1, 'admin can void');
r = await call(alice, 'POST', `/envelopes/${E1}/embed-link`, { body: {} });
assert(r.status === 400, 'owner embed-link still validates signerId');
r = await call(alice, 'POST', `/envelopes/${E1}/remind`, { body: {}, origin: '' });
assert(r.status === 403, 'CSRF applies to remind too');

// ================= company routes: list / get / filter =================
r = await create(olga, { title: 'Other company doc', metadata: { docRef: 'safe:42' } }, co2);
const O1 = r.json.id;
r = await call(vera, 'GET', `/companies/${co}/envelopes`);
const ids = r.json.envelopes.map(x => x.id);
assert(r.status === 200 && ids.includes(E2) && ids.includes(E3) && ids.includes(E4) && !ids.includes(O1), 'list returns only this company\'s envelopes (viewer may read)');
r = await call(vera, 'GET', `/companies/${co}/envelopes?docRef=safe:43`);
assert(r.json.envelopes.length === 1 && r.json.envelopes[0].id === E2 && r.json.envelopes[0].docRef === 'safe:43', 'list ?docRef= filters');
r = await call(olga, 'GET', `/companies/${co2}/envelopes?docRef=safe:42`);
assert(r.json.envelopes.length === 1 && r.json.envelopes[0].id === O1, 'same docRef in another company is separate');
r = await call(vera, 'GET', `/companies/${co}/envelopes?docRef=does-not-exist`);
assert(r.status === 200 && r.json.envelopes.length === 0, 'docRef with no match -> empty list');
r = await call(olga, 'GET', `/companies/${co}/envelopes`);
assert(r.status === 403, 'member of another company -> 403 on this company\'s list');
r = await call(olga, 'GET', `/companies/${co2}/envelopes/${E2}`);
assert(r.status === 404, 'envelope of company A asked through company B -> 404');
assert(!JSON.stringify((await call(vera, 'GET', `/companies/${co}/envelopes`)).json).includes('ciphertext'), 'summaries never carry ciphertext');

// refresh from upstream when not final
up.envelopes[E2].signers[0] = { ...up.envelopes[E2].signers[0], status: 'signed', signedAt: '2026-06-02T00:00:00Z' };
up.envelopes[E2].signers[1] = { ...up.envelopes[E2].signers[1], status: 'notified' };
r = await call(vera, 'GET', `/companies/${co}/envelopes/${E2}`);
assert(r.status === 200 && r.json.envelope.signers[0].status === 'signed' && r.json.envelope.signers[1].status === 'notified' && r.json.stale === false, 'GET one envelope refreshes a non-final envelope from upstream');
up.down = true;
r = await call(vera, 'GET', `/companies/${co}/envelopes/${E2}`);
assert(r.status === 200 && r.json.stale === true && r.json.envelope.signers[0].status === 'signed', 'upstream down -> stored copy with stale:true');
up.down = false;

// ================= webhook: upsert, idempotency, files =================
const hook = async (type, envelope, { id = 'msg_' + randomBytes(6).toString('hex'), ts = new Date().toISOString(), secret = SECRET } = {}) => {
  const raw = JSON.stringify({ type, timestamp: ts, data: { envelope } });
  const t = String(Math.floor(Date.now() / 1000));
  const res = await handleSign(new Request('https://equity.example.test/api/sign/webhook', { method: 'POST', headers: { 'webhook-id': id, 'webhook-timestamp': t, 'webhook-signature': signWebhook({ id, timestamp: t, rawBody: raw, secret }) }, body: raw }), env, opts);
  return { status: res.status, json: await res.json(), id };
};
_resetSeen();
const signedOnce = { ...up.envelopes[E4], signers: up.envelopes[E4].signers.map((s, i) => i === 0 ? { ...s, status: 'signed', signedAt: '2026-06-03T00:00:00Z' } : { ...s, status: 'notified' }) };
let w = await hook('signer.signed', signedOnce);
assert(w.status === 200, 'webhook: verified event acknowledged');
row = await signing.getEnvelope(E4);
assert(row.signers[0].status === 'signed' && row.signers[1].status === 'notified' && row.status === 'sent', 'webhook: signer states upserted');
const u1 = row.updatedAt, snap = JSON.stringify(row);
w = await hook('signer.signed', signedOnce); // same event, new delivery id (the in-memory dedupe does not apply)
row = await signing.getEnvelope(E4);
assert(w.status === 200 && JSON.stringify(row) === snap && row.updatedAt === u1, 'webhook: replaying the event (new webhook-id) changes nothing, not even updatedAt');
w = await hook('signer.signed', signedOnce, { id: w.id });
assert(w.json.duplicate === true, 'webhook: same webhook-id deduped by seenBefore');
w = await hook('envelope.sent', up.envelopes[E4]); // an older snapshot arriving late (sig1 back to notified)
row = await signing.getEnvelope(E4);
assert(row.signers[0].status === 'signed' && row.signers[1].status === 'notified', 'webhook: an older event cannot move a signer backwards');
r = await call(vera, 'GET', `/companies/${co}/envelopes/${E4}/files/signed`);
assert(r.status === 404, 'files: 404 before completion');

up.failFiles = true;
const done = { ...up.envelopes[E4], status: 'completed', completedAt: '2026-06-04T00:00:00Z', signers: up.envelopes[E4].signers.map(s => ({ ...s, status: 'signed', signedAt: '2026-06-04T00:00:00Z' })) };
up.envelopes[E4] = done;
const failedHook = await hook('envelope.completed', done);
assert(failedHook.status === 500, 'webhook: file fetch failing -> 5xx so SignuDoc retries');
row = await signing.getEnvelope(E4);
assert(row.status === 'completed' && row.files.length === 0, 'webhook: status was still stored when files failed');
up.failFiles = false;
w = await hook('envelope.completed', done, { id: failedHook.id });
assert(w.status === 200 && !w.json.duplicate, 'webhook: the retry (same webhook-id) is not swallowed by the dedupe');
row = await signing.getEnvelope(E4);
assert(row.status === 'completed' && row.completedAt && row.files.join() === 'certificate,signed', 'webhook: completion stores both files');
const fileCalls = () => up.calls.filter(c => c.includes(`/${E4}/files/`)).length, c1 = fileCalls(), u2 = row.updatedAt;
w = await hook('envelope.completed', done);
row = await signing.getEnvelope(E4);
assert(w.status === 200 && fileCalls() === c1 && row.updatedAt === u2 && row.files.length === 2, 'webhook: completion replayed -> no refetch, no write');
w = await hook('signer.viewed', { ...done, status: 'sent' });
row = await signing.getEnvelope(E4);
assert(row.status === 'completed', 'webhook: a final status is never reverted');
w = await hook('envelope.sent', { ...mkEnv(), id: 'stranger', metadata: { companyId: 'co_nope' } });
assert(w.status === 200 && !(await signing.getEnvelope('stranger')), 'webhook: unknown envelope with an unknown company is ignored');
w = await hook('envelope.sent', { ...mkEnv(), id: 'adopted', metadata: { companyId: co, docRef: 'safe:77' } });
row = await signing.getEnvelope('adopted');
assert(w.status === 200 && row && row.companyId === co && row.docRef === 'safe:77', 'webhook: envelope created before its row existed is adopted via metadata.companyId');
w = await hook('envelope.sent', { ...mkEnv(), id: 'adopted2' }, { secret: 'whsec_' + randomBytes(24).toString('base64') });
assert(w.status === 401, 'webhook: bad HMAC rejected');

// ================= encrypted files =================
r = await call(vera, 'GET', `/companies/${co}/envelopes/${E4}/files/signed`);
assert(r.status === 200 && r.bytes.equals(PDF) && /pdf/.test(r.headers.get('content-type')), 'signed PDF served from local storage (viewer may download)');
const callsBefore = up.calls.length;
r = await call(vera, 'GET', `/companies/${co}/envelopes/${E4}/files/certificate`);
assert(r.status === 200 && r.bytes.equals(CERT) && up.calls.length === callsBefore, 'certificate served locally without touching SignuDoc');
r = await call(olga, 'GET', `/companies/${co}/envelopes/${E4}/files/signed`);
assert(r.status === 403, 'another company\'s member cannot download');
r = await call(vera, 'GET', `/companies/${co}/envelopes/${E4}/files/other`);
assert(r.status === 404, 'unknown file kind -> 404');
r = await call(vera, 'GET', `/envelopes/${E4}/files/signed`);
assert(r.status === 200 && r.bytes.equals(PDF), 'old files route also prefers the stored copy');
const rec = await signing.getFile(E4, 'signed');
assert(rec && !Buffer.from(rec.ciphertext, 'base64').includes(Buffer.from('signed document body')) && rec.size === PDF.length, 'stored bytes are ciphertext, not the PDF');
const stored = await sg.readStoredFile(signing, keys, await signing.getEnvelope(E4), 'signed');
assert(stored.bytes.equals(PDF), 'round trip through readStoredFile');
let threw = false; try { decryptBytes(keys, co2, rec, `sign:${E4}:signed`); } catch { threw = true; }
assert(threw, 'decrypt with the wrong company id (AAD) fails');
threw = false; try { decryptBytes(keys, co, rec, `sign:other:signed`); } catch { threw = true; }
assert(threw, 'decrypt with the wrong envelope/kind scope fails');
threw = false; try { await sg.readStoredFile(signing, keys, { ...(await signing.getEnvelope(E4)), companyId: co2 }, 'signed'); } catch { threw = true; }
assert(threw, 'a stored file read as another company fails (copied ciphertext does not open)');
threw = false; try { decryptBytes({ ...keys, all: new Map([['k', randomBytes(32)]]), current: { id: 'k', key: randomBytes(32) } }, co, rec, `sign:${E4}:signed`); } catch { threw = true; }
assert(threw, 'decrypt with the wrong key fails');
const e2 = encryptBytes(keys, co, Buffer.from('abc'), 's'); const e3 = encryptBytes(keys, co, Buffer.from('abc'), 's');
assert(e2.ciphertext !== e3.ciphertext && decryptBytes(keys, co, e2, 's').toString() === 'abc', 'fresh IV per file; plain round trip');
const tampered = { ...rec, tag: Buffer.alloc(16).toString('base64') };
threw = false; try { decryptBytes(keys, co, tampered, `sign:${E4}:signed`); } catch { threw = true; }
assert(threw, 'tampered tag fails');

// self-heal: completed with no stored copy is fetched on read
await signing.mutate(E3, (cur) => ({ ...cur, status: 'completed', completedAt: 1 }));
up.envelopes[E3] = { ...up.envelopes[E3], status: 'completed' };
r = await call(vera, 'GET', `/companies/${co}/envelopes/${E3}`);
assert(r.status === 200 && r.json.envelope.files.signed === true && r.json.envelope.files.certificate === true && r.json.envelope.final === true, 'GET one: completed envelope with no stored copy fetches and stores it');

// ================= portal prefers the stored copy =================
up.down = true;
let pr = await portalSignedFile(env, E4, 'signed', { signing });
assert(pr.status === 200 && Buffer.from(await pr.arrayBuffer()).equals(PDF), 'portal: stored copy served even with SignuDoc unreachable');
pr = await portalSignedFile(env, E1, 'signed', { signing });
assert(pr.status === 502, 'portal: no stored copy -> falls back to SignuDoc (here unreachable -> 502)');
up.down = false;

// ================= live status (long-poll) =================
r = await call(vera, 'GET', `/events?companyId=${co}`);
assert(r.status === 200 && r.json.envelopes.length === 0 && typeof r.json.cursor === 'number', 'events: no cursor -> immediate {cursor}');
r = await call(vera, 'GET', `/events?companyId=${co}&since=0&wait=0`);
assert(r.json.envelopes.length >= 3 && r.json.envelopes.every(x => x.companyId === co), 'events: since=0 returns changed envelopes of that company only');
const cursor = Math.max(...r.json.envelopes.map(x => x.updatedAt));
r = await call(vera, 'GET', `/events?companyId=${co}&since=${cursor}&wait=0`);
assert(r.json.envelopes.length === 0 && r.json.timedOut === true && r.json.cursor === cursor, 'events: nothing new -> timedOut with same cursor');
const pending = call(vera, 'GET', `/events?companyId=${co}&since=${cursor}&wait=10`);
await new Promise(res => setTimeout(res, 100));
const t0 = Date.now();
await hook('signer.viewed', { ...up.envelopes[E2], signers: up.envelopes[E2].signers.map((s, i) => i === 1 ? { ...s, viewedAt: '2026-06-05T00:00:00Z' } : s) });
r = await pending;
assert(r.json.envelopes.length === 1 && r.json.envelopes[0].id === E2 && Date.now() - t0 < 2000 && r.json.cursor > cursor, 'events: a webhook wakes a waiting long-poll right away');
r = await call(mallory, 'GET', `/events?companyId=${co}&since=0&wait=0`);
assert(r.status === 403, 'events: non-member -> 403');
r = await call(null, 'GET', `/events?companyId=${co}&since=0&wait=0`);
assert(r.status === 401, 'events: no session -> 401');
r = await call(vera, 'GET', '/events?since=0&wait=0');
assert(r.status === 403, 'events: no companyId -> 403');

// ================= browser-only mode is unchanged =================
const legacyEnv = { SIGNUDOC_URL: 'http://sign.test', SIGNUDOC_API_KEY: 'sdk_test', SIGNUDOC_WEBHOOK_SECRET: SECRET, APP_ORIGIN: ORIGIN };
const lres = await handleSign(new Request('https://equity.example.test/api/sign/envelopes/' + E2, { headers: { origin: ORIGIN } }), legacyEnv);
assert(lres.status === 200 && (await lres.json()).id === E2, 'no account store -> old behaviour: no session needed, Origin check only');
const lres2 = await handleSign(new Request('https://equity.example.test/api/sign/envelopes/' + E2, { headers: { origin: 'https://evil.test' } }), legacyEnv);
assert(lres2.status === 403, 'no account store -> foreign Origin still refused');
assert((await (await handleSign(new Request('https://equity.example.test/api/sign/config'), legacyEnv)).json()).server === false, 'no account store -> /config server:false');
const off = await handleSign(new Request('https://equity.example.test/api/sign/envelopes/' + E2, { headers: { origin: ORIGIN } }), { ...legacyEnv, DATABASE_URL: 'postgres://x', SIGNING_AUTH: 'off' });
assert(off.status === 200, 'SIGNING_AUTH=off forces the old behaviour');

globalThis.fetch = realFetch;
if (failed) { console.error(failed + ' FAILED'); process.exit(1); }
console.log('all signing-server tests passed');
