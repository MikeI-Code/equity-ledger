// A mail relay that looks like Resend to SignuDoc and sends through Amazon SES (the v2 HTTPS API, signed by
// api/_lib/email.js, so no extra dependency). SignuDoc points its resend SDK here with RESEND_BASE_URL; see SIGNING.md.
//   RESEND_API_KEY      the bearer key SignuDoc must send
//   EDGE_EMAIL_FROM     the one address mail goes out from; only the requested display name is kept
//   SES_REGION, SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY
//   EDGE_SEAL_HELP_URL  optional: the https page that publishes the seal's certificate; finished documents then arrive
//                       with the steps for checking the seal in Adobe Acrobat
// Answers POST /emails, POST /emails/batch and the /domains calls SignuDoc uses to decide whether email is ready.
// Every message is built here as MIME, so nothing a caller sends can add a header. Nothing logs an address or content.
// A repeated Idempotency-Key is not sent twice for 24 hours. That memory is held in the process: a restart forgets it,
// and when SES gives no answer (a timeout) whether it sent cannot be known, so a later retry sends again.
import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { signedHeaders, oneLine } from '../api/_lib/email.js';

export const MAX_REQUEST_BYTES = 40 * 1024 * 1024; // Resend's own limit; SignuDoc attaches at most 25 MB
const MAX_MESSAGE_BYTES = 40 * 1024 * 1024;        // SES v2's limit for one message
const LARGE_BYTES = 2 * 1024 * 1024;               // above this (attachments), one request at a time, so memory stays bounded
const MAX_WAITING = 50;
const TTL_MS = 24 * 3600 * 1000, MAX_KEYS = 5000, SES_TIMEOUT_MS = 60000;
export const DOMAIN_ID = 'edge-domain';

class ApiError extends Error {
  constructor(status, name, message, headers = {}) { super(message); this.status = status; this.code = name; this.headers = headers; }
}
const invalid = (message) => new ApiError(422, 'validation_error', message);
const sha = (s) => createHash('sha256').update(s).digest();

// ---------------- addresses and headers ----------------
const LOCAL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;
const DOMAIN = /^(?=.{1,253}$)[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)+$/;
// "a@b.test" or "Name <a@b.test>" -> {name, address}
export function parseAddress(value) {
  if (typeof value !== 'string' || value.length > 1000 || /[\u0000-\u001f\u007f]/.test(value)) throw invalid('Invalid email address.');
  const m = /^([^<>]*)<([^<>]*)>\s*$/.exec(value);
  const address = (m ? m[2] : value).trim(), at = address.lastIndexOf('@');
  const local = address.slice(0, at), domain = domainToASCII(address.slice(at + 1));
  if (at < 1 || !LOCAL.test(local) || !DOMAIN.test(domain)) throw invalid('Invalid email address.');
  return { name: m ? m[1].trim().replace(/^"(.*)"$/s, '$1') : '', address: `${local}@${domain}` };
}
const list = (v) => (v == null || v === '' ? [] : Array.isArray(v) ? v : [v]).map(parseAddress);

