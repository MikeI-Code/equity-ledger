// Holder portal, admin side (runs in the admin's browser). Calls the portal server's admin routes either with the
// signed-in account session for the open company (server mode: store.js sets globalThis.EQUITY_COMPANY_ID and
// the server checks the role is owner/admin there) or, without accounts, with the PORTAL_ADMIN_TOKEN the admin
// pastes in (kept in sessionStorage only). Functions return plain data or
// HTML strings; the caller saves `data` (when {changed}) and re-renders. See PORTAL.md for the wiring.
import { todayLocal, uid, deriveState, fmvAt, accessStatus } from './model.js';
import { holderSnapshot, snapshotsForPublish } from './portal.js';
import { sameHolder } from './corrections.js';
import { inBatches } from './holderPublish.js';
import { confirmDialog, promptDialog } from './ui.js';
import { saveBlob } from './docStore.js';
import { previewEntries } from './ledgerCheck.js';
import { requireSaved } from './saveOutcome.js';

const API = () => (globalThis.EQUITY_PORTAL_API || '/api/portal');
const TOKEN_KEY = 'el_portal_admin_token';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => todayLocal();
const day = (ms) => ms ? new Date(ms).toISOString().slice(0, 10) : '';
const num = (n) => Math.round(n).toLocaleString('en-US');

