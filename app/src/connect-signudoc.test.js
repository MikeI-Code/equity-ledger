// node src/connect-signudoc.test.js : no real SignuDoc, no network beyond 127.0.0.1.
// Pure parts of server/connect-signudoc.mjs (env-file editing, the reuse/create decisions, request shapes), then the
// whole script against a stub SignuDoc (an HTTP server that follows the rules in SignuDoc's route code: JSON-only setup
// with SETUP_TOKEN, Origin check on sign-in, admin-only key/origin/webhook routes, private webhook URLs refused) and the
// real bridge (api/_lib/bridge.js) as the app, run twice to prove the second run changes nothing.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { parseEnv, setEnvValues, writeEnvFile, decideKey, decideOrigins, decideWebhook, requests, signudocEnvNeeds, isPrivateHost, webhookUrlFor, wantedOrigins, parseArgs, run, signudocAddresses, nodeTransport, WEBHOOK_EVENTS, KEY_NAME } from '../server/connect-signudoc.mjs';
import { handleSign, toRequest, sendResponse } from '../api/_lib/bridge.js';
import { signWebhook, _resetSeen, _resetLastWebhook } from '../api/_lib/webhook.js';
import { statusView, ago, testRequest } from './esignStatus.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const throwsAsync = async (f) => { try { await f(); return null; } catch (e) { return e; } };
const posix = process.platform !== 'win32';

// ---------------- env files ----------------
const sample = '# app env\nNODE_ENV=production\nPORT=8080\n\n# Fill in later:\nSIGNUDOC_URL=\nSIGNUDOC_API_KEY=\nSIGNUDOC_WEBHOOK_SECRET=\nAPP_ORIGIN=https://app.example.ts.net\n';
let r = setEnvValues(sample, { SIGNUDOC_URL: 'https://sign.example.ts.net', SIGNUDOC_API_KEY: 'sdk_abc', SIGNUDOC_WEBHOOK_SECRET: 'whsec_a+b/c==' });
assert(r.changed && r.text === sample.replace('SIGNUDOC_URL=', 'SIGNUDOC_URL=https://sign.example.ts.net').replace('SIGNUDOC_API_KEY=', 'SIGNUDOC_API_KEY=sdk_abc').replace('SIGNUDOC_WEBHOOK_SECRET=', 'SIGNUDOC_WEBHOOK_SECRET=whsec_a+b/c=='), 'env: values are set in place and every other line (comments, blanks, order) is kept');
assert(setEnvValues(r.text, { SIGNUDOC_URL: 'https://sign.example.ts.net', SIGNUDOC_API_KEY: 'sdk_abc' }).changed === false, 'env: setting the same values again changes nothing');
assert(setEnvValues(r.text, { SIGNUDOC_API_KEY: 'sdk_abc' }).text === r.text, 'env: text is byte-identical when nothing changes');
r = setEnvValues('A=1\nSIGNUDOC_API_KEY="sdk_q"\nB=2', { SIGNUDOC_API_KEY: 'sdk_q' });
assert(!r.changed && r.text === 'A=1\nSIGNUDOC_API_KEY="sdk_q"\nB=2', 'env: an already-correct quoted value is left alone');
r = setEnvValues('A=1\nB=2', { C: 'x' });
assert(r.text === 'A=1\nB=2\nC=x\n', 'env: missing keys are appended on their own line, even with no trailing newline');
r = setEnvValues('X=1\nK=old\nY=2\nK=older\n', { K: 'new' });
assert(r.text === 'X=1\nK=new\nY=2\n', 'env: repeated assignments of one key collapse into the first');
r = setEnvValues('# K=commented\nK=1\r\nZ=2\r\n', { K: '2' });
assert(r.text === '# K=commented\nK=2\r\nZ=2\r\n', 'env: comments are not edited and CRLF lines stay CRLF');
assert(setEnvValues('', { A: '1' }).text === 'A=1\n', 'env: an empty file gets the line');
assert((await throwsAsync(() => setEnvValues('', { A: 'two words' }))) && (await throwsAsync(() => setEnvValues('', { A: 'x\nB=1' }))), 'env: values that could break the file are refused');
const parsed = parseEnv('export A=1\nB="two"\n# C=3\nD = 4 \nA=5');
assert(parsed.A === '5' && parsed.B === 'two' && parsed.C === undefined && parsed.D === '4', 'env: parse handles export, quotes, comments, spaces, last assignment wins');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-signudoc-'));
const ef = path.join(tmp, 'app.env');
fs.writeFileSync(ef, sample, { mode: 0o644 });
writeEnvFile(ef, sample + 'X=1\n');
assert(fs.readFileSync(ef, 'utf8') === sample + 'X=1\n', 'env file: written');
if (posix) assert((fs.statSync(ef).mode & 0o777) === 0o600, 'env file: ends up mode 0600');
assert(fs.readdirSync(tmp).every(f => !f.includes('.tmp-')), 'env file: no temp file left behind');

