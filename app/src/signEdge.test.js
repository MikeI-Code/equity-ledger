// node src/signEdge.test.js : the public signing pages (server/public-sign.mjs) against a stub SignuDoc on 127.0.0.1,
// and the mail relay (server/mail-relay.mjs) against a fake SES. No network beyond 127.0.0.1, no real email.
import http from 'node:http';
import net from 'node:net';
import { createPublicSign, publicSignConfig, publicRoute, signerCookies } from '../server/public-sign.mjs';
import { createMailRelay, mailRelayConfig, buildMessage, parseAddress, sesError, DOMAIN_ID } from '../server/mail-relay.mjs';
import { startEdge } from '../server/sign-edge.mjs';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const throws = (f) => { try { f(); return null; } catch (e) { return e; } };
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const stop = (s) => { s.closeAllConnections(); s.close(); };

// ---------------- the allow-list ----------------
const TOK = 'Ab_-09'.repeat(7);
const ALLOW = [['GET', `/sign/${TOK}`], ['HEAD', `/sign/${TOK}`], ['GET', `/sign/${TOK}/done`], ['GET', '/sign/completed/done'], ['GET', `/embed/sign/${TOK}`], ['GET', `/embed/sign/${TOK}/done`], ['GET', `/download/${TOK}`],
  ['GET', `/api/signing/${TOK}`], ['GET', `/api/signing/${TOK}/document`], ['GET', '/api/signing/provider/return'], ['GET', `/api/download/${TOK}`], ['POST', `/api/download/${TOK}/renew`], ['GET', '/api/brand/logo'],
  ...['submit', 'approve', 'decline', 'consent', 'fit', 'verify', 'verify/email-code', 'provider/start'].map((a) => ['POST', `/api/signing/${TOK}/${a}`]),
  ['GET', '/signer-privacy'], ['GET', '/terms'], ['GET', '/privacy'], ['GET', '/accessibility'], ['GET', '/electronic-signatures'], ['GET', '/icon.svg'],
  ['GET', '/pdfjs/5.5.207/legacy/build/pdf.worker.min.mjs'], ['GET', '/pdfjs/5.5.207/standard_fonts/LiberationSans-Bold.ttf'],
  ['GET', '/_next/static/chunks/0a-1b_2~c.js'], ['GET', '/_next/static/chunks/app/sign/%5Btoken%5D/page-1.js'], ['GET', '/_next/static/media/x-s.p.woff2']];
for (const [m, p] of ALLOW) assert(publicRoute(m, p), `allow ${m} ${p}`);
const DENY = ['/', '/login', '/signup', '/setup', '/two-step-setup', '/settings', '/dashboard', '/envelopes', '/envelopes/new', '/templates', '/contact', '/verify',
  '/api/auth/sign-in/email', '/api/auth/get-session', '/api/admin/settings', '/api/admin/api-keys', '/api/v1/envelopes', '/api/v1/me', '/api/v1/openapi.json', '/api/internal/backup', '/api/setup', '/api/contact', '/api/verify', '/api/envelopes', '/api/uploads', '/api/account/profile',
  '/_next/image', '/_next/data/x.json', '/.env', '/favicon.ico', '/public', `/sign/${TOK}/`, `/sign/${TOK}/x`, '/sign/', '/sign', `/SIGN/${TOK}`,
  // tricks
  `/sign/${TOK}/../../login`, '/sign/..', `/sign/.`, '//login', `//sign/${TOK}`, `/sign//done`, `/sign/${TOK}%2Fdone`, '/sign/%2e%2e/login', '/sign/a%00', '/sign/a\0', '/sign\\..\\login', `/sign/${TOK};x`, `/sign/${TOK}.json`,
  '/_next/static/../../api/auth/ok', '/_next/static/%2e%2e/%2e%2e/api/auth/ok', '/_next/static/..%2F..%2Fapi', '/_next/static/%2Fx', '/_next/static/%5Cx', '/_next/static/%00', '/_next/static//x', '/_next/static', '/pdfjs/5.5.207/standard_fonts/..', '/api/signing/a/b/c', 'http://evil.example.test/sign/a'];
