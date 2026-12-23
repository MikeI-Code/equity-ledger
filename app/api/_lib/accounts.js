// HTTP layer for server-side accounts and companies: handleAccount(Request, env) -> Response, shared by the
// Vercel function (api/account/[...path].js), server/serve.mjs and server/dev-bridge.mjs. Logic: ./accounts/service.js.
//
// Env (see ACCOUNTS.md): DATA_ENCRYPTION_KEY (required in production), DATA_ENCRYPTION_KEYS_OLD, SIGNUP=off,
// SETUP_TOKEN, DATABASE_URL (else a local JSON file, ACCOUNT_DATA_FILE), APP_ORIGIN (allowed origins, comma
// separated), ACCOUNT_DEV_COOKIES=1 / PORTAL_DEV_COOKIES=1 (drop "Secure" for plain-http dev off localhost).
import { createAccountStore } from './accounts/store.js';
import { loadKeys, isProduction } from './accounts/datakey.js';
import * as svc from './accounts/service.js';
import { AccountError } from './accounts/service.js';
import * as mcp from './accounts/mcp.js';
import * as docs from './accounts/documents.js';
import * as words from './accounts/wordFiles.js';
import * as pshare from './accounts/packageShares.js';
import * as sgi from './accounts/signedImport.js';
import * as fmi from './accounts/formationImport.js';
import * as sso from './accounts/sso.js';
import { accessRoute } from './accounts/accessRoutes.js';
import { integrationRoute } from './accounts/integrationRoutes.js';
import { limited } from './portal.js';
import { handleNotices } from './notices/routes.js';
import { createStore as createPortalStore } from './portal/store.js';
import { sharedNotifier } from './notify.js';
import { aiExtractEnabled, extractWithAi, AiExtractError } from './aiExtract.js';

export const COOKIE = 'account_session';
const JSON_H = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { ...JSON_H, ...headers } });
const err = (status, code, message, extra = {}) => json(status, { error: { code, message, ...extra } });
const clientIp = (req) => (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'local';

export function readCookie(req, name = COOKIE) {
  for (const part of (req.headers.get('cookie') || '').split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim()); }
  return null;
}
export function accountCookie(value, env, maxAgeSec) {
  const secure = env.ACCOUNT_DEV_COOKIES === '1' || env.PORTAL_DEV_COOKIES === '1' ? '' : '; Secure';
  return `${COOKIE}=${value}; HttpOnly${secure}; SameSite=Lax; Path=/api; Max-Age=${Math.max(0, maxAgeSec)}`;
}
const setSession = (s, env, now) => ({ 'set-cookie': accountCookie(s.sessionId, env, Math.floor((s.expiresAt - now) / 1000)) });
const clearSession = (env) => ({ 'set-cookie': accountCookie('', env, 0) });

export const allowedOrigins = (env) => String(env.APP_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
// CSRF: a state-changing call needs a JSON body type (forms cannot send it cross-site without a preflight) AND an
// Origin header listed in APP_ORIGIN. Outside production with no APP_ORIGIN, the request's own host is accepted.
export function csrfOk(req, env) {
  if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return { ok: false, status: 415, code: 'unsupported_media_type', message: 'Send JSON.' };
  return originCsrfOk(req, env);
}
// The Origin half of csrfOk, for state-changing calls that are not JSON (the signing bridge's multipart upload).
export function originCsrfOk(req, env) {
  const o = (req.headers.get('origin') || '').replace(/\/+$/, '').toLowerCase();
  let list = allowedOrigins(env);
  if (!list.length && !isProduction(env)) { const u = new URL(req.url); list = [((req.headers.get('x-forwarded-proto') || u.protocol.replace(':', '')) + '://' + (req.headers.get('host') || u.host)).toLowerCase()]; }
  if (!o || !list.includes(o)) return { ok: false, status: 403, code: 'forbidden_origin', message: 'This origin may not change account data.' };
  return { ok: true };
}
async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const text = await req.text();
  if (text.length > 6 * 1024 * 1024) throw new AccountError(413, 'payload_too_large', 'Request too large.');
  try { const v = text ? JSON.parse(text) : {}; return v && typeof v === 'object' ? v : {}; } catch { throw new AccountError(400, 'invalid_request', 'Invalid JSON.'); }
}

const AUTH_PATHS = new Set(['/signup', '/login', '/login/verify', '/invites/inspect']);

