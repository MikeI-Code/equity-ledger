// Live signing status for the admin app in server mode: the company's envelopes, loaded from the list route and
// kept current by a long-poll loop on /api/sign/events. Browser-only mode never starts it (data.signatures and the
// manual Refresh are used instead). The loop runs one request at a time, backs off on errors, stops when the tab is
// hidden or the user signs out, and restarts when the tab is visible again.
import * as store from './store.js';
import { mergeEnvelopes, announcements, createPollLoop } from './signhelp.js';

const API = '/api/sign';
const S = { companyId: null, envs: new Map(), cursor: null, loaded: false, error: '', config: null, configFor: null, listeners: new Set(), resync: false };

async function get(path, signal) {
  const res = await fetch(API + path, { signal, credentials: 'same-origin' });
  if (!res.ok) {
    let e = {}; try { e = await res.json(); } catch { /* not json */ }
    throw Object.assign(new Error(e?.error?.message || `Signing request failed (${res.status})`), { status: res.status, code: e?.error?.code });
  }
  return res.json();
}

// ---------- config ----------
// {configured, signudocOrigin, appOrigin, server}. Cached; null when the bridge is not deployed.
export async function signConfig() {
  if (S.config) return S.config;
  try { S.config = await get('/config'); } catch { S.config = { configured: false, server: false }; }
  return S.config;
}
export const cachedConfig = () => S.config;

// ---------- state ----------
export const envelopes = () => [...S.envs.values()];
export const syncInfo = () => ({ loaded: S.loaded, error: S.error, running: loop.active, configured: !!S.config?.configured });
export const onSignChange = (fn) => { S.listeners.add(fn); return () => S.listeners.delete(fn); };
const emit = (info) => S.listeners.forEach(fn => { try { fn(info); } catch (e) { console.error('[signing]', e); } });
const enc = encodeURIComponent;

function reset(companyId) { S.companyId = companyId; S.envs = new Map(); S.cursor = null; S.loaded = false; S.error = ''; S.resync = false; }

// One full read of the company's envelopes. Runs on load, on a company switch, when the tab becomes visible again
// and after a send. The cursor is taken first so a change between the two calls is not missed.
export async function refresh(signal) {
  const cid = S.companyId; if (!cid) return;
  const first = await get(`/events?companyId=${enc(cid)}`, signal);
  const list = await get(`/companies/${enc(cid)}/envelopes`, signal);
  if (cid !== S.companyId) return;
  const { changed } = mergeEnvelopes(S.envs, list.envelopes);
  if (S.cursor == null) S.cursor = first.cursor;
  const wasLoaded = S.loaded; S.loaded = true; S.error = '';
  // After the first load a change found here is news (a refresh after sending, or after the tab was hidden).
  if (changed.length || !wasLoaded) emit({ changed, messages: wasLoaded ? announcements(changed) : [], initial: !wasLoaded });
}

async function step(signal) {
  if (!S.loaded || S.resync) { await refresh(signal); S.resync = false; return; }
  const r = await get(`/events?companyId=${enc(S.companyId)}&since=${enc(S.cursor)}&wait=25`, signal);
  S.cursor = r.cursor ?? S.cursor; S.error = '';
  if (r.envelopes?.length) {
    const { changed } = mergeEnvelopes(S.envs, r.envelopes);
    if (changed.length) emit({ changed, messages: announcements(changed), initial: false });
  }
}

const wantRun = () => store.serverMode() && !!store.currentUser() && !!store.currentCompany() && store.currentCompany().id === S.companyId
  && document.visibilityState === 'visible' && !!S.config?.configured;

const sleep = (ms, signal) => new Promise((resolve) => { const t = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true }); });
const loop = createPollLoop({
  step, shouldRun: wantRun, sleep,
  onError: (e) => { S.error = e.message || 'Could not reach the signing service.'; if (e.status !== 401) console.warn('[signing] live status:', e.message); emit({ changed: [], messages: [], error: S.error }); },
});

// Start (or move to another company) when the admin app renders in server mode. Cheap to call on every render.
export async function ensureSync() {
  if (!store.serverMode() || !store.currentUser()) { stopSync(); return; }
  const c = store.currentCompany();
  if (!c) { stopSync(); return; }
  if (c.id !== S.companyId) { loop.stop(); reset(c.id); }
  if (!(await signConfig()).configured) return;
  if (document.visibilityState === 'visible') loop.start();
}
export function stopSync() { loop.stop(); if (S.companyId) reset(null); }
// Read the list now (after sending, voiding...), outside the loop.
export const requestRefresh = () => refresh().catch(() => {});
// Reads the statuses again and throws when they cannot be known, for work that must not take a signed document for an
// unsigned one. A failed /config is cached without an origin, so it is asked again here.
export async function confirmStatuses() {
  try {
    if (!S.config || !('signudocOrigin' in S.config)) S.config = await get('/config');
    if (!S.config.configured) return;
    await refresh();
    if (S.loaded) return;
  } catch (e) { console.warn('[signing] statuses:', e.message); }
  throw new Error('Nothing was downloaded, because the signature statuses could not be checked. Try again in a moment.');
}
export const syncPause = () => loop.stop();

// The tab was hidden: stop (the request in flight is aborted). Visible again: refresh and resume.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') loop.stop();
  else if (S.companyId) { S.resync = true; loop.start(); } // a full read on return catches anything missed while hidden
});

// Show a change at once (a void just answered by SignuDoc) before the webhook and the next poll confirm it.
export function patchEnvelope(id, over) {
  const prev = S.envs.get(id); if (!prev) return;
  const { changed } = mergeEnvelopes(S.envs, [{ ...prev, ...over, updatedAt: Math.max(Date.now(), (prev.updatedAt || 0) + 1) }]);
  if (changed.length) emit({ changed, messages: [], initial: false });
}
