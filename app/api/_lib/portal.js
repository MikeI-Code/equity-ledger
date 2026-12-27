// HTTP layer for the holder portal: handlePortal(Request, env) -> Response, shared by the Vercel
// function (api/portal/[...path].js) and the local server (server/dev-bridge.mjs). Logic is in ./portal/service.js.
//
// Admin routes accept either `Authorization: Bearer PORTAL_ADMIN_TOKEN` (acts on the default company:
// PORTAL_DEFAULT_COMPANY_ID or the oldest company) or a signed-in account session (cookie account_session)
// whose role is owner/admin for the company named in the `X-Company-Id` header (acts on that company only).
// Env: PORTAL_ADMIN_TOKEN (for the token path), DATABASE_URL (Postgres; otherwise a local JSON
// file), PORTAL_DATA_FILE, PORTAL_URL / APP_ORIGIN (links and allowed origins), PORTAL_DEV_COOKIES=1
// (drop "Secure" for plain-http development off localhost), plus SIGNUDOC_* for "Sign here" (see bridge.js).
import { sharedNotifier } from './notify.js';
import { createStore } from './portal/store.js';
import { safeEqual } from './portal/crypto.js';
import * as svc from './portal/service.js';
import { PortalError } from './portal/service.js';
import * as rooms from './portal/rooms.js';
import * as codes from './portal/emailCodes.js';
import { emailConfig, sendEmail } from './email.js';
import { portalEmbedLink, portalSignedFile } from './bridge.js';
import { createSigningStore, signingServerMode } from './signing/store.js';
import { createAccountStore } from './accounts/store.js';
import { portalAdminFor } from './accounts/service.js';
import { loadKeys } from './accounts/datakey.js';
import * as up from './portal/uploads.js';
import { cookieValue, trimSlashes, attachment } from './cookies.js';
import { readCapped, readText } from './requestBody.js';
import * as tenders from './portal/tenders.js';
import { actor } from './portal/requests.js';
import { adminOfferRoute, answerForHolder, offersForHolder } from './portal/offerRoutes.js';
import {
  adminRequestRoute, decideTracked, exerciseForHolder, holderRequestRoute, refreshRequests,
} from './portal/requestRoutes.js';
import { delivers, emitEvent } from './events.js';
import { withCapTableLevel } from './portal/capTableView.js';
import { beneficiaryRoute, forgetLevel, holderAdminRoute } from './portal/holderRoutes.js';
import { holderNotices, saveHolderChoices, companySettings } from './notices/holder.js';
import { withCompanyLock } from './companyLock.js';
import { holderIdentity } from './portal/identity.js';
import { onePersonRows, removeAccess } from './portal/mergedAccess.js';

const COOKIE = 'portal_session';
const JSON_H = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { ...JSON_H, ...headers } });
const err = (status, code, message, headers) => json(status, { error: { code, message } }, headers);
const ID = /^[A-Za-z0-9_-]{1,80}$/;

const origins = (env) => [env.PORTAL_URL, ...String(env.APP_ORIGIN || '').split(',')].map(s => String(s || '').trim().replace(/\/+$/, '')).filter(Boolean);