// ---------------- decisions ----------------
const now = 1_800_000_000;
assert(decideKey({ current: { works: true, scope: 'write' }, keys: [] }).action === 'reuse', 'key: a working write key in the app env is reused');
let d = decideKey({ current: null, keys: [], nowSec: now });
assert(d.action === 'create' && d.revoke.length === 0, 'key: none anywhere -> create, nothing to revoke');
d = decideKey({ current: null, nowSec: now, keys: [{ id: 'k1', name: KEY_NAME, revokedAt: null, expiresAt: null }, { id: 'k2', name: KEY_NAME, revokedAt: now - 5 }, { id: 'k3', name: 'Other app', revokedAt: null }, { id: 'k4', name: KEY_NAME, revokedAt: null, expiresAt: now - 1 }, { id: 'k5', name: KEY_NAME, revokedAt: null, expiresAt: now + 100 }] });
assert(d.action === 'create' && d.revoke.join() === 'k1,k5', 'key: secret lost -> create and revoke only the live keys with our name');
assert(decideKey({ current: { works: true, scope: 'read' }, keys: [], nowSec: now }).action === 'create', 'key: a read-only key is not enough');
assert(decideKey({ current: { works: false }, keys: [{ id: 'k9', name: KEY_NAME }], nowSec: now }).revoke.join() === 'k9', 'key: a key in the env that no longer works is replaced');
assert(decideOrigins({ existing: [{ origin: 'https://a.test' }], wanted: ['https://a.test', 'https://b.test'] }).join() === 'https://b.test', 'origins: only the missing ones are added');
assert(decideOrigins({ existing: [{ origin: 'https://A.test' }], wanted: ['https://a.test'] }).length === 0, 'origins: comparison ignores case');
const URL1 = 'https://app.x.ts.net/api/sign/webhook';
let w = decideWebhook({ endpoints: [], url: URL1, haveSecret: true });
assert(w.steps.length === 1 && w.steps[0].op === 'create' && w.steps[0].events.join() === WEBHOOK_EVENTS.join(), 'webhook: none -> create for every envelope event');
w = decideWebhook({ endpoints: [{ id: 'a', url: URL1, events: WEBHOOK_EVENTS, enabled: true }], url: URL1, haveSecret: true });
assert(w.steps.length === 0 && w.id === 'a', 'webhook: present, on, all events, secret known -> nothing to do');
w = decideWebhook({ endpoints: [{ id: 'a', url: URL1, events: WEBHOOK_EVENTS, enabled: true }], url: URL1, haveSecret: false });
assert(w.steps.map(s => s.op).join() === 'delete,create', 'webhook: present but the secret is lost -> replaced (SignuDoc shows it once)');
w = decideWebhook({ endpoints: [{ id: 'a', url: URL1, events: ['envelope.sent'], enabled: false }], url: URL1, haveSecret: true });
assert(w.steps.length === 1 && w.steps[0].op === 'patch' && w.steps[0].body.enabled && w.steps[0].body.events.length === WEBHOOK_EVENTS.length, 'webhook: off or missing events -> patched on');
w = decideWebhook({ endpoints: [{ id: 'a', url: URL1, events: WEBHOOK_EVENTS, enabled: true }, { id: 'b', url: URL1, events: WEBHOOK_EVENTS, enabled: false }, { id: 'c', url: 'https://other.test/hook', events: WEBHOOK_EVENTS, enabled: true }], url: URL1, haveSecret: true });
assert(w.steps.length === 1 && w.steps[0].op === 'delete' && w.steps[0].id === 'b', 'webhook: duplicates of our URL are removed, other endpoints are never touched');
w = decideWebhook({ endpoints: [], url: URL1, haveSecret: true, available: ['envelope.sent', 'envelope.completed'] });
assert(w.steps[0].events.join() === 'envelope.sent,envelope.completed', 'webhook: only events the install lists are asked for');
assert(webhookUrlFor('https://app.x.ts.net/, https://other') === URL1, 'webhook url: built from the first APP_ORIGIN');
assert(wantedOrigins('https://A.test/,https://a.test,not a url,http://b.test:8080').join() === 'https://a.test,http://b.test:8080', 'origins: normalised, deduplicated, junk dropped');
assert(isPrivateHost('equity.tail1234.ts.net') && isPrivateHost('100.101.102.103') && isPrivateHost('localhost') && !isPrivateHost('app.example.com') && !isPrivateHost('8.8.8.8'), 'private hosts: tailnet names, CGNAT, localhost are private; public names are not');
assert(signudocEnvNeeds({}, 'https://app.x.ts.net').WEBHOOK_ALLOW_PRIVATE_URLS === '1', 'env needs: a tailnet app needs WEBHOOK_ALLOW_PRIVATE_URLS');
assert(Object.keys(signudocEnvNeeds({ WEBHOOK_ALLOW_PRIVATE_URLS: '1' }, 'https://app.x.ts.net')).length === 0 && Object.keys(signudocEnvNeeds({}, 'https://app.example.com')).length === 0, 'env needs: nothing when already set or the app is public');
assert(signudocEnvNeeds({}, 'http://localhost:5173').EMBED_ALLOW_HTTP_ORIGINS === '1', 'env needs: an http origin needs EMBED_ALLOW_HTTP_ORIGINS');

