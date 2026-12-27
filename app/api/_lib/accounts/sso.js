// @ts-check
// Single sign-on (OpenID Connect, see ACCOUNTS.md). Off unless OIDC_ISSUER, OIDC_CLIENT_ID and APP_ORIGIN are set.
// It only signs in an account that already exists and already belongs to a company: it never creates a user, a
// membership or an invitation. After the link the provider's own id (issuer and subject) is what counts. Lockout and
// two-step sign-in apply as with a password.
// Making the link: nothing shows that whoever made an account can read its address (only a server that sends email asks
// for proof at sign-up, accounts from before 1.0.1 gave none, and an invitation link is in the inviter's hands), so an
// address the provider has verified is not enough. The first time, the person also signs in to the account with its
// password, in the same browser; that sign-in makes the link.
// The state, nonce and PKCE verifier live in an encrypted, short-lived cookie, which ties the answer to the browser
// that asked.
import { safeEqual } from '../portal/crypto.js';
import { encryptJson, decryptJson, isProduction } from './datakey.js';
import { startSession, startSecondStep, audit, normEmail } from './service.js';
import { discover, newFlow, authorizationUrl, exchangeCode, verifyIdToken, OidcError } from './oidc.js';

/** @typedef {Record<string, any>} Row */

export const FLOW_COOKIE = 'sso_flow';
const FLOW_MS = 10 * 60 * 1000;
const SCOPE = 'sso-flow';
/** The identity waiting for the password sign-in that links it. */
export const LINK_COOKIE = 'sso_link';
const LINK_SCOPE = 'sso-link';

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

const cookie = (/** @type {string} */ value, /** @type {Record<string, any>} */ env, /** @type {number} */ seconds,
  name = FLOW_COOKIE, path = '/api/account/sso') => {
  const secure = env.ACCOUNT_DEV_COOKIES === '1' || env.PORTAL_DEV_COOKIES === '1' ? '' : '; Secure';
  return `${name}=${value}; HttpOnly${secure}; SameSite=Lax; Path=${path}; Max-Age=${seconds}`;
};

/** A value only this server can make or read, for a cookie. */
const seal = (/** @type {object} */ keys, /** @type {string} */ scope, /** @type {object} */ value) => (
  Buffer.from(JSON.stringify(encryptJson(keys, scope, value))).toString('base64url')
);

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
    const value = seal(keys, SCOPE, { ...flow, until: now + FLOW_MS });
    return redirect(authorizationUrl(config, provider, flow), cookie(value, env, FLOW_MS / 1000));
  } catch (e) {
    console.error('[sso]', /** @type {Error} */ (e).message);
    return redirect(config.origin + '/#/login/sso-unavailable');
  }
}

/** What a sealed cookie holds, or null when it is missing, forged or out of date. */
function unseal(/** @type {object} */ keys, /** @type {string} */ scope, /** @type {string | null} */ value,
  /** @type {number} */ now) {
  if (!value) return null;
  try {
    const held = decryptJson(keys, scope, JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    return held.until > now ? held : null;
  } catch {
    return null;
  }
}

/**
 * Makes the waiting link once its account has signed in with its password (and second step).
 * @param {{ store: any, keys: object, now: number, linkCookie: string | null, userId: string }} c
 */
export async function linkAfterPassword({ store, keys, now, linkCookie, userId }) {
  const waiting = unseal(keys, LINK_SCOPE, linkCookie, now);
  if (!waiting || waiting.userId !== userId) return;
  const user = await store.getUser(userId);
  // one account keeps one identity, and one identity one account
  if (!user || user.sso?.issuer === waiting.issuer || await store.getUserBySso(waiting.issuer, waiting.sub)) return;
  const linked = await store.changeUser(userId, (/** @type {Row} */ u) => {
    if (u.sso?.issuer === waiting.issuer) return false;
    u.sso = { issuer: waiting.issuer, sub: waiting.sub, linkedAt: now };
    return true;
  });
  if (!linked) return;
  await audit(store, { userId, action: 'account.sso_linked' }, now);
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
    return redirect(`${origin}/#/sso/${await startSecondStep(store, user, now)}`);
  }
  const saved = await store.changeUser(user.id, (/** @type {Row} */ u) => {
    // locked, or two-step sign-in turned on, since the account was looked up
    if (u.lockedUntil > now || u.totpSecret) return false;
    Object.assign(u, { failed: 0, lockedUntil: 0, lastLogin: now });
    return true;
  });
  if (!saved) return redirect(`${origin}/#/login/sso-expired`, cookie('', env, 0));
  await audit(store, { userId: user.id, action: 'account.sso_login' }, now);
  const session = await startSession(store, saved, now, meta);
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
  const flow = unseal(c.keys, SCOPE, c.flowCookie, c.now);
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
    if (found.linked) return await signIn(c, config.origin, found.user);
    const waiting = { ...found.identity, userId: found.user.id, until: c.now + FLOW_MS };
    await audit(c.store, { userId: found.user.id, action: 'account.sso_link_pending' }, c.now);
    return redirect(`${config.origin}/#/login/sso-link`,
      cookie(seal(c.keys, LINK_SCOPE, waiting), c.env, FLOW_MS / 1000, LINK_COOKIE, '/api/account'));
  } catch (e) {
    if (!(e instanceof OidcError)) throw e;
    console.error('[sso]', e.message);
    await audit(c.store, { action: 'account.sso_refused', detail: { why: e.message } }, c.now);
    return back('sso-failed');
  }
}
