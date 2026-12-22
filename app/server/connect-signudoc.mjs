#!/usr/bin/env node
// Connects Equity Ledger to the SignuDoc install on the same server, with no clicks in SignuDoc's own screens.
// Run as root on the server (npm run connect-signudoc -- --admin-email you@example.com). Safe to run again: every
// step first looks at what exists and only changes what is missing or broken. No dependencies.
//
//   1. waits for SignuDoc, 2. creates its administrator on first run (POST /api/setup, with SETUP_TOKEN) and keeps the
//   password in a root-only file, 3. signs in as that administrator (POST /api/auth/sign-in/email), 4. makes (or
//   reuses) the "Equity Ledger" API key (/api/admin/api-keys), 5. allows APP_ORIGIN (and PORTAL_URL) for embedded signing
//   (/api/admin/embed-origins), 6. makes (or reuses) the webhook to <APP_ORIGIN>/api/sign/webhook
//   (/api/admin/webhooks), 7. writes SIGNUDOC_URL, SIGNUDOC_API_KEY and SIGNUDOC_WEBHOOK_SECRET into the app env,
//   8. restarts the app if that changed anything, 9. checks the bridge and sends a signed test event.
// When signers reach SignuDoc at another address than administrators (APP_URL public, BETTER_AUTH_URL internal: see
// SIGNING.md, "Signing from outside"), SIGNUDOC_URL stays the internal one, which the app's API calls need, and
// SIGNUDOC_PUBLIC_URL is the public one, which the signing frame loads.
// Nothing secret is ever printed. Exit codes: 0 done, 1 a step failed (the message says which and why), 2 bad usage,
// 3 everything is set up but the final check failed.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

export const KEY_NAME = 'Equity Ledger';
export const WEBHOOK_EVENTS = ['envelope.sent', 'signer.viewed', 'signer.signed', 'envelope.completed', 'envelope.declined', 'envelope.voided', 'envelope.expired'];
export const WEBHOOK_PATH = '/api/sign/webhook';

export class StepError extends Error {
  constructor(message, { hint = '', code = 1 } = {}) { super(message); this.hint = hint; this.code = code; }
}

// ---------------- arguments ----------------
export function parseArgs(argv) {
  const o = { signudocEnv: '/etc/signudoc.env', appEnv: '/etc/equity-ledger.env', cred: '/etc/signudoc-admin.cred', signudocUrl: 'http://127.0.0.1:3000', adminEmail: '', adminName: 'Equity Ledger', orgName: 'Equity Ledger', supportEmail: '', appUrl: '', waitSec: 120, restart: true, signudocUnit: 'signudoc', appUnit: 'equity-ledger' };
  const flags = { '--signudoc-env': 'signudocEnv', '--app-env': 'appEnv', '--cred-file': 'cred', '--signudoc-url': 'signudocUrl', '--admin-email': 'adminEmail', '--admin-name': 'adminName', '--org-name': 'orgName', '--support-email': 'supportEmail', '--app-url': 'appUrl', '--wait': 'waitSec', '--signudoc-unit': 'signudocUnit', '--app-unit': 'appUnit' };
  for (let i = 0; i < argv.length; i++) {
    let [a, v] = argv[i].split(/=(.*)/s, 2);
    if (a === '--no-restart') { o.restart = false; continue; }
    if (a === '--help' || a === '-h') { o.help = true; continue; }
    if (!(a in flags)) throw new StepError(`Unknown option ${a}.`, { code: 2 });
    if (v === undefined) v = argv[++i];
    if (v === undefined || v === '') throw new StepError(`${a} needs a value.`, { code: 2 });
    o[flags[a]] = a === '--wait' ? Number(v) : v;
  }
  if (!Number.isFinite(o.waitSec) || o.waitSec < 0) throw new StepError('--wait must be a number of seconds.', { code: 2 });
  return o;
}
export const USAGE = `Usage: node server/connect-signudoc.mjs [--admin-email <email>] [options]
  --admin-email <email>   the SignuDoc administrator to create (needed on the first run only)
  --signudoc-env <file>   default /etc/signudoc.env      --app-env <file>   default /etc/equity-ledger.env
  --cred-file <file>      default /etc/signudoc-admin.cred (root-only; holds the administrator's email and password)
  --signudoc-url <url>    default http://127.0.0.1:3000   (how this script reaches SignuDoc)
  --org-name <name>, --admin-name <name>, --support-email <email>   used on the first run (support defaults to the admin email)
  --app-url <url>         how this script reaches the app (default http://127.0.0.1:<PORT from the app env>)
  --wait <seconds>        how long to wait for SignuDoc and the app (default 120)
  --no-restart            do not restart services; say what to restart instead`;

