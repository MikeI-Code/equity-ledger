// Reads completed envelopes from another SignuDoc instance over its public API (SIGNED-IMPORT.md). Read-only and SSRF-guarded.
//  - READ ONLY: the only request this file can make is GET, and only to the five documented read paths below (key check, list,
//    one envelope, its audit trail, its two files). There is no code path that sends, voids, reminds or deletes.
//  - The address is typed by a person, so it is untrusted: https only (http and private addresses need the operator's
//    SIGNED_IMPORT_ALLOW_PRIVATE_URLS=1, the same idea as SignuDoc's own WEBHOOK_ALLOW_PRIVATE_URLS), no credentials in the URL,
//    port 443 only, and every address the name resolves to must be public. The request is then made to the address that was
//    checked (the lookup is pinned), so the name cannot change its answer between the check and the connection (DNS rebinding).
//    Redirects are never followed.
//  - The API key is used for the call and dropped. It is never stored, put in an error message, logged or audited.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

export class PullError extends Error { constructor(status, code, message) { super(message); this.name = 'PullError'; this.status = status; this.code = code; } }
const bad = (m, code = 'invalid_request') => new PullError(400, code, m);

export const privateUrlsAllowed = (env = process.env) => /^(1|true|yes)$/i.test(String(env.SIGNED_IMPORT_ALLOW_PRIVATE_URLS || '').trim());
export const KEY_RE = /^sdk_[A-Za-z0-9_-]{20,128}$/;
export const MAX_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_PDF_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 20000;

// Loopback, private, link-local (cloud metadata lives there), carrier-grade NAT, benchmarking, multicast and reserved ranges.
export function isPrivateAddress(host) {
  const a = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (a === 'localhost' || a.endsWith('.localhost') || a.endsWith('.local') || a.endsWith('.internal')) return true;
  const v = isIP(a);
  if (v === 4) {
    const [p, q] = a.split('.').map(Number);
    return p === 0 || p === 10 || p === 127 || (p === 100 && q >= 64 && q <= 127) || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 192 && q === 0) || (p === 198 && (q === 18 || q === 19)) || p >= 224;
  }
  if (v === 6) {
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
    const mapped = hex ? [parseInt(hex[1], 16), parseInt(hex[2], 16)].flatMap((w) => [w >> 8, w & 255]).join('.') : /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a)?.[1];
    if (mapped) return isPrivateAddress(mapped);
    // only the public range (2000::/3), without the parts of it that wrap or stand in for another address: 6to4,
    // Teredo and the ones kept for documentation
    const [first, second] = a.split(':').map((w) => parseInt(w || '0', 16));
    return first < 0x2000 || first > 0x3fff || first === 0x2002 || (first === 0x2001 && (second < 0x200 || second === 0xdb8));
  }
  return false;
}

// The base address of a source instance -> { origin, protocol, hostname, port }. Only the origin is kept: SignuDoc's API is at /api/v1
// on its own origin, so any path, query or fragment typed with it is dropped.
export function parseSourceUrl(raw, env = process.env) {
  const s = String(raw ?? '').trim();
  if (!s) throw bad('Enter the address of the other SignuDoc instance, for example https://sign.example.com.');
  if (s.length > 300) throw bad('That address is too long.');
  let u; try { u = new URL(s); } catch { throw bad('That is not a valid address. Include https://.'); }
  const allowPrivate = privateUrlsAllowed(env);
  if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw bad('Only https:// addresses are allowed.', 'https_required');
  if (u.username || u.password) throw bad('The address may not contain a user name or password.');
  const hostname = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) throw bad('That address has no host name.');
  if (!allowPrivate && isPrivateAddress(hostname)) throw bad('That address is private or local, and this server is not set to allow private addresses.', 'private_address');
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (!allowPrivate && port !== 443) throw bad('Only the standard https port (443) is allowed.', 'port_not_allowed');
  return { origin: u.origin.toLowerCase(), protocol: u.protocol, hostname, port };
}

