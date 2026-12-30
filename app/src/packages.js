// Document packages: pick documents from every source, build one zip with a printable index, an index.csv and a
// manifest of SHA-256 hashes, and keep a record of what was sent to whom. Pure: no DOM, no network. The sources are
// listed by packageSources.js; the page is packagesUi.js; share links (server mode) are api/_lib/accounts/packageShares.js.
// See PACKAGES.md.
//
// A catalog entry (what can go in a package):
//   { ref, source, group, title, ext, mime, date, holderIds, roundKeys, formation, signed, sensitive, load() }
//   ref        stable reference stored in a package: 'gen:cert:<id>', 'up:<id>', 'sig:<envelope>:signed', 'rep:ledger', 'ocf:export', 'val:<run>'
//   source     generated | upload | signed | report | ocf | valuation
//   sensitive  'ein' for a document that is about the company's EIN (left out unless the EIN box is ticked)
//   load()     -> string | Uint8Array, the file as it will be put in the zip (originals come back untouched)
import { uid, DATA_ROOM_PRESET } from './model.js';
import { zipStore } from './zipWrite.js';
import { page } from './docs.js';
import { scrubEins } from './docSensitive.js';

export { DATA_ROOM_PRESET, migrateDataRooms } from './model.js';

export const SOURCES = { generated: 'Generated document', upload: 'Uploaded original', signed: 'Signed document', report: 'Report', ocf: 'Open Cap Table export', valuation: 'Valuation report' };
export class PackageError extends Error { constructor(message, code = 'invalid') { super(message); this.code = code; } }

// ------------------------------------------------------------------------------------------------ roles
// Only owners and admins may prepare, download or share a package. A viewer can read the disclosure history; a holder
// portal user is not a company member at all and never reaches the app that holds this code.
export const canManagePackages = (role) => role === 'owner' || role === 'admin';
export function requireManager(actor) {
  if (!actor || !canManagePackages(actor.role)) throw new PackageError('Only an owner or admin can prepare packages.', 'forbidden');
}

