// Open Cap Table Format (OCF) import: the inverse of ocf.js. Pure and browser-safe (no DOM, no Node-only APIs).
// Written against OCF schema v1.2.0 (github.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF), and tolerant of the
// 1.0 shapes the exporter in ocf.js writes.
//   readZip(bytes)           async  .ocf.zip bytes -> [{ name, text }]   (minimal reader, DecompressionStream)
//   parseOCFInput(fileList)  async  File/Blob/Uint8Array items (zip or loose JSON) -> parseOCF()
//   parseOCF(files)          sync   [{ name, text | json }] -> { manifest, objects, warnings }
//   ocfToLedger(objects)     sync   -> { draft: { company, stakeholders, classes, plans, fmvs, entries }, report }
// Rules: never guess (anything without a clean mapping goes to report.skipped with a reason), and dates stay plain
// 'YYYY-MM-DD' strings, never Date objects, so no time zone can move them.
import { isPlainId } from './plainValues.js';
import { deriveState, capTable } from './model.js';
import { windowFromOcf, fromComments } from './ocfEvents.js';
import { marksOf, isMark } from './ocfMarkers.js';
import { statedOmissions } from './ocfLimits.js';
import {
  markedVesting, markedWindow, markedRepurchase, markedTender, restrictedAward, splitEntry, markedAdjustment, markedSar, restoreEvents,
  followsFromReplay, markedTerms,
} from './ocfRestore.js';

export class OCFImportError extends Error {
  constructor(message, file) { super(message); this.name = 'OCFImportError'; if (file) this.file = file; }
}

// ---------- small helpers ----------
const dim = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
// 'YYYY-MM-DD' (or an ISO date-time, whose date part is kept as written) -> 'YYYY-MM-DD', or null when it is not a real date.
export function normDate(s) {
  if (typeof s !== 'string') return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/); if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim(y, mo) ? m[1] + '-' + m[2] + '-' + m[3] : null;
}
const numOf = (x) => (x === null || x === undefined || x === '' || typeof x === 'object' || typeof x === 'boolean') ? NaN : Number(x);
const monetary = (m) => (m && typeof m === 'object') ? numOf(m.amount) : numOf(m);
const posInt = (x) => { const n = numOf(x); return Number.isInteger(n) && n > 0 ? n : NaN; };
const ratioOf = (r) => { const n = numOf(r?.numerator), d = numOf(r?.denominator); return d > 0 && n > 0 ? { n, d } : null; };
const arr = (x) => Array.isArray(x) ? x : [];
const txt = (o) => [...arr(o?.comments).filter(c => !isMark(c)), o?.consideration_text, o?.reason_text].filter(s => typeof s === 'string' && s).join('; ');

// ---------- minimal ZIP reader ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

async function inflateRaw(bytes, limit, name) {
  if (typeof DecompressionStream === 'undefined') throw new OCFImportError('This browser cannot read compressed ZIP files (no DecompressionStream). Select the loose .json files instead.', name);
  const ds = new DecompressionStream('deflate-raw');
  const w = ds.writable.getWriter();
  w.write(bytes).catch(() => {}); w.close().catch(() => {});
  const rd = ds.readable.getReader(); const chunks = []; let total = 0;
  try {
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      total += value.length; if (total > limit) throw new OCFImportError(`${name} is larger than ${Math.round(limit / 1048576)} MB once unpacked; refusing to open it.`, name);
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof OCFImportError) throw e;
    throw new OCFImportError(`${name} in the ZIP could not be decompressed (the file looks corrupt).`, name);
  }
  const out = new Uint8Array(total); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// Reads the entries of a ZIP (stored or deflate). Returns [{ name, bytes }] for every file entry, skipping folders.
export const ZIP_LIMITS = { maxEntryBytes: 64 * 1048576, maxEntries: 5000, maxTotalBytes: 512 * 1048576 };
export async function readZipEntries(input, { maxEntryBytes = ZIP_LIMITS.maxEntryBytes, maxEntries = ZIP_LIMITS.maxEntries, maxTotalBytes = ZIP_LIMITS.maxTotalBytes } = {}) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length < 22) throw new OCFImportError('This is not a valid ZIP file (it is too small).');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new OCFImportError('This is not a valid ZIP file (no central directory found; it may be truncated).');
  const count = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOff = dv.getUint32(eocd + 16, true);
  if (count === 0xFFFF || cdOff === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) throw new OCFImportError('ZIP64 archives are not supported. Re-create the .ocf.zip without ZIP64, or select the loose .json files.');
  if (cdOff + cdSize > buf.length) throw new OCFImportError('This ZIP file is damaged (its directory points past the end of the file).');
  if (count > maxEntries) throw new OCFImportError(`The ZIP holds ${count} files; at most ${maxEntries} are accepted.`);
  const dec = new TextDecoder('utf-8'); const out = [];
  const parts = []; // where each file's data is, all known before anything is unpacked
  let p = cdOff, unpacked = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new OCFImportError('This ZIP file is damaged (bad directory entry).');
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + el + cl;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new OCFImportError(`${name} in the ZIP is password-protected; remove the password and try again.`, name);
    if (usize > maxEntryBytes) throw new OCFImportError(`${name} is larger than ${Math.round(maxEntryBytes / 1048576)} MB; refusing to open it.`, name);
    // the declared size is checked against what comes out below, so the running total bounds what is unpacked
    unpacked += usize;
    if (unpacked > maxTotalBytes) throw new OCFImportError(`The ZIP unpacks to more than ${Math.round(maxTotalBytes / 1048576)} MB; refusing to open it.`);
    if (lho + 30 > buf.length || dv.getUint32(lho, true) !== 0x04034b50) throw new OCFImportError(`${name} in the ZIP is damaged (bad local header).`, name);
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    if (start + csize > buf.length) throw new OCFImportError(`${name} in the ZIP is truncated.`, name);
    parts.push({ name, method, crc, usize, from: lho, start, end: start + csize });
  }
  // every file has data of its own: one piece of data named by many files would be unpacked again for each
  const inOrder = [...parts].sort((a, b) => a.from - b.from);
  if (inOrder.some((x, i) => i && x.from < inOrder[i - 1].end)) throw new OCFImportError('This ZIP file is damaged (two of its files share the same data).');
  for (const { name, method, crc, usize, start, end } of parts) {
    const raw = buf.subarray(start, end);
    let bytes;
    if (method === 0) bytes = raw;
    else if (method === 8) bytes = await inflateRaw(raw, maxEntryBytes, name);
    else throw new OCFImportError(`${name} in the ZIP uses an unsupported compression method (${method}).`, name);
    if (bytes.length !== usize || crc32(bytes) !== crc) throw new OCFImportError(`${name} in the ZIP is corrupt (its checksum does not match).`, name);
    out.push({ name, bytes });
  }
  if (!out.length) throw new OCFImportError('The ZIP file is empty.');
  return out;
}
const decodeText = (bytes) => new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '');
export async function readZip(input, opts) {
  const ents = await readZipEntries(input, opts);
  return ents.filter(e => /\.json$/i.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name) && !/(^|\/)\._/.test(e.name)).map(e => ({ name: e.name, text: decodeText(e.bytes) }));
}

// Accepts File/Blob-like items ({ name, arrayBuffer() }) or { name, bytes|text|json }; a ZIP (by signature or .zip name) is unpacked.
export async function parseOCFInput(items) {
  const files = []; let fromZip = false;
  for (const it of arr(items)) {
    const name = it.name || 'file';
    let bytes = it.bytes ? new Uint8Array(it.bytes) : typeof it.arrayBuffer === 'function' ? new Uint8Array(await it.arrayBuffer()) : null;
    if (!bytes) { files.push(it); continue; }
    if ((bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) || /\.zip$/i.test(name)) {
      let z; try { z = await readZip(bytes); } catch (e) { if (e instanceof OCFImportError) { e.file = e.file || name; e.message = `${name}: ${e.message}`; } throw e; }
      fromZip = true; files.push(...z);
    } else files.push({ name, text: decodeText(bytes) });
  }
  return parseOCF(files, { fromZip });
}

// ---------- parsing ----------
const TYPE_GROUP = { STAKEHOLDER: 'stakeholders', STOCK_CLASS: 'stockClasses', STOCK_PLAN: 'stockPlans', VESTING_TERMS: 'vestingTerms', VALUATION: 'valuations' };
const MANIFEST_LISTS = ['stakeholders_files', 'stock_classes_files', 'stock_plans_files', 'vesting_terms_files', 'valuations_files', 'transactions_files', 'stock_legend_templates_files', 'financings_files', 'documents_files'];
const base = (p) => String(p || '').split(/[\\/]/).pop().toLowerCase();

