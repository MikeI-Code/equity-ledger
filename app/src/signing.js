// Browser client for the signing bridge (app/api -> SignuDoc). No API key here; every call goes to
// the same-origin /api/sign/* routes. Functions return plain data or HTML strings; the caller saves
// `data` (store.save) and re-renders. Live status in server mode lives in signsync.js; pure helpers in signhelp.js.
import { buildEnvelope, applySignuDoc, isTerminal } from './esign.js';
import { docRef, pillState, availableActions, embedSigners, timeline, signerLabel, frameMessage, embedOriginOk } from './signhelp.js';
import { openDrawer, closeOverlays } from './ui.js';
import { requireSaved } from './saveOutcome.js';

const API = () => (globalThis.EQUITY_SIGN_API || '/api/sign');
const SMALL = 4 * 1024 * 1024;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Server mode: the open company (store.js sets it) is sent on calls that need it (create, upload slot).
const companyId = () => globalThis.EQUITY_COMPANY_ID || '';
const withCompany = (headers = {}) => companyId() ? { ...headers, 'x-company-id': companyId() } : headers;

async function call(path, init) {
  const res = await fetch(API() + path, init);
  if (!res.ok) {
    let e = {}; try { e = await res.json(); } catch { /* not json */ }
    throw Object.assign(new Error(e?.error?.message || `Signing request failed (${res.status})`), { status: res.status, code: e?.error?.code });
  }
  return res;
}
const jsonPost = (path, body, headers) => call(path, { method: 'POST', headers: withCompany({ 'content-type': 'application/json', ...headers }), body: JSON.stringify(body || {}) }).then(r => r.json());

// Is the bridge deployed and configured? -> {configured, signudocOrigin, appOrigin, server}
export const signingConfig = () => call('/config').then(r => r.json());

// Build the PDF, send it through the bridge, and record the envelope in data.signatures
// (and on the packet document for packets). opts = {docId, kind:'template'|'packet'|'safe'|'consent', html, title,
// parties, delivery:'email'|'embedded', recordId}. Returns {envelope, signature, applied}; the caller saves data.
// In server mode the request carries X-Company-Id (the open company) and a stable X-Doc-Ref for the document, so
// the server can list the envelopes of a row again.
export async function sendForSignature(data, opts) {
  await requireSaved('Nothing was sent');
  const { pdfBytes, request, idempotencyKey } = await buildEnvelope(data, opts);
  const hdr = withCompany({ 'x-doc-ref': docRef(opts.kind || 'template', opts.docId, opts.recordId) });
  let envelope;
  if (pdfBytes.length <= SMALL) {
    const form = new FormData();
    form.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), `${String(opts.title || opts.docId).replace(/[^\w.-]+/g, '-')}.pdf`);
    form.append('data', JSON.stringify(request));
    envelope = await call('/envelopes', { method: 'POST', headers: { ...hdr, 'idempotency-key': idempotencyKey }, body: form }).then(r => r.json());
  } else { // big PDF: store it through the bridge's /uploads slot, then create from JSON (Vercel's 4.5 MB request limit)
    const slot = await jsonPost('/uploads');
    const put = await fetch(slot.url, { method: slot.method || 'PUT', headers: slot.headers || { 'content-type': 'application/pdf' }, body: pdfBytes });
    if (!put.ok) throw new Error(`Uploading the PDF failed (${put.status}).`);
    envelope = await call('/envelopes', { method: 'POST', headers: { ...hdr, 'content-type': 'application/json', 'idempotency-key': idempotencyKey }, body: JSON.stringify({ ...request, uploadId: slot.uploadId, filename: `${opts.docId}.pdf` }) }).then(r => r.json());
  }
  const applied = applySignuDoc(data, envelope);
  return { envelope, signature: (data.signatures || []).find(s => s.envelopeId === envelope.id), applied };
}

// Send an uploaded PDF with the boxes placed in placeSignUi.js. Always one multipart request: the bridge stores a big
// file itself, and SignuDoc installs that keep files on disk have no upload slot for a browser.
export async function sendUploadedPdf(data, { bytes, request, idempotencyKey }) {
  await requireSaved('Nothing was sent');
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), `${request.title.replace(/[^\w.-]+/g, '-')}.pdf`);
  form.append('data', JSON.stringify(request));
  const envelope = await call('/envelopes', { method: 'POST', headers: withCompany({ 'x-doc-ref': docRef('upload', request.metadata.docId), 'idempotency-key': idempotencyKey }), body: form }).then(r => r.json());
  applySignuDoc(data, envelope);
  return envelope;
}

