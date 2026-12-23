// node src/esign.test.js : no network. Covers role mapping, PDF + field placement, webhook verification,
// applySignuDoc / data.signatures, and the bridge's routing guards.
import { PDFDocument } from 'pdf-lib';
import { TEMPLATES, renderTemplate } from './templates.js';
import { convertibleDoc } from './docs.js';
import { renderPdf, htmlToBlocks, PAGE } from './pdf.js';
import { TEMPLATE_ROLES, rolesFor, packetSigners, signersForRoles, buildEnvelope, envelopeRequest, applySignuDoc, upsertSignature } from './esign.js';
import { verifyWebhook, signWebhook, seenBefore, _resetSeen } from '../api/_lib/webhook.js';
import { handleSign } from '../api/_lib/bridge.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };

const data = {
  company: { name: 'Acme Robotics, Inc.', state: 'Delaware', signatories: [{ name: 'Alex Rivera', title: 'CEO', email: 'alex@acme.test', signs: ['grants'] }, { name: 'Sam Chen', title: 'Secretary', email: 'sam@acme.test', signs: ['consents'] }, { name: 'Dana Ortiz', title: 'Director', email: 'dana@acme.test', signs: ['consents'] }] },
  stakeholders: [{ id: 'h1', name: 'Jordan Lee', email: 'jordan@x.test' }, { id: 'h2', name: 'No Email' }, { id: 'inv1', name: 'Fund One LP', email: 'ops@fund.test' }],
  classes: [{ id: 'c1', name: 'Common Stock' }],
  packets: [{ id: 'p1', holderId: 'h1', docs: {} }],
};

// ---- role mapping per template ----
for (const t of TEMPLATES) assert(!!TEMPLATE_ROLES[t.id], `template ${t.id} has a signer-role entry`);
const names = (id, parties) => signersForRoles(data, rolesFor('template', id), parties, {}).map(s => s.ref);
assert(names('nda', { party: 'h1' }).join() === 'company,holder-h1', 'nda: company + counterparty');
assert(names('consent').join() === 'director-1,director-2', 'consent: directors who sign consents (two)');
assert(names('escrow', { party: 'h1' }).join() === 'company,holder-h1,escrow-agent', 'escrow: company, holder and secretary as agent');
assert(signersForRoles(data, ['agent'], {}, {})[0].name === 'Sam Chen', 'escrow agent defaults to the company secretary');
assert(names('stockassign', { party: 'h1' }).join() === 'holder-h1', 'stock assignment: holder only');
assert(rolesFor('safe', 'x').join() === 'company,investor' && signersForRoles(data, rolesFor('safe', 'x'), { investor: 'inv1' }, {})[1].email === 'ops@fund.test', 'safe: company + investor');
assert(packetSigners(data, data.packets[0], 'escrow').length === 3 && packetSigners(data, data.packets[0], 'consent').length === 2, 'packet signers incl. escrow agent and directors');

