// Server bridge between the browser app and a SignuDoc install. The SignuDoc API key lives only here.
// Framework-free: handleSign(Request, env) -> Response, shared by the Vercel function
// (api/sign/[...path].js) and the local server (server/dev-bridge.mjs).
//
// Env: SIGNUDOC_URL, SIGNUDOC_PUBLIC_URL (only when signers use another address), SIGNUDOC_API_KEY, SIGNUDOC_WEBHOOK_SECRET, APP_ORIGIN (comma separated list ok).
// Server mode (DATABASE_URL, ACCOUNT_DATA_FILE or SIGNING_AUTH=on; see signing/store.js): every route except the
// webhook and /config needs an account session (cookie account_session) and membership of the company concerned.
// Otherwise the bridge behaves as before: Origin check only, nothing stored.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { verifyWebhook, seenBefore, forgetSeen, noteWebhook, lastWebhookSeen } from './webhook.js';
import { originCsrfOk, readCookie } from './accounts.js';
import { trimSlashes } from './cookies.js';
import { createAccountStore } from './accounts/store.js';
import { getAuth, validId, ROLES } from './accounts/service.js';
import { loadKeys } from './accounts/datakey.js';
import { createSigningStore, signingServerMode } from './signing/store.js';
import * as sg from './signing/service.js';
import { readCapped, readText } from './requestBody.js';

const JSON_H = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { ...JSON_H, ...extra } });
const err = (status, code, message) => json(status, { error: { code, message } });
const ID = /^[A-Za-z0-9_-]{1,80}$/;
export const SMALL_PDF_LIMIT = 4 * 1024 * 1024; // above this, go through /api/v1/uploads
const MAX_BODY = 25 * 1024 * 1024;

const origins = (env) => String(env.APP_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
const base = (env) => String(env.SIGNUDOC_URL || '').replace(/\/+$/, '');
// Where signing pages are framed from: SIGNUDOC_PUBLIC_URL when signers use another address than the API (SIGNING.md).
const publicBase = (env) => String(env.SIGNUDOC_PUBLIC_URL || env.SIGNUDOC_URL || '');

// Only the app itself (same origin) may call the bridge from a browser.
// NOTE: Origin is not authentication; put the deployment behind your own access control (see SIGNING.md).
function originOk(req, env) {
  const allowed = origins(env);
  const o = req.headers.get('origin');
  if (o) return allowed.length ? allowed.includes(trimSlashes(o)) : true;
  return req.headers.get('sec-fetch-site') !== 'cross-site';
}

async function upstream(env, path, init = {}) {
  const headers = { authorization: `Bearer ${env.SIGNUDOC_API_KEY}`, ...(init.headers || {}) };
  try { return await fetch(base(env) + '/api/v1' + path, { ...init, headers, redirect: 'manual' }); }
  catch (e) { return err(502, 'upstream_unreachable', `Could not reach SignuDoc: ${e.message}`); }
}
// Pass SignuDoc's JSON answer (and its status, Retry-After) through unchanged.
async function relay(res) {
  const text = await res.text();
  const h = { ...JSON_H };
  for (const k of ['retry-after', 'idempotent-replayed']) if (res.headers.get(k)) h[k] = res.headers.get(k);
  return new Response(text, { status: res.status, headers: h });
}

const readBody = async (req) => new Uint8Array(await readCapped(req, MAX_BODY, 'Request too large'));
// The small JSON some routes take; one that is missing or not JSON counts as empty.
async function readOptions(req) {
  const text = await readText(req, 64 * 1024);
  try { return JSON.parse(text) || {}; } catch { return {}; }
}

const str = (v, n) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
// Server-side metadata: the client may add its own keys but companyId is always the verified one.
const inject = (meta, scope) => ({ ...(meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}), companyId: scope.companyId, ...(scope.docRef ? { docRef: scope.docRef } : {}) });
const docRefOf = (req, url, meta) => str(req.headers.get('x-doc-ref') || url.searchParams.get('docRef') || (meta && typeof meta === 'object' ? meta.docRef : ''), 200).trim();

// Every signer who gets an emailed link must also enter a one-time code SignuDoc emails them when they open it. It is set
// here, whatever the request says, so no screen can leave it out. SignuDoc refuses it for signing on screen (embedded).
export function requireEmailCodes(data) {
  if (data?.send?.delivery === 'embedded' || !Array.isArray(data?.signers)) return data;
  return { ...data, signers: data.signers.map(s => (s && typeof s === 'object' ? { ...s, requireEmailCode: true } : s)) };
}