// Browser-only mode: re-read every open envelope from SignuDoc (via the bridge) and update data. -> {updated: [...], errors: [...]}.
// Call on page load and on a timer / "Refresh" button; the caller saves data if updated.length.
export async function refreshSignatures(data) {
  const open = (data.signatures || []).filter(s => !isTerminal(s));
  const updated = [], errors = [];
  await Promise.all(open.map(async (s) => {
    try { const env = await call(`/envelopes/${encodeURIComponent(s.envelopeId)}`).then(r => r.json()); const before = JSON.stringify(s); const a = applySignuDoc(data, env); if (JSON.stringify((data.signatures || []).find(x => x.envelopeId === s.envelopeId)) !== before) updated.push(...a); }
    catch (e) { errors.push({ envelopeId: s.envelopeId, message: e.message }); }
  }));
  return { updated, errors };
}

// ---------- embedded signing ----------
// Open the signing page for one signer in a wide drawer. Resolves {outcome, message}:
//   signed | declined (the drawer closes itself), error (SignuDoc said why; the drawer stays), closed (the person closed it).
// The link comes from the embed-link route; it must point at the SignuDoc origin from /config (opts.allowedOrigin), and
// messages count only when they come from that origin AND from our own frame. They are a hint: the caller refreshes status.
export async function openEmbeddedDrawer(envelopeId, signerId, { title = 'Sign the document', allowedOrigin = null, sticky = true } = {}) {
  const layer = openDrawer({ title, wide: true, sticky });
  const body = layer.querySelector('.overlay-body');
  body.innerHTML = '<p class="muted" role="status">Opening the signing page…</p>';
  const showError = (m) => { body.innerHTML = `<p class="error" role="alert">${esc(m)}</p>`; };
  let url;
  try { ({ url } = await jsonPost(`/envelopes/${encodeURIComponent(envelopeId)}/embed-link`, { signerId, origin: location.origin })); }
  catch (e) { showError(e.message); return { outcome: 'error', message: e.message }; }
  const origin = embedOriginOk(url, allowedOrigin);
  if (!origin) { const m = 'The signing link points to an address that is not your SignuDoc site, so it was not opened.'; showError(m); return { outcome: 'error', message: m }; }
  if (!layer.isConnected) return { outcome: 'closed' }; // closed while the link was being made
  const frame = document.createElement('iframe');
  frame.src = url; frame.title = 'Sign the document';
  // The signing page needs its own scripts, storage and forms; it gets no top-level navigation, no plugins, no camera or microphone.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads');
  frame.setAttribute('allow', 'fullscreen; clipboard-write');
  frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  frame.style.cssText = 'width:100%;height:calc(100vh - 8rem);min-height:480px;border:0;display:block;background:var(--surface)';
  body.replaceChildren(frame);
  return new Promise((resolve) => {
    let settled = false;
    const end = (outcome, message) => {
      if (settled) return; settled = true;
      window.removeEventListener('message', onMsg); watch.disconnect();
      if ((outcome === 'signed' || outcome === 'declined') && layer.isConnected) closeOverlays();
      resolve({ outcome, message });
    };
    const onMsg = (event) => {
      const kind = frameMessage(event, { allowedOrigin: origin, frameWindow: frame.contentWindow });
      if (!kind) return;
      if (kind === 'error') { const state = String(event.data?.state || '').slice(0, 40); const m = `This signing link cannot be used${state ? ` (${state})` : ''}. Close this panel and open it again.`; showError(m); end('error', m); }
      else end(kind);
    };
    window.addEventListener('message', onMsg);
    // A render can take the sticky drawer out and put it back in the same task, so only a drawer that stays gone counts as closed.
    const watch = new MutationObserver(() => { if (!layer.isConnected) end('closed'); });
    watch.observe(document.body, { childList: true, subtree: true });
  });
}

export const remind = (envelopeId) => jsonPost(`/envelopes/${encodeURIComponent(envelopeId)}/remind`);
export const voidEnvelope = (envelopeId, reason = '') => jsonPost(`/envelopes/${encodeURIComponent(envelopeId)}/void`, { reason });

