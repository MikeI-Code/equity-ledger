// Deal rooms. No HTTP here: ../portal.js serves the routes.
//  - A room holds its own copies of files, so the reading side never touches the company's documents.
//  - Someone may open a file only while they are an active member of an open room that holds it. Every other case gets
//    the same "not found". The member is the signed-in session, never anything in the request.
//  - Each file opened by a member is written down before it is sent.
import { createHash } from 'node:crypto';
import { newId } from './crypto.js';
import { PortalError, createInvite, normEmail, validEmail, inScope } from './service.js';
import { cleanFilename } from './uploads.js';
import { encryptBytes, decryptBytes } from '../accounts/datakey.js';
import { sniffType } from '../accounts/documents.js';
import { oneLine } from '../email.js';

export const MAX_ROOM_FILE = 50 * 1024 * 1024, MAX_ROOM_BYTES = 1024 * 1024 * 1024, MAX_ROOM_FILES = 500, MAX_ROOMS = 50, MAX_MEMBERS = 200;
export const FOLDERS = ['Overview', 'Corporate', 'Cap table and equity', 'Financials', 'Contracts', 'Intellectual property', 'Team', 'Other'];
const NOT_FOUND = () => new PortalError(404, 'not_found', 'Not found.');
const bad = (m, code = 'invalid_request') => new PortalError(400, code, m);
const scope = (id, part) => `room:${id}:${part}`;
const seal = (keys, companyId, id, rec) => encryptBytes(keys, companyId, Buffer.from(JSON.stringify(rec), 'utf8'), scope(id, 'record'));
const open = (keys, row) => JSON.parse(decryptBytes(keys, row.companyId, row.rec, scope(row.id, 'record')).toString('utf8'));
const label = (s, what) => { const t = oneLine(s, 80); if (!t) throw bad(`Enter a ${what}.`); return t; };
const item = (companyId, kind, id, roomId, now, more) => ({ id, companyId, roomId, kind, personId: null, status: 'active', size: 0, mime: null, createdAt: now, endedAt: null, file: null, ...more });

// ---------- what may go in: what investors usually ask for, and nothing that can run ----------
const OFFICE = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
export function roomFileType(bytes, filename) {
  const known = sniffType(bytes); if (known) return known;
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length), ext = (String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1];
  if (OFFICE[ext] && b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4])) && b.includes('[Content_Types].xml') && !b.includes('vbaProject.bin')) return OFFICE[ext];
  if ((ext === 'csv' || ext === 'txt') && !b.includes(0)) return ext === 'csv' ? 'text/csv' : 'text/plain';
  return null;
}

// Signs that a company document shows a tax ID. No readable text means we cannot tell.
const TAX_TYPES = new Set(['ein_notice', 'ein_verification', 'ss4', 'form_8821', 'election_83b', 'proof_83b']);
const TAX_TEXT = /\b\d{2}-\d{7}\b|\b\d{3}-\d{2}-\d{4}\b|social security|taxpayer identification|employer identification|\bSSN\b|\bEIN\b|\bTIN\b|tax ID\b/i;
export const taxFlag = (rec) => TAX_TYPES.has(rec.type) || TAX_TEXT.test(rec.text || '') ? 'likely' : String(rec.text || '').trim().length < 40 ? 'unread' : '';

// ---------- owners and admins (the caller has checked the role for this company) ----------
async function roomRow(accounts, companyId, roomId) {
  const r = await accounts.getRoomItem(companyId, String(roomId));
  if (r?.kind !== 'room') throw NOT_FOUND();
  return r;
}
async function child(accounts, companyId, roomId, kind, id) {
  const r = await accounts.getRoomItem(companyId, String(id));
  if (!r || r.kind !== kind || r.roomId !== roomId || r.status !== 'active') throw NOT_FOUND();
  return r;
}
const audit = (accounts, companyId, userId, action, detail, at) => accounts.addAudit({ companyId, userId, action: 'room.' + action, detail, at });
const fileOut = (keys, r) => { const x = open(keys, r); return { id: r.id, filename: x.filename, folder: x.folder, size: r.size, addedAt: r.createdAt }; };

