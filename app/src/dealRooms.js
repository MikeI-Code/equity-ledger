// Deal rooms, admin side (Fundraising > Deal room, server mode, owners and admins). Folders of documents shared with
// people you invite; they read them in the holder portal. Server: api/_lib/portal/rooms.js. See PORTAL.md.
import { confirmDialog, promptDialog, openModal, closeOverlays, toast } from './ui.js';
import { saveBlob } from './docStore.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const API = () => (globalThis.EQUITY_PORTAL_API || '/api/portal') + '/admin/rooms';
const headers = () => ({ 'x-company-id': globalThis.EQUITY_COMPANY_ID || '' });
const size = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const when = (ms) => ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
export const ACCEPT = '.pdf,.docx,.xlsx,.pptx,.csv,.txt,.png,.jpg,.jpeg';
const MAX = 50 * 1024 * 1024;

const S = { key: null, rooms: null, error: '', loading: false, current: null, busy: '', link: '' };
export const resetDealRooms = () => Object.assign(S, { key: null, rooms: null, error: '', loading: false, current: null, busy: '', link: '' });

async function call(path, init = {}) {
  const res = await fetch(API() + path, { ...init, credentials: 'same-origin', headers: { ...headers(), ...(init.headers || {}) } });
  if (init.blob && res.ok) return res.blob();
  let out = {}; try { out = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw Object.assign(new Error(out?.error?.message || `Request failed (${res.status})`), { status: res.status, code: out?.error?.code });
  return out;
}
const post = (path, body) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
const sendFile = (roomId, folder, file) => call(`/${roomId}/files`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name), 'x-folder': encodeURIComponent(folder) }, body: file });