// ---------------- env files ----------------
const LINE = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
const unquote = (v) => { v = v.trim(); return (/^".*"$/s.test(v) || /^'.*'$/s.test(v)) ? v.slice(1, -1) : v; };
// KEY=value lines -> object. Comments and blank lines are ignored; the last assignment of a key wins (as systemd does).
export function parseEnv(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) { const m = LINE.exec(line); if (m) out[m[2]] = unquote(m[3]); }
  return out;
}
const SAFE_VALUE = /^[^\s"'\\$`\r\n]+$/;
// Sets KEY=value lines in place: an existing line keeps its position (and is left alone if the value is already right),
// repeated assignments of a key collapse into the first, missing keys are added at the end. Every other line is kept
// byte for byte. -> {text, changed}
export function setEnvValues(text, updates) {
  for (const [k, v] of Object.entries(updates)) if (!SAFE_VALUE.test(String(v))) throw new Error(`refusing to write an unsafe value for ${k}`);
  const keys = new Set(Object.keys(updates)), seen = new Set();
  let changed = false;
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = LINE.exec(line.replace(/\r$/, ''));
    if (m && keys.has(m[2])) {
      if (seen.has(m[2])) { changed = true; continue; }
      seen.add(m[2]);
      if (unquote(m[3]) === String(updates[m[2]])) out.push(line); else { out.push(`${m[1]}${m[2]}=${updates[m[2]]}${line.endsWith('\r') ? '\r' : ''}`); changed = true; }
    } else out.push(line);
  }
  const missing = [...keys].filter(k => !seen.has(k));
  if (missing.length) {
    changed = true;
    const endsNl = out.length > 0 && out[out.length - 1] === '';
    if (endsNl) out.pop(); else if (out.length === 1 && out[0] === '') out.pop();
    for (const k of missing) out.push(`${k}=${updates[k]}`);
    out.push('');
  }
  return { text: out.join('\n'), changed };
}
// Write through a temp file in the same directory and rename it over the original, so a crash leaves one or the other.
// The file ends up mode 0600 with the original owner.
export function writeEnvFile(file, text, fsx = fs) {
  let st = null; try { st = fsx.statSync(file); } catch { /* new file */ }
  const tmp = `${file}.tmp-${process.pid}`;
  fsx.writeFileSync(tmp, text, { mode: 0o600 });
  try {
    fsx.chmodSync(tmp, 0o600);
    if (st && typeof fsx.chownSync === 'function') { try { fsx.chownSync(tmp, st.uid, st.gid); } catch { /* not root: keep ours */ } }
    fsx.renameSync(tmp, file);
  } catch (e) { try { fsx.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

// ---------------- decisions (pure) ----------------
const origins = (appOrigin) => String(appOrigin || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
export const firstOrigin = (appOrigin) => origins(appOrigin)[0] || '';
export const webhookUrlFor = (appOrigin) => { const o = firstOrigin(appOrigin); return o ? new URL(WEBHOOK_PATH, o + '/').href : ''; };
// Exact origins (scheme://host[:port], lower case) of the app, deduplicated.
export function wantedOrigins(appOrigin) {
  const out = [];
  for (const o of origins(appOrigin)) { let u; try { u = new URL(o); } catch { continue; } if (!out.includes(u.origin)) out.push(u.origin); }
  return out;
}
// SignuDoc's two addresses. APP_URL goes into signing links (and so the signing frame); administrators sign in and the
// API is called at BETTER_AUTH_URL when that is set, else at APP_URL too. -> {admin, public} origins, or null.
export function signudocAddresses(signudocEnv) {
  const origin = (v) => { try { return new URL(v).origin; } catch { return null; } };
  const pub = origin(signudocEnv.APP_URL), admin = signudocEnv.BETTER_AUTH_URL ? origin(signudocEnv.BETTER_AUTH_URL) : pub;
  return pub && admin ? { admin, public: pub } : null;
}
// SignuDoc refuses to send webhooks to private addresses (a tailnet name resolves to 100.64.0.0/10) unless
// WEBHOOK_ALLOW_PRIVATE_URLS=1, and refuses http:// embed origins unless EMBED_ALLOW_HTTP_ORIGINS=1. Which of those this install needs:
export function isPrivateHost(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.ts.net') || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.') && !h.includes(':')) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (m) { const a = +m[1], b = +m[2]; return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168); }
  return h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
}
export function signudocEnvNeeds(signudocEnv, appOrigin) {
  const need = {};
  const url = webhookUrlFor(appOrigin);
  if (url && signudocEnv.WEBHOOK_ALLOW_PRIVATE_URLS !== '1' && (isPrivateHost(new URL(url).hostname) || url.startsWith('http:'))) need.WEBHOOK_ALLOW_PRIVATE_URLS = '1';
  if (wantedOrigins(appOrigin).some(o => o.startsWith('http:')) && signudocEnv.EMBED_ALLOW_HTTP_ORIGINS !== '1') need.EMBED_ALLOW_HTTP_ORIGINS = '1';
  return need;
}
const live = (k, nowSec) => !k.revokedAt && (!k.expiresAt || k.expiresAt > nowSec);
// What to do about the API key. `current` = {works, scope} for the key in the app env (null when there is none).
// A working key with write access is reused. Otherwise a new one is made, and every live key of our name is revoked
// afterwards, because the secret of a key we did not save cannot be read back.
export function decideKey({ keys = [], name = KEY_NAME, current = null, nowSec = Math.floor(Date.now() / 1000) }) {
  if (current && current.works && current.scope === 'write') return { action: 'reuse' };
  return { action: 'create', revoke: keys.filter(k => k.name === name && live(k, nowSec)).map(k => k.id) };
}
export function decideOrigins({ existing = [], wanted = [] }) {
  const have = new Set(existing.map(o => String(o.origin ?? o).toLowerCase()));
  return wanted.filter(o => !have.has(o.toLowerCase()));
}
// What to do about the webhook. `available` = the event types SignuDoc lists. Endpoints with our URL are ours; any other
// endpoint is left alone. Without the secret we cannot verify deliveries, and SignuDoc shows it only once, so the
// endpoint is replaced.
export function decideWebhook({ endpoints = [], url, haveSecret, available = WEBHOOK_EVENTS }) {
  const events = WEBHOOK_EVENTS.filter(e => available.includes(e));
  const mine = endpoints.filter(e => sameUrl(e.url, url)).sort((a, b) => Number(b.enabled) - Number(a.enabled));
  const steps = [];
  if (!mine.length) return { steps: [{ op: 'create', events }], events };
  const [keep, ...extra] = mine;
  for (const e of extra) steps.push({ op: 'delete', id: e.id });
  if (!haveSecret) { steps.push({ op: 'delete', id: keep.id }, { op: 'create', events }); return { steps, events }; }
  const missing = events.filter(e => !(keep.events || []).includes(e));
  if (!keep.enabled || missing.length) steps.push({ op: 'patch', id: keep.id, body: { enabled: true, events: [...new Set([...(keep.events || []), ...events])] } });
  return { steps, events, id: keep.id };
}
function sameUrl(a, b) { try { return new URL(a).href === new URL(b).href; } catch { return a === b; } }

// ---------------- request shapes (pure) ----------------
// Derived from SignuDoc's route code: src/app/api/setup, src/app/api/auth (better-auth), src/app/api/admin/*, src/app/api/v1/me.
export const requests = {
  health: () => ({ method: 'GET', path: '/api/auth/ok' }),
  // JSON only (415 otherwise). Password 15 to 128 characters. supportAddress is required unless SUPPORT_EMAIL is set on the install.
  setup: ({ organizationName, email, fullName, password, setupToken, supportAddress }) => ({ method: 'POST', path: '/api/setup', body: { organizationName, email, fullName, password, ...(setupToken ? { setupToken } : {}), supportAddress } }),
  signIn: ({ email, password }) => ({ method: 'POST', path: '/api/auth/sign-in/email', body: { email, password } }),
  signOut: () => ({ method: 'POST', path: '/api/auth/sign-out', body: {} }),
  listKeys: () => ({ method: 'GET', path: '/api/admin/api-keys' }),
  createKey: ({ name = KEY_NAME } = {}) => ({ method: 'POST', path: '/api/admin/api-keys', body: { name, scope: 'write', expiresInDays: null } }),
  revokeKey: (id) => ({ method: 'DELETE', path: `/api/admin/api-keys/${encodeURIComponent(id)}` }),
  me: () => ({ method: 'GET', path: '/api/v1/me' }),
  listOrigins: () => ({ method: 'GET', path: '/api/admin/embed-origins' }),
  addOrigin: (origin) => ({ method: 'POST', path: '/api/admin/embed-origins', body: { origin } }),
  listWebhooks: () => ({ method: 'GET', path: '/api/admin/webhooks' }),
  createWebhook: ({ url, events }) => ({ method: 'POST', path: '/api/admin/webhooks', body: { url, events, description: KEY_NAME } }),
  patchWebhook: (id, body) => ({ method: 'PATCH', path: `/api/admin/webhooks/${encodeURIComponent(id)}`, body }),
  deleteWebhook: (id) => ({ method: 'DELETE', path: `/api/admin/webhooks/${encodeURIComponent(id)}` }),
  testWebhook: (id) => ({ method: 'POST', path: `/api/admin/webhooks/${encodeURIComponent(id)}/test`, body: {} }),
};

// ---------------- HTTP ----------------
export function nodeTransport({ url, method, headers, body, timeoutMs = 30000 }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers, timeout: timeoutMs }, (res) => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const sleepReal = (ms) => new Promise(r => setTimeout(r, ms));

// A client for one base URL. Server-side calls come from 127.0.0.1 but must look like the browser would through the
// proxy: the public Host and an Origin that is SignuDoc's own APP_URL (better-auth checks Origin on sign-in), and the
// header named by CLIENT_IP_HEADER so the rate limits count us as the loopback address, not as "unknown".
export function makeClient({ baseUrl, publicUrl, clientIpHeader = '', transport = nodeTransport, sleep = sleepReal, log = () => {} }) {
  const jar = new Map();
  const pub = publicUrl ? new URL(publicUrl) : null;
  const base = baseUrl.replace(/\/+$/, '');
  async function call(req, { bearer = null, cookies = true, maxWaitSec = 70 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const headers = { accept: 'application/json' };
      if (pub) { headers.host = pub.host; headers.origin = pub.origin; }
      if (clientIpHeader) headers[clientIpHeader] = '127.0.0.1';
      if (bearer) headers.authorization = `Bearer ${bearer}`;
      else if (cookies && jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      let body;
      if (req.body !== undefined) { body = JSON.stringify(req.body); headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(body); }
      let res;
      try { res = await transport({ url: base + req.path, method: req.method, headers, body }); }
      catch (e) { return { status: 0, error: e.message || String(e), json: null, text: '', headers: {} }; }
      const set = res.headers?.['set-cookie'] || [];
      for (const c of Array.isArray(set) ? set : [set]) {
        const [pair, ...attrs] = String(c).split(';'); const i = pair.indexOf('='); if (i < 1) continue;
        const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
        if (!value || attrs.some(a => /^\s*max-age\s*=\s*0\s*$/i.test(a))) jar.delete(name); else jar.set(name, value);
      }
      let json = null; try { json = res.text ? JSON.parse(res.text) : null; } catch { /* not JSON */ }
      const out = { status: res.status, headers: res.headers || {}, text: res.text || '', json };
      if (res.status === 429) {
        const wait = Math.min(Math.max(Number(res.headers?.['retry-after']) || 10, 1), maxWaitSec);
        if (attempt < 3) { log(`rate limited by SignuDoc, waiting ${wait}s`); await sleep(wait * 1000); continue; }
      }
      return out;
    }
  }
  return { call, hasCookies: () => jar.size > 0, clear: () => jar.clear() };
}
const why = (r) => r.status === 0 ? `no answer (${r.error})` : `HTTP ${r.status}${r.json?.error ? ': ' + (typeof r.json.error === 'string' ? r.json.error : r.json.error.message || r.json.error.code) : ''}`;

// ---------------- the run ----------------
export async function run(opts, deps = {}) {
  const fsx = deps.fs || fs, sleep = deps.sleep || sleepReal, transport = deps.transport || nodeTransport;
  const secrets = new Set();
  const redact = (s) => { let t = String(s); for (const x of secrets) if (x && x.length > 5) t = t.split(x).join('***'); return t; };
  const out = deps.out || ((s) => console.log(s));
  const say = (tag, msg) => out(redact(`${tag.padEnd(9)}${msg}`));
  const log = { ok: (m) => say('ok', m), changed: (m) => { changes.push(m); say('changed', m); }, info: (m) => say('..', m), warn: (m) => say('warning', m) };
  const changes = [];
  let appEnvChanged = false;
  const restart = deps.restart || ((unit) => { execFileSync('systemctl', ['restart', unit], { stdio: 'ignore' }); });
  const readText = (f, what) => { try { return fsx.readFileSync(f, 'utf8'); } catch (e) { throw new StepError(`Cannot read ${what} (${f}): ${e.code || e.message}.`, { hint: 'Run as root on the server, or pass the right path.' }); } };

  // --- inputs ---
  let sEnv = parseEnv(readText(opts.signudocEnv, 'the SignuDoc env file'));
  let aEnv = parseEnv(readText(opts.appEnv, 'the app env file'));
  for (const v of [sEnv.SETUP_TOKEN, sEnv.BETTER_AUTH_SECRET, sEnv.CRON_SECRET, sEnv.DATABASE_URL, aEnv.SIGNUDOC_API_KEY, aEnv.SIGNUDOC_WEBHOOK_SECRET, aEnv.DATA_ENCRYPTION_KEY, aEnv.PORTAL_ADMIN_TOKEN]) if (v) secrets.add(v);
  if (!sEnv.APP_URL) throw new StepError(`APP_URL is not set in ${opts.signudocEnv}.`, { hint: 'It is the public address of SignuDoc (https://signudoc-sao2.<tailnet>); setup-signudoc.sh writes it.' });
  const addresses = signudocAddresses(sEnv);
  if (!addresses) throw new StepError(`APP_URL (or BETTER_AUTH_URL) in ${opts.signudocEnv} is not a URL.`);
  const { admin: adminUrl, public: publicUrl } = addresses, split = adminUrl !== publicUrl;
  const appOrigin = firstOrigin(aEnv.APP_ORIGIN);
  if (!appOrigin) throw new StepError(`APP_ORIGIN is not set in ${opts.appEnv}.`, { hint: 'Set it to the app\'s address (https://<host>.<tailnet>) and run again.' });
  // the holder portal frames the signing page too, when it has its own public address
  const wantOrigins = wantedOrigins([aEnv.APP_ORIGIN, /^https:/.test(aEnv.PORTAL_URL || '') ? aEnv.PORTAL_URL : ''].filter(Boolean).join(',')), webhookUrl = webhookUrlFor(aEnv.APP_ORIGIN);
  const appUrl = (opts.appUrl || `http://127.0.0.1:${aEnv.PORT || 8080}`).replace(/\/+$/, '');

  // --- 0. SignuDoc settings the connection depends on ---
  const need = signudocEnvNeeds(sEnv, aEnv.APP_ORIGIN);
  let signudocRestarted = false;
  if (Object.keys(need).length) {
    const r = setEnvValues(readText(opts.signudocEnv, 'the SignuDoc env file'), need);
    if (r.changed) {
      writeEnvFile(opts.signudocEnv, r.text, fsx); sEnv = { ...sEnv, ...need };
      log.changed(`${Object.keys(need).join(', ')} set in ${opts.signudocEnv} (SignuDoc refuses webhooks to a private or tailnet address, and embed origins over http, unless told otherwise)`);
      if (opts.restart) { restart(opts.signudocUnit); signudocRestarted = true; log.info(`restarted ${opts.signudocUnit}`); }
      else log.warn(`restart ${opts.signudocUnit} for this to take effect`);
    }
  }
  const sd = makeClient({ baseUrl: opts.signudocUrl, publicUrl: adminUrl, clientIpHeader: (sEnv.CLIENT_IP_HEADER || '').toLowerCase(), transport, sleep, log: log.info });
  if (signudocRestarted) await sleep(1000);

  // --- 1. wait for SignuDoc ---
  const deadline = Date.now() + opts.waitSec * 1000; let last = null;
  for (;;) {
    last = await sd.call(requests.health(), { cookies: false });
    if (last.status === 200) break;
    if (Date.now() >= deadline) throw new StepError(`SignuDoc did not answer at ${opts.signudocUrl} within ${opts.waitSec}s (${why(last)}).`, { hint: `Check: systemctl status ${opts.signudocUnit}; journalctl -u ${opts.signudocUnit} -n 50` });
    await sleep(2000);
  }
  log.ok(`SignuDoc is answering at ${opts.signudocUrl}`);

  // --- 2. the administrator ---
  let cred = null;
  if (fsx.existsSync(opts.cred)) {
    const c = parseEnv(readText(opts.cred, 'the administrator credentials'));
    if (!c.ADMIN_EMAIL || !c.ADMIN_PASSWORD) throw new StepError(`${opts.cred} must contain ADMIN_EMAIL= and ADMIN_PASSWORD= lines.`, { hint: 'See "Connecting by hand" in SIGNING.md.' });
    cred = { email: c.ADMIN_EMAIL, password: c.ADMIN_PASSWORD }; secrets.add(cred.password);
    log.ok(`using the administrator stored in ${opts.cred}`);
  }
  const signIn = async (c) => sd.call(requests.signIn(c));
  if (!cred) {
    if (!opts.adminEmail) throw new StepError('SignuDoc has no stored administrator yet, so --admin-email <email> is needed.', { hint: 'Run again with --admin-email you@example.com. The address is only used as the SignuDoc login.' });
    const password = randomBytes(24).toString('base64url'); secrets.add(password);
    cred = { email: opts.adminEmail.trim().toLowerCase(), password };
    // The password is saved before setup runs, so a crash after SignuDoc created the account cannot lose it.
    try { fsx.writeFileSync(opts.cred, `# SignuDoc administrator made by connect-signudoc. Root only; do not share.\nADMIN_EMAIL=${cred.email}\nADMIN_PASSWORD=${password}\n`, { mode: 0o600, flag: 'wx' }); fsx.chmodSync(opts.cred, 0o600); }
    catch (e) { throw new StepError(`Cannot write ${opts.cred}: ${e.code || e.message}.`, { hint: 'Run as root.' }); }
    const drop = () => { try { fsx.unlinkSync(opts.cred); } catch { /* gone */ } };
    const r = await sd.call(requests.setup({ organizationName: opts.orgName, email: cred.email, fullName: opts.adminName, password, setupToken: sEnv.SETUP_TOKEN, supportAddress: (opts.supportEmail || cred.email) }), { cookies: false });
    if (r.status === 201) log.changed(`SignuDoc administrator ${cred.email} created (login saved to ${opts.cred}, mode 0600)`);
    else {
      const fields = r.json?.fieldErrors ? Object.keys(r.json.fieldErrors).join(', ') : '';
      if ([400, 401, 403, 409, 415, 429, 503].includes(r.status)) { drop(); }
      else { const t = await signIn(cred); if (t.status !== 200) drop(); else { log.warn(`setup answered ${why(r)} but the new login works; kept ${opts.cred}`); } }
      if (r.status === 409) throw new StepError('SignuDoc already has an administrator, but no login is stored here.', { hint: `Write ADMIN_EMAIL=<email> and ADMIN_PASSWORD=<password> of a SignuDoc administrator to ${opts.cred} (mode 0600), then run again. See "Connecting by hand" in SIGNING.md.` });
      if (r.status === 403) throw new StepError(`SignuDoc refused setup: ${why(r)}.`, { hint: `SETUP_TOKEN in ${opts.signudocEnv} is missing or wrong.` });
      if (r.status === 0 || r.status >= 500) { if (!fsx.existsSync(opts.cred)) throw new StepError(`SignuDoc setup failed: ${why(r)}.`, { hint: 'Run again once SignuDoc is healthy.' }); }
      else throw new StepError(`SignuDoc setup failed: ${why(r)}${fields ? ` (fields: ${fields})` : ''}.`, { hint: r.status === 400 && /breach/i.test(r.text) ? 'The breach check could not accept the password or reach its service; set PASSWORD_BREACH_CHECK=off in the SignuDoc env if the server has no internet.' : '' });
    }
  }

  // --- 3. sign in ---
  const si = await signIn(cred);
  if (si.status !== 200 || si.json?.twoFactorRedirect || !sd.hasCookies()) {
    if (si.json?.twoFactorRedirect) throw new StepError('The SignuDoc administrator has two-step sign-in turned on, so a script cannot sign in as it.', { hint: 'Use a dedicated administrator without two-step sign-in, or turn it off for this one, then update the stored login.' });
    throw new StepError(`Signing in to SignuDoc as ${cred.email} failed: ${why(si)}.`, { hint: si.status === 401 || si.status === 400 ? `The login in ${opts.cred} is not accepted. Fix it (see "Connecting by hand" in SIGNING.md); not retrying, to avoid locking the account.` : si.status === 403 ? 'SignuDoc refused the request (origin check or unverified email); check APP_URL in the SignuDoc env.' : '' });
  }
  const adminCheck = await sd.call(requests.listKeys());
  if (adminCheck.status !== 200) throw new StepError(`Signed in, but the administrator pages refused the session: ${why(adminCheck)}.`, { hint: adminCheck.status === 403 ? 'The account is not an administrator, or SignuDoc requires two-step sign-in for everyone (Settings, Sign-in security). Turn that off for this install or set it up for the account.' : '' });
  log.ok(`signed in as ${cred.email}`);

  // --- 4. API key ---
  const keys = adminCheck.json?.keys || [];
  let current = null;
  if (aEnv.SIGNUDOC_API_KEY) {
    const me = await sd.call(requests.me(), { bearer: aEnv.SIGNUDOC_API_KEY, cookies: false });
    if (me.status === 0) throw new StepError(`Could not check the existing API key: ${why(me)}.`);
    current = { works: me.status === 200, scope: me.json?.key?.scope };
  }
  const kd = decideKey({ keys, current });
  if (kd.action === 'reuse') log.ok('the API key in the app env works (write access)');
  else {
    const r = await sd.call(requests.createKey());
    if (r.status !== 201 || !r.json?.key) throw new StepError(`Could not create the API key: ${why(r)}.`, { hint: r.status === 409 ? 'SignuDoc allows 25 live keys per administrator; revoke unused ones in Settings, Organization, API keys.' : '' });
    secrets.add(r.json.key);
    persistApp({ SIGNUDOC_API_KEY: r.json.key }); // saved at once: the key is shown only this one time
    log.changed(`API key "${KEY_NAME}" created (write access) and saved to ${opts.appEnv}`);
    for (const id of kd.revoke.filter(i => i !== r.json.summary?.id)) {
      const d = await sd.call(requests.revokeKey(id));
      if (d.status === 200) log.changed('revoked an older "Equity Ledger" key whose secret was not saved'); else log.warn(`could not revoke older key ${id}: ${why(d)}`);
    }
  }

  // --- 5. embed origins ---
  const eo = await sd.call(requests.listOrigins());
  if (eo.status !== 200) throw new StepError(`Could not read the embed origins: ${why(eo)}.`);
  for (const o of decideOrigins({ existing: eo.json?.origins || [], wanted: wantOrigins })) {
    const r = await sd.call(requests.addOrigin(o));
    if (r.status !== 201) throw new StepError(`Could not allow ${o} for embedded signing: ${why(r)}.`, { hint: r.status === 400 && o.startsWith('http:') ? 'Plain-http origins need EMBED_ALLOW_HTTP_ORIGINS=1 in the SignuDoc env.' : '' });
    log.changed(`${o} allowed for embedded signing`);
  }
  if (!decideOrigins({ existing: eo.json?.origins || [], wanted: wantOrigins }).length) log.ok(`embedded signing allowed for ${wantOrigins.join(', ')}`);

  // --- 6. webhook ---
  const wl = await sd.call(requests.listWebhooks());
  if (wl.status !== 200) throw new StepError(`Could not read the webhooks: ${why(wl)}.`);
  const haveSecret = !!aEnv.SIGNUDOC_WEBHOOK_SECRET;
  let wd = decideWebhook({ endpoints: wl.json?.endpoints || [], url: webhookUrl, haveSecret, available: wl.json?.eventTypes || WEBHOOK_EVENTS });
  let webhookId = wd.id || null;
  const applyWebhook = async (steps) => {
    for (const s of steps) {
      if (s.op === 'delete') { const r = await sd.call(requests.deleteWebhook(s.id)); if (r.status !== 200) throw new StepError(`Could not remove webhook ${s.id}: ${why(r)}.`); log.changed('removed a webhook to our address (its secret was not saved)'); }
      else if (s.op === 'patch') { const r = await sd.call(requests.patchWebhook(s.id, s.body)); if (r.status !== 200) throw new StepError(`Could not update the webhook: ${why(r)}.`); log.changed('webhook turned on for all envelope events'); }
      else {
        const r = await sd.call(requests.createWebhook({ url: webhookUrl, events: s.events }));
        if (r.status !== 201 || !r.json?.secret) throw new StepError(`Could not create the webhook to ${webhookUrl}: ${why(r)}.`, { hint: /private|local|https/i.test(r.text) ? 'SignuDoc refuses private and plain-http webhook addresses unless WEBHOOK_ALLOW_PRIVATE_URLS=1 is set in its env, and then needs a restart.' : '' });
        secrets.add(r.json.secret); webhookId = r.json.endpoint?.id || null;
        persistApp({ SIGNUDOC_WEBHOOK_SECRET: r.json.secret });
        log.changed(`webhook to ${webhookUrl} created and its signing secret saved to ${opts.appEnv}`);
      }
    }
  };
  await applyWebhook(wd.steps);
  if (!wd.steps.length) log.ok(`webhook to ${webhookUrl} exists and is on for all envelope events`);

  // --- 7. the app env ---
  // SIGNUDOC_PUBLIC_URL only where the two differ; one left from before is brought back in line.
  persistApp({ SIGNUDOC_URL: adminUrl, ...(split || aEnv.SIGNUDOC_PUBLIC_URL ? { SIGNUDOC_PUBLIC_URL: publicUrl } : {}) });

  // --- 8. restart the app when its env changed ---
  if (appEnvChanged) {
    if (opts.restart) { restart(opts.appUnit); log.info(`restarted ${opts.appUnit}`); }
    else log.warn(`restart ${opts.appUnit} so it reads the new settings`);
  }

  // --- 9. verify ---
  let verifyError = null;
  const app = makeClient({ baseUrl: appUrl, transport, sleep });
  // Wait for the app to answer and report SignuDoc configured (after a restart it needs a moment).
  const waitApp = async () => {
    const until = Date.now() + opts.waitSec * 1000;
    for (;;) {
      const cfg = await app.call({ method: 'GET', path: '/api/sign/config' }, { cookies: false });
      if (cfg.status === 200 && cfg.json?.configured && [publicUrl, adminUrl].includes(cfg.json.signudocOrigin)) return cfg.json;
      const settled = cfg.status === 200 && !opts.restart; // answering, but with old settings and nobody restarting it
      if (settled || Date.now() >= until) throw new Error(cfg.status === 200 ? `the app's /api/sign/config says ${cfg.json?.configured ? 'configured for ' + cfg.json.signudocOrigin : 'not configured'}${opts.restart ? '' : ` (restart ${opts.appUnit})`}` : `the app did not answer at ${appUrl} (${why(cfg)})`);
      await sleep(2000);
    }
  };
  try {
    const cfg = await waitApp();
    log.ok(`the app reports e-signature configured (${cfg.signudocOrigin})`);
    if (cfg.signudocOrigin !== publicUrl) log.warn(`signing links are at ${publicUrl}, but this app version does not read SIGNUDOC_PUBLIC_URL: signing on screen will not load until the app is updated`);
    const reach = await makeClient({ baseUrl: adminUrl, transport, sleep }).call(requests.me(), { bearer: aEnv.SIGNUDOC_API_KEY, cookies: false });
    if (reach.status === 200) log.ok(`SignuDoc answers the API key at ${adminUrl}`); else log.warn(`the address ${adminUrl} did not accept the API key from here (${why(reach)}); the app server must be able to reach it`);
    if (!webhookId) { const l = await sd.call(requests.listWebhooks()); webhookId = (l.json?.endpoints || []).find(e => sameUrl(e.url, webhookUrl))?.id; }
    let ping = await sd.call(requests.testWebhook(webhookId));
    const madeNow = changes.some(c => /^webhook to .* created/.test(c));
    if (ping.json?.delivery?.status !== 'delivered' && !madeNow && [401, 500].includes(ping.json?.delivery?.lastStatusCode)) {
      log.warn('the app rejected the test event: the webhook secret in the app env does not match; replacing the webhook');
      await applyWebhook([{ op: 'delete', id: webhookId }, { op: 'create', events: wd.events }]);
      if (opts.restart) { restart(opts.appUnit); log.info(`restarted ${opts.appUnit}`); }
      await waitApp();
      ping = await sd.call(requests.testWebhook(webhookId));
    }
    const d = ping.json?.delivery;
    if (d?.status === 'delivered') log.ok('a signed test event reached the app and was accepted');
    else throw new Error(`the test event was not accepted (${ping.status !== 200 ? why(ping) : `status ${d?.status}, app answered ${d?.lastStatusCode ?? 'nothing'}${d?.lastError ? ', ' + d.lastError : ''}`})`);
  } catch (e) { verifyError = e; }
  await sd.call(requests.signOut());

  if (verifyError) { out(redact(`\nSet up, but the final check failed: ${verifyError.message}`)); return 3; }
  out(changes.length ? `\nDone. ${changes.length} change${changes.length === 1 ? '' : 's'} made.` : '\nDone. Nothing needed changing.');
  return 0;

  // Write managed values into the app env now (in place, 0600), and say so once per key.
  function persistApp(values) {
    const cur = parseEnv(readText(opts.appEnv, 'the app env file'));
    const upd = {}; for (const [k, v] of Object.entries(values)) if (cur[k] !== v) upd[k] = v;
    if (!Object.keys(upd).length) return;
    const r = setEnvValues(readText(opts.appEnv, 'the app env file'), upd);
    if (r.changed) { writeEnvFile(opts.appEnv, r.text, fsx); appEnvChanged = true; }
    aEnv = { ...aEnv, ...upd };
    for (const k of ['SIGNUDOC_URL', 'SIGNUDOC_PUBLIC_URL']) if (upd[k]) log.changed(`${k} set to ${upd[k]} in ${opts.appEnv}`);
  }
}

// ---------------- entry ----------------
async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); console.error(USAGE); process.exit(2); }
  if (opts.help) { console.log(USAGE); return; }
  try { process.exitCode = await run(opts); }
  catch (e) {
    if (e instanceof StepError) { console.error(`\nFAILED: ${e.message}`); if (e.hint) console.error(`  ${e.hint}`); process.exitCode = e.code; }
    else { console.error(`\nFAILED: unexpected error: ${e.message}`); process.exitCode = 1; }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