// ---------------- request shapes ----------------
const su = requests.setup({ organizationName: 'Org', email: 'a@b.test', fullName: 'A', password: 'p'.repeat(20), setupToken: 'tok', supportAddress: 'a@b.test' });
assert(su.method === 'POST' && su.path === '/api/setup' && su.body.setupToken === 'tok' && su.body.organizationName === 'Org' && su.body.supportAddress, 'request: setup carries org, account, token and support address as JSON');
assert(!('setupToken' in requests.setup({ organizationName: 'O', email: 'a@b.test', fullName: 'A', password: 'x', supportAddress: 'a@b.test' }).body), 'request: no token key when the install has none');
assert(requests.signIn({ email: 'e', password: 'p' }).path === '/api/auth/sign-in/email', 'request: sign-in goes to better-auth');
const ck = requests.createKey();
assert(ck.method === 'POST' && ck.path === '/api/admin/api-keys' && ck.body.name === 'Equity Ledger' && ck.body.scope === 'write' && ck.body.expiresInDays === null, 'request: key is named, write scope, no expiry');
assert(requests.revokeKey('a/b').path === '/api/admin/api-keys/a%2Fb' && requests.revokeKey('x').method === 'DELETE', 'request: revoke is DELETE on the key id');
assert(requests.addOrigin('https://x').body.origin === 'https://x' && requests.addOrigin('https://x').path === '/api/admin/embed-origins', 'request: embed origin body');
const cw = requests.createWebhook({ url: URL1, events: WEBHOOK_EVENTS });
assert(cw.path === '/api/admin/webhooks' && cw.body.url === URL1 && cw.body.events.length === 7, 'request: webhook create');
assert(requests.testWebhook('we_1').path === '/api/admin/webhooks/we_1/test' && requests.patchWebhook('we_1', {}).method === 'PATCH', 'request: webhook test and patch');
const pa = parseArgs(['--admin-email', 'a@b.test', '--signudoc-env=/x/s.env', '--no-restart', '--wait', '5']);
assert(pa.adminEmail === 'a@b.test' && pa.signudocEnv === '/x/s.env' && pa.restart === false && pa.waitSec === 5 && pa.signudocUrl === 'http://127.0.0.1:3000' && pa.cred === '/etc/signudoc-admin.cred', 'args: parsed with the documented defaults');
assert((await throwsAsync(() => parseArgs(['--nope'])))?.code === 2 && (await throwsAsync(() => parseArgs(['--admin-email'])))?.code === 2, 'args: unknown option or missing value is a usage error');

// ---------------- the app's status card (pure) ----------------
assert(statusView({ configured: false }).state === 'off' && /connect-signudoc/.test(statusView({ configured: false }).lines[0]), 'card: not connected tells the operator the command');
let sv = statusView({ configured: true, signudocUrl: 'https://sign.x.ts.net', webhookSecretSet: true, lastWebhookAt: Date.now() - 5 * 60000, lastWebhookType: 'webhook.test' });
assert(sv.state === 'on' && sv.lines[0].includes('https://sign.x.ts.net') && /5 minutes ago/.test(sv.lines[1]), 'card: connected shows the address and the last webhook');
assert(/No webhook received/.test(statusView({ configured: true, signudocUrl: 'https://s', webhookSecretSet: true }).lines[1]) && statusView({ configured: true, signudocUrl: 'https://s', webhookSecretSet: false }).state === 'warn', 'card: no webhook yet / missing secret are said plainly');
assert(statusView({ error: 'boom' }).state === 'error' && ago(30 * 3600 * 1000) === '30 hours ago', 'card: errors and time labels');
const tr = testRequest({ name: 'Ann', email: 'ann@x.test', delivery: 'embedded', pdfFields: [] });
assert(tr.signers[0].email === 'ann@x.test' && tr.send.delivery === 'embedded' && tr.metadata.source === 'equity-ledger' && tr.metadata.kind === 'test', 'test envelope: one signer (the person), tagged as ours, embedded when asked');

