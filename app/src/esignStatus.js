// The "E-signature" card on the Security page (server mode): is the SignuDoc connection set up, where does it point,
// when did a webhook last arrive, and a button that sends a one-page test envelope to the signed-in person.
// Pure helpers first (they run under `npm test`), then the card and its handlers.
import * as store from './store.js';
import { docRef } from './signhelp.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- pure ----------
// What the card says, from the bridge's /api/sign/status answer (or an error).
export function statusView(s, now = Date.now()) {
  if (!s) return { state: 'loading', title: 'Checking…', lines: [] };
  if (s.error) return { state: 'error', title: 'Could not check', lines: [s.error] };
  if (!s.configured) return { state: 'off', title: 'Not connected', lines: ['SignuDoc is not connected to this server yet. On the server, as root, run: npm run connect-signudoc -- --admin-email you@example.com (see SIGNING.md).'] };
  const lines = [`SignuDoc: ${s.signudocUrl}`];
  if (!s.webhookSecretSet) lines.push('The webhook secret is not set, so status updates from SignuDoc are ignored. Run connect-signudoc again.');
  else if (s.lastWebhookAt) lines.push(`Last webhook received ${ago(now - s.lastWebhookAt)} (${s.lastWebhookType || 'event'}). This counts since the server last started.`);
  else lines.push('No webhook received since the server started. Sending a test envelope below will show whether they arrive.');
  return { state: s.webhookSecretSet ? 'on' : 'warn', title: 'Connected', lines };
}
export function ago(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.floor(m / 60); if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.floor(h / 24)} days ago`;
}
// The test document: one page of text, signed by the person who clicks (so the email goes to them).
export const TEST_HTML = (name) => `<h1>E-signature test</h1><p>This page was made by Equity Ledger to check that signing works end to end: the document was sent to SignuDoc, an email or signing page reached ${esc(name || 'you')}, and the result will come back through the webhook.</p><p>It is not a legal document and has no effect on any company record. You may sign it or void it.</p>`;
export function testRequest({ name, email, delivery = 'email', pdfFields }) {
  return {
    title: 'Equity Ledger e-signature test',
    signers: [{ ref: 'tester', name: name || email, email }],
    fields: pdfFields,
    metadata: { source: 'equity-ledger', kind: 'test', docId: 'esign-test', recordId: null },
    send: { expiresInDays: 7, permittedUseConfirmed: true, ...(delivery === 'embedded' ? { delivery: 'embedded' } : {}) },
  };
}
export const TEST_DOC_REF = docRef('test', 'esign');

// ---------- the card ----------
const st = { status: null, loaded: false, loading: false, busy: '', result: null };
let ctx = { render() {}, user: () => null };
const when = (ms) => ms ? new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';

async function load() {
  try {
    const res = await fetch('/api/sign/status', { credentials: 'same-origin' });
    st.status = res.ok ? await res.json() : { error: (await res.json().catch(() => ({})))?.error?.message || `Status check failed (${res.status})` };
  } catch (e) { st.status = { error: e.message }; }
  st.loaded = true; ctx.render();
}

export function esignStatusHtml() {
  if (!store.serverMode()) return '';
  if (!st.loaded && !st.loading) { st.loading = true; load().finally(() => { st.loading = false; }); }
  const v = statusView(st.loaded ? st.status : null);
  const cur = store.currentCompany(), can = !!cur && store.canWrite() && st.status?.configured;
  const r = st.result;
  return `<section class="card narrow" id="esign-status"><h2>E-signature</h2>
    <p><span class="tag ${v.state === 'on' ? 'signed' : v.state === 'off' || v.state === 'error' ? 'declined' : 'sent'}">${esc(v.title)}</span></p>
    ${v.lines.map(l => `<p class="${v.state === 'error' ? 'error' : 'muted'}">${esc(l)}</p>`).join('')}
    ${st.status?.configured ? `<p class="row"><button class="btn small" data-es-act="test" ${can && !st.busy ? '' : 'disabled'}>${st.busy === 'test' ? 'Sending…' : 'Send a test envelope to myself'}</button>
      <button class="btn small ghost" data-es-act="test-embedded" ${can && !st.busy ? '' : 'disabled'}>Try it on this screen</button>
      <button class="btn small ghost" data-es-act="refresh" ${st.busy ? 'disabled' : ''}>Refresh</button></p>
      ${!cur ? '<p class="muted">Open a company to send a test.</p>' : !store.canWrite() ? '<p class="muted">Only owners and admins can send a test.</p>' : ''}` : '<p class="row"><button class="btn small ghost" data-es-act="refresh">Check again</button></p>'}
    ${r ? `<p class="${r.ok ? 'notice' : 'error'}" role="status">${esc(r.message)}${r.at ? ` <span class="muted">${esc(when(r.at))}</span>` : ''}</p>` : ''}
  </section>`;
}

async function sendTest(delivery) {
  const me = store.currentUser(), cur = store.currentCompany();
  if (!me || !cur) throw new Error('Open a company first.');
  const { renderPdf } = await import('./pdf.js');
  const pdf = await renderPdf(TEST_HTML(me.name), { title: 'Equity Ledger e-signature test', signers: [{ ref: 'tester', name: me.name || me.email, role: 'Tester' }] });
  const form = new FormData();
  form.append('file', new Blob([pdf.bytes], { type: 'application/pdf' }), 'esign-test.pdf');
  form.append('data', JSON.stringify(testRequest({ name: me.name, email: me.email, delivery, pdfFields: pdf.fields })));
  const res = await fetch('/api/sign/envelopes', { method: 'POST', credentials: 'same-origin', headers: { 'x-company-id': cur.id, 'x-doc-ref': TEST_DOC_REF, 'idempotency-key': `el-test-${Date.now()}` }, body: form });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `SignuDoc refused the test (${res.status}).`);
  return { envelope: body, me };
}

export function installEsignStatus(app, c) {
  ctx = { ...ctx, ...c };
  app.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-es-act]'); if (!b) return;
    const act = b.dataset.esAct;
    if (act === 'refresh') { st.loaded = false; st.status = null; st.busy = ''; ctx.render(); return; }
    const delivery = act === 'test-embedded' ? 'embedded' : 'email';
    st.busy = 'test'; st.result = null; ctx.render();
    try {
      const { envelope, me } = await sendTest(delivery);
      st.result = { ok: true, at: Date.now(), message: delivery === 'embedded' ? 'Test envelope created. The signing page opens next.' : `Test envelope sent to ${me.email}. Open its link and enter the one-time code that is emailed to you. It appears under Documents, Signatures, and its status updates when you sign it (that is the webhook working).` };
      st.busy = ''; ctx.render();
      if (delivery === 'embedded') {
        const { openEmbeddedDrawer } = await import('./signing.js');
        const sid = envelope.signers?.[0]?.id;
        const out = await openEmbeddedDrawer(envelope.id, sid, { title: 'Sign the test document', allowedOrigin: st.status?.signudocUrl || null });
        st.result = { ok: out.outcome !== 'error', at: Date.now(), message: out.outcome === 'signed' ? 'Signed. The envelope is complete once SignuDoc reports it (see Documents, Signatures).' : out.outcome === 'error' ? `The signing page did not open: ${out.message}` : 'Closed without signing. The test envelope stays open for 7 days; void it under Documents, Signatures.' };
      }
      st.loaded = false; st.status = null;
    } catch (e) {
      const noEmail = delivery === 'email' && /email is not set up|can't be emailed|cannot be emailed/i.test(e.message || '');
      st.result = { ok: false, at: Date.now(), message: noEmail
        ? 'Email is not set up on the signing server yet, so nothing can be emailed. Use "Try it on this screen" to test signing without email, or add an email provider (see SIGNING.md, Email).'
        : `Test not sent: ${e.message}` };
      st.busy = '';
    }
    ctx.render();
  });
}
