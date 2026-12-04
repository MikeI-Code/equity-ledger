// Signed envelopes imported from another SignuDoc instance: the server half (SIGNED-IMPORT.md). No HTTP here: ../accounts.js serves it.
//  - The original signed PDF and the certificate are stored as received, each its own AES-256-GCM ciphertext per company, with the
//    company and import id in the associated data. A file is stored once and never rewritten (a stored import is immutable).
//  - The server re-reads the certificate and re-computes the SHA-256 itself (Node crypto): the verification status in the record is
//    this server's, not the browser's. Provenance (importer, time) is set here from the session, never taken from the request.
//  - Re-importing is a skip: the same source and envelope id, or the same signed file hash, is refused by two unique keys in the store.
//  - Staged imports wait in a normal pending import (kind 'signed') until an owner or admin accepts; accepting files the originals,
//    discarding deletes them. Viewers can read and download filed imports only.
import { newId } from '../portal/crypto.js';
import { encryptBytes, decryptBytes } from './datakey.js';
import { AccountError, requireRole, ROLES, validId } from './service.js';
import { SignedDuplicateError } from './store.js';
import { stagePending } from './mcp.js';
import { analyzeEnvelope, buildRecord, summaryOf, looksLikePdf, SignedImportError, MAX_FILE_BYTES } from '../../../src/signedImport.js';
import { openSource, slimEnvelope, PullError } from './signedPull.js';

export { MAX_FILE_BYTES };
export const MAX_SIGNED_IMPORTS = 500;
export const MAX_BATCH = 200;
const WRITE = ['owner', 'admin'];
const DAY = 24 * 3600 * 1000;
const bad = (m, code = 'invalid_request') => new AccountError(400, code, m);
const audit = (store, a, now) => store.addAudit({ companyId: a.companyId, userId: a.userId, action: a.action, detail: a.detail || {}, at: now });
const scope = (id, kind) => `signed-import:${id}:${kind}`;
const KINDS = { signed: 'signed', certificate: 'cert' };