// scope = {companyId, userId, ctx, url, now} in server mode (metadata is rewritten and a row is stored), else null.
async function createEnvelope(req, env, scope = null) {
  const ct = req.headers.get('content-type') || '';
  const idem = req.headers.get('idempotency-key');
  const h = idem ? { 'idempotency-key': idem } : {};
  const done = async (res) => {
    const out = await relay(res);
    if (scope && res.ok) {
      try {
        const e = await out.clone().json();
        if (e?.id) await sg.recordCreated(scope.ctx.signing, e, { companyId: scope.companyId, docRef: e.metadata?.docRef, createdBy: scope.userId, now: scope.now });
      } catch (x) { console.error('[signing] could not record envelope', x.message); } // the webhook adopts it via metadata.companyId
    }
    return out;
  };
  if (ct.startsWith('application/json')) { // the browser already uploaded the PDF (see /uploads)
    let b; try { b = JSON.parse(new TextDecoder().decode(await readBody(req))); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return err(400, 'invalid_request', 'Invalid JSON.');
    if (scope) { scope.docRef = docRefOf(req, scope.url, b.metadata); b = { ...b, metadata: inject(b.metadata, scope) }; }
    return done(await upstream(env, '/envelopes', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(requireEmailCodes(b)) }));
  }
  const body = await readBody(req);
  let form; try { form = await new Request('http://x/', { method: 'POST', headers: { 'content-type': ct }, body }).formData(); } catch { return err(400, 'invalid_request', 'The form could not be read.'); }
  const file = form.get('file'); let data = {};
  try { data = JSON.parse(String(form.get('data') || '{}')); } catch { return err(400, 'invalid_request', 'Invalid "data" part.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return err(400, 'invalid_request', 'Invalid "data" part.');
  if (!file || typeof file === 'string') return err(400, 'invalid_request', 'Missing "file" part.');
  if (scope) { scope.docRef = docRefOf(req, scope.url, data.metadata); data = { ...data, metadata: inject(data.metadata, scope) }; }
  data = requireEmailCodes(data);
  if (body.length <= SMALL_PDF_LIMIT) { // small: same multipart, with the data part rewritten
    const out = new FormData();
    for (const [k, v] of form.entries()) if (k !== 'data') out.append(k, v);
    out.append('data', JSON.stringify(data));
    return done(await upstream(env, '/envelopes', { method: 'POST', headers: h, body: out }));
  }
  // Big PDF: store the file through /uploads, then create from JSON.
  const up = await upstream(env, '/uploads', { method: 'POST' });
  if (up.status === 404) { // installs that keep files on disk take the PDF in the form
    const out = new FormData();
    for (const [k, v] of form.entries()) if (k !== 'data') out.append(k, v);
    out.append('data', JSON.stringify(data));
    return done(await upstream(env, '/envelopes', { method: 'POST', headers: h, body: out }));
  }
  if (!up.ok) return relay(up);
  const slot = await up.json();
  const put = await fetch(slot.url, { method: slot.method || 'PUT', headers: slot.headers || { 'content-type': 'application/pdf' }, body: new Uint8Array(await file.arrayBuffer()) });
  if (!put.ok) return err(502, 'upload_failed', `Storing the PDF failed (${put.status}).`);
  return done(await upstream(env, '/envelopes', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ ...data, uploadId: slot.uploadId, filename: file.name || 'document.pdf' }) }));
}