// ---------------- the stub SignuDoc ----------------
const SIGNUDOC_PUBLIC = 'https://signudoc-sao2.tail1.ts.net', APP_PUBLIC = 'https://equity.tail1.ts.net';
const keyHash = (k) => createHash('sha256').update(k).digest('hex');
function makeStub({ envFile, appPortRef, setupToken, rateLimitFirstSignIn = false }) {
  const S = { admin: null, sessions: new Set(), keys: [], origins: [], hooks: [], calls: [], setupCalls: 0, signIns: 0, allowPrivate: false, allowHttpEmbed: false };
  const reloadEnv = () => { const e = parseEnv(fs.readFileSync(envFile, 'utf8')); S.allowPrivate = e.WEBHOOK_ALLOW_PRIVATE_URLS === '1'; S.allowHttpEmbed = e.EMBED_ALLOW_HTTP_ORIGINS === '1'; };
  reloadEnv();
  const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8'); let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* not json */ }
    const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
    S.calls.push(`${m} ${p}`);
    const cookie = String(req.headers.cookie || ''); const session = cookie.includes('__Secure-better-auth.session_token=') && S.sessions.has(cookie.match(/session_token=([^;]+)/)[1]);
    const admin = () => { if (!session) { send(res, 401, { error: 'Unauthorized.' }); return false; } return true; };
    const hostOk = req.headers.host === new URL(SIGNUDOC_PUBLIC).host;
    if (p === '/api/auth/ok') return send(res, 200, { ok: true });
    if (p === '/api/setup' && m === 'POST') {
      S.setupCalls++;
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Send this request as JSON.' });
      if (S.admin) return send(res, 409, { error: 'This site has already been set up.' });
      if (!body?.setupToken || body.setupToken !== setupToken) return send(res, 403, { error: 'The setup token is not correct.', fieldErrors: { setupToken: 'x' } });
      const fe = {};
      if (!/^[^@\s]+@[^@\s]+$/.test(body.email || '')) fe.email = 'bad'; if ((body.password || '').length < 15 || body.password.length > 128) fe.password = 'short';
      if (!body.supportAddress) fe.supportAddress = 'needed'; if (!body.organizationName) fe.organizationName = 'needed'; if (!body.fullName) fe.fullName = 'needed';
      if (Object.keys(fe).length) return send(res, 400, { error: 'Check the highlighted fields.', fieldErrors: fe });
      S.admin = { email: body.email.toLowerCase(), password: body.password };
      return send(res, 201, { redirectTo: '/settings#organization' });
    }
    if (p === '/api/auth/sign-in/email' && m === 'POST') {
      S.signIns++;
      if (rateLimitFirstSignIn && S.signIns === 1) return send(res, 429, { message: 'Too many requests' }, { 'retry-after': '7' });
      if (req.headers.origin !== SIGNUDOC_PUBLIC) return send(res, 403, { message: 'Invalid origin' });
      if (!hostOk) return send(res, 403, { message: 'bad host' });
      if (!S.admin || body?.email?.toLowerCase() !== S.admin.email || body.password !== S.admin.password) return send(res, 401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' });
      const tok = randomBytes(16).toString('hex'); S.sessions.add(tok);
      return send(res, 200, { redirect: false, token: tok, user: { email: S.admin.email } }, { 'set-cookie': [`__Secure-better-auth.session_token=${tok}; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax`] });
    }
    if (p === '/api/auth/sign-out') return send(res, 200, { success: true });
    if (p === '/api/v1/me') {
      const k = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1]; const row = S.keys.find(x => x.hash === keyHash(k || '') && !x.revokedAt);
      return row ? send(res, 200, { key: { id: row.id, name: row.name, scope: row.scope }, user: { email: S.admin.email } }) : send(res, 401, { error: { code: 'unauthorized', message: 'Send a valid API key.' } });
    }
    if (p === '/api/admin/api-keys') {
      if (!admin()) return;
      if (m === 'GET') return send(res, 200, { keys: S.keys.map(({ hash, ...k }) => k) });
      if (m === 'POST') {
        if (!body?.name || !['read', 'write'].includes(body.scope)) return send(res, 400, { error: 'bad key request' });
        const key = 'sdk_' + randomBytes(32).toString('base64url'); const id = randomBytes(8).toString('hex');
        const row = { id, name: body.name, scope: body.scope, prefix: key.slice(0, 12), createdAt: Math.floor(Date.now() / 1000), expiresAt: null, revokedAt: null, hash: keyHash(key) }; S.keys.push(row);
        const { hash, ...summary } = row; return send(res, 201, { key, summary });
      }
    }
    let mm = p.match(/^\/api\/admin\/api-keys\/([^/]+)$/);
    if (mm && m === 'DELETE') { if (!admin()) return; const k = S.keys.find(x => x.id === decodeURIComponent(mm[1])); if (!k) return send(res, 404, { error: 'no' }); k.revokedAt = Math.floor(Date.now() / 1000); return send(res, 200, { key: k.id }); }
    if (p === '/api/admin/embed-origins') {
      if (!admin()) return;
      if (m === 'GET') return send(res, 200, { origins: S.origins.map(origin => ({ origin, createdAt: 1 })) });
      if (m === 'POST') {
        let u; try { u = new URL(String(body?.origin || '').trim().replace(/\/$/, '')); } catch { return send(res, 400, { error: 'Enter one site as https://…' }); }
        if (!(u.protocol === 'https:' || (u.protocol === 'http:' && S.allowHttpEmbed)) || u.pathname !== '/' ) return send(res, 400, { error: 'Enter one site as https://…' });
        if (!S.origins.includes(u.origin)) S.origins.push(u.origin); return send(res, 201, { origin: u.origin });
      }
    }
    if (p === '/api/admin/webhooks') {
      if (!admin()) return;
      if (m === 'GET') return send(res, 200, { endpoints: S.hooks.map(({ secret, ...h }) => h), eventTypes: WEBHOOK_EVENTS });
      if (m === 'POST') {
        let u; try { u = new URL(body.url); } catch { return send(res, 400, { error: 'That is not a URL.' }); }
        if (u.protocol !== 'https:' && !(S.allowPrivate && u.protocol === 'http:')) return send(res, 400, { error: 'The URL must start with https://.' });
        if (!S.allowPrivate && /^(localhost|\d+\.\d+\.\d+\.\d+)$/.test(u.hostname) && isPrivateHost(u.hostname)) return send(res, 400, { error: 'The URL points at a private or local address, which the app will not call.' });
        if (!Array.isArray(body.events) || !body.events.length || !body.events.every(e => WEBHOOK_EVENTS.includes(e))) return send(res, 400, { error: 'Choose at least one event' });
        const secret = 'whsec_' + randomBytes(32).toString('base64'); const h = { id: 'we_' + randomBytes(8).toString('hex'), url: u.href, description: body.description || '', events: body.events, enabled: true, secret };
        S.hooks.push(h); const { secret: _s, ...endpoint } = h; return send(res, 201, { endpoint, secret });
      }
    }
    mm = p.match(/^\/api\/admin\/webhooks\/([^/]+)(?:\/(test))?$/);
    if (mm) {
      if (!admin()) return;
      const h = S.hooks.find(x => x.id === mm[1]); if (!h) return send(res, 404, { error: 'That endpoint does not exist.' });
      if (m === 'DELETE') { S.hooks = S.hooks.filter(x => x !== h); return send(res, 200, { deleted: true }); }
      if (m === 'PATCH') { Object.assign(h, { ...(body.enabled !== undefined ? { enabled: body.enabled } : {}), ...(body.events ? { events: body.events } : {}) }); const { secret, ...e } = h; return send(res, 200, { endpoint: e }); }
      if (m === 'POST' && mm[2] === 'test') {
        // Like deliver.ts: sign a webhook.test event with the endpoint's secret and POST it; the private-address rule applies.
        if (!S.allowPrivate && isPrivateHost(new URL(h.url).hostname)) return send(res, 200, { delivery: { id: 'msg_1', status: 'failed', lastStatusCode: null, lastError: 'Refused to call a private address.' } });
        const payload = JSON.stringify({ type: 'webhook.test', timestamp: new Date().toISOString(), data: { message: 'A test event from SignuDoc. No envelope changed.' } });
        const id = 'msg_' + randomBytes(8).toString('hex'), ts = Math.floor(Date.now() / 1000);
        let status = null, err = null;
        try { const r = await fetch(`http://127.0.0.1:${appPortRef.port}${new URL(h.url).pathname}`, { method: 'POST', headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook({ id, timestamp: ts, rawBody: payload, secret: h.secret }) }, body: payload }); status = r.status; } catch (e) { err = e.message; }
        return send(res, 200, { delivery: { id, status: status >= 200 && status < 300 ? 'delivered' : 'failed', lastStatusCode: status, lastError: err } });
      }
    }
    send(res, 404, { error: 'not found' });
  });
  return { S, server, reloadEnv };
}

