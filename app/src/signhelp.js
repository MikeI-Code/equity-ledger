// Pure helpers for the in-app signing experience (no DOM, no network, so they run under `npm test`):
// document references, envelope normalisation, status pills, the live-update merge and backoff,
// the signer timeline, which row-menu actions apply, and the postMessage origin check.
//
// An "envelope" below is the bridge's summary shape: {id, docRef, title, status, signers:[{id, name, email,
// status, viewedAt, signedAt, declinedAt}], createdAt, updatedAt, completedAt, files, delivery?}. Times are epoch ms.

export const FINAL = new Set(['completed', 'declined', 'voided', 'expired']);
export const isFinal = (e) => !!e && (e.final === true || FINAL.has(e.status));

// ---------- document references ----------
// A stable reference for "this document of this record", sent as X-Doc-Ref on create and used to find the
// envelopes of a row again. kind: template | safe | packet | consent. The doc id is left out when it is the record id.
export function docRef(kind, docId, recordId) {
  const rec = recordId ?? docId;
  return docId && docId !== rec ? `${kind}:${rec}:${docId}` : `${kind}:${rec}`;
}
export function parseDocRef(ref) {
  const [kind, recordId, docId] = String(ref || '').split(':');
  return kind && recordId ? { kind, recordId, docId: docId || recordId } : null;
}

// ---------- normalising ----------
const ms = (v) => { if (v == null || v === '') return null; if (typeof v === 'number') return v; const t = Date.parse(v); return Number.isNaN(t) ? null : t; };
// A browser-only record from data.signatures -> the same shape the server list returns.
export function fromLocalSignature(s) {
  return {
    id: s.envelopeId, docRef: docRef(s.kind, s.docId, s.recordId), title: s.title || s.docId || 'Document', status: s.status, final: FINAL.has(s.status),
    delivery: s.delivery || 'email', local: true,
    signers: (s.signers || []).map(x => ({ id: x.id, name: x.name, email: x.email, status: x.status === 'created' ? 'pending' : x.status, signedAt: ms(x.signedAt), viewedAt: null, declinedAt: null })),
    createdAt: ms(s.sentOn), updatedAt: ms(s.completedOn || s.declinedOn || s.voidedOn || s.sentOn) || 0, completedAt: ms(s.completedOn),
  };
}
// A server envelope -> the SignuDoc-shaped object that applySignuDoc() understands, so the company data
// (data.signatures, packet documents, the holder portal's snapshot) follows the server's status.
export function toSignuDoc(e) {
  const r = parseDocRef(e.docRef) || { kind: 'template', recordId: null, docId: '' };
  const iso = (t) => (t ? new Date(t).toISOString() : undefined);
  const out = {
    object: 'envelope', id: e.id, title: e.title, status: e.status === 'expired' ? 'sent' : e.status, expired: e.status === 'expired',
    sentAt: iso(e.createdAt), completedAt: iso(e.completedAt),
    metadata: { source: 'equity-ledger', kind: r.kind, docId: r.docId, recordId: r.recordId, ...(r.kind === 'packet' ? { packetId: r.recordId, doc: r.docId } : {}) },
    signers: (e.signers || []).map(s => ({ id: s.id, ref: s.ref, name: s.name, email: s.email, status: s.status, signedAt: iso(s.signedAt), declineReason: s.declineReason })),
  };
  if (e.status === 'declined') out.declinedAt = iso(e.updatedAt);
  if (e.status === 'voided') out.voidedAt = iso(e.updatedAt);
  return out;
}