// RFC 2047 encoded words, split between characters so each word stays under 75 and each line stays short.
function encodedWords(text) {
  const words = []; let chunk = '';
  for (const ch of text) { if (Buffer.byteLength(chunk + ch) > 45) { words.push(chunk); chunk = ''; } chunk += ch; }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join('\r\n ');
}
const plain = (s, max) => s.length <= max && /^[\x20-\x7e]*$/.test(s) && !s.includes('=?');
const clean = (s, max) => oneLine(String(s ?? '').toWellFormed(), max);
function mailbox({ name, address }) {
  const n = clean(name, 100);
  if (!n) return address;
  return `${plain(n, 60) ? `"${n.replace(/["\\]/g, '\\$&')}"` : encodedWords(n)}\r\n <${address}>`;
}
const RESERVED = /^(from|to|cc|bcc|subject|sender|reply-to|return-path|date|message-id|mime-version|received|dkim-signature|content-.*|resent-.*|x-ses-.*)$/i;
function customHeaders(h) {
  if (h == null) return [];
  if (typeof h !== 'object' || Array.isArray(h) || Object.keys(h).length > 20) throw invalid('Invalid headers.');
  return Object.entries(h).map(([k, v]) => {
    if (!/^[A-Za-z0-9-]{1,76}$/.test(k) || RESERVED.test(k)) throw invalid('That header cannot be set.');
    if (typeof v !== 'string' || v.length > 900 || /[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/.test(v)) throw invalid('Invalid header value.');
    return `${k}: ${/^[\x20-\x7e\t]*$/.test(v) ? v : encodedWords(v.toWellFormed())}`;
  });
}

// ---------------- MIME ----------------
const wrap = (b64) => b64.replace(/.{76}/g, '$&\r\n');
const textPart = (type, text) => `Content-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(Buffer.from(String(text)).toString('base64'))}`;
function multipart(kind, parts) {
  const b = `el-${randomBytes(16).toString('hex')}`; // base64 bodies cannot contain a hyphen, so it cannot collide
  return `Content-Type: multipart/${kind}; boundary="${b}"\r\n\r\n${parts.map((p) => `--${b}\r\n${p}\r\n`).join('')}--${b}--`;
}
function attachmentPart(a) {
  if (!a || typeof a !== 'object') throw invalid('Invalid attachment.');
  if (a.path) throw invalid('Attachments by address are not supported; send the content.');
  if (typeof a.content !== 'string' || /[^A-Za-z0-9+/=\r\n]/.test(a.content)) throw invalid('Attachment content must be base64.');
  let name = clean(a.filename, 300).replace(/[/\\]/g, '_') || 'attachment';
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] || '';
  if ([...name].length > 60) name = [...name].slice(0, 60 - ext.length).join('') + ext;
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, '_');
  const star = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const type = /^[A-Za-z0-9.+-]{1,60}\/[A-Za-z0-9.+-]{1,80}$/.test(a.content_type || '') && !/^(multipart|message)\//i.test(a.content_type) ? a.content_type : 'application/octet-stream';
  const cid = /^[A-Za-z0-9._@+-]{1,200}$/.test(a.content_id || '') ? a.content_id : '';
  return [`Content-Type: ${type};\r\n name="${ascii}"`, `Content-Disposition: ${cid ? 'inline' : 'attachment'};\r\n filename="${ascii}";\r\n filename*=UTF-8''${star}`,
    ...(cid ? [`Content-ID: <${cid}>`] : []), 'Content-Transfer-Encoding: base64', '', wrap(Buffer.from(a.content, 'base64').toString('base64'))].join('\r\n');
}
// SES click tracking would send a private signing link through a tracking address and log it. ses:no-track turns that off
// for the link; SES removes the mark before delivery. Links in plain text are never tracked.
const untracked = (html) => html.replace(/<a(?=\s)(?![^>]*\sses:no-track)/gi, '<a ses:no-track');
// SignuDoc builds the sender's "review the envelope" link from the public address, which only serves signers. Those links
// go to the private address instead; signing and download links are left alone.
const adminLinks = ({ publicUrl, internalUrl } = {}) => (text) => publicUrl && internalUrl ? text.replaceAll(`${publicUrl}/envelopes/`, `${internalUrl}/envelopes/`) : text;
// The email that brings a finished document (SignuDoc tags it completion_notification) also says how to check the seal in
// Adobe Acrobat or Foxit. The certificate is inside the PDF, so there is no file to send. The sender's own notice has the same tag
// but only links to the envelope, so it is left alone.
const SEAL_INTRO = 'Optional: check the seal in Adobe Acrobat or Foxit PDF Reader on a computer';
const SEAL_WHY = 'The PDF carries a digital seal that shows where it came from and whether it has changed since. Your PDF reader may say the signer\'s identity is unknown until you trust the seal\'s certificate once:';
const SEAL_STEPS = ['Open the signed PDF in Acrobat or Acrobat Reader, click the signature (or open the Signature Panel) and choose Signature Properties.', 'Click Show Signer\'s Certificate. On the Details tab, compare the SHA-256 digest with the one published at the address below. Stop if they differ.',
  'If they match, open the Trust tab, click Add to Trusted Certificates and click OK.', 'Close the PDF and open it again. The Signature Panel should show the signature as valid and the document as unchanged.'];
