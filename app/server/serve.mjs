// Production server for a single host: serves the built app (dist/) and the /api/sign, /api/portal and
// /api/account routes from one process. Listens on 127.0.0.1 only; put it behind
// `tailscale serve` (or another TLS proxy). No dependencies beyond the app's own (pg for the portal).
//   PORT (default 8080), PORTAL_PUBLIC_PORT (off by default: the holder portal alone, for a public address; see
//   PORTAL.md), plus the env vars in SIGNING.md, PORTAL.md and ACCOUNTS.md.
// Refuses to start when NODE_ENV=production and DATA_ENCRYPTION_KEY is missing or malformed.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleSign, toRequest, sendResponse } from '../api/_lib/bridge.js';
import { handlePortal } from '../api/_lib/portal.js';
import { handleAccount, assertAccountConfig } from '../api/_lib/accounts.js';
import { sharedNotifier } from '../api/_lib/notify.js';
import { startReminders } from '../api/_lib/reminders.js';
import { startDeadlineSweep } from '../api/_lib/portal/requestRoutes.js';
import { startNotices } from '../api/_lib/notices/job.js';
import { handleMcp } from '../api/_lib/mcp.js';
import { handleApi } from '../api/_lib/publicApi.js';
import { handlePackagePublic } from '../api/_lib/packagesPublic.js';
import { createPublicPortal, publicPortalConfig } from './public-portal.mjs';

let publicPortal;
try { assertAccountConfig(process.env); publicPortal = publicPortalConfig(process.env); } catch (e) { console.error('Equity Ledger: ' + e.message); process.exit(1); }

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const port = Number(process.env.PORT || 8080);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.jpg': 'image/jpeg' };
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Strict-Transport-Security': 'max-age=31536000',
};

// Scripts run only from this server. The two exceptions are named by their hash: the theme script inside the pages, and
// the Print button of the documents the app opens, which are held to the policy of the page they came from.
const hashOf = (code) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`;
const inlineScripts = ['index.html', 'portal.html'].flatMap((name) => {
  let html = ''; try { html = readFileSync(join(root, name), 'utf8'); } catch { /* not built: nothing to serve either */ }
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => hashOf(m[1]));
});
const PAGE_POLICY = `script-src ${["'self'", "'wasm-unsafe-eval'", ...new Set(inlineScripts), "'unsafe-hashes'", hashOf('print()')].join(' ')}; object-src 'none'; base-uri 'none'`;

function serveStatic(req, res) {
  let path; try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (path.includes('\0')) throw new Error('bad path'); }
  catch { res.statusCode = 400; return res.end('Bad request'); } // a malformed address must not stop the server
  let file = normalize(join(root, path === '/' ? 'index.html' : path));
  if (!file.startsWith(root.replace(/[\\/]$/, '') + sep) && file !== root) { res.statusCode = 403; return res.end(); }
  let st; try { st = statSync(file); if (st.isDirectory()) { file = join(file, 'index.html'); st = statSync(file); } }
  catch { res.statusCode = 404; return res.end('Not found'); }
  res.writeHead(200, { ...SECURITY, ...(extname(file) === '.html' ? { 'Content-Security-Policy': PAGE_POLICY } : {}), 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Content-Length': st.size,
    'Cache-Control': file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  // pipeline closes the file when the visitor leaves early
  pipeline(createReadStream(file), res, () => {});
}

const failed = (res, e) => {
  console.error(e);
  if (res.headersSent) return res.destroy();
  res.statusCode = 500;
  res.end('Server error');
};

http.createServer(async (req, res) => {
  // A proxy adds the address it saw at the end of X-Forwarded-For; anything before that was written by the visitor.
  // The rate limits read the first entry, so keep only the last one.
  if (req.headers['x-forwarded-for']) req.headers['x-forwarded-for'] = String(req.headers['x-forwarded-for']).split(',').pop().trim();
  // package share links: the one public route besides the app itself (see PACKAGES.md)
  if (/^\/p(\/|$)/.test(req.url)) {
    try { return await sendResponse(res, await handlePackagePublic(toRequest(req), process.env)); }
    catch (e) { return failed(res, e); }
  }
  const portal = req.url.startsWith('/api/portal'), sign = req.url.startsWith('/api/sign'), account = req.url.startsWith('/api/account'), mcp = /^\/api\/mcp(\/|\?|$)/.test(req.url);
  if (req.url.startsWith('/api/v1/')) {
    try { return await sendResponse(res, await handleApi(toRequest(req), process.env)); }
    catch (e) { return failed(res, e); }
  }
  if (!portal && !sign && !account && !mcp) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
    return serveStatic(req, res);
  }
  try { await sendResponse(res, await (mcp ? handleMcp : account ? handleAccount : portal ? handlePortal : handleSign)(toRequest(req), process.env)); }
  catch (e) { failed(res, e); }
}).listen(port, '127.0.0.1', () => console.log(`Equity Ledger on http://127.0.0.1:${port}`));

if (publicPortal) createPublicPortal({ root, env: process.env, origin: publicPortal.origin })
  .listen(publicPortal.port, '127.0.0.1', () => console.log(`Holder portal only (${publicPortal.origin}) on http://127.0.0.1:${publicPortal.port}`));

// Daily reminder emails (PORTAL.md, "Reminders"). Does nothing while email is off.
// Vesting, offers, statements, announcements and scheduled reports (NOTICES.md) run on the same timer.
const notices = startNotices(process.env);
const reminders = startReminders(process.env, { also: notices.run });
// Cancels exercise requests whose payment deadline has passed (PORTAL.md, "Exercise and payment").
startDeadlineSweep(process.env);

// Send any notification still being held, and let a reminder being sent finish, before a restart ends the process.
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => {
  await Promise.race([Promise.all([reminders.stop(), notices.stop(), sharedNotifier(process.env)?.flush()]), new Promise((r) => setTimeout(r, 15000))]).catch(() => {});
  process.exit(0);
});