// The text layer of a PDF, in Node (pdf.js). Image-only pages give no text here; the browser reads those with text recognition.
let pdfjs;
export async function nodePdfText(bytes, { maxPages = 80, maxChars = 400000 } = {}) {
  pdfjs ||= await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: Uint8Array.from(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  let timer; const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Reading the PDF took too long.')), 30000); });
  try {
    const pdf = await Promise.race([task.promise, timeout]);
    const parts = []; let n = 0;
    for (let p = 1; p <= Math.min(pdf.numPages, maxPages) && n < maxChars; p++) {
      const page = await pdf.getPage(p), content = await page.getTextContent();
      const s = content.items.map((i) => i.str + (i.hasEOL ? '\n' : ' ')).join(''); parts.push(s); n += s.length; page.cleanup();
    }
    return parts.join('\n\n').slice(0, maxChars);
  } finally { clearTimeout(timer); task.destroy().catch(() => {}); }
}

const dec = (keys, companyId, row, which, id) => decryptBytes(keys, companyId, row[which], scope(id, which === 'signed' ? 'signed' : which === 'cert' ? 'certificate' : 'record'));
const readRec = (keys, companyId, row) => JSON.parse(dec(keys, companyId, row, 'rec', row.id).toString('utf8'));
const checkId = (id) => { if (!validId(id)) throw new AccountError(404, 'not_found', 'Signed import not found.'); return id; };
const publicRow = (row, rec) => ({ ...summaryOf(rec, row), sourceKey: row.sourceKey });

// 1. Reserve an id for an envelope whose files are about to arrive. The server makes the id, so a client cannot aim at another company's row.
export async function beginSignedImport(store, auth, companyId, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  await store.purgeSignedUploads(companyId, now - DAY);
  if ((await store.listSignedImports(companyId)).length >= MAX_SIGNED_IMPORTS) throw bad(`A company can keep at most ${MAX_SIGNED_IMPORTS} imported signed documents.`);
  const id = newId('sgi');
  await store.putSignedImport({ id, companyId, status: 'uploading', sourceKey: null, sha256: null, size: null, createdAt: now, updatedAt: now, filedAt: null, signed: null, cert: null, rec: null });
  return { id };
}

// 2. The original bytes, raw. Allowed only while the row is still 'uploading'; once staged the originals cannot be replaced.
export async function putSignedFile(store, keys, auth, companyId, sid, kind, bytes, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  checkId(sid);
  if (!KINDS[kind]) throw bad('The file is the signed PDF or the certificate.');
  const row = await store.getSignedImport(companyId, sid);
  if (!row) throw new AccountError(404, 'not_found', 'Signed import not found. Start it again.');
  if (row.status !== 'uploading') throw new AccountError(409, 'immutable', 'These files are already stored and cannot be replaced.');
  if (!bytes || !bytes.length) throw bad('The file is empty.');
  if (bytes.length > MAX_FILE_BYTES) throw new AccountError(413, 'payload_too_large', 'Files may be at most 25 MB.');
  if (!looksLikePdf(bytes)) throw bad('Only PDF files can be imported.', 'unsupported_file');
  await store.putSignedImport({ ...row, [KINDS[kind]]: encryptBytes(keys, companyId, bytes, scope(sid, kind)), updatedAt: now });
  return { id: sid, kind, size: bytes.length };
}

// 3. Verify (here, independently of the browser), record provenance, dedupe, and park it as 'pending'.
// -> { status: 'pending', import: summary } | { status: 'duplicate', existing: summary|null }
export async function stageSignedImport(store, keys, auth, companyId, sid, claims = {}, now = Date.now(), { getPdfText = nodePdfText } = {}) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  checkId(sid);
  const row = await store.getSignedImport(companyId, sid);
  if (!row) throw new AccountError(404, 'not_found', 'Signed import not found. Start it again.');
  if (row.status !== 'uploading') throw new AccountError(409, 'immutable', 'This import is already staged.');
  if (!row.signed) throw new AccountError(409, 'file_missing', 'Upload the signed PDF first.');
  const via = claims.via === 'pull' ? 'pull' : 'upload';
  const sourceUrl = String(claims.sourceUrl || '').slice(0, 300);
  const signedBytes = decryptBytes(keys, companyId, row.signed, scope(sid, 'signed'));
  const certBytes = row.cert ? decryptBytes(keys, companyId, row.cert, scope(sid, 'certificate')) : null;
  let analysis;
  try {
    analysis = await analyzeEnvelope({ signed: { name: String(claims.filename || 'signed.pdf').slice(0, 200), bytes: signedBytes }, certificate: certBytes ? { name: String(claims.certificateFilename || 'certificate.pdf').slice(0, 200), bytes: certBytes } : null,
      api: claims.api && claims.api.object === 'envelope' ? slimEnvelope(claims.api) : null, events: Array.isArray(claims.events) ? claims.events : null, source: sourceUrl, text: typeof claims.text === 'string' && claims.text.trim() ? claims.text : null, getPdfText, now });
  } catch (e) {
    if (e instanceof SignedImportError) throw new AccountError(422, e.code === 'not_completed' ? 'not_completed' : 'invalid_envelope', e.message);
    throw e;
  }
  const dup = await store.findSignedImport(companyId, { sourceKey: analysis.sourceKey, sha256: analysis.files.signed.sha256 });
  const skip = async (existing) => {
    await store.deleteSignedImport(companyId, sid, { status: 'uploading' });
    let ex = null; if (existing && existing.rec) { try { ex = publicRow(existing, readRec(keys, companyId, existing)); } catch { ex = null; } }
    return { status: 'duplicate', existing: ex ? { ...ex } : null };
  };
  if (dup && dup.id !== sid) return skip(dup);
  const rec = buildRecord(analysis, { id: sid, importedBy: auth.user.email, importedAt: now, via, filename: claims.filename });
  const next = { ...row, status: 'pending', sourceKey: analysis.sourceKey, sha256: analysis.files.signed.sha256, size: signedBytes.length, rec: encryptBytes(keys, companyId, Buffer.from(JSON.stringify({ ...rec, sourceKey: analysis.sourceKey }), 'utf8'), scope(sid, 'record')), updatedAt: now };
  try { await store.putSignedImport(next); }
  catch (e) { if (e instanceof SignedDuplicateError) return skip(e.existingId ? await store.getSignedImport(companyId, e.existingId) : null); throw e; }
  await audit(store, { companyId, userId: auth.user.id, action: 'signed_import.staged', detail: { importId: sid, envelopeId: analysis.envelope.id, via, source: analysis.source.origin, verification: analysis.verification.status, sha256: next.sha256 } }, now);
  return { status: 'pending', import: publicRow(next, rec) };
}

// 4. One pending import for a whole batch, so the review shows the reconciliation of all of it. ids: rows that are 'pending'.
export async function stageBatch(store, keys, auth, companyId, ids, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  if (!Array.isArray(ids) || !ids.length) throw bad('Nothing to review.');
  if (ids.length > MAX_BATCH) throw bad(`Stage at most ${MAX_BATCH} envelopes at a time.`);
  const uniq = [...new Set(ids.map(String))];
  for (const id of uniq) { checkId(id); const row = await store.getSignedImport(companyId, id); if (!row || row.status !== 'pending') throw new AccountError(409, 'not_pending', 'One of these imports is not waiting for review any more.'); }
  const rec = await stagePending(store, keys, { user: auth.user, token: { id: null, name: 'Signed import' } }, companyId, { kind: 'signed', target: 'this_company', payload: { kind: 'signed', ids: uniq }, counts: { envelopes: uniq.length }, extra: { signedImportIds: uniq } }, now);
  return { importId: rec.id, count: uniq.length };
}