// ---- PDF: every template renders, fields stay inside the page ----
const inBounds = (f) => f.x >= 0 && f.y >= 0 && f.width > 0 && f.height > 0 && f.x + f.width <= 1 && f.y + f.height <= 1;
for (const t of TEMPLATES.filter(x => x.id !== 'election83b')) { // the election is signed in place: see election83b.test.js
  const html = renderTemplate(data, t, { party: 'h1' });
  const signers = signersForRoles(data, rolesFor('template', t.id), { party: 'h1' }, {}).map(s => ({ ref: s.ref, name: s.name, role: s.label }));
  const out = await renderPdf(html, { title: t.name, signers });
  const doc = await PDFDocument.load(out.bytes);
  const refs = new Set(out.fields.map(f => f.signer));
  assert(doc.getPageCount() === out.pageCount && out.pageCount >= 2 && out.fields.length === 3 * signers.length && refs.size === signers.length, `pdf ${t.id}: ${out.pageCount} pages, 3 fields per signer`);
  assert(out.fields.every(inBounds) && out.fields.every(f => f.page === out.pageCount), `pdf ${t.id}: fields inside page bounds on the last page`);
}
{
  const many = Array.from({ length: 7 }, (_, i) => ({ ref: 's' + i, name: 'Signer ' + i, role: 'Director' }));
  const out = await renderPdf('<h1>X</h1><p>y</p>', { title: 'Seven', signers: many });
  assert(out.pageCount === 3 && out.fields.every(inBounds) && new Set(out.fields.map(f => f.page)).size === 2, 'seven signers spill onto a second signatures page, all in bounds');
  const rows = out.fields.filter(f => f.type === 'signature' && f.page === 2).map(f => f.y);
  assert(rows.every((y, i) => i === 0 || y > rows[i - 1]), 'signature rows do not overlap (increasing y)');
  assert(out.fields.filter(f => f.type === 'signature').every(f => f.x * PAGE.w >= 71), 'signature boxes respect the left margin');
}
{
  const long = '<h1>Long</h1>' + Array.from({ length: 60 }, (_, i) => `<h2>${i}. Heading</h2><p>${'word '.repeat(120)}</p>`).join('') + '<ul><li>one</li><li><b>two</b></li></ul><table><tr><th>A</th><td>B → C</td></tr></table><div class="sig"><div>A</div><div>B</div></div>';
  const out = await renderPdf(long, { title: 'Long', signers: [{ ref: 'a', name: 'A', role: 'R' }] });
  assert(out.bodyPages > 5 && out.pageCount === out.bodyPages + 1, 'long body paginates; signatures page is last');
  const b = htmlToBlocks('<p class="noprint"><button>Print</button></p><h1>T</h1><p class="sub">s</p><ol><li>a</li><li>b</li></ol><div class="sig"><div>Left</div><div>Right</div></div>');
  assert(b.map(x => x.type).join() === 'h1,sub,li,li,sig' && b[4].cells.length === 2 && b[3].n === 2, 'htmlToBlocks: skips noprint, numbers lists, reads .sig cells');
}
{
  const safe = convertibleDoc({ company: data.company, stakeholders: data.stakeholders }, { id: 's1', kind: 'safe', label: 'SAFE-1', holderId: 'inv1', amount: 100000, date: '2026-01-01', cap: 8e6, discount: 0.2, status: 'signed' });
  const env = await buildEnvelope(data, { docId: 's1', kind: 'safe', html: safe, title: 'SAFE-1', recordId: 's1', parties: { investor: 'inv1' } });
  assert(env.request.signers.length === 2 && env.request.metadata.kind === 'safe' && env.request.metadata.recordId === 's1', 'buildEnvelope safe: company + investor, metadata');
}

// ---- buildEnvelope ----
const html = renderTemplate(data, TEMPLATES.find(t => t.id === 'escrow'), { party: 'h1' });
const b1 = await buildEnvelope(data, { docId: 'escrow', kind: 'template', html, title: 'Escrow', parties: { party: 'h1' } });
assert(b1.pdfBytes.length > 1000 && String.fromCharCode(...b1.pdfBytes.slice(0, 5)) === '%PDF-', 'buildEnvelope returns real PDF bytes');
assert(b1.request.metadata.source === 'equity-ledger' && b1.request.metadata.kind === 'template' && b1.request.metadata.docId === 'escrow' && b1.request.metadata.recordId === 'escrow', 'metadata source/kind/docId/recordId');
assert(b1.request.send.permittedUseConfirmed && !b1.request.send.delivery && b1.request.signers.every(s => s.email && !('role' in s)), 'request: send block, plain signers with emails');
const b2 = await buildEnvelope(data, { docId: 'escrow', kind: 'template', html, title: 'Escrow', parties: { party: 'h1' }, delivery: 'embedded' });
assert(b2.request.send.delivery === 'embedded' && b2.idempotencyKey !== b1.idempotencyKey, 'embedded delivery sets send.delivery and a different key');
const b1again = await buildEnvelope(data, { docId: 'escrow', kind: 'template', html, title: 'Escrow', parties: { party: 'h1' } });
assert(b1again.idempotencyKey === b1.idempotencyKey && Buffer.compare(Buffer.from(b1again.pdfBytes), Buffer.from(b1.pdfBytes)) === 0, 'same input gives the same key and identical bytes (safe retry)');
let threw = ''; try { await buildEnvelope(data, { docId: 'nda', kind: 'template', html: '<p>x</p>', parties: { party: 'h2' } }); } catch (e) { threw = e.message; }
assert(/email address for No Email/.test(threw), 'missing signer email is reported before sending');
const bp = await buildEnvelope(data, { docId: 'rspa', kind: 'packet', recordId: 'p1', html: '<h1>RSPA</h1>', title: 'RSPA' });
assert(bp.request.metadata.packetId === 'p1' && bp.request.metadata.doc === 'rspa' && bp.request.signers[1].ref === 'holder-h1', 'packet envelope keeps packetId/doc metadata and the holder as party');
assert(envelopeRequest(data, data.packets[0], 'rspa', { send: true }).fields.length === 6 && envelopeRequest(data, data.packets[0], 'rspa', { fields: bp.request.fields }).fields === bp.request.fields, 'legacy envelopeRequest still works and accepts exact fields');

