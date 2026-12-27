// The public side of package share links: handlePackagePublic(Request, env) -> Response for
//   GET /p/<token>            a plain page: package and company name, who it is for, the files, the expiry, a download button
//   GET /p/<token>/download   the zip
// Nothing else is served, and nothing here reads company data: only the share row found by the token's hash.
// An unknown, malformed, expired or revoked token all give the same 404 page. The zip is decrypted only after the token
// checks out, and each view and download is logged (time, address, browser). Requests are rate limited per address,
// and repeated misses lock an address out for the window. See PACKAGES.md.
import { createAccountStore } from './accounts/store.js';
import { loadKeys } from './accounts/datakey.js';
import { findLiveShare, withZip, readShareMeta, readShareZip, recordAccess } from './accounts/packageShares.js';
import { limited } from './portal.js';

const WINDOW = 10 * 60 * 1000, MAX_REQUESTS = 60, MAX_MISSES = 10;
const misses = new Map();
const recentMisses = (ip, now) => (misses.get(ip) || []).filter(t => now - t < WINDOW).length;
const recordMiss = (ip, now) => {
  const h = (misses.get(ip) || []).filter(t => now - t < WINDOW); h.push(now); misses.set(ip, h);
  if (misses.size > 5000) for (const [k, v] of misses) if (!v.some(t => now - t < WINDOW)) misses.delete(k);
};
export const _resetPublicLimits = () => misses.clear();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HEAD = {
  'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const html = (status, body, extra = {}) => new Response(body, { status, headers: { ...HEAD, 'content-type': 'text/html; charset=utf-8', ...extra } });
const shell = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>
  body{font:16px/1.55 system-ui,-apple-system,'Segoe UI',sans-serif;color:#1d2230;background:#f6f7f9;margin:0;padding:32px 16px}
  main{max-width:720px;margin:0 auto;background:#fff;border:1px solid #dde1e8;border-radius:10px;padding:28px}
  h1{font-size:22px;margin:0 0 4px}.sub{color:#5b6372;margin:0 0 20px}table{width:100%;border-collapse:collapse;margin:14px 0}
  th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #e3e6ec;vertical-align:top;font-size:14px}td.r{text-align:right;white-space:nowrap}
  code{font:12px ui-monospace,Consolas,monospace;color:#5b6372;word-break:break-all}.btn{display:inline-block;background:#1f4fd8;color:#fff;text-decoration:none;padding:10px 18px;border-radius:7px;font-weight:600}
  .note{color:#5b6372;font-size:13px;margin-top:22px}</style></head><body><main>${inner}</main></body></html>`;
const gone = () => html(404, shell('Link not available', '<h1>This link is not available</h1><p class="sub">It may have expired or been withdrawn. Ask the sender for a new one.</p>'));
const size = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : b + ' bytes';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function page(token, meta, row) {
  return shell(`${meta.packageName} - ${meta.companyName}`, `<h1>${esc(meta.packageName)}</h1><p class="sub">${esc(meta.companyName)} · document package${meta.preparedAt ? ' · prepared ' + esc(meta.preparedAt.slice(0, 10)) : ''}</p>
  ${meta.recipientName ? `<p>Prepared for ${esc(meta.recipientName)}.</p>` : ''}${meta.note ? `<p>${esc(meta.note)}</p>` : ''}
  <p><a class="btn" href="/p/${esc(token)}/download" download>Download the zip (${esc(size(row.size || 0))})</a></p>
  <table><thead><tr><th>File</th><th class="r">Size</th></tr></thead><tbody>${meta.files.map(f => `<tr><td>${esc(f.name)}${f.sha256 ? `<br><code>SHA-256 ${esc(f.sha256)}</code>` : ''}</td><td class="r">${esc(size(f.size))}</td></tr>`).join('')}</tbody></table>
  <p class="note">This link works until ${esc(day(row.expiresAt))} and can be withdrawn by the sender. Each view and download is recorded. The zip contains an index, a manifest of SHA-256 hashes you can check against the list above, and the files.</p>`);
}

// A zip can be 150 MB and is held in memory while it is sent, so few are sent at once, and one that is not being
// taken is given up.
const MAX_SENDING = 4, MAX_SENDING_EACH = 2, STALL_MS = 60 * 1000, LONGEST_MS = 60 * 60 * 1000, PIECE = 64 * 1024;
const sending = new Map(); // address -> downloads under way
function takeTurn(ip) {
  const mine = sending.get(ip) || 0;
  if (mine >= MAX_SENDING_EACH || [...sending.values()].reduce((a, n) => a + n, 0) >= MAX_SENDING) return null;
  sending.set(ip, mine + 1);
  let over = false;
  return () => {
    if (over) return;
    over = true;
    const left = sending.get(ip) - 1;
    if (left) sending.set(ip, left); else sending.delete(ip);
  };
}
/** The file in pieces, each read when the last has gone. done() is called once, however it ends. */
function inPieces(bytes, done, { stallMs = STALL_MS, longestMs = LONGEST_MS } = {}) {
  let at = 0, rest = bytes, stalled, late;
  const end = () => { clearTimeout(stalled); clearTimeout(late); rest = null; done(); };
  const giveUp = (c) => { end(); c.error(new Error('the download was not taken')); };
  const after = (ms, c) => { const t = setTimeout(giveUp, ms, c); t.unref?.(); return t; };
  return new ReadableStream({
    start(c) { stalled = after(stallMs, c); late = after(longestMs, c); },
    pull(c) {
      clearTimeout(stalled);
      if (at >= rest.length) { end(); c.close(); return; }
      stalled = after(stallMs, c);
      c.enqueue(new Uint8Array(rest.subarray(at, at += PIECE)));
    },
    cancel: end,
  }, { highWaterMark: 1 });
}
export const _inPieces = inPieces;

export async function handlePackagePublic(req, env = process.env, { store: given, now = Date.now() } = {}) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { ...HEAD, allow: 'GET, HEAD' } });
    const m = new URL(req.url).pathname.match(/^\/p\/([^/]+)(\/download)?\/?$/);
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'local';
    const limit = () => html(429, shell('Slow down', '<h1>Too many requests</h1><p class="sub">Wait a few minutes and try again.</p>'), { 'retry-after': '600' });
    if (limited('pkg:' + ip, MAX_REQUESTS, WINDOW, now)) return limit();
    if (!m) return gone();
    if (recentMisses(ip, now) >= MAX_MISSES) return limit();
    const keys = loadKeys(env), store = given || await createAccountStore(env);
    let token; try { token = decodeURIComponent(m[1]); } catch { recordMiss(ip, now); return gone(); }
    const row = await findLiveShare(store, token, now);
    if (!row) { recordMiss(ip, now); return gone(); }
    const who = { ip, userAgent: req.headers.get('user-agent') || '' };
    if (m[2]) {
      const meta = readShareMeta(keys, row);
      const headers = { ...HEAD, 'content-type': 'application/zip', 'content-length': String(row.size), 'content-disposition': `attachment; filename="${meta.zipName}"` };
      if (req.method === 'HEAD') return new Response(null, { status: 200, headers });
      const done = takeTurn(ip);
      if (!done) return html(503, shell('Busy', '<h1>Other downloads are under way</h1><p class="sub">Try again in a minute.</p>'), { 'retry-after': '60' });
      try {
        const full = await withZip(store, row, now);
        if (!full) { done(); return gone(); }
        const bytes = readShareZip(keys, full);
        await recordAccess(store, row, 'download', who, now);
        return new Response(inPieces(bytes, done), { status: 200, headers });
      } catch (e) { done(); throw e; }
    }
    const meta = readShareMeta(keys, row);
    if (req.method === 'GET') await recordAccess(store, row, 'view', who, now);
    return html(200, page(token, meta, row));
  } catch (e) {
    console.error('[package link]', e?.code || e?.message);
    return html(500, shell('Something went wrong', '<h1>Something went wrong</h1><p class="sub">Try again later.</p>'));
  }
}
