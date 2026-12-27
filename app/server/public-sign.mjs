// SignuDoc's signing pages on their own listener, for putting them on the internet (through a Cloudflare Tunnel) while
// the rest of SignuDoc stays private; see SIGNING.md, "Signing from outside". It is an allowlist: the signer and
// download pages, their assets and the signer's own API calls. Sign-in, sign-up, setup, the dashboard, templates and
// the admin, v1 and internal APIs have no route here. Only the headers named below go on to SignuDoc, the only cookie
// is the signer's passed-check cookie, and the visitor's address is the one Cloudflare saw (CF-Connecting-IP).
import http from 'node:http';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream';

const T = '[A-Za-z0-9_-]{1,128}';
const SMALL = 64 * 1024, LARGE = 21 * 1024 * 1024; // LARGE: a submission with drawn signatures; SignuDoc's own limit
const UPSTREAM_IDLE_MS = 90000;
// The last signer's Finish is answered only after SignuDoc has sent every completion email, so these calls may stay
// silent far longer. (Cloudflare has its own, shorter limit; see SIGNING.md.)
const FINISH_IDLE_MS = 10 * 60000;
const FINISH = new RegExp(`^/api/signing/(${T}/(submit|approve)|provider/return)$`);
const get = (re) => ({ methods: ['GET', 'HEAD'], re: new RegExp(`^${re}$`) });
const post = (re, max = SMALL) => ({ methods: ['POST'], re: new RegExp(`^${re}$`), max });
const ROUTES = [
  get(`/sign/${T}(/done)?`), get(`/embed/sign/${T}(/done)?`), get(`/download/${T}`),
  get(`/api/signing/${T}(/document)?`), get('/api/signing/provider/return'), get(`/api/download/${T}`), get('/api/brand/logo'),
  post(`/api/signing/${T}/(submit|provider/start)`, LARGE),
  post(`/api/signing/${T}/(approve|decline|consent|fit|verify|verify/email-code)`),
  post(`/api/download/${T}/renew`),
  get('/(signer-privacy|terms|privacy|accessibility|electronic-signatures)'),
  get('/icon\\.svg'), get('/pdfjs/[0-9.]+/(legacy/build|standard_fonts)/[A-Za-z0-9_-][A-Za-z0-9_.-]*'),
  // build output: names may carry ~ @ and, percent-encoded, the brackets of a route folder
  get('/_next/static(/([A-Za-z0-9_.~@-]|%5[BbDd]|%40)+)+'),
];
// where a sender's email links to: not reachable here, so say where to go (never the internal address itself)
const SENDER_PAGE = new RegExp(`^/envelopes/${T}(/review)?$`);
const SENDER_TEXT = 'This page is for the person who sent the document. Sign in on your organization\'s internal SignuDoc address to see it.\n';

// Only a plain path: no //, no . or .. segment, no backslash, NUL, and no percent-encoding outside the build output.
export function safePath(path) {
  if (!path.startsWith('/') || path.length > 2048) return false;
  const statics = path.startsWith('/_next/static/');
  if (!(statics ? /^[A-Za-z0-9_.~@%/-]+$/ : /^[A-Za-z0-9_.~/-]+$/).test(path)) return false;
  return !path.slice(1).split('/').some((s, _, all) => s === '.' || s === '..' || (s === '' && all.length > 1));
}
export function publicRoute(method, path) {
  if (!safePath(path)) return null;
  return ROUTES.find((r) => r.methods.includes(method) && r.re.test(path)) || null;
}

const PASS = ['accept', 'accept-encoding', 'accept-language', 'cache-control', 'content-type', 'if-modified-since', 'if-none-match', 'if-range', 'origin', 'range', 'referer',
  'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user', 'user-agent', 'rsc', 'next-router-prefetch', 'next-router-segment-prefetch', 'next-router-state-tree', 'next-url'];
const DROP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'server', 'x-powered-by', 'set-cookie']);
const COOKIE = /^sd_v_[0-9a-f]{16}=/;
export const signerCookies = (header) => String(header || '').split(';').map((c) => c.trim()).filter((c) => COOKIE.test(c)).join('; ');

// -> { origin, host, upstream, internalHosts }. Throws on a missing or half-made configuration.
export function publicSignConfig(env = process.env) {
  let u; try { u = new URL(env.PUBLIC_SIGN_URL); } catch { u = null; }
  if (u?.protocol !== 'https:' || u.pathname !== '/' || u.search || u.username) throw new Error('PUBLIC_SIGN_URL must be the public https address of the signing pages, with no path.');
  const up = new URL(env.EDGE_SIGNUDOC_URL || 'http://127.0.0.1:3000');
  if (up.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(up.hostname)) throw new Error('EDGE_SIGNUDOC_URL must be SignuDoc on this machine (http://127.0.0.1:3000).');
  let internal = null; try { internal = new URL(env.EDGE_INTERNAL_URL).hostname; } catch { /* optional */ }
  return { origin: u.origin, host: u.host, upstream: up, internalHosts: internal ? [internal] : [] };
}