// ---- applySignuDoc / data.signatures ----
const env = (o = {}) => ({ object: 'envelope', id: 'e1', title: 'Escrow', status: 'sent', sentAt: '2026-12-01T10:00:00Z', completedAt: null, delivery: 'email', metadata: b1.request.metadata, signers: [{ id: 'sg1', ref: 'company', name: 'Alex Rivera', email: 'alex@acme.test', status: 'signed', signedAt: '2026-12-02T00:00:00Z' }, { id: 'sg2', ref: 'holder-h1', name: 'Jordan Lee', email: 'jordan@x.test', status: 'notified' }], ...o });
const d1 = structuredClone(data);
let ap = applySignuDoc(d1, env());
assert(ap.length === 1 && d1.signatures.length === 1 && d1.signatures[0].status === 'sent' && d1.signatures[0].sentOn === '2026-12-01' && d1.signatures[0].kind === 'template' && d1.signatures[0].recordId === 'escrow', 'template envelope tracked in data.signatures');
ap = applySignuDoc(d1, { type: 'envelope.completed', data: { envelope: env({ status: 'completed', completedAt: '2026-12-03T09:00:00Z', signers: env().signers.map(s => ({ ...s, status: 'signed' })) }) } });
assert(d1.signatures.length === 1 && d1.signatures[0].status === 'completed' && d1.signatures[0].completedOn === '2026-12-03' && d1.signatures[0].signers.every(s => s.status === 'signed'), 'webhook delivery updates the same record (no duplicate)');
const pEnv = { object: 'envelope', id: 'e2', title: 'RSPA', status: 'completed', completedAt: '2026-12-03T00:00:00Z', metadata: bp.request.metadata, signers: [] };
ap = applySignuDoc(d1, { object: 'list', data: [pEnv, { object: 'envelope', id: 'x', status: 'sent', metadata: { source: 'other' } }] });
assert(d1.packets[0].docs.rspa.status === 'signed' && d1.packets[0].docs.rspa.envelopeId === 'e2' && d1.signatures.find(s => s.envelopeId === 'e2').kind === 'packet' && ap.length === 1 && ap[0].packetId === 'p1', 'packet doc updated as before and tracked generically; foreign envelopes ignored');
// legacy metadata (packetId + doc only) still works
const d2 = structuredClone(data);
applySignuDoc(d2, { object: 'envelope', id: 'e9', status: 'sent', metadata: { source: 'equity-ledger', packetId: 'p1', doc: 'ciiaa' }, signers: [] });
assert(d2.packets[0].docs.ciiaa.status === 'sent' && d2.signatures[0].kind === 'packet' && d2.signatures[0].recordId === 'p1', 'legacy packet metadata accepted');
assert(upsertSignature(structuredClone(data), env({ status: 'sent', expired: true })).status === 'expired', 'expired sent envelope is shown as expired');