// The app: the real bridge, with its env read from the env file whenever "the service restarts".
function makeApp(envFile) {
  const holder = { env: {} };
  const reload = () => { holder.env = { ...parseEnv(fs.readFileSync(envFile, 'utf8')) }; };
  reload();
  const app = { reload, oldBridge: false };
  app.server = http.createServer(async (req, res) => {
    try {
      // stand-in for the /config of a bridge from before SIGNUDOC_PUBLIC_URL
      if (app.oldBridge && req.url === '/api/sign/config') {
        const at = holder.env.SIGNUDOC_URL;
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ configured: !!at, signudocOrigin: at || null }));
      }
      await sendResponse(res, await handleSign(toRequest(req), holder.env));
    } catch (e) { res.statusCode = 500; res.end(String(e.message)); }
  });
  return app;
}
const listen = (srv) => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const sleepFast = async () => {};

async function scenario(name, fn) {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  const files = { sEnv: path.join(dir, 'signudoc.env'), aEnv: path.join(dir, 'equity-ledger.env'), cred: path.join(dir, 'signudoc-admin.cred') };
  const SETUP_TOKEN = randomBytes(8).toString('hex');
  fs.writeFileSync(files.sEnv, `NODE_ENV=production\nPORT=3000\nAPP_URL=${SIGNUDOC_PUBLIC}\nSETUP_TOKEN=${SETUP_TOKEN}\nCLIENT_IP_HEADER=x-forwarded-for\nTRUSTED_PROXIES=127.0.0.1\nRESEND_API_KEY=\n`, { mode: 0o600 });
  fs.writeFileSync(files.aEnv, `NODE_ENV=production\nPORT=8080\nDATABASE_URL=postgresql:///equity?host=/var/run/postgresql\nPORTAL_ADMIN_TOKEN=${randomBytes(8).toString('hex')}\nAPP_ORIGIN=${APP_PUBLIC}\n# Fill these in once SignuDoc is deployed (see SIGNING.md):\nSIGNUDOC_URL=\nSIGNUDOC_API_KEY=\nSIGNUDOC_WEBHOOK_SECRET=\nDATA_ENCRYPTION_KEY=${randomBytes(16).toString('hex')}\n`, { mode: 0o600 });
  const appPortRef = {}; const app = makeApp(files.aEnv); appPortRef.port = await listen(app.server);
  const stub = makeStub({ envFile: files.sEnv, appPortRef, setupToken: SETUP_TOKEN, rateLimitFirstSignIn: name === 'ratelimit' });
  const sdPort = await listen(stub.server);
  const restarts = [], lines = [];
  const mk = (extra = {}) => ({ ...parseArgs([]), signudocEnv: files.sEnv, appEnv: files.aEnv, cred: files.cred, signudocUrl: `http://127.0.0.1:${sdPort}`, appUrl: `http://127.0.0.1:${appPortRef.port}`, adminEmail: 'ops@example.test', waitSec: 3, ...extra });
  const deps = { sleep: sleepFast, out: (s) => lines.push(s), restart: (unit) => { restarts.push(unit); if (unit === 'equity-ledger') app.reload(); else stub.reloadEnv(); } };
  try { await fn({ files, stub, app, mk, deps, restarts, lines, SETUP_TOKEN, appPortRef }); }
  finally { stub.server.close(); app.server.close(); }
}

