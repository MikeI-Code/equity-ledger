// Standard Webhooks (https://www.standardwebhooks.com) verification for SignuDoc deliveries.
// Pure functions, no I/O, so they run on Vercel, in dev-bridge.mjs and in the node tests.
import { createHmac, timingSafeEqual } from 'node:crypto';

const header = (headers, name) => {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const k = Object.keys(headers).find(x => x.toLowerCase() === name);
  const v = k ? headers[k] : undefined;
  return Array.isArray(v) ? v.join(' ') : v;
};

// -> {ok: true, id, timestamp} or {ok: false, reason}
export function verifyWebhook({ headers, rawBody, secret, now = Date.now(), toleranceSec = 300 }) {
  if (!secret) return { ok: false, reason: 'no_secret' };
  const id = header(headers, 'webhook-id'), timestamp = header(headers, 'webhook-timestamp'), signatures = header(headers, 'webhook-signature');
  if (!id || !timestamp || !signatures) return { ok: false, reason: 'missing_headers' };
  // written this way round so a timestamp that is not a number fails too
  if (!(Math.abs(now / 1000 - Number(timestamp)) <= toleranceSec)) return { ok: false, reason: 'stale_timestamp' };
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const expected = Buffer.from(`v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64')}`);
  // during a secret rotation there are two signatures, space separated
  const good = String(signatures).split(' ').some(sig => { const given = Buffer.from(sig); return given.length === expected.length && timingSafeEqual(given, expected); });
  return good ? { ok: true, id, timestamp: Number(timestamp) } : { ok: false, reason: 'bad_signature' };
}

// Sign a delivery the way SignuDoc does (used by tests and for sending a local test event).
export function signWebhook({ id, timestamp, rawBody, secret }) {
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64')}`;
}

// Best-effort dedupe of webhook-id. In-memory: on serverless it only covers one warm instance,
// which is fine because handling a delivery here is idempotent (verify + log).
const seen = new Map();
export function seenBefore(id, now = Date.now(), ttlMs = 24 * 3600 * 1000) {
  for (const [k, t] of seen) if (now - t > ttlMs) seen.delete(k);
  if (seen.has(id)) return true;
  seen.set(id, now);
  if (seen.size > 5000) seen.delete(seen.keys().next().value);
  return false;
}
// Let a delivery be handled again (used when storing it failed and we answer 5xx so SignuDoc retries).
export const forgetSeen = (id) => seen.delete(id);
export const _resetSeen = () => seen.clear();

// The last verified delivery this process has seen (in memory: it resets when the server restarts, and on serverless it
// is per instance). Shown on the e-signature status card so an operator can tell the webhook is reaching the app.
let lastWebhook = null;
export const noteWebhook = (type, now = Date.now()) => { lastWebhook = { at: now, type: String(type || '').slice(0, 60) }; };
export const lastWebhookSeen = () => lastWebhook;
export const _resetLastWebhook = () => { lastWebhook = null; };