// ---- small in-memory limiter (best effort per server instance; the account lockout is the real control) ----
const hits = new Map();
// countRefused: false for a limit a stranger could use against someone: asking again and again must not extend it.
export function limited(key, max, windowMs, now = Date.now(), { countRefused = true } = {}) {
  const h = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (!countRefused && h.length >= max) return true;
  h.push(now); hits.set(key, h);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < windowMs)) hits.delete(k);
  return h.length > max;
}
export const _resetLimiter = () => hits.clear();
const clientIp = (req) => (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'local';

// ---- cookies and sessions ----
export function readCookie(req, name = COOKIE) {
  return cookieValue(req, name);
}
export function sessionCookie(value, env, maxAgeSec) {
  const secure = env.PORTAL_DEV_COOKIES === '1' ? '' : '; Secure';
  return `${COOKIE}=${value}; HttpOnly${secure}; SameSite=Lax; Path=/api/portal; Max-Age=${maxAgeSec}`;
}
const setSession = (s, env) => ({ 'set-cookie': sessionCookie(s.sessionId, env, Math.floor((s.expiresAt - Date.now()) / 1000)) });

// State-changing calls must come from our own pages (Origin matches this host or a configured origin).
function originOk(req, env) {
  const o = req.headers.get('origin');
  if (!o) return req.headers.get('sec-fetch-site') !== 'cross-site';
  const url = new URL(req.url);
  const self = (req.headers.get('x-forwarded-proto') || url.protocol.replace(':', '')) + '://' + (req.headers.get('host') || url.host);
  return [self, ...origins(env)].some(a => a.toLowerCase() === trimSlashes(o).toLowerCase());
}
async function body(req) {
  if (req.method === 'GET') return {};
  if (!(req.headers.get('content-type') || '').startsWith('application/json')) throw new PortalError(415, 'unsupported_media_type', 'Send JSON.');
  const text = await readText(req);
  try { return text ? JSON.parse(text) : {}; } catch { throw new PortalError(400, 'invalid_request', 'Invalid JSON.'); }
}

// -> scope {companyId, defaultCompanyId} for the admin routes, or null.
async function adminScope(req, env, accountsGiven, now) {
  let accounts = accountsGiven;
  const getAccounts = async () => (accounts ||= await createAccountStore(env));
  const defaultCompanyId = async () => env.PORTAL_DEFAULT_COMPANY_ID || (await (await getAccounts()).firstCompanyId().catch(() => null)) || '';
  if (/^Bearer /i.test(req.headers.get('authorization') || '')) {
    if (!adminOk(req, env)) return null;
    const def = await defaultCompanyId().catch(() => env.PORTAL_DEFAULT_COMPANY_ID || '');
    return { companyId: def, defaultCompanyId: def, via: 'token' };
  }
  const companyId = req.headers.get('x-company-id') || '';
  const cookie = readCookie(req, 'account_session');
  if (!companyId || !cookie) return null;
  const ok = await portalAdminFor(await getAccounts(), cookie, companyId, now);
  return ok ? { companyId, defaultCompanyId: await defaultCompanyId(), via: 'session', userId: ok.userId } : null;
}

function adminOk(req, env) {
  const t = env.PORTAL_ADMIN_TOKEN;
  if (!t || t.length < 16) throw new PortalError(503, 'not_configured', 'Set PORTAL_ADMIN_TOKEN (at least 16 characters) on the server.');
  const m = (req.headers.get('authorization') || '').match(/^Bearer (.+)$/i);
  return !!m && safeEqual(m[1], t);
}

// PORTAL_REQUIRE_TWO_STEP=1: a holder must set up two-step sign-in before anything else works, and cannot turn it off.
const twoStepRequired = (env) => /^(1|on|true|yes)$/i.test(String(env.PORTAL_REQUIRE_TWO_STEP || '').trim());

// Uploads belong to a company and are encrypted with its key, so they need the accounts backend.
// -> {accounts, keys, companyId, companyName} for the signed-in person, or null when this server has none.
/** Who an admin route is being used by: the signed-in person, or the shared admin token. */
const adminName = (scope) => scope.userId || 'admin token';
async function uploadContext(env, accountsGiven, session) {
  try {
    const accounts = accountsGiven || await createAccountStore(env);
    const id = session.companyId || env.PORTAL_DEFAULT_COMPANY_ID || await accounts.firstCompanyId();
    const company = id ? await accounts.getCompany(id) : null;
    return company ? { accounts, keys: loadKeys(env), companyId: company.id, companyName: company.name } : null;
  } catch (e) { console.error('[portal] uploads unavailable:', e.message); return null; }
}
/** The data keys for a holder's two-step secret, or null on a portal that runs without any. */
function secretKeys(env) {
  try { return loadKeys(env); } catch (e) { if (e.code === 'not_configured' && !env.DATA_ENCRYPTION_KEY) return null; throw e; }
}
const headerText = (req, name) => { try { return decodeURIComponent(req.headers.get(name) || ''); } catch { throw new PortalError(400, 'invalid_request', `Bad ${name} header.`); } };

// Queues an email about something that has already happened, so a problem here is only logged.
async function tell(notify, fn) {
  if (notify) try { await fn(notify); } catch (e) { console.error('[email] not queued:', e.message); }
}

/** The session with every record that is this person today; only its own id when that cannot be read. */
async function asPerson(env, company, session) {
  if (!company) return session;
  try {
    const { ids } = await holderIdentity(company.accounts, env, company.companyId, session.holderId);
    return { ...session, holderIds: [...ids], personCompanyId: company.companyId };
  } catch (e) {
    console.error('[portal] merged records not read:', e.message);
    return session;
  }
}

/** Every record that is the invited person today; undefined when the company's records cannot be read. */
async function invitedPerson(env, accounts, invite) {
  const company = await uploadContext(env, accounts, { companyId: invite.companyId || '' });
  const { holderIds } = await asPerson(env, company, { holderId: invite.holderId });
  return holderIds && new Set(holderIds);
}

/**
 * Whether the envelope belongs to the company the signed-in person's page is from. The envelope named on that page is
 * not enough: the page is written by the company. Without signing records of its own a server cannot tell.
 */
async function ofThisCompany(env, signing, company, envelopeId) {
  if (!signingServerMode(env, !!signing)) return true;
  const row = await (signing || await createSigningStore(env)).getEnvelope(envelopeId);
  return !!row && !!company && row.companyId === company.companyId;
}

/** Announcements, statements and email choices; the page still loads when they cannot be read. */
async function noticesForHolder(company, session) {
  if (session.guest) return {};
  try {
    return await holderNotices({ ...company, holderId: session.holderId, holderIds: session.holderIds });
  } catch (e) {
    console.error('[portal] notices unavailable:', e.message);
    return {};
  }
}

// What a person should hear about an exercise request. `data` holds ids and counts only.
const exerciseEvent = (env, now, kind, companyId, request, holderId) => emitEvent({ env, now }, {
  kind, companyId: companyId || '', holderId, subject: request.id, data: { grantId: request.grantId, shares: request.shares },
});

const mailer = (env) => { const cfg = emailConfig(env); return cfg && ((m) => sendEmail(cfg, m)); };

// Always a download, never shown inside this site.
const fileResponse = (f) => new Response(f.bytes, { status: 200, headers: { 'content-type': f.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-disposition': attachment(f.filename) } });

const AUTH_PATHS = new Set(['/login', '/invite/accept', '/invite/inspect', '/password/forgot', '/password/reset']);

export async function handlePortal(req, env = process.env, { store: given, accounts, signing, now = Date.now(), notify = sharedNotifier(env), mail = mailer(env) } = {}) {
  const url = new URL(req.url);
  const path = trimSlashes(url.pathname.replace(/^\/api\/portal/, '')) || '/';
  const m = req.method;
  try {
    if (m !== 'GET' && !originOk(req, env)) return err(403, 'forbidden_origin', 'This origin may not use the portal.');
    const store = given || await createStore(env);
    const ip = clientIp(req);
    const roomPost = path.match(/^\/admin\/rooms\/([A-Za-z0-9_-]{1,80})\/files$/);
    const sendingFile = (path === '/uploads' || !!roomPost) && m === 'POST'; // its body is a file, read further down once the sender is known
    const data = sendingFile ? {} : await body(req);

    // ---------- admin routes ----------
    const adminRoute = path === '/publish' || path === '/invites' || path === '/revoke' || path === '/admin/status' || (path === '/requests' && m === 'GET') || /^\/requests\/[^/]+\/decide$/.test(path) || path === '/guests' || path.startsWith('/admin/uploads') || path.startsWith('/admin/tenders/') || /^\/admin\/rooms(\/|$)/.test(path) || /^\/admin\/offers(\/|$)/.test(path) || /^\/admin\/requests\//.test(path) || path.startsWith('/admin/holder-');
    if (adminRoute) {
      if (roomPost && m === 'POST' ? limited('adminfile:' + ip, 600, 60000) : limited('admin:' + ip, 120, 60000)) return err(429, 'rate_limited', 'Too many requests.');
      const scope = await adminScope(req, env, accounts, now);
      if (!scope) { limited('adminfail:' + ip, 10, 600000); return err(401, 'unauthorized', 'Sign in as an owner or admin of this company, or use the admin token.'); }
      if (path === '/publish' && m === 'POST') return json(200, await svc.publishSnapshots(store, data.snapshots, now, scope));
      if ((path === '/invites' || path === '/guests') && m === 'POST') {
        const inv = path === '/guests' ? await svc.createGuestInvite(store, data, now, scope) : await svc.createInvite(store, data, now, scope);
        const base = origins(env)[0] || url.origin;
        return json(200, { ...inv, link: `${base}/portal.html#invite=${inv.token}` });
      }
      if (path === '/revoke' && m === 'POST') {
        const company = await uploadContext(env, accounts, { companyId: scope.companyId });
        return json(200, await withCompanyLock(store, company?.companyId || scope.companyId,
          () => removeAccess({ store, company, env, scope, now }, String(data.holderId || ''))));
      }
      if (path === '/admin/status' && m === 'GET') {
        const company = await uploadContext(env, accounts, { companyId: scope.companyId });
        const holders = await onePersonRows(company, env, await svc.holderStatuses(store, now, scope));
        return json(200, { holders, companyId: scope.companyId || null, via: scope.via });
      }
      // exercise and cash-out rows are checked against this company's saved records, when there are any
      const requestServer = async () => ({ env, store, company: await uploadContext(env, accounts, { companyId: scope.companyId }), signing, now });
      if (path === '/requests' && m === 'GET') {
        await refreshRequests(await requestServer());
        return json(200, { requests: await svc.listRequests(store, { status: url.searchParams.get('status') || undefined }, scope) });
      }
      if (path.startsWith('/admin/requests/')) {
        const out = await adminRequestRoute(await requestServer(), path, m, data, adminName(scope));
        return out ? json(200, out) : err(404, 'not_found', 'No such route.');
      }
      if (path.startsWith('/admin/offers')) {
        const company = await uploadContext(env, accounts, { companyId: scope.companyId });
        const out = await adminOfferRoute({ env, store, company, signing, now }, path, m, data, adminName(scope));
        return out ? json(200, out) : err(404, 'not_found', 'No such route.');
      }
      if (path.startsWith('/admin/holder-')) {
        return await holderAdminRoute({ path, method: m, data, env, now, scope, accounts });
      }
      if (path.startsWith('/admin/rooms')) {
        if (scope.via !== 'session') return err(403, 'account_required', 'Sign in as an owner or admin of this company to manage deal rooms.');
        const acc = accounts || await createAccountStore(env), keys = loadKeys(env), co = scope.companyId, me = scope.userId;
        const [, , , id, what, sub, op] = path.split('/'), post = m === 'POST';
        if (!id && m === 'GET') return json(200, { rooms: await rooms.listRooms(acc, keys, co, await svc.holderStatuses(store, now, scope)) });
        if (!id && post) return json(200, await rooms.createRoom(acc, keys, co, me, data, now));
        if (id && !what && post) return json(200, await rooms.updateRoom(acc, keys, co, me, id, data, now));
        if (what === 'files' && !sub && post) return json(200, await rooms.addFile(acc, keys, co, me, id, { filename: headerText(req, 'x-file-name'), folder: headerText(req, 'x-folder'), bytes: await readCapped(req, rooms.MAX_ROOM_FILE) }, now));
        if (what === 'files' && sub && !op && post) return json(200, await rooms.changeFile(acc, keys, co, me, id, sub, data, now));
        if (what === 'files' && sub && !op && m === 'GET') return fileResponse(await rooms.adminFile(acc, keys, co, id, sub));
        if (what === 'documents' && !sub && m === 'GET') return json(200, { documents: await rooms.listSources(acc, keys, co, id) });
        if (what === 'documents' && !sub && post) return json(200, await rooms.addDocument(acc, keys, co, me, id, data, now));
        if (what === 'members' && !sub && post) return json(200, await rooms.addMember(acc, keys, store, co, me, id, data, { mail, portal: origins(env)[0] || url.origin, companyName: (await acc.getCompany(co))?.name, scope }, now));
        if (what === 'members' && sub && op === 'end' && post) return json(200, await rooms.endMember(acc, co, me, id, sub, now));
        return err(404, 'not_found', 'No such route.');
      }
      const tm = path.match(/^\/admin\/tenders\/([A-Za-z0-9_-]{1,80})$/);
      if (tm && m === 'GET') {
        if (scope.via !== 'session') return err(403, 'account_required', 'Sign in as an owner or admin of this company to see elections.');
        return json(200, { elections: await tenders.listElections(store, scope.companyId, tm[1]) });
      }
      if (path.startsWith('/admin/uploads')) {
        if (scope.via !== 'session') return err(403, 'account_required', 'Sign in as an owner or admin of this company to review uploads.');
        const acc = accounts || await createAccountStore(env), keys = loadKeys(env);
        if (path === '/admin/uploads' && m === 'GET') return json(200, { uploads: await up.listForReview(acc, keys, scope.companyId) });
        const um = path.match(/^\/admin\/uploads\/([A-Za-z0-9_-]{1,80})\/(file|decide)$/);
        if (um && um[2] === 'decide' && m === 'POST') {
          const { email, ...done } = await up.decideUpload(acc, keys, scope.companyId, scope.userId, um[1], data, now);
          if (email) await tell(notify, async (n) => n.uploadReviewed(await acc.getCompany(scope.companyId), email, done.status));
          return json(200, done);
        }
        if (um && um[2] === 'file' && m === 'GET') {
          const f = await up.reviewFile(acc, keys, scope.companyId, um[1]);
          return fileResponse(f);
        }
        return err(404, 'not_found', 'No such route.');
      }
      const dm = path.match(/^\/requests\/([^/]+)\/decide$/);
      if (dm && m === 'POST') {
        const id = decodeURIComponent(dm[1]);
        // the checked flow sends its own events; the simple one is announced here
        let request = await decideTracked(await requestServer(), id, data, adminName(scope));
        if (!request) {
          request = await withCompanyLock(store, scope.companyId,
            () => svc.decideRequest(store, id, data, now, scope));
          await exerciseEvent(env, now, `exercise.${request.status}`, scope.companyId, request, request.holderId);
          const company = await uploadContext(env, accounts, { companyId: scope.companyId });
          const { userId, via } = actor(adminName(scope));
          await company?.accounts.addAudit({ companyId: company.companyId, userId, at: now,
            action: `request.${request.status}`, detail: { requestId: request.id, ...(via ? { via } : {}) } });
        }
        await tell(notify, async (n) => {
          if (request.kind === 'cashout') return;
          const acc = scope.companyId && (accounts || await createAccountStore(env));
          const email = await svc.holderEmail(store, request.holderId), company = acc && await acc.getCompany(scope.companyId);
          if (!email || !company) return;
          const { on } = await companySettings(acc, company.id);
          // one email for one step: the payment request already says the exercise was approved
          if (request.status === 'awaiting_payment' && on.exercise && delivers()) return;
          if (on.exercise_answer) n.exerciseAnswered(company, email);
        });
        return json(200, { request });
      }
    }

    // ---------- holder: no session yet ----------
    if (AUTH_PATHS.has(path) && m === 'POST') {
      if (limited('auth:' + ip, 30, 600000)) return err(429, 'rate_limited', 'Too many attempts. Wait a few minutes.');
      if (path === '/invite/inspect') return json(200, await svc.inspectInvite(store, data.token, now));
      if (path === '/invite/accept') { const s = await svc.acceptInvite(store, data, now, { samePerson: (inv) => invitedPerson(env, accounts, inv) }); if (s.needsCode) return json(200, { needsCode: true, email: s.email }); return json(200, { ok: true }, setSession(s, env)); }
      if (path === '/password/forgot') {
        const portal = origins(env)[0], email = svc.normEmail(data.email);
        if (!mail || !portal) return err(503, 'email_unavailable', 'Password links cannot be emailed here. Ask the company to send you a new invitation.');
        // Answer first and the same way every time, so this does not show who has an account.
        if (email.length <= 254 && !limited('forgot:' + email, 3, 3600000, now, { countRefused: false })) codes.requestReset(store, email, { mail, portal }, now).catch((e) => console.error('[email] reset link not sent:', e.message));
        return json(200, { ok: true });
      }
      if (path === '/password/reset') { const s = await codes.resetPassword(store, data, { mail }, now); return s.needsCode ? json(200, s) : json(200, { ok: true }, setSession(s, env)); }
      const r = await svc.login(store, data, now, { mail, address: ip, keys: secretKeys(env) });
      if (r.needsCode) return json(200, r);
      return json(200, { ok: true }, setSession(r.session, env));
    }
    if (path === '/logout' && m === 'POST') {
      await svc.endSession(store, readCookie(req));
      return json(200, { ok: true }, { 'set-cookie': sessionCookie('', env, 0) });
    }

    // ---------- holder: signed in ----------
    const session = await svc.getSession(store, readCookie(req), now);
    const needSession = () => { if (!session) throw new PortalError(401, 'not_signed_in', 'Sign in to continue.'); return session; };
    const person = async () => asPerson(env, await uploadContext(env, accounts, needSession()), session);
    if (path === '/me' && m === 'GET') {
      let view = await svc.holderView(store, needSession(), { requireTwoStep: twoStepRequired(env), canEmail: !!mail });
      if (!view.mustSetUpTwoStep && !session.guest) {
        const get = async () => accounts || (await createAccountStore(env));
        view = await withCapTableLevel(view, { accounts: get, session, env, now });
      }
      const ctx = view.mustSetUpTwoStep ? null : await uploadContext(env, accounts, session);
      const offers = view.mustSetUpTwoStep || session.guest ? [] : await offersForHolder({ env, store, company: ctx, signing, now }, session);
      const asked = view.mustSetUpTwoStep || session.guest ? {} : await exerciseForHolder({ env, store, company: ctx, signing, now }, session);
      const who = await asPerson(env, ctx, session);
      return json(200, { ...view, ...asked, offers, ...(ctx ? { canUpload: true, companyName: ctx.companyName, uploads: await up.listMine(ctx.accounts, ctx.keys, ctx.companyId, session), rooms: await rooms.myRooms(ctx.accounts, ctx.keys, ctx.companyId, who), tenders: await tenders.holderTenders(ctx, store, session, now), ...await noticesForHolder(ctx, who) } : {}) });
    }
    if (path === '/2fa/start' && m === 'POST') return json(200, await svc.startTwoStep(store, needSession(), secretKeys(env)));
    if (path === '/2fa/enable' && m === 'POST') {
      if (limited('2fa:' + needSession().holderId, 10, 600000)) return err(429, 'rate_limited', 'Too many attempts.');
      return json(200, await svc.enableTwoStep(store, session, data.code, now, secretKeys(env)));
    }
    if ((path === '/2fa/email/start' || path === '/2fa/email/enable') && m === 'POST') {
      if (limited('2fa:' + needSession().holderId, 10, 600000)) return err(429, 'rate_limited', 'Too many attempts. Wait a few minutes.');
      return json(200, path.endsWith('start') ? await codes.startEmailStep(store, session, mail, now) : await codes.enableEmailStep(store, session, data.code, now));
    }
    if (twoStepRequired(env) && session) {
      if (path === '/2fa/disable') return err(403, 'two_step_required', 'The company requires two-step sign-in, so it cannot be turned off.');
      if (!(await svc.twoStepStatus(store, session)).enabled) return err(403, 'two_step_required', 'Set up two-step sign-in first.');
    }
    if (path === '/beneficiaries') {
      return await beneficiaryRoute({ method: m, data, env, now, session: needSession(), accounts });
    }
    if (path === '/notices/choices' && m === 'POST') {
      needSession();
      const ctx = session.guest ? null : await uploadContext(env, accounts, session);
      if (!ctx) return err(404, 'not_found', 'No such route.');
      return json(200, await saveHolderChoices({ ...ctx, holderId: session.holderId }, data.off));
    }
    if (path === '/2fa/disable' && m === 'POST') { await svc.disableTwoStep(store, needSession(), data.password, now); return json(200, { ok: true }); }
    const rm = path.match(/^\/rooms\/([A-Za-z0-9_-]{1,80})\/files\/([A-Za-z0-9_-]{1,80})$/);
    if (rm && m === 'GET') {
      needSession();
      if (limited('room:' + session.holderId, 600, 3600000, now)) return err(429, 'rate_limited', 'Too many downloads. Try again in an hour.');
      const ctx = await uploadContext(env, accounts, session);
      return ctx ? fileResponse(await rooms.memberFile(ctx.accounts, ctx.keys, ctx.companyId, await asPerson(env, ctx, session), rm[1], rm[2], now)) : err(404, 'not_found', 'Not found.');
    }
    const wm = path.match(/^\/uploads\/([A-Za-z0-9_-]{1,80})\/withdraw$/);
    if ((sendingFile || wm) && m === 'POST') {
      needSession();
      if (limited('upload:' + session.holderId, 60, 3600000, now)) return err(429, 'rate_limited', 'Too many uploads. Try again in an hour.');
      const ctx = await uploadContext(env, accounts, session);
      if (!ctx) return err(503, 'not_configured', 'Uploads are not set up on this server.');
      if (wm) return json(200, await up.withdrawUpload(ctx.accounts, ctx.keys, ctx.companyId, session, wm[1], now));
      await up.checkRoom(ctx.accounts, ctx.companyId, session);
      const filename = headerText(req, 'x-file-name'), note = headerText(req, 'x-file-note');
      const upload = await up.createUpload(ctx.accounts, ctx.keys, ctx.companyId, session, { bytes: await readCapped(req, up.MAX_UPLOAD_BYTES), filename, note }, now);
      await tell(notify, (n) => n.uploadReceived(ctx.accounts, { id: ctx.companyId, name: ctx.companyName }, { id: session.holderId, name: session.name || session.email }));
      return json(200, { upload });
    }
    if (session?.guest && /^\/(requests|offers|sign|tenders)(\/|$)/.test(path)) return err(403, 'forbidden', 'Your access is for sending documents only.');
    const om = path.match(/^\/offers\/([A-Za-z0-9_.:-]{1,80})$/);
    if (om && m === 'POST') {
      needSession();
      if (limited('offer:' + session.holderId, 60, 3600000, now)) return err(429, 'rate_limited', 'Too many attempts. Try again in an hour.');
      const company = await uploadContext(env, accounts, session);
      return json(200, await answerForHolder({ env, store, company, signing, now }, session, om[1], data));
    }
    const rq = path.match(/^\/requests(\/quote|\/[^/]+\/(cancel|payment))?$/);
    if (rq && m === 'POST') {
      needSession();
      if (limited('request:' + session.holderId, 120, 3600000, now)) return err(429, 'rate_limited', 'Too many attempts. Try again in an hour.');
      const server = { env, store, company: await uploadContext(env, accounts, session), signing, now };
      const out = await holderRequestRoute(server, session, decodeURIComponent(path), data);
      if (out) {
        const { repeated, ...answer } = out;
        // the emails speak of exercising, so a cash-out sends none; nor does a request sent a second time
        if (path === '/requests' && !repeated && out.request.kind !== 'cashout') {
          await tell(notify, async (n) => {
            const { accounts: acc, companyId: id, companyName: name } = server.company;
            if ((await companySettings(acc, id)).on.exercise_asked) n.exerciseAsked(acc, { id, name }, { id: session.holderId, name: session.name || session.email });
          });
        }
        return json(200, answer);
      }
    }
    const te = path.match(/^\/tenders\/([A-Za-z0-9_-]{1,80})\/election$/);
    if (te && m === 'POST') {
      needSession();
      if (limited('tender:' + session.holderId, 60, 3600000, now)) return err(429, 'rate_limited', 'Too many changes. Try again in an hour.');
      const ctx = await uploadContext(env, accounts, session);
      if (!ctx) return err(503, 'not_configured', 'Tender offers are not set up on this server.');
      return json(200, await tenders.elect(ctx, store, session, { offerId: te[1], shares: data.shares }, now));
    }
    if (path === '/requests' && m === 'POST') {
      const who = await person();
      const { repeated, ...request } = await withCompanyLock(store, session.companyId,
        () => svc.createExerciseRequest(store, who, data, now));
      if (repeated) return json(200, { request });
      await exerciseEvent(env, now, 'exercise.requested', session.companyId, request, session.holderId);
      await tell(notify, async (n) => {
        const ctx = await uploadContext(env, accounts, session);
        if (ctx && (await companySettings(ctx.accounts, ctx.companyId)).on.exercise_asked) n.exerciseAsked(ctx.accounts, { id: ctx.companyId, name: ctx.companyName }, { id: session.holderId, name: session.name || session.email });
      });
      return json(200, { request });
    }
    const cm = path.match(/^\/requests\/([^/]+)\/cancel$/);
    if (cm && m === 'POST') {
      const who = await person();
      const request = await withCompanyLock(store, session.companyId,
        () => svc.cancelExerciseRequest(store, who, decodeURIComponent(cm[1]), now));
      await exerciseEvent(env, now, 'exercise.cancelled', session.companyId, request, session.holderId);
      return json(200, { request });
    }

    // "Sign here": the same two calls src/signing.js makes, but only for the holder's own envelopes.
    const sm = path.match(/^\/sign\/envelopes\/([^/]+)\/(embed-link|files\/(signed|certificate))$/);
    if (sm) {
      needSession();
      const envelopeId = decodeURIComponent(sm[1]);
      if (!ID.test(envelopeId)) return err(400, 'invalid_request', 'Bad envelope.');
      const NOT_YOURS = () => err(403, 'forbidden', 'You are not a signer on that document.');
      const company = await uploadContext(env, accounts, session);
      if (!(await ofThisCompany(env, signing, company, envelopeId))) return NOT_YOURS();
      const who = await asPerson(env, company, session);
      if (sm[2] === 'embed-link' && m === 'POST') {
        const signerId = String(data.signerId || '');
        const ok = await svc.holderSigner(store, who, envelopeId, signerId);
        if (!ok) return NOT_YOURS();
        if (['completed', 'declined', 'voided', 'expired'].includes(ok.signature.status) || ok.signer.status === 'signed') return err(409, 'not_open', 'This document is no longer open for signing.');
        return await portalEmbedLink(env, envelopeId, signerId, data.origin);
      }
      if (m === 'GET' && sm[3]) {
        if (!(await svc.holderOwnsEnvelope(store, who, envelopeId))) return NOT_YOURS();
        return await portalSignedFile(env, envelopeId, sm[3], { signing });
      }
    }
    return err(404, 'not_found', 'No such route.');
  } catch (e) {
    if (e instanceof PortalError || e.status === 413) return err(e.status, e.code, e.message);
    if (e instanceof URIError) return err(400, 'invalid_request', 'That address is not written properly.');
    console.error('[portal]', e);
    return err(e.status || 500, e.code || 'internal_error', e.status ? e.message : 'Something went wrong.');
  }
}