// ---- first run, then a second run that must change nothing ----
await scenario('full', async ({ files, stub, app, mk, deps, restarts, lines, SETUP_TOKEN }) => {
  _resetSeen(); _resetLastWebhook();
  const before = fs.readFileSync(files.aEnv, 'utf8');
  const code = await run(mk(), deps);
  const out = lines.join('\n');
  assert(code === 0, 'run 1: succeeds (exit 0)');
  const app1 = parseEnv(fs.readFileSync(files.aEnv, 'utf8')), cred = parseEnv(fs.readFileSync(files.cred, 'utf8'));
  assert(app1.SIGNUDOC_URL === SIGNUDOC_PUBLIC && !('SIGNUDOC_PUBLIC_URL' in app1), 'run 1: SIGNUDOC_URL is the public tailnet address from APP_URL, and one address writes no second one');
  assert(/^sdk_[A-Za-z0-9_-]{43}$/.test(app1.SIGNUDOC_API_KEY), 'run 1: a real-looking API key was written to the app env');
  assert(/^whsec_/.test(app1.SIGNUDOC_WEBHOOK_SECRET), 'run 1: the webhook secret was written to the app env');
  const keptLines = before.split('\n').filter(l => !/^SIGNUDOC_/.test(l));
  assert(keptLines.every(l => fs.readFileSync(files.aEnv, 'utf8').split('\n').includes(l)), 'run 1: every other line of the app env is still there');
  assert(fs.readFileSync(files.aEnv, 'utf8').indexOf('# Fill these in') < fs.readFileSync(files.aEnv, 'utf8').indexOf('SIGNUDOC_URL=https'), 'run 1: the values replaced the empty lines in place');
  if (posix) assert((fs.statSync(files.aEnv).mode & 0o777) === 0o600 && (fs.statSync(files.cred).mode & 0o777) === 0o600, 'run 1: app env and credentials file are 0600');
  assert(cred.ADMIN_EMAIL === 'ops@example.test' && cred.ADMIN_PASSWORD.length >= 15 && stub.S.admin.password === cred.ADMIN_PASSWORD, 'run 1: the generated password (15+ chars) is stored and is the one SignuDoc has');
  assert(stub.S.keys.length === 1 && stub.S.keys[0].name === 'Equity Ledger' && stub.S.keys[0].scope === 'write', 'run 1: one write key named Equity Ledger');
  assert(stub.S.origins.join() === APP_PUBLIC, 'run 1: the app origin is an allowed embed origin');
  assert(stub.S.hooks.length === 1 && stub.S.hooks[0].url === APP_PUBLIC + '/api/sign/webhook' && stub.S.hooks[0].events.length === 7, 'run 1: one webhook to <APP_ORIGIN>/api/sign/webhook for all envelope events');
  assert(stub.S.allowPrivate && /WEBHOOK_ALLOW_PRIVATE_URLS=1/.test(fs.readFileSync(files.sEnv, 'utf8')) && restarts.includes('signudoc'), 'run 1: a tailnet webhook needed WEBHOOK_ALLOW_PRIVATE_URLS, so SignuDoc env was edited and signudoc restarted');
  assert(restarts.includes('equity-ledger'), 'run 1: equity-ledger was restarted because its env changed');
  assert(/signed test event reached the app/.test(out), 'run 1: the signed test event was accepted by the real bridge');
  for (const secret of [cred.ADMIN_PASSWORD, app1.SIGNUDOC_API_KEY, app1.SIGNUDOC_WEBHOOK_SECRET, SETUP_TOKEN]) assert(!out.includes(secret), 'run 1: output does not contain a secret');
  const setupSeen = stub.S.setupCalls;

  // second run: no --admin-email needed, nothing changes
  const h = { aEnv: sha(files.aEnv), sEnv: sha(files.sEnv), cred: sha(files.cred) };
  const state = JSON.stringify([stub.S.keys, stub.S.origins, stub.S.hooks]); const n = restarts.length; lines.length = 0;
  const code2 = await run(mk({ adminEmail: '' }), deps);
  assert(code2 === 0, 'run 2: succeeds without --admin-email (uses the stored login)');
  assert(sha(files.aEnv) === h.aEnv && sha(files.sEnv) === h.sEnv && sha(files.cred) === h.cred, 'run 2: app env, SignuDoc env and credentials are byte-identical');
  assert(JSON.stringify([stub.S.keys, stub.S.origins, stub.S.hooks]) === state, 'run 2: SignuDoc has the same key, origin and webhook (nothing created or revoked)');
  assert(restarts.length === n && stub.S.setupCalls === setupSeen, 'run 2: nothing restarted and setup was not called again');
  assert(!lines.some(l => l.startsWith('changed')) && /Nothing needed changing/.test(lines.join('\n')), 'run 2: reports no changes');

  // secret lost from the app env: key is replaced (old revoked), webhook is replaced, still one of each live
  fs.writeFileSync(files.aEnv, fs.readFileSync(files.aEnv, 'utf8').replace(/SIGNUDOC_API_KEY=.*/, 'SIGNUDOC_API_KEY=').replace(/SIGNUDOC_WEBHOOK_SECRET=.*/, 'SIGNUDOC_WEBHOOK_SECRET='));
  lines.length = 0; const oldKey = stub.S.keys[0];
  const code3 = await run(mk({ adminEmail: '' }), deps);
  const live = stub.S.keys.filter(k => !k.revokedAt);
  assert(code3 === 0 && live.length === 1 && live[0].id !== oldKey.id && oldKey.revokedAt, 'run 3: lost key secret -> old key revoked, one new key');
  assert(stub.S.hooks.length === 1 && parseEnv(fs.readFileSync(files.aEnv, 'utf8')).SIGNUDOC_WEBHOOK_SECRET === 'whsec_' + stub.S.hooks[0].secret.slice(6), 'run 3: lost webhook secret -> webhook replaced and its new secret saved');
  assert(/signed test event reached the app/.test(lines.join('\n')), 'run 3: the replaced webhook verifies end to end');

  // a webhook secret that does not match (edited by hand) is noticed by the test event and fixed
  fs.writeFileSync(files.aEnv, fs.readFileSync(files.aEnv, 'utf8').replace(/SIGNUDOC_WEBHOOK_SECRET=.*/, 'SIGNUDOC_WEBHOOK_SECRET=whsec_' + randomBytes(32).toString('base64')));
  app.reload(); lines.length = 0; const code4 = await run(mk({ adminEmail: '' }), deps);
  assert(code4 === 0 && /does not match; replacing the webhook/.test(lines.join('\n')) && /signed test event reached the app/.test(lines.join('\n')), 'run 4: a wrong webhook secret is detected by the test event and replaced');
});

