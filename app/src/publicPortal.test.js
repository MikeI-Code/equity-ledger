// node src/publicPortal.test.js : the internet-facing holder portal (server/public-portal.mjs) and the main server's
// handling of hostile requests. Starts the real server on two local ports with throwaway JSON stores.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holderRoute, publicPortalConfig, createPublicPortal } from '../server/public-portal.mjs';
import { handlePortal } from '../api/_lib/portal.js';
import { handleSign, portalEmbedLink } from '../api/_lib/bridge.js';
import { MemoryStore } from '../api/_lib/portal/store.js';

let failed = 0;
const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failed++; };
const eq = (a, b, msg) => assert(JSON.stringify(a) === JSON.stringify(b), msg + (JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`));
const ORIGIN = 'https://portal.test', TOKEN = 'test-admin-token-0123456789';
// raw request: fetch() would tidy up the hostile paths and refuse to set some headers
const raw = (port, method, path, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, text: t, json: j }); }); });
  r.on('error', reject); if (body !== undefined) r.write(typeof body === 'string' ? body : JSON.stringify(body)); r.end();
});
const J = { 'content-type': 'application/json', origin: ORIGIN };
const listen = (s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)));

// ---- configuration
eq(publicPortalConfig({}), null, 'off unless PORTAL_PUBLIC_PORT is set');
eq(publicPortalConfig({ PORTAL_PUBLIC_PORT: '8081', PORTAL_URL: ORIGIN + '/' }), { port: 8081, origin: ORIGIN }, 'port and origin');
for (const bad of [{ PORTAL_PUBLIC_PORT: '8081' }, { PORTAL_PUBLIC_PORT: '8081', PORTAL_URL: 'http://portal.test' }, { PORTAL_PUBLIC_PORT: '8080', PORTAL_URL: ORIGIN }, { PORTAL_PUBLIC_PORT: 'x', PORTAL_URL: ORIGIN }]) {
  let threw = false; try { publicPortalConfig(bad); } catch { threw = true; } assert(threw, 'refuses ' + JSON.stringify(bad));
}
// ---- the allowlist
for (const [m, p] of [['GET', '/me'], ['POST', '/login'], ['POST', '/invite/accept'], ['POST', '/requests'], ['POST', '/requests/xr_1/cancel'], ['GET', '/sign/envelopes/e1/files/signed']]) assert(holderRoute(m, p), `holder: ${m} ${p}`);
for (const [m, p] of [['POST', '/publish'], ['POST', '/invites'], ['POST', '/revoke'], ['GET', '/admin/status'], ['GET', '/requests'], ['POST', '/requests/xr_1/decide'], ['POST', '/login/../publish'], ['POST', '/publish/'], ['POST', '/%70ublish'], ['PUT', '/me']]) assert(!holderRoute(m, p), `no route: ${m} ${p}`);

const dir = mkdtempSync(join(tmpdir(), 'el-portal-'));
const root = join(dir, 'dist'); mkdirSync(join(root, 'assets'), { recursive: true });
writeFileSync(join(root, 'portal.html'), '<!doctype html><script>var a = 1</script><script type="module" src="./assets/p.js"></script>');
writeFileSync(join(root, 'index.html'), 'ADMIN APP'); writeFileSync(join(root, 'assets', 'p.js'), 'export {}');
try {
  // ---- a holder's whole visit, through the public listener
  const env = { NODE_ENV: 'production', PORTAL_ADMIN_TOKEN: TOKEN, PORTAL_URL: ORIGIN, SIGNUDOC_URL: 'https://sign.test' };
  const store = new MemoryStore(); const seen = [];
  const server = createPublicPortal({ root, env, origin: ORIGIN, handler: (req, e) => { seen.push(req); return handlePortal(req, e, { store }); } });
  const port = await listen(server);
  const admin = (path, body) => handlePortal(new Request('http://127.0.0.1/api/portal' + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN }, body: JSON.stringify(body) }), env, { store });
  await admin('/publish', { snapshots: [{ holderId: 'h1', snapshot: { holder: { id: 'h1', name: 'Test Investor' }, company: { name: 'Test Co' } } }] });
  const inv = await (await admin('/invites', { holderId: 'h1', email: 'investor@example.com', name: 'Test Investor' })).json();
  assert(inv.link.startsWith(ORIGIN + '/portal.html#invite='), 'invitation links use the public address');
  const accepted = await raw(port, 'POST', '/api/portal/invite/accept', { headers: J, body: { token: inv.token, password: 'a-long-password' } });
  const cookie = String(accepted.headers['set-cookie']?.[0] || '');
  assert(accepted.status === 200 && /HttpOnly; Secure; SameSite=Lax/.test(cookie), 'accepts an invitation and sets a secure cookie');
  const me = await raw(port, 'GET', '/api/portal/me', { headers: { cookie: cookie.split(';')[0] } });
  eq([me.status, me.json?.snapshot?.holder?.name], [200, 'Test Investor'], 'the holder sees their own holdings');
  eq((await raw(port, 'GET', '/api/portal/me')).status, 401, 'nothing without signing in');
  eq((await raw(port, 'POST', '/api/portal/login', { headers: { ...J, origin: 'https://evil.test' }, body: {} })).json?.error?.code, 'forbidden_origin', 'another site cannot use it');

  // ---- nothing else is reachable, even with the admin token or a forged Host
  seen.length = 0;
  for (const [m, p] of [['POST', '/api/portal/publish'], ['POST', '/api/portal/invites'], ['POST', '/api/portal/revoke'], ['GET', '/api/portal/admin/status'], ['GET', '/api/portal/requests'], ['POST', '/api/portal/requests/xr_1/decide'], ['POST', '/api/portal/login/../publish'], ['POST', '/api/portal/%70ublish'], ['GET', '/api/account/config'], ['POST', '/api/account/signup'], ['POST', '/api/mcp'], ['GET', '/api/sign/config'], ['GET', '/p/abc'], ['GET', '/index.html'], ['GET', '/assets/../index.html'], ['GET', '/assets/%2e%2e/index.html'], ['GET', '//api/account/config']]) {
    const r = await raw(port, m, p, { headers: { ...J, authorization: 'Bearer ' + TOKEN, host: 'app.test' }, ...(m === 'POST' ? { body: {} } : {}) });
    assert(r.status === 404 && !/ADMIN APP/.test(r.text), `404: ${m} ${p}`);
  }
  eq(seen.length, 0, 'and none of those reached the portal code');

  // ---- headers a visitor controls
  await raw(port, 'POST', '/api/portal/login', { headers: { ...J, authorization: 'Bearer ' + TOKEN, 'x-company-id': 'c1', 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1', 'cf-connecting-ip': '203.0.113.7' }, body: { email: 'a@b.co', password: 'x' } });
  const h = seen.at(-1).headers;
  eq([h.get('x-forwarded-for'), h.get('authorization'), h.get('x-company-id'), h.get('x-real-ip')], ['203.0.113.7', null, null, null], 'the address is the one Cloudflare saw; admin headers are dropped');
  let last; for (let i = 0; i < 31; i++) last = await raw(port, 'POST', '/api/portal/login', { headers: { ...J, 'x-forwarded-for': `10.0.0.${i}`, 'cf-connecting-ip': '203.0.113.8' }, body: { email: 'nobody@example.com', password: 'wrong' } });
  eq(last.status, 429, 'changing X-Forwarded-For does not get around the sign-in limit');
  eq((await raw(port, 'POST', '/api/portal/login', { headers: J, body: 'x'.repeat(70000) })).status, 413, 'a large body is refused');

  // ---- the page
  const page = await raw(port, 'GET', '/'); const csp = page.headers['content-security-policy'];
  assert(page.status === 200 && /assets\/p\.js/.test(page.text), 'the portal is the front page');
  assert(/script-src 'self' 'sha256-[^']+';/.test(csp) && /frame-src https:\/\/sign\.test;/.test(csp) && /frame-ancestors 'none'/.test(csp), 'a strict content security policy');
  const plain = await raw(port, 'GET', '/', { headers: { 'x-forwarded-proto': 'http' } });
  eq([plain.status, plain.headers.location], [308, ORIGIN + '/'], 'plain http goes to https');
  eq((await raw(port, 'GET', '/%E0%A4%A')).status, 404, 'a malformed address is a 404');
  server.close();

  // ---- signers at a public address, the API at the internal one (SIGNING.md, "Signing from outside")
  const calls = [];
  const inside = http.createServer((req, res) => { let t = ''; req.on('data', (c) => { t += c; }); req.on('end', () => { calls.push({ url: req.url, body: t }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }); });
  const insideUrl = `http://127.0.0.1:${await listen(inside)}`;
  const split = { SIGNUDOC_URL: insideUrl, SIGNUDOC_PUBLIC_URL: 'https://sign.example.test', SIGNUDOC_API_KEY: 'sdk_test', APP_ORIGIN: 'https://app.example.test', PORTAL_URL: 'https://holders.example.test/portal.html' };
  const ask = async (path, e) => (await handleSign(new Request('https://app.example.test/api/sign' + path, { headers: { origin: 'https://app.example.test' } }), e)).json();
  eq([(await ask('/config', split)).signudocOrigin, (await ask('/status', split)).signudocUrl], ['https://sign.example.test', 'https://sign.example.test'], 'split: the app frames the public address');
  const one = { ...split, SIGNUDOC_PUBLIC_URL: '' };
  eq([(await ask('/config', one)).signudocOrigin, (await ask('/status', one)).signudocUrl], [insideUrl, insideUrl], 'one address: the app frames that one');
  const none = await ask('/config', { ...split, SIGNUDOC_URL: '' });
  eq([none.configured, none.signudocOrigin], [false, null], 'split: a public address alone is not a connection');
  for (const o of ['https://holders.example.test', 'https://app.example.test', 'https://evil.example.test']) await portalEmbedLink(split, 'e1', 's1', o);
  eq(calls.map((c) => JSON.parse(c.body).origin), ['https://holders.example.test', 'https://app.example.test', 'https://app.example.test'], 'embed links: the portal\'s own origin is kept, a stranger\'s is not');
  assert(calls.every((c) => c.url === '/api/v1/envelopes/e1/signers/s1/embed-link'), 'embed links: asked for at the internal address');
  inside.close();
  const framed = createPublicPortal({ root, env: { ...env, SIGNUDOC_PUBLIC_URL: 'https://outside.example.test' }, origin: ORIGIN });
  assert(/frame-src https:\/\/outside\.example\.test;/.test((await raw(await listen(framed), 'GET', '/')).headers['content-security-policy']), 'split: the public portal frames the public address');
  framed.close();

  // ---- the real server process
  const here = fileURLToPath(new URL('../', import.meta.url));
  const [p1, p2] = await Promise.all([0, 0].map(async () => { const s = http.createServer(); const p = await listen(s); await new Promise((ok) => s.close(ok)); return p; }));
  if (!existsSync(join(here, 'dist', 'portal.html'))) throw new Error('dist is missing: run npm run build');
  const child = spawn(process.execPath, [join(here, 'server', 'serve.mjs')], { env: { PATH: process.env.PATH, PORT: String(p1), PORTAL_PUBLIC_PORT: String(p2), PORTAL_URL: ORIGIN, APP_ORIGIN: 'https://app.test', PORTAL_ADMIN_TOKEN: TOKEN, PORTAL_DATA_FILE: join(dir, 'p.json'), ACCOUNT_DATA_FILE: join(dir, 'a.json') }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100; i++) { try { await raw(p2, 'GET', '/robots.txt'); await raw(p1, 'GET', '/'); break; } catch { await new Promise((ok) => setTimeout(ok, 50)); } }
    for (const bad of ['/%E0%A4%A', '/%00', '//', '/assets/%2e%2e%2f%2e%2e%2fserver%2fserve.mjs']) for (const p of [p1, p2]) { const r = await raw(p, 'GET', bad); assert(r.status >= 400 && r.status < 500, `serve.mjs survives ${bad} (${r.status})`); }
    eq([(await raw(p1, 'GET', '/api/account/config')).status, (await raw(p2, 'GET', '/api/account/config')).status], [200, 404], 'the app answers on its own port only');
    let r1; for (let i = 0; i < 31; i++) r1 = await raw(p1, 'POST', '/api/account/login', { headers: { 'content-type': 'application/json', origin: 'https://app.test', 'x-forwarded-for': `10.1.0.${i}, 198.51.100.4` }, body: { email: 'nobody@example.com', password: 'wrong-password' } });
    eq(r1.status, 429, 'the app\'s sign-in limit cannot be dodged with X-Forwarded-For either');
    eq(child.exitCode, null, 'the server is still running');
  } finally { child.kill(); }
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