// Resolves the host and refuses it unless every address it resolves to is public (or private ones are allowed). -> { address, family }
export async function resolveSafe(hostname, env = process.env, lookup = (h) => dns.promises.lookup(h, { all: true, verbatim: true })) {
  const allowPrivate = privateUrlsAllowed(env);
  if (isIP(hostname)) { if (!allowPrivate && isPrivateAddress(hostname)) throw bad('That address is private or local.', 'private_address'); return { address: hostname, family: isIP(hostname) }; }
  let list;
  try { list = await lookup(hostname); } catch { throw new PullError(502, 'unreachable', 'That address could not be found.'); }
  if (!Array.isArray(list)) list = [list];
  if (!list.length) throw new PullError(502, 'unreachable', 'That address could not be found.');
  if (!allowPrivate && list.some((x) => isPrivateAddress(x.address))) throw bad('That name points at a private or local address, and this server is not set to allow private addresses.', 'private_address');
  return { address: list[0].address, family: list[0].family || isIP(list[0].address) };
}

// The default transport: one GET to the pinned address. -> { status, headers, body: Buffer }
export function pinnedGet(target, pin, path, headers, maxBytes) {
  return new Promise((resolve, reject) => {
    const mod = target.protocol === 'https:' ? https : http;
    const req = mod.request({ host: target.hostname, port: target.port, path, method: 'GET', headers, timeout: TIMEOUT_MS, servername: isIP(target.hostname) ? undefined : target.hostname,
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address: pin.address, family: pin.family }]) : cb(null, pin.address, pin.family)), agent: false }, (res) => {
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n > maxBytes) { req.destroy(new PullError(502, 'too_large', 'The other instance sent more than this importer accepts.')); return; } chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new PullError(504, 'timeout', 'The other instance did not answer in time.')));
    req.on('error', (e) => reject(e instanceof PullError ? e : new PullError(502, 'unreachable', 'Could not connect to the other instance.')));
    req.end();
  });
}

const ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const READ_PATHS = [/^\/api\/v1\/me$/, /^\/api\/v1\/envelopes$/, /^\/api\/v1\/envelopes\/[A-Za-z0-9_-]{4,128}$/, /^\/api\/v1\/envelopes\/[A-Za-z0-9_-]{4,128}\/events$/, /^\/api\/v1\/envelopes\/[A-Za-z0-9_-]{4,128}\/files\/(signed|certificate)$/];