export async function createRoom(accounts, keys, companyId, userId, { name }, now = Date.now()) {
  name = label(name, 'name');
  if ((await accounts.listRoomItems(companyId, { kind: 'room' })).length >= MAX_ROOMS) throw new PortalError(409, 'too_many', `A company can have at most ${MAX_ROOMS} rooms.`);
  const id = newId('room');
  await accounts.insertRoomItem(item(companyId, 'room', id, id, now, { rec: seal(keys, companyId, id, { name, folders: FOLDERS }) }));
  await audit(accounts, companyId, userId, 'created', { roomId: id }, now);
  return { id };
}
export async function updateRoom(accounts, keys, companyId, userId, roomId, { name, folder, closed }, now = Date.now()) {
  const r = await roomRow(accounts, companyId, roomId), rec = open(keys, r);
  if (name !== undefined) rec.name = label(name, 'name');
  if (folder !== undefined) { const f = label(folder, 'folder name'); if (rec.folders.length >= 50) throw bad('A room can have at most 50 folders.'); if (!rec.folders.some((x) => x.toLowerCase() === f.toLowerCase())) rec.folders.push(f); }
  const status = closed === undefined ? r.status : closed ? 'closed' : 'active';
  await accounts.updateRoomItem({ ...r, status, endedAt: status === 'closed' ? now : null, rec: seal(keys, companyId, r.id, rec) });
  await audit(accounts, companyId, userId, closed === undefined ? 'updated' : closed ? 'closed' : 'reopened', { roomId }, now);
  return { ok: true };
}
// statuses: what the portal knows about each person (svc.holderStatuses)
export async function listRooms(accounts, keys, companyId, statuses = []) {
  const by = new Map(statuses.map((h) => [h.holderId, h])), all = await accounts.listRoomItems(companyId);
  return all.filter((r) => r.kind === 'room').map((room) => {
    const mine = all.filter((r) => r.roomId === room.id), events = mine.filter((r) => r.kind === 'event').map((r) => ({ personId: r.personId, at: r.createdAt, ...open(keys, r) })).sort((a, b) => b.at - a.at);
    return {
      id: room.id, ...open(keys, room), closed: room.status !== 'active', createdAt: room.createdAt,
      files: mine.filter((r) => r.kind === 'file' && r.status === 'active').map((r) => fileOut(keys, r)).sort((a, b) => a.filename.localeCompare(b.filename)),
      members: mine.filter((r) => r.kind === 'member' && r.status === 'active').map((r) => { const h = by.get(r.personId), seen = events.filter((e) => e.personId === r.personId); return { id: r.id, ...open(keys, r), addedAt: r.createdAt, signedUp: !!h?.accepted, invited: !!h?.inviteLive, lastLogin: h?.lastLogin || null, opened: seen.length, lastOpened: seen[0]?.at || null }; }),
      events: events.slice(0, 200).map(({ name, email, filename, at }) => ({ name, email, filename, at })),
    };
  }).sort((a, b) => a.createdAt - b.createdAt);
}
async function folderOf(keys, room, folder) { const f = oneLine(folder, 80); if (!open(keys, room).folders.includes(f)) throw bad('Choose one of the folders in this room.'); return f; }