// Called by the pending-import resolver: accept files the chosen ones and deletes the rest; discard deletes all. Idempotent.
export async function settleSignedBatch(store, auth, companyId, importId, ids, keep, now = Date.now()) {
  const kept = new Set(keep || []); let filed = 0, dropped = 0;
  for (const id of ids || []) {
    const row = await store.getSignedImport(companyId, id);
    if (!row || row.status !== 'pending') continue;
    if (kept.has(id)) { await store.putSignedImport({ ...row, status: 'filed', filedAt: now, updatedAt: now }); filed++; await audit(store, { companyId, userId: auth.user.id, action: 'signed_import.filed', detail: { importId: id, batch: importId, sha256: row.sha256 } }, now); }
    else { await store.deleteSignedImport(companyId, id, { status: 'pending' }); dropped++; }
  }
  return { filed, dropped };
}

// ---------- reading ----------
export async function listSignedImports(store, keys, auth, companyId, now = Date.now()) {
  const m = await requireRole(store, auth.user.id, companyId, ROLES);
  await store.purgeSignedUploads(companyId, now - DAY);
  const rows = (await store.listSignedImports(companyId)).filter((r) => r.rec && (r.status === 'filed' || (r.status === 'pending' && WRITE.includes(m.role))));
  return { imports: rows.map((r) => publicRow(r, readRec(keys, companyId, r))).sort((a, b) => Date.parse(b.importedAt) - Date.parse(a.importedAt)) };
}
export async function getSignedImport(store, keys, auth, companyId, sid) {
  const m = await requireRole(store, auth.user.id, companyId, ROLES);
  const row = await store.getSignedImport(companyId, checkId(sid));
  if (!row || !row.rec || (row.status !== 'filed' && !WRITE.includes(m.role))) throw new AccountError(404, 'not_found', 'Signed import not found.');
  return { import: { ...readRec(keys, companyId, row), status: row.status, filedAt: row.filedAt } };
}
export async function getSignedImportFile(store, keys, auth, companyId, sid, kind) {
  const m = await requireRole(store, auth.user.id, companyId, ROLES);
  if (!KINDS[kind]) throw new AccountError(404, 'not_found', 'Ask for the signed file or the certificate.');
  const row = await store.getSignedImport(companyId, checkId(sid));
  if (!row || !row.rec || (row.status !== 'filed' && !WRITE.includes(m.role)) || !row[KINDS[kind]]) throw new AccountError(404, 'not_found', 'File not found.');
  const rec = readRec(keys, companyId, row);
  return { bytes: decryptBytes(keys, companyId, row[KINDS[kind]], scope(row.id, kind)), filename: rec.files?.[kind]?.name || (kind === 'signed' ? 'signed.pdf' : 'certificate.pdf') };
}

// ---------- pulling from another instance (owners and admins; read-only against the source) ----------
// op: 'list' {url, apiKey, cursor} | 'envelope' {url, apiKey, envelopeId} | 'file' {url, apiKey, envelopeId, kind}
// -> { json } or { bytes }. The API key lives in this call only.
export async function pullFromSource(store, auth, companyId, body, now = Date.now(), { env = process.env, lookup, transport } = {}) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const op = String(body?.op || '');
  if (!['list', 'envelope', 'file'].includes(op)) throw bad('Unknown request.');
  let src;
  try {
    src = await openSource({ url: body.url, apiKey: body.apiKey }, { env, lookup, transport });
    let out;
    if (op === 'list') { const me = !body.cursor ? await src.me() : null; out = { json: { origin: src.origin, ...(me ? { key: me.key } : {}), ...(await src.list({ cursor: body.cursor })) } }; }
    else if (op === 'envelope') { const e = await src.envelope(body.envelopeId); out = { json: { origin: src.origin, envelope: e, events: await src.events(body.envelopeId) } }; }
    else out = { bytes: await src.file(body.envelopeId, body.kind) };
    await audit(store, { companyId, userId: auth.user.id, action: 'signed_import.pull', detail: { op, source: src.origin, ...(body.envelopeId ? { envelopeId: String(body.envelopeId).slice(0, 128) } : {}), ...(op === 'file' ? { kind: body.kind } : {}) } }, now);
    return out;
  } catch (e) {
    if (e instanceof PullError) throw new AccountError(e.status === 401 ? 400 : e.status, e.code, e.message); // a bad source key is not a bad session: never 401 to the browser
    throw e;
  }
}
