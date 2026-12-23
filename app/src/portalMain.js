// Holder portal page (portal.html). Imports no admin code and holds no company data: everything shown comes
// from GET /api/portal/me for the signed-in holder. Read-only apart from: accept invite / set password,
// two-step sign-in, "Sign here", and exercise requests.
import { tendersHtml, sendElection } from './tenderPortal.js';
import { displayPrefix, setDisplayCurrency } from './currency.js';
import './style.css';
import { dashboardHtml, securityHtml, backupCodesHtml, authHtml, uploadsHtml, roomsHtml, noticesHtml, emailChoicesHtml } from './portalView.js';
import { openEmbeddedDrawer } from './signing.js';
import { offersHtml } from './offerPortalView.js';
import { closeQuote, currentQuote, submitExerciseForm } from './exercisePortal.js';
import { submitOnce } from './submitOnce.js';
import { installUi, afterRender, themeToggleHtml, toast, confirmDialog } from './ui.js';
import { vizDefs, installViz } from './viz.js';
import { holderExtrasHtml } from './holderExtrasView.js';
import { holderExtrasState, installHolderExtras, resetHolderExtras } from './holderExtrasMain.js';
installViz();

globalThis.EQUITY_SIGN_API = '/api/portal/sign'; // openEmbeddedDrawer() talks to the portal's own signer-checked route
const API = '/api/portal';
const app = document.getElementById('app');
installUi();
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
let view = null, setup = null, codes = null, pendingLogin = null, resetToken = null, notice = '';

async function api(path, body) {
  const res = await fetch(API + path, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let out = {}; try { out = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw Object.assign(new Error(out?.error?.message || `Request failed (${res.status})`), { status: res.status, code: out?.error?.code });
  return out;
}

async function sendFile(file, note) {
  if (file.size > 20 * 1024 * 1024) throw new Error('Files may be at most 20 MB.');
  const res = await fetch(API + '/uploads', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name), 'x-file-note': encodeURIComponent(note || '') }, body: file });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(out?.error?.message || `The upload failed (${res.status}).`), { status: res.status });
  return out.upload;
}

function showAuth(mode, opts) { resetHolderExtras(); app.innerHTML = `<div class="auth-page"><div class="auth-tools">${themeToggleHtml()}</div><main class="auth">${authHtml(mode, opts)}</main><p class="foot">Your account is private to you. The company cannot see your password.</p></div>`; }