export async function addFile(accounts, keys, companyId, userId, roomId, { bytes, filename, folder, by = '', documentId = null }, now = Date.now()) {
  const room = await roomRow(accounts, companyId, roomId); folder = await folderOf(keys, room, folder);
  if (!bytes?.length) throw bad('The file is empty.');
  if (bytes.length > MAX_ROOM_FILE) throw new PortalError(413, 'payload_too_large', 'Files may be at most 50 MB.');
  const mime = roomFileType(bytes, filename);
  if (!mime) throw bad('Use a PDF, Word, Excel, PowerPoint, CSV, text, PNG or JPEG file. Files with macros and older Office files (.doc, .xls, .ppt) are not accepted.', 'unsupported_file');
  const files = (await accounts.listRoomItems(companyId, { roomId, kind: 'file' })).filter((r) => r.status === 'active');
  if (files.length >= MAX_ROOM_FILES) throw new PortalError(409, 'too_many', `A room can hold at most ${MAX_ROOM_FILES} files.`);
  if (files.reduce((a, r) => a + r.size, bytes.length) > MAX_ROOM_BYTES) throw new PortalError(409, 'too_much', 'A room can hold at most 1 GB.');
  const id = newId('rmf'), rec = { filename: cleanFilename(filename, mime), folder, sha256: createHash('sha256').update(bytes).digest('hex'), by, ...(documentId ? { documentId } : {}) };
  await accounts.insertRoomItem(item(companyId, 'file', id, roomId, now, { size: bytes.length, mime, file: encryptBytes(keys, companyId, bytes, scope(id, 'file')), rec: seal(keys, companyId, id, rec) }));
  await audit(accounts, companyId, userId, 'file_added', { roomId, fileId: id, ...(documentId ? { documentId } : {}) }, now);
  return { file: { id, filename: rec.filename, folder, size: bytes.length, addedAt: now } };
}
const docRec = (keys, d) => JSON.parse(decryptBytes(keys, d.companyId, d.rec, `doc:${d.id}:record`).toString('utf8'));
// The company's own documents, to choose from.
export async function listSources(accounts, keys, companyId, roomId) {
  const room = await roomRow(accounts, companyId, roomId);
  const here = new Set((await accounts.listRoomItems(companyId, { roomId: room.id, kind: 'file' })).filter((r) => r.status === 'active').map((r) => open(keys, r).documentId).filter(Boolean));
  return (await accounts.listDocuments(companyId)).filter((d) => d.rec && d.hasFile).map((d) => { const x = docRec(keys, d); return { id: d.id, filename: x.filename, type: x.typeLabel || '', tax: taxFlag(x), here: here.has(d.id) }; });
}
export async function addDocument(accounts, keys, companyId, userId, roomId, { documentId, folder, confirmTax }, now = Date.now()) {
  const d = await accounts.getDocument(companyId, String(documentId)); if (!d?.file || !d.rec) throw NOT_FOUND();
  const x = docRec(keys, d);
  if (taxFlag(x) && confirmTax !== true) throw new PortalError(409, 'tax_id', `${x.filename} may show a tax ID. Confirm that you want to share it.`);
  return addFile(accounts, keys, companyId, userId, roomId, { bytes: decryptBytes(keys, companyId, d.file, `doc:${d.id}:file`), filename: x.filename, folder, documentId: d.id }, now);
}
export async function changeFile(accounts, keys, companyId, userId, roomId, fileId, { folder, remove }, now = Date.now()) {
  const f = await child(accounts, companyId, roomId, 'file', fileId);
  if (remove === true) await accounts.updateRoomItem({ ...f, status: 'removed', endedAt: now }, { dropFile: true });
  else await accounts.updateRoomItem({ ...f, rec: seal(keys, companyId, f.id, { ...open(keys, f), folder: await folderOf(keys, await roomRow(accounts, companyId, roomId), folder) }) });
  await audit(accounts, companyId, userId, remove === true ? 'file_removed' : 'file_moved', { roomId, fileId }, now);
  return { ok: true };
}
const send = (keys, row) => ({ bytes: decryptBytes(keys, row.companyId, row.file, scope(row.id, 'file')), mime: row.mime, filename: open(keys, row).filename });
export async function adminFile(accounts, keys, companyId, roomId, fileId) { return send(keys, await child(accounts, companyId, roomId, 'file', fileId)); }