export function parseOCF(input, { fromZip = false } = {}) {
  const list = Array.isArray(input) ? input : Object.entries(input || {}).map(([name, v]) => typeof v === 'string' ? { name, text: v } : { name, json: v });
  if (!list.length) throw new OCFImportError('No files were provided.');
  const warnings = []; const docs = [];
  for (const f of list) {
    const name = f.name || 'file';
    let json = f.json;
    if (json === undefined) {
      try { json = JSON.parse(String(f.text ?? '').replace(/^﻿/, '')); }
      catch (e) { throw new OCFImportError(`${name} is not valid JSON (${String(e.message).replace(/^JSON\.parse: /, '')}).`, name); }
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new OCFImportError(`${name} is not an Open Cap Table Format file (expected a JSON object).`, name);
    const vals = Object.values(json);
    if (!json.file_type && Array.isArray(json.transactions) && (json.issuer || Array.isArray(json.stakeholders))) {
      // a single combined package ({ issuer, stakeholders, stockClasses, transactions, valuations, ... }), as some producers write
      const items = (a) => ({ file_type: 'OCF_ITEMS', items: arr(a) });
      docs.push({ name: name + ' (manifest)', json: { file_type: 'OCF_MANIFEST_FILE', ocf_version: json.ocf_version || json.ocfVersion, issuer: json.issuer } });
      for (const k of ['stakeholders', 'stockClasses', 'stockPlans', 'vestingTerms', 'valuations', 'transactions']) docs.push({ name: name + ' ' + k, json: items(json[k]) });
    } else if (!json.file_type && vals.length && vals.every(v => v && typeof v === 'object' && typeof v.file_type === 'string')) {
      for (const [k, v] of Object.entries(json)) docs.push({ name: k, json: v }); // one JSON holding several files, as the exporter downloads
    } else if (!json.file_type) {
      if (fromZip) { warnings.push(`${name} is not an Open Cap Table Format file (no "file_type") and was ignored.`); continue; }
      throw new OCFImportError(`${name} is not an Open Cap Table Format file (it has no "file_type").`, name);
    } else docs.push({ name, json });
  }
  const objects = { issuer: null, stakeholders: [], stockClasses: [], stockPlans: [], vestingTerms: [], valuations: [], transactions: [], other: [] };
  let manifest = null; const names = new Set();
  for (const { name, json } of docs) {
    names.add(base(name));
    if (json.file_type === 'OCF_MANIFEST_FILE') {
      if (manifest) { warnings.push(`More than one manifest was provided; ${name} was ignored.`); continue; }
      manifest = json; objects.issuer = json.issuer || null; continue;
    }
    if (!Array.isArray(json.items)) throw new OCFImportError(`${name} has no "items" list.`, name);
    for (const it of json.items) {
      if (!it || typeof it !== 'object') { objects.other.push({ object_type: 'UNKNOWN', id: null, _note: 'not an object' }); continue; }
      const t = it.object_type;
      if (typeof t === 'string' && t.startsWith('TX_')) objects.transactions.push(it);
      else if (TYPE_GROUP[t]) objects[TYPE_GROUP[t]].push(it);
      else objects.other.push(it);
    }
  }
  if (!manifest) warnings.push('No manifest was provided; the company details (name, formation date) come only from what the other files say.');
  else {
    if (manifest.ocf_version && !/^1\./.test(String(manifest.ocf_version))) warnings.push(`This file is OCF version ${manifest.ocf_version}; only version 1.x is supported, so some data may be skipped.`);
    for (const k of MANIFEST_LISTS) for (const f of arr(manifest[k])) if (f && f.filepath && !names.has(base(f.filepath))) warnings.push(`The manifest lists ${f.filepath}, but that file was not provided.`);
  }
  const total = objects.stakeholders.length + objects.stockClasses.length + objects.stockPlans.length + objects.vestingTerms.length + objects.valuations.length + objects.transactions.length + objects.other.length;
  if (!total && !manifest) throw new OCFImportError('No Open Cap Table Format data was found in the selected files.');
  return { manifest, objects, warnings };
}

// accept a parsed result, bare objects, or the files themselves (a map of name -> JSON, or a list)
function toParsed(input) {
  if (input && input.objects && Array.isArray(input.objects.transactions)) return input;
  if (input && Array.isArray(input.transactions) && Array.isArray(input.stakeholders)) return { manifest: null, objects: input, warnings: input.warnings || [] };
  return parseOCF(input);
}

// ---------- vesting terms ----------
// Recognises the common shapes: start -> [cliff (once)] -> monthly instalments. Anything else is not guessed.
function readVesting(vt) {
  const conds = arr(vt?.vesting_conditions); const byId = Object.fromEntries(conds.map(c => [c.id, c]));
  const starts = conds.filter(c => c.trigger?.type === 'VESTING_START_DATE');
  if (starts.length !== 1) return { error: 'vesting terms do not have exactly one start condition' };
  const steps = []; let cur = starts[0]; const seen = new Set([cur.id]);
  while (arr(cur.next_condition_ids).length) {
    if (cur.next_condition_ids.length !== 1) return { error: 'vesting terms branch into several conditions' };
    const nx = byId[cur.next_condition_ids[0]];
    if (!nx || seen.has(nx.id)) return { error: 'vesting terms refer to a missing or repeated condition' };
    seen.add(nx.id);
    const t = nx.trigger;
    if (t?.type !== 'VESTING_SCHEDULE_RELATIVE' || t.period?.type !== 'MONTHS' || t.relative_to_condition_id !== cur.id) return { error: 'vesting terms use event, date or day based conditions' };
    const length = posInt(t.period.length), occ = posInt(t.period.occurrences);
    if (!(length > 0) || !(occ > 0)) return { error: 'vesting period is missing a length or number of occurrences' };
    steps.push({ length, occ, portion: nx.portion, c: nx }); cur = nx;
  }
  if (seen.size !== conds.length) return { error: 'vesting terms have conditions that are not part of one schedule' };
  const frac = (p) => { const n = numOf(p?.numerator), d = numOf(p?.denominator); return d > 0 && n >= 0 ? n / d : null; };
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  if (steps.length === 1) {
    const s = steps[0], months = s.length * s.occ;
    if (s.portion && !s.portion.remainder && frac(s.portion) !== null && !close(frac(s.portion) * s.occ, 1)) return { error: 'vesting portions do not add up to the whole grant' };
    return { months, cliffMonths: 0, every: s.length, startId: starts[0].id };
  }
  if (steps.length === 2 && steps[0].occ === 1) {
    const [a, b] = steps, months = a.length + b.length * b.occ;
    if (a.portion && frac(a.portion) !== null && !close(frac(a.portion), a.length / months)) return { error: 'the cliff vests an amount that is not proportional to its length' };
    if (b.portion && !b.portion.remainder && frac(b.portion) !== null && !close(frac(b.portion) * b.occ, (months - a.length) / months)) return { error: 'vesting portions do not add up to the whole grant' };
    return { months, cliffMonths: a.length, every: b.length, startId: starts[0].id };
  }
  return { error: 'vesting terms are not a plain cliff-then-monthly (or monthly) schedule' };
}

// ---------- conversion ----------
const ISSUANCE = new Set(['TX_STOCK_ISSUANCE', 'TX_EQUITY_COMPENSATION_ISSUANCE', 'TX_PLAN_SECURITY_ISSUANCE', 'TX_WARRANT_ISSUANCE', 'TX_CONVERTIBLE_ISSUANCE']);
const GRANT_ISS = new Set(['TX_EQUITY_COMPENSATION_ISSUANCE', 'TX_PLAN_SECURITY_ISSUANCE']);
const RETRACTION = new Set(['TX_STOCK_RETRACTION', 'TX_EQUITY_COMPENSATION_RETRACTION', 'TX_PLAN_SECURITY_RETRACTION', 'TX_WARRANT_RETRACTION', 'TX_CONVERTIBLE_RETRACTION']);
const EXERCISE = new Set(['TX_EQUITY_COMPENSATION_EXERCISE', 'TX_PLAN_SECURITY_EXERCISE', 'TX_WARRANT_EXERCISE']);
const GRANT_CANCEL = new Set(['TX_EQUITY_COMPENSATION_CANCELLATION', 'TX_PLAN_SECURITY_CANCELLATION', 'TX_WARRANT_CANCELLATION']);
const NO_EFFECT = /^TX_(STOCK|EQUITY_COMPENSATION|PLAN_SECURITY|WARRANT|CONVERTIBLE)_ACCEPTANCE$|^TX_STAKEHOLDER_/;
const rank = (t) => ISSUANCE.has(t) ? 1 : 2;
const REL = { FOUNDER: 'founder', EMPLOYEE: 'employee', ADVISOR: 'advisor', INVESTOR: 'investor', OFFICER: 'officer', EXECUTIVE: 'executive', NON_US_EMPLOYEE: 'international employee', EX_EMPLOYEE: 'ex-employee' };

export function ocfToLedger(input, { existing = null } = {}) {
  const P = toParsed(input), O = P.objects;
  const skipped = [], warnings = [...arr(P.warnings)], byType = {}; let mapped = 0;
  const skip = (o, reason) => skipped.push({ object_type: o?.object_type || 'UNKNOWN', id: o?.id ?? null, reason });
  const ok = (o) => { mapped++; byType[o.object_type] = (byType[o.object_type] || 0) + 1; };
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m); };
  const taken = new Set([...arr(existing?.stakeholders), ...arr(existing?.classes), ...arr(existing?.pools || existing?.plans), ...arr(existing?.ledger), ...arr(existing?.tenderOffers)].map(x => x.id));
  // an id is used as it is only when it is a plain one; every reference goes through the maps below
  let unnamed = 0;
  const mint = (given) => { const id = isPlainId(String(given)) ? given : 'item' + ++unnamed; let n = String(id), k = 1; while (taken.has(n)) n = (k === 1 ? 'ocf_' : 'ocf' + k + '_') + id, k++; taken.add(n); return n; };

  // --- company ---
  const iss = O.issuer || P.manifest?.issuer || {};
  const sub = [iss.country_subdivision_of_formation, iss.state_of_formation].find(x => typeof x === 'string' && x) || '';
  const company = { name: iss.legal_name || 'Imported company', state: sub === 'US-DE' ? 'Delaware' : sub, incorporated: normDate(iss.formation_date) || '' };
  for (const gap of statedOmissions(iss)) warn(gap);
  if (!iss.legal_name) warn('The OCF file has no issuer name; the company is called "Imported company".');

  // --- stakeholders ---
  const shMap = new Map(), stakeholders = [];
  const names = new Set(arr(existing?.stakeholders).map(s => String(s.name).toLowerCase()));
  for (const s of O.stakeholders) {
    if (!s.id || shMap.has(s.id)) { skip(s, s.id ? 'duplicate id' : 'missing id'); continue; }
    const nm = s.name?.legal_name || [s.name?.first_name, s.name?.last_name].filter(Boolean).join(' ');
    if (!nm) { skip(s, 'stakeholder has no name'); continue; }
    const rel = s.current_relationship || arr(s.current_relationships)[0] || '';
    const id = mint(s.id); shMap.set(s.id, id);
    if (names.has(nm.toLowerCase())) warn(`A stakeholder named "${nm}" already exists in this company; the import adds a separate record (use Merge stakeholders afterwards if they are the same person).`);
    stakeholders.push({ id, name: nm, relationship: REL[rel] || String(rel).toLowerCase().replace(/_/g, ' '), type: s.stakeholder_type === 'INSTITUTION' ? 'entity' : 'individual', email: s.contact_info?.primary_email?.email_address || (typeof s.contact_info?.email === 'string' ? s.contact_info.email : ''), title: '' });
    ok(s);
  }

  // --- stock classes ---
  const clsMap = new Map(), classes = [];
  for (const c of O.stockClasses) {
    if (!c.id || clsMap.has(c.id)) { skip(c, c.id ? 'duplicate id' : 'missing id'); continue; }
    if (c.class_type !== 'COMMON' && c.class_type !== 'PREFERRED') { skip(c, `unknown class_type ${JSON.stringify(c.class_type)}`); continue; }
    const auth = numOf(c.initial_shares_authorized);
    if (!Number.isInteger(auth) || auth < 0) { skip(c, 'initial_shares_authorized is not a whole number'); continue; }
    const pref = c.class_type === 'PREFERRED';
    const cm = arr(c.conversion_rights).map(r => r?.conversion_mechanism).find(m => m?.type === 'RATIO_CONVERSION');
    const cr = ratioOf(cm?.ratio);
    const cls = { id: mint(c.id), name: c.name || c.id, kind: pref ? 'preferred' : 'common', prefix: c.default_id_prefix || (pref ? 'PS' : 'CS'), authorized: auth, issuePrice: monetary(c.price_per_share) || 0, liqPref: pref ? (numOf(c.liquidation_preference_multiple) || 0) : 0, participating: false, seniority: numOf(c.seniority) || 0, conversionRatio: cr ? cr.n / cr.d : 1 };
    if (numOf(c.votes_per_share) === 0) cls.voting = false;
    if (c.participation_cap_multiple != null && numOf(c.participation_cap_multiple) > 0) { cls.participating = true; cls.participationCap = numOf(c.participation_cap_multiple); }
    if (pref && c.liquidation_preference_multiple == null) warn(`Class "${cls.name}" has no liquidation preference in the OCF file; it is set to 0x. Set it before running an exit waterfall.`);
    if (monetary(c.par_value) > 0) cls.par = monetary(c.par_value);
    clsMap.set(c.id, cls.id); classes.push(cls); ok(c);
  }
  const commonCls = classes.find(c => c.kind === 'common');

  // --- stock plans ---
  const planMap = new Map(), plans = [], planInfo = new Map(); const entries = [];
  const allDates = O.transactions.map(t => normDate(t.date)).filter(Boolean).sort();
  for (const p of O.stockPlans) {
    if (!p.id || planMap.has(p.id)) { skip(p, p.id ? 'duplicate id' : 'missing id'); continue; }
    const cid = (arr(p.stock_class_ids)[0]) || p.stock_class_id;
    if (arr(p.stock_class_ids).length > 1) warn(`Plan "${p.plan_name}" lists several stock classes; the first is used.`);
    let classId = clsMap.get(cid);
    if (!classId) { classId = commonCls?.id || ''; warn(`Plan "${p.plan_name || p.id}" has no usable stock class in the OCF file; it uses ${commonCls ? 'the common class' : 'no class'}.`); }
    const res = numOf(p.initial_shares_reserved);
    if (!Number.isInteger(res) || res < 0) { skip(p, 'initial_shares_reserved is not a whole number'); continue; }
    const id = mint(p.id); planMap.set(p.id, id);
    plans.push({ id, name: p.plan_name || p.id, classId, ...(marksOf(p).plan?.recycle === '0' ? { recycle: false } : {}) });
    planInfo.set(p.id, { cancel: p.default_cancellation_behavior, reserved: res, last: res });
    let d = normDate(p.board_approval_date) || normDate(p.stockholder_approval_date);
    if (!d) { d = allDates[0] || company.incorporated || ''; if (res) warn(`Plan "${p.plan_name || p.id}" has no approval date; its initial reserve is dated ${d || 'unknown'} (the earliest transaction).`); }
    if (res && d) entries.push({ id: mint('pool_' + p.id), type: 'pool', date: d, poolId: id, shares: res, note: 'Initial plan reserve', origin: { format: 'ocf', id: p.id, object_type: p.object_type } });
    ok(p);
  }

  // --- valuations ---
  const fmvs = [];
  for (const v of O.valuations) {
    const d = normDate(v.effective_date), px = monetary(v.price_per_share);
    if (v.valuation_type !== '409A') { skip(v, `valuation type ${JSON.stringify(v.valuation_type)} is not modelled (only 409A)`); continue; }
    if (!d || !(px > 0)) { skip(v, 'valuation needs a valid effective_date and a positive price_per_share'); continue; }
    fmvs.push({ id: mint(v.id || 'fmv'), date: d, value: px, source: v.provider || 'Imported from OCF' }); ok(v);
  }

  // --- vesting terms ---
  const vtMap = new Map(); for (const v of O.vestingTerms) { if (v.id) vtMap.set(v.id, readVesting(v)); ok(v); }

  // --- transactions: pre-pass ---
  const txAll = O.transactions.filter(t => t && t.id);
  for (const t of O.transactions) if (!t.id) skip(t, 'missing id');
  const seenTx = new Set(); const tx = [];
  for (const t of txAll) { if (seenTx.has(t.id)) { skip(t, 'duplicate id'); continue; } seenTx.add(t.id); tx.push(t); }
  const issBySec = new Map(); for (const t of tx) if (ISSUANCE.has(t.object_type)) { if (t.security_id && !issBySec.has(t.security_id)) issBySec.set(t.security_id, t); }
  const retractedBy = new Map(); for (const t of tx) if (RETRACTION.has(t.object_type) && t.security_id) retractedBy.set(t.security_id, t);
  const vestStartBy = new Map(); for (const t of [...tx].sort((a, b) => String(a.date).localeCompare(String(b.date)))) if (t.object_type === 'TX_VESTING_START' && t.security_id && !vestStartBy.has(t.security_id)) vestStartBy.set(t.security_id, t);
  // issuances that exist only to describe the result of another transaction (transfer, exercise, conversion)
  const child = new Map(); // security_id -> { parent, role }
  const claim = (ids, parent, role) => { for (const id of arr(ids)) if (issBySec.has(id) && !child.has(id)) child.set(id, { parent, role }); };
  for (const t of tx) {
    if (t.object_type === 'TX_STOCK_TRANSFER' || EXERCISE.has(t.object_type)) { claim(t.resulting_security_ids, t, 'result'); if (t.balance_security_id) claim([t.balance_security_id], t, 'balance'); }
    else if (t.object_type === 'TX_STOCK_CONVERSION') { claim(t.resulting_security_ids, t, 'result'); if (t.balance_security_id) claim([t.balance_security_id], t, 'balance'); }
    else if (t.object_type === 'TX_STOCK_REPURCHASE' && t.balance_security_id) claim([t.balance_security_id], t, 'balance');
  }
  const refused = new Set(tx.filter(t => marksOf(t).refused).map(t => t.security_id));
  const convResult = new Set(); for (const t of tx) if (t.object_type === 'TX_CONVERTIBLE_CONVERSION') for (const id of arr(t.resulting_security_ids)) convResult.add(id);
  const ordered = [...tx].map((t, i) => ({ t, i, d: normDate(t.date) })).sort((a, b) => ((a.d || '9') < (b.d || '9') ? -1 : (a.d || '9') > (b.d || '9') ? 1 : rank(a.t.object_type) - rank(b.t.object_type) || a.i - b.i)).map(x => x.t);

  // --- transactions: main pass ---
  const secs = new Map(); // OCF security id -> tracker
  const made = new Map(); // the same, kept after a security is used up
  const splits = new Map();
  const tenders = new Map(); // tender offers the buybacks in this file settle
  const track = (id, sec) => { secs.set(id, sec); made.set(id, { tx: issBySec.get(id), kind: sec.kind, entryId: sec.entryId }); };
  const origin = (t) => ({ format: 'ocf', id: isPlainId(t.id) ? t.id : null, object_type: t.object_type });
  const note = (t) => { const s = txt(t); return s ? { note: s } : {}; };
  const classUpdates = [];
  const resolved = new Map(); // child security id -> true when its parent mapped it
  let noVestWarn = false;

  const vestingFor = (t) => {
    const exact = markedVesting(t);
    if (exact) return exact;
    if (!t.vesting_terms_id) return { none: true };
    const v = vtMap.get(t.vesting_terms_id);
    if (!v) return { error: `vesting terms ${t.vesting_terms_id} were not provided` };
    if (v.error) return { error: v.error };
    const st = vestStartBy.get(t.security_id);
    if (st && st.vesting_condition_id !== v.startId) return { error: 'the vesting start refers to a condition other than the start of the schedule' };
    const d = st ? normDate(st.date) : normDate(t.date);
    if (!d) return { error: 'vesting start date is invalid' };
    if (!st) warn(`Some securities have vesting terms but no TX_VESTING_START; vesting is taken to start on the issue date.`);
    return { vestStart: d, months: v.months, cliffMonths: v.cliffMonths, every: v.every };
  };

  for (const t of ordered) {
    const T = t.object_type, date = normDate(t.date);
    if (child.has(t.security_id) && ISSUANCE.has(T) && child.get(t.security_id).parent && t === issBySec.get(t.security_id)) continue; // settled by its parent below
    if (!date) { skip(t, 'date is missing or not a valid YYYY-MM-DD date'); continue; }
    const holderOf = () => shMap.get(t.stakeholder_id);

    if (ISSUANCE.has(T)) {
      if (retractedBy.has(t.security_id)) { skip(t, `retracted by ${retractedBy.get(t.security_id).id}`); continue; }
      const holderId = holderOf();
      if (!t.security_id) { skip(t, 'missing security_id'); continue; }
      if (!holderId) { skip(t, `stakeholder ${t.stakeholder_id} was not imported`); continue; }
      if (T === 'TX_STOCK_ISSUANCE') {
        const classId = clsMap.get(t.stock_class_id), shares = posInt(t.quantity), price = monetary(t.share_price);
        if (!classId) { skip(t, `stock class ${t.stock_class_id} was not imported`); continue; }
        if (!(shares > 0)) { skip(t, 'quantity is not a positive whole number'); continue; }
        if (!(price >= 0)) { skip(t, 'share_price is missing or invalid'); continue; }
        const e = { id: mint(t.id), type: 'issue', date, holderId, classId, shares, price, ...note(t), origin: origin(t) };
        if (convResult.has(t.security_id)) e.source = 'SAFE conversion';
        if (t.stock_plan_id) { const pid = planMap.get(t.stock_plan_id); if (pid) e.poolId = pid; else warn(`Issuance ${t.id} refers to plan ${t.stock_plan_id}, which was not imported; it is not counted against a plan.`); }
        const vf = vestingFor(t);
        if (vf.error) warn(`Issuance ${t.id}: ${vf.error}; the shares are imported as fully vested.`);
        else if (!vf.none) e.restricted = { vestStart: vf.vestStart, months: vf.months, cliffMonths: vf.cliffMonths, every: vf.every, ...markedTerms(t).acceleration };
        if (arr(t.vestings).length) warn(`Issuance ${t.id} lists dated vestings; the ledger recomputes vesting from the schedule instead.`);
        entries.push(restrictedAward(e, t, refused.has(t.security_id))); track(t.security_id, { kind: 'cert', entryId: e.id, holderId, classId, shares, restricted: !!e.restricted }); ok(t); continue;
      }
      if (GRANT_ISS.has(T) || T === 'TX_WARRANT_ISSUANCE') {
        const warrant = T === 'TX_WARRANT_ISSUANCE';
        const shares = posInt(t.quantity);
        if (!(shares > 0)) { skip(t, warrant && t.quantity == null ? 'warrant quantity is not stated (quantity_source only)' : 'quantity is not a positive whole number'); continue; }
        let award, optionType;
        if (warrant) { award = 'WARRANT'; optionType = 'WARRANT'; }
        else {
          const ct = t.compensation_type;
          if (ct === 'OPTION_ISO') award = optionType = 'ISO';
          else if (ct === 'OPTION_NSO') award = optionType = 'NSO';
          else if (ct === 'OPTION') { if (t.option_grant_type === 'ISO' || t.option_grant_type === 'NSO') award = optionType = t.option_grant_type; else { skip(t, `option type ${JSON.stringify(t.option_grant_type)} is not ISO or NSO`); continue; } }
          else if (ct === 'RSU') award = optionType = 'RSU';
          else if (ct === 'CSAR' || ct === 'SSAR') { award = optionType = 'SAR'; }
          else { skip(t, `compensation_type ${JSON.stringify(ct)} is not supported`); continue; }
        }
        const vf = vestingFor(t);
        if (vf.error) { skip(t, `vesting cannot be represented: ${vf.error}`); continue; }
        let strike = award === 'SAR' ? monetary(t.base_price ?? t.exercise_price) : monetary(t.exercise_price);
        if (!(strike >= 0)) { strike = 0; if (award !== 'RSU' && award !== 'WARRANT') warn(`Grant ${t.id} has no exercise price; it is imported with a strike of 0.`); }
        const e = { id: mint(t.id), type: 'grant', date, label: t.custom_id || t.id, holderId, shares, strike, optionType, origin: origin(t), ...note(t), ...windowFromOcf(t.termination_exercise_windows), ...markedWindow(t) };
        if (award !== optionType || award === 'RSU' || award === 'SAR' || award === 'WARRANT') e.awardType = award;
        if (t.compensation_type === 'CSAR') e.settleIn = 'cash'; if (t.compensation_type === 'SSAR') e.settleIn = 'shares';
        if (t.stock_plan_id) { const pid = planMap.get(t.stock_plan_id); if (pid) e.poolId = pid; else warn(`Grant ${t.id} refers to plan ${t.stock_plan_id}, which was not imported.`); }
        else if (!warrant) warn(`Grant ${t.id} has no stock plan; it is not counted against any plan's reserve.`);
        if (t.stock_class_id && clsMap.get(t.stock_class_id)) e.classId = clsMap.get(t.stock_class_id);
        if (warrant && !e.classId) warn(`Warrant ${t.id} names no stock class; exercises are issued as ${commonCls ? 'the common class' : 'the first class'}.`);
        const exp = normDate(warrant ? t.warrant_expiration_date : t.expiration_date); if (exp) e.expiresOn = exp;
        if (vf.none) { if (warrant) { e.vestStart = date; e.months = 0; e.cliffMonths = 0; e.every = 1; } else { e.vestStart = date; e.months = 1; e.cliffMonths = 0; e.every = 1; if (!noVestWarn) { noVestWarn = true; warn('Some grants have no vesting terms; the ledger needs a schedule, so they are imported as vesting in full one month after the grant date.'); } } }
        else { e.vestStart = vf.vestStart; e.months = vf.months; e.cliffMonths = vf.cliffMonths; e.every = vf.every; }
        if (t.early_exercisable) e.allowEarlyExercise = true;
        Object.assign(e, markedTerms(t).acceleration, markedTerms(t).conditions);
        if (arr(t.termination_exercise_windows).length) warn('Termination exercise windows are not imported (the ledger does not track them).');
        entries.push(e); // the class a split of it goes by: its own, else its plan's, else common
        const classId = e.classId || plans.find(p => p.id === e.poolId)?.classId || commonCls?.id;
        track(t.security_id, { kind: 'grant', entryId: e.id, holderId, shares, used: 0, award, plan: t.stock_plan_id, classId }); ok(t); continue;
      }
      if (T === 'TX_CONVERTIBLE_ISSUANCE') {
        const amount = monetary(t.investment_amount);
        if (!(amount > 0)) { skip(t, 'investment_amount is missing or not positive'); continue; }
        if (t.convertible_type !== 'SAFE' && t.convertible_type !== 'NOTE') { skip(t, `convertible_type ${JSON.stringify(t.convertible_type)} is not modelled (only SAFE and NOTE)`); continue; }
        const want = t.convertible_type === 'SAFE' ? 'SAFE_CONVERSION' : 'CONVERTIBLE_NOTE_CONVERSION';
        let mech = arr(t.conversion_triggers).map(g => g?.conversion_right?.conversion_mechanism).find(m => m?.type === want);
        if (!mech && want === 'SAFE_CONVERSION') { const g = arr(t.conversion_triggers).find(x => x && (x.conversion_valuation_cap || x.conversion_discount != null)); if (g) mech = { type: want, conversion_valuation_cap: g.conversion_valuation_cap, conversion_discount: g.conversion_discount }; } // terms written directly on the trigger
        if (!mech) { skip(t, `no ${want} conversion mechanism (other mechanisms are not modelled)`); continue; }
        const e = { id: mint(t.id), type: 'safe', kind: t.convertible_type === 'SAFE' ? 'safe' : 'note', date, holderId, amount, cap: monetary(mech.conversion_valuation_cap) || 0, discount: numOf(mech.conversion_discount) || 0, rate: 0, maturity: normDate(marksOf(t).note?.maturity) || '', label: t.custom_id || t.id, mfn: !!mech.conversion_mfn, origin: origin(t), ...note(t) };
        if (e.kind === 'note') {
          const rates = arr(mech.interest_rates);
          if (rates.length !== 1 || (mech.compounding_type && mech.compounding_type !== 'SIMPLE')) { skip(t, 'only a single simple interest rate is modelled for notes'); continue; }
          e.rate = numOf(rates[0].rate) || 0;
        }
        if (numOf(t.pro_rata) > 0) warn(`Convertible ${t.id} has pro rata rights; the ledger records them separately, so it is not set.`);
        entries.push(e); secs.set(t.security_id, { kind: 'safe', entryId: e.id, holderId, amount }); ok(t); continue;
      }
    }

    const sec = secs.get(t.security_id);
    const gone = () => skip(t, retractedBy.has(t.security_id) ? `its security ${t.security_id} was retracted` : `security ${t.security_id} was not imported or is unknown`);
    const settle = (id, okFlag, why) => { const iss = issBySec.get(id); if (iss && child.get(id)?.parent) { okFlag ? ok(iss) : skip(iss, why); resolved.set(id, true); } };

    if (T === 'TX_STOCK_TRANSFER') {
      if (!sec || sec.kind !== 'cert') { gone(); for (const id of arr(t.resulting_security_ids)) settle(id, false, `result of ${t.id}, which was skipped`); continue; }
      const q = posInt(t.quantity);
      const fail = (why) => { skip(t, why); for (const id of [...arr(t.resulting_security_ids), t.balance_security_id]) if (id) settle(id, false, `result of ${t.id}, which was skipped`); };
      if (!(q > 0) || q > sec.shares) { fail('quantity is not a positive whole number within the certificate'); continue; }
      const resIds = arr(t.resulting_security_ids);
      if (resIds.length !== 1) { fail('a transfer needs exactly one resulting security'); continue; }
      const ri = issBySec.get(resIds[0]);
      if (!ri || ri.object_type !== 'TX_STOCK_ISSUANCE') { fail('the transferee cannot be identified (no issuance for the resulting security)'); continue; }
      const to = shMap.get(ri.stakeholder_id);
      if (!to) { fail(`transferee ${ri.stakeholder_id} was not imported`); continue; }
      if (posInt(ri.quantity) !== q) warn(`Transfer ${t.id}: the resulting security's quantity differs from the transfer quantity; the transfer quantity is used.`);
      const e = { id: mint(t.id), type: 'transfer', date, certId: sec.entryId, toHolderId: to, shares: q, ...note(t), origin: origin(t) };
      entries.push(e); settle(resIds[0], true);
      track(resIds[0], { kind: 'cert', entryId: e.id, holderId: to, classId: sec.classId, shares: q, restricted: sec.restricted });
      const bal = sec.shares - q;
      if (t.balance_security_id) {
        const bi = issBySec.get(t.balance_security_id);
        if (bal > 0) {
          if (bi) { if (shMap.get(bi.stakeholder_id) !== sec.holderId || posInt(bi.quantity) !== bal) warn(`Transfer ${t.id}: the balance security does not match the shares left with the transferor; the ledger keeps ${bal.toLocaleString('en-US')} shares with the transferor.`); settle(t.balance_security_id, true); }
          else warn(`Transfer ${t.id}: no issuance was given for the balance security; the remaining shares are kept with the transferor.`);
          track(t.balance_security_id, { kind: 'cert', entryId: e.id + '_r', holderId: sec.holderId, classId: sec.classId, shares: bal, restricted: sec.restricted });
        } else if (bi) settle(t.balance_security_id, false, 'a balance security was issued although nothing is left');
      }
      sec.shares = 0; sec.gone = true; secs.delete(t.security_id); ok(t); continue;
    }
    if (T === 'TX_STOCK_CANCELLATION') {
      if (!sec || sec.kind !== 'cert') { gone(); continue; }
      const q = posInt(t.quantity);
      if (marksOf(t).refused) {
        entries.push({ id: mint(t.id), type: 'offer', date, grantId: sec.entryId, status: 'declined', origin: origin(t) });
        secs.delete(t.security_id); ok(t); continue;
      }
      if (q !== sec.shares) { skip(t, 'partial cancellation: the ledger can only cancel a whole certificate'); continue; }
      entries.push({ id: mint(t.id), type: 'cancel_cert', date, certId: sec.entryId, ...(t.reason_text ? { note: t.reason_text } : {}), origin: origin(t) }); secs.delete(t.security_id); ok(t); continue;
    }
    if (T === 'TX_STOCK_REPURCHASE') {
      // what the holder keeps is described by its own issuance, which goes the way the repurchase does
      const kept = (okFlag) => { if (t.balance_security_id) settle(t.balance_security_id, okFlag, `balance of ${t.id}, which was skipped`); };
      if (!sec || sec.kind !== 'cert') { gone(); kept(false); continue; }
      const q = posInt(t.quantity), px = monetary(t.price);
      const extra = markedRepurchase(t);
      const offer = markedTender(t, clsMap);
      if (offer && !tenders.has(offer.id)) tenders.set(offer.id, { ...offer, id: mint(offer.id) });
      if (offer) extra.tenderId = tenders.get(offer.id).id;
      if (!sec.restricted && !offer) { skip(t, 'the ledger can only repurchase unvested restricted stock, and this certificate has no vesting'); kept(false); continue; }
      if (!(q > 0) || q > sec.shares || !(px >= 0)) { skip(t, 'quantity or price is invalid'); kept(false); continue; }
      entries.push({ id: mint(t.id), type: 'repurchase', date, certId: sec.entryId, shares: q, price: px, ...extra, ...note(t), origin: origin(t) });
      if (q < sec.shares) { const nid = t.balance_security_id; if (nid) { track(nid, { ...sec, entryId: entries[entries.length - 1].id + '_r', shares: sec.shares - q }); } warn(`Repurchase ${t.id} leaves a balance; later transactions on it are only imported if the balance security id is given.`); }
      kept(q < sec.shares);
      secs.delete(t.security_id); ok(t); continue;
    }
    if (GRANT_CANCEL.has(T)) {
      if (!sec || sec.kind !== 'grant') { gone(); continue; }
      if (followsFromReplay(t, issBySec.get(t.security_id))) { ok(t); continue; }
      const q = posInt(t.quantity), left = sec.shares - sec.used;
      if (!(q > 0) || q > left) { skip(t, 'quantity is not a positive whole number within the outstanding units'); continue; }
      const paid = fromComments(t.comments).cashOut;
      entries.push(paid
        ? { id: mint(t.id), type: 'cash_out', date, grantId: sec.entryId, units: q, ...paid, origin: origin(t) }
        : { id: mint(t.id), type: 'forfeit', date, grantId: sec.entryId, shares: q, ...(t.reason_text ? { reason: t.reason_text } : {}), origin: origin(t) });
      sec.used += q;
      const pi = planInfo.get(sec.plan); if (pi && pi.cancel && pi.cancel !== 'RETURN_TO_POOL') warn(`Plan ${sec.plan} retires cancelled shares (${pi.cancel}); the ledger always returns forfeited units to the plan.`);
      ok(t); continue;
    }
    if (EXERCISE.has(T)) {
      const failC = (why) => { skip(t, why); for (const id of arr(t.resulting_security_ids)) settle(id, false, `result of ${t.id}, which was skipped`); };
      if (!sec || sec.kind !== 'grant') { gone(); for (const id of arr(t.resulting_security_ids)) settle(id, false, `result of ${t.id}, which was skipped`); continue; }
      const resIds = arr(t.resulting_security_ids), ri = resIds.length === 1 ? issBySec.get(resIds[0]) : null;
      let q = posInt(t.quantity);
      if (T === 'TX_WARRANT_EXERCISE') q = ri ? posInt(ri.quantity) : NaN;
      if (resIds.length > 1) { failC('an exercise with several resulting securities is not modelled'); continue; }
      if (!(q > 0) || q > sec.shares - sec.used) { failC('quantity is not a positive whole number within the outstanding units'); continue; }
      if (ri) {
        if (ri.object_type !== 'TX_STOCK_ISSUANCE') { failC('the resulting security is not a stock issuance'); continue; }
        if (shMap.get(ri.stakeholder_id) !== sec.holderId) { failC('the shares were issued to someone other than the option holder'); continue; }
        if (posInt(ri.quantity) !== q && !fromComments(t.comments).net && !markedSar(t)) warn(`Exercise ${t.id}: the resulting stock quantity differs from the exercised quantity; the exercised quantity is used.`);
      } else if (resIds.length) warn(`Exercise ${t.id}: no issuance was found for the resulting security; the ledger issues the shares itself.`);
      const e = { id: mint(t.id), type: 'exercise', date, grantId: sec.entryId, shares: q, ...note(t), origin: origin(t) };
      const how = fromComments(t.comments);
      if (how.early) e.early = true;
      if (how.net) Object.assign(e, { method: 'net', fmv: how.net.fmv, withheldToPool: how.net.returned });
      Object.assign(e, markedSar(t));
      if (sec.award === 'RSU') e.type = 'settle';
      entries.push(e); sec.used += q;
      // a net or SAR exercise issues fewer shares than the units it uses
      if (resIds[0]) { if (ri) settle(resIds[0], true); track(resIds[0], { kind: 'cert', entryId: e.id, holderId: sec.holderId, classId: ri ? clsMap.get(ri.stock_class_id) : undefined, shares: (ri && posInt(ri.quantity)) || q, restricted: !!how.early }); }
      ok(t); continue;
    }
    if (T === 'TX_CONVERTIBLE_CONVERSION') {
      if (!sec || sec.kind !== 'safe') { gone(); continue; }
      if (t.quantity_converted != null || t.balance_security_id) { skip(t, 'partial conversion is not modelled'); continue; }
      const res = arr(t.resulting_security_ids).map(id => issBySec.get(id));
      if (!res.length || res.some(r => !r || r.object_type !== 'TX_STOCK_ISSUANCE')) { skip(t, 'the resulting stock issuance was not found'); continue; }
      entries.push({ id: mint(t.id), type: 'safe_convert', date, safeId: sec.entryId, shares: res.reduce((a, r) => a + (posInt(r.quantity) || 0), 0), origin: origin(t) });
      const made = new Set(res.map(r => secs.get(r.security_id)?.entryId));
      for (const x of entries) if (x.type === 'issue' && made.has(x.id)) x.safeId = sec.entryId;
      secs.delete(t.security_id); ok(t); continue;
    }
    if (RETRACTION.has(T)) {
      if (issBySec.has(t.security_id)) { ok(t); warn(`Security ${t.security_id} was retracted by ${t.id}; its issuance is not imported.`); } else skip(t, `security ${t.security_id} is unknown`);
      continue;
    }
    if (T === 'TX_STOCK_PLAN_POOL_ADJUSTMENT') {
      const pi = planInfo.get(t.stock_plan_id), pid = planMap.get(t.stock_plan_id), n = numOf(t.shares_reserved);
      if (!pi || !pid) { skip(t, `stock plan ${t.stock_plan_id} was not imported`); continue; }
      if (!Number.isInteger(n) || n < 0) { skip(t, 'shares_reserved is not a whole number'); continue; }
      const change = { id: mint(t.id), type: 'pool', date, poolId: pid, shares: n - pi.last };
      // an unchanged reserve records nothing
      if (change.shares !== 0) entries.push({ ...change, note: 'Plan reserve adjusted', origin: origin(t) });
      pi.last = n; ok(t); continue;
    }
    if (T === 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT') {
      const cid = clsMap.get(t.stock_class_id), n = numOf(t.new_shares_authorized);
      if (!cid) { skip(t, `stock class ${t.stock_class_id} was not imported`); continue; }
      if (!Number.isInteger(n) || n < 0) { skip(t, 'new_shares_authorized is not a whole number'); continue; }
      classUpdates.push({ cid, date, field: 'authorized', value: n, t }); ok(t); continue;
    }
    if (T === 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT') {
      const cid = clsMap.get(t.stock_class_id), r = ratioOf(t.new_ratio_conversion_mechanism?.ratio);
      if (!cid || !r) { skip(t, !cid ? `stock class ${t.stock_class_id} was not imported` : 'the new ratio is missing or invalid'); continue; }
      const adjusted = markedAdjustment(t);
      // our own files say what the adjustment was, so it is entered on its date and replayed among the splits
      if (adjusted) entries.push({ id: mint(t.id), type: 'anti_dilution', date, classId: cid, ...adjusted, origin: origin(t) });
      else classUpdates.push({ cid, date, field: 'conversionRatio', value: r.n / r.d, t });
      ok(t); continue;
    }
    if (T === 'TX_STOCK_CLASS_SPLIT') {
      const cid = clsMap.get(t.stock_class_id), r = ratioOf(t.split_ratio);
      if (!cid || !Number.isInteger(r?.n) || !Number.isInteger(r?.d) || !(r.n > 0 && r.d > 0)) { skip(t, !cid ? `stock class ${t.stock_class_id} was not imported` : 'the split ratio is missing or not in whole numbers'); continue; }
      const split = splitEntry(t, { classId: cid, numerator: r.n, denominator: r.d }, splits, () => ({ id: mint(t.id), type: 'split', date, numerator: r.n, denominator: r.d, rounding: 'down', origin: origin(t) }));
      if (split) entries.push(split);
      const times = (n) => Math.floor(n * r.n / r.d);
      // exercised and still outstanding units are rounded separately, as the split of an award does
      for (const s of secs.values()) if (s.classId === cid && s.shares) {
        if (s.kind === 'grant') { const left = times(s.shares - s.used); s.used = times(s.used); s.shares = s.used + left; } else s.shares = times(s.shares);
      }
      // a later change of a plan's reserve is measured from the reserve as split
      for (const [id, pi] of planInfo) if (plans.find(p => p.id === planMap.get(id))?.classId === cid) pi.last = times(pi.last);
      ok(t); continue;
    }
    if (T === 'TX_EQUITY_COMPENSATION_REPRICING') {
      const strike = monetary(t.new_exercise_price);
      if (!sec || sec.kind !== 'grant') { gone(); continue; }
      if (!(strike >= 0)) { skip(t, 'the new exercise price is missing or invalid'); continue; }
      entries.push({ id: mint(t.id), type: 'reprice', date, grantId: sec.entryId, strike, reason: txt(t) || 'Repriced', origin: origin(t) });
      ok(t); continue;
    }
    if (T === 'TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT') { skip(t, 'the company-wide authorized total is not tracked; authorized shares are kept per class'); continue; }
    if (T === 'TX_VESTING_START') {
      // shares bought early started vesting before the exercise that made them
      if (child.has(t.security_id)) { ok(t); continue; }
      if (!sec || (sec.kind !== 'grant' && sec.kind !== 'cert')) { gone(); continue; }
      ok(t); continue; // applied as the vesting start of the security when it was imported
    }
    if (T === 'TX_VESTING_EVENT') { skip(t, 'event-based vesting conditions are not modelled'); continue; }
    if (T === 'TX_VESTING_ACCELERATION') { skip(t, 'a dated acceleration of a security is not modelled (the ledger accelerates on a change of control)'); continue; }
    if (T === 'TX_STOCK_PLAN_RETURN_TO_POOL') { skip(t, 'returns to the pool are derived from forfeits and cancellations; a standalone return is not modelled'); continue; }
    if (T === 'TX_STOCK_CONVERSION') {
      const resIds = arr(t.resulting_security_ids), ri = issBySec.get(resIds[0]), q = posInt(t.quantity_converted);
      const to = ri && classes.find(c => c.id === clsMap.get(ri.stock_class_id));
      const issued = ri && posInt(ri.quantity);
      if (!sec || sec.kind !== 'cert' || resIds.length !== 1 || to?.kind !== 'common' || !(q > 0) || q > sec.shares || !(issued > 0)) {
        skip(t, 'only preferred shares converting into one common security is modelled');
        for (const id of [...resIds, t.balance_security_id]) if (id) settle(id, false, `result of ${t.id}, which was skipped`);
        continue;
      }
      const e = { id: mint(t.id), type: 'convert_class', date, certId: sec.entryId, shares: q, toClassId: to.id, ratio: issued / q, origin: origin(t) };
      entries.push(e); ok(t); settle(resIds[0], true);
      track(resIds[0], { kind: 'cert', entryId: e.id, holderId: sec.holderId, classId: to.id, shares: issued });
      if (t.balance_security_id && sec.shares > q) {
        settle(t.balance_security_id, true);
        track(t.balance_security_id, { kind: 'cert', entryId: e.id + '_r', holderId: sec.holderId, classId: sec.classId, shares: sec.shares - q });
      }
      continue;
    }
    if (/_TRANSFER$/.test(T)) { skip(t, 'only share certificates can be transferred in the ledger'); for (const id of [...arr(t.resulting_security_ids), t.balance_security_id]) if (id) settle(id, false, `result of ${t.id}, which was skipped`); continue; }
    if (NO_EFFECT.test(T)) { skip(t, 'a record with no effect on holdings and no ledger equivalent'); continue; }
    skip(t, 'transaction type is not supported');
  }
  // issuances whose parent was never reached (e.g. the parent had no usable date)
  for (const [id, c] of child) if (!resolved.has(id)) { const iss = issBySec.get(id); if (iss && !skipped.some(s => s.id === iss.id) && !entries.some(e => e.origin?.id === iss.id && iss.id)) skip(iss, `result of ${c.parent.id}, which was not imported`); }
  for (const o of O.other) skip(o, o.object_type ? 'object type is not supported' : 'object has no object_type');

  // class updates apply as the final value (the ledger keeps one authorized figure per class)
  classUpdates.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  for (const u of classUpdates) { const c = classes.find(x => x.id === u.cid); if (c) c[u.field] = u.value; }
  if (classUpdates.length) warn('Authorized-share and conversion-ratio adjustments are applied as the latest value (the ledger keeps one figure per class, not a dated history).');

  // sort entries by date (stable)
  entries.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  restoreEvents(entries, made, iss, mint);
  const draft = { company, stakeholders, classes, plans, fmvs, entries, ...(tenders.size ? { tenderOffers: [...tenders.values()] } : {}) };
  const asOf = [...allDates, normDate(P.manifest?.as_of)].filter(Boolean).sort().pop() || '';
  const reconciliation = reconcile(O, draft, asOf, { shMap, clsMap, planMap, warn });
  const counts = {}; for (const e of entries) counts[e.type] = (counts[e.type] || 0) + 1;
  const report = { mapped, mappedByType: byType, skipped, warnings, entryCounts: counts, asOf, reconciliation, totals: { stakeholders: stakeholders.length, classes: classes.length, plans: plans.length, entries: entries.length, valuations: fmvs.length, ...reconciliation.totals } };
  return { draft, report };
}

