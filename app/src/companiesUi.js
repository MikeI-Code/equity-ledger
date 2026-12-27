// Server-mode screens: Companies page (create, rename, members and invites with roles, versions, delete,
// import from this browser), invitation acceptance, sessions and password on the Security page, the save
// status bar (saving / offline / changed elsewhere) and view-only mode. main.js renders the HTML these return
// and calls installCompanyHandlers() once.
import { READ_ACTIONS } from './readActions.js';
import { rolesSection, refreshRoles } from './accessPages.js';
import * as store from './store.js';
import { confirmDialog, promptDialog, toast } from './ui.js';
import { unlessUnsaved } from './leaving.js';
import { esignStatusHtml, installEsignStatus } from './esignStatus.js';
const alert = (m) => toast(m, 'error');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (ms) => ms ? new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';
const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', viewer: 'Viewer (read only)', custom: 'Custom role' };
const manages = (c) => c?.role === 'owner' || c?.role === 'admin';
const ui = { loadedFor: null, members: null, versions: null, msg: '', link: '', sessions: null, invite: null, inviteFor: null, assistFor: null, tokens: null, pending: null, newToken: null };
let ctx = { render() {}, go() {}, user() { return null; }, onSwitch() {} };
const rerender = () => ctx.render();
const say = (m, link = '') => { ui.msg = m; ui.link = link; rerender(); };
const fail = (e) => say(e.message || String(e));