for (const p of DENY) for (const m of ['GET', 'POST']) if (publicRoute(m, p)) assert(false, `deny ${m} ${JSON.stringify(p)}`);
assert(true, `deny: ${DENY.length} other paths and tricks, GET and POST`);
for (const [m, p] of [['POST', `/sign/${TOK}`], ['GET', `/api/signing/${TOK}/submit`], ['PUT', `/api/signing/${TOK}/submit`], ['DELETE', `/api/signing/${TOK}`], ['OPTIONS', `/api/signing/${TOK}`], ['HEAD', `/api/signing/${TOK}/submit`], ['PATCH', `/download/${TOK}`], ['TRACE', `/sign/${TOK}`]])
  assert(!publicRoute(m, p), `method: ${m} ${p.replace(TOK, '<t>')} refused`);
assert(signerCookies('__Secure-better-auth.session_token=s; sd_v_0123456789abcdef=1.a.b;  other=1; sd_v_bad=2') === 'sd_v_0123456789abcdef=1.a.b', 'cookies: only the passed-check cookie survives');
assert(throws(() => publicSignConfig({})) && throws(() => publicSignConfig({ PUBLIC_SIGN_URL: 'http://sign.example.test' })) && throws(() => publicSignConfig({ PUBLIC_SIGN_URL: 'https://sign.example.test/x' }))
  && throws(() => publicSignConfig({ PUBLIC_SIGN_URL: 'https://sign.example.test', EDGE_SIGNUDOC_URL: 'http://other.example.test' })), 'config: a public https origin and a SignuDoc on this machine are required');

// ---------------- the gateway, over HTTP ----------------
const got = [];
let reply = null, aborted = 0;
const stub = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('aborted', () => aborted++);
  req.on('end', () => {
    got.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    if (reply) return reply(req, res);
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY', 'x-powered-by': 'Next.js', 'x-middleware-rewrite': '/x', 'set-cookie': ['__Secure-better-auth.session_token=zzz; Path=/', 'sd_v_0123456789abcdef=v; Path=/; Secure; HttpOnly'] });
    res.end('page');
  });
});
const stubPort = await listen(stub);
const HOST = 'sign.example.test';
const gw = createPublicSign(publicSignConfig({ PUBLIC_SIGN_URL: `https://${HOST}`, EDGE_SIGNUDOC_URL: `http://127.0.0.1:${stubPort}`, EDGE_INTERNAL_URL: 'https://inside.example.test' }), { log: () => {} });
const gwPort = await listen(gw);
const call = (path, { method = 'GET', headers = {}, body, host = HOST, ip = '203.0.113.9', chunks } = {}) => new Promise((resolve, reject) => {
  const h = { host, ...(ip === null ? {} : { 'cf-connecting-ip': ip }), ...headers };
  if (body !== undefined) h['content-length'] = Buffer.byteLength(body);
  const req = http.request({ host: '127.0.0.1', port: gwPort, method, path, headers: h, agent: false }, (res) => {
    const out = []; res.on('data', (c) => out.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(out).toString() }));
  });
  req.on('error', reject);
  for (const c of chunks || []) req.write(c);
  req.end(body);
});
let r = await call(`/sign/${TOK}?signatureProblem=failed&x=%2F`, { headers: {
  'x-forwarded-for': '10.0.0.1', 'x-real-ip': '10.0.0.2', forwarded: 'for=10.0.0.3', 'x-forwarded-host': 'evil.example.test', 'x-forwarded-proto': 'http', 'next-action': 'abc', 'x-middleware-subrequest': 'proxy', 'x-middleware-prefetch': '1', 'x-nextjs-data': '1',
  authorization: 'Bearer sdk_stolen', 'x-vercel-forwarded-for': '10.0.0.4', rsc: '1', 'next-router-state-tree': 'tree', 'user-agent': 'ua', cookie: '__Secure-better-auth.session_token=abc; sd_v_0123456789abcdef=ok' } });