// Download the signed PDF (kind 'signed') or the certificate of completion (kind 'certificate').
// Server mode reads the company's stored encrypted copy; browser mode and the portal use the SignuDoc route.
const signedPath = (envelopeId, k) => companyId() ? `/companies/${encodeURIComponent(companyId())}/envelopes/${encodeURIComponent(envelopeId)}/files/${k}` : `/envelopes/${encodeURIComponent(envelopeId)}/files/${k}`;
// The same file as bytes, for putting in a document package.
export async function fetchSignedBytes(envelopeId, kind = 'signed') {
  const res = await call(signedPath(envelopeId, kind === 'certificate' ? 'certificate' : 'signed'));
  return new Uint8Array(await res.arrayBuffer());
}
export async function downloadSigned(envelopeId, kind = 'signed') {
  const k = kind === 'certificate' ? 'certificate' : 'signed';
  const res = await call(signedPath(envelopeId, k));
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = `${k}-${envelopeId}.pdf`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- pills, menus and the status drawer ----------
const STATUS_LABEL = { draft: 'Draft', sent: 'Out for signature', viewed: 'Viewed', completed: 'Signed', signed: 'Signed', declined: 'Declined', voided: 'Voided', expired: 'Expired' };
// Status pill for an envelope or a signer. The class drives the colour and the dot (style.css, section 9):
// draft | sent | viewed | signed | declined | voided | expired. SignuDoc's "completed" and a signer's
// "notified" are shown as signed and sent.
const PILL_CLASS = { completed: 'signed', notified: 'sent', pending: 'draft', created: 'draft' };
const SIGNER_LABEL = { notified: 'Sent', pending: 'Waiting', created: 'Waiting', viewed: 'Viewed', signed: 'Signed', declined: 'Declined' };
export function signPill(status, label) {
  const cls = PILL_CLASS[status] || (STATUS_LABEL[status] ? status : 'draft');
  return `<span class="tag ${cls}">${esc(label || STATUS_LABEL[status] || SIGNER_LABEL[status] || status)}</span>`;
}
// The pill for an envelope (or "Not sent" when a document has none yet).
export function envPill(env) {
  if (!env) return '<span class="muted">Not sent</span>';
  const p = pillState(env);
  return `<span class="tag ${p.status}">${esc(p.label)}</span>`;
}

const when = (ms) => ms ? new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';
export const whenText = when;
const item = (key, env, label, extra = '', cls = '') => `<button type="button" class="menu-item${cls}" role="menuitem" data-sg="${key}" data-env="${esc(env.id)}"${extra}>${label}</button>`;
// Items for a row's "more actions" menu (see rowMenu in main.js). Write actions only for owners and admins.
export function signMenuItems(env, opts = {}) {
  const keys = availableActions(env, opts); if (!keys.length) return '';
  const signers = embedSigners(env);
  const out = [];
  for (const k of keys) {
    if (k === 'status') out.push(item('status', env, 'View signature status'));
    else if (k === 'embed') for (const s of signers) out.push(item('embed', env, signers.length > 1 ? `Sign here as ${esc(s.name || s.email)}` : 'Sign here', ` data-signer="${esc(s.id)}"`));
    else if (k === 'remind') out.push(item('remind', env, 'Send reminder'));
    else if (k === 'download') out.push(item('download', env, 'Download signed PDF'));
    else if (k === 'certificate') out.push(item('certificate', env, 'Download certificate'));
    else if (k === 'void') out.push('<div class="menu-sep"></div>' + item('void', env, 'Void…', '', ' danger'));
  }
  return out.join('');
}

// Body of the "View status" drawer: the envelope's state, each signer, and a timeline.
export function statusDrawerHtml(env, opts = {}) {
  if (!env) return '<p class="muted">This envelope is no longer listed.</p>';
  const p = pillState(env);
  const buttons = availableActions(env, opts).filter(k => k !== 'status').map(k => {
    const lbl = { embed: 'Sign here', remind: 'Send reminder', void: 'Void…', download: 'Download signed PDF', certificate: 'Certificate' }[k];
    const extra = k === 'embed' ? ` data-signer="${esc(embedSigners(env)[0]?.id || '')}"` : '';
    return `<button type="button" class="btn small ${k === 'download' || k === 'embed' ? 'primary' : k === 'void' ? 'danger' : ''}" data-sg="${k}" data-env="${esc(env.id)}"${extra}>${lbl}</button>`;
  }).join(' ');
  return `<div data-status-for="${esc(env.id)}"><p><b>${esc(env.title || 'Document')}</b> <span class="tag ${p.status}">${esc(p.label)}</span></p>
    <h3>Signers</h3><ul class="sign-signers">${(env.signers || []).map(s => `<li><span>${esc(s.name || s.email)}${s.email && s.name ? ` <span class="muted">${esc(s.email)}</span>` : ''}</span> ${signPill(s.status === 'notified' && s.viewedAt ? 'viewed' : s.status, signerLabel(s))}${s.signedAt ? ` <span class="muted">${esc(when(s.signedAt))}</span>` : ''}</li>`).join('') || '<li class="muted">No signers listed.</li>'}</ul>
    <h3>Timeline</h3><ol class="sign-timeline">${timeline(env).map(e => `<li class="${e.kind}"><span class="when muted">${esc(when(e.at))}</span> ${esc(e.text)}</li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ol>
    ${buttons ? `<div class="row">${buttons}</div>` : ''}</div>`;
}