await scenario('failures', async ({ files, stub, mk, deps, lines, SETUP_TOKEN }) => {
  const missingEmail = await throwsAsync(() => run(mk({ adminEmail: '' }), deps));
  assert(missingEmail && /--admin-email/.test(missingEmail.message), 'first run without --admin-email fails and says so');
  assert(!fs.existsSync(files.cred), 'no credentials file is left when setup was never attempted');
  fs.writeFileSync(files.sEnv, fs.readFileSync(files.sEnv, 'utf8').replace(SETUP_TOKEN, 'wrongtoken000000'));
  const bad = await throwsAsync(() => run(mk(), deps));
  assert(bad && /refused setup/.test(bad.message) && /SETUP_TOKEN/.test(bad.hint) && !fs.existsSync(files.cred), 'wrong SETUP_TOKEN: precise reason, and the unused credentials file is removed');
  fs.writeFileSync(files.sEnv, fs.readFileSync(files.sEnv, 'utf8').replace('wrongtoken000000', SETUP_TOKEN));
  stub.S.admin = { email: 'someone@example.test', password: 'a-password-from-the-web-ui' };
  const exists = await throwsAsync(() => run(mk(), deps));
  assert(exists && /already has an administrator/.test(exists.message) && /ADMIN_PASSWORD/.test(exists.hint) && !fs.existsSync(files.cred), 'admin already exists and no stored login: says how to supply one, does not keep a useless file');
  fs.writeFileSync(files.cred, 'ADMIN_EMAIL=someone@example.test\nADMIN_PASSWORD=not-the-password-xxx\n', { mode: 0o600 });
  const wrong = await throwsAsync(() => run(mk(), deps));
  assert(wrong && /Signing in to SignuDoc/.test(wrong.message) && /not retrying/.test(wrong.hint) && stub.S.signIns === 1, 'wrong stored password: one attempt only (no lockout), clear message');
  assert(!JSON.stringify([wrong.message, wrong.hint, lines]).includes('not-the-password-xxx'), 'failure output never contains the password');
  const noEnv = await throwsAsync(() => run(mk({ appEnv: path.join(files.aEnv, 'missing') }), deps));
  assert(noEnv && /Cannot read the app env file/.test(noEnv.message), 'missing env file: precise error');
  const down = await throwsAsync(() => run(mk({ signudocUrl: 'http://127.0.0.1:1', waitSec: 0 }), deps));
  assert(down && /did not answer/.test(down.message), 'SignuDoc down: waits, then fails with the reason');
});

await scenario('ratelimit', async ({ mk, deps, lines }) => {
  const waits = [];
  const code = await run(mk(), { ...deps, sleep: async (ms) => { waits.push(ms); } });
  assert(code === 0 && waits.includes(7000) && lines.some(l => /rate limited/.test(l)), 'a 429 with Retry-After is waited out and retried');
});

await scenario('norestart', async ({ files, mk, deps, restarts, lines, stub }) => {
  const code = await run(mk({ restart: false }), deps);
  const out = lines.join('\n');
  assert(restarts.length === 0, '--no-restart: nothing is restarted');
  assert(/restart signudoc/.test(out) && /restart equity-ledger/.test(out), '--no-restart: says what to restart');
  assert(code === 3 && /final check failed/.test(out), '--no-restart: everything is set up but the check fails (exit 3) until the services are restarted');
  assert(stub.S.keys.length === 1 && stub.S.hooks.length === 1, '--no-restart: SignuDoc was still set up');
});

// ---- signing links at a public address, administrators at the internal one ----
assert(signudocAddresses({ APP_URL: 'https://a.test/' }).admin === 'https://a.test' && signudocAddresses({ APP_URL: 'https://p.test', BETTER_AUTH_URL: 'https://i.test' }).admin === 'https://i.test'
  && signudocAddresses({ APP_URL: 'https://p.test', BETTER_AUTH_URL: 'junk' }) === null && signudocAddresses({}) === null, 'addresses: BETTER_AUTH_URL is the internal one when set, else APP_URL is both');