// A read-only client for one source instance. env and transport are injectable for tests.
//   const src = await openSource({ url, apiKey }, { env, lookup, transport });  src.origin; await src.me(); await src.list(); ...
export async function openSource({ url, apiKey }, { env = process.env, lookup, transport = pinnedGet } = {}) {
  const target = parseSourceUrl(url, env);
  const key = String(apiKey ?? '').trim();
  if (!KEY_RE.test(key)) throw bad('Enter the API key from the other instance (it starts with sdk_).', 'bad_key');
  const pin = await resolveSafe(target.hostname, env, lookup);
  const get = async (path, { query = null, accept = 'application/json', maxBytes = MAX_JSON_BYTES } = {}) => {
    if (!READ_PATHS.some((re) => re.test(path))) throw new PullError(500, 'internal_error', 'That request is not allowed.'); // never reached by the code below
    const qs = query ? '?' + new URLSearchParams(query).toString() : '';
    let res;
    try { res = await transport(target, pin, path + qs, { authorization: `Bearer ${key}`, accept, 'user-agent': 'equity-ledger-signed-import', host: target.port === 443 || target.port === 80 ? target.hostname : `${target.hostname}:${target.port}` }, maxBytes); }
    catch (e) { throw e instanceof PullError ? e : new PullError(502, 'unreachable', 'Could not connect to the other instance.'); }
    if (res.status >= 300 && res.status < 400) throw new PullError(502, 'redirect', 'The other instance redirected the request. Redirects are not followed; use its exact address.');
    if (res.status === 401) throw new PullError(401, 'source_unauthorized', 'The other instance rejected the API key (wrong, revoked or expired).');
    if (res.status === 403) throw new PullError(403, 'source_forbidden', 'The API key may not read this.');
    if (res.status === 404) throw new PullError(404, 'source_not_found', 'The other instance has no such envelope or file, or the key cannot see it.');
    if (res.status === 429) throw new PullError(429, 'source_rate_limited', 'The other instance is rate limiting this key. Wait and try again.');
    if (res.status < 200 || res.status >= 300) throw new PullError(502, 'source_error', `The other instance answered with an error (${res.status}).`);
    return res;
  };
  const json = async (path, opts) => { const r = await get(path, opts); try { return JSON.parse(r.body.toString('utf8')); } catch { throw new PullError(502, 'source_error', 'The other instance did not send JSON. Is this the address of a SignuDoc instance?'); } };
  const id = (v) => { if (!ID_RE.test(String(v || ''))) throw bad('That envelope id is not valid.'); return String(v); };
  return {
    origin: target.origin,
    me: async () => { const m = await json('/api/v1/me'); return { key: { name: String(m?.key?.name || '').slice(0, 80), scope: String(m?.key?.scope || '') } }; },
    // completed envelopes only, newest first, a page at a time
    list: async ({ cursor = '', limit = 50 } = {}) => {
      const q = { status: 'completed', limit: String(Math.min(100, Math.max(1, +limit || 50))) }; if (cursor) q.cursor = String(cursor).slice(0, 200);
      const page = await json('/api/v1/envelopes', { query: q });
      const data = Array.isArray(page?.data) ? page.data : [];
      return { envelopes: data.filter((e) => e && e.object === 'envelope' && e.status === 'completed' && typeof e.id === 'string').map(slimEnvelope), nextCursor: typeof page?.nextCursor === 'string' ? page.nextCursor : null };
    },
    envelope: async (envelopeId) => { const e = await json(`/api/v1/envelopes/${id(envelopeId)}`); if (!e || e.object !== 'envelope') throw new PullError(502, 'source_error', 'The other instance sent something that is not an envelope.'); return slimEnvelope(e, true); },
    events: async (envelopeId) => { try { const r = await json(`/api/v1/envelopes/${id(envelopeId)}/events`); return Array.isArray(r?.data) ? r.data.slice(0, 500) : []; } catch (e) { if (e instanceof PullError && ['source_forbidden', 'source_not_found'].includes(e.code)) return []; throw e; } },
    file: async (envelopeId, kind) => {
      if (kind !== 'signed' && kind !== 'certificate') throw bad('Ask for the signed file or the certificate.');
      const r = await get(`/api/v1/envelopes/${id(envelopeId)}/files/${kind}`, { accept: 'application/pdf', maxBytes: MAX_PDF_BYTES });
      if (r.body.length < 9 || r.body.subarray(0, 5).toString('latin1') !== '%PDF-') throw new PullError(502, 'source_error', 'The other instance did not send a PDF.');
      return r.body;
    },
  };
}
// Only the fields this importer uses; the rest of the source's answer (metadata can hold anything) is dropped.
export function slimEnvelope(e, full = false) {
  const t = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
  return { object: 'envelope', id: t(e.id, 128), title: t(e.title, 300) || '', status: t(e.status, 20), completedAt: t(e.completedAt, 40), pageCount: Number.isFinite(e.pageCount) ? e.pageCount : null, files: { signed: !!e.files?.signed, certificate: !!e.files?.certificate },
    signers: (Array.isArray(e.signers) ? e.signers : []).slice(0, 100).map((s) => ({ id: t(s?.id, 128), ref: t(s?.ref, 128), name: t(s?.name, 200) || '', email: t(s?.email, 200) || '', role: s?.role === 'approver' ? 'approver' : 'signer', step: Number.isFinite(s?.step) ? s.step : null, status: t(s?.status, 20), signedAt: t(s?.signedAt, 40) })),
    ...(full ? { createdAt: t(e.createdAt, 40), sentAt: t(e.sentAt, 40) } : {}) };
}
