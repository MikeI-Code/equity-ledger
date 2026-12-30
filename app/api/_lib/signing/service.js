// Signing records: merge SignuDoc envelopes into sign_envelopes rows (idempotent, never moves backwards), keep the
// signed PDF and certificate as company-encrypted copies, and wake long-poll clients when something changes.
import { EventEmitter } from 'node:events';
import { encryptBytes, decryptBytes } from '../accounts/datakey.js';

export const FINAL = new Set(['completed', 'declined', 'voided', 'expired']);
export const KINDS = ['signed', 'certificate'];
const SIGNER_RANK = { pending: 0, notified: 1, signed: 2, declined: 2 };
const STATUS_RANK = { draft: 0, sent: 1 };
const t = (v) => { const n = v ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : null; };
const str = (v, n) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);

export const normSigners = (list) => (Array.isArray(list) ? list : []).map(s => ({
  id: str(s.id, 80), ref: str(s.ref, 80) || null, name: str(s.name, 200), email: str(s.email, 320), role: s.role || 'signer', step: s.step ?? s.order ?? null,
  status: s.status || 'pending', viewedAt: s.viewedAt || null, signedAt: s.signedAt || null, declinedAt: s.declinedAt || null,
}));
// A signer who has signed or declined never goes back, even when an older event arrives late.
export function mergeSigners(old, incoming) {
  const prev = new Map((old || []).map(s => [s.id, s]));
  return normSigners(incoming).map(n => {
    const p = prev.get(n.id);
    if (!p) return n;
    if ((SIGNER_RANK[p.status] ?? 0) > (SIGNER_RANK[n.status] ?? 0)) return { ...n, ...p };
    return { ...n, viewedAt: n.viewedAt || p.viewedAt, signedAt: n.signedAt || p.signedAt, declinedAt: n.declinedAt || p.declinedAt };
  });
}
export const statusOf = (env) => env.expired && env.status === 'sent' ? 'expired' : String(env.status || 'sent');
// May `next` replace `cur`? Open states move forward only; a final state is kept, except expired -> voided/completed.
function nextStatus(cur, next) {
  if (!cur) return next;
  if (FINAL.has(cur)) return cur === 'expired' && FINAL.has(next) ? next : cur;
  if (FINAL.has(next)) return next;
  return (STATUS_RANK[next] ?? 1) >= (STATUS_RANK[cur] ?? 1) ? next : cur;
}

// The public shape the UI gets. Never includes ciphertext.
export const summary = (r) => r && ({
  id: r.envelopeId, companyId: r.companyId, docRef: r.docRef || null, title: r.title || '', status: r.status, final: FINAL.has(r.status),
  signers: r.signers || [], createdBy: r.createdBy || null, createdAt: r.createdAt, updatedAt: r.updatedAt, completedAt: r.completedAt || null,
  files: { signed: (r.files || []).includes('signed'), certificate: (r.files || []).includes('certificate') },
});

const bus = new EventEmitter(); bus.setMaxListeners(0);
export const notify = (companyId) => bus.emit('change', companyId);
// Resolves when a change for `companyId` is announced, or after `ms`.
export const waitForChange = (companyId, ms) => new Promise((resolve) => {
  const done = () => { clearTimeout(timer); bus.off('change', on); resolve(); };
  const on = (cid) => { if (cid === companyId) done(); };
  const timer = setTimeout(done, ms); bus.on('change', on);
});

// Create the row for a freshly created envelope (INSERT ... DO NOTHING, so an Idempotency-Key replay is harmless).
export async function recordCreated(store, env, { companyId, docRef, createdBy, now = Date.now() }) {
  const row = {
    envelopeId: env.id, companyId, docRef: docRef || null, title: str(env.title, 300), status: statusOf(env), signers: normSigners(env.signers),
    createdBy: createdBy || null, createdAt: t(env.createdAt) || now, updatedAt: now, completedAt: t(env.completedAt), lastEventAt: now,
  };
  const inserted = await store.insertEnvelope(row);
  if (inserted) notify(companyId);
  else await store.mutate(env.id, (cur) => cur && cur.companyId === companyId && ((!cur.createdBy && createdBy) || (!cur.docRef && docRef)) ? { ...cur, createdBy: cur.createdBy || createdBy || null, docRef: cur.docRef || docRef || null } : null);
  return { row: await store.getEnvelope(env.id), inserted };
}