export function createPublicSign({ origin, host, upstream, internalHosts = [] }, { log = console.error, idleMs = UPSTREAM_IDLE_MS, finishIdleMs = FINISH_IDLE_MS } = {}) {
  // A redirect SignuDoc built from the request can name an internal address; point it back at the public one.
  const location = (value) => {
    let u; try { u = new URL(value, origin); } catch { return null; }
    const h = u.hostname.toLowerCase();
    const internal = h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.ts.net') || internalHosts.includes(h) || u.host === host;
    return internal ? origin + u.pathname + u.search + u.hash : value;
  };
  const answer = (req, res, status, text, extra = {}) => {
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-robots-tag': 'noindex, nofollow', ...(req.complete ? {} : { connection: 'close' }), ...extra });
    res.end(req.method === 'HEAD' ? undefined : text);
    if (!req.complete) req.resume();
  };

  function serve(req, res) {
    const at = req.url.indexOf('?'), path = at < 0 ? req.url : req.url.slice(0, at);
    const asked = String(req.headers.host || '').toLowerCase();
    // the health check: from this machine only. The tunnel also connects from here, but with its own Host and CF- headers.
    if (path === '/healthz' && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(asked) && !Object.keys(req.headers).some((h) => h.startsWith('cf-') || h.startsWith('x-forwarded-'))) return answer(req, res, 200, 'ok\n');
    if (asked !== host && asked !== `${host}:443`) return answer(req, res, 404, 'Not found\n');
    const address = String(req.headers['cf-connecting-ip'] || '');
    if (!isIP(address) || address.includes('%')) return answer(req, res, 400, 'Bad request\n');
    const read = req.method === 'GET' || req.method === 'HEAD';
    // the logo on every signer page links here
    if (read && path === '/') return answer(req, res, 200, 'Use the link in your email to open your document.\n');
    if (read && path === '/robots.txt') return answer(req, res, 200, 'User-agent: *\nDisallow: /\n');
    if (read && safePath(path) && SENDER_PAGE.test(path)) return answer(req, res, 404, SENDER_TEXT);
    const route = publicRoute(req.method, path);
    if (!route || req.url.includes('#')) return answer(req, res, 404, 'Not found\n');

    const headers = { host, 'x-forwarded-proto': 'https', 'x-forwarded-for': address };
    for (const h of PASS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
    const cookie = signerCookies(req.headers.cookie);
    if (cookie) headers.cookie = cookie;
    const declared = req.headers['content-length'];
    if (!read) {
      if (Number(declared) > route.max) return answer(req, res, 413, 'Request too large\n');
      if (declared !== undefined) headers['content-length'] = declared;
      else headers['transfer-encoding'] = 'chunked';
    }

    const unavailable = 'Signing is not available right now. Please try again shortly.\n';
    const pass = (back) => {
      const h = {};
      for (const [k, v] of Object.entries(back.headers)) if (!DROP.has(k) && !k.startsWith('x-middleware-')) h[k] = v;
      const cookies = (back.headers['set-cookie'] || []).filter((c) => COOKIE.test(c));
      if (cookies.length) h['set-cookie'] = cookies;
      if (h.location !== undefined) { const to = location(h.location); if (to === null) delete h.location; else h.location = to; }
      res.writeHead(back.statusCode, h);
      pipeline(back, res, () => {}); // ends both when either side stops
    };
    const out = http.request({ host: upstream.hostname, port: upstream.port || 80, method: req.method, path: req.url, headers, agent: false }, (back) => {
      // thrown here, outside the request handler, it would end the process and the mail relay with it
      try { pass(back); } catch (e) { log('[public sign] SignuDoc:', e.code || e.name); answer(req, res, 502, unavailable); back.destroy(); }
    });
    out.setTimeout(FINISH.test(path) ? finishIdleMs : idleMs, () => out.destroy(new Error('timed out')));
    out.on('error', (e) => {
      if (res.writableEnded || res.destroyed) return;
      log('[public sign] SignuDoc:', e.code || e.message); // never the path: it holds the signer's token
      answer(req, res, e.message === 'timed out' ? 504 : 502, unavailable);
    });
    res.on('close', () => { if (!res.writableFinished) out.destroy(); }); // the visitor left
    if (read) return out.end();
    let n = 0;
    req.on('data', (c) => {
      if (n > route.max) return; // already refused: take the rest and drop it
      n += c.length;
      if (n > route.max) { answer(req, res, 413, 'Request too large\n'); out.destroy(); return; }
      if (!out.destroyed && !out.write(c)) { req.pause(); out.once('drain', () => req.resume()); }
    });
    req.on('end', () => { if (!out.destroyed) out.end(); });
    req.on('error', () => out.destroy());
  }

  const server = http.createServer((req, res) => {
    try { serve(req, res); } catch (e) { log('[public sign]', e?.code || e?.name); answer(req, res, 500, 'Something went wrong.\n'); }
  });
  server.headersTimeout = 10000; server.requestTimeout = 120000;
  return server;
}
