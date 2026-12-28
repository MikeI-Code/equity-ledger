// Uploaded documents (the Documents > Import a document feature). No HTTP here: ../accounts.js serves the routes.
//  - The original file (a PDF or image) is stored server-side as its own AES-256-GCM ciphertext, never inside the
//    company JSON. AAD is "company:<company id>|doc:<document id>:file", so a row copied onto another company or
//    another document id will not decrypt.
//  - The record (filename, type, uploader, sha256, extracted text, the applied fields and their source snippets) is a
//    second ciphertext with AAD "...|doc:<id>:record". Filenames and text are as sensitive as the file.
//  - Viewers may read; only owners and admins upload, update or delete.
import { createHash } from 'node:crypto';
import { newId } from '../portal/crypto.js';
import { encryptBytes, decryptBytes } from './datakey.js';
import { AccountError, requireRole, validId } from './service.js';
import { requireView } from './accessCheck.js';
import { signedElsewhere } from '../../../src/docTypes.js';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_RECORD_BYTES = 3 * 1024 * 1024;
export const MAX_DOCUMENTS = 500;
const WRITE = ['owner', 'admin'];
const bad = (m, code = 'invalid_request') => new AccountError(400, code, m);
const fileScope = (id) => `doc:${id}:file`, recScope = (id) => `doc:${id}:record`;
const audit = (store, a, now) => store.addAudit({ companyId: a.companyId, userId: a.userId, action: a.action, detail: a.detail || {}, at: now });
export const newDocumentId = () => newId('doc');

// what a file must start with: a PDF or a PNG/JPEG image (the browser reads nothing else)
export function sniffType(bytes) {
  const b = Buffer.from(bytes.subarray ? bytes.subarray(0, 8) : bytes.slice(0, 8));
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}
const checkId = (id) => { if (!validId(id)) throw new AccountError(404, 'not_found', 'Document not found.'); return id; };

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** The hash of the file a document has, or '' when it cannot be read any more. */
function fileHash(keys, companyId, row) {
  try { return sha256Of(decryptBytes(keys, companyId, row.file, fileScope(row.id))); } catch { return ''; }
}
// Stores (or replaces) the original file. Creates the row when it does not exist yet.
export async function putDocumentFile(store, keys, auth, companyId, docId, bytes, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  checkId(docId);
  if (!bytes || !bytes.length) throw bad('The file is empty.');
  if (bytes.length > MAX_FILE_BYTES) throw new AccountError(413, 'payload_too_large', 'Files may be at most 25 MB.');
  const type = sniffType(bytes);
  if (!type) throw bad('Only PDF, PNG and JPEG files can be stored.', 'unsupported_file');
  const cur = await store.getDocument(companyId, docId);
  if (!cur && (await store.listDocuments(companyId)).length >= MAX_DOCUMENTS) throw bad(`A company can keep at most ${MAX_DOCUMENTS} uploaded documents.`);
  const enc = encryptBytes(keys, companyId, bytes, fileScope(docId));
  await store.putDocument({ ...(cur || { id: docId, companyId, createdAt: now, rec: null }), id: docId, companyId, file: enc, size: bytes.length, mime: type, updatedAt: now });
  if (cur?.file) {
    const was = fileHash(keys, companyId, cur), is = sha256Of(bytes);
    if (was !== is) await audit(store, { companyId, userId: auth.user.id, action: 'document.file_replaced', detail: { documentId: docId, was, is, size: bytes.length } }, now);
  }
  return { id: docId, size: bytes.length, mime: type };
}