// ---------- Companies page ----------
function ensureLoaded(c) {
  if (!c || ui.loadedFor === c.id) return;
  ui.loadedFor = c.id; ui.members = null; ui.versions = null;
  if (c.role === 'custom') return; // the member list and versions are not part of a custom role
  refreshRoles();
  store.membersOf(c.id).then(r => { ui.members = r; rerender(); }).catch(e => { ui.members = { error: e.message }; rerender(); });
  if (c.role !== 'viewer') store.versionsOf(c.id).then(r => { ui.versions = r.versions; rerender(); }).catch(() => { ui.versions = []; });
}
export function companiesPage() {
  if (!store.serverMode()) return `<div class="head"><h1>Companies</h1></div><section class="card narrow"><p>Several companies per login need the Equity Ledger server. This copy runs in the browser only, so it keeps one company per account.</p></section>`;
  const user = ctx.user(); const list = store.companies(); const cur = store.currentCompany();
  ensureLoaded(cur);
  const local = store.localDataFor(user.email);
  const msg = ui.msg ? `<p class="notice" role="status">${esc(ui.msg)}${ui.link ? `<br><input class="copy" readonly value="${esc(ui.link)}" data-select>` : ''}</p>` : '';
  const manage = manages(cur);
  const owner = cur?.role === 'owner';
  const m = ui.members;
  const roleSelect = (mem) => {
    const can = manage && (owner || !['owner', 'custom'].includes(mem.role)) && mem.userId !== user.id;
    if (!can) return esc(ROLE_LABEL[mem.role]);
    return `<select data-co-role="${esc(mem.userId)}" aria-label="Role for ${esc(mem.email)}">${['owner', 'admin', 'viewer'].filter(r => owner || r !== 'owner').map(r => `<option value="${r}" ${r === mem.role ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}${mem.role === 'custom' ? '<option value="custom" selected disabled>Custom role</option>' : ''}</select>`;
  };
  return `<div class="head"><h1>Companies</h1></div>${msg}
  <section class="card"><h2>Your companies</h2>
    ${list.length ? `<table><thead><tr><th>Company</th><th>Your role</th><th></th></tr></thead><tbody>${list.map(c => `<tr><td>${esc(c.name)}${c.id === cur?.id ? ' <span class="tag issued">open</span>' : ''}</td><td>${esc(ROLE_LABEL[c.role])}</td><td>${c.id === cur?.id ? '' : `<button class="btn small" data-co-act="select" data-id="${esc(c.id)}">Open</button>`}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">You are not in any company yet.</p>'}
    <form class="row" data-co-form="create"><label class="asof">New company <input name="name" required maxlength="200" placeholder="Acme, Inc."></label><button class="btn primary">Create company</button></form>
    ${local ? `<div class="card inset"><h3>Import from this browser</h3><p class="muted">This browser has company data saved by the browser-only version for ${esc(user.email)}${local.company?.name ? ` (${esc(local.company.name)})` : ''}. Import it into a new company on the server so you can use it from any device.</p>
      <div class="row"><button class="btn primary" data-co-act="import">Import into a new company</button><button class="btn ghost" data-co-act="clear-local">Delete the copy in this browser</button></div></div>` : ''}
  </section>
  ${cur ? `<section class="card"><div class="head"><h2>${esc(cur.name)}</h2><span class="muted">your role: ${esc(ROLE_LABEL[cur.role])}</span></div>
    ${manage ? `<form class="row" data-co-form="rename"><label class="asof">Name <input name="name" required maxlength="200" value="${esc(cur.name)}"></label><button class="btn">Rename</button></form>` : ''}
    <h3>Members</h3>
    ${cur.role === 'custom' ? '<p class="muted">Your role does not include the member list.</p><p><button class="btn small ghost" data-co-act="leave">Leave this company</button></p>' : !m ? '<p class="muted">Loading…</p>' : m.error ? `<p class="error">${esc(m.error)}</p>` : `<table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th></th></tr></thead><tbody>${m.members.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.email)}</td><td>${roleSelect(x)}</td><td>${x.userId === user.id ? `<button class="btn small ghost" data-co-act="leave">Leave</button>` : manage && (owner || x.role !== 'owner') ? `<button class="btn small danger" data-co-act="remove" data-id="${esc(x.userId)}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table>
      ${m.invites.length ? `<h3>Open invitations</h3><table><tbody>${m.invites.map(i => `<tr><td>${esc(i.email)}</td><td>${esc(ROLE_LABEL[i.role])}</td><td class="muted">expires ${esc(when(i.expiresAt))}</td><td><button class="btn small ghost" data-co-act="revoke-invite" data-id="${esc(i.id)}">Cancel</button></td></tr>`).join('')}</tbody></table>` : ''}`}
    ${manage ? `<form class="row" data-co-form="invite"><label class="asof">Invite by email <input name="email" type="email" required></label><label class="asof">Role <select name="role">${['viewer', 'admin', ...(owner ? ['owner'] : [])].map(r => `<option value="${r}">${ROLE_LABEL[r]}</option>`).join('')}</select></label><button class="btn primary">Create invitation link</button></form>
      <p class="muted">You get a one-time link valid for 7 days. Send it to the person; they sign in (or create an account) with that email to join. Viewers can read everything but change nothing.</p>` : ''}
    ${manage && ui.versions?.length ? `<details><summary>Earlier versions (last ${ui.versions.length})</summary><table><tbody>${ui.versions.map((v, n) => `<tr><td>Version ${esc(v.version)}</td><td>${esc(when(v.updatedAt))}</td><td>${esc((m?.members || []).find(x => x.userId === v.updatedBy)?.email || '')}</td><td>${n === 0 ? '<span class="muted">current</span>' : !owner ? '' : `<button class="btn small" data-co-act="restore" data-v="${esc(v.version)}">Restore</button>`}</td></tr>`).join('')}</tbody></table></details>` : ''}
    ${owner ? `<p><button class="btn danger" data-co-act="delete">Delete this company</button> <span class="muted">Removes its data, versions, members and invitations for everyone.</span></p>` : ''}
  </section>` : ''}${rolesSection(() => { ui.loadedFor = null; })}${pendingImportsHtml(cur)}`;
}

// ---------- AI assistant access (MCP): pending imports panel, and tokens on the Security page ----------
function ensureAssistant(c) {
  // Reload when the company changes, or when the cached list is over 10 seconds old (each visit to the page).
  if (!c || (ui.assistFor === c.id && Date.now() - (ui.assistAt || 0) < 10000)) return;
  const same = ui.assistFor === c.id;
  ui.assistFor = c.id; ui.assistAt = Date.now();
  if (!same) { ui.tokens = null; ui.pending = null; }
  store.mcpTokens(c.id).then(r => { ui.tokens = r; rerender(); }).catch(e => { ui.tokens = { error: e.message }; rerender(); });
  if (c.role !== 'viewer') store.pendingImports(c.id).then(r => { ui.pending = r; rerender(); }).catch(e => { ui.pending = { error: e.message }; rerender(); });
}
const countsLine = (c, kind) => kind === 'formation' ? `Formation record: ${c.founders ?? 0} founder${c.founders === 1 ? '' : 's'}, ${c.documents ?? 0} document${c.documents === 1 ? '' : 's'}${c.vestingUpdates ? `, ${c.vestingUpdates} vesting update${c.vestingUpdates === 1 ? '' : 's'}` : ''}${c.poolProposed ? ', option pool to confirm' : ''}` : kind === 'signed' ? `${c.envelopes ?? 0} signed envelope${c.envelopes === 1 ? '' : 's'} imported from another SignuDoc instance` : `${c.entries ?? 0} ledger entries, ${c.stakeholders ?? 0} stakeholders, ${c.classes ?? 0} classes${c.skipped ? `, ${c.skipped} skipped` : ''}${c.mismatches ? `, <b>${c.mismatches} to review</b>` : ', reconciles'}`;
function pendingImportsHtml(cur) {
  if (!manages(cur)) return '';
  ensureAssistant(cur);
  const p = ui.pending;
  const rows = p?.imports || [];
  return `<section class="card" id="pending-imports"><div class="row"><h2>Pending imports ${rows.length ? `<span class="tag warn">${rows.length}</span>` : ''}</h2><button class="btn small ghost" data-co-act="refresh-imports">Refresh</button></div>
    <p class="muted">Drafts an AI assistant staged through the Equity Ledger connection, and signed envelopes staged from another SignuDoc instance. Nothing here has changed the cap table: review each one, then accept or discard it.</p>
    ${!p ? '<p class="muted">Loading…</p>' : p.error ? `<p class="error">${esc(p.error)}</p>` : !rows.length ? '<p class="muted">Nothing is waiting for review.</p>'
      : `<table><thead><tr><th>Staged</th><th>By</th><th>What</th><th></th></tr></thead><tbody>${rows.map(i => `<tr><td>${esc(when(i.createdAt))}</td><td>${esc(i.by)}<div class="muted">via ${esc(i.via)}</div></td><td>${countsLine(i.counts, i.kind)}<div class="muted">${i.kind === 'signed' ? 'Originals are filed when you accept' : i.kind === 'formation' ? ((i.counts?.documents || 0) === 0 ? 'Record only: add the documents when you review it' : 'Nothing is applied until you review it') : i.target === 'this_company' ? 'Adds to this company' : 'Builds a new company'}</div></td><td class="r"><button class="btn small primary" data-co-act="review-import" data-id="${esc(i.id)}">Review</button> <button class="btn small ghost" data-co-act="discard-import" data-id="${esc(i.id)}">Discard</button></td></tr>`).join('')}</tbody></table>`}
  </section>`;
}
const EXPIRY = [['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['', 'No expiry']];
function assistantAccessHtml() {
  const cur = store.currentCompany(); if (!cur || cur.role === 'custom') return '';
  ensureAssistant(cur);
  const t = ui.tokens; const draftOk = cur.role !== 'viewer';
  const url = (globalThis.location ? globalThis.location.origin : '') + '/api/mcp';
  const nt = ui.newToken;
  return `<section class="card" id="assistant-access"><h2>AI assistant access</h2>
    <p class="muted">Lets an AI assistant on your own computer read <b>${esc(cur.name)}</b> and stage imports for you to approve here. Each token is for this company only, never gives more access than you have, and can be revoked at any time. Setup steps are in MCP.md.</p>
    ${nt ? `<div class="notice" role="status"><b>Copy your token now. It is shown once and cannot be recovered.</b>
      <input class="copy" readonly value="${esc(nt.token)}" data-select aria-label="New token">
      <p class="muted">Server address (send the token as <code>Authorization: Bearer &lt;token&gt;</code>; MCP.md has the steps for common clients):</p><input class="copy" readonly value="${esc(url)}" data-select aria-label="Server address">
      <button class="btn small" data-co-act="token-done">I have copied it</button></div>` : ''}
    <form class="row" data-co-form="mcp-token"><label class="asof">Name <input name="name" required maxlength="80" placeholder="Laptop, work computer"></label>
      <label class="asof">Access <select name="scope"><option value="read">Read only</option>${draftOk ? '<option value="draft">Read and stage drafts</option>' : ''}</select></label>
      <label class="asof">Expires <select name="days">${EXPIRY.map(([v, l]) => `<option value="${v}" ${v === '90' ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button class="btn primary">Create token</button></form>
    ${!t ? '<p class="muted">Loading…</p>' : t.error ? `<p class="error">${esc(t.error)}</p>` : !t.tokens.length ? '<p class="muted">No tokens yet.</p>'
      : `<table><thead><tr><th>Name</th><th>Access</th><th>Last used</th><th>Expires</th><th></th></tr></thead><tbody>${t.tokens.map(k => `<tr class="${k.status === 'active' ? '' : 'muted'}"><td>${esc(k.name)}<div class="muted">${esc(k.hint)}${t.role !== 'viewer' && k.email ? ' · ' + esc(k.email) : ''}</div></td><td>${k.scope === 'draft' ? 'Read and draft' : 'Read only'}</td><td>${k.lastUsedAt ? esc(when(k.lastUsedAt)) : 'Never'}</td><td>${k.status === 'revoked' ? 'Revoked' : k.status === 'expired' ? 'Expired' : k.expiresAt ? esc(when(k.expiresAt)) : 'Never'}</td><td class="r">${k.status === 'active' ? `<button class="btn small ghost" data-co-act="revoke-token" data-id="${esc(k.id)}">Revoke</button>` : ''}</td></tr>`).join('')}</tbody></table>`}
    <p class="muted">Every call an assistant makes is recorded in the company's audit log. Assistants can only stage drafts; you accept them under Companies, Pending imports.</p>
  </section>`;
}

// ---------- invitation link: #/invite/<token> ----------
export function invitePage(token, signedIn) {
  if (ui.inviteFor !== token) {
    ui.inviteFor = token; ui.invite = null;
    store.inspectInvite(token).then(r => { ui.invite = r; rerender(); }).catch(e => { ui.invite = { error: e.message }; rerender(); });
  }
  const i = ui.invite;
  const body = !i ? '<p class="muted">Checking the invitation…</p>' : i.error ? `<p class="error">${esc(i.error)}</p>`
    : `<p>You are invited to <b>${esc(i.company)}</b> as ${esc(ROLE_LABEL[i.role])}, for <b>${esc(i.email)}</b>.</p>
      ${signedIn ? (signedIn.email === i.email ? `<button class="btn primary" data-co-act="accept" data-token="${esc(token)}">Join ${esc(i.company)}</button>`
        : `<p class="error">You are signed in as ${esc(signedIn.email)}. Sign out and sign in as ${esc(i.email)} to accept.</p>`)
        : `<p class="row"><a class="btn primary" href="#/${i.existing ? 'login' : 'signup'}">${i.existing ? 'Sign in to accept' : 'Create an account to accept'}</a></p>`}`;
  return `<section class="card narrow"><h1>Invitation</h1>${body}${ui.msg ? `<p class="error">${esc(ui.msg)}</p>` : ''}</section>`;
}
export function rememberInvite(token) { try { sessionStorage.setItem('el_invite', token); } catch { /* private mode */ } }

// ---------- Security page additions (server mode) ----------
export function accountSecurityHtml() {
  if (!store.serverMode()) return '';
  if (!ui.sessions) store.listSessions().then(r => { ui.sessions = r.sessions; rerender(); }).catch(e => { ui.sessions = { error: e.message }; rerender(); }), ui.sessions = 'loading';
  const s = ui.sessions;
  return `<section class="card narrow"><h2>Password</h2>
    <form class="stack" data-co-form="password"><label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
    <label>New password <span class="muted">(10+ characters)</span><input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
    <button class="btn">Change password</button><p class="muted">Changing it signs out your other devices.</p></form></section>
  <section class="card narrow"><h2>Where you're signed in</h2>
    ${s === 'loading' ? '<p class="muted">Loading…</p>' : s?.error ? `<p class="error">${esc(s.error)}</p>` : `<table><tbody>${(s || []).map(x => `<tr><td>${esc(shortUa(x.ua))}${x.current ? ' <span class="tag issued">this device</span>' : ''}<div class="muted">${esc(x.ip || '')} · since ${esc(when(x.createdAt))} · last active ${esc(when(x.lastSeenAt))}</div></td><td>${x.current ? '' : `<button class="btn small danger" data-co-act="revoke-session" data-id="${esc(x.id)}">Sign out</button>`}</td></tr>`).join('')}</tbody></table>`}
    <p class="muted">Sessions end after 12 hours without activity and after 7 days at most.</p></section>
  ${store.currentRole() === 'custom' ? '' : esignStatusHtml()}
  ${assistantAccessHtml()}`;
}
function shortUa(ua) { const m = String(ua || '').match(/(Firefox|Edg|Chrome|Safari)\/[\d.]+/); const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : ''; return [m ? m[1].replace('Edg', 'Edge') : 'Browser', os].filter(Boolean).join(' on '); }

// ---------- company switcher (header) ----------
export function switcherHtml() {
  if (!store.serverMode()) return '';
  const list = store.companies(); const cur = store.currentCompany();
  return `<select class="co-switch" data-co-switch aria-label="Company">${list.map(c => `<option value="${esc(c.id)}" ${c.id === cur?.id ? 'selected' : ''}>${esc(c.name)}${c.role === 'viewer' ? ' (view only)' : ''}</option>`).join('')}${cur ? '' : '<option value="" selected>No company</option>'}<option value="__manage">Manage companies…</option></select>`;
}

// ---------- view-only mode ----------
// Forms that only navigate, filter or work something out without recording it stay usable; everything else is
// disabled. The server refuses writes anyway.
const NAV_FORMS = new Set(['ctsearch', 'secsearch', 'rp-search', 'roundinput', 'exitinput', 'fmvinput', 'scn-compare', 'sm-add', 'sm-terms',
  'word-make', 'doc-minutes', 'rp-opts', 'slip-exits', 'comp-input', 'val-inputs']);
export function applyReadOnly(root) {
  if (store.canWrite()) return;
  const content = root.querySelector('.content'); if (!content) return;
  content.insertAdjacentHTML('afterbegin', '<p class="notice" role="status">You have view-only access to this company. Changes cannot be saved; ask an owner or admin for edit access.</p>');
  for (const f of content.querySelectorAll('form[data-form], form[data-portal-form], form[data-co-form="rename"], form[data-co-form="invite"]')) {
    if (NAV_FORMS.has(f.dataset.form)) continue;
    for (const el of f.querySelectorAll('input, select, textarea, button')) el.disabled = true;
  }
  for (const b of content.querySelectorAll('button[data-act], button[data-portal-act], button[data-sign-act]')) if (!READ_ACTIONS.has(b.dataset.act)) b.disabled = true;
}

// ---------- save status bar ----------
async function keepChanges(render) {
  const ok = await confirmDialog('Keep your changes?', {
    text: 'Your changes are added on top of the version saved elsewhere. Nothing already recorded there is removed.',
    confirmLabel: 'Keep mine',
  });
  if (ok) store.keepMine().then(render).catch((e) => alert(e.message));
}
async function discardChanges(render) {
  const ok = await confirmDialog('Discard unsaved changes?', {
    text: 'The last saved version is loaded again.', confirmLabel: 'Discard', danger: true,
  });
  if (ok) store.reloadCompany().then(render).catch((e) => alert(e.message));
}
export function installSyncBar(render) {
  let bar = document.getElementById('syncbar');
  if (!bar) { bar = document.createElement('div'); bar.id = 'syncbar'; bar.setAttribute('role', 'status'); document.body.appendChild(bar); }
  const show = (s) => {
    if (s.restored) render(); // the server turned the change away: draw what it holds
    const loud = ['offline', 'conflict', 'error', 'readonly', 'refused'].includes(s.state);
    bar.className = 'syncbar ' + s.state + (loud ? ' loud' : '');
    bar.innerHTML = s.state === 'idle' ? '' : `<span>${esc(s.message)}</span>${s.state === 'conflict' ? ' <button class="btn small primary" data-sync="reload">Reload latest</button> <button class="btn small" data-sync="mine">Keep my version</button>' : ''}${s.state === 'offline' ? ' <button class="btn small" data-sync="retry">Retry now</button>' : ''}${s.state === 'refused' ? ' <button class="btn small" data-sync="discard">Discard unsaved changes</button>' : ''}`;
    // the first save makes the company, after the page was drawn without one
    const picker = document.querySelector('.top .co-switch');
    if (picker && store.currentCompany() && picker.value !== store.currentCompany().id) picker.outerHTML = switcherHtml();
    const tag = document.querySelector('.top .sync'); if (tag) tag.textContent = s.state === 'saving' ? 'Saving…' : s.state === 'saved' ? 'Saved' : s.state === 'pending' ? 'Unsaved' : s.state === 'offline' ? 'Offline' : s.state === 'conflict' ? 'Changed elsewhere' : s.state === 'refused' ? 'Not saved' : '';
  };
  store.onStatus(show); show(store.syncStatus());
  bar.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-sync]'); if (!b) return;
    if (b.dataset.sync === 'reload') store.reloadCompany().then(render).catch(e => alert(e.message));
    else if (b.dataset.sync === 'mine') keepChanges(render);
    else if (b.dataset.sync === 'discard') discardChanges(render);
    else store.flush();
  });
}

// ---------- events ----------
export function installCompanyHandlers(app, c) {
  ctx = c; installEsignStatus(app, c);
  const switched = () => { ui.loadedFor = null; ui.msg = ''; ui.link = ''; ctx.onSwitch(); };
  app.addEventListener('change', (ev) => {
    const sw = ev.target.closest('[data-co-switch]');
    if (sw) {
      if (sw.value === '__manage') { ctx.go('companies'); return; }
      unlessUnsaved((how) => store.selectCompany(sw.value, how)).then((left) => {
        if (left) { switched(); ctx.go('dashboard'); }
        ctx.render(); // staying puts the switcher back to the company that is open
      }).catch(fail);
      return;
    }
    const rs = ev.target.closest('[data-co-role]');
    if (rs) store.changeRole(store.currentCompany().id, rs.dataset.coRole, rs.value).then(() => { ui.loadedFor = null; say('Role changed.'); }).catch(e => { ui.loadedFor = null; fail(e); });
  });
  app.addEventListener('submit', (ev) => {
    const f = ev.target.closest('[data-co-form]'); if (!f) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const d = Object.fromEntries(new FormData(f)); const cur = store.currentCompany();
    const k = f.dataset.coForm;
    if (k === 'create') {
      unlessUnsaved((how) => store.createCompany(d.name.trim(), null, how))
        .then((left) => { if (left) { switched(); ctx.go('dashboard'); ctx.render(); } }).catch(fail);
    }
    else if (k === 'rename') store.renameCompany(cur.id, d.name.trim()).then(() => say('Renamed.')).catch(fail);
    else if (k === 'invite') store.inviteMember(cur.id, d.email.trim(), d.role).then(r => { ui.loadedFor = null; say(`Send ${r.email} this one-time link (valid 7 days):`, r.link); }).catch(fail);
    else if (k === 'mcp-token') store.createMcpToken(cur.id, { name: d.name.trim(), scope: d.scope, expiresInDays: d.days ? Number(d.days) : null }).then(r => { ui.newToken = { token: r.token }; ui.assistFor = null; rerender(); }).catch(e => alert(e.message));
    else if (k === 'password') store.changePassword(d.current, d.password).then(() => { ui.sessions = null; f.reset(); toast('Password changed. Other devices were signed out.'); rerender(); }).catch(e => alert(e.message));
  });
  app.addEventListener('click', (ev) => {
    if (ev.target.matches?.('[data-select]')) { ev.target.select(); return; } // a click picks up the whole value
    const b = ev.target.closest('[data-co-act]'); if (!b) return;
    ev.preventDefault();
    const act = b.dataset.coAct; const cur = store.currentCompany(); const user = ctx.user();
    if (act === 'select') {
      unlessUnsaved((how) => store.selectCompany(b.dataset.id, how))
        .then((left) => { if (left) { switched(); ctx.render(); } }).catch(fail);
    }
    else if (act === 'import') {
      const local = store.localDataFor(user.email); if (!local) return;
      unlessUnsaved((how) => store.createCompany(local.company?.name || 'Imported company', local, how)).then((left) => {
        if (!left) return;
        switched();
        ctx.go('dashboard'); ctx.render();
        confirmDialog('Imported to the server', { text: 'Your data is now on the server. Delete the copy kept in this browser?', confirmLabel: 'Delete the browser copy', cancelLabel: 'Keep both', danger: true }).then(ok => { if (ok) store.clearLocalData(user.email); });
      }).catch(fail);
    }
    else if (act === 'clear-local') confirmDialog('Delete the copy in this browser?', { text: 'Data on the server is not affected.', confirmLabel: 'Delete', danger: true }).then(ok => { if (ok) { store.clearLocalData(user.email); say('The copy in this browser was deleted.'); } });
    else if (act === 'remove') confirmDialog('Remove this member?', { text: 'They lose access at once.', confirmLabel: 'Remove', danger: true }).then(ok => { if (ok) store.removeMember(cur.id, b.dataset.id).then(() => { ui.loadedFor = null; say('Member removed.'); }).catch(fail); });
    else if (act === 'leave') confirmDialog(`Leave ${cur.name}?`, { text: 'You will lose access until someone invites you again.', confirmLabel: 'Leave', danger: true }).then(ok => { if (ok) unlessUnsaved((how) => store.removeMember(cur.id, user.id, how)).then((left) => { if (left) { switched(); say('You left the company.'); } }).catch(fail); });
    else if (act === 'revoke-invite') store.revokeInvite(cur.id, b.dataset.id).then(() => { ui.loadedFor = null; say('Invitation cancelled.'); }).catch(fail);
    else if (act === 'restore') confirmDialog(`Restore version ${b.dataset.v}?`, { text: 'It becomes the newest version; nothing is deleted.', confirmLabel: 'Restore' }).then(ok => { if (ok) unlessUnsaved((how) => store.restoreVersion(cur.id, +b.dataset.v, how)).then((left) => { if (left) { ui.loadedFor = null; say(`Version ${b.dataset.v} restored.`); } }).catch(fail); });
    else if (act === 'delete') {
      promptDialog(`Delete ${cur.name}?`, { text: 'This permanently deletes the company for every member. Type its name to confirm.', label: 'Company name', placeholder: cur.name, confirmLabel: 'Delete for everyone', danger: true, validate: (v) => v.trim() === cur.name ? '' : 'The name does not match.' }).then(typed => {
        if (typed === null) return;
        store.deleteCompany(cur.id).then(() => { switched(); say('Company deleted.'); }).catch(fail);
      });
    }
    else if (act === 'accept') unlessUnsaved((how) => store.acceptInvite(b.dataset.token, how)).then((left) => { if (!left) return; try { sessionStorage.removeItem('el_invite'); } catch { /* */ } ui.inviteFor = null; switched(); ctx.go('dashboard'); ctx.render(); }).catch(e => { ui.msg = e.message; rerender(); });
    else if (act === 'token-done') { ui.newToken = null; rerender(); }
    else if (act === 'revoke-token') confirmDialog('Revoke this token?', { text: 'Any assistant using it stops working at once.', confirmLabel: 'Revoke', danger: true }).then(ok => { if (ok) store.revokeMcpToken(cur.id, b.dataset.id).then(() => { ui.assistFor = null; rerender(); }).catch(e => alert(e.message)); });
    else if (act === 'review-import') ctx.reviewImport?.(b.dataset.id);
    else if (act === 'refresh-imports') { ui.assistFor = null; rerender(); }
    else if (act === 'discard-import') confirmDialog('Discard this pending import?', { text: 'It is deleted and nothing is added to any company. Signed files staged with it are deleted too.', confirmLabel: 'Discard', danger: true }).then(ok => { if (ok) store.discardPendingImport(cur.id, b.dataset.id).then(() => { ui.assistFor = null; toast('Pending import discarded.'); rerender(); }).catch(e => alert(e.message)); });
    else if (act === 'revoke-session') store.revokeSession(b.dataset.id).then(() => { ui.sessions = null; rerender(); }).catch(e => alert(e.message));
  });
}
export const resetAccountUi = () => { Object.assign(ui, { loadedFor: null, members: null, versions: null, msg: '', link: '', sessions: null, assistFor: null, tokens: null, pending: null, newToken: null }); };
export const refreshPendingImports = () => { ui.assistFor = null; rerender(); };
