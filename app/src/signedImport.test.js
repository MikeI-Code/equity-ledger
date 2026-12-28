// node src/signedImport.test.js : importing completed envelopes from another SignuDoc instance (SIGNED-IMPORT.md).
// The fixtures are built here in the format SignuDoc really produces: a signed PDF, and a certificate of completion PDF whose drawn text
// has the lines "Envelope ID:", "Signed document SHA-256:", "N. Name <email> | Signed at ...", "Signed from IP ...". Every hash is computed
// here with Node's crypto, never with the code under test. All dates are passed in, so the result does not depend on the time zone.
import { createHash, randomBytes } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { emptyCompany, normalizeData } from './model.js';
import * as SI from './signedImport.js';
import { analyzeDocument } from './docTypes.js';
import { proposeChanges, applyChanges, defaultSelection } from './docApply.js';
import { buildCatalog } from './packageSources.js';
import { buildPackage } from './packages.js';
import { readZipEntries } from './ocfImport.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { loadKeys, decryptBytes } from '../api/_lib/accounts/datakey.js';
import { nodePdfText, pullFromSource, settleSignedBatch } from '../api/_lib/accounts/signedImport.js';
import * as Pull from '../api/_lib/accounts/signedPull.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const NOW = Date.parse('2026-12-04T15:30:00Z');