// ------------------------------------------------------------------------------------------------ hashing and names
const enc = new TextEncoder();
export const toBytes = (c) => (typeof c === 'string' ? enc.encode(c) : c instanceof Uint8Array ? c : new Uint8Array(c));
export async function sha256Hex(content) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', toBytes(content));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
// A title that is safe as a file name on every system: no path characters, no control characters, no "..", no
// colon (the zip writer refuses those), at most `max` characters, never empty.
export function safeTitle(title, fallback = 'Document', max = 80) {
  const t = String(title ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ').replace(/\.{2,}/g, '.').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '').slice(0, max).trim();
  return t || fallback;
}
// 'NN - Title.ext', numbered from 1 and padded to two digits (three when the package has 100 or more files).
export const fileName = (n, title, ext, width = 2) => `${String(n).padStart(width, '0')} - ${safeTitle(title)}.${String(ext || 'bin').replace(/[^\w]/g, '').toLowerCase() || 'bin'}`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A spreadsheet treats a cell that starts with = + - @ as a formula; a leading apostrophe keeps it text.
const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
export const csvText = (rows) => rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

// ------------------------------------------------------------------------------------------------ EIN
// Text files (generated documents, reports, JSON) have the company EIN, and any EIN-shaped number, replaced.
// Originals are never edited: a document that is about the EIN (the IRS letter) is left out instead.
export function redactEin(text, ein) {
  let out = scrubEins(String(text ?? '')).replace(/••-•••\d{4}/g, '[EIN omitted]');
  const digits = String(ein ?? '').replace(/\D/g, '');
  if (digits.length === 9) out = out.replace(new RegExp(`(?<!\\d)${digits.slice(0, 2)}\\s?[-–—]?\\s?${digits.slice(2)}(?!\\d)`, 'g'), '[EIN omitted]');
  return out;
}

// ------------------------------------------------------------------------------------------------ filters
// Quick filters over the catalog: by stakeholder, by round, corporate formation, all signed documents, a source or a search.
export function filterEntries(entries, f = {}) {
  const q = String(f.q || '').trim().toLowerCase();
  return entries.filter(e =>
    (!f.holderId || (e.holderIds || []).includes(f.holderId)) &&
    (!f.roundKey || (e.roundKeys || []).includes(f.roundKey)) &&
    (!f.formation || e.formation) &&
    (!f.signed || e.signed) &&
    (!f.source || e.source === f.source) &&
    (!q || (e.title + ' ' + e.group).toLowerCase().includes(q)));
}

// ------------------------------------------------------------------------------------------------ presets
// A preset chooses a starting set of documents from the catalog; the owner can change it before building.
export const FORMATION_DOCS_PRESET = 'formation-docs';
export const PRESETS = [
  { id: DATA_ROOM_PRESET, name: 'Investor data room', purpose: 'Investor due diligence', blurb: 'Ownership summary, funding history, incumbency, SAFE and note terms, your agreements, and the ownership table.',
    pick: (es) => es.filter(e => ['gen:ownership', 'gen:rounds', 'gen:incumbency', 'rep:captable'].includes(e.ref) || /^gen:(safe|doc):/.test(e.ref)).map(e => e.ref) },
  { id: 'formation', name: 'Corporate formation', purpose: 'Corporate formation records for counsel', blurb: 'Charter, bylaws, consents, founder stock paperwork and the other formation records on file.',
    pick: (es) => es.filter(e => e.formation && !e.sensitive).map(e => e.ref) },
  { id: FORMATION_DOCS_PRESET, name: 'Formation documents', purpose: 'Formation documents for counsel or diligence', blurb: 'The documents filed by a formation provider import (certificate of incorporation, bylaws, consents, founder stock paperwork, 83(b) election and proof of filing). Documents carrying the company EIN are left out unless you tick the EIN box. 83(b) elections can carry a personal taxpayer ID: look before you share.',
    pick: (es) => es.filter(e => e.source === 'upload' && e.formation && !e.sensitive).map(e => e.ref) },
  { id: 'signed', name: 'All signed documents', purpose: 'Signed documents and certificates', blurb: 'Every completed signed document with its certificate of completion.',
    pick: (es) => es.filter(e => e.signed).map(e => e.ref) },
  { id: 'blank', name: 'Choose my own', purpose: '', blurb: 'Start empty and pick documents one by one.', pick: () => [] },
];
export const presetById = (id) => PRESETS.find(p => p.id === id) || null;

// ------------------------------------------------------------------------------------------------ records
export const newPackageId = () => uid('pkg');
const iso = (now) => new Date(now).toISOString();
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

// Creates a package record in data.packages. `actor` = { role, email }.
export function createPackage(data, input, actor, { now = Date.now(), id = newPackageId() } = {}) {
  requireManager(actor);
  const name = clip(input.name, 120);
  if (!name) throw new PackageError('Give the package a name.');
  const refs = [...new Set((input.refs || []).filter(r => typeof r === 'string' && r))];
  const rec = {
    id, name, preset: input.preset || 'blank',
    recipient: { name: clip(input.recipientName, 120), email: clip(input.recipientEmail, 200), note: clip(input.recipientNote, 1000) },
    purpose: clip(input.purpose, 300), items: refs.map(ref => ({ ref })), includeEin: !!input.includeEin,
    createdBy: actor.email || '', createdAt: iso(now), updatedAt: iso(now), log: [], shares: [],
  };
  (data.packages || (data.packages = [])).push(rec);
  return rec;
}
export function updatePackage(data, id, input, actor, { now = Date.now() } = {}) {
  requireManager(actor);
  const p = (data.packages || []).find(x => x.id === id); if (!p) throw new PackageError('That package no longer exists.', 'not_found');
  if ('name' in input) { const n = clip(input.name, 120); if (!n) throw new PackageError('Give the package a name.'); p.name = n; }
  if ('recipientName' in input) p.recipient = { name: clip(input.recipientName, 120), email: clip(input.recipientEmail, 200), note: clip(input.recipientNote, 1000) };
  if ('purpose' in input) p.purpose = clip(input.purpose, 300);
  if ('includeEin' in input) p.includeEin = !!input.includeEin;
  if (input.refs) { const old = new Map(p.items.map(i => [i.ref, i])); p.items = [...new Set(input.refs)].map(ref => old.get(ref) || { ref }); }
  p.updatedAt = iso(now);
  return p;
}
export function deletePackage(data, id, actor) {
  requireManager(actor);
  const before = (data.packages || []).length;
  data.packages = (data.packages || []).filter(p => p.id !== id);
  return data.packages.length < before;
}
export function logEvent(data, id, actor, action, detail = {}, { now = Date.now() } = {}) {
  requireManager(actor);
  const p = (data.packages || []).find(x => x.id === id); if (!p) throw new PackageError('That package no longer exists.', 'not_found');
  const e = { id: uid('plog'), at: iso(now), by: actor.email || '', action, ...detail };
  (p.log || (p.log = [])).push(e); return e;
}
// After a build: keep each item's hash, size, title and date on the package and log the download.
export function recordBuild(data, id, built, actor, { now = Date.now(), action = 'download' } = {}) {
  requireManager(actor);
  const p = (data.packages || []).find(x => x.id === id); if (!p) throw new PackageError('That package no longer exists.', 'not_found');
  p.items = built.items.map(i => ({ ref: i.ref, title: i.title, file: i.path, source: i.source, date: i.date, size: i.size, sha256: i.sha256 }));
  p.excluded = built.excluded; p.builtAt = iso(now); p.updatedAt = iso(now); p.zipSha256 = built.zipSha256;
  (p.log || (p.log = [])).push({ id: uid('plog'), at: iso(now), by: actor.email || '', action, files: built.items.length, zipSha256: built.zipSha256, zipSize: built.zip.length });
  return p;
}

// ------------------------------------------------------------------------------------------------ building
// entries: the catalog entries chosen for the package, in order. Returns everything needed to download or share it.
export async function buildPackage({ pkg, entries, company = {}, preparedBy = '', now = Date.now(), includeEin = !!pkg?.includeEin }) {
  if (!entries.length) throw new PackageError('Choose at least one document.');
  const width = entries.length >= 100 ? 3 : 2;
  const items = [], excluded = [], files = {};
  let n = 0;
  for (const e of entries) {
    if (e.sensitive === 'ein' && !includeEin) { excluded.push({ ref: e.ref, title: e.title, reason: 'Contains the company EIN. Tick "Include the EIN" to add it.' }); continue; }
    let content;
    try { content = await e.load(); } catch (err) { excluded.push({ ref: e.ref, title: e.title, reason: 'Could not be read: ' + (err?.message || 'unknown error') }); continue; }
    if (typeof content === 'string' && !includeEin) content = redactEin(content, company.ein);
    const bytes = toBytes(content);
    if (!bytes.length) { excluded.push({ ref: e.ref, title: e.title, reason: 'The file is empty.' }); continue; }
    n++;
    const path = fileName(n, e.title, e.ext, width);
    files[path] = bytes;
    items.push({ ref: e.ref, path, title: e.title, source: e.source, sourceLabel: SOURCES[e.source] || e.source, group: e.group || '', date: e.date || '', mime: e.mime || 'application/octet-stream', size: bytes.length, sha256: await sha256Hex(bytes) });
  }
  if (!items.length) throw new PackageError('None of the chosen documents could be added.' + (excluded[0] ? ' ' + excluded[0].reason : ''));
  const preparedAt = iso(now);
  const co = { name: company.name || '', state: company.state || '', incorporated: company.incorporated || '' };
  if (includeEin && company.ein) co.ein = company.ein;
  const meta = { packageId: pkg.id, packageName: pkg.name, company: co, preparedBy, preparedAt, recipient: { ...(pkg.recipient || {}) }, purpose: pkg.purpose || '', einIncluded: !!includeEin };
  const html = indexHtml(meta, items, excluded);
  const csv = indexCsv(items);
  const indexFiles = { ['00 - Index.html']: toBytes(html), 'index.csv': toBytes(csv) };
  const listed = [
    ...Object.entries(indexFiles).map(([path, b]) => ({ path, title: path.startsWith('00') ? 'Index' : 'Index (CSV)', source: 'package', date: preparedAt.slice(0, 10), mime: path.endsWith('.csv') ? 'text/csv' : 'text/html', size: b.length })),
  ];
  for (const f of listed) f.sha256 = await sha256Hex(indexFiles[f.path]);
  const manifest = {
    format: 'equity-ledger-package/1', ...meta,
    files: [...listed, ...items.map(i => ({ path: i.path, title: i.title, source: i.source, sourceRef: i.ref, date: i.date, mime: i.mime, size: i.size, sha256: i.sha256 }))],
    excluded, note: 'Hashes are SHA-256 of each file exactly as it is in this zip. manifest.json cannot list its own hash.',
  };
  const all = { ...indexFiles, 'manifest.json': toBytes(JSON.stringify(manifest, null, 2)), ...files };
  const zip = zipStore(all, preparedAt.slice(0, 10));
  return { zip, zipSha256: await sha256Hex(zip), manifest, items, excluded, files: all, html, csv, fileName: zipName(pkg, company, preparedAt.slice(0, 10)) };
}
export const zipName = (pkg, company, date) => `${safeTitle((company?.name || 'company') + ' - ' + (pkg?.name || 'package'), 'package').replace(/\s+/g, '-')}-${date}.zip`;

export function indexCsv(items) {
  return csvText([['No.', 'File', 'Title', 'Source', 'Date', 'Size (bytes)', 'SHA-256'], ...items.map((i, k) => [String(k + 1).padStart(2, '0'), i.path, i.title, i.sourceLabel || i.source, i.date, i.size, i.sha256])]);
}
export function indexHtml(meta, items, excluded = []) {
  const rec = meta.recipient || {};
  const sz = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : Number(b) + ' bytes';
  return page(`${meta.packageName} - Index`, `<h1>${esc(meta.packageName)}</h1><p class="sub">${esc(meta.company.name)} · Document package · prepared ${esc(meta.preparedAt.slice(0, 10))}</p>
  <table>
  ${rec.name || rec.email ? `<tr><th>Prepared for</th><td>${esc(rec.name)}${rec.email ? ` &lt;${esc(rec.email)}&gt;` : ''}</td></tr>` : ''}
  ${meta.purpose ? `<tr><th>Purpose</th><td>${esc(meta.purpose)}</td></tr>` : ''}
  ${rec.note ? `<tr><th>Note</th><td>${esc(rec.note)}</td></tr>` : ''}
  <tr><th>Prepared by</th><td>${esc(meta.preparedBy)}</td></tr>
  <tr><th>Package id</th><td>${esc(meta.packageId)}</td></tr>
  <tr><th>Company tax ID (EIN)</th><td>${meta.einIncluded ? 'Included where it appears' : 'Left out'}</td></tr>
  </table>
  <h2>Contents</h2>
  <table><thead><tr><th>No.</th><th>File</th><th>Source</th><th>Date</th><th class="r">Size</th></tr></thead><tbody>
  ${items.map((i, k) => `<tr><td>${String(k + 1).padStart(2, '0')}</td><td>${esc(i.path)}<br><small style="color:#666;font-family:monospace;word-break:break-all">SHA-256 ${esc(i.sha256)}</small></td><td>${esc(i.sourceLabel || i.source)}</td><td>${esc(i.date)}</td><td class="r">${esc(sz(i.size))}</td></tr>`).join('')}</tbody></table>
  ${excluded.length ? `<h2>Left out</h2><table>${excluded.map(x => `<tr><td>${esc(x.title)}</td><td>${esc(x.reason)}</td></tr>`).join('')}</table>` : ''}
  <p class="note">Each file is listed with its SHA-256 hash in manifest.json and index.csv. Uploaded and signed documents are included exactly as filed. Generated documents are drafts made from the company's records on the date shown; the signed documents govern.</p>`);
}

// ------------------------------------------------------------------------------------------------ disclosure history
// One row per package, newest first, for the history table: who it went to, when, and how often it was downloaded or shared.
export function disclosureHistory(data, now = Date.now()) {
  return [...(data.packages || [])].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(p => {
    const log = p.log || [];
    const downloads = log.filter(l => l.action === 'download');
    const shares = (p.shares || []).map(s => ({ ...s, status: s.revokedAt ? 'revoked' : Date.parse(s.expiresAt) <= now ? 'expired' : 'active' }));
    return { id: p.id, name: p.name, preset: p.preset, recipient: p.recipient || {}, purpose: p.purpose || '', createdAt: p.createdAt, createdBy: p.createdBy, items: (p.items || []).length, built: !!p.builtAt,
      lastDownload: downloads.length ? downloads[downloads.length - 1].at : '', downloads: downloads.length, shares, log };
  });
}