// ---------- reconciliation ----------
// The expected side is worked out from the OCF alone (its own quantities), never from the converted draft:
// stock held per stakeholder and class, units outstanding per stakeholder, unused plan reserve, SAFE money.
function expectedFromOCF(O, asOf, plansById) {
  const keeps = new Set(O.stockPlans.filter(p => marksOf(p).plan?.recycle === '0').map(p => p.id));
  const planClasses = new Map(O.stockPlans.map(p => [p.id, arr(p.stock_class_ids)[0] ?? p.stock_class_id]));
  const txs = O.transactions.filter(t => t && t.id), d = (t) => normDate(t.date) || '9999-12-31';
  const ord = txs.map((t, i) => ({ t, i })).sort((a, b) => d(a.t) < d(b.t) ? -1 : d(a.t) > d(b.t) ? 1 : rank(a.t.object_type) - rank(b.t.object_type) || a.i - b.i).map(x => x.t);
  const issBySec = new Map(); for (const t of txs) if (ISSUANCE.has(t.object_type) && t.security_id && !issBySec.has(t.security_id)) issBySec.set(t.security_id, t);
  const retracted = new Set(txs.filter(t => RETRACTION.has(t.object_type)).map(t => t.security_id));
  const sec = new Map(); // id -> { kind, holder, cls, plan, qty, amount, exp }
  const exResults = new Set(); for (const t of txs) if (EXERCISE.has(t.object_type)) for (const id of arr(t.resulting_security_ids)) exResults.add(id);
  const pool = new Map(); for (const [id, p] of plansById) pool.set(id, { reserved: p.reserved, granted: 0, returned: 0 });
  for (const t of ord) {
    const T = t.object_type; if (d(t) > asOf) continue;
    if (ISSUANCE.has(T)) {
      if (!t.security_id || retracted.has(t.security_id)) continue;
      if (T === 'TX_STOCK_ISSUANCE') { sec.set(t.security_id, { kind: 'stock', holder: t.stakeholder_id, cls: t.stock_class_id, plan: t.stock_plan_id, qty: numOf(t.quantity) || 0 }); if (t.stock_plan_id && pool.has(t.stock_plan_id) && !exResults.has(t.security_id)) pool.get(t.stock_plan_id).granted += numOf(t.quantity) || 0; }
      else if (T === 'TX_CONVERTIBLE_ISSUANCE') sec.set(t.security_id, { kind: 'safe', holder: t.stakeholder_id, amount: monetary(t.investment_amount) || 0 });
      else { const q = numOf(t.quantity) || 0; const exp = normDate(t.expiration_date || t.warrant_expiration_date); sec.set(t.security_id, { kind: 'unit', holder: t.stakeholder_id, cls: t.stock_class_id, plan: t.stock_plan_id, qty: q, exp, left: !!marksOf(t).left }); if (t.stock_plan_id && pool.has(t.stock_plan_id)) pool.get(t.stock_plan_id).granted += q; }
    } else if (T === 'TX_STOCK_TRANSFER' || T === 'TX_STOCK_CANCELLATION' || T === 'TX_STOCK_REPURCHASE') {
      const s = sec.get(t.security_id); if (!s) continue; const q = numOf(t.quantity) || 0;
      const balIssued = t.balance_security_id && issBySec.has(t.balance_security_id);
      // plan stock that is bought back returns to the plan, as does a declined restricted stock award
      const plan = pool.get(s.plan);
      if (plan && T === 'TX_STOCK_REPURCHASE') plan.returned += q;
      if (plan && marksOf(t).refused) plan.granted -= q;
      // what a transfer or repurchase leaves is still stock of the same plan
      for (const id of [...arr(t.resulting_security_ids), t.balance_security_id]) if (sec.has(id)) sec.get(id).plan = s.plan;
      s.qty = balIssued ? 0 : Math.max(0, s.qty - q);
    } else if (GRANT_CANCEL.has(T)) {
      const s = sec.get(t.security_id); if (!s) continue; const q = numOf(t.quantity) || 0;
      const retire = plansById.get(s.plan)?.cancel === 'RETIRE' || (keeps.has(s.plan) && marksOf(t).derived?.by === 'lapse'); s.qty = Math.max(0, s.qty - q); if (!retire && pool.has(s.plan)) pool.get(s.plan).returned += q;
    } else if (EXERCISE.has(T)) {
      const s = sec.get(t.security_id); if (!s) continue;
      const result = arr(t.resulting_security_ids)[0], shares = numOf(issBySec.get(result)?.quantity) || 0;
      let q = numOf(t.quantity); if (T === 'TX_WARRANT_EXERCISE') q = shares;
      s.qty = Math.max(0, s.qty - (q || 0));
      // units a net or SAR exercise did not turn into shares go back to the plan when the file says so
      const how = fromComments(t.comments);
      if (pool.has(s.plan) && (how.net?.returned || markedSar(t))) pool.get(s.plan).returned += Math.max(0, (q || 0) - shares);
      if (how.early && sec.has(result)) sec.get(result).plan = s.plan;
    } else if (T === 'TX_CONVERTIBLE_CONVERSION' || T === 'TX_CONVERTIBLE_CANCELLATION') { const s = sec.get(t.security_id); if (s) s.amount = 0; }
    else if (T === 'TX_STOCK_CONVERSION') { const s = sec.get(t.security_id); if (s) s.qty = t.balance_security_id && issBySec.has(t.balance_security_id) ? 0 : Math.max(0, s.qty - (numOf(t.quantity_converted) || 0)); }
    else if (T === 'TX_STOCK_CLASS_SPLIT') { const r = ratioOf(t.split_ratio); if (r) for (const s of sec.values()) if ((s.cls || (s.kind === 'unit' && planClasses.get(s.plan))) === t.stock_class_id) s.qty = Math.floor(s.qty * r.n / r.d);
      if (r) for (const [id, p] of pool) if (planClasses.get(id) === t.stock_class_id) { const free = Math.floor((p.reserved - p.granted + p.returned) * r.n / r.d); p.granted = Math.floor(p.granted * r.n / r.d); p.returned = Math.floor(p.returned * r.n / r.d); p.reserved = free + p.granted - p.returned; } }
    else if (T === 'TX_STOCK_PLAN_POOL_ADJUSTMENT') { const p = pool.get(t.stock_plan_id); if (p) p.reserved = numOf(t.shares_reserved) || 0; }
    else if (T === 'TX_STOCK_PLAN_RETURN_TO_POOL') { const p = pool.get(t.stock_plan_id); if (p) p.returned += numOf(t.quantity) || 0; }
  }
  for (const s of sec.values()) if (s.kind === 'unit' && s.exp && s.exp < asOf && s.qty > 0) { if (pool.has(s.plan) && !(s.left && keeps.has(s.plan))) pool.get(s.plan).returned += s.qty; s.qty = 0; }
  return { sec, pool };
}