// Upsert from a webhook event or an upstream read. Only rows that already exist (made by us) are updated, unless
// `adopt` = {companyId, docRef} says the event proves the company (metadata.companyId verified by the caller).
// Idempotent: replaying the same event changes nothing, including updatedAt.
/** @param {any} store @param {any} env @param {{ now?: number, eventAt?: number | null, adopt?: { companyId: string, docRef?: string | null } | null }} [opts] */
export async function applyEnvelope(store, env, { now = Date.now(), eventAt = null, adopt = null } = {}) {
  if (!env || !env.id) return null;
  let changed = false;
  const run = () => store.mutate(env.id, (cur) => {
    if (!cur) {
      if (!adopt) return null;
      changed = true;
      return { envelopeId: env.id, companyId: adopt.companyId, docRef: adopt.docRef || null, title: str(env.title, 300), status: statusOf(env), signers: normSigners(env.signers), createdBy: null, createdAt: t(env.createdAt) || now, updatedAt: now, completedAt: t(env.completedAt), lastEventAt: eventAt || now };
    }
    const status = nextStatus(cur.status, statusOf(env));
    const signers = mergeSigners(cur.signers, env.signers);
    const completedAt = cur.completedAt || (status === 'completed' ? (t(env.completedAt) || now) : null);
    const title = str(env.title, 300) || cur.title;
    if (status === cur.status && title === cur.title && completedAt === cur.completedAt && JSON.stringify(signers) === JSON.stringify(cur.signers)) return null;
    changed = true;
    return { ...cur, status, signers, title, completedAt, updatedAt: Math.max(now, (cur.updatedAt || 0) + 1), lastEventAt: Math.max(eventAt || 0, cur.lastEventAt || 0) || now };
  });
  const row = await run();
  if (changed && row) notify(row.companyId);
  return row;
}

// Fetch what is ready upstream and store it encrypted. `fetchFile(kind)` -> Response. Returns the kinds now stored.
// Signed PDF only once completed; the certificate once completed, declined or voided. A missing/failed file is
// reported in `failed`, never thrown, so the caller decides whether to retry.
export async function storeFiles(store, keys, row, fetchFile) {
  const want = row.status === 'completed' ? KINDS : (row.status === 'declined' || row.status === 'voided') ? ['certificate'] : [];
  const failed = [];
  for (const kind of want) {
    if ((row.files || []).includes(kind)) continue;
    try {
      const res = await fetchFile(kind);
      if (!res.ok) { failed.push(kind); continue; }
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length) { failed.push(kind); continue; }
      const enc = encryptBytes(keys, row.companyId, bytes, `sign:${row.envelopeId}:${kind}`);
      await store.putFile({ envelopeId: row.envelopeId, kind, companyId: row.companyId, ...enc, size: bytes.length, contentType: res.headers.get('content-type') || 'application/pdf', createdAt: Date.now() });
    } catch { failed.push(kind); }
  }
  if (want.length) notify(row.companyId);
  return { want, failed };
}

// -> {bytes, contentType} | null. Throws decrypt_failed when the stored copy does not open for its company.
export async function readStoredFile(store, keys, row, kind) {
  if (!row || !KINDS.includes(kind)) return null;
  const rec = await store.getFile(row.envelopeId, kind);
  if (!rec) return null;
  return { bytes: decryptBytes(keys, row.companyId, rec, `sign:${row.envelopeId}:${kind}`), contentType: rec.contentType || 'application/pdf' };
}