export const getAdminToken = () => { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
export const setAdminToken = (t) => { try { t ? sessionStorage.setItem(TOKEN_KEY, t.trim()) : sessionStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ } };

const companyId = () => globalThis.EQUITY_COMPANY_ID || '';
// With a company open, the session decides (the token would act on the server's default company instead).
const authHeaders = () => companyId() ? { 'x-company-id': companyId() } : { authorization: 'Bearer ' + getAdminToken() };
async function call(path, init = {}) {
  const res = await fetch(API() + path, { ...init, credentials: 'same-origin', headers: { ...authHeaders(), ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) } });
  let out = {}; try { out = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw Object.assign(new Error(out?.error?.message || `Portal request failed (${res.status})`), { status: res.status, code: out?.error?.code });
  return out;
}
const post = (path, body) => call(path, { method: 'POST', body: JSON.stringify(body || {}) });
// How many shares each holder would sell in a tender offer (tenderPages.js). -> {elections}
export const tenderElections = (offerId) => call('/admin/tenders/' + encodeURIComponent(offerId));
// for the other admin pages of the portal: a GET without a body, a POST with one
export const portalCall = (path, body) => (body === undefined ? call(path) : post(path, body));

// ---------- server calls ----------
// Publish holder snapshots. Default: everyone who has been invited. -> {published}
export async function publishSnapshots(data, asOf = today(), holderIds) {
  await requireSaved('Nothing was published');
  const snapshots = snapshotsForPublish(data, asOf, { holderIds });
  let published = 0;
  for (const batch of inBatches(snapshots)) published += (await post('/publish', { snapshots: batch })).published;
  return { published };
}

// Create the one-time invitation link (valid 7 days) for a stakeholder and publish their snapshot.
// Marks the stakeholder as invited in `data` (caller saves). -> {link, expiresAt, email}
export async function inviteHolder(data, holderId, asOf = today()) {
  const s = data.stakeholders.find(x => x.id === holderId);
  if (!s) throw new Error('No such stakeholder.');
  if (!s.email) throw new Error(`${s.name} needs an email address before they can be invited.`);
  const st = deriveState(data, asOf);
  const access = accessStatus(data, st, s);
  if (access.code === 'none') throw new Error(`${s.name} holds nothing yet, so there is nothing to show them.`);
  await requireSaved('Nobody was invited');
  const inv = await post('/invites', { holderId, email: s.email, name: s.name });
  await post('/publish', { snapshots: [{ holderId, snapshot: holderSnapshot(data, holderId, asOf) }] });
  s.invitedOn = today(); s.portalInvited = true;
  return inv;
}

// Remove a holder's access: their sessions, account, invite and published data are deleted.
export async function revokeAccess(data, holderId) {
  // the server removes every account of this person; their merged records are not published again
  const r = await post('/revoke', { holderId });
  const s = data.stakeholders.find(x => x.id === holderId);
  const merged = [...sameHolder(data, holderId)].filter(id => id !== holderId);
  if (s && merged.length) s.revokedAliases = merged;
  if (s) { delete s.portalInvited; delete s.invitedOn; }
  return r;
}

export async function loadPortalAdmin() {
  if (!getAdminToken() && !companyId()) return { needsToken: true, holders: [], requests: [] };
  try {
    // uploads need a signed-in owner or admin; the token-only setup has no company to file them under
    const [h, r, u] = await Promise.all([call('/admin/status'), call('/requests'), companyId() ? call('/admin/uploads') : { uploads: [] }]);
    return { holders: h.holders, requests: r.requests, uploads: u.uploads };
  } catch (e) { return { error: e.message, status: e.status, holders: [], requests: [] }; }
}

// Approve a request: tells the server, then writes the normal exercise entry to the ledger (a ledger entry is never
// taken out again). The caller saves `data` and should republish afterwards.
// `by` is whoever approves: the server only accepts new entries in the name of the person saving them.
export async function approveRequest(data, req, { date = today(), note = '', current = () => data, by = '' } = {}) {
  const company = globalThis.EQUITY_COMPANY_ID;
  const g = deriveState(data, date).grants.find(x => x.id === req.grantId);
  if (!g) throw new Error('That award is no longer on the ledger.');
  if (g.expired) throw new Error('That award has expired.');
  if (g.windowClosesOn && date > g.windowClosesOn) {
    throw new Error(`The exercise window for this award closed on ${g.windowClosesOn}. Decline the request, or correct `
      + 'the departure and give a later last day to exercise.');
  }
  if (req.shares > g.exercisable) throw new Error(`Only ${num(g.exercisable)} can be exercised on ${date}. Decline the request or ask the holder for a smaller number.`);
  // one id per request, so that approving again after a failed save writes the same entry and never a second one
  const tx = { id: req.ledgerEntryId || `tx_${req.id}`, recorded: new Date().toISOString(), by: by || 'holder portal', type: 'exercise', date, grantId: g.id, shares: req.shares, note: 'Requested by the holder in the portal' };
  // the value used is kept on the entry, so that editing the value list later cannot change what was issued
  if (g.awardType === 'SAR') { const value = fmvAt(data, date)?.value; if (value > 0) tx.fmv = value; }
  // checked before the holder is told: the ledger only ever gains an entry the server will accept
  const problems = previewEntries(data, [tx]);
  if (problems.length) throw new Error(problems.map((p) => p.message).join(' '));
  await post(`/requests/${encodeURIComponent(req.id)}/decide`, { decision: 'approved', note, ledgerEntryId: tx.id });
  // the app may have reloaded its copy (or opened another company) while the server was answering
  if (globalThis.EQUITY_COMPANY_ID !== company) {
    throw new Error('Approved, but another company is open now. Record the exercise on the company it belongs to.');
  }
  if (!current().ledger.some((e) => e.id === tx.id)) current().ledger.push(tx);
  return tx;
}
// approved on the server, but the save that should have followed never happened
export const isUnrecorded = (data, r) => r.status === 'approved' && !r.tracked && !!r.ledgerEntryId && !data.ledger.some((e) => e.id === r.ledgerEntryId);
export const declineRequest = (req, note = '') => post(`/requests/${encodeURIComponent(req.id)}/decide`, { decision: 'declined', note });

// ---------- files sent in through the portal ----------
const kb = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
export const waitingUploads = (loaded) => (loaded?.uploads || []).filter(u => u.status === 'pending');
// The review list on the Documents page. Nothing here is a company document until it is accepted.
export function uploadInboxHtml(loaded) {
  const waiting = waitingUploads(loaded), done = (loaded?.uploads || []).filter(u => u.status !== 'pending').slice(0, 8);
  const who = (u) => `${esc(u.by)}<div class="muted">${esc(u.email)}${u.guest ? ', contributor' : ''}</div>`;
  const body = loaded?.error ? `<p class="error" role="alert">${esc(loaded.error)}</p>` : !loaded ? '<p class="muted">Loading…</p>' : !waiting.length ? '<p class="muted">Nothing waiting. Files that stakeholders and invited contributors send you appear here.</p>'
    : `<table><thead><tr><th>File</th><th>From</th><th>Sent</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${waiting.map(u => `<tr><td>${esc(u.filename)}<div class="muted">${kb(u.size)}${u.note ? ` · “${esc(u.note)}”` : ''}</div></td><td>${who(u)}</td><td>${day(u.createdAt)}</td><td><button class="btn small" data-portal-act="upload-file" data-id="${esc(u.id)}">Download</button> <button class="btn small primary" data-portal-act="upload-accept" data-id="${esc(u.id)}">Accept</button> <button class="btn small danger" data-portal-act="upload-decline" data-id="${esc(u.id)}">Decline</button></td></tr>`).join('')}</tbody></table><p class="muted">Files are not scanned for viruses. Accepting files the document with the company; it changes no numbers.</p>`;
  return `<section class="card scroll"><div class="head"><h2>Documents to review${waiting.length ? ` <span class="tag pending">${waiting.length}</span>` : ''}</h2><button class="btn small" data-portal-act="refresh">Refresh</button></div>${body}
    ${done.length ? `<details><summary>Recently reviewed</summary><table><tbody>${done.map(u => `<tr><td>${esc(u.filename)}</td><td>${who(u)}</td><td>${day(u.decidedAt)}</td><td><span class="tag ${u.status === 'accepted' ? 'ok' : 'declined'}">${esc(u.status)}</span> <span class="muted">${esc(u.decisionNote)}</span></td></tr>`).join('')}</tbody></table></details>` : ''}</section>`;
}
function guestsHtml(loaded) {
  if (!companyId()) return '';
  const guests = (loaded.holders || []).filter(h => h.guest);
  const state = (h) => h.accepted ? `Signed up${h.lastLogin ? ', last sign-in ' + day(h.lastLogin) : ''}${h.twoStep ? ', two-step on' : ''}` : h.inviteLive ? 'Invited, link expires ' + day(h.inviteExpiresAt) : 'Invitation expired';
  return `<section class="card"><h2>Outside contributors</h2><p class="muted">For people who hold no shares, such as a lawyer or an accountant. They can send you documents, and see only what they sent and any deal room you invited them to: no holdings, no cap table.</p>
    ${guests.length ? `<table><thead><tr><th>Name</th><th>Email</th><th>Status</th><th></th></tr></thead><tbody>${guests.map(h => `<tr><td>${esc(h.name)}</td><td>${esc(h.email)}</td><td class="muted">${esc(state(h))}</td><td><button class="btn small" data-portal-act="guest-invite" data-id="${esc(h.holderId)}">Send new invite</button> <button class="btn small danger" data-portal-act="revoke" data-id="${esc(h.holderId)}">Revoke access</button></td></tr>`).join('')}</tbody></table>` : ''}
    <form class="stack" data-portal-form="guest"><div class="row"><label>Name<input name="name" maxlength="200" required></label><label>Email<input name="email" type="email" required></label><button class="btn primary">Create invitation</button></div></form></section>`;
}
export const inviteGuest = async ({ name, email }) => { const inv = await post('/guests', { name, email }); return { message: `Send ${inv.email} this one-time link (valid 7 days): ${inv.link}`, link: inv.link, changed: false, reload: true }; };
export const handleGuestForm = (form) => inviteGuest(Object.fromEntries(new FormData(form))).catch(e => ({ message: e.message, changed: false }));

// ---------- HTML ----------
const tag = (t) => `<span class="tag ${t === 'approved' ? 'ok' : t === 'declined' ? 'declined' : t === 'cancelled' ? 'withdrawn' : 'pending'}">${esc(t)}</span>`;
// loaded = result of loadPortalAdmin(); `base` is where the holder page lives (location.origin + path).
export function portalAdminHtml(data, loaded = {}, { asOf = today() } = {}) {
  const st = deriveState(data, asOf);
  const byId = new Map((loaded.holders || []).map(h => [h.holderId, h]));
  // requests checked by the server have their own page; these are the simple ones
  const simple = (loaded.requests || []).filter(r => !r.tracked);
  const unrecorded = simple.filter(r => isUnrecorded(data, r));
  const pending = simple.filter(r => r.status === 'pending');
  const recent = simple.filter(r => r.status !== 'pending' && !isUnrecorded(data, r)).slice(0, 10);
  const checked = (loaded.requests || []).filter(r => r.tracked && ['pending', 'approved', 'awaiting_payment', 'payment_reported'].includes(r.status)).length;
  const holders = data.stakeholders.map(s => ({ s, a: accessStatus(data, st, s), h: byId.get(s.id) })).filter(x => x.a.code !== 'none');
  const status = (x) => {
    const h = x.h;
    if (!h) return x.a.code === 'noemail' ? 'Needs an email' : 'Not invited';
    if (h.accepted) return `Signed up${h.lastLogin ? ', last sign-in ' + day(h.lastLogin) : ''}${h.twoStep ? ', two-step on' : ''}`;
    if (h.inviteLive) return 'Invited, link expires ' + day(h.inviteExpiresAt);
    return h.invitedAt ? 'Invitation expired' : 'Not invited';
  };
  const reqRow = (r, actions) => `<tr><td>${esc(r.holderName)}</td><td>${esc(r.grantLabel)}</td><td class="r">${num(r.shares)}</td><td class="r">$${Number(r.cost).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td>${day(r.createdAt)}</td><td>${actions ? `<button class="btn small primary" data-portal-act="approve" data-id="${esc(r.id)}">Approve</button> <button class="btn small danger" data-portal-act="decline" data-id="${esc(r.id)}">Decline</button>` : `${tag(r.status)} <span class="muted">${esc(r.decisionNote || '')}</span>`}</td></tr>`;
  return `${companyId() ? `<section class="card narrow"><h2>Server connection</h2><p class="muted">Signed in: the portal uses your account for this company (owners and admins only). ${loaded.error ? `<span class="error">${esc(loaded.error)}</span>` : 'Connected.'}</p></section>` : `<section class="card narrow"><h2>Server connection</h2>
    <p class="muted">The portal runs on your server so holders can sign in from anywhere. Paste the <code>PORTAL_ADMIN_TOKEN</code> you set on the server. It stays in this browser tab only.</p>
    <form class="stack" data-portal-form="token"><label>Admin token<input name="token" type="password" autocomplete="off" value="${esc(getAdminToken())}" placeholder="PORTAL_ADMIN_TOKEN"></label><div class="row"><button class="btn">Save token</button> ${loaded.error ? `<span class="error">${esc(loaded.error)}</span>` : loaded.needsToken ? '<span class="muted">Not connected yet.</span>' : '<span class="muted">Connected.</span>'}</div></form></section>`}
  <section class="card"><div class="head"><h2>Exercise requests</h2><button class="btn small" data-portal-act="refresh">Refresh</button></div>
    ${pending.length ? `<table><thead><tr><th>Holder</th><th>Award</th><th class="r">Units</th><th class="r">Cost</th><th>Asked</th><th></th></tr></thead><tbody>${pending.map(r => reqRow(r, true)).join('')}</tbody></table>
    <p class="muted">Approving records the exercise on the ledger (today's date) and issues the shares. Check that you have received payment first.</p>` : '<p class="muted">No requests waiting.</p>'}
    ${unrecorded.length ? `<h2>Approved, but not on the ledger</h2><p class="muted">The approval was taken and the entry was never saved.</p><table><tbody>${unrecorded.map(r => `<tr><td>${esc(r.holderName)}</td><td>${esc(r.grantLabel)}</td><td class="r">${num(r.shares)}</td><td><button class="btn small primary" data-portal-act="record" data-id="${esc(r.id)}">Record the exercise</button></td></tr>`).join('')}</tbody></table>` : ''}
    ${checked ? `<p><a href="#/exercises">${checked} open request${checked === 1 ? '' : 's'} on Exercises &amp; cash-outs</a></p>` : ''}
    ${recent.length ? `<h2>Recently decided</h2><table><tbody>${recent.map(r => reqRow(r, false)).join('')}</tbody></table>` : ''}</section>
  <section class="card"><div class="head"><h2>Holder access</h2><div class="row"><button class="btn small" data-portal-act="publish">Publish latest numbers to all invited holders</button></div></div>
    <p class="muted">Each holder sees their own holdings (and the cap table only if you allow it under Holder views), and can send you documents to review on the Documents page. After you record anything new, publish again so they see it.</p>
    <table><thead><tr><th>Holder</th><th>Email</th><th>Status</th><th>Last published</th><th></th></tr></thead><tbody>
    ${holders.map(x => `<tr><td>${esc(x.s.name)}</td><td>${esc(x.s.email || '')}</td><td>${x.h?.accepted ? '<span class="tag ok">Signed up</span> ' : x.h?.inviteLive ? '<span class="tag sent">Invited</span> ' : ''}<span class="muted">${esc(status(x))}</span></td><td>${day(x.h?.publishedAt) || '<span class="muted">never</span>'}</td><td>${x.s.email ? `<button class="btn small" data-portal-act="invite" data-id="${esc(x.s.id)}">${x.h?.accepted || x.h?.invitedAt ? 'Send new invite' : 'Invite'}</button> ` : ''}${x.h ? `<button class="btn small danger" data-portal-act="revoke" data-id="${esc(x.s.id)}">Revoke access</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Nobody holds anything yet.</td></tr>'}
    </tbody></table><div id="portal-msg" class="muted"></div></section>
  ${guestsHtml(loaded)}`;
}

// One handler for every data-portal-act button and the token form. -> {message, changed, link?, reload}
// `changed` means `data` was modified: save it. `reload` means re-run loadPortalAdmin() and re-render.
export async function handlePortalAction(data, el, { asOf = today(), loaded, current = () => data, by, save = () => {} } = {}) {
  const act = el.dataset.portalAct, id = el.dataset.id;
  try {
    if (act === 'refresh') return { message: '', changed: false, reload: true };
    if (act === 'publish') { const r = await publishSnapshots(data, asOf); return { message: `Published ${r.published} holder${r.published === 1 ? '' : 's'}.`, changed: false, reload: true }; }
    if (act === 'invite') {
      const inv = await inviteHolder(data, id, asOf);
      return { message: `Send ${inv.email} this one-time link (valid 7 days): ${inv.link}`, link: inv.link, changed: true, reload: true };
    }
    if (act === 'revoke') {
      const s = data.stakeholders.find(x => x.id === id) || (loaded?.holders || []).find(x => x.holderId === id);
      if (!await confirmDialog(`Remove ${s?.name || 'this holder'}'s access?`, { text: 'They will be signed out and their published data deleted.', confirmLabel: 'Remove access', danger: true })) return { message: '', changed: false };
      await revokeAccess(data, id); return { message: 'Access removed.', changed: true, reload: true };
    }
    if (act === 'guest-invite') { const h = (loaded?.holders || []).find(x => x.holderId === id); return h ? await inviteGuest(h) : { message: 'Refresh and try again.', changed: false, reload: true }; }
    if (act.startsWith('upload-')) {
      const u = (loaded?.uploads || []).find(x => x.id === id);
      if (!u) return { message: 'Refresh and try again.', changed: false, reload: true };
      const path = `/admin/uploads/${encodeURIComponent(id)}`;
      if (act === 'upload-file') {
        const res = await fetch(API() + path + '/file', { credentials: 'same-origin', headers: authHeaders() });
        if (!res.ok) throw new Error('The file could not be downloaded.');
        saveBlob(await res.blob(), u.filename); return { message: '', changed: false };
      }
      if (act === 'upload-accept') { await post(path + '/decide', { decision: 'accepted' }); return { message: `Accepted "${u.filename}". It is now under Uploaded documents.`, changed: false, reload: true, documents: true }; }
      const note = await promptDialog(`Decline "${u.filename}"?`, { text: 'The file is deleted.', label: 'Reason (the sender will see it)', confirmLabel: 'Decline and delete', danger: true });
      if (note === null) return { message: '', changed: false };
      await post(path + '/decide', { decision: 'declined', note }); return { message: 'Declined.', changed: false, reload: true };
    }
    if (act === 'record') {
      const req = (loaded?.requests || []).find(r => r.id === id);
      if (!req || !isUnrecorded(current(), req)) return { message: 'Refresh and try again.', changed: false, reload: true };
      await approveRequest(current(), req, { current, by });
      return { message: 'Recorded on the ledger.', changed: true, reload: true };
    }
    if (act === 'approve' || act === 'decline') {
      const req = (loaded?.requests || []).find(r => r.id === id);
      if (!req) return { message: 'Refresh and try again.', changed: false, reload: true };
      if (act === 'decline') { const note = await promptDialog('Decline this request?', { label: 'Reason (the holder will see it)', confirmLabel: 'Decline', danger: true }); if (note === null) return { message: '', changed: false }; await declineRequest(req, note); return { message: 'Declined.', changed: false, reload: true }; }
      if (!await confirmDialog(`Approve ${num(req.shares)} units of ${req.grantLabel} for ${req.holderName}?`, { text: 'This records the exercise on the ledger.', confirmLabel: 'Approve and record' })) return { message: '', changed: false };
      await approveRequest(current(), req, { current, by });
      save(); // the holder's page shows only what the server holds, so the entry is sent before it is published
      try { await publishSnapshots(current(), asOf, [req.holderId]); } catch { /* the numbers update on the next publish */ }
      return { message: 'Approved and recorded on the ledger.', changed: true, reload: true };
    }
  } catch (e) { return { message: e.message, changed: false }; }
  return { message: '', changed: false };
}
export function handleTokenForm(form) { setAdminToken(new FormData(form).get('token') || ''); return { message: '', changed: false, reload: true }; }