// Stores the record for a document whose file is already stored. `record` is plain JSON.
export async function putDocumentRecord(store, keys, auth, companyId, docId, record, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  checkId(docId);
  const cur = await store.getDocument(companyId, docId);
  if (!cur || !cur.file) throw new AccountError(409, 'file_missing', 'Upload the file before saving its record.');
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw bad('The record must be an object.');
  const bytes = Buffer.from(JSON.stringify({ ...record, id: docId, size: cur.size, mime: cur.mime }), 'utf8');
  if (bytes.length > MAX_RECORD_BYTES) throw new AccountError(413, 'payload_too_large', 'The extracted text is too large to store.');
  const enc = encryptBytes(keys, companyId, bytes, recScope(docId));
  await store.putDocument({ ...cur, rec: enc, updatedAt: now });
  await audit(store, { companyId, userId: auth.user.id, action: cur.rec ? 'document.updated' : 'document.uploaded', detail: { documentId: docId, type: String(record.type || ''), size: cur.size } }, now);
  return { id: docId };
}

const readRecord = (keys, companyId, row) => JSON.parse(decryptBytes(keys, companyId, row.rec, recScope(row.id)).toString('utf8'));
// the list view: every record minus the long text and snippets, plus who signed it with another service (read from the text)
const summary = (rec, row) => ({ id: row.id, filename: rec.filename, type: rec.type, typeLabel: rec.typeLabel, size: row.size, mime: row.mime, uploadedAt: rec.uploadedAt, uploadedBy: rec.uploadedBy, sha256: rec.sha256, applied: rec.applied || [], signedElsewhere: signedElsewhere(rec), status: rec.status || 'filed', formation: rec.formation ? { importId: rec.formation.importId, path: rec.formation.path || '' } : null });

export async function listDocuments(store, keys, auth, companyId) {
  await requireView(store, keys, auth.user.id, companyId, 'documents');
  const rows = (await store.listDocuments(companyId)).filter((r) => r.rec && (r.file || r.hasFile));
  return { documents: rows.map((r) => summary(readRecord(keys, companyId, r), r)).sort((a, b) => b.uploadedAt - a.uploadedAt) };
}
export async function getDocument(store, keys, auth, companyId, docId) {
  await requireView(store, keys, auth.user.id, companyId, 'documents');
  const row = await store.getDocument(companyId, checkId(docId));
  if (!row || !row.rec) throw new AccountError(404, 'not_found', 'Document not found.');
  return { document: { ...readRecord(keys, companyId, row), id: row.id, size: row.size, mime: row.mime } };
}
export async function getDocumentFile(store, keys, auth, companyId, docId) {
  await requireView(store, keys, auth.user.id, companyId, 'documents');
  const row = await store.getDocument(companyId, checkId(docId));
  if (!row || !row.file) throw new AccountError(404, 'not_found', 'Document not found.');
  const rec = row.rec ? readRecord(keys, companyId, row) : {};
  return { bytes: decryptBytes(keys, companyId, row.file, fileScope(row.id)), mime: row.mime || 'application/octet-stream', filename: rec.filename || 'document' };
}
export async function deleteDocument(store, auth, companyId, docId, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const row = await store.getDocument(companyId, checkId(docId));
  if (!row || !(await store.deleteDocument(companyId, row.id))) throw new AccountError(404, 'not_found', 'Document not found.');
  await audit(store, { companyId, userId: auth.user.id, action: 'document.deleted', detail: { documentId: row.id } }, now);
  return { ok: true };
}

// Used by a staged formation import (formationImport.js): the record's status, read and changed without touching the file.
export async function documentStatus(store, keys, companyId, docId) {
  const row = await store.getDocument(companyId, docId);
  if (!row || !row.rec || !row.file) return null;
  const rec = readRecord(keys, companyId, row);
  return { status: rec.status || 'filed', formation: rec.formation || null, sha256: rec.sha256 || '' };
}
export async function setDocumentStatus(store, keys, companyId, docId, status, now = Date.now()) {
  const row = await store.getDocument(companyId, docId);
  if (!row || !row.rec) return false;
  const rec = readRecord(keys, companyId, row);
  if ((rec.status || 'filed') === status) return true;
  await store.putDocument({ ...row, rec: encryptBytes(keys, companyId, Buffer.from(JSON.stringify({ ...rec, status }), 'utf8'), recScope(row.id)), updatedAt: now });
  return true;
}