// Gives someone access and tells them by email. Someone who already has an account keeps it exactly as it is (a new
// invitation would reset their password); anyone else gets a one-time invitation link.
export async function addMember(accounts, keys, store, companyId, userId, roomId, { name, email, holderId }, { mail, portal, companyName, scope: sc }, now = Date.now()) {
  const room = await roomRow(accounts, companyId, roomId); if (room.status !== 'active') throw new PortalError(409, 'closed', 'Reopen the room first.');
  email = normEmail(email); name = oneLine(name, 200);
  if (!validEmail(email)) throw bad('A valid email address is required.');
  if (!name) throw bad('Enter their name.');
  const members = (await accounts.listRoomItems(companyId, { kind: 'member' })).map((r) => ({ r, x: open(keys, r) }));
  const here = members.filter((m) => m.r.roomId === roomId && m.r.status === 'active');
  if (here.length >= MAX_MEMBERS) throw new PortalError(409, 'too_many', `A room can have at most ${MAX_MEMBERS} people.`);
  const acct = await store.get('accounts', email);
  if (acct && !inScope(acct, sc)) throw new PortalError(409, 'email_in_use', 'This email is already used on this server.');
  let personId = acct?.holderId, inv = null;
  if (!acct) {
    // the same person keeps one id: a stakeholder's own, or the one from an earlier invitation
    const live = (await store.list('invites')).map((r) => r.value).find((v) => v.email === email && inScope(v, sc));
    const known = members.find((m) => m.x.email === email && m.r.personId.startsWith('gst_'));
    personId = holderId || live?.holderId || known?.r.personId || newId('gst');
    inv = await createInvite(store, { holderId: personId, email, name }, now, sc, { guest: personId.startsWith('gst_') });
  }
  for (const m of here) if (m.x.email === email && m.r.personId !== personId) await accounts.updateRoomItem({ ...m.r, status: 'removed', endedAt: now });
  if (!here.some((m) => m.r.personId === personId)) {
    const id = newId('rmm');
    await accounts.insertRoomItem(item(companyId, 'member', id, roomId, now, { personId, rec: seal(keys, companyId, id, { name, email }) }));
    await audit(accounts, companyId, userId, 'member_added', { roomId, personId }, now);
  }
  const link = inv ? `${portal}/portal.html#invite=${inv.token}` : `${portal}/portal.html`, who = oneLine(companyName, 100) || 'The company';
  let emailed = false;
  if (mail) try {
    await mail({ to: email, subject: `${who} shared documents with you`, text: `${who} shared documents with you in Equity Ledger.\n\n${inv ? `Open this link within 7 days to choose a password and see them. It works once, and it is only for you:\n\n${link}` : `Sign in to see them:\n\n${link}`}\n` });
    emailed = true;
  } catch (e) { console.error('[email] room invitation not sent:', e.message); }
  return { emailed, link, hasAccount: !!acct, email };
}
export async function endMember(accounts, companyId, userId, roomId, memberId, now = Date.now()) {
  const m = await child(accounts, companyId, roomId, 'member', memberId);
  await accounts.updateRoomItem({ ...m, status: 'removed', endedAt: now });
  await audit(accounts, companyId, userId, 'member_removed', { roomId, personId: m.personId }, now);
  return { ok: true };
}
// Removing someone's portal access also takes them out of every room, so inviting them again starts from nothing.
export async function endAllFor(accounts, companyId, personId, now = Date.now()) {
  for (const m of await accounts.listRoomItems(companyId, { kind: 'member', personId })) if (m.status === 'active') await accounts.updateRoomItem({ ...m, status: 'removed', endedAt: now });
}

// ---------- the invited person ----------
// session.holderIds: every record that is this person today (set by ../portal.js); membership may name any of them
const memberships = async (accounts, companyId, session, roomId) => (await Promise.all((session.holderIds || [session.holderId])
  .map((personId) => accounts.listRoomItems(companyId, { kind: 'member', personId, ...(roomId ? { roomId } : {}) })))).flat();
export async function myRooms(accounts, keys, companyId, session) {
  const out = [];
  const seen = new Set();
  for (const m of await memberships(accounts, companyId, session)) {
    if (m.status !== 'active' || seen.has(m.roomId)) continue;
    seen.add(m.roomId);
    const room = await accounts.getRoomItem(companyId, m.roomId); if (room?.status !== 'active') continue;
    const x = open(keys, room), files = (await accounts.listRoomItems(companyId, { kind: 'file', roomId: room.id })).filter((r) => r.status === 'active').map((r) => fileOut(keys, r)).sort((a, b) => a.filename.localeCompare(b.filename));
    out.push({ id: room.id, name: x.name, folders: x.folders.filter((f) => files.some((y) => y.folder === f)), files });
  }
  return out;
}
export async function memberFile(accounts, keys, companyId, session, roomId, fileId, now = Date.now()) {
  if (!(await memberships(accounts, companyId, session, String(roomId))).some((m) => m.status === 'active')) throw NOT_FOUND();
  if ((await roomRow(accounts, companyId, roomId)).status !== 'active') throw NOT_FOUND();
  const f = await child(accounts, companyId, roomId, 'file', fileId), out = send(keys, f), id = newId('rme');
  await accounts.insertRoomItem(item(companyId, 'event', id, roomId, now, { personId: session.holderId, rec: seal(keys, companyId, id, { name: session.name || session.email, email: session.email, fileId, filename: out.filename }) }));
  return out;
}
