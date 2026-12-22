// node src/portalUploads.test.js : files sent in through the holder portal, the contributor login, the review inbox,
// and the signature request for an uploaded PDF. In-memory stores, plus one real listener for the size limits.
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { handleAccount } from '../api/_lib/accounts.js';
import * as svc from '../api/_lib/portal/service.js';
import * as up from '../api/_lib/portal/uploads.js';
import { createPublicPortal, holderRoute } from '../server/public-portal.mjs';
import { totp } from './totp.js';
import { placeBox, moveBox, signProblem, uploadEnvelope } from './uploadSign.js';

let failed = 0;
const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failed++; };
const eq = (a, b, msg) => assert(JSON.stringify(a) === JSON.stringify(b), msg + (JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`));
const O = 'https://portal.test', TOKEN = 'admin-token-0123456789';
const env = { PORTAL_ADMIN_TOKEN: TOKEN, PORTAL_URL: O, APP_ORIGIN: 'https://app.test', DATA_ENCRYPTION_KEY: 'ab'.repeat(32), SIGNUP: 'on' };
const store = new MemoryStore(), accounts = new MemoryAccountStore();
const PDF = (extra = '') => Buffer.from('%PDF-1.4\n' + extra);

// two companies, each with a signed-in owner
const account = async (path, { method = 'POST', body, cookie } = {}) => { const r = await handleAccount(new Request('https://app.test/api/account' + path, { method, headers: { origin: 'https://app.test', ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) }), env, { store: accounts }); return { status: r.status, json: await r.clone().json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0], res: r }; };
const owner = async (email, company) => { const s = await account('/signup', { body: { name: 'Owner', email, password: 'owner-password-1' } }); const c = await account('/companies', { cookie: s.cookie, body: { name: company, data: {} } }); return { cookie: s.cookie, companyId: c.json.company?.id || c.json.id }; };
const A = await owner('owner-a@x.test', 'Company A'), B = await owner('owner-b@x.test', 'Company B');
assert(A.companyId && B.companyId && A.companyId !== B.companyId, 'two companies');
const call = async (path, { method = 'GET', body, cookie, headers = {}, raw, e = env } = {}) => {
  const r = await handlePortal(new Request(O + '/api/portal' + path, { method, headers: { origin: O, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ?? (body && JSON.stringify(body)) }), e, { store, accounts });
  return { status: r.status, json: await r.clone().json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0], res: r };
};
const admin = (who, path, o = {}) => call(path, { ...o, cookie: who.cookie, headers: { 'x-company-id': who.companyId } });
const join1 = async (who, path, body) => { const inv = (await admin(who, path, { method: 'POST', body })).json; return { ...inv, cookie: (await call('/invite/accept', { method: 'POST', body: { token: inv.token, password: 'a-long-password' } })).cookie }; };
const send = (cookie, bytes, name = 'file.pdf', note = '', e = env) => call('/uploads', { method: 'POST', cookie, raw: bytes, e, headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-note': encodeURIComponent(note) } });

await admin(A, '/publish', { method: 'POST', body: { snapshots: ['h1', 'h2'].map(id => ({ holderId: id, snapshot: { holder: { id, name: 'Holder ' + id }, awards: [], signatures: [] } })) } });
const h1 = await join1(A, '/invites', { holderId: 'h1', email: 'h1@x.test', name: 'Holder h1' }), h2 = await join1(A, '/invites', { holderId: 'h2', email: 'h2@x.test', name: 'Holder h2' });
const guest = await join1(A, '/guests', { name: 'Test Counsel', email: 'Counsel@Law.test' });

// ---- the contributor login
assert(/^gst_/.test(guest.holderId), 'a contributor gets an id made by the server');
let me = (await call('/me', { cookie: guest.cookie })).json;
eq([me.guest, me.snapshot, me.canUpload, me.companyName, me.uploads], [true, null, true, 'Company A', []], 'a contributor sees no holdings, only their own uploads');
for (const [m, p] of [['POST', '/requests'], ['POST', '/requests/x/cancel'], ['POST', '/sign/envelopes/e1/embed-link'], ['GET', '/sign/envelopes/e1/files/signed']]) eq((await call(p, { method: m, cookie: guest.cookie, ...(m === 'POST' ? { body: {} } : {}) })).status, 403, `a contributor cannot use ${m} ${p}`);
eq((await admin(A, '/guests', { method: 'POST', body: { name: 'Again', email: 'counsel@law.test' } })).json.holderId, guest.holderId, 'inviting the same person again keeps their id');
eq((await admin(A, '/guests', { method: 'POST', body: { name: 'X', email: 'h1@x.test' } })).json.error?.code, 'email_in_use', 'a stakeholder is not turned into a contributor');
eq((await admin(B, '/guests', { method: 'POST', body: { name: 'X', email: 'counsel@law.test' } })).status, 409, 'nor is another company\'s contributor taken over');
eq((await call('/guests', { method: 'POST', cookie: guest.cookie, body: { name: 'X', email: 'x@x.test' } })).status, 401, 'a contributor cannot invite');
assert((await admin(A, '/admin/status')).json.holders.find(x => x.holderId === guest.holderId)?.guest === true, 'the admin list marks contributors');

// ---- sending files
const sent = (await send(guest.cookie, PDF('counsel'), '../..\\evil/Side\u202eletter', 'For signature')).json.upload;
eq([sent?.filename, sent?.status, sent?.note], ['Side letter.pdf', 'pending', 'For signature'], 'a file is stored under a safe name with the right ending');
eq((await send(h1.cookie, PDF('one'))).status, 200, 'a stakeholder can send one too');
eq((await send(null, PDF())).status, 401, 'not without signing in');
eq((await send(h1.cookie, Buffer.from('<html>'), 'a.pdf')).json.error?.code, 'unsupported_file', 'the content decides the type, not the name');
eq((await send(h1.cookie, Buffer.alloc(0))).status, 400, 'an empty file is refused');
eq((await send(h1.cookie, Buffer.concat([PDF(), Buffer.alloc(up.MAX_UPLOAD_BYTES)]))).status, 413, 'a file over 20 MB is refused');
eq((await call('/uploads', { method: 'POST', cookie: h1.cookie, raw: PDF(), headers: { origin: 'https://evil.test' } })).status, 403, 'another site cannot send files');
eq((await call('/me', { cookie: h1.cookie })).json.uploads.length, 1, 'a stakeholder sees their own upload');
eq((await call('/me', { cookie: h2.cookie })).json.uploads.length, 0, 'and nobody else\'s');
eq((await call(`/uploads/${sent.id}/withdraw`, { method: 'POST', cookie: h1.cookie, body: {} })).status, 404, 'nobody can withdraw another person\'s file');
assert(!JSON.stringify(accounts.d.uploads).includes('Side letter') && !JSON.stringify(accounts.d.uploads).includes('counsel@law.test'), 'names and files are encrypted at rest');

// ---- review
const inbox = (await admin(A, '/admin/uploads')).json.uploads;
eq([inbox.length, (await admin(B, '/admin/uploads')).json.uploads.length], [2, 0], 'only this company\'s inbox');
eq((await call('/admin/uploads', { cookie: guest.cookie })).status, 401, 'senders cannot open the inbox');
eq((await call('/admin/uploads', { headers: { authorization: 'Bearer ' + TOKEN } })).status, 403, 'the shared admin token cannot either');
eq((await admin(B, `/admin/uploads/${sent.id}/file`)).status, 404, 'another company cannot download it');
eq((await admin(B, `/admin/uploads/${sent.id}/decide`, { method: 'POST', body: { decision: 'accepted' } })).status, 404, 'or decide it');
const file = await admin(A, `/admin/uploads/${sent.id}/file`);
assert(/^attachment/.test(file.res.headers.get('content-disposition')) && file.res.headers.get('x-content-type-options') === 'nosniff' && Buffer.from(await file.res.arrayBuffer()).equals(PDF('counsel')), 'the owner downloads the exact file, never opened in the page');
const docsOf = async (who) => (await account(`/companies/${who.companyId}/documents`, { method: 'GET', cookie: who.cookie })).json.documents;
eq((await docsOf(A)).length, 0, 'nothing is a company document before it is accepted');
const ok = (await admin(A, `/admin/uploads/${sent.id}/decide`, { method: 'POST', body: { decision: 'accepted' } })).json;
eq((await docsOf(A)).map(d => [d.id, d.filename, d.mime, d.status]), [[ok.documentId, 'Side letter.pdf', 'application/pdf', 'filed']], 'accepting files it with the company');
const got = await account(`/companies/${A.companyId}/documents/${ok.documentId}/file`, { method: 'GET', cookie: A.cookie });
assert(Buffer.from(await got.res.arrayBuffer()).equals(PDF('counsel')), 'and the filed copy is the same file');
eq((await admin(A, `/admin/uploads/${sent.id}/decide`, { method: 'POST', body: { decision: 'accepted' } })).status, 409, 'it cannot be accepted twice');
eq((await call('/me', { cookie: guest.cookie })).json.uploads[0].status, 'accepted', 'the sender sees the answer');
const one = inbox.find(u => u.id !== sent.id);
await admin(A, `/admin/uploads/${one.id}/decide`, { method: 'POST', body: { decision: 'declined', note: 'Wrong version' } });
eq([(await call('/me', { cookie: h1.cookie })).json.uploads[0].decisionNote, accounts.d.uploads[one.id].file, (await docsOf(A)).length], ['Wrong version', null, 1], 'declining gives the reason, deletes the file and files nothing');
const w = (await send(h2.cookie, PDF('w'))).json.upload;
eq([(await call(`/uploads/${w.id}/withdraw`, { method: 'POST', cookie: h2.cookie, body: {} })).status, accounts.d.uploads[w.id].file, (await admin(A, '/admin/uploads')).json.uploads.some(u => u.id === w.id)], [200, null, false], 'a sender can withdraw a waiting file');
const waiting = (await send(guest.cookie, PDF('kept'))).json.upload;
await admin(A, '/revoke', { method: 'POST', body: { holderId: guest.holderId } });
eq([(await call('/me', { cookie: guest.cookie })).status, (await admin(A, '/admin/uploads')).json.uploads.some(u => u.id === waiting.id && u.status === 'pending')], [401, true], 'removing access signs them out and keeps what they sent');
for (let i = 0; i < up.MAX_WAITING; i++) await send(h2.cookie, PDF('n' + i));
eq((await send(h2.cookie, PDF('more'))).json.error?.code, 'too_many_waiting', 'one person cannot fill the inbox');

// ---- two-step sign-in comes first
_resetLimiter();
const strict = { ...env, PORTAL_REQUIRE_TWO_STEP: '1' }, g2 = await join1(A, '/guests', { name: 'Second', email: 'second@law.test' });
eq([(await send(g2.cookie, PDF(), 'a.pdf', '', strict)).json.error?.code, (await call('/me', { cookie: g2.cookie, e: strict })).json.uploads], ['two_step_required', undefined], 'no uploads before two-step sign-in is set up');
const st = (await call('/2fa/start', { method: 'POST', body: {}, cookie: g2.cookie, e: strict })).json;
await call('/2fa/enable', { method: 'POST', body: { code: await totp(st.secret, Date.now()) }, cookie: g2.cookie, e: strict });
eq((await send(g2.cookie, PDF(), 'a.pdf', '', strict)).status, 200, 'and they work after');

// ---- through the public listener
for (const [m, p, want] of [['POST', '/uploads', true], ['POST', '/uploads/upl_1/withdraw', true], ['GET', '/admin/uploads', false], ['GET', '/admin/uploads/upl_1/file', false], ['POST', '/admin/uploads/upl_1/decide', false], ['POST', '/guests', false]]) eq(holderRoute(m, p), want, `public address ${want ? 'has' : 'has no'} ${m} ${p}`);
const dir = mkdtempSync(join(tmpdir(), 'el-up-')); writeFileSync(join(dir, 'portal.html'), '<!doctype html>');
const server = createPublicPortal({ root: dir, env, origin: O, handler: (r, e) => handlePortal(r, e, { store, accounts }) });
const port = await new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
// writes `total` bytes unless the answer comes first -> {status, wrote}
const stream = (cookie, total, first) => new Promise((resolve, reject) => {
  let wrote = 0, done = false; const chunk = Buffer.alloc(256 * 1024);
  const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/portal/uploads', headers: { origin: O, 'content-type': 'application/octet-stream', 'x-file-name': 'big.pdf', ...(cookie ? { cookie } : {}) } }, (res) => { done = true; res.resume(); resolve({ status: res.statusCode, wrote }); setTimeout(() => r.destroy(), 20); });
  r.on('error', (e) => { if (!done) reject(e); });
  const push = () => { if (done) return; if (wrote >= total) return r.end(); const c = wrote ? chunk : Buffer.concat([first, chunk.subarray(first.length)]); wrote += c.length; r.write(c, () => setImmediate(push)); };
  push();
});
try {
  const anon = await stream(null, 200 * 1048576, PDF()); assert(anon.status === 401 && anon.wrote < 20 * 1048576, `a visitor who is not signed in is refused before the file is read (${Math.round(anon.wrote / 1048576)} MB sent)`);
  const big = await stream(g2.cookie, 200 * 1048576, PDF()); assert(big.status === 413 && big.wrote < 60 * 1048576, `an endless file is cut off at the limit (${Math.round(big.wrote / 1048576)} MB sent)`);
  eq((await stream(g2.cookie, 6 * 1048576, PDF())).status, 200, 'a 6 MB file goes through');
} finally { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); }

// ---- the signature request for an uploaded PDF
const s1 = { ref: 'signer-1', name: ' Ann ', email: 'ann@x.test' }, s2 = { ref: 'signer-2', name: 'Bo', email: 'bo@x.test' };
const corner = placeBox('signature', 'signer-1', 3, 0.99, 0.999);
assert(corner.x + corner.width <= 1.0001 && corner.y + corner.height <= 1.0001 && moveBox(corner, -1, -1).x === 0, 'boxes stay on the page');
assert(/signer/.test(signProblem({ signers: [], boxes: [] })) && /email/.test(signProblem({ signers: [{ ...s1, email: '' }], boxes: [] })) && /twice/.test(signProblem({ signers: [s1, { ...s2, email: 'ANN@x.test' }], boxes: [] })) && /for Bo/.test(signProblem({ signers: [s1, s2], boxes: [corner] })), 'it says what is missing');
const req = (o = {}) => uploadEnvelope({ docId: 'doc_1', sha256: 'aa', title: 'Side letter', signers: [s1], boxes: [corner], ...o });
eq([req().request.signers, req().request.send.delivery, req({ delivery: 'embedded' }).request.send.delivery, req().request.metadata.docId], [[{ ref: 'signer-1', name: 'Ann', email: 'ann@x.test', step: 1 }], undefined, 'embedded', 'doc_1'], 'the request is what SignuDoc takes');
assert(req().idempotencyKey === req().idempotencyKey && req().idempotencyKey !== req({ sha256: 'bb' }).idempotencyKey && req().idempotencyKey !== req({ signers: [{ ...s1, email: 'other@x.test' }] }).idempotencyKey, 'a retry is the same envelope; a changed one is new');
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