let seen = got.at(-1);
assert(r.status === 200 && r.text === 'page' && seen.url === `/sign/${TOK}?signatureProblem=failed&x=%2F`, 'gateway: a signer page is passed on exactly as asked, query included');
assert(seen.headers.host === HOST && seen.headers['x-forwarded-for'] === '203.0.113.9' && seen.headers['x-forwarded-proto'] === 'https', 'headers: the public Host, https, and only the address Cloudflare saw');
assert(['x-real-ip', 'forwarded', 'x-forwarded-host', 'next-action', 'x-middleware-subrequest', 'x-middleware-prefetch', 'x-nextjs-data', 'authorization', 'x-vercel-forwarded-for', 'cf-connecting-ip'].every((h) => !(h in seen.headers)), 'headers: spoofable and internal headers are not forwarded');
assert(seen.headers.rsc === '1' && seen.headers['next-router-state-tree'] === 'tree' && seen.headers['user-agent'] === 'ua' && seen.headers.cookie === 'sd_v_0123456789abcdef=ok', 'headers: page navigation headers and the signer cookie only');
assert(r.headers['content-security-policy'] === "frame-ancestors 'none'" && r.headers['x-frame-options'] === 'DENY' && !r.headers['x-powered-by'] && !r.headers['x-middleware-rewrite'], 'response: SignuDoc\'s frame headers are kept');
assert(r.headers['set-cookie'].length === 1 && r.headers['set-cookie'][0].startsWith('sd_v_'), 'response: a sign-in cookie is never passed back');
const count = got.length;
assert((await call('/login')).status === 404 && (await call('/api/auth/sign-in/email', { method: 'POST', body: '{}' })).status === 404 && (await call('/api/admin/api-keys')).status === 404 && (await call(`/sign/${TOK}/../../login`)).status === 404, 'gateway: everything else is 404');
for (const host of ['inside.example.test', 'evil.example.test', `${HOST}.evil.test`, `127.0.0.1:${gwPort}`]) assert((await call(`/sign/${TOK}`, { host })).status === 404, `host: ${host.replace(String(gwPort), 'port')} refused`);
assert((await call(`/sign/${TOK}`, { host: `${HOST.toUpperCase()}:443` })).status === 200, 'host: case and :443 accepted');
for (const ip of [null, '', 'abc', '1.2.3.4, 5.6.7.8', '1.2.3.4:80', 'fe80::1%eth0']) assert((await call(`/sign/${TOK}`, { ip })).status === 400, `address: ${JSON.stringify(ip)} refused`);
assert((await call(`/sign/${TOK}`, { ip: '2001:db8::1' })).status === 200 && got.at(-1).headers['x-forwarded-for'] === '2001:db8::1', 'address: IPv6 passed on');
assert(got.length === count + 2, 'refused requests never reach SignuDoc');
r = await call('/healthz', { host: `127.0.0.1:${gwPort}`, ip: null });
assert(r.status === 200 && r.text === 'ok\n', 'health: answered to this machine');
assert((await call('/healthz')).status === 404 && (await call('/healthz', { host: `127.0.0.1:${gwPort}`, headers: { 'cf-ray': 'x' }, ip: null })).status === 404, 'health: not through the tunnel');
assert((await call('/robots.txt')).text.includes('Disallow: /'), 'robots: nothing is to be indexed');
r = await call('/envelopes/abc123/review');
assert(r.status === 404 && /internal SignuDoc address/.test(r.text) && !/inside|ts\.net/.test(r.text) && got.length === count + 2, 'sender links: a plain page that names no internal address');
r = await call(`/api/signing/${TOK}/submit`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `https://${HOST}` }, body: '{"a":1}' });
assert(r.status === 200 && got.at(-1).body.toString() === '{"a":1}' && got.at(-1).headers.origin === `https://${HOST}` && got.at(-1).headers['content-length'] === '7', 'post: body and Origin forwarded');
r = await call(`/api/signing/${TOK}/approve`, { method: 'POST', chunks: ['{"x":', '2}'] });
assert(r.status === 200 && got.at(-1).body.toString() === '{"x":2}', 'post: a chunked body is forwarded');
const before = got.length;
r = await call(`/api/signing/${TOK}/approve`, { method: 'POST', body: 'x'.repeat(65 * 1024) });
assert(r.status === 413 && got.length === before, 'size: a declared body over the limit is refused without reaching SignuDoc');
r = await call(`/api/signing/${TOK}/approve`, { method: 'POST', chunks: Array(70).fill('x'.repeat(1024)) });
assert(r.status === 413, 'size: a chunked body over the limit is cut off');
// chunks arriving over time: the visitor still reads the 413
r = await new Promise((resolve) => {
  const q = http.request({ host: '127.0.0.1', port: gwPort, method: 'POST', path: `/api/signing/${TOK}/approve`, headers: { host: HOST, 'cf-connecting-ip': '203.0.113.9' }, agent: false }, (res) => { res.resume(); res.on('end', () => { clearInterval(t); q.destroy(); resolve(res.statusCode); }); });
  q.on('error', (e) => { clearInterval(t); resolve(e.code); });
  let i = 0; const t = setInterval(() => { if (++i > 12) { clearInterval(t); q.end(); } else q.write('x'.repeat(20 * 1024)); }, 20);
});
assert(r === 413, 'size: a slow body over the limit still gets its 413');
r = await call(`/api/signing/${TOK}/submit`, { method: 'POST', body: 'x'.repeat(2 * 1024 * 1024) });
assert(r.status === 200 && got.at(-1).body.length === 2 * 1024 * 1024, 'size: a submission with drawings fits');
for (const [from, to] of [['https://node.tail0.ts.net/sign/a?b=1', `https://${HOST}/sign/a?b=1`], ['http://127.0.0.1:3000/sign/a', `https://${HOST}/sign/a`], ['https://inside.example.test/sign/a', `https://${HOST}/sign/a`], ['/sign/a', `https://${HOST}/sign/a`], ['https://provider.example.com/authorize?x=1', 'https://provider.example.com/authorize?x=1']]) {
  reply = (req, res) => { res.writeHead(303, { location: from }); res.end(); };
  assert((await call('/api/signing/provider/return?state=s')).headers.location === to, `redirect: ${from} -> ${to}`);
}
// a visitor who leaves takes the upstream request with them
let closedUpstream = false;
reply = (req, res) => { res.on('close', () => { closedUpstream = true; }); res.writeHead(200); res.write('start'); };
await new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: gwPort, path: `/api/signing/${TOK}/document`, headers: { host: HOST, 'cf-connecting-ip': '203.0.113.9' }, agent: false }, (res) => res.once('data', () => { req.destroy(); setTimeout(resolve, 200); }));
  req.on('error', () => {}); req.end();
});
assert(closedUpstream, 'abort: the upstream request is closed when the visitor leaves');
reply = null;
// raw sockets: what node's client would not send
const raw = (text) => new Promise((resolve) => { const s = net.connect(gwPort, '127.0.0.1', () => s.write(text)); let out = ''; s.on('data', (d) => { out += d; }); s.on('close', () => resolve(out)); s.on('error', () => resolve(out)); setTimeout(() => s.destroy(), 500); });
assert(/^HTTP\/1\.1 404/.test(await raw(`GET http://evil.example.test/sign/a HTTP/1.1\r\nHost: ${HOST}\r\nCF-Connecting-IP: 203.0.113.9\r\nConnection: close\r\n\r\n`)), 'raw: an absolute-form target is refused');
assert(/^HTTP\/1\.1 400/.test(await raw(`GET /sign/a HTTP/1.1\r\nHost: ${HOST}\r\nCF-Connecting-IP: 1.1.1.1\r\nCF-Connecting-IP: 2.2.2.2\r\nConnection: close\r\n\r\n`)), 'raw: two visitor addresses are refused');
r = await call('/', { headers: { 'user-agent': 'ua' } });
assert(r.status === 200 && /link in your email/.test(r.text), 'gateway: the logo link gets a plain page');
assert((await call('/', { method: 'POST', body: '' })).status === 404, 'gateway: only to read it');