const OUTSIDE = 'https://sign.example.test';
await scenario('split', async ({ files, stub, app, mk, deps, restarts, lines }) => {
  _resetSeen(); _resetLastWebhook();
  const sOrig = fs.readFileSync(files.sEnv, 'utf8');
  fs.writeFileSync(files.sEnv, sOrig.replace(/APP_URL=.*/, `APP_URL=${OUTSIDE}\nBETTER_AUTH_URL=${SIGNUDOC_PUBLIC}`));
  const urls = [], transport = (q) => { urls.push(q.url); return nodeTransport(q); };
  let code = await run(mk(), { ...deps, transport });
  let env = parseEnv(fs.readFileSync(files.aEnv, 'utf8'));
  assert(code === 0 && env.SIGNUDOC_URL === SIGNUDOC_PUBLIC && env.SIGNUDOC_PUBLIC_URL === OUTSIDE, 'split: SIGNUDOC_URL is the internal address, SIGNUDOC_PUBLIC_URL the public one');
  assert(urls.some((u) => u.startsWith(SIGNUDOC_PUBLIC + '/api/v1/me')) && !urls.some((u) => u.startsWith(OUTSIDE)), 'split: sign-in passed the Origin check and nothing calls the public address');
  assert(!lines.some((l) => /does not read SIGNUDOC_PUBLIC_URL/.test(l)), 'split: an app that reads the public address gets no warning');
  const h = sha(files.aEnv), n = restarts.length; lines.length = 0;
  code = await run(mk({ adminEmail: '' }), deps);
  assert(code === 0 && sha(files.aEnv) === h && restarts.length === n && /Nothing needed changing/.test(lines.join('\n')), 'split: a rerun keeps both values');
  app.oldBridge = true; lines.length = 0;
  code = await run(mk({ adminEmail: '' }), deps);
  assert(code === 0 && lines.some((l) => /warning.*does not read SIGNUDOC_PUBLIC_URL/.test(l)), 'split: an app that does not read it is warned about, not failed');
  // rolled back to one address: the public value left in the app env is brought back in line
  fs.writeFileSync(files.sEnv, fs.readFileSync(files.sEnv, 'utf8').replace(/APP_URL=.*/, `APP_URL=${SIGNUDOC_PUBLIC}`).replace(/BETTER_AUTH_URL=.*\n/, ''));
  app.oldBridge = false; stub.reloadEnv();
  code = await run(mk({ adminEmail: '' }), deps);
  env = parseEnv(fs.readFileSync(files.aEnv, 'utf8'));
  assert(code === 0 && env.SIGNUDOC_PUBLIC_URL === SIGNUDOC_PUBLIC && env.SIGNUDOC_URL === SIGNUDOC_PUBLIC, 'split: after a rollback the signing frame goes back to the one address');
});

// ---- a holder portal at its own address frames the signing page too ----
await scenario('portalorigin', async ({ files, stub, mk, deps, restarts, lines }) => {
  _resetSeen(); _resetLastWebhook();
  fs.appendFileSync(files.aEnv, 'PORTAL_URL=https://holders.example.test/portal.html\n');
  let code = await run(mk(), deps);
  assert(code === 0 && stub.S.origins.join() === `${APP_PUBLIC},https://holders.example.test` && stub.S.hooks.length === 1 && stub.S.hooks[0].url === APP_PUBLIC + '/api/sign/webhook', 'portal: its origin is allowed to frame signing; the webhook stays on the app');
  const n = restarts.length; lines.length = 0;
  code = await run(mk({ adminEmail: '' }), deps);
  assert(code === 0 && stub.S.origins.length === 2 && restarts.length === n && /Nothing needed changing/.test(lines.join('\n')), 'portal: a rerun changes nothing');
});

// ---- the bridge: status route and last-webhook tracking ----
{
  _resetSeen(); _resetLastWebhook();
  const SECRET = 'whsec_' + randomBytes(24).toString('base64');
  const env = { APP_ORIGIN: APP_PUBLIC, SIGNUDOC_URL: SIGNUDOC_PUBLIC, SIGNUDOC_API_KEY: 'sdk_x', SIGNUDOC_WEBHOOK_SECRET: SECRET };
  const get = (p) => handleSign(new Request('http://x' + p, { headers: { origin: APP_PUBLIC } }), env).then(async r => ({ status: r.status, body: await r.json() }));
  let s = await get('/api/sign/status');
  assert(s.status === 200 && s.body.configured && s.body.signudocUrl === SIGNUDOC_PUBLIC && s.body.lastWebhookAt === null && s.body.webhookSecretSet, 'bridge /status: configured, address, no webhook yet');
  const raw = JSON.stringify({ type: 'webhook.test', timestamp: new Date().toISOString(), data: {} }), id = 'msg_t1', ts = Math.floor(Date.now() / 1000);
  const hook = await handleSign(new Request('http://x/api/sign/webhook', { method: 'POST', headers: { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook({ id, timestamp: ts, rawBody: raw, secret: SECRET }) }, body: raw }), env);
  s = await get('/api/sign/status');
  assert(hook.status === 200 && s.body.lastWebhookType === 'webhook.test' && Math.abs(s.body.lastWebhookAt - Date.now()) < 5000, 'bridge /status: a verified webhook is recorded');
  _resetLastWebhook();
  const bad = await handleSign(new Request('http://x/api/sign/webhook', { method: 'POST', headers: { 'webhook-id': 'm2', 'webhook-timestamp': String(ts), 'webhook-signature': 'v1,AAAA' }, body: raw }), env);
  s = await get('/api/sign/status');
  assert(bad.status === 401 && s.body.lastWebhookAt === null, 'bridge /status: a webhook with a bad signature is not recorded');
  const none = await handleSign(new Request('http://x/api/sign/status', { headers: { origin: APP_PUBLIC } }), {});
  assert((await none.json()).configured === false, 'bridge /status: not configured when the env is empty');
}

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('all passed');