// ---------- status pills ----------
// -> {status, label}. status is a .tag class (draft | sent | viewed | signed | declined | voided | expired).
export function pillState(e) {
  if (!e) return { status: 'draft', label: 'Not sent' };
  const n = (e.signers || []).length, done = (e.signers || []).filter(s => s.status === 'signed').length;
  switch (e.status) {
    case 'completed': return { status: 'signed', label: 'Signed' };
    case 'declined': return { status: 'declined', label: 'Declined' };
    case 'voided': return { status: 'voided', label: 'Voided' };
    case 'expired': return { status: 'expired', label: 'Expired' };
    case 'draft': return { status: 'draft', label: 'Draft' };
    default:
      if (done && n > 1) return { status: 'sent', label: `Signed ${done} of ${n}` };
      if ((e.signers || []).some(s => s.viewedAt || s.status === 'viewed')) return { status: 'viewed', label: 'Viewed' };
      return { status: 'sent', label: 'Out for signature' };
  }
}
const stamp = (e) => e.updatedAt || e.createdAt || 0;
// Newest envelope first.
export const sortNewest = (list) => [...list].sort((a, b) => stamp(b) - stamp(a));
// The envelope a row should show: the newest one. A voided or declined one is replaced by a newer send.
export const latestFor = (list) => sortNewest(list || [])[0] || null;
export const forDocRef = (envs, ref) => sortNewest(envs.filter(e => e.docRef === ref));

// An envelope that is out and waiting on someone.
export const isOpen = (e) => !!e && !isFinal(e) && e.status !== 'draft';
// May an uploaded file be sent for signature? The file never changes, so once everyone has signed there is nothing left to send.
export const canSendUpload = (e) => !isOpen(e) && e?.status !== 'completed';
// Board consent effective when its envelope completes. Display only: the ledger's own approval tally is unchanged.
export const consentEffective = (envs) => { const done = sortNewest(envs || []).find(e => e.status === 'completed'); return done ? { effective: true, on: done.completedAt || done.updatedAt, envelope: done } : { effective: false }; };

// ---------- live updates ----------
// Fold incoming envelopes into `map` (id -> envelope). An older copy never replaces a newer one, so a late
// answer cannot move a status backwards. Returns {changed: [{prev, next}]}.
export function mergeEnvelopes(map, incoming) {
  const changed = [];
  for (const e of incoming || []) {
    if (!e?.id) continue;
    const prev = map.get(e.id);
    if (prev && stamp(prev) > stamp(e)) continue;
    if (prev && JSON.stringify(prev) === JSON.stringify(e)) continue;
    map.set(e.id, e); changed.push({ prev, next: e });
  }
  return { changed };
}
// Short messages for the toast. Not used for the first load (prev is then "everything", not news).
export function announcements(changes) {
  const out = [];
  for (const { prev, next } of changes) {
    if (!next) continue;
    const t = next.title || 'a document';
    if (next.status === 'completed' && prev?.status !== 'completed') { out.push(`"${t}" is fully signed`); continue; }
    if (next.status === 'declined' && prev?.status !== 'declined') { const who = (next.signers || []).find(s => s.status === 'declined'); out.push(`${who?.name || 'A signer'} declined "${t}"`); continue; }
    const was = new Map((prev?.signers || []).map(s => [s.id, s.status]));
    for (const s of next.signers || []) if (s.status === 'signed' && was.get(s.id) !== 'signed') out.push(`${s.name || s.email || 'A signer'} signed "${t}"`);
  }
  return out;
}
// How long to wait before the next long-poll after `failures` errors in a row. Success: poll again at once
// (the server holds the request open). Then 2, 4, 8 ... capped at 60 seconds.
export const backoffMs = (failures) => failures > 0 ? Math.min(60000, 2000 * 2 ** (failures - 1)) : 0;
// A status code that will not get better by retrying: stop the loop instead of backing off.
export const isFatalStatus = (status) => status === 401 || status === 403 || status === 404 || status === 503;