// Used by the holder portal (api/_lib/portal.js), which has already checked the signer belongs to the
// signed-in holder. Same SignuDoc calls as the routes below.
export async function portalEmbedLink(env, envelopeId, signerId, origin) {
  if (!base(env) || !env.SIGNUDOC_API_KEY) return err(503, 'not_configured', 'Signing is not set up on this server.');
  if (!ID.test(envelopeId) || !ID.test(signerId)) return err(400, 'invalid_request', 'Bad envelope or signer.');
  // the holder portal asks for its own origin when it has a separate public address
  const allowed = origins(env); let portal = null; try { portal = new URL(env.PORTAL_URL).origin; } catch { /* unset */ }
  const o = allowed.includes(origin) || (portal && origin === portal) ? origin : allowed[0];
  if (!o) return err(503, 'not_configured', 'Set APP_ORIGIN on the server.');
  return relay(await upstream(env, `/envelopes/${envelopeId}/signers/${signerId}/embed-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origin: o }) }));
}
// A stored (encrypted) copy is preferred: it still works if SignuDoc is down or the envelope was purged there.
// opts = {signing} to inject a store (tests); in server mode the store comes from the environment.
export async function portalSignedFile(env, envelopeId, kind, opts = {}) {
  if (!ID.test(envelopeId)) return err(400, 'invalid_request', 'Bad envelope.');
  const k = kind === 'certificate' ? 'certificate' : 'signed';
  const name = `attachment; filename="${k}-${envelopeId}.pdf"`;
  if (signingServerMode(env, !!opts.signing)) {
    try {
      const store = opts.signing || await createSigningStore(env);
      const row = await store.getEnvelope(envelopeId);
      const f = row && await sg.readStoredFile(store, loadKeys(env), row, k);
      if (f) return new Response(f.bytes, { status: 200, headers: { 'content-type': f.contentType, 'cache-control': 'private, no-store', 'content-disposition': name } });
    } catch (e) { console.error('[signing] stored copy unavailable, falling back to SignuDoc:', e.message); }
  }
  if (!base(env) || !env.SIGNUDOC_API_KEY) return err(503, 'not_configured', 'Signing is not set up on this server.');
  const res = await upstream(env, `/envelopes/${envelopeId}/files/${k}`);
  if (!res.ok) return relay(res);
  return new Response(res.body, { status: 200, headers: { 'content-type': res.headers.get('content-type') || 'application/pdf', 'cache-control': 'private, no-store', 'content-disposition': res.headers.get('content-disposition') || name } });
}

// The holder portal asks how an envelope stands now, in case the webhook has not said yet. -> the row, or null
export async function portalRefreshEnvelope(env, signing, envelopeId, now = Date.now()) {
  if (!base(env) || !env.SIGNUDOC_API_KEY || !ID.test(envelopeId)) return null;
  try {
    const res = await upstream(env, `/envelopes/${envelopeId}`);
    return res.ok ? await syncRow({ signing, keys: loadKeys(env) }, env, await res.json(), now) : null;
  } catch (e) { console.error('[signing] refresh failed', e.message); return null; }
}

// ---------- server mode plumbing ----------
class HttpError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
async function getCtx(env, opts) {
  const accounts = opts.accounts || await createAccountStore(env);
  const signing = opts.signing || await createSigningStore(env);
  return { accounts, signing, keys: loadKeys(env) };
}
// Membership of the company, 403 when not a member. `write` = owner or admin; viewers read.
async function authorize(ctx, auth, companyId, write) {
  const m = validId(companyId) ? await ctx.accounts.getMembership(auth.user.id, companyId) : null;
  if (!m) throw new HttpError(403, 'forbidden', 'You are not a member of this company.');
  // envelopes name their signers, so custom roles have no signing routes
  if (!ROLES.includes(m.role)) throw new HttpError(403, 'forbidden', 'Your role does not include signatures.');
  if (write && !['owner', 'admin'].includes(m.role)) throw new HttpError(403, 'forbidden', 'You have view-only access to this company.');
  return m;
}
// The stored envelope for the old /envelopes/:id routes, checking the caller belongs to its company. Unknown or
// foreign -> 404 (these routes do not name a company, so they must not confirm that an envelope exists).
async function authorizeEnvelope(ctx, auth, id, write) {
  const row = await ctx.signing.getEnvelope(id);
  if (!row) throw new HttpError(404, 'not_found', 'No such envelope.');
  const m = validId(row.companyId) ? await ctx.accounts.getMembership(auth.user.id, row.companyId) : null;
  if (!m || !ROLES.includes(m.role)) throw new HttpError(404, 'not_found', 'No such envelope.');
  if (write && !['owner', 'admin'].includes(m.role)) throw new HttpError(403, 'forbidden', 'You have view-only access to this company.');
  return row;
}
const fetchFileFor = (env, id) => (kind) => upstream(env, `/envelopes/${id}/files/${kind}`);
// Fold an upstream envelope into the stored row and fetch any files that are now ready.
async function syncRow(ctx, env, envelope, now) {
  const row = await sg.applyEnvelope(ctx.signing, envelope, { now });
  if (!row) return null;
  await sg.storeFiles(ctx.signing, ctx.keys, row, fetchFileFor(env, row.envelopeId));
  return ctx.signing.getEnvelope(row.envelopeId);
}
async function sendStored(ctx, row, kind) {
  const f = await sg.readStoredFile(ctx.signing, ctx.keys, row, kind);
  if (!f) return null;
  return new Response(f.bytes, { status: 200, headers: { 'content-type': f.contentType, 'cache-control': 'private, no-store', 'content-disposition': `attachment; filename="${kind}-${row.envelopeId}.pdf"` } });
}

async function webhook(req, env, getContext, now) {
  const raw = await readText(req, 1024 * 1024);
  const v = verifyWebhook({ headers: req.headers, rawBody: raw, secret: env.SIGNUDOC_WEBHOOK_SECRET, now });
  if (!v.ok) { console.warn('[signudoc-webhook] rejected:', v.reason); return err(v.reason === 'no_secret' ? 500 : 401, 'invalid_signature', 'Webhook rejected: ' + v.reason); }
  if (seenBefore(v.id, now)) return json(200, { received: true, duplicate: true });
  let ev = {}; try { ev = JSON.parse(raw); } catch { /* verified but not JSON: still acknowledge */ }
  noteWebhook(ev?.type, now);
  const e = ev?.data?.envelope;
  console.log('[signudoc-webhook]', JSON.stringify({ id: v.id, type: ev.type, envelope: e?.id, status: e?.status, metadata: e?.metadata }));
  if (getContext && e?.id && ID.test(String(e.id))) {
    try {
      const c = await getContext();
      const meta = e.metadata && typeof e.metadata === 'object' ? e.metadata : {};
      // An envelope we have no row for is adopted only when its metadata names a company that exists (we set it on create).
      const adopt = validId(meta.companyId) && await c.accounts.getCompany(meta.companyId) ? { companyId: meta.companyId, docRef: str(meta.docRef, 200) || null } : null;
      await sg.applyEnvelope(c.signing, e, { now, eventAt: Date.parse(ev.timestamp) || null, adopt });
      const row = await c.signing.getEnvelope(e.id);
      if (row) {
        const r = await sg.storeFiles(c.signing, c.keys, row, fetchFileFor(env, row.envelopeId));
        if (row.status === 'completed' && r.failed.length) throw new Error('could not fetch ' + r.failed.join(', ') + ' from SignuDoc');
      }
    } catch (x) { // answer 5xx so SignuDoc retries, and let the retry through the dedupe
      console.error('[signudoc-webhook] storing failed:', x.message); forgetSeen(v.id);
      return err(500, 'store_failed', 'Could not store the event; retry.');
    }
  }
  return json(200, { received: true });
}

export async function handleSign(req, env = process.env, opts = {}) {
  const url = new URL(req.url);
  const path = trimSlashes(url.pathname.replace(/^\/api\/sign/, '')) || '/';
  const m = req.method;
  const now = opts.now ?? Date.now();
  const server = signingServerMode(env, !!(opts.accounts || opts.signing));
  try {
    if (path === '/webhook' && m === 'POST') return await webhook(req, env, server ? () => getCtx(env, opts) : null, now);
    if (!originOk(req, env)) return err(403, 'forbidden_origin', 'This origin may not use the signing bridge.');
    if (path === '/config' && m === 'GET') {
      let so = null; try { so = base(env) ? new URL(publicBase(env)).origin : null; } catch { /* unset */ }
      return json(200, { configured: !!(so && env.SIGNUDOC_API_KEY), signudocOrigin: so, appOrigin: origins(env)[0] || null, server });
    }
    // ---------- who is asking (server mode) ----------
    let ctx = null, auth = null;
    if (server) {
      if (m !== 'GET' && m !== 'HEAD') { const c = originCsrfOk(req, env); if (!c.ok) return err(c.status, c.code, c.message); }
      ctx = await getCtx(env, opts);
      auth = await getAuth(ctx.accounts, readCookie(req), now);
      if (!auth) return err(401, 'not_signed_in', 'Sign in to continue.');
    }
    const companyParam = () => req.headers.get('x-company-id') || url.searchParams.get('companyId') || '';

    // For the e-signature status card (Security page): is it connected, where, and when did the webhook last arrive.
    if (path === '/status' && m === 'GET') {
      let so = null; try { so = base(env) ? new URL(publicBase(env)).origin : null; } catch { /* unset */ }
      const w = lastWebhookSeen();
      return json(200, { configured: !!(so && env.SIGNUDOC_API_KEY), signudocUrl: so, appOrigin: origins(env)[0] || null, webhookSecretSet: !!env.SIGNUDOC_WEBHOOK_SECRET, lastWebhookAt: w?.at ?? null, lastWebhookType: w?.type ?? null, server });
    }

    // Live status: long-poll. Needs no upstream.
    if (path === '/events' && m === 'GET') {
      if (!server) return err(404, 'not_found', 'Live status needs server mode.');
      const cid = companyParam(); await authorize(ctx, auth, cid, false);
      const sinceRaw = url.searchParams.get('since');
      if (sinceRaw == null || sinceRaw === '') return json(200, { envelopes: [], cursor: now, timedOut: false });
      const since = Number(sinceRaw); if (!Number.isFinite(since) || since < 0) return err(400, 'invalid_request', 'Bad since.');
      const wait = Math.min(Math.max(Number(url.searchParams.get('wait') ?? 25) || 0, 0), 25) * 1000;
      const deadline = Date.now() + wait;
      for (;;) {
        const rows = await ctx.signing.listEnvelopes(cid, { since, limit: 100 });
        if (rows.length) return json(200, { envelopes: rows.map(sg.summary), cursor: Math.max(...rows.map(r => r.updatedAt)), timedOut: false });
        const left = deadline - Date.now();
        if (left <= 0) return json(200, { envelopes: [], cursor: since, timedOut: true });
        await sg.waitForChange(cid, Math.min(left, 4000)); // woken by this process; the 4 s re-check covers other instances
      }
    }
    if (!base(env) || !env.SIGNUDOC_API_KEY) return err(503, 'not_configured', 'Set SIGNUDOC_URL and SIGNUDOC_API_KEY on the server.');

    // ---------- company-scoped routes (server mode) ----------
    const cm = path.match(/^\/companies\/([^/]+)\/envelopes(?:\/([^/]+)(?:\/(.*))?)?$/);
    if (cm) {
      if (!server) return err(404, 'not_found', 'No such route.');
      const cid = decodeURIComponent(cm[1]), id = cm[2], rest = cm[3] || '';
      if (m !== 'GET') return err(405, 'method_not_allowed', 'Use the /envelopes routes to change an envelope.');
      await authorize(ctx, auth, cid, false);
      if (!id) {
        const docRef = url.searchParams.get('docRef');
        const rows = await ctx.signing.listEnvelopes(cid, { docRef: docRef == null ? undefined : docRef, limit: Math.min(+url.searchParams.get('limit') || 200, 500) });
        return json(200, { envelopes: rows.map(sg.summary) });
      }
      if (!ID.test(id)) return err(404, 'not_found', 'No such envelope.');
      let row = await ctx.signing.getEnvelope(id);
      if (!row || row.companyId !== cid) return err(404, 'not_found', 'No such envelope.');
      const fm = rest.match(/^files\/(signed|certificate)$/);
      if (fm) return (await sendStored(ctx, row, fm[1])) || err(404, 'not_found', 'That file is not stored (the envelope is not completed, or the copy is still being fetched).');
      if (rest) return err(404, 'not_found', 'No such route.');
      let stale = false;
      if (!sg.FINAL.has(row.status)) {
        const res = await upstream(env, `/envelopes/${id}`);
        if (res.ok) { try { row = (await syncRow(ctx, env, await res.json(), now)) || row; } catch (x) { stale = true; console.error('[signing] refresh failed', x.message); } } else stale = true;
      } else if (row.status === 'completed' && row.files.length < 2) {
        await sg.storeFiles(ctx.signing, ctx.keys, row, fetchFileFor(env, id)); row = await ctx.signing.getEnvelope(id); // self-heal a missed copy
      }
      return json(200, { envelope: sg.summary(row), stale });
    }

    // ---------- the original routes ----------
    if (path === '/uploads' && m === 'POST') {
      if (server) await authorize(ctx, auth, companyParam(), true);
      return relay(await upstream(env, '/uploads', { method: 'POST' }));
    }
    if (path === '/envelopes' && m === 'POST') {
      if (!server) return await createEnvelope(req, env);
      const companyId = companyParam();
      if (!companyId) return err(400, 'invalid_request', 'companyId is required (X-Company-Id header or ?companyId=).');
      await authorize(ctx, auth, companyId, true);
      return await createEnvelope(req, env, { companyId, userId: auth.user.id, ctx, url, now });
    }
    const mm = path.match(/^\/envelopes\/([^/]+)(?:\/(.*))?$/);
    if (mm && ID.test(mm[1])) {
      const id = mm[1], rest = mm[2] || '';
      const writes = rest === 'remind' || rest === 'void' || rest === 'embed-link';
      let row = null;
      if (server && (writes || !rest || /^files\/(signed|certificate)$/.test(rest))) row = await authorizeEnvelope(ctx, auth, id, writes);
      if (!rest && m === 'GET') {
        const res = await upstream(env, `/envelopes/${id}`);
        if (server && res.ok) { // keep our copy current as a side effect of the poll the client already does
          try { await syncRow(ctx, env, JSON.parse(await res.clone().text()), now); } catch (x) { console.error('[signing] sync failed', x.message); }
        }
        return relay(res);
      }
      if (rest === 'remind' && m === 'POST') return relay(await upstream(env, `/envelopes/${id}/remind`, { method: 'POST' }));
      if (rest === 'void' && m === 'POST') {
        const b = await readOptions(req);
        return relay(await upstream(env, `/envelopes/${id}/void`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: String(b.reason || '').slice(0, 500) }) }));
      }
      if (rest === 'embed-link' && m === 'POST') {
        const b = await readOptions(req);
        if (!ID.test(String(b.signerId || ''))) return err(400, 'invalid_request', 'signerId is required.');
        const allowed = origins(env); const origin = allowed.includes(b.origin) ? b.origin : allowed[0];
        if (!origin) return err(503, 'not_configured', 'Set APP_ORIGIN on the server.');
        return relay(await upstream(env, `/envelopes/${id}/signers/${b.signerId}/embed-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origin }) }));
      }
      const fm = rest.match(/^files\/(signed|certificate)$/);
      if (fm && m === 'GET') {
        if (row) { const stored = await sendStored(ctx, row, fm[1]); if (stored) return stored; }
        const res = await upstream(env, `/envelopes/${id}/files/${fm[1]}`);
        if (!res.ok) return relay(res);
        const h = { 'content-type': res.headers.get('content-type') || 'application/pdf', 'cache-control': 'private, no-store', 'content-disposition': res.headers.get('content-disposition') || `attachment; filename="${fm[1]}-${id}.pdf"` };
        return new Response(res.body, { status: 200, headers: h });
      }
    }
    return err(404, 'not_found', 'No such route.');
  } catch (e) {
    if (e instanceof HttpError) return err(e.status, e.code, e.message);
    if (e instanceof URIError) return err(400, 'invalid_request', 'That address is not written properly.');
    return err(e.status || 500, e.status === 413 ? 'payload_too_large' : (e.code || 'internal_error'), e.message || 'Error');
  }
}

// Node (req, res) <-> Web Request/Response adapter, used by Vercel and the dev bridge.
export function toRequest(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const url = `${proto}://${req.headers.host || 'localhost'}${req.url}`;
  const init = { method: req.method, headers: req.headers };
  if (req.method !== 'GET' && req.method !== 'HEAD') { init.body = req; init.duplex = 'half'; }
  return new Request(url, init);
}
export async function sendResponse(res, response) {
  res.statusCode = response.status;
  response.headers.forEach((v, k) => res.setHeader(k, v));
  drain(res.req);
  if (!response.body) return res.end();
  try { await pipeline(Readable.fromWeb(response.body), res); }
  catch (e) {
    // the visitor left, or the file stopped coming: cut the connection, so half a file never looks like a whole one
    if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[send]', e.code || e.message);
    res.destroy();
  }
}
// Answered before the whole request arrived: throw the rest away as it comes, so the sender gets the answer and not a
// broken connection. Nothing is kept, and Node ends any request after five minutes.
function drain(req) {
  if (!req || req.complete || req.method === 'GET' || req.method === 'HEAD') return;
  req.removeAllListeners('data'); req.removeAllListeners('readable'); req.resume();
}
