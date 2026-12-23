// Local stand-in for the Vercel function: node server/dev-bridge.mjs  (no dependencies).
// Serves the same /api/sign/*, /api/portal/* and /api/account/* routes on http://127.0.0.1:8787 (vite.config.js proxies /api to it).
// Reads SIGNUDOC_URL, SIGNUDOC_API_KEY, SIGNUDOC_WEBHOOK_SECRET, APP_ORIGIN from the environment
// or from app/.env.local (KEY=value lines).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleSign, toRequest, sendResponse } from '../api/_lib/bridge.js';
import { handlePortal } from '../api/_lib/portal.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handleMcp } from '../api/_lib/mcp.js';
import { handleApi } from '../api/_lib/publicApi.js';
import { handlePackagePublic } from '../api/_lib/packagesPublic.js';

for (const f of ['.env', '.env.local']) {
  try {
    for (const line of readFileSync(fileURLToPath(new URL('../' + f, import.meta.url)), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no file */ }
}
process.env.APP_ORIGIN ||= 'http://localhost:5173';

const port = Number(process.env.BRIDGE_PORT || 8787);
http.createServer(async (req, res) => {
  if (/^\/p(\/|$)/.test(req.url)) { try { return await sendResponse(res, await handlePackagePublic(toRequest(req), process.env)); } catch (e) { res.statusCode = 500; return res.end('Server error'); } }
  if (req.url.startsWith('/api/v1/')) {
    try { return await sendResponse(res, await handleApi(toRequest(req), process.env)); }
    catch (e) { res.statusCode = 500; return res.end('Server error'); }
  }
  const portal = req.url.startsWith('/api/portal'), account = req.url.startsWith('/api/account'), mcp = /^\/api\/mcp(\/|\?|$)/.test(req.url);
  if (!portal && !account && !mcp && !req.url.startsWith('/api/sign')) { res.statusCode = 404; return res.end('Not found'); }
  try { await sendResponse(res, await (mcp ? handleMcp : account ? handleAccount : portal ? handlePortal : handleSign)(toRequest(req), process.env)); }
  catch (e) { res.statusCode = 500; res.end(String(e.message || e)); }
}).listen(port, '127.0.0.1', () => console.log(`signing bridge on http://127.0.0.1:${port}  (SignuDoc: ${process.env.SIGNUDOC_URL || 'NOT SET'}, key: ${process.env.SIGNUDOC_API_KEY ? 'set' : 'NOT SET'}, app origin: ${process.env.APP_ORIGIN})`));
