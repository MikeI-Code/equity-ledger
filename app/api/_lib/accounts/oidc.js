// @ts-check
// The OpenID Connect protocol: discovery, the authorization code exchange with PKCE, and the checks on the ID token.
// node:crypto verifies the signature; only RS256 and ES256 are accepted, so "none" and shared-secret algorithms
// never are. Every request to the provider has a time limit and a size limit and follows no redirect.
// Who the token is for in this app is decided in sso.js.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { randomToken } from '../portal/crypto.js';

/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} OidcConfig
 * @property {string} issuer
 * @property {string} clientId
 * @property {string} clientSecret '' for a public client
 * @property {string} redirectUri
 * @property {boolean} insecureOk plain http to this machine, never in production
 */

const TIMEOUT_MS = 8000;
const MAX_REPLY = 256 * 1024;
const SKEW_S = 60;
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

export class OidcError extends Error {}

const refuse = (/** @type {string} */ why) => new OidcError(why);

/**
 * @param {string} address
 * @param {OidcConfig} config
 * @returns {string} the address, when it may be used
 */
export function safeAddress(address, config) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw refuse('the provider gave an address that is not a URL');
  }
  const local = config.insecureOk && url.protocol === 'http:' && LOOPBACK.includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw refuse('the provider address must use https');
  return url.href;
}

async function readJson(/** @type {string} */ address, /** @type {OidcConfig} */ config,
  /** @type {RequestInit} */ init = {}) {
  const url = safeAddress(address, config);
  let response;
  let text;
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    text = await response.text();
  } catch (e) {
    throw refuse('the provider could not be reached: ' + /** @type {Error} */ (e).message);
  }
  if (!response.ok) throw refuse('the provider answered ' + response.status);
  if (text.length > MAX_REPLY) throw refuse('the provider answer is too large');
  try {
    return JSON.parse(text);
  } catch {
    throw refuse('the provider answer is not JSON');
  }
}

/**
 * @param {OidcConfig} config
 * @returns {Promise<Row>} the provider's discovery document
 */
export async function discover(config) {
  const base = config.issuer.replace(/\/$/, '');
  const found = await readJson(base + '/.well-known/openid-configuration', config);
  if (found.issuer !== config.issuer) throw refuse('the discovery document names another issuer');
  for (const name of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    safeAddress(String(found[name] || ''), config);
  }
  return found;
}

/** The values one sign-in is bound to. */
export const newFlow = () => ({ state: randomToken(32), nonce: randomToken(32), verifier: randomToken(48) });

/**
 * @param {OidcConfig} config
 * @param {Row} provider discovery document
 * @param {{state: string, nonce: string, verifier: string}} flow
 * @returns {string} where to send the browser
 */
export function authorizationUrl(config, provider, flow) {
  const url = new URL(provider.authorization_endpoint);
  const query = {
    response_type: 'code', client_id: config.clientId, redirect_uri: config.redirectUri, scope: 'openid email',
    state: flow.state, nonce: flow.nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
  };
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.href;
}

/**
 * @param {OidcConfig} config
 * @param {Row} provider
 * @param {{code: string, verifier: string}} grant
 * @returns {Promise<string>} the ID token
 */
export async function exchangeCode(config, provider, { code, verifier }) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: config.redirectUri, client_id: config.clientId,
    code_verifier: verifier,
  });
  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  const methods = provider.token_endpoint_auth_methods_supported || ['client_secret_basic'];
  if (config.clientSecret && methods.includes('client_secret_basic')) {
    const pair = `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`;
    headers.authorization = 'Basic ' + Buffer.from(pair).toString('base64');
  } else if (config.clientSecret) {
    form.set('client_secret', config.clientSecret);
  }
  const reply = await readJson(provider.token_endpoint, config, { method: 'POST', headers, body: form.toString() });
  if (typeof reply.id_token !== 'string') throw refuse('the provider sent no ID token');
  return reply.id_token;
}

const decodePart = (/** @type {string} */ part) => {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw refuse('the ID token is not readable');
  }
};

const KEY_TYPES = /** @type {Record<string, string>} */ ({ RS256: 'RSA', ES256: 'EC' });

function signatureOk(/** @type {string} */ alg, /** @type {Row} */ jwk, /** @type {string[]} */ parts) {
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    const data = Buffer.from(parts[0] + '.' + parts[1]);
    const signature = Buffer.from(parts[2], 'base64url');
    if (alg === 'ES256') return verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    return verify('sha256', data, key, signature);
  } catch {
    throw refuse('the provider key cannot be used');
  }
}

async function signingKey(/** @type {OidcConfig} */ config, /** @type {Row} */ provider, /** @type {Row} */ head) {
  const { keys } = await readJson(provider.jwks_uri, config);
  const fitting = (Array.isArray(keys) ? keys : []).filter((k) => k.kty === KEY_TYPES[head.alg]
    && (!head.kid || k.kid === head.kid) && (!k.use || k.use === 'sig') && (!k.alg || k.alg === head.alg));
  if (fitting.length !== 1) throw refuse('the provider has no single key for this token');
  return fitting[0];
}

/** What is wrong with the claims, or ''. */
function claimProblem(/** @type {Row} */ claims, /** @type {OidcConfig} */ config, /** @type {string} */ nonce,
  /** @type {number} */ seconds) {
  const audiences = [claims.aud].flat();
  const checks = [
    [claims.iss === config.issuer, 'another issuer made this token'],
    [audiences.includes(config.clientId), 'the token is for another application'],
    [audiences.length === 1 || claims.azp === config.clientId, 'the token is for several applications'],
    [claims.azp === undefined || claims.azp === config.clientId, 'another application asked for this token'],
    [Number.isFinite(claims.exp) && claims.exp > seconds - SKEW_S, 'the token has expired'],
    [Number.isFinite(claims.iat) && claims.iat < seconds + 300, 'the token is dated in the future'],
    [claims.nbf === undefined || claims.nbf <= seconds + SKEW_S, 'the token is not valid yet'],
    [claims.nonce === nonce, 'the token belongs to another sign-in'],
    [typeof claims.sub === 'string' && !!claims.sub && claims.sub.length <= 255, 'the token names nobody'],
  ];
  return String(checks.find(([ok]) => !ok)?.[1] || '');
}

/**
 * The claims of an ID token whose signature and claims hold.
 * @param {OidcConfig} config
 * @param {Row} provider
 * @param {string} token
 * @param {string} nonce the one this sign-in was started with
 * @param {number} now milliseconds
 * @returns {Promise<Row>}
 */
export async function verifyIdToken(config, provider, token, nonce, now) {
  const parts = token.split('.');
  if (parts.length !== 3) throw refuse('the ID token is not readable');
  const head = decodePart(parts[0]);
  if (!Object.hasOwn(KEY_TYPES, head.alg)) throw refuse('the token is signed in a way that is not accepted');
  if (!signatureOk(head.alg, await signingKey(config, provider, head), parts)) {
    throw refuse('the token signature is wrong');
  }
  const claims = decodePart(parts[1]);
  const problem = claimProblem(claims, config, nonce, Math.floor(now / 1000));
  if (problem) throw refuse(problem);
  return claims;
}