function showDashboard() {
  const s = view.snapshot;
  const who = s ? s.holder.name : view.name || view.email;
  app.innerHTML = `<div class="portal"><button type="button" class="btn primary skip" data-ui="skip">Skip to content</button>
  <header class="top"><div class="brand"><span class="logo"></span><span class="brand-name">Equity Ledger</span></div>
    <div class="company">${s ? `<span class="co-chip" title="${esc(s.company.name)}"><span class="co-avatar" aria-hidden="true">${esc(initials(s.company.name))}</span>${esc(s.company.name)}</span>` : ''}</div>
    <div class="ctx">${themeToggleHtml()}<span class="who-name">${esc(who)}</span><span class="avatar" aria-hidden="true">${esc(initials(who))}</span><button type="button" class="btn ghost small" data-portal-act="logout">Sign out</button></div></header>${vizDefs()}
  <main class="content" id="main" tabindex="-1"><div class="head"><h1>${view.guest ? 'Documents' : s ? 'Your holdings in ' + esc(s.company.name) : 'Your holdings'}</h1></div>${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ''}${codes ? backupCodesHtml(codes) : ''}${view.mustSetUpTwoStep ? '' : noticesHtml(view) + roomsHtml(view) + (view.guest ? '' : offersHtml(view) + dashboardHtml(view, currentQuote()) + tendersHtml(view) + holderExtrasHtml(view, holderExtrasState())) + uploadsHtml(view) + emailChoicesHtml(view)}${securityHtml(view, setup)}</main>
  <footer class="foot">${view.guest ? 'You see only what you send and what the company shares with you.' : 'You see your holdings and what the company chooses to share with you.'} The company cannot see your password.</footer></div>`;
  afterRender(app, null);
  if (notice) toast(notice, 'info', 8000);
  notice = '';
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// When two-step sign-in is required and there is only one kind to choose, go straight to its set-up card.
async function fetchView() { view = await api('/me'); setDisplayCurrency(view.snapshot?.company.currency); if (view.mustSetUpTwoStep && !view.twoStep.canEmail) setup ||= await api('/2fa/start', {}); }

async function load() {
  try { await fetchView(); showDashboard(); }
  catch (e) { if (e.status === 401) showAuth('login'); else showAuth('login', { error: e.message }); }
}

async function boot() {
  const m = location.hash.match(/invite=([A-Za-z0-9_-]+)/);
  if (m) {
    const token = m[1];
    history.replaceState(null, '', location.pathname); // keep the token out of the address bar and history
    try { const inv = await api('/invite/inspect', { token }); globalThis.__inviteToken = token; showAuth('invite', inv); return; }
    catch (e) { showAuth('expired', { error: e.message }); return; }
  }
  const rm = location.hash.match(/reset=([A-Za-z0-9_-]+)/);
  if (rm) { resetToken = rm[1]; history.replaceState(null, '', location.pathname); showAuth('reset'); return; }
  await load();
}
// The password is right; ask for the code (for emailed codes this is also what sends one).
async function askCode(email, password, r) {
  pendingLogin = { email, password };
  r ||= await api('/login', pendingLogin);
  if (!r.needsCode) { pendingLogin = null; return load(); }
  showAuth('code', { by: r.by, email });
}

document.addEventListener('submit', async (ev) => {
  const f = ev.target.closest('[data-portal-form]'); if (!f) return;
  ev.preventDefault();
  const kind = f.dataset.portalForm, d = Object.fromEntries(new FormData(f));
  const fail = (e) => { const p = f.querySelector('.error'); if (p) p.textContent = e.message; else { notice = e.message; showDashboard(); } };
  await submitOnce(f, () => sendForm(f, kind, d, fail));
});

async function sendForm(f, kind, d, fail) {
  try {
    if (kind === 'accept') {
      if (d.password !== d.confirm) throw new Error('The two passwords do not match.');
      const r = await api('/invite/accept', { token: globalThis.__inviteToken, password: d.password }); globalThis.__inviteToken = null;
      if (r.needsCode) await askCode(r.email, d.password); else await load();
    } else if (kind === 'forgot') {
      await api('/password/forgot', { email: d.email }); showAuth('forgot-sent', { email: d.email });
    } else if (kind === 'reset') {
      if (d.password !== d.confirm) throw new Error('The two passwords do not match.');
      const r = await api('/password/reset', { token: resetToken, password: d.password }); resetToken = null;
      if (r.needsCode) await askCode(r.email, d.password); else await load();
    } else if (kind === 'login') {
      const r = await api('/login', { email: d.email, password: d.password });
      if (r.needsCode) await askCode(d.email, d.password, r); else await load();
    } else if (kind === 'login-code') {
      try { await api('/login', { ...pendingLogin, code: d.code }); pendingLogin = null; await load(); } catch (e) { if (e.status === 429) pendingLogin = null; throw e; }
    } else if (kind.startsWith('exercise-')) {
      const said = await submitExerciseForm({ api, sendFile }, kind, f.dataset, d);
      if (kind === 'exercise-quote') showDashboard(); else { notice = said || ''; await refresh(); }
    } else if (kind === 'email-choices') {
      const off = [...f.querySelectorAll('input[type=checkbox]')].filter((box) => !box.checked).map((box) => box.name);
      await api('/notices/choices', { off }); notice = 'Email choices saved.'; await refresh();
    } else if (kind === 'exercise') {
      await api('/requests', { grantId: f.dataset.grant, shares: Number(d.shares), note: d.note }); notice = 'Request sent. The company will review it.'; await refresh();
    } else if (kind === 'tender') {
      notice = await sendElection(api, f); await refresh();
    } else if (kind === 'offer-accept') {
      await answerOffer(f.dataset.grant, { response: 'accept', name: d.name, termsHash: f.dataset.hash });
      notice = 'Accepted. The company will add it to its records.'; await refresh();
    } else if (kind === 'upload') {
      const files = [...f.elements.files.files], btn = f.querySelector('button'), say = f.querySelector('[data-up-status]'); let sent = 0;
      f.querySelector('.error').textContent = ''; btn.disabled = true;
      try { for (const file of files) { say.textContent = `Sending ${sent + 1} of ${files.length}…`; await sendFile(file, d.note); sent++; } }
      catch (e) { // say which file stopped it, and show the ones that did arrive
        if (e.status === 401) throw e;
        notice = `${files[sent].name} was not sent: ${e.message}${sent ? ` ${sent} other file${sent === 1 ? ' was' : 's were'} sent.` : ''}`; await refresh(); return;
      } finally { btn.disabled = false; say.textContent = ''; }
      notice = `Sent ${sent} file${sent === 1 ? '' : 's'}. The company will review ${sent === 1 ? 'it' : 'them'}.`; await refresh();
    } else if (kind === '2fa-enable') {
      const r = await api('/2fa/enable', { code: d.code }); setup = null; codes = r.backupCodes; await refresh();
    } else if (kind === '2fa-email-enable') {
      await api('/2fa/email/enable', { code: d.code }); setup = null; notice = 'Two-step sign-in is on.'; await refresh();
    } else if (kind === '2fa-disable') {
      await api('/2fa/disable', { password: d.password }); notice = 'Two-step sign-in is off.'; await refresh();
    }
  } catch (e) { if (e.status === 401 && kind !== 'login' && kind !== 'login-code' && kind !== '2fa-disable') showAuth('login', { error: 'Please sign in again.' }); else fail(e); }
}

const answerOffer = (grantId, body) => api(`/offers/${encodeURIComponent(grantId)}`, body);

async function refresh() { try { await fetchView(); showDashboard(); } catch (e) { if (e.status === 401) showAuth('login', { error: 'Please sign in again.' }); else { notice = e.message; showDashboard(); } } }

document.addEventListener('input', (ev) => { // live cost while typing the number of units
  const f = ev.target.closest('[data-portal-form="exercise"]'); if (!f) return;
  const a = view?.snapshot?.awards.find(x => x.id === f.dataset.grant); const out = f.querySelector('[data-cost-for]');
  if (a && out) out.textContent = displayPrefix() + ((Number(f.shares.value) || 0) * a.strike).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
});

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-portal-act]'); if (!b) return;
  const act = b.dataset.portalAct;
  try {
    if (act === 'logout') { await api('/logout', {}); closeQuote(); view = null; setup = null; codes = null; showAuth('login'); }
    else if (act === 'cancel') { await api(`/requests/${encodeURIComponent(b.dataset.id)}/cancel`, {}); await refresh(); }
    else if (act === 'quote-close') { closeQuote(); showDashboard(); }
    else if (act === 'offer-decline') {
      if (!await confirmDialog('Decline this award?', { text: 'You cannot take this back.', confirmLabel: 'Decline', danger: true })) return;
      await answerOffer(b.dataset.grant, { response: 'decline', termsHash: b.dataset.hash });
      notice = 'Declined. The company will add it to its records.'; await refresh();
    }
    else if (act === 'withdraw') { b.disabled = true; await api(`/uploads/${encodeURIComponent(b.dataset.id)}/withdraw`, {}); notice = 'Withdrawn. The file was deleted.'; await refresh(); }
    else if (act === 'room-file') {
      b.disabled = true;
      try {
        const res = await fetch(`${API}/rooms/${encodeURIComponent(b.dataset.room)}/files/${encodeURIComponent(b.dataset.id)}`, { credentials: 'same-origin' });
        if (!res.ok) throw Object.assign(new Error(res.status === 404 ? 'That file is no longer shared with you.' : 'The file could not be downloaded.'), { status: res.status });
        const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = b.dataset.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      } catch (e) { if (e.status === 404) { notice = e.message; return void await refresh(); } throw e; } finally { b.disabled = false; }
    }
    else if (act === 'forgot') showAuth('forgot', { email: document.querySelector('input[name=email]')?.value || '' });
    else if (act === 'resend') {
      const say = document.querySelector('.auth-card .error'); b.disabled = true;
      try { const r = await api('/login', pendingLogin); say.textContent = r.sent ? 'A new code is on its way.' : 'We sent one less than a minute ago. Wait a moment, then try again.'; } catch (e) { say.textContent = e.message; } finally { b.disabled = false; }
    }
    else if (act === '2fa-back') { setup = null; showDashboard(); }
    else if (act === '2fa-email') { const r = await api('/2fa/email/start', {}); if (setup?.by === 'email') notice = r.sent ? 'A new code is on its way.' : 'We sent one less than a minute ago. Wait a moment, then try again.'; setup = { by: 'email', email: r.email }; showDashboard(); }
    else if (act === '2fa-start') { setup = await api('/2fa/start', {}); showDashboard(); }
    else if (act === 'sign') {
      // The same drawer as in the admin app. The dashboard is not redrawn while it is open (a redraw would reload the frame).
      b.disabled = true;
      const r = await openEmbeddedDrawer(b.dataset.env, b.dataset.signer, { title: 'Sign the document', sticky: false });
      if (r.outcome === 'signed') notice = 'Thanks. Your signature is recorded. This page shows it as signed once the company refreshes its records.';
      else if (r.outcome === 'declined') notice = 'You declined to sign.';
      else if (r.outcome === 'error') notice = r.message || 'The signing page could not be opened.';
      await refresh();
    }
  } catch (e) { notice = e.message; if (e.status === 401) showAuth('login', { error: 'Please sign in again.' }); else showDashboard(); }
});

installHolderExtras({ api, view: () => view, signedOut: () => showAuth('login', { error: 'Please sign in again.' }) });
boot();
