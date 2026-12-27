// Accounts and company data. Two modes, picked once by initStore():
//  - server mode: GET /api/account/config answers -> accounts, sessions and companies live on the server
//    (see ACCOUNTS.md). Company data is cached in memory; saveData() schedules a debounced PUT with the version
//    it was based on (If-Match). A 409 means "changed elsewhere": the status bar offers reload or overwrite.
//  - local mode (pure static hosting, or no server): accounts and data in this browser (localStorage), as
//    before. Passwords are salted PBKDF2 hashes.
// The sync API main.js uses (currentUser, loadData, saveData, twoStepStatus) works in both modes; the
// server-mode extras are async and only called when serverMode() is true.
import { verifyTotp } from './totp.js';
import { checkSave } from './ledgerCheck.js';
import { rebase } from './rebase.js';
const USERS = 'el_users';
const SESSION = 'el_session';
const dataKey = (email) => 'el_data_' + email;
const SELECTED = 'el_company';

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

// ======================================================================================
// server mode
// ======================================================================================
const API = () => (globalThis.EQUITY_ACCOUNT_API || '/api/account');
const S = { mode: 'local', config: null, user: null, twoStep: { enabled: false, backupLeft: 0 }, companies: [], companyId: null, role: null,
  json: null, base: null, version: 0, dirty: false, inflight: null, timer: 0, retry: 0, creating: null, ticket: null, pendingEmail: null, historyImport: false,
  status: { state: 'idle', message: '' }, conflict: null };
const listeners = new Set();
function setStatus(state, message = '', extra = {}) { S.status = { state, message, ...extra }; for (const f of listeners) try { f(S.status); } catch { /* ignore */ } }
export const onStatus = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const syncStatus = () => S.status;
export const serverMode = () => S.mode === 'server';
export const signupConfig = () => S.config?.signup || null;
export const singleSignOn = () => S.config?.sso || null;
// AI document reading (see DOCUMENT-AI.md): only in server mode, only when the server has it set up, only for editors
export const aiExtractAvailable = () => serverMode() && !!S.config?.aiExtract && !!S.companyId && canWrite();
// -> { type, fields, dropped, model }. Sends the document's text (never the file) to this server, which withholds tax ID numbers before
// passing it to the AI service.
export const aiExtract = (text, type) => api('POST', `/companies/${encodeURIComponent(S.companyId)}/extract`, { text, type });

class ApiError extends Error { constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; Object.assign(this, extra || {}); } }
async function api(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(API() + path, { method, credentials: 'same-origin', headers: { ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}), ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  } catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection.'); }
  let out = {}; try { out = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, out?.error?.code || 'error', out?.error?.message || `Request failed (${res.status})`, { server: out?.error || {} });
  return out;
}