// ---- webhook signatures ----
const secret = 'whsec_' + Buffer.from('super-secret-bytes').toString('base64');
const body = JSON.stringify({ type: 'envelope.completed', timestamp: '2026-12-03T00:00:00Z', data: { envelope: env({ status: 'completed' }) } });
const now = Date.now(), ts = Math.floor(now / 1000), id = 'msg_1';
const good = { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook({ id, timestamp: ts, rawBody: body, secret }) };
assert(verifyWebhook({ headers: good, rawBody: body, secret, now }).ok, 'webhook: valid signature accepted');
assert(verifyWebhook({ headers: new Headers(good), rawBody: body, secret, now }).ok, 'webhook: Headers object accepted');
assert(verifyWebhook({ headers: { ...good, 'webhook-signature': 'v1,AAAA' + good['webhook-signature'].slice(7) }, rawBody: body, secret, now }).reason === 'bad_signature', 'webhook: bad signature rejected');
assert(verifyWebhook({ headers: good, rawBody: body + ' ', secret, now }).reason === 'bad_signature', 'webhook: tampered body rejected');
const old = ts - 301, oldH = { ...good, 'webhook-timestamp': String(old), 'webhook-signature': signWebhook({ id, timestamp: old, rawBody: body, secret }) };
assert(verifyWebhook({ headers: oldH, rawBody: body, secret, now }).reason === 'stale_timestamp', 'webhook: timestamp older than 5 minutes rejected');
assert(verifyWebhook({ headers: { ...good, 'webhook-timestamp': 'abc' }, rawBody: body, secret, now }).reason === 'stale_timestamp', 'webhook: non-numeric timestamp rejected');
assert(verifyWebhook({ headers: { ...good, 'webhook-signature': 'v1,zzzz ' + good['webhook-signature'] }, rawBody: body, secret, now }).ok, 'webhook: second signature during rotation accepted');
assert(verifyWebhook({ headers: {}, rawBody: body, secret, now }).reason === 'missing_headers' && verifyWebhook({ headers: good, rawBody: body, secret: '', now }).reason === 'no_secret', 'webhook: missing headers / secret rejected');
_resetSeen(); assert(seenBefore('m1') === false && seenBefore('m1') === true, 'webhook-id dedupe');

// ---- bridge routing (no network: guards that answer before any upstream call) ----
const envv = { SIGNUDOC_URL: 'http://127.0.0.1:1', SIGNUDOC_API_KEY: 'sdk_test', SIGNUDOC_WEBHOOK_SECRET: secret, APP_ORIGIN: 'https://app.test' };
const call = (path, init = {}) => handleSign(new Request('https://app.test/api/sign' + path, init), envv);
assert((await call('/envelopes/abc', { headers: { origin: 'https://evil.test' } })).status === 403, 'bridge: foreign Origin refused');
assert((await call('/envelopes/..%2Fme')).status === 404 && (await call('/nope')).status === 404, 'bridge: bad id / unknown route 404');
assert((await call('/envelopes/abc/embed-link', { method: 'POST', body: '{}' })).status === 400, 'bridge: embed-link needs signerId');
assert((await handleSign(new Request('https://app.test/api/sign/envelopes/a', {}), { ...envv, SIGNUDOC_API_KEY: '' })).status === 503, 'bridge: 503 when not configured');
assert((await call('/config', { headers: { origin: 'https://app.test' } }).then(r => r.json())).signudocOrigin === 'http://127.0.0.1:1', 'bridge: /config exposes only the SignuDoc origin, never the key');
const wh = (h, b = body) => call('/webhook', { method: 'POST', headers: h, body: b });
_resetSeen();
assert((await wh(good)).status === 200, 'bridge webhook: valid delivery acknowledged');
assert((await wh(good).then(r => r.json())).duplicate === true, 'bridge webhook: replay deduped by webhook-id');
assert((await wh({ ...good, 'webhook-signature': 'v1,nope' })).status === 401, 'bridge webhook: bad signature 401');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('esign tests passed');
