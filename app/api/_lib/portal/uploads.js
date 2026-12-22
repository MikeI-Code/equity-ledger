// Files sent in through the holder portal. No HTTP here: ../portal.js serves the routes.
//  - The person and the company come from the signed-in session, never from the request.
//  - An upload is only a proposal: it sits in portal_uploads until an owner or admin accepts it, which copies it into
//    the company's documents. Declining or withdrawing deletes the file and keeps the line, so the sender sees the answer.
//  - The type is read from the file's first bytes, not from its name.
import { createHash } from 'node:crypto';
import { newId } from './crypto.js';
import { PortalError } from './service.js';
import { encryptBytes, decryptBytes } from '../accounts/datakey.js';
import { sniffType, MAX_DOCUMENTS } from '../accounts/documents.js';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // also the most SignuDoc accepts, so an accepted PDF can be sent on
export const MAX_WAITING = 25;                    // files one person may have waiting for review
export const MAX_WAITING_BYTES = 200 * 1024 * 1024;
const EXT = { 'application/pdf': ['.pdf'], 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'] };
const NOT_FOUND = () => new PortalError(404, 'not_found', 'Upload not found.');
const scope = (id, part) => `upload:${id}:${part}`;
const seal = (keys, companyId, id, rec) => encryptBytes(keys, companyId, Buffer.from(JSON.stringify(rec), 'utf8'), scope(id, 'record'));
const open = (keys, row) => JSON.parse(decryptBytes(keys, row.companyId, row.rec, scope(row.id, 'record')).toString('utf8'));
const text = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, n);