// ---- an upstream that answers nonsense, or late
const answering = async (handler, deps = {}) => {
  const up = net.createServer((s) => { s.on('error', () => {}); s.once('data', () => handler(s)); });
  const g = createPublicSign(publicSignConfig({ PUBLIC_SIGN_URL: `https://${HOST}`, EDGE_SIGNUDOC_URL: `http://127.0.0.1:${await listen(up)}` }), { log: () => {}, ...deps });
  const p = await listen(g);
  return { ask: (path, method = 'GET') => new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port: p, path, method, headers: { host: HOST, 'cf-connecting-ip': '203.0.113.9' }, agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); q.on('error', (e) => resolve(e.code)); q.end(); }), close: () => { stop(g); up.close(); } };
};
let odd = await answering((s) => s.end('HTTP/1.1 099 W\r\ncontent-length: 0\r\n\r\n'));
assert(await odd.ask(`/sign/${TOK}`) === 502 && await odd.ask(`/sign/${TOK}`) === 502, 'gateway: an impossible status from upstream is a 502, and the service stays up');
odd.close();
odd = await answering((s) => setTimeout(() => s.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n'), 300), { idleMs: 50, finishIdleMs: 3000 });
for (const path of [`/api/signing/${TOK}/submit`, `/api/signing/${TOK}/approve`]) assert(await odd.ask(path, 'POST') === 200, `slow: ${path.replace(TOK, '<t>')} is waited for`);
assert(await odd.ask('/api/signing/provider/return') === 200, 'slow: a provider return is waited for');
assert(await odd.ask(`/api/signing/${TOK}/decline`, 'POST') === 504 && await odd.ask(`/sign/${TOK}`) === 504, 'slow: other calls are given up on');
odd.close();

stop(stub);
assert((await call(`/sign/${TOK}`)).status === 502, 'gateway: SignuDoc down is a 502');
stop(gw);

// ---------------- the mail relay ----------------
const KEY = 're_test_' + 'k'.repeat(32), FROM = 'sign@mail.example.test';
const ENV = { RESEND_API_KEY: KEY, EDGE_EMAIL_FROM: FROM, SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'AKIDEXAMPLE', SES_SECRET_ACCESS_KEY: 'secret' };
assert(throws(() => mailRelayConfig({})) && throws(() => mailRelayConfig({ ...ENV, RESEND_API_KEY: 'short' })) && throws(() => mailRelayConfig({ ...ENV, EDGE_EMAIL_FROM: 'A <a@example.test>' })), 'relay config: all settings, a long key and a bare sender are required');
assert(parseAddress('"Ann B" <ann@example.test>').name === 'Ann B' && parseAddress('a@bücher.example.test').address === 'a@xn--bcher-kva.example.test', 'addresses: names and international domains');
for (const bad of ['a@example.test\r\nBcc: x@example.test', 'a@example.test, b@example.test', 'a b@example.test', '<a@example.test> x', 'nobody', 'a@b', 'ü@example.test'])
  assert(throws(() => parseAddress(bad)), `addresses: ${JSON.stringify(bad)} refused`);
const msg = { from: 'Org <other@elsewhere.example.com>', to: ['ann@example.test'], subject: 'Please sign', text: 'hello', html: '<p>hello</p>' };
let built = buildMessage(msg, FROM);
assert(built.mime.startsWith(`From: "Org"\r\n <${FROM}>\r\n`) && !built.mime.includes('elsewhere'), 'mime: the sender address is forced, the name kept');
assert(/multipart\/alternative/.test(built.mime) && built.mime.includes(Buffer.from('<p>hello</p>').toString('base64')) && !/[^\r]\n/.test(built.mime), 'mime: text and html, base64, CRLF');
built = buildMessage({ ...msg, from: 'Evil\r\nBcc: z@example.test <a@b.test>'.replace(/\r\n/, ' '), subject: 'Hi\r\nBcc: z@example.test', attachments: [{ filename: 'a"\r\nX-Bad: 1 é.pdf', content: 'aGk=', content_type: 'application/pdf\r\nX-Bad: 2' }] }, FROM);
const headerLines = built.mime.split('\r\n');
assert(!headerLines.some((l) => /^(Bcc|X-Bad):/i.test(l)) && built.bcc.length === 0, 'mime: no header can be injected through the subject, name, file name or type');
assert(built.mime.includes("filename*=UTF-8''a%22%20X-Bad%3A%201%20%C3%A9.pdf") && built.mime.includes('Content-Type: application/octet-stream') && /multipart\/mixed/.test(built.mime), 'mime: attachment name encoded, bad type replaced');
built = buildMessage({ ...msg, subject: 'Überweisung '.repeat(20), headers: { 'List-Unsubscribe': '<https://example.test/u>' } }, FROM);
assert(built.mime.split('\r\n').every((l) => l.length <= 998) && /Subject: =\?UTF-8\?B\?/.test(built.mime) && built.mime.includes('List-Unsubscribe: <https://example.test/u>'), 'mime: long non-ascii subject is encoded words; a custom header passes');
const words = built.mime.split('Subject: ')[1].split('\r\nList-')[0].split('\r\n ');
assert(words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString()).join('') === 'Überweisung '.repeat(20).trim() && words.every((w) => w.length <= 75), 'mime: encoded words decode back, each at most 75 long');
for (const h of [{ Bcc: 'x@example.test' }, { 'X-SES-CONFIGURATION-SET': 'x' }, { 'Content-Type': 'x' }, { 'A:b': 'x' }, { 'X-A': 'x\r\nBcc: y' }]) assert(throws(() => buildMessage({ ...msg, headers: h }, FROM)), `mime: header ${JSON.stringify(h)} refused`);
assert(throws(() => buildMessage({ ...msg, attachments: [{ filename: 'x', path: 'http://127.0.0.1/x' }] }, FROM)) && throws(() => buildMessage({ ...msg, to: [] }, FROM)) && throws(() => buildMessage({ ...msg, text: '', html: '' }, FROM)), 'mime: remote attachments, no recipient and no body refused');
assert(sesError(429, 'TooManyRequestsException', 'x').code === 'rate_limit_exceeded' && sesError(400, 'Throttling', 'Maximum sending rate exceeded').headers['retry-after'] === '1'
  && sesError(429, 'LimitExceededException', 'Daily message quota exceeded').code === 'daily_quota_exceeded' && sesError(403, 'AccessDeniedException', 'no').status === 500 && sesError(500, '', '').code === 'internal_server_error'
  && !sesError(400, 'MessageRejected', 'Email address is not verified: ann@example.test').message.includes('ann@'), 'ses errors: rate, quota, credentials, server and rejection (addresses removed)');

let sesCalls = [], sesAnswers = [], n = 0, sesGate = null;
const fakeSes = async (url, init) => {
  sesCalls.push({ url, ...init, json: JSON.parse(init.body) });
  if (sesGate) await sesGate;
  const a = sesAnswers.shift();
  if (a === 'timeout') throw new Error('timed out');
  return new Response(JSON.stringify(a?.body || { MessageId: `ses-${++n}` }), { status: a?.status || 200, headers: a?.type ? { 'x-amzn-errortype': a.type } : {} });
};
const logs = [];
let clock = Date.UTC(2026, 0, 1);
const relay = createMailRelay(mailRelayConfig(ENV), { fetch: fakeSes, now: () => clock, log: (...a) => logs.push(a.join(' ')) });
const relayUrl = `http://127.0.0.1:${await listen(relay)}`;
const api = async (path, { body, key = KEY, method = body === undefined ? 'GET' : 'POST', idem } = {}) => {
  const res = await fetch(relayUrl + path, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(idem ? { 'idempotency-key': idem } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, json: await res.json(), headers: res.headers };
};
assert((await api('/emails', { body: msg, key: 'wrong' })).status === 401 && (await api('/domains', { key: '' })).status === 401 && sesCalls.length === 0, 'relay: the key is required');
r = await api('/emails', { body: msg });
assert(r.status === 200 && r.json.id === 'ses-1', 'relay: one email is sent and answers its id');
let s = sesCalls[0];
assert(s.url === 'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails' && /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20260101\/us-east-1\/ses\/aws4_request/.test(s.headers.authorization) && !('FromEmailAddress' in s.json) && s.json.Destination.ToAddresses[0] === 'ann@example.test'
  && Buffer.from(s.json.Content.Raw.Data, 'base64').toString().includes('Subject: Please sign'), 'relay: a signed SES v2 raw send');
r = await api('/domains?limit=100');
assert(r.json.data.length === 1 && r.json.data[0].name === 'mail.example.test' && r.json.data[0].status === 'verified' && r.json.has_more === false, 'relay: the sender domain is reported verified');
assert((await api(`/domains/${DOMAIN_ID}`)).json.status === 'verified' && (await api(`/domains/${DOMAIN_ID}/verify`, { method: 'POST' })).status === 200 && (await api('/domains', { body: { name: 'x.example.test' } })).status === 403, 'relay: domain get, verify, and no new domains');
assert((await api('/api-keys')).status === 404 && (await api('/emails', { body: 'not json' })).status === 422, 'relay: other routes and bad JSON refused');
sesCalls = [];
r = await api('/emails', { body: msg, idem: 'k1' });
let r2 = await api('/emails', { body: msg, idem: 'k1' });
assert(r.json.id === r2.json.id && sesCalls.length === 1, 'idempotency: the same key is sent once');
assert((await api('/emails', { body: { ...msg, subject: 'Other' }, idem: 'k1' })).json.name === 'invalid_idempotent_request' && sesCalls.length === 1, 'idempotency: the same key with another message is refused');
let open; sesGate = new Promise((res) => { open = res; });
const both = [api('/emails', { body: msg, idem: 'k2' }), api('/emails', { body: msg, idem: 'k2' })];
await new Promise((res) => setTimeout(res, 100)); open(); sesGate = null;
const [a, b] = await Promise.all(both);
assert(a.json.id === b.json.id && sesCalls.length === 2, 'idempotency: two at once are sent once');
clock += 25 * 3600 * 1000;
await api('/emails', { body: msg, idem: 'k1' });
assert(sesCalls.length === 3, 'idempotency: forgotten after 24 hours');
sesCalls = [];
sesAnswers = [{ status: 429, type: 'TooManyRequestsException', body: { message: 'Maximum sending rate exceeded.' } }];
r = await api('/emails', { body: msg, idem: 'k3' });
assert(r.status === 429 && r.json.name === 'rate_limit_exceeded' && r.headers.get('retry-after') === '1', 'rate: 429 in Resend\'s shape with retry-after');
assert((await api('/emails', { body: msg, idem: 'k3' })).status === 200 && sesCalls.length === 2, 'rate: the retry is sent');
sesAnswers = ['timeout'];
assert((await api('/emails', { body: msg })).status === 500, 'no answer from SES is a 500');
const three = ['a', 'b', 'c'].map((x) => ({ ...msg, to: [`${x}@example.test`] }));
const recipients = () => sesCalls.map((c) => c.json.Destination.ToAddresses[0][0]).join('');
for (const idem of ['batch-1', undefined]) {
  sesCalls = []; sesAnswers = [undefined, { status: 429, type: 'TooManyRequestsException', body: {} }];
  r = await api('/emails/batch', { body: three, idem });
  r2 = await api('/emails/batch', { body: three, idem });
  assert(r.status === 429 && r2.status === 200 && r2.json.data.length === 3 && recipients() === 'abbc', `batch (${idem ? 'with' : 'without'} a key): a retry after a 429 sends only what had not gone`);
}
sesCalls = []; await api('/emails/batch', { body: three }); await api('/emails/batch', { body: three });
assert(sesCalls.length === 6, 'batch: without a key, two successful identical batches are both sent');
sesCalls = [];
assert((await api('/emails/batch', { body: [msg, { ...msg, to: ['bad'] }] })).status === 422 && sesCalls.length === 0 && (await api('/emails/batch', { body: [] })).status === 422, 'batch: all messages are checked before any is sent');
// large messages take turns instead of being turned away
sesCalls = [];
let going = 0, most = 0, release; sesGate = new Promise((res) => { release = res; });
const big = { ...msg, attachments: [{ filename: 'a.pdf', content: Buffer.alloc(2 * 1024 * 1024).toString('base64') }] };
const bigs = [api('/emails', { body: big }), api('/emails', { body: big }), api('/emails', { body: big })];
await new Promise((res) => setTimeout(res, 300));
going = sesCalls.length;
const small = api('/emails', { body: msg });
await new Promise((res) => setTimeout(res, 100));
most = sesCalls.length;
release(); sesGate = null;
assert(going === 1 && most === 2 && (await Promise.all([...bigs, small])).every((x) => x.status === 200) && sesCalls.length === 4, 'relay: one large message at a time, small ones pass, all are sent');
r = await new Promise((resolve) => {
  const q = http.request(relayUrl + '/emails', { method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-length': 41 * 1024 * 1024 }, agent: false }, (res) => { resolve(res.statusCode); q.destroy(); });
  q.on('error', () => {}); q.flushHeaders();
});
assert(r === 413, 'relay: an oversized request is refused from its length');
assert(logs.length && !logs.join('\n').match(/@|Please sign|hello|re_test/), 'relay: the log has no address, content or key');
stop(relay);

// ---------------- the service ----------------
const edge = await startEdge({ ...ENV, PUBLIC_SIGN_URL: `https://${HOST}`, EDGE_SIGN_PORT: '0', EDGE_RELAY_PORT: '0' }).catch((e) => e);
// port 0 means "any free port" only to this test; the defaults are 3010 and 3011
assert(edge.sign?.address().address === '127.0.0.1' && edge.relay?.address().address === '127.0.0.1', 'service: both listen on loopback only');
if (edge.sign) { stop(edge.sign); stop(edge.relay); }
assert((await startEdge({ PUBLIC_SIGN_URL: `https://${HOST}` }).catch((e) => e.message)).includes('RESEND_API_KEY'), 'service: refuses to start half-configured');

{ // private links must not pass through click tracking
  const m = buildMessage({ to: 'a@example.test', from: 'sign@example.test', subject: 's', html: '<p><a href="https://sign.example.test/sign/x">Sign</a> <A\nclass="b" href="y">z</A> <abbr>n</abbr> <a ses:no-track href="q">q</a></p>' }, 'sign@example.test').mime;
  const html = Buffer.from(m.split('\r\n\r\n').slice(1).join('').replace(/\s/g, ''), 'base64').toString();
  assert((html.match(/ses:no-track/g) || []).length === 3 && html.includes('<a ses:no-track href="https://sign.example.test/sign/x">') && html.includes('<abbr>'), 'relay: every link is marked untracked, once');
  assert(/^From: "Equity Ledger"(\r\n)? <sign@example\.test>/.test(m), 'relay: a bare sender gets a name');
}

{ // the email that brings a signer the finished document explains how to check its seal in Adobe Acrobat
  const sites = { publicUrl: 'https://sign.example.test', sealHelpUrl: 'https://keys.example.test/seal?a=1&b=2' };
  const tag = (value) => [{ name: 'category', value }];
  const done = { to: 'a@example.test', from: 'sign@example.test', subject: 's', text: 'Signed PDF: https://sign.example.test/api/download/y', html: '<p><a href="https://sign.example.test/api/download/y">d</a></p>', tags: tag('completion_notification') };
  const bodies = (m, s = sites) => [...buildMessage(m, 'sign@example.test', s).mime.matchAll(/Content-Type: text\/(?:plain|html);[^]*?\r\n\r\n([A-Za-z0-9+/=\r\n]+)/g)].map((x) => Buffer.from(x[1], 'base64').toString());
  const explained = (m, s) => bodies(m, s).filter((b) => b.includes('Adobe Acrobat')).length;
  const [text, html] = bodies(done);
  assert(text.startsWith(done.text) && text.includes(sites.sealHelpUrl) && text.includes('Show Signer\'s Certificate'), 'seal help: the steps follow the plain text');
  assert(html.includes('<a ses:no-track href="https://keys.example.test/seal?a=1&amp;b=2">') && html.includes('<ol>') && [text, html].every((b) => b.includes('Foxit')), 'seal help: the steps follow the html, with the link escaped and untracked');
  assert(explained({ ...done, attachments: [{ filename: 'a.pdf', content: 'aGk=' }] }) === 2, 'seal help: also when the document is attached');
  const own = 'https://sign.example.test/envelopes/1';
  assert(explained({ ...done, text: own, html: `<a href="${own}">o</a>` }) === 0, 'seal help: not in the sender\'s notice, which brings no document');
  assert(['signing_invitation', 'signing_code', 'download_links'].every((k) => explained({ ...done, tags: tag(k) }) === 0) && [undefined, null, 'x', [null]].every((tags) => explained({ ...done, tags }) === 0), 'seal help: in no other email');
  assert(bodies(done, { publicUrl: sites.publicUrl }).join() === [done.text, done.html.replace('<a ', '<a ses:no-track ')].join(), 'seal help: nothing is added without the setting');
  const help = (EDGE_SEAL_HELP_URL) => mailRelayConfig({ ...ENV, EDGE_SEAL_HELP_URL }).sealHelpUrl;
  assert(help('https://keys.example.test/seal') === 'https://keys.example.test/seal' && [undefined, '', 'nonsense', 'http://keys.example.test/', 'javascript:alert(1)'].every((v) => help(v) === null), 'seal help: only an https address counts, and a bad one never stops the service');
}

{ // the sender's envelope link opens on the private address; a signer's links stay public
  const sites = { publicUrl: 'https://sign.example.test', internalUrl: 'https://inside.example.test' };
  const own = 'https://sign.example.test/envelopes/1', sign = 'https://sign.example.test/sign/x', dl = 'https://sign.example.test/api/download/y';
  const parts = (s) => buildMessage({ to: 'a@example.test', from: 'sign@example.test', subject: 's', text: `${own} ${sign}`, html: `<a href="${own}">o</a><a href="${sign}">s</a><a href="${dl}">d</a>` }, 'sign@example.test', s).mime
    .split('\r\n\r\n').map((b) => Buffer.from(b.split('\r\n--')[0].replace(/\s/g, ''), 'base64').toString()).join('\n');
  const out = parts(sites);
  assert(out.split('https://inside.example.test/envelopes/1').length === 3 && !out.includes(own) && out.split(sign).length === 3 && out.includes(dl), 'relay: envelope links go to the private address in text and html, signer links stay public');
  assert(parts().includes(own), 'relay: links are untouched without a private address');
  const base = { RESEND_API_KEY: 'k'.repeat(24), EDGE_EMAIL_FROM: 'sign@example.test', SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'i', SES_SECRET_ACCESS_KEY: 's' };
  const c = mailRelayConfig({ ...base, PUBLIC_SIGN_URL: 'https://sign.example.test', EDGE_INTERNAL_URL: 'https://inside.example.test/' });
  assert(c.publicUrl === sites.publicUrl && c.internalUrl === sites.internalUrl && mailRelayConfig(base).internalUrl === null, 'relay: both addresses come from the settings');
}

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('all sign edge tests passed');