// ======================================================================================== fixtures
async function pdf(lines, marker = '') {
  const doc = await PDFDocument.create(); doc.setCreationDate(new Date(0)); doc.setModificationDate(new Date(0)); doc.setProducer('fixture'); doc.setCreator('fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica); let page = doc.addPage([1400, 900]), y = 860;
  for (const l of lines) { if (y < 40) { page = doc.addPage([1400, 900]); y = 860; } page.drawText(l, { x: 30, y, size: 11, font }); y -= 16; }
  if (marker) doc.setSubject(marker);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}
const SAFE_LINES = [
  'THIS INSTRUMENT AND ANY SECURITIES ISSUABLE PURSUANT HERETO HAVE NOT BEEN REGISTERED UNDER THE SECURITIES ACT OF 1933',
  'EXAMPLE TEST, INC.', 'SAFE', '(Simple Agreement for Future Equity)',
  'THIS CERTIFIES THAT in exchange for the payment by Northwind Seed Fund (the "Investor") of $750,000 (the "Purchase Amount") on or about May 1, 2025,',
  'Example Test, Inc., a Delaware corporation (the "Company"), issues to the Investor the right to certain shares of the Company\'s Capital Stock, subject to the terms described below.',
  'The "Post-Money Valuation Cap" is $15,000,000. See Section 2 for certain additional defined terms.',
];
const FOUNDER = { name: 'Dana Founder', email: 'dana@example.test', at: '2025-05-02T14:10:00', ip: '203.0.113.7' };
const INVESTOR = { name: 'Northwind Seed Fund', email: 'ops@northwind.example', at: '2025-05-02T14:22:10', ip: '198.51.100.4' };
async function certificate({ id = 'env_8f3kq2xw', title = 'Northwind SAFE', signedSha, signers = [FOUNDER, INVESTOR], redacted = false, status = 'Completed', heading = 'SignuDoc Certificate of Completion' }) {
  const lines = [heading, `Envelope ID: ${id}`, `Document title: ${title}`, 'Source PDF: northwind-safe.pdf', `Source document hash: ${sha('source' + id)}`, `Signed document SHA-256: ${signedSha}`,
    `Audit trail fingerprint (SHA-256): ${sha('audit' + id)}`, `Status: ${status}`, `Completed at: ${signers[signers.length - 1].at} UTC`, 'Signers'];
  signers.forEach((s, i) => { lines.push(`${i + 1}. ${s.name}${redacted ? '' : ` <${s.email}>`} | Signed at ${s.at} UTC`); if (!redacted) lines.push(`Signed from IP ${s.ip}`); });
  lines.push('Approvals', 'None', 'Copy recipients', 'None', 'Audit events', `${FOUNDER.at} UTC signed`, 'How to check this record', 'Compare the SHA-256 above with the file you hold.');
  return pdf(lines);
}
// a complete envelope: { signed, cert, name }
async function envelope(id, title, extra = {}) {
  const signed = await pdf([...SAFE_LINES, `Envelope marker ${id}`], id);
  const cert = await certificate({ id, title, signedSha: sha(signed), ...extra });
  return { id, title, signed, cert, signedFile: { name: `${title} - signed.pdf`, bytes: signed }, certFile: { name: `${title} - certificate.pdf`, bytes: cert } };
}
const E1 = await envelope('env_8f3kq2xw', 'Northwind SAFE');
const E2 = await envelope('env_p0z9m1ab', 'Second Agreement');
const analyze = (e, o = {}) => SI.analyzeEnvelope({ signed: e.signedFile, certificate: e.certFile, getPdfText: nodePdfText, source: 'https://sign.example.test', now: NOW, ...o });

// ======================================================================================== the certificate and hash verification
{
  const text = await nodePdfText(E1.cert);
  const c = SI.parseCertificateText(text);
  assert(c.recognized && c.completed && c.kind === 'completion' && c.envelopeId === 'env_8f3kq2xw' && c.title === 'Northwind SAFE', 'certificate: the envelope id, title and completed status are read from the drawn text');
  assert(c.signedSha256 === sha(E1.signed) && c.completedAt === '2025-05-02T14:22:10.000Z', 'certificate: the signed document hash and completion time are read (UTC)');
  assert(c.signers.length === 2 && c.signers[0].name === 'Dana Founder' && c.signers[0].email === 'dana@example.test' && c.signers[0].ip === '203.0.113.7' && c.signers[0].signedAt === '2025-05-02T14:10:00.000Z' && c.signers[1].name === 'Northwind Seed Fund' && c.signers[1].ip === '198.51.100.4', 'certificate: signers with name, email, signing time and IP address');
  const checked = SI.parseCertificateText(text.replaceAll('Signed from IP', 'Identified by: possession of the emailed signing link, one-time code sent by email\nSigned from IP'));
  assert(checked.signers.length === 2 && JSON.stringify(checked) === JSON.stringify(c), 'certificate: signers who also entered an emailed code are read the same way');
  assert(!SI.parseCertificateText('Dear team, lunch is at noon.').recognized && !SI.parseCertificateText('').recognized, 'certificate: other text is not a certificate');
}
{
  const a = await analyze(E1);
  assert(a.files.signed.sha256 === sha(E1.signed) && a.verification.printedSha256 === sha(E1.signed), 'verify: the SHA-256 of the original bytes equals Node crypto and equals the certificate');
  assert(a.verification.status === 'verified' && SI.isVerified(a.verification) && a.verification.label === 'Verified', 'verify: matching hashes -> verified');
  assert(a.envelope.id === 'env_8f3kq2xw' && a.envelope.title === 'Northwind SAFE' && a.envelope.completedAt === '2025-05-02T14:22:10.000Z' && a.envelope.signers.length === 2, 'extract: envelope id, title, completion time and signers');
  assert(a.files.certificate.sha256 === sha(E1.cert) && a.source.origin === 'https://sign.example.test' && a.verification.certificateSha256 === sha(E1.cert), 'extract: the certificate hash and the source instance');
  assert(a.verification.checks.find((c) => c.id === 'seal').ok === false, 'verify: a PDF with no seal says so (the seal is not validated, only noticed)');
  assert(SI.hasSeal(Buffer.concat([E1.signed, Buffer.from('\n/ByteRange [0 10 20 30]\n')])) && !SI.hasSeal(E1.signed), 'seal: the presence of a /ByteRange is detected');
  assert(a.text.includes('Northwind Seed Fund') && a.text.includes('750,000'), 'extract: the text of the signed PDF is read for the classifier');
}
{
  const tampered = Buffer.concat([E1.signed, Buffer.from(' ')]);
  const a = await analyze(E1, { signed: { name: E1.signedFile.name, bytes: tampered } });
  assert(a.verification.status === 'hash_mismatch' && !SI.isVerified(a.verification) && a.verification.label === 'Hash mismatch' && a.verification.sha256 === sha(tampered) && a.verification.printedSha256 === sha(E1.signed), 'mismatch: one extra byte is flagged, with both hashes');
  const flipped = Buffer.from(E1.signed); flipped[flipped.length >> 1] ^= 1;
  assert((await analyze(E1, { signed: { name: 'x - signed.pdf', bytes: flipped } })).verification.status === 'hash_mismatch', 'mismatch: one changed bit is flagged');
  const n = await analyze(E1, { certificate: null });
  assert(n.verification.status === 'no_certificate' && !SI.isVerified(n.verification) && n.envelope.id === '', 'no certificate: stated plainly and never verified');
  const other = await pdf(['Some other document', 'Envelope ID: nothing']);
  assert((await analyze(E1, { certificate: { name: 'c.pdf', bytes: other } })).verification.status === 'certificate_unreadable', 'certificate that is not a SignuDoc certificate: unreadable, not verified');
  const swapped = await analyze(E1, { certificate: E2.certFile });
  assert(swapped.verification.status === 'hash_mismatch', 'mismatch: another envelope\'s certificate does not verify this file');
  const apiWrongId = await analyze(E1, { api: { object: 'envelope', id: 'env_other999', status: 'completed', title: 'T', signers: [] } });
  assert(apiWrongId.verification.status === 'hash_mismatch' && apiWrongId.verification.checks.some((c) => c.id === 'envelope_id' && !c.ok), 'mismatch: the source instance names a different envelope than the certificate');
  const apiOk = await analyze(E1, { api: { object: 'envelope', id: 'env_8f3kq2xw', status: 'completed', completedAt: '2025-05-02T14:22:10.000Z', title: 'Northwind SAFE', signers: [{ name: 'Dana Founder', email: 'dana@example.test', role: 'signer', step: 1, status: 'signed' }] } });
  assert(apiOk.verification.status === 'verified' && apiOk.verification.checks.some((c) => c.id === 'completed_at' && c.ok), 'verify: the source instance\'s JSON agrees with the certificate');
  const red = await certificate({ id: 'env_red00001', signedSha: sha(E1.signed), redacted: true });
  const r = await analyze(E1, { certificate: { name: 'c.pdf', bytes: red } });
  assert(r.envelope.redacted && r.envelope.signers.every((s) => !s.email && !s.ip) && r.envelope.signers.length === 2 && r.verification.status === 'verified', 'recipient copy: signers are read without emails or IP addresses, and the hash still verifies');
}
{
  const notDone = await certificate({ id: 'env_dec00001', signedSha: sha(E1.signed), status: 'Declined', heading: 'SignuDoc Audit Certificate' });
  let err = null; try { await analyze(E1, { certificate: { name: 'c.pdf', bytes: notDone } }); } catch (e) { err = e; }
  assert(err instanceof SI.SignedImportError && err.code === 'not_completed', 'only completed: an audit certificate of a declined envelope is refused');
  err = null; try { await analyze(E1, { api: { object: 'envelope', id: 'env_8f3kq2xw', status: 'sent' } }); } catch (e) { err = e; }
  assert(err?.code === 'not_completed', 'only completed: JSON that says the envelope is still out is refused');
  err = null; try { await analyze(E1, { signed: { name: 'a.pdf', bytes: Buffer.from('MZ not a pdf') } }); } catch (e) { err = e; }
  assert(err?.code === 'not_pdf', 'a file that is not a PDF is refused');
}

// ======================================================================================== picking files
{
  const scrambled = [{ name: 'a.pdf', bytes: E2.cert }, { name: 'b.pdf', bytes: E1.signed }, { name: 'c.pdf', bytes: E1.cert }, { name: 'd.pdf', bytes: E2.signed }, { name: '__MACOSX/._a.pdf', bytes: Buffer.from('x') }, { name: 'notes.txt', bytes: Buffer.from('hello') }];
  const g = await SI.groupFiles(scrambled, { getPdfText: nodePdfText });
  const byTitle = (id) => g.groups.find((x) => sha(x.signed.bytes) === sha(id.signed));
  assert(g.groups.length === 2 && byTitle(E1).certificate.name === 'c.pdf' && byTitle(E2).certificate.name === 'a.pdf' && !g.orphans.length, 'files: a certificate is paired with the signed PDF whose hash it prints, whatever the files are called');
  assert(g.ignored.length === 2, 'files: junk (macOS resource forks, text files) is ignored, not imported');
  const byName = await SI.groupFiles([E1.signedFile, E1.certFile, { name: 'Lone - signed.pdf', bytes: await pdf(['A lone signed file']) }], { getPdfText: nodePdfText });
  assert(byName.groups.length === 2 && byName.groups.filter((x) => x.certificate).length === 1 && byName.groups.find((x) => !x.certificate).signed.name === 'Lone - signed.pdf', 'files: a signed PDF with no certificate stands alone');
  const orphan = await SI.groupFiles([E1.certFile], { getPdfText: nodePdfText });
  assert(orphan.groups.length === 0 && orphan.orphans.length === 1, 'files: a certificate with no signed PDF is reported, not guessed');
  const j = await SI.groupFiles([E1.signedFile, E1.certFile, { name: 'env.json', bytes: Buffer.from(JSON.stringify({ object: 'envelope', id: 'env_8f3kq2xw', status: 'completed', title: 'Northwind SAFE', signers: [] })) }], { getPdfText: nodePdfText });
  assert(j.groups[0].api?.id === 'env_8f3kq2xw', 'files: the API\'s JSON is attached by envelope id');
}

// ======================================================================================== the classifier is reused, and proposals reconcile
const empty = () => { const d = emptyCompany('Example Test, Inc.'); normalizeData(d); return d; };
{
  const a = await analyze(E1);
  const cls = analyzeDocument(a.text);
  assert(cls.type === 'safe' && cls.fields.investor.value === 'Northwind Seed Fund', 'classifier: the existing classifier reads the signed PDF as a SAFE from Northwind Seed Fund');
  const d = empty();
  const prop = proposeChanges(cls.type, cls.fields, d, { filename: 'x.pdf' });
  const r1 = SI.reconcileOne(a, { data: d, proposal: prop });
  assert(r1.category === 'new' && r1.items > 0, 'reconcile: nothing on record yet -> new');
  const sel = defaultSelection(prop);
  const res = applyChanges(d, prop, { selected: sel, confirmed: true, by: 'alice@x.test', docId: 'sgi_test' });
  assert(res.ledgerEntryIds.length === 1 && d.ledger.some((t) => t.importedFrom === 'sgi_test'), 'apply: the existing apply path adds the ledger entry and tags where it came from');
  const r2 = SI.reconcileOne(a, { data: d, proposal: proposeChanges(cls.type, cls.fields, d) });
  assert(r2.category === 'matched' && r2.links.ledger.length === 1 && r2.links.ledger[0].txId === res.ledgerEntryIds[0], 'reconcile: after it is applied, the same envelope matches the ledger entry and links to it');
  assert(r2.links.stakeholders.length === 0 || r2.links.stakeholders.every((l) => l.stakeholderId), 'reconcile: stakeholder links carry ids');
  const link = d.stakeholders.find((s) => s.name === 'Northwind Seed Fund');
  const withLink = SI.stakeholderLinks(d, [{ name: 'Someone Else', email: '' }, { name: link.name, email: '' }]);
  assert(withLink.length === 1 && withLink[0].stakeholderId === link.id && withLink[0].by === 'name', 'links: a signer who is already a stakeholder is found by name (or by email)');
  const log = []; SI.recordLinks(d, { importId: 'sgi_test', envelopeId: a.envelope.id, stakeholders: [link.id, link.id], ledger: res.ledgerEntryIds, by: 'alice@x.test' });
  SI.recordLinks(d, { importId: 'sgi_test', envelopeId: a.envelope.id, stakeholders: [link.id], ledger: res.ledgerEntryIds });
  assert(d.signedLinks.length === 2 && SI.linksFor(d, 'sgi_test').length === 2 && !log.length, 'links: recorded once each, never duplicated');
  const ex = [SI.summaryOf(SI.buildRecord(a, { id: 'sgi_old', importedBy: 'a@x.test', importedAt: NOW, via: 'upload' }), { status: 'filed', sourceKey: a.sourceKey })];
  assert(SI.reconcileOne(a, { data: empty(), existing: ex, proposal: prop }).category === 'duplicate', 'dedupe: the same source and envelope id is a duplicate');
  const sameBytesElsewhere = await analyze(E1, { source: 'https://other.example.test' });
  assert(sameBytesElsewhere.sourceKey !== a.sourceKey && SI.reconcileOne(sameBytesElsewhere, { data: empty(), existing: ex, proposal: prop }).category === 'duplicate', 'dedupe: the same file hash is a duplicate even from another source');
  assert(SI.reconcileOne(a, { data: empty(), seen: [{ sourceKey: a.sourceKey, sha256: a.files.signed.sha256 }], proposal: prop }).category === 'duplicate', 'dedupe: twice in one batch is a duplicate of the first');
  const bad = await analyze(E1, { signed: { name: 'x - signed.pdf', bytes: Buffer.concat([E1.signed, Buffer.from(' ')]) } });
  assert(SI.reconcileOne(bad, { data: empty(), proposal: prop }).category === 'unverified', 'reconcile: a hash mismatch is unverified, not silently new');
  const conflictProp = { items: [{ id: 'x', conflict: 'The cap differs.', same: false, ledger: true }] };
  assert(SI.reconcileOne(a, { data: empty(), proposal: conflictProp }).category === 'conflict', 'reconcile: a proposal that contradicts the record is a conflict');
  const sum = SI.summarize([{ category: 'new', analysis: a }, { category: 'unverified', analysis: bad }, { category: 'duplicate', analysis: a }, { category: 'conflict', analysis: a }, { category: 'matched', analysis: a }]);
  assert(sum.total === 5 && sum.new === 1 && sum.unverified === 1 && sum.duplicate === 1 && sum.conflict === 1 && sum.matched === 1 && sum.mismatch === 1, 'summary: matched / new / conflicts / duplicates / unverified, and how many are mismatches');
}

// ======================================================================================== SSRF guard
{
  const E = (o = {}) => ({ ...o });
  const reject = (url, env = {}) => { try { Pull.parseSourceUrl(url, env); return null; } catch (e) { return e.code; } };
  assert(reject('http://sign.example.test') === 'https_required' && reject('ftp://sign.example.test') === 'https_required' && reject('file:///etc/passwd') === 'https_required', 'ssrf: only https');
  for (const u of ['https://localhost', 'https://127.0.0.1', 'https://10.1.2.3', 'https://192.168.1.5', 'https://172.16.0.9', 'https://169.254.169.254', 'https://[::1]', 'https://[fd00::1]', 'https://[fe80::1]', 'https://[::ffff:127.0.0.1]', 'https://[::ffff:7f00:1]', 'https://100.64.0.1', 'https://0.0.0.0', 'https://metadata.internal', 'https://printer.local', 'https://2130706433', 'https://0x7f000001', 'https://017700000001'])
    assert(reject(u) === 'private_address', 'ssrf: refuses ' + u);
  assert(reject('https://user:pw@sign.example.test') === 'invalid_request' && reject('https://sign.example.test:8443') === 'port_not_allowed' && reject('') === 'invalid_request' && reject('not a url') === 'invalid_request', 'ssrf: no credentials in the address, port 443 only, and it must be an address');
  assert(Pull.parseSourceUrl('https://Sign.Example.test/some/path?x=1#y').origin === 'https://sign.example.test', 'ssrf: only the origin is kept (a typed path never reaches the request)');
  assert(!Pull.privateUrlsAllowed({}) && Pull.privateUrlsAllowed({ SIGNED_IMPORT_ALLOW_PRIVATE_URLS: '1' }) && Pull.privateUrlsAllowed({ SIGNED_IMPORT_ALLOW_PRIVATE_URLS: 'true' }) && !Pull.privateUrlsAllowed({ SIGNED_IMPORT_ALLOW_PRIVATE_URLS: '0' }), 'ssrf: private addresses need the operator\'s SIGNED_IMPORT_ALLOW_PRIVATE_URLS flag');
  const allow = { SIGNED_IMPORT_ALLOW_PRIVATE_URLS: '1' };
  assert(reject('http://127.0.0.1:3000', allow) === null && reject('https://10.0.0.5', allow) === null && reject('http://sign.internal:8080', allow) === null, 'ssrf: with the flag a private http address is allowed');
  assert(reject('https://user:pw@10.0.0.5', allow) === 'invalid_request', 'ssrf: even with the flag credentials in the address are refused');
  const KEY = 'sdk_' + 'a'.repeat(40);
  const open = (url, o = {}) => Pull.openSource({ url, apiKey: KEY }, o).then(() => null, (e) => e.code);
  assert(await open('https://rebind.example.test', { lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }] }) === 'private_address', 'ssrf: a name that resolves to ANY private address is refused (DNS rebinding)');
  assert(await open('https://rebind.example.test', { lookup: async () => [{ address: '169.254.169.254', family: 4 }] }) === 'private_address', 'ssrf: a name that resolves to the cloud metadata address is refused');
  assert(await open('https://rebind.example.test', { lookup: async () => { throw new Error('ENOTFOUND'); } }) === 'unreachable', 'ssrf: an unresolvable name is reported plainly');
  assert(await open('https://rebind.example.test', { env: allow, lookup: async () => [{ address: '10.0.0.7', family: 4 }], transport: async () => ({ status: 200, body: Buffer.from('{"key":{"name":"k"}}'), headers: {} }) }) === null, 'ssrf: the same name is allowed when the operator allows private addresses');
  assert(await Pull.openSource({ url: 'https://sign.example.test', apiKey: 'nope' }).then(() => null, (e) => e.code) === 'bad_key', 'key: a malformed key is refused before any request');

  // the connection is pinned to the address that was checked, and only GETs to the read paths are made
  const calls = [];
  const transport = async (target, pin, path, headers) => {
    calls.push({ host: target.hostname, ip: pin.address, path, headers });
    if (path.startsWith('/api/v1/me')) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ key: { name: 'readonly', scope: 'read' } })) };
    if (path.startsWith('/api/v1/envelopes?')) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ object: 'list', data: [{ object: 'envelope', id: 'env_8f3kq2xw', title: 'Northwind SAFE', status: 'completed', completedAt: '2025-05-02T14:22:10Z', secret: 'DROP-ME', signers: [{ name: 'Dana', email: 'd@x.test', role: 'signer', metadata: { leak: 1 } }] }, { object: 'envelope', id: 'env_draft0001', status: 'draft' }], nextCursor: 'c2' })) };
    if (/\/files\/signed$/.test(path)) return { status: 200, headers: {}, body: E1.signed };
    if (/\/files\/certificate$/.test(path)) return { status: 200, headers: {}, body: Buffer.from('<html>not a pdf</html>') };
    if (/\/events$/.test(path)) return { status: 404, headers: {}, body: Buffer.from('{}') };
    return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ object: 'envelope', id: 'env_8f3kq2xw', title: 'Northwind SAFE', status: 'completed', signers: [] })) };
  };
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const src = await Pull.openSource({ url: 'https://sign.example.test/ignored/path', apiKey: KEY }, { lookup, transport });
  const page = await src.list({});
  assert(page.envelopes.length === 1 && page.envelopes[0].id === 'env_8f3kq2xw' && page.nextCursor === 'c2' && !JSON.stringify(page).includes('DROP-ME') && !JSON.stringify(page).includes('leak'), 'pull: lists completed envelopes only, and keeps only the fields it uses');
  assert(calls[0].path.includes('status=completed') && calls.every((c) => c.ip === '93.184.216.34' && c.host === 'sign.example.test' && c.headers.authorization === `Bearer ${KEY}`), 'pull: the connection is pinned to the checked address, with the key only in the Authorization header');
  assert((await src.file('env_8f3kq2xw', 'signed')).equals(E1.signed), 'pull: the signed PDF arrives byte for byte');
  assert(await src.file('env_8f3kq2xw', 'certificate').then(() => 'ok', (e) => e.code) === 'source_error', 'pull: something that is not a PDF is refused');
  assert((await src.events('env_8f3kq2xw')).length === 0, 'pull: an audit trail the key cannot read is not fatal');
  assert(await src.file('../../etc/passwd', 'signed').then(() => 'ok', (e) => e.code) === 'invalid_request' && await src.envelope('a b').then(() => 'ok', (e) => e.code) === 'invalid_request', 'pull: an envelope id cannot be used to reach another path');
  assert(await src.file('env_8f3kq2xw', 'source').then(() => 'ok', (e) => e.code) === 'invalid_request', 'pull: only the signed file and the certificate can be asked for');
  for (const [st, code] of [[401, 'source_unauthorized'], [403, 'source_forbidden'], [404, 'source_not_found'], [429, 'source_rate_limited'], [302, 'redirect'], [500, 'source_error']]) {
    const s = await Pull.openSource({ url: 'https://sign.example.test', apiKey: KEY }, { lookup, transport: async () => ({ status: st, headers: { location: 'http://169.254.169.254/' }, body: Buffer.from('SECRET-REMOTE-BODY ' + KEY) }) });
    const e = await s.me().then(() => null, (x) => x);
    assert(e?.code === code && !e.message.includes('SECRET-REMOTE-BODY') && !e.message.includes(KEY), `pull: a ${st} answer is "${code}" and neither the remote body nor the key is echoed`);
  }
  assert(calls.every((c) => /^\/api\/v1\//.test(c.path)), 'pull: every request went to /api/v1');
}

// ======================================================================================== the server: roles, storage, dedupe, provenance, packages
{
  const ORIGIN = 'https://equity.example.test';
  const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
  const keys = loadKeys(env); const store = new MemoryAccountStore(); let clock = NOW;
  const client = () => {
    const c = { cookie: '' };
    c.call = async (method, path, body, { raw, type, origin = ORIGIN } = {}) => {
      const h = {}; if (method !== 'GET') { h['content-type'] = type || 'application/json'; h.origin = origin; } if (c.cookie) h.cookie = 'account_session=' + c.cookie;
      const res = await handleAccount(new Request('https://equity.example.test/api/account' + path, { method, headers: h, body: method === 'GET' ? undefined : (raw || JSON.stringify(body ?? {})) }), env, { store, now: clock });
      const sc = res.headers.get('set-cookie'); const val = sc?.match(/^account_session=([^;]*)/)?.[1]; if (val !== undefined) c.cookie = val;
      const buf = Buffer.from(await res.arrayBuffer()); let out = {}; try { out = JSON.parse(buf.toString('utf8')); } catch { /* binary */ }
      return { status: res.status, body: out, bytes: buf, headers: res.headers };
    };
    return c;
  };
  const A = client(), AD = client(), V = client(), B = client(), M = client(), HOLDER = client();
  for (const [c, n] of [[A, 'alice'], [AD, 'adam'], [V, 'vera'], [B, 'bob'], [M, 'mallory']]) await c.call('POST', '/signup', { name: n, email: n + '@x.test', password: n + '-password-1' });
  const CO = (await A.call('POST', '/companies', { name: 'Acme, Inc.', data: emptyCompany('Acme, Inc.') })).body.company.id;
  const OTHER = (await B.call('POST', '/companies', { name: 'Bobco', data: emptyCompany('Bobco') })).body.company.id;
  await store.putMembership({ userId: (await store.getUserByEmail('vera@x.test')).id, companyId: CO, role: 'viewer', createdAt: NOW });
  await store.putMembership({ userId: (await store.getUserByEmail('adam@x.test')).id, companyId: CO, role: 'admin', createdAt: NOW });
  const base = `/companies/${CO}/signed-imports`;
  const putRaw = (c, co, sid, kind, bytes) => c.call('PUT', `/companies/${co}/signed-imports/${sid}/file/${kind}`, null, { raw: bytes, type: 'application/octet-stream' });
  const stageOne = async (c, e, claims = {}, co = CO) => {
    const b = await c.call('POST', `/companies/${co}/signed-imports/begin`, {}); if (b.status !== 200) return { begin: b };
    const id = b.body.id; const up1 = await putRaw(c, co, id, 'signed', e.signed); if (e.cert) await putRaw(c, co, id, 'certificate', e.cert);
    const st = await c.call('POST', `/companies/${co}/signed-imports/${id}/stage`, { filename: e.signedFile.name, certificateFilename: e.certFile.name, via: 'upload', sourceUrl: 'https://sign.example.test', ...claims });
    return { id, up1, stage: st };
  };

  // ---- roles
  let r = await V.call('POST', `${base}/begin`, {}); assert(r.status === 403, 'roles: a viewer cannot start an import');
  r = await M.call('POST', `${base}/begin`, {}); assert(r.status === 404, 'roles: a non-member gets 404, nothing revealed');
  r = await HOLDER.call('POST', `${base}/begin`, {}); assert(r.status === 401, 'roles: a holder portal user has no company session');
  r = await A.call('POST', `${base}/begin`, {}, { origin: 'https://evil.example.test' }); assert(r.status === 403, 'roles: Origin-checked like every state-changing call');
  r = await V.call('POST', `${base}/pull`, { op: 'list', url: 'https://sign.example.test', apiKey: 'sdk_' + 'b'.repeat(40) }); assert(r.status === 403, 'roles: a viewer cannot pull from another instance');
  r = await M.call('POST', `${base}/pull`, { op: 'list', url: 'https://sign.example.test', apiKey: 'sdk_' + 'b'.repeat(40) }); assert(r.status === 404, 'roles: a non-member cannot pull');
  const KEYSTR = 'sdk_' + 'k9'.repeat(20);
  r = await A.call('POST', `${base}/pull`, { op: 'list', url: 'http://sign.example.test', apiKey: KEYSTR }); assert(r.status === 400 && r.body.error === 'https_required' || r.status === 400, 'pull route: an http address is refused');
  r = await A.call('POST', `${base}/pull`, { op: 'list', url: 'https://169.254.169.254', apiKey: KEYSTR }); assert(r.status === 400 && !JSON.stringify(r.body).includes(KEYSTR), 'pull route: a private address is refused and the key is not echoed');
  r = await AD.call('POST', `${base}/pull`, { op: 'delete', url: 'https://sign.example.test', apiKey: KEYSTR }); assert(r.status === 400, 'pull route: only list, envelope and file are known operations (nothing can write to the source)');

  // ---- stage one: bytes go in raw, the server verifies, provenance comes from the session
  const s1 = await stageOne(AD, E1, { importedBy: 'forged@evil.test', importedAt: '1999-01-01', verification: { status: 'verified' } });
  assert(s1.stage.status === 200 && s1.stage.body.status === 'pending' && s1.stage.body.import.verification.status === 'verified', 'stage: an admin stages an envelope and the server verifies it itself');
  const imp1 = s1.stage.body.import;
  assert(imp1.importedBy === 'adam@x.test' && imp1.importedAt === new Date(NOW).toISOString() && imp1.sha256 === sha(E1.signed), 'provenance: importer and time come from the session and the clock, not from the request; the hash is Node crypto\'s');
  const full = (await A.call('GET', `${base}/${s1.id}`)).body.import;
  assert(full.provenance.sourceUrl === 'https://sign.example.test' && full.provenance.envelopeId === 'env_8f3kq2xw' && full.provenance.sha256 === sha(E1.signed) && full.provenance.certificateSha256 === sha(E1.cert) && full.provenance.via === 'upload' && full.provenance.importedBy === 'adam@x.test', 'provenance: source URL, envelope id, both hashes, importer, time and route are all recorded');
  assert(full.envelope.signers.length === 2 && full.envelope.signers[0].ip === '203.0.113.7' && full.status === 'pending', 'record: signers with email, time and IP are kept');
  // a lying browser cannot make a mismatch verified
  const E3 = await envelope('env_tamper01', 'Tampered Agreement');
  const tamperedE = { ...E3, signed: Buffer.concat([E3.signed, Buffer.from(' ')]) }; tamperedE.signedFile = { name: 'Tampered - signed.pdf', bytes: tamperedE.signed };
  const sBad = await stageOne(A, tamperedE, { verification: { status: 'verified' }, text: 'forged' });
  assert(sBad.stage.body.import?.verification.status === 'hash_mismatch', 'verify: the server re-checks the hash; a mismatch is flagged however the request describes it');

  // ---- immutable once staged
  r = await putRaw(A, CO, s1.id, 'signed', E2.signed); assert(r.status === 409, 'immutable: the original cannot be replaced after it is staged');
  r = await A.call('POST', `${base}/${s1.id}/stage`, {}); assert(r.status === 409, 'immutable: it cannot be staged twice');
  r = await putRaw(A, OTHER, s1.id, 'signed', E1.signed); assert(r.status === 403 || r.status === 404, 'isolation: another company cannot write to this import id');
  r = await B.call('GET', `/companies/${OTHER}/signed-imports/${s1.id}`); assert(r.status === 404, 'isolation: another company cannot read it by id');
  r = await putRaw(A, CO, 'sgi_nonexistent', 'signed', E1.signed); assert(r.status === 404, 'files: an unknown import id is refused');
  const b2 = await A.call('POST', `${base}/begin`, {}); r = await putRaw(A, CO, b2.body.id, 'signed', Buffer.from('MZ not a pdf')); assert(r.status === 400, 'files: only PDFs are accepted');
  r = await putRaw(A, CO, b2.body.id, 'bogus', E1.signed); assert(r.status >= 400, 'files: only the signed file and the certificate have slots');
  await A.call('POST', `${base}/${b2.body.id}/stage`, {}); // no file yet -> refused
  r = await A.call('POST', `${base}/${b2.body.id}/stage`, {}); assert(r.status === 409, 'stage: needs the signed PDF first');

  // ---- dedupe
  const dup1 = await stageOne(A, E1); assert(dup1.stage.body.status === 'duplicate' && dup1.stage.body.existing?.id === s1.id, 'dedupe: the same source and envelope id is skipped with a notice, naming what it matches');
  const dup2 = await stageOne(A, E1, { sourceUrl: 'https://another.example.test' }); assert(dup2.stage.body.status === 'duplicate', 'dedupe: the same file hash from another source is also skipped');
  assert(Object.values(store.d.signedImports).filter((x) => x.status === 'uploading').length === 1, 'dedupe: a skipped upload leaves no stored bytes behind');

  // ---- the batch, the pending import and accept
  const s2 = await stageOne(A, E2);
  r = await V.call('POST', `${base}/batch`, { ids: [s1.id] }); assert(r.status === 403, 'batch: a viewer cannot stage');
  r = await A.call('POST', `${base}/batch`, { ids: [] }); assert(r.status === 400, 'batch: needs at least one envelope');
  r = await A.call('POST', `${base}/batch`, { ids: ['sgi_nope'] }); assert(r.status === 404 || r.status === 409, 'batch: unknown ids are refused');
  r = await A.call('POST', `${base}/batch`, { ids: [s1.id, s2.id, sBad.id] });
  assert(r.status === 200 && r.body.count === 3 && r.body.importId, 'batch: three envelopes become one pending import');
  const PID = r.body.importId;
  const pend = (await A.call('GET', `/companies/${CO}/imports`)).body.imports;
  assert(pend.length === 1 && pend[0].kind === 'signed' && pend[0].counts.envelopes === 3, 'pending: it shows in the pending imports list as kind "signed"');
  const pdet = (await A.call('GET', `/companies/${CO}/imports/${PID}`)).body;
  assert(pdet.payload.ids.length === 3, 'pending: the pending import names its envelopes');
  r = await V.call('GET', `${base}`); assert(r.status === 200 && r.body.imports.length === 0, 'viewer: sees nothing while imports are only staged');
  r = await V.call('GET', `${base}/${s1.id}`); assert(r.status === 404, 'viewer: cannot open a staged import');
  r = await V.call('GET', `${base}/${s1.id}/file/signed`); assert(r.status === 404, 'viewer: cannot download a staged original');
  r = await V.call('POST', `/companies/${CO}/imports/${PID}/accept`, { keep: [s1.id] }); assert(r.status === 403, 'accept: a viewer cannot accept');
  assert(Object.values(store.d.signedImports).every((x) => x.status !== 'filed'), 'accept: nothing is filed before an owner or admin accepts');
  r = await AD.call('POST', `/companies/${CO}/imports/${PID}/accept`, { keep: [s1.id, s2.id] });
  assert(r.status === 200, 'accept: an admin accepts');
  const rows = store.d.signedImports;
  assert(rows[s1.id].status === 'filed' && rows[s2.id].status === 'filed' && !rows[sBad.id], 'accept: ticked ones are filed, the one left out is deleted');
  assert((await A.call('GET', `/companies/${CO}/imports`)).body.imports.length === 0, 'accept: the pending import is gone');
  const list = (await V.call('GET', base)).body.imports;
  assert(list.length === 2 && list.every((x) => x.status === 'filed'), 'viewer: now sees the filed imports');
  const again = await stageOne(A, tamperedE); assert(again.stage.status === 200, 'dedupe: a deleted (not kept) envelope can be imported again');

  // ---- originals byte for byte, encrypted at rest
  for (const [kind, want] of [['signed', E1.signed], ['certificate', E1.cert]]) {
    const d = await V.call('GET', `${base}/${s1.id}/file/${kind}`);
    assert(d.status === 200 && d.bytes.equals(want) && sha(d.bytes) === sha(want), `originals: the ${kind} file downloads byte for byte (SHA-256 ${sha(want).slice(0, 10)})`);
  }
  const row = store.d.signedImports[s1.id];
  const raw = Buffer.from(row.signed.ciphertext, 'base64');
  assert(!raw.includes(Buffer.from('%PDF-')) && !raw.includes(Buffer.from('Northwind')), 'at rest: the stored file is ciphertext, not the PDF');
  assert(!JSON.stringify(store.d.signedImports).includes('Northwind Seed Fund') && !JSON.stringify(store.d.signedImports).includes('203.0.113.7') && !JSON.stringify(store.d.signedImports).includes('sign.example.test'), 'at rest: the record (title, signers, IPs, source) is ciphertext too');
  assert(decryptBytes(keys, CO, row.signed, `signed-import:${s1.id}:signed`).equals(E1.signed), 'at rest: decrypting with the right company and import id returns the original bytes');
  let wrong = 0; for (const [co, sc] of [[OTHER, `signed-import:${s1.id}:signed`], [CO, `signed-import:${s2.id}:signed`], [CO, `signed-import:${s1.id}:certificate`], [CO, '']]) { try { decryptBytes(keys, co, row.signed, sc); } catch { wrong++; } }
  assert(wrong === 4, 'at rest: another company, another import, the other file slot or no scope cannot decrypt it');
  assert(row.sourceKey && !row.sourceKey.includes('env_') && /^[0-9a-f]{64}$/.test(row.sourceKey), 'at rest: the dedupe key is a hash, not a readable address or id');

  // ---- audit never holds the key or the bytes
  const audits = JSON.stringify(store.d.audit || store.d.auditLog || []);
  assert(!audits.includes(KEYSTR) && audits.includes('signed_import.staged') && audits.includes('signed_import.filed'), 'audit: staging and filing are logged; no API key appears');

  // ---- discard deletes everything staged
  const s3 = await stageOne(A, await envelope('env_zz00zz00', 'Third')); const b3 = (await A.call('POST', `${base}/batch`, { ids: [s3.id] })).body;
  r = await AD.call('DELETE', `/companies/${CO}/imports/${b3.importId}`); assert(r.status === 200 && !store.d.signedImports[s3.id], 'discard: the staged originals are deleted');

  // ---- pull through the server, with a fake source (private addresses are not reachable from here; the transport is injected)
  const sent = []; const tr = async (t, pin, path, headers) => { sent.push({ path, headers, ip: pin.address }); return path.startsWith('/api/v1/me') ? { status: 200, headers: {}, body: Buffer.from('{"key":{"name":"ro","scope":"read"}}') } : { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ object: 'list', data: [], nextCursor: null })) }; };
  const pr = await pullFromSource(store, { user: await store.getUserByEmail('alice@x.test') }, CO, { op: 'list', url: 'https://sign.example.test', apiKey: KEYSTR }, NOW, { env, lookup: async () => [{ address: '93.184.216.34', family: 4 }], transport: tr });
  assert(pr.json.origin === 'https://sign.example.test' && pr.json.key.name === 'ro' && sent.every((s) => s.headers.authorization === `Bearer ${KEYSTR}`), 'pull: an owner pulls through the server with the key in the Authorization header only');
  const pullAudit = JSON.stringify(store.d.audit || store.d.auditLog || []);
  assert(pullAudit.includes('signed_import.pull') && !pullAudit.includes(KEYSTR) && !JSON.stringify(store.d).includes(KEYSTR), 'pull: the key is never stored, logged or audited');
  await pullFromSource(store, { user: await store.getUserByEmail('vera@x.test') }, CO, { op: 'list', url: 'https://sign.example.test', apiKey: KEYSTR }, NOW, { env, lookup: async () => [{ address: '93.184.216.34', family: 4 }], transport: tr }).then(() => assert(false, 'pull: a viewer is refused at the service layer'), (e) => assert(e.status === 403, 'pull: a viewer is refused at the service layer'));

  // ---- package inclusion
  const summaries = (await A.call('GET', base)).body.imports.filter((x) => x.status === 'filed');
  const data = empty(); const st = store.d.signedImports;
  const fakeFiled = [...summaries, { ...summaries[0], id: 'sgi_unverified', title: 'Tampered', verification: { status: 'hash_mismatch', label: 'Hash mismatch' }, hasCertificate: true }];
  const files = { [s1.id]: { signed: E1.signed, certificate: E1.cert }, [s2.id]: { signed: E2.signed, certificate: E2.cert }, sgi_unverified: { signed: tamperedE.signed, certificate: E1.cert } };
  const viaApi = async (id, kind) => new Uint8Array((await A.call('GET', `${base}/${id}/file/${kind}`)).bytes);
  const cat = buildCatalog({ data, asOf: '2026-12-04', today: '2026-12-04', html: () => '<p>x</p>', csv: () => 'a', ocf: () => '{}', uploads: [], envelopes: [], signedImports: fakeFiled.map((s) => ({ ...s, holderIds: [] })), loadImported: async (id, kind) => (id === 'sgi_unverified' ? new Uint8Array(files[id][kind]) : viaApi(id, kind)) });
  const imported = cat.entries.filter((e) => e.source === 'signed');
  assert(imported.length === 6 && imported.every((e) => e.group === 'Signed documents (imported)' && e.mime === 'application/pdf'), 'package: each imported envelope offers its signed PDF and its certificate in the catalog');
  const flagged = imported.filter((e) => /Hash mismatch/.test(e.title));
  assert(flagged.length === 2 && flagged.every((e) => !e.signed) && imported.filter((e) => e.signed).length === 4, 'package: one that did not verify says so in its title and is not counted as a signed document');
  assert(imported.every((e) => /imported/.test(e.title)) && imported.some((e) => /from sign\.example\.test/.test(e.title)), 'package: titles say where each came from');
  const built = await buildPackage({ pkg: { id: 'pkg_1', name: 'Diligence', recipient: { name: 'Dana' } }, entries: imported, company: { name: 'Acme, Inc.' }, preparedBy: 'alice@x.test', now: NOW });
  const zip = await readZipEntries(new Uint8Array(built.zip), { maxEntryBytes: 30 * 1024 * 1024 });
  const inZip = (bytes) => zip.some((z) => Buffer.from(z.bytes).equals(bytes));
  assert(inZip(E1.signed) && inZip(E1.cert) && inZip(E2.signed) && inZip(E2.cert) && inZip(tamperedE.signed), 'package: the zip holds the original signed PDFs and their certificates byte for byte');
  assert(JSON.stringify(built.manifest).includes(sha(E1.signed)) && JSON.stringify(built.manifest).includes(sha(E1.cert)), 'package: the manifest lists the SHA-256 of each file');
  assert(JSON.stringify(built.manifest).includes('Hash mismatch'), 'package: the manifest keeps the unverified flag in the title');

  // ---- deleting the company deletes its signed imports
  await B.call('DELETE', `/companies/${OTHER}`);
  assert(Object.keys(store.d.signedImports).length > 0, 'delete: another company\'s deletion leaves this company\'s imports alone');
  await A.call('DELETE', `/companies/${CO}`); assert(Object.keys(store.d.signedImports || {}).length === 0, 'delete: deleting the company deletes its signed imports');
}

// ======================================================================================== settle is idempotent
{
  const store = new MemoryAccountStore();
  const res = await settleSignedBatch(store, { user: { id: 'u1' } }, 'co1', 'imp1', ['sgi_x', 'sgi_y'], []);
  assert(res.filed === 0 && res.dropped === 0, 'settle: ids that no longer exist are skipped (safe to repeat)');
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