const SEAL_FOXIT = 'In Foxit PDF Reader, right-click the signature, choose Signature Properties, then Show Certificate. Compare the SHA-256 in the same way before you trust the certificate on the Trust tab. Menu names vary a little between versions.';
const SEAL_NOTE = 'The seal is not each signer\'s own certificate. Who signed, and when, is in the certificate that comes with the document.';
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replaceAll('&#38;', '&amp;');
function sealHelp(m, { sealHelpUrl: url } = {}) {
  const finished = Array.isArray(m.tags) && m.tags.some((t) => t?.name === 'category' && t.value === 'completion_notification');
  if (!url || !finished || `${m.text} ${m.html}`.includes('/envelopes/')) return { text: '', html: '' };
  return {
    text: `\n\n${SEAL_INTRO}\n\n${SEAL_WHY}\n${SEAL_STEPS.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n${SEAL_FOXIT}\n\nPublished SHA-256: ${url}\n\n${SEAL_NOTE}\n`,
    html: `<p><strong>${SEAL_INTRO}</strong></p><p>${escapeHtml(SEAL_WHY)}</p><ol>${SEAL_STEPS.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol><p>${escapeHtml(SEAL_FOXIT)}</p><p>Published SHA-256: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p><p>${escapeHtml(SEAL_NOTE)}</p>`,
  };
}
// One message of the Resend API -> {to, cc, bcc, mime}
export function buildMessage(m, from, sites) {
  const relink = adminLinks(sites);
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw invalid('Invalid message.');
  if (m.scheduled_at || m.template) throw invalid('Scheduled and template emails are not supported.');
  const to = list(m.to), cc = list(m.cc), bcc = list(m.bcc), replyTo = list(m.reply_to);
  if (!to.length || to.length + cc.length + bcc.length > 50) throw invalid('Give between 1 and 50 recipients.');
  if (typeof m.subject !== 'string' || !m.subject.trim()) throw invalid('A subject is required.');
  const alt = [], help = sealHelp(m, sites);
  if (typeof m.text === 'string' && m.text) alt.push(textPart('text/plain', relink(m.text) + help.text));
  if (typeof m.html === 'string' && m.html) alt.push(textPart('text/html', untracked(relink(m.html) + help.html)));
  if (!alt.length) throw invalid('A text or html body is required.');
  if (m.attachments != null && !Array.isArray(m.attachments)) throw invalid('Invalid attachments.');
  const files = (m.attachments || []).map(attachmentPart);
  const body = alt.length > 1 ? multipart('alternative', alt) : alt[0];
  const subject = clean(m.subject, 500);
  const people = (l) => l.map(mailbox).join(',\r\n ');
  const head = [`From: ${mailbox({ name: parseAddress(m.from).name || 'Equity Ledger', address: from })}`, `To: ${people(to)}`, ...(cc.length ? [`Cc: ${people(cc)}`] : []),
    ...(replyTo.length ? [`Reply-To: ${people(replyTo)}`] : []), `Subject: ${plain(subject, 70) ? subject : encodedWords(subject)}`, ...customHeaders(m.headers), 'MIME-Version: 1.0'];
  const mime = head.join('\r\n') + '\r\n' + (files.length ? multipart('mixed', [body, ...files]) : body) + '\r\n';
  if (mime.length > MAX_MESSAGE_BYTES) throw invalid('The message is larger than 40 MB.');
  const addresses = (l) => l.map((a) => a.address);
  return { to: addresses(to), cc: addresses(cc), bcc: addresses(bcc), mime };
}