// A name that is safe to show and to save: no folders, no control or direction-changing characters, and an ending
// that matches what the file really is.
export function cleanFilename(name, mime) {
  let n = text(String(name ?? '').split(/[\\/]/).pop(), 150).replace(/[<>:"|?*]/g, '_').replace(/^\.+/, '') || 'document';
  const ends = EXT[mime] || [];
  if (ends.length && !ends.some((e) => n.toLowerCase().endsWith(e))) n += ends[0];
  return n;
}

// Reads a request body up to `max` bytes and stops there, so a large or endless one is never held in memory.
export async function readCapped(req, max) {
  const over = () => new PortalError(413, 'payload_too_large', `Files may be at most ${Math.floor(max / 1048576)} MB.`);
  if (Number(req.headers.get('content-length') || 0) > max) throw over();
  if (!req.body) return Buffer.alloc(0);
  const chunks = []; let n = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    n += value.length;
    if (n > max) throw over(); // not cancelled: that would cut the connection before the sender reads why
    chunks.push(Buffer.from(value));
  }
}

const mine = (row, rec) => ({ id: row.id, filename: rec.filename, note: rec.note || '', size: row.size, status: row.status, createdAt: row.createdAt, decidedAt: row.decidedAt || null, decisionNote: rec.decisionNote || '' });

// Checked before the body is read: is there room for another file?
export async function checkRoom(accounts, companyId, session, bytes = 0) {
  const waiting = (await accounts.listUploads(companyId, { personId: session.holderId })).filter((r) => r.status === 'pending');
  if (waiting.length >= MAX_WAITING) throw new PortalError(409, 'too_many_waiting', `You already have ${MAX_WAITING} files waiting for the company. Wait until some are reviewed.`);
  if (waiting.reduce((a, r) => a + r.size, bytes) > MAX_WAITING_BYTES) throw new PortalError(409, 'too_much_waiting', 'Your files waiting for the company add up to too much. Wait until some are reviewed.');
}
export async function createUpload(accounts, keys, companyId, session, { bytes, filename, note }, now = Date.now()) {
  if (!bytes?.length) throw new PortalError(400, 'invalid_request', 'The file is empty.');
  if (bytes.length > MAX_UPLOAD_BYTES) throw new PortalError(413, 'payload_too_large', 'Files may be at most 20 MB.');
  const mime = sniffType(bytes);
  if (!mime) throw new PortalError(400, 'unsupported_file', 'Only PDF, PNG and JPEG files can be uploaded. Save a Word document as a PDF first.');
  await checkRoom(accounts, companyId, session, bytes.length);
  const id = newId('upl');
  const rec = { filename: cleanFilename(filename, mime), note: text(note, 500), by: text(session.name || session.email, 200), email: session.email, guest: !!session.guest, sha256: createHash('sha256').update(bytes).digest('hex'), decisionNote: '' };
  const row = { id, companyId, personId: session.holderId, status: 'pending', size: bytes.length, mime, createdAt: now, decidedAt: null, file: encryptBytes(keys, companyId, bytes, scope(id, 'file')), rec: seal(keys, companyId, id, rec) };
  await accounts.insertUpload(row);
  await accounts.addAudit({ companyId, userId: null, action: 'portal.upload_received', detail: { uploadId: id, personId: session.holderId, size: row.size }, at: now });
  return mine(row, rec);
}
export async function listMine(accounts, keys, companyId, session) {
  return (await accounts.listUploads(companyId, { personId: session.holderId })).map((r) => mine(r, open(keys, r))).sort((a, b) => b.createdAt - a.createdAt);
}
// Marks a waiting upload as decided and drops its file. False when someone else decided it first.
async function settle(accounts, keys, row, rec, status, now) {
  return accounts.settleUpload({ ...row, status, decidedAt: now, rec: seal(keys, row.companyId, row.id, rec) });
}
export async function withdrawUpload(accounts, keys, companyId, session, id, now = Date.now()) {
  const row = await accounts.getUpload(companyId, String(id));
  if (!row || row.personId !== session.holderId) throw NOT_FOUND();
  if (row.status !== 'pending' || !(await settle(accounts, keys, row, open(keys, row), 'withdrawn', now))) throw new PortalError(409, 'not_pending', 'The company has already reviewed this file.');
  await accounts.addAudit({ companyId, userId: null, action: 'portal.upload_withdrawn', detail: { uploadId: row.id, personId: session.holderId }, at: now });
  return { ok: true };
}

// ---------- owners and admins (the caller has checked the role for this company) ----------
export async function listForReview(accounts, keys, companyId) {
  return (await accounts.listUploads(companyId)).filter((r) => r.status !== 'withdrawn')
    .map((r) => { const rec = open(keys, r); return { ...mine(r, rec), mime: r.mime, by: rec.by, email: rec.email, guest: !!rec.guest, documentId: rec.documentId || null }; })
    .sort((a, b) => b.createdAt - a.createdAt);
}
export async function reviewFile(accounts, keys, companyId, id) {
  const row = await accounts.getUpload(companyId, String(id));
  if (!row?.file) throw NOT_FOUND();
  return { bytes: decryptBytes(keys, companyId, row.file, scope(row.id, 'file')), mime: row.mime, filename: open(keys, row).filename };
}
export async function decideUpload(accounts, keys, companyId, userId, id, { decision, note }, now = Date.now()) {
  if (!['accepted', 'declined'].includes(decision)) throw new PortalError(400, 'invalid_request', 'decision must be accepted or declined.');
  const row = await accounts.getUpload(companyId, String(id));
  if (!row) throw NOT_FOUND();
  if (row.status !== 'pending') throw new PortalError(409, 'not_pending', `This file was already ${row.status}.`);
  const rec = { ...open(keys, row), decisionNote: text(note, 500) };
  let documentId = null;
  if (decision === 'accepted') {
    // The document id comes from the upload id, so accepting again after a failure cannot file it twice.
    documentId = 'doc_' + row.id.slice(4);
    if ((await accounts.listDocuments(companyId)).filter((d) => d.id !== documentId).length >= MAX_DOCUMENTS) throw new PortalError(409, 'too_many_documents', `A company can keep at most ${MAX_DOCUMENTS} uploaded documents.`);
    const bytes = decryptBytes(keys, companyId, row.file, scope(row.id, 'file'));
    const doc = { id: documentId, filename: rec.filename, mime: row.mime, size: row.size, type: 'unknown', typeLabel: rec.guest ? 'Sent by outside counsel or contributor' : 'Sent by stakeholder', uploadedAt: row.createdAt, uploadedBy: `${rec.by} (${rec.email})`, sha256: rec.sha256, text: '', fields: {}, snippets: {}, applied: [], status: 'filed' };
    await accounts.putDocument({ id: documentId, companyId, size: row.size, mime: row.mime, createdAt: now, updatedAt: now, file: encryptBytes(keys, companyId, bytes, `doc:${documentId}:file`), rec: encryptBytes(keys, companyId, Buffer.from(JSON.stringify(doc), 'utf8'), `doc:${documentId}:record`) });
    rec.documentId = documentId;
  }
  if (!(await settle(accounts, keys, row, rec, decision, now))) {
    const cur = await accounts.getUpload(companyId, row.id);
    if (documentId && cur?.status !== 'accepted') await accounts.deleteDocument(companyId, documentId); // it was declined or withdrawn meanwhile
    throw new PortalError(409, 'not_pending', `This file was already ${cur?.status || 'removed'}.`);
  }
  await accounts.addAudit({ companyId, userId, action: `portal.upload_${decision}`, detail: { uploadId: row.id, personId: row.personId, ...(documentId ? { documentId } : {}) }, at: now });
  return { id: row.id, status: decision, documentId, email: rec.email };
}
