// The holder portal on its own listener, for putting it on the internet while the rest of the app stays private
// (see PORTAL.md, "A public portal"). It is an allowlist: the holder page, its built assets and the holder's own API
// calls. The admin app, sign-up, company data, publishing, invitations, MCP and share links have no route here, so a
// tunnel pointed at this port cannot reach them whatever Host, path or header a visitor sends.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, createReadStream } from 'node:fs';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { sendResponse } from '../api/_lib/bridge.js';
import { handlePortal } from '../api/_lib/portal.js';

const MAX_BODY = 64 * 1024; // the largest holder call is a password or a short note; a file goes through UPLOAD instead
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const ID = '[A-Za-z0-9_-]{1,80}';
const ROUTES = [
  ['GET', /^\/me$/],
  ['POST', /^\/(login|logout|invite\/inspect|invite\/accept|password\/forgot|password\/reset|2fa\/email\/start|2fa\/email\/enable|2fa\/start|2fa\/enable|2fa\/disable|requests|notices\/choices)$/],
  ['POST', new RegExp(`^/requests/${ID}/(cancel|payment)$`)],
  ['POST', /^\/requests\/quote$/],
  ['POST', new RegExp(`^/offers/${ID}$`)],
  ['POST', new RegExp(`^/sign/envelopes/${ID}/embed-link$`)],
  ['GET', new RegExp(`^/sign/envelopes/${ID}/files/(signed|certificate)$`)],
];
ROUTES.push(['GET', new RegExp(`^/rooms/${ID}/files/${ID}$`)]);
ROUTES.push(['POST', new RegExp(`^/tenders/${ID}/election$`)]);
ROUTES.push(['GET', /^\/beneficiaries$/], ['POST', /^\/beneficiaries$/]);
ROUTES.push(['POST', /^\/uploads$/], ['POST', new RegExp(`^/uploads/${ID}/withdraw$`)]);
const UPLOAD = '/uploads';
export const holderRoute = (method, path) => ROUTES.some(([m, re]) => m === method && re.test(path));

// -> { port, origin } when a public portal is configured, else null. Throws on a half-made configuration.
export function publicPortalConfig(env = process.env) {
  if (!String(env.PORTAL_PUBLIC_PORT || '').trim()) return null;
  const port = Number(env.PORTAL_PUBLIC_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === Number(env.PORT || 8080)) throw new Error('PORTAL_PUBLIC_PORT must be a free port, different from PORT.');
  let u; try { u = new URL(env.PORTAL_URL); } catch { u = null; }
  if (u?.protocol !== 'https:') throw new Error('PORTAL_PUBLIC_PORT needs PORTAL_URL, the public https address of the holder portal.');
  return { port, origin: u.origin };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0, over = false;
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { if (!over) { over = true; chunks.length = 0; resolve(null); } } else chunks.push(c); });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

export function createPublicPortal({ root, env = process.env, origin, handler = handlePortal }) {
  const html = readFileSync(join(root, 'portal.html'));
  const inline = [...html.toString('utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  let sign = "'none'"; try { sign = new URL(env.SIGNUDOC_PUBLIC_URL || env.SIGNUDOC_URL).origin; } catch { /* signing is not set up */ }
  const security = {
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-robots-tag': 'noindex, nofollow',
    'strict-transport-security': 'max-age=31536000',
    'content-security-policy': `default-src 'self'; script-src ${["'self'", ...inline].join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src ${sign}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  };
  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => { res.writeHead(status, { ...security, 'content-type': type, 'cache-control': 'no-store', ...extra }); res.end(res.req.method === 'HEAD' ? undefined : body); };
  const fail = (res, status, code, message) => send(res, status, JSON.stringify({ error: { code, message } }), 'application/json; charset=utf-8', status === 413 ? { connection: 'close' } : {});

  async function serve(req, res) {
    const [path] = req.url.split('?');
    const read = req.method === 'GET' || req.method === 'HEAD';
    // cookies are Secure, so a plain-http visit could never sign in
    if (req.headers['x-forwarded-proto'] === 'http') return send(res, 308, '', undefined, { location: origin + (path === '/portal.html' ? path : '/') });

    if (path.startsWith('/api/')) {
      const route = path.startsWith('/api/portal/') ? path.slice('/api/portal'.length) : '';
      if (!holderRoute(req.method, route)) return fail(res, 404, 'not_found', 'No such route.');
      // A file is passed on as a stream: the portal code checks the session first and stops reading at its size limit.
      const upload = route === UPLOAD;
      const body = read ? undefined : upload ? Readable.toWeb(req) : await readBody(req);
      if (body === null) return fail(res, 413, 'payload_too_large', 'Request too large.');
      // Only these headers go on: no Authorization or company header, and the address is the one Cloudflare saw
      // (it always overwrites CF-Connecting-IP), never the X-Forwarded-For a visitor can write.
      const headers = { host: new URL(origin).host, 'x-forwarded-proto': 'https', 'x-forwarded-for': String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '') };
      for (const h of ['content-type', 'origin', 'cookie', 'sec-fetch-site', ...(upload ? ['content-length', 'x-file-name', 'x-file-note'] : [])]) if (req.headers[h]) headers[h] = String(req.headers[h]);
      const response = await handler(new Request(origin + path, { method: req.method, headers, body, ...(upload ? { duplex: 'half' } : {}) }), env);
      // Refused before the whole file arrived: throw the rest away as it comes, so the sender gets the answer and not a
      // broken connection. Nothing is kept, and Node ends any request after five minutes.
      if (upload && !req.complete) { req.removeAllListeners('data'); req.resume(); }
      for (const [k, v] of Object.entries(security)) if (!response.headers.has(k)) res.setHeader(k, v);
      return sendResponse(res, response);
    }
    if (!read) return fail(res, 405, 'method_not_allowed', 'Not allowed.');
    if (path === '/' || path === '/portal.html') return send(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-cache' });
    if (path === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n');
    if (/^\/assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(path)) {
      const file = join(root, path); let st; try { st = statSync(file); } catch { /* missing */ }
      if (st?.isFile()) {
        res.writeHead(200, { ...security, 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'public, max-age=31536000, immutable' });
        return req.method === 'HEAD' ? res.end() : createReadStream(file).on('error', () => res.destroy()).pipe(res);
      }
    }
    return send(res, 404, 'Not found');
  }
  return http.createServer((req, res) => {
    serve(req, res).catch((e) => { console.error('[public portal]', e?.message); if (res.headersSent) res.destroy(); else fail(res, 500, 'internal_error', 'Something went wrong.'); });
  });
}