export function reconcile(O, draft, asOf, maps = {}) {
  const plansById = new Map(O.stockPlans.map(p => [p.id, { reserved: numOf(p.initial_shares_reserved) || 0, cancel: p.default_cancellation_behavior }]));
  const exp = expectedFromOCF(O, asOf || '9999-12-31', plansById);
  const shName = new Map(O.stakeholders.map(s => [s.id, s.name?.legal_name || [s.name?.first_name, s.name?.last_name].filter(Boolean).join(' ') || s.id]));
  const clsName = new Map(O.stockClasses.map(c => [c.id, c.name || c.id]));
  const planName = new Map(O.stockPlans.map(p => [p.id, p.plan_name || p.id]));
  const rows = []; const row = (kind, key, label, holder, cls, expected, derived) => rows.push({ kind, key, label, holder, cls, expected, derived, diff: derived - expected, ok: expected === derived });
  // expected maps (keys in OCF ids)
  const eStock = new Map(), eUnits = new Map(), eSafe = new Map();
  for (const s of exp.sec.values()) {
    if (s.kind === 'stock') { const k = s.holder + '\u0001' + s.cls; eStock.set(k, (eStock.get(k) || 0) + s.qty); }
    else if (s.kind === 'unit') eUnits.set(s.holder, (eUnits.get(s.holder) || 0) + s.qty);
    else if (s.kind === 'safe') eSafe.set(s.holder, (eSafe.get(s.holder) || 0) + s.amount);
  }
  let ePool = 0, ePoolRows = [];
  for (const [id, p] of exp.pool) { const avail = Math.max(0, p.reserved - p.granted + p.returned); ePool += avail; ePoolRows.push([id, avail]); }
  // derived (keys translated back to OCF ids so the two sides line up)
  const back = (m) => new Map([...(m || new Map())].map(([k, v]) => [v, k]));
  const shBack = back(maps.shMap), clsBack = back(maps.clsMap), planBack = back(maps.planMap);
  let st = null, ct = null;
  try {
    const data = draftData(draft);
    st = deriveState(data, asOf || '9999-12-31'); ct = capTable(data, st);
  } catch (e) { maps.warn?.(`The cap table could not be derived from the converted records (${e.message}); the reconciliation is incomplete.`); }
  const dStock = new Map(), dUnits = new Map(), dSafe = new Map(), dPool = new Map();
  if (st) {
    for (const c of st.certs) { const k = (shBack.get(c.holderId) ?? c.holderId) + '\u0001' + (clsBack.get(c.classId) ?? c.classId); dStock.set(k, (dStock.get(k) || 0) + c.shares); }
    for (const g of st.grants) if (g.outstanding > 0) { const h = shBack.get(g.holderId) ?? g.holderId; dUnits.set(h, (dUnits.get(h) || 0) + g.outstanding); }
    for (const s of st.safes) if (s.status === 'outstanding') { const h = shBack.get(s.holderId) ?? s.holderId; dSafe.set(h, (dSafe.get(h) || 0) + s.amount); }
    for (const p of st.pools) dPool.set(planBack.get(p.id) ?? p.id, Math.max(0, p.available));
  }
  const hn = (id) => shName.get(id) || String(id);
  for (const k of [...new Set([...eStock.keys(), ...dStock.keys()])].sort()) { const [h, c] = k.split('\u0001'); const a = eStock.get(k) || 0, b = dStock.get(k) || 0; if (a || b) row('shares', k, `${hn(h)} · ${clsName.get(c) || c}`, h, c, a, b); }
  for (const h of [...new Set([...eUnits.keys(), ...dUnits.keys()])].sort()) { const a = eUnits.get(h) || 0, b = dUnits.get(h) || 0; if (a || b) row('options', h, `${hn(h)} · options, awards and warrants`, h, null, a, b); }
  for (const h of [...new Set([...eSafe.keys(), ...dSafe.keys()])].sort()) { const a = eSafe.get(h) || 0, b = dSafe.get(h) || 0; if (a || b) row('safe', h, `${hn(h)} · SAFE and note money`, h, null, a, b); }
  for (const [id, a] of ePoolRows) row('pool', id, `${planName.get(id) || id} · unused reserve`, null, null, a, dPool.get(id) || 0);
  const eOut = [...eStock.values()].reduce((a, b) => a + b, 0), dOut = [...dStock.values()].reduce((a, b) => a + b, 0);
  const eUn = [...eUnits.values()].reduce((a, b) => a + b, 0), dUn = [...dUnits.values()].reduce((a, b) => a + b, 0);
  const dPoolT = [...dPool.values()].reduce((a, b) => a + b, 0);
  const expectedFD = eOut + eUn + ePool, derivedFD = ct ? ct.outstanding + ct.optionsOut + ct.poolAvailable : 0; // raw counts, as OCF holds them
  rows.push({ kind: 'total', key: 'fd', label: 'Fully diluted shares (issued + units outstanding + unused reserve)', holder: null, cls: null, expected: expectedFD, derived: derivedFD, diff: derivedFD - expectedFD, ok: expectedFD === derivedFD });
  // class authorized capacity check, from the OCF's own authorized figures
  for (const c of O.stockClasses) { const cap = numOf(c.initial_shares_authorized); const iss = [...eStock].filter(([k]) => k.split('\u0001')[1] === c.id).reduce((a, [, v]) => a + v, 0); if (Number.isFinite(cap) && iss > cap && !O.transactions.some(t => t.object_type === 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT' && t.stock_class_id === c.id)) maps.warn?.(`Class "${c.name || c.id}" has more shares issued (${iss.toLocaleString('en-US')}) than authorized (${cap.toLocaleString('en-US')}) in the OCF file.`); }
  const bad = rows.filter(r => !r.ok);
  const holders = [...new Set(bad.map(r => r.holder).filter(Boolean))].map(h => ({ holder: h, name: hn(h) }));
  return { asOf, rows, ok: !bad.length, mismatches: bad.length, mismatchedHolders: holders, totals: { expectedFullyDiluted: expectedFD, fullyDiluted: derivedFD, expectedOutstanding: eOut, outstanding: dOut, expectedUnits: eUn, units: dUn, expectedUnusedReserve: ePool, unusedReserve: dPoolT, mismatches: bad.length } };
}

// The draft as a model.js company, so deriveState / capTable / the rest of the app can read it.
export function draftData(draft, base = {}) {
  return { ...base, company: draft.company, stakeholders: draft.stakeholders, classes: draft.classes, pools: draft.plans, ledger: draft.entries, fmvs: draft.fmvs || [] };
}