// Call once before the first render. Falls back to local mode when there is no account API.
export async function initStore() {
  try {
    const res = await fetch(API() + '/config', { credentials: 'same-origin' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return (S.mode = 'local');
    const cfg = await res.json();
    if (!cfg?.server) return (S.mode = 'local');
    S.mode = 'server'; S.config = cfg;
  } catch { return (S.mode = 'local'); }
  try { await afterSignIn(); } catch (e) { if (e.status !== 401) setStatus('offline', e.message); S.user = null; }
  window.addEventListener('beforeunload', (ev) => { if (S.dirty || S.inflight || S.creating) { flush(); ev.preventDefault(); ev.returnValue = ''; } });
  window.addEventListener('online', () => { if (S.dirty) flush(); });
  return S.mode;
}
async function refreshMe() { const me = await api('GET', '/me'); S.user = me.user; S.twoStep = me.twoStep; }
async function afterSignIn() {
  await refreshMe();
  await refreshCompanies();
  const want = localStorage.getItem(SELECTED + ':' + S.user.id);
  const pick = S.companies.find(c => c.id === want) || S.companies[0];
  if (pick) await selectCompany(pick.id); else clearCompany();
}
function clearCompany() { S.companyId = null; S.role = null; S.json = null; S.base = null; S.version = 0; S.dirty = false; S.conflict = null; S.historyImport = false; globalThis.EQUITY_COMPANY_ID = undefined; }
export async function refreshCompanies() { S.companies = (await api('GET', '/companies')).companies; return S.companies; }
export const companies = () => S.companies;
export const currentCompany = () => S.companies.find(c => c.id === S.companyId) || null;
export const currentRole = () => S.role;
// No company open yet counts as writable: the first save creates one (onboarding).
export const canWrite = () => !serverMode() || !S.companyId || S.role === 'owner' || S.role === 'admin';

/**
 * @param {string} id
 * @param {{ discard?: boolean }} [how] discard: the person agreed to lose what is not saved
 */
export async function selectCompany(id, how) {
  await saveBeforeLeaving(how);
  // a custom role never receives the company record, only the view the server builds for it (accessPages.js)
  const limited = S.companies.find(c => c.id === id)?.role === 'custom';
  const r = limited ? { role: 'custom', version: 0, data: null }
    : await api('GET', `/companies/${encodeURIComponent(id)}/data`);
  S.companyId = id; S.role = r.role; S.version = r.version; S.json = r.data == null ? null : JSON.stringify(r.data); S.dirty = false; S.conflict = null;
  S.base = S.json; S.historyImport = false;
  globalThis.EQUITY_COMPANY_ID = id; // the holder portal admin uses the session for this company
  try { localStorage.setItem(SELECTED + ':' + S.user.id, id); } catch { /* private mode */ }
  if (limited) setStatus('idle');
  else setStatus('saved', r.role === 'viewer' ? 'View only' : 'All changes saved');
  return r;
}
export async function reloadCompany() { S.dirty = false; S.conflict = null; return S.companyId ? selectCompany(S.companyId) : null; }

/**
 * @param {string} name
 * @param {object | null} [data]
 * @param {{ discard?: boolean }} [how]
 */
export async function createCompany(name, data = null, how = {}) {
  await saveBeforeLeaving(how); // asked before anything is made on the server
  const r = await api('POST', '/companies', { name, data });
  await refreshCompanies();
  await selectCompany(r.company.id, how);
  return r.company;
}
export async function renameCompany(id, name) { await api('PATCH', `/companies/${encodeURIComponent(id)}`, { name }); await refreshCompanies(); }
export async function deleteCompany(id) {
  await api('DELETE', `/companies/${encodeURIComponent(id)}`);
  if (id === S.companyId) clearCompany();
  await refreshCompanies();
  if (!S.companyId && S.companies[0]) await selectCompany(S.companies[0].id);
}
/** A call under one company, for features whose routes need nothing else from here (accessPages.js). */
export const companyRequest = (method, id, path, body, headers = {}) => (
  api(method, `/companies/${encodeURIComponent(id)}${path}`, body, headers)
);
export const accountUrl = (path) => API() + path;
export const membersOf = (id) => api('GET', `/companies/${encodeURIComponent(id)}/members`);
export const inviteMember = (id, email, role) => api('POST', `/companies/${encodeURIComponent(id)}/invites`, { email, role });
export const revokeInvite = (id, inviteId) => api('DELETE', `/companies/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}`);
export const changeRole = (id, userId, role) => api('PATCH', `/companies/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { role });
export async function removeMember(id, userId, how = {}) {
  if (userId === S.user.id && id === S.companyId) await saveBeforeLeaving(how);
  await api('DELETE', `/companies/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`);
  if (userId === S.user.id) { if (id === S.companyId) clearCompany(); await refreshCompanies(); if (!S.companyId && S.companies[0]) await selectCompany(S.companies[0].id); }
}
export const versionsOf = (id) => api('GET', `/companies/${encodeURIComponent(id)}/versions`);
export async function restoreVersion(id, version, how) { await saveBeforeLeaving(how); await api('POST', `/companies/${encodeURIComponent(id)}/versions/${version}/restore`, {}); if (id === S.companyId) await reloadCompany(); }
// AI assistant access (MCP): personal access tokens, and imports an assistant staged for review (see MCP.md)
const co = (id) => `/companies/${encodeURIComponent(id)}`;
export const mcpTokens = (id) => api('GET', `${co(id)}/mcp-tokens`);
export const createMcpToken = (id, body) => api('POST', `${co(id)}/mcp-tokens`, body);
export const revokeMcpToken = (id, tokenId) => api('DELETE', `${co(id)}/mcp-tokens/${encodeURIComponent(tokenId)}`);
export const pendingImports = (id) => api('GET', `${co(id)}/imports`);
export const pendingImport = (id, importId) => api('GET', `${co(id)}/imports/${encodeURIComponent(importId)}`);
export const acceptPendingImport = (id, importId, body = {}) => api('POST', `${co(id)}/imports/${encodeURIComponent(importId)}/accept`, body);
export const discardPendingImport = (id, importId) => api('DELETE', `${co(id)}/imports/${encodeURIComponent(importId)}`);
// Uploaded documents (Documents > Import a document), encrypted per company on the server. The file goes up raw, the record as JSON.
export const docList = (id) => api('GET', `${co(id)}/documents`);
export const docGet = (id, docId) => api('GET', `${co(id)}/documents/${encodeURIComponent(docId)}`);
export const docPutRecord = (id, docId, record) => api('PUT', `${co(id)}/documents/${encodeURIComponent(docId)}`, { record });
export const docDelete = (id, docId) => api('DELETE', `${co(id)}/documents/${encodeURIComponent(docId)}`);
export async function docPutFile(id, docId, bytes) {
  let res;
  try { res = await fetch(API() + `${co(id)}/documents/${encodeURIComponent(docId)}/file`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: bytes }); }
  catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection.'); }
  let out = {}; try { out = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, out?.error?.code || 'error', out?.error?.message || `Upload failed (${res.status})`);
  return out;
}
export async function docFile(id, docId) {
  let res;
  try { res = await fetch(API() + `${co(id)}/documents/${encodeURIComponent(docId)}/file`, { credentials: 'same-origin' }); } catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection.'); }
  if (!res.ok) throw new ApiError(res.status, 'error', `Download failed (${res.status})`);
  return { blob: await res.blob(), filename: (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'document' };
}
// Signed envelopes imported from another SignuDoc instance (SIGNED-IMPORT.md). Files go up raw; the pull calls carry the other
// instance's API key in the request body for that call only, and the server never keeps it.
const sgi = (id, p = '') => `${co(id)}/signed-imports${p}`;
export const sgiList = (id) => api('GET', sgi(id));
export const sgiGet = (id, sid) => api('GET', sgi(id, '/' + encodeURIComponent(sid)));
export const sgiBegin = (id) => api('POST', sgi(id, '/begin'), {});
export const sgiStage = (id, sid, claims) => api('POST', sgi(id, `/${encodeURIComponent(sid)}/stage`), claims);
export const sgiBatch = (id, ids) => api('POST', sgi(id, '/batch'), { ids });
export const sgiPull = (id, body) => api('POST', sgi(id, '/pull'), body);
export async function sgiPutFile(id, sid, kind, bytes) {
  let res;
  try { res = await fetch(API() + sgi(id, `/${encodeURIComponent(sid)}/file/${kind}`), { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: bytes }); }
  catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection.'); }
  let out = {}; try { out = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, out?.error?.code || 'error', out?.error?.message || `Upload failed (${res.status})`);
  return out;
}
export async function sgiFile(id, sid, kind) {
  let res;
  try { res = await fetch(API() + sgi(id, `/${encodeURIComponent(sid)}/file/${kind}`), { credentials: 'same-origin' }); } catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection.'); }
  if (!res.ok) throw new ApiError(res.status, 'error', `Download failed (${res.status})`);
  return { blob: await res.blob(), filename: (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || (kind === 'signed' ? 'signed.pdf' : 'certificate.pdf') };
}
// one PDF from the other instance, through this server
export async function sgiPullFile(id, body) {
  let res;
  try { res = await fetch(API() + sgi(id, '/pull'), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection.'); }
  if (!res.ok) { let out = {}; try { out = await res.json(); } catch { /* empty */ } throw new ApiError(res.status, out?.error?.code || 'error', out?.error?.message || `Download failed (${res.status})`); }
  return new Uint8Array(await res.arrayBuffer());
}
// Formation provider import: stage the minimised record plus documents already stored as 'pending' (FORMATION-IMPORT.md)
export const formationStage = (id, body) => api('POST', `${co(id)}/formation-imports/stage`, body);
// Share links for document packages (owners and admins; server mode). The zip goes up raw after the link is created.
export const pkgShareList = (id, packageId = '') => api('GET', `${co(id)}/package-shares${packageId ? '?packageId=' + encodeURIComponent(packageId) : ''}`);
export const pkgShareCreate = (id, body) => api('POST', `${co(id)}/package-shares`, body);
export const pkgShareRevoke = (id, shareId) => api('POST', `${co(id)}/package-shares/${encodeURIComponent(shareId)}/revoke`, {});
export const pkgShareLog = (id, shareId) => api('GET', `${co(id)}/package-shares/${encodeURIComponent(shareId)}/log`);
export async function pkgShareFile(id, shareId, bytes) {
  let res;
  try { res = await fetch(API() + `${co(id)}/package-shares/${encodeURIComponent(shareId)}/file`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: bytes }); }
  catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection.'); }
  let out = {}; try { out = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, out?.error?.code || 'error', out?.error?.message || `Upload failed (${res.status})`);
  return out;
}
export const inspectInvite = (token) => api('POST', '/invites/inspect', { token });
export async function acceptInvite(token, how = {}) {
  await saveBeforeLeaving(how); // asked before the invitation is used up
  const r = await api('POST', '/invites/accept', { token });
  await refreshCompanies();
  await selectCompany(r.company.id, how);
  return r.company;
}
export const listSessions = () => api('GET', '/sessions');
export const revokeSession = (id) => api('POST', `/sessions/${encodeURIComponent(id)}/revoke`, {});
export const changePassword = (current, password) => api('POST', '/password', { current, password });
export async function startTwoStepSetup() { return api('POST', '/2fa/start', {}); }

// "Import from this browser": company data saved in localStorage by the browser-only version.
export function localDataFor(email) { try { const raw = localStorage.getItem(dataKey(String(email).toLowerCase())); return raw ? JSON.parse(raw) : null; } catch { return null; } }
export function clearLocalData(email) { localStorage.removeItem(dataKey(String(email).toLowerCase())); }

// ---- debounced save with version check ----
const DEBOUNCE = 800;
function schedule(ms = DEBOUNCE) { clearTimeout(S.timer); S.timer = setTimeout(() => flush(), ms); }
export async function flush({ force = false } = {}) {
  clearTimeout(S.timer);
  if (S.inflight) { await S.inflight.catch(() => {}); if (!S.dirty) return; }
  if (S.creating) await S.creating.catch(() => {});
  if (!S.dirty || !S.companyId || (S.conflict && !force)) return;
  const sent = S.json, base = force && S.conflict ? S.conflict.version : S.version, id = S.companyId, history = S.historyImport;
  // the server's own check, run here first so a refused change is explained without a round trip
  const problems = checkSave(parse(S.base), parse(sent));
  if (problems.length) return refuse(problems);
  setStatus('saving', 'Saving…');
  S.inflight = (async () => {
    try {
      const r = await api('PUT', `/companies/${encodeURIComponent(id)}/data`, { data: sent == null ? null : JSON.parse(sent), ...(history ? { importHistory: true } : {}) }, { 'if-match': `"${base}"` });
      if (id !== S.companyId) return;
      S.version = r.version; S.base = sent; S.conflict = null; S.retry = 0;
      if (history) S.historyImport = false; // asked for once: later saves are ordinary ones
      if (S.json === sent) { S.dirty = false; setStatus('saved', 'All changes saved'); } else schedule(200);
    } catch (e) {
      if (id !== S.companyId) return;
      if (e.status === 409) { S.conflict = { version: e.server?.version }; setStatus('conflict', 'This company was changed elsewhere (another tab, device or person). Reload to see the latest, or keep your version.'); }
      else if (e.status === 422) { refuse(e.server?.problems || [{ message: e.message }]); }
      else if (e.status === 403) { await turnedAway(id, e.message); }
      else if (e.status === 401) { setStatus('error', 'You were signed out. Sign in again; unsaved changes in this tab will be lost.'); }
      else { S.retry = Math.min(S.retry + 1, 6); setStatus('offline', `Not saved: ${e.message} Retrying…`); schedule(2000 * 2 ** S.retry); }
    } finally { S.inflight = null; }
  })();
  return S.inflight;
}
const parse = (json) => (json == null ? null : JSON.parse(json));
// Refused changes stay on screen and unsaved; nothing is retried until the person changes something.
function refuse(problems) {
  const first = problems.slice(0, 3).map((p) => p.message).join(' ');
  const more = problems.length > 3 ? ` (${problems.length - 3} more)` : '';
  setStatus('refused', `Not saved. ${first}${more}`, { problems });
}
// The server will not take this person's changes. When their role no longer lets them write, what is stored is put
// back, so that nothing stays on screen looking recorded. Otherwise the change is kept, and marked as not saved.
async function turnedAway(id, message) {
  const stored = await api('GET', `/companies/${encodeURIComponent(id)}/data`)
    .catch((e) => (e.status === 403 || e.status === 404 ? { role: 'viewer' } : null));
  if (id !== S.companyId) return;
  if (!stored || stored.role === 'owner' || stored.role === 'admin') {
    setStatus('error', `Not saved: ${message}`);
    return;
  }
  if (stored.version !== undefined) {
    S.version = stored.version;
    S.base = stored.data == null ? null : JSON.stringify(stored.data);
  }
  S.role = stored.role;
  S.json = S.base;
  S.dirty = false;
  setStatus('readonly', message, { restored: true });
}
// Opening another company, signing out and the like never drop changes that are not saved (offline, changed elsewhere,
// refused) unless the person has said to.
async function saveBeforeLeaving({ discard = false } = {}) {
  if (discard) return;
  // a change made while an earlier one was on its way is sent too
  for (let tries = 0; S.dirty && tries < 3; tries += 1) await flush();
  if (S.dirty) throw Object.assign(new Error(S.status.message || 'Your changes are not saved.'), { code: 'unsaved' });
}
/**
 * Put my unsaved changes on top of the version saved elsewhere, then save the result.
 * @returns {Promise<void>}
 */
export async function keepMine() {
  if (!S.conflict) return flush();
  const id = S.companyId;
  const r = await api('GET', `/companies/${encodeURIComponent(id)}/data`);
  if (id !== S.companyId) return undefined;
  const merged = rebase(parse(S.base), parse(S.json), r.data);
  S.base = r.data == null ? null : JSON.stringify(r.data);
  S.json = merged == null ? null : JSON.stringify(merged);
  S.version = r.version; S.conflict = null; S.dirty = true;
  return flush();
}

// ======================================================================================
// local mode (browser only)
// ======================================================================================
async function hashPassword(password, saltHex) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, key, 256);
  return { salt: hex(salt), hash: hex(bits) };
}

const users = () => JSON.parse(localStorage.getItem(USERS) || '{}');

/**
 * On a server that sends email the first call answers { needsCode, ticket }: the same call again, with the code from
 * the email and that ticket, makes the account.
 * @param {{ name: string, email: string, password: string, setupToken?: string, code?: string, codeTicket?: string }} account
 */
export async function signUp({ name, email, password, setupToken, code, codeTicket }) {
  if (serverMode()) {
    const inviteToken = sessionStorage.getItem('el_invite') || undefined;
    const r = await api('POST', '/signup', { name, email, password, setupToken: setupToken || undefined, inviteToken, code, codeTicket });
    if (r.needsCode) return r;
    await afterSignIn();
    return r.user.email;
  }
  email = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.');
  if (password.length < 8) throw new Error('Use at least 8 characters for the password.');
  const all = users();
  if (all[email]) throw new Error('An account with this email already exists. Sign in instead.');
  all[email] = { name: name.trim() || email, ...(await hashPassword(password)), created: new Date().toISOString(), failed: 0, lockedUntil: 0 };
  localStorage.setItem(USERS, JSON.stringify(all));
  sessionStorage.setItem(SESSION, email);
  return email;
}

export async function signIn({ email, password }) {
  if (serverMode()) {
    const r = await api('POST', '/login', { email, password });
    if (r.needsCode) { S.ticket = r.ticket; S.pendingEmail = String(email).trim().toLowerCase(); pending = S.pendingEmail; return { needsCode: true, email: S.pendingEmail }; }
    await afterSignIn();
    return { email: r.user.email };
  }
  email = email.trim().toLowerCase();
  const all = users();
  const u = all[email];
  if (u && u.lockedUntil > Date.now()) throw new Error('Too many attempts. Try again in a minute.');
  const ok = u && (await hashPassword(password, u.salt)).hash === u.hash;
  if (!ok) {
    if (u) { u.failed = (u.failed || 0) + 1; if (u.failed >= 5) { u.lockedUntil = Date.now() + 60000; u.failed = 0; } localStorage.setItem(USERS, JSON.stringify(all)); }
    throw new Error('Email or password is incorrect.');
  }
  u.failed = 0;
  localStorage.setItem(USERS, JSON.stringify(all));
  // second step: a code from an authenticator app, unless this device is trusted
  if (u.totpSecret && !deviceTrusted(email)) { pending = email; return { needsCode: true, email }; }
  finishSignIn(email);
  return { email };
}

let pending = null;
const TRUST = 'el_trusted_';
function deviceTrusted(email) { const t = +localStorage.getItem(TRUST + email) || 0; return t > Date.now(); }
function finishSignIn(email) {
  const all = users(); all[email].lastLogin = new Date().toISOString();
  localStorage.setItem(USERS, JSON.stringify(all));
  sessionStorage.setItem(SESSION, email);
}
export function pendingEmail() { return pending; }
// single sign-on came back and two-step sign-in is on: ask for the code as after a password
export function resumeSecondStep(ticket) { S.ticket = ticket; pending = 'your account'; }
export function cancelPending() { pending = null; S.ticket = null; S.pendingEmail = null; }

export async function verifySecondStep(code, { trust = false, recovery = false } = {}) {
  if (serverMode()) {
    if (!S.ticket) throw new Error('Start again from the sign-in page.');
    const r = await api('POST', '/login/verify', { ticket: S.ticket, code });
    S.ticket = null; pending = null;
    await afterSignIn();
    return r.user.email;
  }
  if (!pending) throw new Error('Start again from the sign-in page.');
  const email = pending; const all = users(); const u = all[email];
  if (u.lockedUntil > Date.now()) throw new Error('Too many attempts. Try again in a minute.');
  let ok = false;
  if (recovery) {
    const h = (await hashPassword(code.trim().toUpperCase(), u.salt)).hash;
    const i = (u.recoveryHashes || []).indexOf(h);
    if (i >= 0) { u.recoveryHashes.splice(i, 1); ok = true; }
  } else ok = await verifyTotp(u.totpSecret, code);
  if (!ok) {
    u.failed = (u.failed || 0) + 1; if (u.failed >= 5) { u.lockedUntil = Date.now() + 60000; u.failed = 0; }
    localStorage.setItem(USERS, JSON.stringify(all));
    throw new Error(recovery ? 'That backup code is not valid or was already used.' : 'That code is not right. Check your authenticator app and try again.');
  }
  u.failed = 0; localStorage.setItem(USERS, JSON.stringify(all));
  if (trust) localStorage.setItem(TRUST + email, String(Date.now() + 30 * 24 * 3600 * 1000));
  pending = null;
  finishSignIn(email);
  return email;
}

// Turning two-step sign-in on: the code proves the person's app has the secret. In server mode the secret
// comes from startTwoStepSetup() (the server keeps it), so `secret` is ignored.
export async function enableTwoStep(email, secret, code) {
  if (serverMode()) { const r = await api('POST', '/2fa/enable', { code }); await refreshMe(); return r.backupCodes; }
  if (!(await verifyTotp(secret, code))) throw new Error('That code does not match. Make sure the key was entered correctly and try the newest code.');
  const all = users(); const u = all[email];
  const codes = Array.from({ length: 8 }, () => [...crypto.getRandomValues(new Uint8Array(5))].map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join(''));
  u.totpSecret = secret;
  u.recoveryHashes = await Promise.all(codes.map(async c => (await hashPassword(c, u.salt)).hash));
  localStorage.setItem(USERS, JSON.stringify(all));
  return codes;
}
// Server mode needs the account password; returns a promise there.
export function disableTwoStep(email, password) {
  if (serverMode()) return api('POST', '/2fa/disable', { password }).then(refreshMe);
  const all = users(); delete all[email].totpSecret; delete all[email].recoveryHashes;
  localStorage.setItem(USERS, JSON.stringify(all)); localStorage.removeItem(TRUST + email);
}
export function twoStepStatus(email) {
  if (serverMode()) return { ...S.twoStep, trustedUntil: null };
  const u = users()[email] || {};
  return { enabled: !!u.totpSecret, backupLeft: (u.recoveryHashes || []).length, trustedUntil: deviceTrusted(email) ? new Date(+localStorage.getItem(TRUST + email)).toISOString().slice(0, 10) : null };
}
export function forgetDevice(email) { localStorage.removeItem(TRUST + email); }

/** @param {{ discard?: boolean }} [how] */
export async function signOut(how) {
  if (serverMode()) {
    if (S.creating) await S.creating;
    await saveBeforeLeaving(how);
    try { await api('POST', '/logout', {}); } catch { /* the cookie is cleared server-side when reachable */ }
    S.user = null; S.companies = []; clearCompany(); setStatus('idle');
    return;
  }
  sessionStorage.removeItem(SESSION);
}
export function currentUser() {
  if (serverMode()) return S.user ? { email: S.user.email, name: S.user.name, id: S.user.id } : null;
  const email = sessionStorage.getItem(SESSION);
  if (!email) return null;
  const u = users()[email];
  return u ? { email, name: u.name } : null;
}

// Sync in both modes. Server mode: the selected company's cached data (a fresh copy each call, like localStorage).
export function loadData(email) {
  if (serverMode()) return S.json == null ? null : JSON.parse(S.json);
  const raw = localStorage.getItem(dataKey(email));
  return raw ? JSON.parse(raw) : null;
}
/**
 * @param {string} email
 * @param {object | null} data
 * @param {{ historyImport?: boolean }} [how] historyImport: a company file loaded over an empty ledger
 */
export function saveData(email, data, how = {}) {
  if (serverMode()) {
    if (!canWrite()) { setStatus('readonly', 'View only: changes are not saved.'); return; }
    S.json = data == null ? null : JSON.stringify(data); S.dirty = true;
    if (how.historyImport) S.historyImport = true;
    if (!S.companyId && !S.creating && data) {
      // first save with no company yet (onboarding): create one holding this data
      S.dirty = false;
      S.creating = createCompany(data.company?.name || 'My company', data).then(() => setStatus('saved', 'All changes saved'))
        .catch(e => { S.dirty = true; setStatus('offline', 'Could not create the company: ' + e.message); })
        .finally(() => { S.creating = null; });
      return;
    }
    if (!S.conflict) { setStatus('pending', 'Unsaved changes'); schedule(); }
    return;
  }
  localStorage.setItem(dataKey(email), JSON.stringify(data));
}
// Server mode: clearing is its own owner-only, audited operation, never a normal save. Returns a promise there.
export function clearData(email) {
  if (serverMode()) return clearOnServer();
  localStorage.removeItem(dataKey(email));
}
async function clearOnServer() {
  if (!S.companyId) return;
  clearTimeout(S.timer);
  if (S.inflight) await S.inflight.catch(() => {});
  const r = await api('POST', `/companies/${encodeURIComponent(S.companyId)}/clear`, { ifMatch: S.version });
  S.json = null; S.base = null; S.version = r.version; S.dirty = false; S.conflict = null; S.historyImport = false;
  setStatus('saved', 'All changes saved');
}