// ---------- HTML ----------
const memberState = (m) => m.signedUp ? '<span class="tag ok">Signed up</span>' : m.invited ? '<span class="tag sent">Invited</span>' : '<span class="tag warn">Invitation expired</span>';
function folderHtml(room, folder) {
  const files = room.files.filter(f => f.folder === folder);
  return `<section class="room-folder" data-room-drop="${esc(folder)}"><div class="row between"><h3>${esc(folder)} <span class="muted">${files.length || ''}</span></h3><label class="btn small">Add files<input type="file" multiple accept="${ACCEPT}" data-room-files="${esc(folder)}" hidden></label></div>
    ${files.length ? `<table><tbody>${files.map(f => `<tr><td class="room-file">${esc(f.filename)}<div class="muted">${size(f.size)}</div></td><td class="r"><select data-room-move="${esc(f.id)}" aria-label="Folder for ${esc(f.filename)}">${room.folders.map(x => `<option${x === f.folder ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select> <button type="button" class="btn small" data-room-act="download" data-id="${esc(f.id)}">Download</button> <button type="button" class="btn small danger" data-room-act="remove" data-id="${esc(f.id)}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Drop files here.</p>'}</section>`;
}
export function roomHtml(room, { busy = '', link = '' } = {}) {
  const nobody = !room.members.length;
  return `${room.closed ? '<p class="notice">This room is closed. Nobody you invited can see it.</p>' : ''}
  <section class="card"><div class="head"><h2>Files</h2><div class="row"><button type="button" class="btn small" data-room-act="pick">Add from your documents</button><button type="button" class="btn small" data-room-act="folder">New folder</button></div></div>
    <p class="muted">PDF, Word, Excel, PowerPoint, CSV or images, up to 50 MB each. Everyone in this room sees every file here. Empty folders are hidden from them.</p><p role="status" data-room-busy>${esc(busy)}</p>
    ${room.folders.map(f => folderHtml(room, f)).join('')}</section>
  <section class="card scroll"><h2>People</h2><p class="muted">Each person signs in with their own password and code. They see this room and nothing else about the company, unless they are also a stakeholder.</p>
    ${link ? `<p class="notice" role="status">${link}</p>` : ''}
    ${nobody ? '<p>Nobody has access yet.</p>' : `<table><thead><tr><th>Name</th><th>Status</th><th>Files opened</th><th>Last opened</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${room.members.map(m => `<tr><td>${esc(m.name)}<div class="muted">${esc(m.email)}</div></td><td>${memberState(m)}</td><td>${m.opened}</td><td>${esc(when(m.lastOpened)) || '<span class="muted">Not yet</span>'}</td><td class="r">${m.signedUp ? '' : `<button type="button" class="btn small" data-room-act="reinvite" data-id="${esc(m.id)}">Send again</button> `}<button type="button" class="btn small danger" data-room-act="end" data-id="${esc(m.id)}">End access</button></td></tr>`).join('')}</tbody></table>`}
    ${room.closed ? '' : '<form class="stack" data-room-form="member"><div class="row"><label>Name<input name="name" maxlength="200" autocomplete="off" required></label><label>Email<input name="email" type="email" autocomplete="off" required></label><button class="btn primary">Invite by email</button></div><p class="error" role="alert"></p></form>'}</section>
  <section class="card scroll"><h2>Who opened what</h2>${room.events.length ? `<table><thead><tr><th>Person</th><th>File</th><th>When</th></tr></thead><tbody>${room.events.map(e => `<tr><td>${esc(e.name)}<div class="muted">${esc(e.email)}</div></td><td>${esc(e.filename)}</td><td>${esc(when(e.at))}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nobody has opened a file yet.</p>'}</section>`;
}
export function dealRoomsPage(ctx) {
  Object.assign(S, { ctx });
  if (S.key !== ctx.companyId) { const keep = ctx; resetDealRooms(); S.ctx = keep; S.key = ctx.companyId; }
  if (!S.rooms && !S.loading && !S.error) reload();
  const rooms = S.rooms || [], room = rooms.find(r => r.id === S.current) || rooms[0];
  const create = `<form class="stack" data-room-form="create"><div class="row"><label>Room name<input name="name" maxlength="80" value="${rooms.length ? '' : 'Investor deal room'}" required></label><button class="btn primary">Create room</button></div><p class="error" role="alert"></p></form>`;
  const tools = room ? `<div class="row"><button type="button" class="btn small" data-room-act="rename">Rename</button><button type="button" class="btn small" data-room-act="${room.closed ? 'reopen' : 'close'}">${room.closed ? 'Reopen room' : 'Close room'}</button><button type="button" class="btn small" data-room-act="refresh">Refresh</button></div>` : '';
  return `<div class="head"><h1>${room ? esc(room.name) : 'Deal room'}</h1>${tools}</div>
  ${S.error ? `<section class="card"><p class="error" role="alert">${esc(S.error)}</p><button type="button" class="btn small" data-room-act="refresh">Try again</button></section>` : !S.rooms ? '<p class="muted">Loading…</p>' : !room ? `<section class="card narrow"><h2>Share documents with investors</h2><p class="muted">Put documents in folders, invite people by email, and see who opened what. Nobody can see a room until you invite them.</p>${create}</section>`
    : `${rooms.length > 1 ? `<nav class="tabs" aria-label="Deal rooms">${rooms.map(r => `<a href="#/dataroom" data-room-act="open" data-id="${esc(r.id)}" class="${r === room ? 'on' : ''}">${esc(r.name)}</a>`).join('')}</nav>` : ''}${roomHtml(room, S)}<details class="card"><summary>Create another room</summary>${create}</details>`}
  <p class="muted">Need one zip file to send instead? Use <a href="#/packages">Packages</a>.</p>`;
}

// ---------- behaviour ----------
const here = () => /^#\/dataroom/.test(location.hash);
async function reload() {
  S.loading = true; const key = S.key;
  try { const r = await call(''); if (S.key === key) { S.rooms = r.rooms; S.error = ''; } } catch (e) { if (S.key === key) S.error = e.message; } finally { S.loading = false; }
  if (here()) S.ctx.render();
}
const room = () => (S.rooms || []).find(r => r.id === S.current) || (S.rooms || [])[0];
const say = (t) => { S.busy = t; const el = document.querySelector('[data-room-busy]'); if (el) el.textContent = t; };
// Sends files one by one; the ones that fail are named with the reason and the rest still go.
async function addFiles(folder, files) {
  const r = room(); if (!r || S.sending || !files.length) return;
  S.sending = true; const failed = []; let n = 0;
  for (const f of files) {
    say(`Adding ${n + failed.length + 1} of ${files.length}: ${f.name}`);
    try { if (f.size > MAX) throw new Error('Files may be at most 50 MB.'); await sendFile(r.id, folder, f); n++; } catch (e) { failed.push(`${f.name}: ${e.message}`); }
  }
  S.sending = false; S.busy = failed.length ? `Not added. ${failed.join(' ')}` : '';
  if (n) toast(`Added ${n} file${n === 1 ? '' : 's'} to ${folder}.`);
  await reload();
}
async function invite(r, { name, email }) {
  // a stakeholder keeps their own record, so they get one sign-in for their holdings and this room
  const s = (S.ctx.data?.stakeholders || []).find(x => String(x.email || '').trim().toLowerCase() === String(email).trim().toLowerCase());
  const out = await post(`/${r.id}/members`, { name, email, ...(s ? { holderId: s.id } : {}) });
  S.link = out.emailed ? `We emailed ${esc(out.email)}${out.hasAccount ? '. They sign in with the account they already have.' : ' an invitation. The link works for 7 days.'}`
    : `The email could not be sent. Send ${esc(out.email)} this link yourself: <code>${esc(out.link)}</code>`;
  await reload();
}
const TAX = { likely: '<span class="tag warn">May show a tax ID</span>', unread: '<span class="tag warn">Not checked for tax IDs</span>' };
async function pick(r) {
  const { documents } = await call(`/${r.id}/documents`);
  openModal({ title: 'Add from your documents', wide: true, html: documents.length ? `<form class="stack" data-room-form="pick"><label>Put them in<select name="folder">${r.folders.map(f => `<option${f === 'Corporate' ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
    <table><tbody>${documents.map(d => `<tr><td><label class="check"><input type="checkbox" name="doc" value="${esc(d.id)}" data-tax="${esc(d.tax)}" ${d.here ? 'disabled' : ''}> ${esc(d.filename)}</label><div class="muted">${esc(d.type)}</div></td><td>${d.here ? '<span class="tag ok">In this room</span>' : TAX[d.tax] || ''}</td></tr>`).join('')}</tbody></table><div class="row"><button class="btn primary">Add selected</button></div></form>` : '<p>You have no uploaded documents yet.</p>' });
}

export function installDealRooms(app) {
  app.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-room-act]'); if (!b) return;
    ev.preventDefault(); const act = b.dataset.roomAct, r = room(), id = b.dataset.id;
    try {
      if (act === 'refresh') { S.error = ''; return await reload(); }
      if (act === 'open') { S.current = id; S.busy = S.link = ''; return S.ctx.render(); }
      if (!r) return;
      if (act === 'pick') return await pick(r);
      if (act === 'download') { const f = r.files.find(x => x.id === id); return saveBlob(await call(`/${r.id}/files/${id}`, { blob: true }), f.filename); }
      if (act === 'remove') { const f = r.files.find(x => x.id === id); if (!await confirmDialog(`Remove "${f.filename}" from this room?`, { text: 'Nobody can open it any more. People who already downloaded it keep their copy.', confirmLabel: 'Remove', danger: true })) return; await post(`/${r.id}/files/${id}`, { remove: true }); }
      else if (act === 'folder') { const v = await promptDialog('New folder', { label: 'Folder name', required: true, confirmLabel: 'Add' }); if (v === null) return; await post('/' + r.id, { folder: v }); }
      else if (act === 'rename') { const v = await promptDialog('Rename this room', { label: 'Room name', value: r.name, required: true, confirmLabel: 'Save' }); if (v === null) return; await post('/' + r.id, { name: v }); }
      else if (act === 'close') { if (!await confirmDialog('Close this room?', { text: 'Everyone you invited loses access right away. The files stay here, and you can reopen it for the same people.', confirmLabel: 'Close room', danger: true })) return; await post('/' + r.id, { closed: true }); }
      else if (act === 'reopen') { const n = r.members.length; if (!await confirmDialog('Reopen this room?', { text: n ? `${n} ${n === 1 ? 'person' : 'people'} will be able to see it again.` : 'Nobody has access yet.', confirmLabel: 'Reopen' })) return; await post('/' + r.id, { closed: false }); }
      else if (act === 'end') { const m = r.members.find(x => x.id === id); if (!await confirmDialog(`End ${m.name}'s access to this room?`, { text: 'They can no longer open anything here. Files they downloaded stay with them.', confirmLabel: 'End access', danger: true })) return; await post(`/${r.id}/members/${id}/end`); S.link = ''; }
      else if (act === 'reinvite') { b.disabled = true; return await invite(r, r.members.find(x => x.id === id)); }
      await reload();
    } catch (e) { toast(e.message, 'error'); b.disabled = false; }
  });
  document.addEventListener('submit', async (ev) => {
    const f = ev.target.closest('[data-room-form]'); if (!f) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const kind = f.dataset.roomForm, d = Object.fromEntries(new FormData(f)), btn = f.querySelector('button.primary'), r = room(); btn.disabled = true;
    try {
      if (kind === 'create') { const out = await post('', { name: d.name }); S.current = out.id; S.busy = S.link = ''; await reload(); }
      else if (kind === 'member') await invite(r, d);
      else if (kind === 'pick') {
        const boxes = [...f.querySelectorAll('input[name=doc]:checked')], risky = boxes.filter(x => x.dataset.tax);
        if (!boxes.length) throw new Error('Choose at least one document.');
        if (risky.length && !await confirmDialog(`Share ${risky.length} file${risky.length === 1 ? '' : 's'} that may show a tax ID?`, { text: 'Open them first to be sure. Tax forms often show an EIN or a Social Security number.', confirmLabel: 'Share anyway', danger: true })) { btn.disabled = false; return; }
        for (const x of boxes) await post(`/${r.id}/documents`, { documentId: x.value, folder: d.folder, ...(x.dataset.tax ? { confirmTax: true } : {}) });
        closeOverlays(); toast(`Added ${boxes.length} file${boxes.length === 1 ? '' : 's'} to ${d.folder}.`); await reload();
      }
    } catch (e) { btn.disabled = false; const p = f.querySelector('.error') || f.closest('.overlay')?.querySelector('[data-formerr]'); if (p) p.textContent = e.message; else toast(e.message, 'error'); }
  }, true);
  app.addEventListener('change', async (ev) => {
    const pickd = ev.target.closest('[data-room-files]'), move = ev.target.closest('[data-room-move]');
    if (pickd) return addFiles(pickd.dataset.roomFiles, [...pickd.files]);
    if (move) try { await post(`/${room().id}/files/${move.dataset.roomMove}`, { folder: move.value }); await reload(); } catch (e) { toast(e.message, 'error'); }
  });
  const zone = (ev) => ev.target.closest?.('[data-room-drop]');
  const mark = (z) => document.querySelectorAll('.room-folder.over').forEach(x => x !== z && x.classList.remove('over'));
  app.addEventListener('dragover', (ev) => { if (!here() || !ev.dataTransfer?.types?.includes('Files')) return; ev.preventDefault(); const z = zone(ev); mark(z); z?.classList.add('over'); });
  app.addEventListener('dragleave', (ev) => { if (here() && !ev.relatedTarget) mark(null); });
  app.addEventListener('drop', (ev) => { // a file dropped beside a folder must not replace the page
    if (!here() || !ev.dataTransfer?.files?.length) return;
    ev.preventDefault(); const z = zone(ev); mark(null);
    if (z) addFiles(z.dataset.roomDrop, [...ev.dataTransfer.files]); else toast('Drop files on one of the folders.', 'info');
  });
}