/**
 * @param {Request} req
 * @param {Record<string, string | undefined>} [env]
 * @param {{ store?: object, now?: number, aiDeps?: object, notify?: object, portalStore?: object }} [deps]
 * @returns {Promise<Response>}
 */
export async function handleAccount(req, env = process.env, { store: given, now = Date.now(), aiDeps = {}, notify = sharedNotifier(env), portalStore } = {}) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/account/, '').replace(/\/+$/, '') || '/';
  const m = req.method;
  try {
    // an uploaded document's bytes are sent raw (application/octet-stream), so that one call is checked by Origin and type instead of JSON
    const fileUpload = m === 'PUT' && /^\/companies\/[^/]+\/(documents|package-shares|signed-imports|word-templates)\/[^/]+\/file(\/(signed|certificate))?$/.test(path);
    if (m !== 'GET' && m !== 'HEAD') {
      const c = fileUpload ? (/^application\/octet-stream/i.test(req.headers.get('content-type') || '') ? originCsrfOk(req, env) : { ok: false, status: 415, code: 'unsupported_media_type', message: 'Send the file as application/octet-stream.' }) : csrfOk(req, env);
      if (!c.ok) return err(c.status, c.code, c.message);
    }
    const keys = loadKeys(env); // throws 503 in production without DATA_ENCRYPTION_KEY
    const store = given || await createAccountStore(env);
    const ip = clientIp(req);
    const meta = { ip, ua: req.headers.get('user-agent') || '' };
    const body = fileUpload ? {} : await readBody(req);

    if (path === '/config' && m === 'GET') return json(200, { server: true, signup: await svc.signupStatus(store, env), minPassword: svc.MIN_PASSWORD, aiExtract: aiExtractEnabled(env), ...(sso.ssoConfig(env) ? { sso: { label: sso.ssoConfig(env).label } } : {}) });
    // single sign-on (sso.js): both are plain visits by the browser, so they carry no Origin to check
    if ((path === '/sso/start' || path === '/sso/callback') && m === 'GET') {
      if (limited('acct-sso:' + ip, 30, 600000, now)) return err(429, 'rate_limited', 'Too many attempts. Wait a few minutes.');
      const answer = path === '/sso/start' ? await sso.begin({ env, keys, now })
        : await sso.complete({ store, env, keys, now, meta, query: url.searchParams, flowCookie: readCookie(req, sso.FLOW_COOKIE), sessionCookie: accountCookie });
      return answer || err(404, 'not_found', 'Single sign-on is not set up on this server.');
    }

    // ---------- no session needed ----------
    if (AUTH_PATHS.has(path) && m === 'POST') {
      if (limited('acct-auth:' + ip, 30, 600000, now)) return err(429, 'rate_limited', 'Too many attempts. Wait a few minutes.');
      if (path === '/invites/inspect') return json(200, await svc.inspectInvite(store, body.token, now));
      if (path === '/signup') { const r = await svc.signUp(store, env, body, now, meta); return json(200, { user: r.user }, setSession(r.session, env, now)); }
      const r = path === '/login' ? await svc.login(store, body, now, meta) : await svc.verifySecondStep(store, body, now, meta);
      if (r.needsCode) return json(200, { needsCode: true, ticket: r.ticket });
      // a single sign-on waiting for this account's password is connected to it now (sso.js)
      await sso.linkAfterPassword({ store, keys, now, userId: r.user.id, linkCookie: readCookie(req, sso.LINK_COOKIE) });
      return json(200, { user: r.user }, setSession(r.session, env, now));
    }
    if (path === '/logout' && m === 'POST') { await svc.endSession(store, readCookie(req)); return json(200, { ok: true }, clearSession(env)); }

    // ---------- signed in ----------
    const auth = await svc.getAuth(store, readCookie(req), now);
    if (!auth) return err(401, 'not_signed_in', 'Sign in to continue.', {});
    if (limited('acct:' + auth.user.id, 600, 60000, now)) return err(429, 'rate_limited', 'Too many requests.');

    if (path === '/me' && m === 'GET') return json(200, svc.me(auth));
    if (path === '/password' && m === 'POST') return json(200, await svc.changePassword(store, auth, body, now));
    if (path === '/2fa/start' && m === 'POST') return json(200, await svc.startTwoStep(store, auth));
    if (path === '/2fa/enable' && m === 'POST') {
      if (limited('acct-2fa:' + auth.user.id, 10, 600000, now)) return err(429, 'rate_limited', 'Too many attempts.');
      return json(200, await svc.enableTwoStep(store, auth, body.code, now));
    }
    if (path === '/2fa/disable' && m === 'POST') return json(200, await svc.disableTwoStep(store, auth, body.password, now));
    if (path === '/sessions' && m === 'GET') return json(200, { sessions: await svc.listSessions(store, auth, now) });
    const sm = path.match(/^\/sessions\/([^/]+)(\/revoke)?$/);
    if (sm && ((m === 'POST' && sm[2]) || (m === 'DELETE' && !sm[2]))) {
      const r = await svc.revokeSession(store, auth, decodeURIComponent(sm[1]), now);
      return json(200, r, r.current ? clearSession(env) : {});
    }
    if (path === '/invites/accept' && m === 'POST') return json(200, await svc.acceptInvite(store, auth, body.token, now));

    if (path === '/companies' && m === 'GET') return json(200, await svc.listCompanies(store, auth));
    if (path === '/companies' && m === 'POST') return json(200, await svc.createCompany(store, keys, auth, body, now));
    const cm = path.match(/^\/companies\/([^/]+)(\/.*)?$/);
    if (cm) {
      const id = decodeURIComponent(cm[1]); const sub = cm[2] || '';
      // custom roles (accessRoutes.js)
      const ifMatchHeader = (req.headers.get('if-match') || '').replace(/^W\//, '').replace(/"/g, '').trim();
      const portal = async () => portalStore || createPortalStore(env);
      const custom = await accessRoute({
        portal, store, keys, auth, companyId: id, sub, method: m, body, now, json, ifMatch: ifMatchHeader,
        invited: (inv) => ({ ...inv, link: `${allowedOrigins(env)[0] || url.origin}/#/invite/${inv.token}` }),
      });
      if (custom) return custom;
      // API keys (integrationRoutes.js)
      const integration = await integrationRoute({ store, auth, companyId: id, sub, method: m, body, now, json });
      if (integration) return integration;
      if (sub === '' && m === 'PATCH') return json(200, await svc.renameCompany(store, auth, id, body.name, now));
      if (sub === '' && m === 'DELETE') return json(200, await svc.deleteCompany(store, auth, id, now));
      if (sub === '/data' && m === 'GET') { const r = await svc.getCompanyData(store, keys, auth, id); return json(200, r, { etag: `"${r.version}"` }); }
      if (sub === '/data' && m === 'PUT') {
        const ifMatch = (req.headers.get('if-match') || '').replace(/^W\//, '').replace(/"/g, '').trim() || body.version;
        const r = await svc.putCompanyData(store, keys, auth, id, { data: body.data, ifMatch, importHistory: body.importHistory }, now, portal);
        return json(200, r, { etag: `"${r.version}"` });
      }
      if (sub === '/versions' && m === 'GET') return json(200, await svc.listVersions(store, auth, id));
      const vm = sub.match(/^\/versions\/(\d+)\/restore$/);
      if (vm && m === 'POST') return json(200, await svc.restoreVersion(store, keys, auth, id, +vm[1], body.ifMatch, now, portal));
      if (sub === '/clear' && m === 'POST') return json(200, await svc.clearCompanyData(store, keys, auth, id, body.ifMatch, now));
      if (sub === '/audit' && m === 'GET') return json(200, await svc.listAudit(store, auth, id));
      if (sub === '/members' && m === 'GET') return json(200, await svc.listMembers(store, auth, id, now));
      if (sub === '/invites' && m === 'POST') {
        const inv = await svc.createInvite(store, auth, id, body, now);
        const base = allowedOrigins(env)[0] || url.origin;
        return json(200, { ...inv, link: `${base}/#/invite/${inv.token}` });
      }
      const im = sub.match(/^\/invites\/([^/]+)$/);
      if (im && m === 'DELETE') return json(200, await svc.revokeInvite(store, auth, id, decodeURIComponent(im[1]), now));
      // email settings, announcements and scheduled reports (NOTICES.md)
      if (/^\/notices(\/|$)/.test(sub)) {
        const r = await handleNotices({ method: m, path: sub.slice('/notices'.length), body, query: url.searchParams, auth, companyId: id, accounts: store, keys, portal: async () => portalStore || createPortalStore(env), env, now, notify });
        if (r) return json(200, r);
      }
      // AI assistant access (MCP): personal access tokens, and imports assistants staged for review
      if (sub === '/mcp-tokens' && m === 'GET') return json(200, await mcp.listTokens(store, auth, id, now));
      if (sub === '/mcp-tokens' && m === 'POST') return json(200, await mcp.createToken(store, auth, id, body, now));
      const tm = sub.match(/^\/mcp-tokens\/([^/]+)$/);
      if (tm && m === 'DELETE') return json(200, await mcp.revokeToken(store, auth, id, decodeURIComponent(tm[1]), now));
      if (sub === '/imports' && m === 'GET') return json(200, await mcp.listPendingImports(store, auth, id));
      const pm = sub.match(/^\/imports\/([^/]+)(\/accept)?$/);
      if (pm && m === 'GET' && !pm[2]) return json(200, await mcp.getPendingImport(store, keys, auth, id, decodeURIComponent(pm[1])));
      if (pm && m === 'POST' && pm[2]) return json(200, await mcp.resolvePendingImport(store, auth, id, decodeURIComponent(pm[1]), 'accept', now, body, keys));
      if (pm && m === 'DELETE' && !pm[2]) return json(200, await mcp.resolvePendingImport(store, auth, id, decodeURIComponent(pm[1]), 'discard', now, {}, keys));
      // Word template files (Documents > Word templates): members read, owners and admins add
      const wm = sub.match(/^\/word-templates\/([^/]+)\/file$/);
      if (wm) {
        const fileId = decodeURIComponent(wm[1]);
        if (m === 'GET') return new Response(await words.getWordFile(store, keys, auth, id, fileId), { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
        if (m === 'PUT') {
          if (+(req.headers.get('content-length') || 0) > words.MAX_WORD_BYTES) return err(413, 'payload_too_large', 'Templates may be at most 5 MB.');
          return json(200, await words.putWordFile(store, keys, auth, { companyId: id, fileId, bytes: new Uint8Array(await req.arrayBuffer()), now }));
        }
      }
      // uploaded documents (Documents > Import a document): viewers read, owners and admins write
      if (sub === '/documents' && m === 'GET') return json(200, await docs.listDocuments(store, keys, auth, id));
      const dm = sub.match(/^\/documents\/([^/]+)(\/file)?$/);
      if (dm) {
        const did = decodeURIComponent(dm[1]);
        if (!dm[2] && m === 'GET') return json(200, await docs.getDocument(store, keys, auth, id, did));
        if (!dm[2] && m === 'PUT') return json(200, await docs.putDocumentRecord(store, keys, auth, id, did, body.record, now));
        if (!dm[2] && m === 'DELETE') return json(200, await docs.deleteDocument(store, auth, id, did, now));
        if (dm[2] && m === 'GET') {
          const f = await docs.getDocumentFile(store, keys, auth, id, did);
          const name = String(f.filename).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'document';
          return new Response(f.bytes, { status: 200, headers: { 'content-type': f.mime, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
        }
        if (dm[2] && m === 'PUT') {
          const len = +(req.headers.get('content-length') || 0);
          if (len > docs.MAX_FILE_BYTES) return err(413, 'payload_too_large', 'Files may be at most 25 MB.');
          return json(200, await docs.putDocumentFile(store, keys, auth, id, did, Buffer.from(await req.arrayBuffer()), now));
        }
      }
      // formation provider import (FORMATION-IMPORT.md): owners and admins stage a record plus documents already stored as 'pending'
      if (sub === '/formation-imports/stage' && m === 'POST') return json(200, await fmi.stageFormationImport(store, keys, auth, id, body, now));
      // signed envelopes imported from another SignuDoc instance (SIGNED-IMPORT.md): viewers read filed ones, owners and admins do the rest
      if (sub === '/signed-imports' && m === 'GET') return json(200, await sgi.listSignedImports(store, keys, auth, id, now));
      if (sub === '/signed-imports/begin' && m === 'POST') return json(200, await sgi.beginSignedImport(store, auth, id, now));
      if (sub === '/signed-imports/batch' && m === 'POST') return json(200, await sgi.stageBatch(store, keys, auth, id, body.ids, now));
      if (sub === '/signed-imports/pull' && m === 'POST') {
        await svc.requireRole(store, auth.user.id, id, ['owner', 'admin']);
        if (limited('sgi-pull:' + auth.user.id, 600, 600000, now)) return err(429, 'rate_limited', 'Too many requests to the other instance. Wait a few minutes.');
        const r = await sgi.pullFromSource(store, auth, id, body, now, { env });
        return r.bytes ? new Response(r.bytes, { status: 200, headers: { 'content-type': 'application/pdf', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } }) : json(200, r.json);
      }
      const gm = sub.match(/^\/signed-imports\/([^/]+)(\/stage|\/file\/(signed|certificate))?$/);
      if (gm) {
        const gid = decodeURIComponent(gm[1]);
        if (!gm[2] && m === 'GET') return json(200, await sgi.getSignedImport(store, keys, auth, id, gid));
        if (gm[2] === '/stage' && m === 'POST') return json(200, await sgi.stageSignedImport(store, keys, auth, id, gid, body, now));
        if (gm[3] && m === 'PUT') {
          if (+(req.headers.get('content-length') || 0) > sgi.MAX_FILE_BYTES) return err(413, 'payload_too_large', 'Files may be at most 25 MB.');
          return json(200, await sgi.putSignedFile(store, keys, auth, id, gid, gm[3], Buffer.from(await req.arrayBuffer()), now));
        }
        if (gm[3] && m === 'GET') {
          const f = await sgi.getSignedImportFile(store, keys, auth, id, gid, gm[3]);
          const name = String(f.filename).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'document.pdf';
          return new Response(f.bytes, { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
        }
      }
      // share links for document packages (owners and admins only): see PACKAGES.md
      if (sub === '/package-shares' && m === 'GET') return json(200, await pshare.listShares(store, auth, id, url.searchParams.get('packageId') || '', now));
      if (sub === '/package-shares' && m === 'POST') {
        const r = await pshare.createShare(store, keys, auth, id, body, now);
        const linkBase = String(env.PACKAGE_LINK_ORIGIN || '').trim().replace(/\/+$/, '') || allowedOrigins(env)[0] || url.origin;
        return json(200, { ...r, url: `${linkBase}/p/${r.token}` });
      }
      const ps = sub.match(/^\/package-shares\/([^/]+)(\/file|\/revoke|\/log)?$/);
      if (ps) {
        const sid = decodeURIComponent(ps[1]);
        if (ps[2] === '/file' && m === 'PUT') {
          if (+(req.headers.get('content-length') || 0) > pshare.MAX_ZIP_BYTES) return err(413, 'payload_too_large', 'A shared package may be at most 150 MB.');
          return json(200, await pshare.putShareFile(store, keys, auth, id, sid, Buffer.from(await req.arrayBuffer()), now));
        }
        if (ps[2] === '/revoke' && m === 'POST') return json(200, await pshare.revokeShare(store, auth, id, sid, now));
        if (ps[2] === '/log' && m === 'GET') return json(200, await pshare.shareLog(store, auth, id, sid));
      }
      // AI document reading: editors only, a few a minute; the company's data is not read or sent
      if (sub === '/extract' && m === 'POST') {
        await svc.requireRole(store, auth.user.id, id, ['owner', 'admin']);
        if (!aiExtractEnabled(env)) return err(404, 'ai_off', 'AI document reading is not set up on this server.');
        if (limited('ai-extract:' + auth.user.id, 20, 600000, now)) return err(429, 'rate_limited', 'Too many documents read with AI. Wait a few minutes.');
        if (typeof body.text !== 'string') return err(400, 'invalid_request', 'Send the document text.');
        try { return json(200, await extractWithAi({ text: body.text, type: String(body.type || 'unknown') }, env, aiDeps)); }
        catch (e) { if (e instanceof AiExtractError) return err(e.status, e.code, e.message); throw e; }
      }
      const mm = sub.match(/^\/members\/([^/]+)$/);
      if (mm && m === 'PATCH') return json(200, await svc.changeRole(store, auth, id, decodeURIComponent(mm[1]), String(body.role || ''), now));
      if (mm && m === 'DELETE') return json(200, await svc.removeMember(store, auth, id, decodeURIComponent(mm[1]), now));
    }
    return err(404, 'not_found', 'No such route.');
  } catch (e) {
    if (e instanceof AccountError) return err(e.status, e.code, e.message, e.extra || {});
    if (e.status && e.code) return err(e.status, e.code, e.message);
    console.error('[account]', e);
    return err(500, 'internal_error', 'Something went wrong.');
  }
}

// For serve.mjs: refuse to start in production without a valid DATA_ENCRYPTION_KEY.
export function assertAccountConfig(env = process.env) { loadKeys(env); }
