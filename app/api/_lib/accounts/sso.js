// @ts-check
// Single sign-on (OpenID Connect, see ACCOUNTS.md). Off unless OIDC_ISSUER, OIDC_CLIENT_ID and APP_ORIGIN are set.
// It only signs in an account that already exists and already belongs to a company: it never creates a user, a
// membership or an invitation. The first sign-in links the account by an email the provider has verified; after that
// the provider's own id (issuer and subject) is what counts. Lockout and two-step sign-in apply as with a password.
// The state, nonce and PKCE verifier live in an encrypted, short-lived cookie, which ties the answer to the browser
// that asked.
import { sha256, randomToken, safeEqual } from '../portal/crypto.js';
import { encryptJson, decryptJson, isProduction } from './datakey.js';
import { startSession, audit, normEmail, TICKET_TTL_MS } from './service.js';
import { discover, newFlow, authorizationUrl, exchangeCode, verifyIdToken, OidcError } from './oidc.js';

/** @typedef {Record<string, any>} Row */

export const FLOW_COOKIE = 'sso_flow';
const FLOW_MS = 10 * 60 * 1000;
const SCOPE = 'sso-flow';

/**
 * @param {Record<string, string | undefined>} env
 * @returns {(import('./oidc.js').OidcConfig & {origin: string, label: string}) | null} null: single sign-on is off
 */
export function ssoConfig(env) {
  const issuer = String(env.OIDC_ISSUER || '').trim();
  const clientId = String(env.OIDC_CLIENT_ID || '').trim();
  // never taken from the request, which a caller controls
  const origin = String(env.APP_ORIGIN || '').split(',')[0].trim().replace(/\/+$/, '');
  if (!issuer || !clientId || !origin) return null;
  return {
    issuer, clientId, clientSecret: String(env.OIDC_CLIENT_SECRET || ''), origin,
    redirectUri: origin + '/api/account/sso/callback', insecureOk: !isProduction(env),
    label: String(env.OIDC_LABEL || '').trim().slice(0, 60) || 'Sign in with single sign-on',
  };
}

const cookie = (/** @type {string} */ value, /** @type {Record<string, any>} */ env, /** @type {number} */ seconds) => {
  const secure = env.ACCOUNT_DEV_COOKIES === '1' || env.PORTAL_DEV_COOKIES === '1' ? '' : '; Secure';
  return `${FLOW_COOKIE}=${value}; HttpOnly${secure}; SameSite=Lax; Path=/api/account/sso; Max-Age=${seconds}`;
};

const redirect = (/** @type {string} */ location, /** @type {string} */ setCookie = '') => new Response(null, {
  status: 302,
  headers: { location, 'cache-control': 'no-store', ...(setCookie ? { 'set-cookie': setCookie } : {}) },
});

/**
 * Send the browser to the provider.
 * @param {{env: Record<string, any>, keys: object, now: number}} c
 */
export async function begin({ env, keys, now }) {
  const config = ssoConfig(env);
  if (!config) return null;
  try {
    const provider = await discover(config);
    const flow = newFlow();
    const sealed = encryptJson(keys, SCOPE, { ...flow, until: now + FLOW_MS });
    const value = Buffer.from(JSON.stringify(sealed)).toString('base64url');
    return redirect(authorizationUrl(config, provider, flow), cookie(value, env, FLOW_MS / 1000));
  } catch (e) {
    console.error('[sso]', /** @type {Error} */ (e).message);
    return redirect(config.origin + '/#/login/sso-unavailable');
  }
}

/** The flow this browser started, or null. */
function openFlow(/** @type {object} */ keys, /** @type {string | null} */ value, /** @type {number} */ now) {
  if (!value) return null;
  try {
    const flow = decryptJson(keys, SCOPE, JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    return flow.until > now ? flow : null;
  } catch {
    return null;
  }
}

/** The account this identity signs in to, or why there is none. */
async function accountFor(/** @type {any} */ store, /** @type {Row} */ claims, /** @type {number} */ now) {
  const identity = { issuer: claims.iss, sub: claims.sub };
  let user = await store.getUserBySso(identity.issuer, identity.sub);
  const linked = !!user;
  if (!user) {
    if (claims.email_verified !== true || !claims.email) return { why: 'sso-unverified' };
    user = await store.getUserByEmail(normEmail(claims.email));
    // one account keeps one identity: a second one with the same address is someone else
    if (!user || (user.sso && user.sso.issuer === identity.issuer)) return { why: 'sso-no-access', user };
  }
  if (!(await store.listUserCompanies(user.id)).length) return { why: 'sso-no-access', user };
  if (user.lockedUntil > now) return { why: 'sso-locked', user };
  return { user, identity, linked };
}

/** A session, or the second step for someone who turned two-step sign-in on. */
async function signIn(/** @type {any} */ c, /** @type {string} */ origin, /** @type {Row} */ user) {
  const { store, env, now, meta } = c;
  if (user.totpSecret) {
    const ticket = randomToken(32);
    await store.putTicket({ key: sha256(ticket), userId: user.id, kind: 'mfa', expiresAt: now + TICKET_TTL_MS });
    return redirect(`${origin}/#/sso/${ticket}`);
  }
  await store.updateUser({ ...user, failed: 0, lockedUntil: 0, lastLogin: now });
  await audit(store, { userId: user.id, action: 'account.sso_login' }, now);
  const session = await startSession(store, user, now, meta);
  return redirect(origin + '/', c.sessionCookie(session.sessionId, env, Math.floor((session.expiresAt - now) / 1000)));
}

/**
 * The provider's answer.
 * @param {{store: any, env: Record<string, any>, keys: object, now: number, meta: {ip: string, ua: string},
 *   query: URLSearchParams, flowCookie: string | null,
 *   sessionCookie: (id: string, env: object, seconds: number) => string}} c
 */
export async function complete(c) {
  const config = ssoConfig(c.env);
  if (!config) return null;
  const back = (/** @type {string} */ why) => redirect(`${config.origin}/#/login/${why}`, cookie('', c.env, 0));
  const flow = openFlow(c.keys, c.flowCookie, c.now);
  const code = c.query.get('code') || '';
  if (!flow || !code || !safeEqual(c.query.get('state') || '', flow.state)) return back('sso-expired');
  try {
    const provider = await discover(config);
    const token = await exchangeCode(config, provider, { code, verifier: flow.verifier });
    const claims = await verifyIdToken(config, provider, token, flow.nonce, c.now);
    const found = await accountFor(c.store, claims, c.now);
    if (found.why || !found.user) {
      const who = { userId: found.user?.id, action: 'account.sso_refused', detail: { why: found.why } };
      await audit(c.store, who, c.now);
      return back(found.why || 'sso-no-access');
    }
    const user = found.linked ? found.user : { ...found.user, sso: { ...found.identity, linkedAt: c.now } };
    if (!found.linked) {
      await c.store.updateUser(user);
      await audit(c.store, { userId: user.id, action: 'account.sso_linked' }, c.now);
    }
    return await signIn(c, config.origin, user);
  } catch (e) {
    if (!(e instanceof OidcError)) throw e;
    console.error('[sso]', e.message);
    await audit(c.store, { action: 'account.sso_refused', detail: { why: e.message } }, c.now);
    return back('sso-failed');
  }
}