// ---------------- SES ----------------
// SES's answer -> what the resend SDK and SignuDoc understand. Only rate_limit_exceeded is retried by SignuDoc.
export function sesError(status, type, message) {
  const why = clean(String(message || '').replace(/\S+@\S+/g, '(address)'), 200);
  if (/daily/i.test(why) && /quota|exceeded/i.test(why)) return new ApiError(429, 'daily_quota_exceeded', 'The daily sending quota of the mail service is used up.');
  if (status === 429 || /Throttl|TooManyRequests|sending rate/i.test(`${type} ${why}`)) return new ApiError(429, 'rate_limit_exceeded', 'The mail service is limiting the sending rate.', { 'retry-after': '1' });
  if (status === 403 || status === 401) return new ApiError(500, 'application_error', `The mail service refused the relay's credentials or permissions (${clean(type, 60) || status}).`);
  if (status >= 500) return new ApiError(500, 'internal_server_error', 'The mail service had an error.');
  return invalid(`The mail service refused the message: ${why || clean(type, 60) || status}`);
}
async function sesSend(cfg, msg, { fetch: f, now }) {
  const host = `email.${cfg.region}.amazonaws.com`, path = '/v2/email/outbound-emails';
  const body = JSON.stringify({
    // no FromEmailAddress: it would replace the message's own From line (always cfg.from) and drop the sender's name
    Destination: { ToAddresses: msg.to, ...(msg.cc.length ? { CcAddresses: msg.cc } : {}), ...(msg.bcc.length ? { BccAddresses: msg.bcc } : {}) },
    Content: { Raw: { Data: Buffer.from(msg.mime).toString('base64') } },
  });
  let r;
  try { r = await f(`https://${host}${path}`, { method: 'POST', headers: signedHeaders({ host, path, body, ...cfg }, now()), body, signal: AbortSignal.timeout(SES_TIMEOUT_MS) }); }
  catch { throw new ApiError(500, 'application_error', 'The mail service did not answer.'); }
  const answer = await r.json().catch(() => ({}));
  if (!r.ok) {
    const type = String(r.headers?.get?.('x-amzn-errortype') || answer.__type || '').split(':')[0].split('#').pop();
    throw sesError(r.status, type, answer.message || answer.Message);
  }
  return { id: String(answer.MessageId || randomBytes(16).toString('hex')) };
}

// ---------------- the server ----------------
export function mailRelayConfig(env = process.env) {
  const c = { key: env.RESEND_API_KEY, from: env.EDGE_EMAIL_FROM, region: env.SES_REGION, id: env.SES_ACCESS_KEY_ID, secret: env.SES_SECRET_ACCESS_KEY };
  const missing = Object.entries({ RESEND_API_KEY: c.key, EDGE_EMAIL_FROM: c.from, SES_REGION: c.region, SES_ACCESS_KEY_ID: c.id, SES_SECRET_ACCESS_KEY: c.secret }).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`The mail relay needs ${missing.join(', ')}.`);
  if (c.key.length < 24) throw new Error('RESEND_API_KEY must be at least 24 characters.');
  if (!/^[a-z0-9-]+$/.test(c.region)) throw new Error('SES_REGION is not a region name.');
  let from; try { from = parseAddress(c.from); } catch { from = null; }
  if (!from || from.name) throw new Error('EDGE_EMAIL_FROM must be a bare email address.');
  const site = (v) => { try { return new URL(v).origin; } catch { return null; } };
  const page = site(env.EDGE_SEAL_HELP_URL) && new URL(env.EDGE_SEAL_HELP_URL);
  const sealHelpUrl = page && page.protocol === 'https:' ? page.href : null;
  return { ...c, sealHelpUrl, from: from.address, publicUrl: site(env.PUBLIC_SIGN_URL), internalUrl: site(env.EDGE_INTERNAL_URL) };
}