// ---------- timeline ----------
// Events for the status drawer, oldest first: [{at, kind, text}].
export function timeline(e) {
  const ev = [];
  if (e.createdAt) ev.push({ at: e.createdAt, kind: 'sent', text: e.local ? 'Sent for signature' : 'Created and sent for signature' });
  for (const s of e.signers || []) {
    const who = s.name || s.email || 'Signer';
    if (s.viewedAt) ev.push({ at: s.viewedAt, kind: 'viewed', text: `${who} opened the document` });
    if (s.signedAt) ev.push({ at: s.signedAt, kind: 'signed', text: `${who} signed` });
    if (s.declinedAt) ev.push({ at: s.declinedAt, kind: 'declined', text: `${who} declined` });
  }
  if (e.status === 'completed' && e.completedAt) ev.push({ at: e.completedAt, kind: 'completed', text: 'Everyone has signed. The signed PDF and certificate are ready.' });
  if ((e.status === 'voided' || e.status === 'expired') && e.updatedAt) ev.push({ at: e.updatedAt, kind: e.status, text: e.status === 'voided' ? 'Voided' : 'Expired before everyone signed' });
  return ev.sort((a, b) => a.at - b.at);
}
export const signerLabel = (s) => s.status === 'signed' ? 'Signed' : s.status === 'declined' ? 'Declined' : s.viewedAt ? 'Viewed' : s.status === 'notified' ? 'Sent' : 'Waiting';

// ---------- which actions a row offers ----------
// -> ['status', 'embed', 'remind', 'void', 'download', 'certificate'] in menu order.
// `embedded` is whether the envelope was sent for signing on screen; `canWrite` is owner or admin (or browser mode).
export function availableActions(e, { canWrite = false, embedded = false } = {}) {
  if (!e) return [];
  const out = ['status'];
  const open = isOpen(e);
  if (open && canWrite && embedded && (e.signers || []).some(s => s.status === 'notified')) out.push('embed');
  if (open && canWrite && !embedded) out.push('remind');
  if (open && canWrite) out.push('void');
  if (e.status === 'completed') { out.push('download'); out.push('certificate'); }
  return out;
}
// Signers who can sign on screen right now.
export const embedSigners = (e) => (e.signers || []).filter(s => s.status === 'notified');

// ---------- postMessage from the signing frame ----------
// Accept a message only from the frame we created AND from the SignuDoc origin; anything else is ignored.
// Returns the message type ('signed' | 'declined' | 'error') or null.
export function frameMessage(event, { allowedOrigin, frameWindow }) {
  if (!event || !allowedOrigin || event.origin !== allowedOrigin) return null;
  if (frameWindow && event.source !== frameWindow) return null;
  const t = event.data?.type;
  if (typeof t !== 'string' || !t.startsWith('signudoc:')) return null;
  const kind = t.slice('signudoc:'.length);
  return ['signed', 'declined', 'error'].includes(kind) ? kind : null;
}
// The origin of an embed link must be the configured SignuDoc origin (when the bridge reports one).
export function embedOriginOk(url, configured) {
  try { const o = new URL(url); if (o.protocol !== 'https:' && o.protocol !== 'http:') return null; return !configured || o.origin === configured ? o.origin : null; } catch { return null; }
}

// ---------- the poll loop ----------
// One request at a time. `step(signal)` makes one long-poll request (and applies its answer); it throws on an
// error, with `.status` for an HTTP one. After an error the loop waits backoffMs(failures) and tries again; a
// fatal status (signed out, no access, not configured) ends it. stop() aborts the request in flight and ends it.
// shouldRun() is checked before every request (tab visible, signed in, company open).
export function createPollLoop({ step, shouldRun, sleep, onError = () => {}, onStop = () => {} }) {
  let ctl = null, running = false, failures = 0;
  async function run(my) {
    running = true;
    try {
      while (ctl === my && !my.signal.aborted && shouldRun()) {
        try { await step(my.signal); failures = 0; }
        catch (e) {
          if (my.signal.aborted) break;
          failures++; onError(e, failures);
          if (isFatalStatus(e?.status)) break;
          await sleep(backoffMs(failures), my.signal);
        }
      }
    } finally { if (ctl === my) ctl = null; running = false; onStop(); }
  }
  return {
    start() { if (ctl) return false; failures = 0; ctl = new AbortController(); run(ctl); return true; },
    stop() { if (ctl) { ctl.abort(); ctl = null; } },
    get active() { return !!ctl; },
    get failures() { return failures; },
  };
}