export function createMailRelay(cfg, { fetch: f = fetch, now = Date.now, log = console.error } = {}) {
  const seen = new Map(); // idempotency: key -> {hash, ids, total, running, at}
  const key = sha(`Bearer ${cfg.key}`);
  const domain = () => ({ object: 'domain', id: DOMAIN_ID, name: cfg.from.split('@')[1].toLowerCase(), status: 'verified', region: cfg.region, created_at: new Date(0).toISOString() });
  let waiting = 0, turn = Promise.resolve();

  // A large request waits for the one before it, unread, rather than being refused: SignuDoc gives up after a few
  // seconds of "try again", and the email would be lost. -> a function that lets the next one in
  async function takeTurn() {
    if (waiting >= MAX_WAITING) throw new ApiError(429, 'rate_limit_exceeded', 'The mail relay is busy.', { 'retry-after': '5', connection: 'close' });
    const before = turn; let done;
    turn = new Promise((resolve) => { done = resolve; });
    waiting++; await before; waiting--;
    return done;
  }

  // Sends the messages in order, remembering each one that went, so a retry after a failure sends only the rest.
  async function deliver(idem, hash, messages) {
    for (const [k, e] of seen) { if (now() - e.at < TTL_MS && seen.size <= MAX_KEYS) break; if (!e.running) seen.delete(k); }
    // without a key, only a half-sent batch is remembered (by its content), so that the retry does not repeat its start
    const k = idem ? `k:${idem}` : messages.length > 1 ? `h:${hash}` : null;
    let e = k && seen.get(k);
    if (e && now() - e.at >= TTL_MS && !e.running) e = null;
    if (e && e.hash !== hash) throw new ApiError(409, 'invalid_idempotent_request', 'This Idempotency-Key was used for a different message.');
    if (!e) { e = { hash, ids: [], running: null, at: now() }; if (k) { seen.delete(k); seen.set(k, e); } }
    if (e.ids.length === messages.length) return e.ids; // already sent
    e.running ??= (async () => {
      try {
        while (e.ids.length < messages.length) e.ids.push(await sesSend(cfg, messages[e.ids.length], { fetch: f, now }));
        if (k && !idem) seen.delete(k);
        return e.ids;
      } catch (err) { if (k && !e.ids.length) seen.delete(k); throw err; }
      finally { e.running = null; }
    })();
    return e.running;
  }

  const readBody = (req, size) => new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > size) { chunks.length = 0; reject(new ApiError(413, 'validation_error', 'The request is too large.', { connection: 'close' })); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
    req.on('close', () => { if (!req.complete) reject(new ApiError(400, 'validation_error', 'The request was cut off.')); });
  });

  async function handle(req) {
    if (!timingSafeEqual(sha(String(req.headers.authorization || '')), key)) throw new ApiError(401, 'missing_api_key', 'Missing or wrong API key.');
    const [path] = req.url.split('?');
    if (req.method === 'GET' && path === '/domains') return { object: 'list', has_more: false, data: [domain()] };
    if (req.method === 'GET' && path === `/domains/${DOMAIN_ID}`) return { ...domain(), records: [] };
    if (req.method === 'POST' && path === `/domains/${DOMAIN_ID}/verify`) return { object: 'domain', id: DOMAIN_ID };
    if (req.method === 'POST' && path === '/domains') throw new ApiError(403, 'validation_error', `This mail relay only sends from ${domain().name}. Use a sender address at that domain.`);
    if (req.method !== 'POST' || (path !== '/emails' && path !== '/emails/batch')) throw new ApiError(404, 'not_found', 'No such route.');

    const declared = Number(req.headers['content-length']);
    const size = Number.isFinite(declared) && declared >= 0 ? declared : MAX_REQUEST_BYTES;
    if (size > MAX_REQUEST_BYTES) throw new ApiError(413, 'validation_error', 'The request is too large.', { connection: 'close' });
    const done = size > LARGE_BYTES ? await takeTurn() : null;
    try {
      if (req.destroyed && !req.complete) throw new ApiError(400, 'validation_error', 'The request was cut off.');
      const raw = await readBody(req, size);
      let data; try { data = JSON.parse(raw.toString('utf8')); } catch { throw invalid('The request is not JSON.'); }
      const batch = path === '/emails/batch';
      if (batch && (!Array.isArray(data) || !data.length || data.length > 100)) throw invalid('A batch holds 1 to 100 messages.');
      const idem = String(req.headers['idempotency-key'] || '');
      if (idem.length > 256) throw invalid('The Idempotency-Key is too long.');
      // all are checked before the first is sent
      const messages = (batch ? data : [data]).map((m) => buildMessage(m, cfg.from, cfg));
      const ids = await deliver(idem, createHash('sha256').update(path).update(raw).digest('hex'), messages);
      return batch ? { data: ids } : ids[0];
    } finally { done?.(); }
  }

  const server = http.createServer((req, res) => {
    const send = (status, body, headers = {}) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify(body));
      if (!req.complete) req.resume(); // let the sender finish, so it reads the answer
    };
    handle(req).then((body) => send(200, body), (e) => {
      const known = e instanceof ApiError;
      const status = known ? e.status : 500;
      if (status !== 401 && status !== 404) log('[mail relay]', status, known ? e.code : `error ${e?.name}`);
      send(status, { statusCode: status, name: known ? e.code : 'internal_server_error', message: known ? e.message : 'Something went wrong.' }, known ? e.headers : {});
    });
  });
  server.headersTimeout = 10000; server.requestTimeout = 10 * 60000; // long enough to wait for a turn
  return server;
}
