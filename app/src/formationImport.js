// Formation provider import (see FORMATION-IMPORT.md): bring in a company's incorporation record and formation documents from a
// company-formation service. Pure and isomorphic: the browser, the account server and `npm test` all run this file. Nothing here
// reads or writes a store; text extraction is passed in by the caller.
//
//   parseFormationRecord(json)          the "Atlas-style formation record" (JSON) -> a minimised record. Date of birth, phone numbers
//                                       and founder addresses are dropped HERE (whitelist copy), so they never reach anything else.
//   isoDateUtc(unixSeconds)             'YYYY-MM-DD' in UTC, whatever the machine's time zone
//   expandUpload(items)                 a mix of loose files, folders and zips (nested, any depth) -> flat list of PDFs and images
//   matchFiles(record, files)           file -> the record's document list (normalised name, fuzzy name, then the classifier's reading)
//   classifyFormationFile(...)          type from the existing classifier (docTypes.js), the file name and the folder name
//   proposeFormation(record, data, o)   proposals in the shape docApply.js reviews and applies (nothing is applied here)
//   buildChecklist(...)                 present / agree / missing checks with states ok | fail | unknown, never a claim of legal sufficiency
//   dedupeFiles(files, existingHashes)  by SHA-256
import { classifyDocument, extractFields, STATES, parseDate } from './docTypes.js';
import { readZipEntries } from './ocfImport.js';
import { normalizeOcrText } from './ocrText.js';
import { makeItem, profileItem, holderRef, defaultClass, findHolder, findClass, commonClass, issuedOf, norm } from './docApply.js';
import { deriveState, describeAcceleration } from './model.js';
import { effectiveLedger } from './corrections.js';

export class FormationError extends Error { constructor(message, problems = []) { super(message); this.name = 'FormationError'; this.problems = problems; } }

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 400;
export const MAX_TOTAL_BYTES = 400 * 1024 * 1024;
export const MAX_ZIP_DEPTH = 3;
export const MAX_FOUNDERS = 50;
export const MAX_DOCUMENTS = 300;
export const CHECKLIST_NOTE = 'This checklist compares what the documents say with each other and with the ledger. A tick means the file is present or the compared values agree. It does not mean any document is complete, properly signed, filed or legally sufficient: have counsel review the set.';

// Fields that are never imported. Listed for the server's last-line check and for the privacy statement in the UI.
export const DROPPED_FIELDS = ['date_of_birth', 'phone (company and founders)', 'founder address', 'document download URLs'];
const PII_KEY = /^(?:date_of_birth|dob|birth_?date|phone|phone_number|mobile|ssn|social_security.*|tax_id|taxpayer_id)$/i;

// ---------------------------------------------------------------------------------------------- dates
// Unix seconds -> 'YYYY-MM-DD' in UTC. (A value above 1e11 can only be milliseconds and is read as such.)
export function isoDateUtc(unix) {
  let n = typeof unix === 'string' && /^\d+(?:\.\d+)?$/.test(unix.trim()) ? Number(unix) : unix;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return '';
  if (n > 1e11) n = n / 1000;
  const d = new Date(Math.floor(n) * 1000);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}
const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
// a vesting start the provider sent as unix seconds, an ISO date or date-time
function anyDate(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number' || /^\d{9,13}$/.test(String(v))) return isoDateUtc(v);
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(s);
  return m && dateOk(m[1]) ? m[1] : parseDate(s);
}
export const dayDiff = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);

// ---------------------------------------------------------------------------------------------- the record
const str = (v, n = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) : '');
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
function num(v, what, problems, { int = true, max = 1e12 } = {}) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > max || (int && !Number.isInteger(n))) { problems.push(`${what} must be ${int ? 'a whole number' : 'a number'} (got ${JSON.stringify(String(v).slice(0, 30))}).`); return null; }
  return n;
}
const ROLE_TITLES = { ceo_president: 'CEO and President', ceo: 'CEO', president: 'President', secretary: 'Secretary', cfo: 'CFO', treasurer: 'Treasurer', cfo_treasurer: 'CFO and Treasurer', coo: 'COO', cto: 'CTO', chairman: 'Chair of the Board', chair: 'Chair of the Board' };
export const roleTitle = (r) => ROLE_TITLES[r] || String(r).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const TYPES = { c_corp: 'C Corp', llc: 'LLC', s_corp: 'S Corp' };
function addressText(a) {
  if (typeof a === 'string') return str(a, 300);
  if (!isObj(a)) return '';
  const line = [a.line1 ?? a.street ?? a.street_address ?? a.address_line1, a.line2 ?? a.address_line2].map((x) => str(x, 120)).filter(Boolean).join(' ');
  const region = [str(a.state ?? a.region, 40), str(a.postal_code ?? a.zip ?? a.zip_code, 20)].filter(Boolean).join(' ');
  return [line, str(a.city, 80), region, str(a.country, 40)].filter(Boolean).join(', ');
}
export const fileIdOf = (url) => /(?:^|[/=?&])(file_[A-Za-z0-9]{8,})(?![A-Za-z0-9])/.exec(String(url || ''))?.[1] || '';

// Accepts the JSON text, a parsed object, { application }, or the application itself. Returns the minimised record.
// Only the fields listed here are copied. Anything else in the input (date of birth, phone, addresses of people, URLs) is not carried over.
export function parseFormationRecord(input) {
  let v = input;
  if (typeof v === 'string') { try { v = JSON.parse(v.replace(/^﻿/, '')); } catch { throw new FormationError('That is not valid JSON. Paste the formation record exactly as exported.'); } }
  if (isObj(v) && isObj(v.data) && isObj(v.data.application)) v = v.data;
  const app = isObj(v) && isObj(v.application) ? v.application : v;
  if (!isObj(app) || !isObj(app.company)) throw new FormationError('This does not look like a formation record: it needs an "application" with a "company".');
  const problems = [], warnings = [];
  const co = app.company;
  const legalName = str(co.legal_name ?? co.name, 200);
  if (!legalName) problems.push('company.legal_name is missing.');
  const rawType = str(co.type, 20).toLowerCase();
  const eq = isObj(app.equity) ? app.equity : {};
  const founders = [];
  const rawFounders = Array.isArray(app.founders) ? app.founders : [];
  if (rawFounders.length > MAX_FOUNDERS) problems.push(`More than ${MAX_FOUNDERS} founders.`);
  rawFounders.slice(0, MAX_FOUNDERS).forEach((f, i) => {
    if (!isObj(f)) { problems.push(`founders[${i}] is not an object.`); return; }
    const name = [str(f.first_name, 80), str(f.last_name, 80)].filter(Boolean).join(' ');
    if (!name) { problems.push(`founders[${i}] has no name.`); return; }
    const shares = num(f.shares, `${name}: shares`, problems);
    const pctOwn = num(f.ownership_percentage, `${name}: ownership_percentage`, problems, { int: false, max: 100 });
    let vesting = null;
    if (isObj(f.vesting)) {
      const duration = num(f.vesting.duration_months, `${name}: vesting.duration_months`, problems, { max: 600 }) || 0;
      const cliff = num(f.vesting.cliff_months, `${name}: vesting.cliff_months`, problems, { max: 600 }) || 0;
      if (duration > 0 && cliff > duration) problems.push(`${name}: the vesting cliff (${cliff} months) is longer than the vesting period (${duration}).`);
      const st = isObj(f.vesting.start) ? f.vesting.start : {};
      if (duration > 0) vesting = { cliffMonths: cliff, durationMonths: duration, start: { type: str(st.type, 40), date: anyDate(st.date) } };
    }
    founders.push({ key: norm(name), name, email: str(f.email, 200).toLowerCase(), boardMember: f.board_member === true, officerRoles: (Array.isArray(f.officer_roles) ? f.officer_roles : []).map((r) => str(r, 40)).filter(Boolean).slice(0, 10), ownershipPercentage: pctOwn, shares, title: str(f.title, 120), vesting });
  });
  const seen = new Set(); for (const f of founders) { if (seen.has(f.key)) problems.push(`${f.name} appears twice.`); seen.add(f.key); }
  const documents = [];
  const rawDocs = Array.isArray(app.documents) ? app.documents : [];
  if (rawDocs.length > MAX_DOCUMENTS) problems.push(`More than ${MAX_DOCUMENTS} documents.`);
  for (const d of rawDocs.slice(0, MAX_DOCUMENTS)) { const name = isObj(d) ? str(d.name, 300) : ''; if (name) documents.push({ name, fileId: fileIdOf(d.url) }); }
  const submitted = typeof app.submitted_at === 'number' || /^\d+$/.test(String(app.submitted_at ?? '')) ? Number(app.submitted_at) : null;
  if (app.submitted_at != null && submitted == null) problems.push('submitted_at must be a Unix timestamp in seconds.');
  const equity = { numberOfShares: num(eq.number_of_shares, 'equity.number_of_shares', problems), poolPercentage: num(eq.equity_pool_percentage, 'equity.equity_pool_percentage', problems, { int: false, max: 100 }), totalUnits: num(eq.total_units, 'equity.total_units', problems) };
  if (problems.length) throw new FormationError(`The formation record has ${problems.length} problem${problems.length === 1 ? '' : 's'}.`, problems);
  const sumPct = founders.reduce((a, f) => a + (f.ownershipPercentage || 0), 0);
  if (founders.length && founders.every((f) => f.ownershipPercentage != null) && Math.abs(sumPct - 100) > 0.01 && Math.abs(sumPct + (equity.poolPercentage || 0) - 100) > 0.01) warnings.push(`The founders' ownership percentages add up to ${Math.round(sumPct * 100) / 100}%, not 100%.`);
  const record = {
    v: 1, id: str(app.id, 120), status: str(app.status, 40), submittedAt: submitted, incorporatedUtc: submitted != null ? isoDateUtc(submitted) : '', createdAt: anyDate(app.created),
    company: { legalName, state: str(co.incorporation_state ?? co.state, 60), type: rawType === 'llc' ? 'llc' : rawType === 'c_corp' || rawType === 'c-corp' || rawType === 'corporation' ? 'c_corp' : rawType || 'c_corp', entityType: TYPES[rawType] || (rawType ? roleTitle(rawType) : 'C Corp'), address: addressText(co.address), website: str(co.url ?? co.website, 300) },
    equity, founders, documents,
  };
  return { record, warnings };
}
// Last-line check used before anything is stored: a record that still holds a personal-data key is refused.
export function assertNoPiiKeys(value, path = 'record') {
  if (Array.isArray(value)) value.forEach((x, i) => assertNoPiiKeys(x, `${path}[${i}]`));
  else if (isObj(value)) for (const [k, x] of Object.entries(value)) { if (PII_KEY.test(k)) throw new FormationError(`${path}.${k} is personal data that is not imported and cannot be stored.`); assertNoPiiKeys(x, `${path}.${k}`); }
  return true;
}
// A record read back from storage (pending import payload) is re-validated: same whitelist, same limits.
export function recordFromPayload(payload) {
  if (!isObj(payload) || !isObj(payload.record)) throw new FormationError('This pending import has no formation record.');
  assertNoPiiKeys(payload.record);
  return payload.record;
}

// ---------------------------------------------------------------------------------------------- document kinds and names
// kind -> { type: docTypes id, label, person: one per founder }
export const KINDS = {
  cert_approved: { type: 'charter', label: 'Approved certificate of incorporation', person: false, folder: 'incorporation' },
  cert_signed: { type: 'charter', label: 'Signed certificate of incorporation', person: false, folder: 'incorporation' },
  bylaws: { type: 'bylaws', label: 'Bylaws', person: false, folder: 'incorporation' },
  incorporator_consent: { type: 'incorporator_consent', label: 'Action by written consent of the sole incorporator', person: false, folder: 'incorporation' },
  board_action: { type: 'written_consent', label: 'Initial action by the board of directors', person: false, folder: 'incorporation' },
  secretary_cert: { type: 'secretary_certificate', label: 'Certificate of secretary regarding bylaws', person: false, folder: 'incorporation' },
  stockholder_indem_consent: { type: 'written_consent', label: 'Stockholder consent of indemnification agreements', person: false, folder: 'incorporation' },
  cp575: { type: 'ein_notice', label: 'CP 575 letter', person: false, folder: 'tax' },
  ss4: { type: 'ss4', label: 'Form SS-4', person: false, folder: 'tax' },
  f8821: { type: 'form_8821', label: 'Form 8821', person: false, folder: 'tax' },
  election_83b: { type: 'election_83b', label: 'Section 83(b) election', person: true, folder: 'ownership' },
  proof_83b: { type: 'proof_83b', label: 'Proof of 83(b) filing', person: true, folder: 'ownership' },
  rspa: { type: 'stock_purchase', label: 'Restricted stock purchase agreement', person: true, folder: 'ownership' },
  stock_cert: { type: 'stock_certificate', label: 'Common stock certificate', person: true, folder: 'ownership' },
  ciiaa: { type: 'ciiaa', label: 'Confidential information and invention assignment agreement', person: true, folder: 'ownership' },
  escrow: { type: 'escrow_instructions', label: 'Joint escrow instructions', person: true, folder: 'ownership' },
  stock_assignment: { type: 'stock_assignment', label: 'Stock assignment separate from certificate', person: true, folder: 'ownership' },
  indemnification: { type: 'indemnification', label: 'Indemnification agreement', person: true, folder: 'incorporation' },
};
const NAME_RULES = [
  ['proof_83b', /\bproof of 83 ?b\b/], ['election_83b', /\b(?:section )?83 ?b\b/], ['incorporator_consent', /\bsole incorporator\b/],
  ['secretary_cert', /\bcertificate of (?:the )?secretary\b|\bsecretary s certificate\b|\bsecretary certificate\b/], ['stockholder_indem_consent', /\bstockholder consent\b.*\bindemnif/],
  ['indemnification', /\bindemnification agreement\b/], ['board_action', /\binitial action by the board\b|\baction by (?:unanimous written consent of )?the board\b|\bboard consent\b/],
  ['cert_approved', /\bapproved (?:certificate|articles) of incorporation\b/], ['cert_signed', /\bsigned (?:certificate|articles) of incorporation\b/],
  ['bylaws', /\bbylaws\b/], ['cp575', /\bcp ?575\b/], ['ss4', /\bss ?4\b/], ['f8821', /\b8821\b/], ['ciiaa', /\bciiaa\b|\bconfidential information and invention\b/],
  ['escrow', /\bjoint escrow\b/], ['stock_assignment', /\bstock assignment\b/], ['rspa', /\brspa\b|\brestricted stock purchase\b/], ['stock_cert', /\bstock certificate\b/],
];
const CERT_ANY = /\b(?:certificate|articles) of incorporation\b/;
const EXT = /\.(?:pdf|png|jpe?g|zip|json)$/i;
export const baseName = (p) => String(p || '').split(/[\\/]/).pop();
// 'Approved_Certificate_of_Incorporation (1).pdf' -> 'approved certificate of incorporation'
export function normDocName(s) {
  return String(s || '').replace(EXT, '').toLowerCase().replace(/&/g, ' and ').replace(/\((?:\d+|copy)\)|\bcopy\b|\bfinal\b|\bv\d+\b/g, ' ').replace(/^\s*\d{1,3}\s*[-_.)]\s*/, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
// -> { kind, person } for a name from the record ("RSPA for Jane Doe" -> rspa, 'jane doe')
export function kindFromName(name, founders = []) {
  const raw = String(name || '').replace(EXT, '');
  const n = normDocName(raw);
  let kind = (NAME_RULES.find(([, re]) => re.test(n)) || [])[0] || '';
  if (!kind && CERT_ANY.test(n)) kind = 'cert_any';
  if (!kind) return { kind: '', person: '' };
  let person = '';
  const m = /\bfor\b\s+(.+)$/i.exec(raw.replace(/\s*\(.*?\)\s*$/, ''));
  if (m) person = norm(m[1]);
  if (!person || !founders.some((f) => f.key === person)) person = founderInName(n, founders) || (m ? person : '');
  return { kind, person: KINDS[kind]?.person || kind === 'cert_any' ? person : '' };
}
// the founder whose first and last name both appear in a (normalised) file name, if exactly one does
function founderInName(n, founders) {
  const toks = new Set(n.split(' '));
  const hits = founders.filter((f) => f.key.split(' ').every((t) => toks.has(t)));
  if (hits.length === 1) return hits[0].key;
  if (hits.length > 1) return '';
  // only a first or last name ("maren_rspa.pdf", "Holt proof of 83(b)"): enough when exactly one founder has it
  const some = founders.filter((f) => f.key.split(' ').some((t) => t.length >= 3 && toks.has(t)));
  return some.length === 1 ? some[0].key : '';
}
const FOLDER_HINTS = [[/(?:^|\/)incorporation(?:\/|$)/i, 'incorporation'], [/(?:^|\/)ownership(?:\/|$)/i, 'ownership'], [/(?:^|\/)tax[\s_-]*id(?:\/|$)|(?:^|\/)tax(?:\/|$)/i, 'tax']];
// The folder a file came from, as a weak hint (never decisive): 'incorporation' | 'ownership' | 'tax' | ''
export function folderHint(path) {
  const dir = String(path || '').replace(/\\/g, '/').split('/').slice(0, -1).join('/');
  for (const [re, h] of FOLDER_HINTS) if (re.test(dir)) return h;
  return '';
}

// Text -> kind candidates the classifier's type could mean
const TYPE_KINDS = { charter: ['cert_approved', 'cert_signed'], bylaws: ['bylaws'], ein_notice: ['cp575'], ss4: ['ss4'], form_8821: ['f8821'], election_83b: ['election_83b'], proof_83b: ['proof_83b'], incorporator_consent: ['incorporator_consent'],
  written_consent: ['board_action', 'stockholder_indem_consent'], secretary_certificate: ['secretary_cert'], ciiaa: ['ciiaa'], escrow_instructions: ['escrow'], stock_assignment: ['stock_assignment'], stock_purchase: ['rspa'], stock_certificate: ['stock_cert'], indemnification: ['indemnification'] };
const PERSON_FIELDS = ['taxpayer', 'purchaser', 'holder', 'employee', 'indemnitee', 'assignor'];
const plain = (fields) => { const o = {}; for (const [k, f] of Object.entries(fields || {})) o[k] = f && typeof f === 'object' && 'value' in f ? f.value : f; return o; };

// What a file is: the existing classifier on its text first, then its name, with the folder only as a tie-break note.
// -> { type, source: 'text'|'name'|'folder'|'none', textType, nameKind, mismatch, fields, warnings, confidence }
export function classifyFormationFile({ name, path = name, text = '', founders = [] }) {
  const t = normalizeOcrText(text || '');
  const cls = t.replace(/\s+/g, '').length >= 40 ? classifyDocument(t) : { type: 'unknown', confidence: 0 };
  const nm = kindFromName(baseName(name), founders);
  const nameType = nm.kind && nm.kind !== 'cert_any' ? KINDS[nm.kind].type : nm.kind === 'cert_any' ? 'charter' : '';
  let type = 'unknown', source = 'none', mismatch = '';
  if (cls.type !== 'unknown') { type = cls.type; source = 'text'; if (nameType && nameType !== cls.type) mismatch = `The file name says "${KINDS[nm.kind]?.label || nm.kind}" but its text reads like a different document type.`; }
  else if (nameType) { type = nameType; source = 'name'; }
  const fields = type !== 'unknown' && t ? plain(extractFields(type, t).fields) : {};
  return { type, source, textType: cls.type, confidence: cls.confidence || 0, nameKind: nm.kind, namePerson: nm.person, mismatch, fields, folder: folderHint(path), hasText: !!t.replace(/\s+/g, '') };
}

// ---------------------------------------------------------------------------------------------- matching files to the record
const jaccard = (a, b) => { const A = new Set(a.split(' ')), B = new Set(b.split(' ')); let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i || 1); };
// recordDocs: from the record ([{ name }]); files: [{ name, path, text?, classification? }]. Each record document is taken by at most one file.
// -> [{ fileIndex, recordIndex|null, via: 'name'|'name-kind'|'name-fuzzy'|'text'|'manual'|null, score, kind, person, ambiguous, candidates:[recordIndex], note }]
export function matchFiles(record, files) {
  const docs = record.documents || [], founders = record.founders || [];
  const info = docs.map((d) => { const k = kindFromName(d.name, founders); return { ...k, norm: normDocName(d.name) }; });
  const taken = new Set(), out = files.map((f, i) => ({ fileIndex: i, recordIndex: null, via: null, score: 0, kind: '', person: '', ambiguous: false, candidates: [], note: '' }));
  const cls = files.map((f) => f.classification || classifyFormationFile({ name: f.name, path: f.path, text: f.text || '', founders }));
  const take = (fi, ri, via, score, note = '') => { out[fi].recordIndex = ri; out[fi].via = via; out[fi].score = score; out[fi].kind = info[ri].kind; out[fi].person = info[ri].person; if (note) out[fi].note = note; taken.add(ri); };
  const free = (fi) => out[fi].recordIndex == null;
  // 1. identical once normalised (extension, case, punctuation, " (1)", "copy")
  files.forEach((f, fi) => { const n = normDocName(baseName(f.name)); const ri = info.findIndex((d, i) => !taken.has(i) && d.norm && d.norm === n); if (ri >= 0) take(fi, ri, 'name', 1); });
  // 2. same kind and same person (a renamed file such as "RSPA - Jane Doe.pdf")
  files.forEach((f, fi) => {
    if (!free(fi)) return;
    const nk = kindFromName(baseName(f.name), founders); if (!nk.kind) return;
    const cand = info.map((d, i) => ({ d, i })).filter(({ d, i }) => !taken.has(i) && (d.kind === nk.kind || (nk.kind === 'cert_any' && /^cert_/.test(d.kind)) || (d.kind === 'cert_any' && /^cert_/.test(nk.kind))));
    const byPerson = KINDS[nk.kind]?.person ? cand.filter(({ d }) => nk.person && d.person === nk.person) : cand;
    if (byPerson.length === 1) take(fi, byPerson[0].i, 'name-kind', 0.9);
    else if (!nk.person && KINDS[nk.kind]?.person && cand.length === 1 && founders.length === 1) take(fi, cand[0].i, 'name-kind', 0.8);
    else if (cand.length > 1 || byPerson.length > 1) { out[fi].ambiguous = true; out[fi].candidates = (byPerson.length > 1 ? byPerson : cand).map(({ i }) => i); out[fi].note = 'More than one document in the record could be this file.'; }
  });
  // 3. similar words (only a clear single best match)
  files.forEach((f, fi) => {
    if (!free(fi) || out[fi].ambiguous) return;
    const n = normDocName(baseName(f.name)); if (!n) return;
    const scored = info.map((d, i) => ({ i, s: taken.has(i) || !d.norm ? 0 : jaccard(n, d.norm) })).filter((x) => x.s >= 0.6).sort((a, b) => b.s - a.s);
    if (scored.length && (!scored[1] || scored[0].s - scored[1].s >= 0.15)) take(fi, scored[0].i, 'name-fuzzy', Math.round(scored[0].s * 100) / 100, 'Matched on similar words in the file name: check it.');
  });
  // 4. the classifier's reading of the text (a file renamed beyond recognition): type plus the person it names
  files.forEach((f, fi) => {
    if (!free(fi) || out[fi].ambiguous) return;
    const c = cls[fi]; const kinds = TYPE_KINDS[c.type]; if (!kinds) return;
    const nameHint = KINDS[c.nameKind]?.person ? c.namePerson : '';
    let person = nameHint; if (!person) { for (const k of PERSON_FIELDS) if (c.fields[k]) { const key = norm(c.fields[k]); if (founders.some((x) => x.key === key)) { person = key; break; } } }
    if (!person) { const head = norm(normalizeOcrText(f.text || '').slice(0, 2500)); const hits = founders.filter((x) => head.includes(x.key)); if (hits.length === 1) person = hits[0].key; }
    let cand = info.map((d, i) => ({ d, i })).filter(({ d, i }) => !taken.has(i) && kinds.includes(d.kind));
    if (cand.length && KINDS[cand[0].d.kind]?.person) cand = cand.filter(({ d }) => person ? d.person === person : founders.length === 1);
    if (c.type === 'written_consent' && cand.length > 1) { const sh = /stockholder/i.test(String(f.text || '').slice(0, 600)); cand = cand.filter(({ d }) => (d.kind === 'stockholder_indem_consent') === sh); }
    if (cand.length === 1) take(fi, cand[0].i, 'text', 0.7, 'Matched from what the document says, not its file name: check it.');
    else if (cand.length > 1) { out[fi].ambiguous = true; out[fi].candidates = cand.map(({ i }) => i); out[fi].note = 'The document type is clear but more than one record entry fits.'; }
  });
  // a leftover certificate of incorporation with an unclear variant
  out.forEach((o, fi) => { if (o.recordIndex == null && !o.kind) { const nk = kindFromName(baseName(files[fi].name), founders); o.kind = nk.kind || ''; o.person = nk.person || ''; } });
  return out;
}
// A manual choice from the review: file fi -> record document ri (or null)
export function assignMatch(matches, fi, ri, record) {
  const founders = record.founders || [];
  for (const m of matches) if (m.fileIndex !== fi && m.recordIndex === ri && ri != null) { m.recordIndex = null; m.via = null; m.score = 0; }
  const m = matches[fi]; m.recordIndex = ri; m.via = ri == null ? null : 'manual'; m.score = ri == null ? 0 : 1; m.ambiguous = false; m.candidates = []; m.note = '';
  if (ri != null) { const k = kindFromName(record.documents[ri].name, founders); m.kind = k.kind; m.person = k.person; }
  return matches;
}

// ---------------------------------------------------------------------------------------------- uploads: folders, zips, nested zips
const isZipBytes = (b) => b.length > 22 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6);
const isPdfBytes = (b) => b.length > 8 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;
const isPngBytes = (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpegBytes = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
export const cleanPath = (p) => String(p || '').replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '').replace(/\/{2,}/g, '/');
// junk: macOS resource forks, dotfiles, Windows thumbnails, anything in a hidden folder
export function isJunkPath(p) {
  const segs = cleanPath(p).split('/');
  return segs.some((s) => s === '__MACOSX' || s.startsWith('.') || s.startsWith('~$')) || /^(?:thumbs\.db|desktop\.ini)$/i.test(segs[segs.length - 1]);
}
export async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
// items: [{ name, bytes, path? }] where path is a relative path from a folder upload (webkitRelativePath). Zips are opened at any depth
// (a zip inside a zip too), directory entries, __MACOSX and dotfiles are ignored, and the same file arriving twice (inside a zip and loose,
// or in two zips) is kept once, with every path it arrived under kept in `paths`.
// -> { files: [{ name, path, paths[], source, folder, mime, size, sha256, bytes, json? }], skipped: [{ path, reason }], duplicates: [{ path, of }], jsons: [{ path, bytes }] }
export async function expandUpload(items, { maxFiles = MAX_FILES, maxTotal = MAX_TOTAL_BYTES, maxFile = MAX_FILE_BYTES } = {}) {
  const files = [], skipped = [], duplicates = [], jsons = [], byHash = new Map();
  let total = 0, count = 0;
  // shared by every zip, those inside zips too: what they may unpack to, and how many files they may hold
  let roomLeft = 2 * maxTotal, entriesLeft = 10 * maxFiles;
  const skip = (path, reason) => skipped.push({ path, reason });
  async function visit(path, bytes, source, depth) {
    path = cleanPath(path);
    if (isJunkPath(path)) { if (!/__MACOSX|^\.|\/\./.test(path)) skip(path, 'ignored system file'); return; }
    if (!bytes || !bytes.length) { skip(path, 'empty file'); return; }
    if (isZipBytes(bytes)) {
      if (depth >= MAX_ZIP_DEPTH) { skip(path, `zips nested more than ${MAX_ZIP_DEPTH} levels deep are not opened`); return; }
      let ents; try { ents = await readZipEntries(bytes, { maxEntryBytes: maxFile + 1, maxTotalBytes: roomLeft, maxEntries: entriesLeft }); } catch (e) { skip(path, 'could not open the zip: ' + (e?.message || e)); return; }
      entriesLeft -= ents.length; roomLeft -= ents.reduce((sum, e) => sum + e.bytes.length, 0);
      for (const e of ents) await visit(e.name, e.bytes, source ? `${source} > ${baseName(path)}` : baseName(path), depth + 1);
      return;
    }
    const isPdf = isPdfBytes(bytes), isImg = isPngBytes(bytes) || isJpegBytes(bytes);
    if (!isPdf && !isImg) {
      if (/\.json$/i.test(path)) { jsons.push({ path, bytes, source }); return; }
      skip(path, 'not a PDF or image'); return;
    }
    if (bytes.length > maxFile) { skip(path, 'larger than 25 MB'); return; }
    total += bytes.length; count++;
    if (count > maxFiles) throw new FormationError(`That is more than ${maxFiles} files. Import them in smaller groups.`);
    if (total > maxTotal) throw new FormationError('These files add up to more than 400 MB. Import them in smaller groups.');
    const sha256 = await sha256Hex(bytes);
    const prior = byHash.get(sha256);
    if (prior) { prior.paths.push(path); prior.sources.push(source || 'loose'); duplicates.push({ path, of: prior.path }); return; }
    const f = { name: baseName(path), path, paths: [path], source: source || 'loose', sources: [source || 'loose'], folder: folderHint(path), mime: isPdf ? 'application/pdf' : isPngBytes(bytes) ? 'image/png' : 'image/jpeg', size: bytes.length, sha256, bytes };
    byHash.set(sha256, f); files.push(f);
  }
  for (const it of items) await visit(it.path || it.name, it.bytes instanceof Uint8Array ? it.bytes : new Uint8Array(it.bytes), '', 0);
  return { files, skipped, duplicates, jsons };
}
// Files already filed (by hash) and repeats inside this batch -> { unique, duplicates: [{ name, sha256, reason, of }] }
export function dedupeFiles(files, existing = []) {
  const have = new Map((existing || []).map((e) => (typeof e === 'string' ? [e, ''] : [e.sha256, e.filename || ''])).filter(([h]) => h));
  const unique = [], duplicates = [], seen = new Map();
  for (const f of files) {
    if (have.has(f.sha256)) { duplicates.push({ name: f.name, sha256: f.sha256, reason: 'already filed', of: have.get(f.sha256) }); continue; }
    if (seen.has(f.sha256)) { duplicates.push({ name: f.name, sha256: f.sha256, reason: 'repeated in this upload', of: seen.get(f.sha256) }); continue; }
    seen.set(f.sha256, f.name); unique.push(f);
  }
  return { unique, duplicates };
}

// ---------------------------------------------------------------------------------------------- proposals
const count = (n) => Number(n).toLocaleString('en-US');
const stateName = (s) => { const t = String(s || '').trim(); return STATES[t.toUpperCase()] || t; };
const entityKey = (s) => { const t = String(s || '').toLowerCase(); return /llc|limited liability/.test(t) ? 'llc' : /^s[\s-]?corp/.test(t) ? 's' : /^c[\s-]?corp/.test(t) ? 'c' : t; };
export const vestingText = (v) => (v && v.months > 0 ? `${v.months} months${v.cliffMonths ? `, ${v.cliffMonths}-month cliff` : ', no cliff'}${v.vestStart ? ` from ${v.vestStart}` : ''}` : 'no vesting');
export const founderVesting = (f, incorporated) => {
  if (!f.vesting) return null;
  const s = f.vesting.start || {};
  let start = s.date || (s.type === 'incorporation_date' || !s.type ? incorporated : ''), assumed = false;
  if (!start) { start = incorporated; assumed = true; }
  return { restricted: { vestStart: start, months: f.vesting.durationMonths, cliffMonths: f.vesting.cliffMonths || 0, every: 1 }, assumed };
};
// the terms in force for an issuance on the ledger (an append-only vesting_amend entry wins over the entry itself)
export function ledgerVesting(data, tx) {
  const am = [...effectiveLedger(data)].filter((e) => e.type === 'vesting_amend' && e.certId === tx.id).pop();
  const r = am?.restricted || tx.restricted || (tx.vesting && +tx.vesting.months > 0 ? { vestStart: tx.date, months: +tx.vesting.months, cliffMonths: +tx.vesting.cliff || 0 } : null);
  return r && +r.months > 0 ? { vestStart: r.vestStart || tx.date, months: +r.months, cliffMonths: +r.cliffMonths || 0 } : null;
}
export const sameVesting = (a, b) => !!a && !!b && +a.months === +b.months && (+a.cliffMonths || 0) === (+b.cliffMonths || 0) && (!a.vestStart || !b.vestStart || a.vestStart === b.vestStart);
// ---- acceleration (the purchase agreement's change-in-control clause), in the model's grant field names
export const accelFields = (t) => ({ acceleration: t.acceleration, accelPct: t.accelPct, ...(t.acceleration === 'double' ? { doubleTriggerWindowMonths: t.doubleTriggerWindowMonths, preWindowMonths: t.preWindowMonths } : {}) });
// the terms in force for an issuance on the ledger, amendments applied, as the model reads them; null when it has no vesting
export function ledgerAcceleration(data, tx) {
  const c = deriveState(data, '9999-12-31').allCerts.find((x) => x.id === tx.id);
  const r = c && c.restricted; if (!r) return null;
  return { acceleration: r.acceleration || 'none', accelPct: r.accelPct ?? 100, doubleTriggerWindowMonths: r.doubleTriggerWindowMonths ?? 12, preWindowMonths: r.preWindowMonths ?? 3, ...(r.accelIfNotAssumed ? { accelIfNotAssumed: true } : {}) };
}
export function sameAcceleration(a, b) {
  const n = (t) => { const m = (t && t.acceleration) || 'none'; return m === 'none' ? { m } : { m, p: t.accelPct ?? 100, ...(m === 'double' ? { w: t.doubleTriggerWindowMonths ?? 12, b: t.preWindowMonths ?? 3 } : {}) }; };
  return JSON.stringify(n(a)) === JSON.stringify(n(b));
}
// files: [{ kind, founderKey, fields }] as the checklist takes them -> { [founderKey]: { terms, clause, usable, problem, note } } for each founder whose
// purchase agreement has an acceleration clause. A double trigger whose window after the sale was not read is not usable: nothing is guessed.
export function accelerationFromFiles(record, files) {
  const out = {};
  for (const f of record.founders || []) {
    const rspa = (files || []).find((x) => x.kind === 'rspa' && x.founderKey === f.key && x.fields && x.fields.accelerationType);
    if (!rspa) continue;
    const v = rspa.fields, clause = v.accelerationClause || '';
    const t = { acceleration: v.accelerationType, accelPct: v.accelerationPct ?? 100 };
    const reasons = String(v.accelerationTriggers || '').split(',').filter(Boolean);
    let usable = true, problem = '', note = '';
    if (v.accelerationType === 'double') {
      if (v.accelerationAfterMonths == null) { usable = false; problem = `The purchase agreement has a double-trigger acceleration clause, but its window after a change in control could not be read, so no acceleration terms are proposed. Read: "${clause}".`; }
      t.doubleTriggerWindowMonths = v.accelerationAfterMonths; t.preWindowMonths = v.accelerationBeforeMonths ?? 0;
      if (reasons.length === 1) note = `The ledger counts a termination without cause and one for good reason alike; the agreement names only ${reasons[0] === 'without_cause' ? 'without cause' : 'good reason'}: check.`;
    }
    out[f.key] = { terms: t, clause, usable, problem, note, reasons };
  }
  return out;
}
// A founder issuance already on the ledger: same holder name and same number of shares.
export function findFounderIssuance(data, name, shares) {
  const h = findHolder(data, name); if (!h || shares == null) return null;
  return effectiveLedger(data).filter((e) => e.type === 'issue' && e.holderId === h.id && +e.shares === +shares).sort((a, b) => a.date.localeCompare(b.date))[0] || null;
}
// Pool shares from a percentage of the fully diluted total: pool / (founder shares + pool) = pct.
export function poolShares(record, authorized) {
  const p = (record.equity?.poolPercentage || 0) / 100; if (!(p > 0 && p < 1)) return 0;
  const base = (record.founders || []).reduce((a, f) => a + (f.shares || 0), 0);
  return base > 0 ? Math.round((base * p) / (1 - p)) : authorized ? Math.round(authorized * p) : 0;
}

// -> { items, warnings, conflicts, reconciliation[], incorporated, pool: { shares, assumption } }
// overrides: { incorporated: 'YYYY-MM-DD', poolShares: n }. acceleration: accelerationFromFiles(...), the terms read from the founders' purchase agreements. Reads `data`, changes nothing.
export function proposeFormation(record, data, { overrides = {}, filename = '', acceleration: accelOpt = {} } = {}) {
  const items = [], warnings = [], reconciliation = [];
  const co = record.company;
  const incorporated = dateOk(overrides.incorporated) ? overrides.incorporated : record.incorporatedUtc;
  const tag = `Formation record${record.id ? ' ' + record.id : ''}`;
  // ---- company profile
  const prof = (path, label, next, o) => { if (next) items.push(profileItem(data, path, label, next, o)); };
  prof('company.name', 'Company name', co.legalName);
  prof('company.state', 'State of incorporation', stateName(co.state));
  { const it = co.entityType ? profileItem(data, 'company.entityType', 'Entity type', co.entityType) : null;
    if (it) { if (it.conflict && entityKey(data.company?.entityType) === entityKey(co.entityType)) { it.conflict = null; it.same = true; it.defaultOn = false; it.detail = 'Already on record'; } items.push(it); } }
  prof('company.address', 'Company address', co.address);
  prof('company.website', 'Website', co.website);
  if (incorporated) { const it = profileItem(data, 'company.incorporated', 'Date of incorporation', incorporated); it.detail += record.incorporatedUtc && incorporated === record.incorporatedUtc ? ` (the record's submission time, read in UTC: change it to the date on the filed certificate if they differ)` : ''; items.push(it); }
  else warnings.push('The record has no submission time, so no incorporation date is proposed.');
  if (co.type === 'llc') warnings.push('This is an LLC. The ledger models stock, so only the company profile and the people are proposed, not units or share issuances.');
  // ---- authorized shares and the common class
  const stock = co.type !== 'llc';
  let cls = findClass(data, 'Common Stock') || commonClass(data), newCls = null;
  const authorized = record.equity?.numberOfShares;
  if (stock && authorized) {
    if (!cls) { newCls = defaultClass('Common Stock', 'common', authorized); cls = newCls; items.push(makeItem('class', 'common', { label: 'Create class Common Stock', detail: `${count(authorized)} authorized (from the record). The record does not give a par value: set it from the certificate of incorporation.`, op: { op: 'addClass', cls: newCls } })); }
    else {
      const diff = +cls.authorized !== +authorized;
      const issued = issuedOf(data, cls.id);
      let conflict = diff ? `${cls.name}: ${count(cls.authorized)} authorized on record, ${count(authorized)} in the formation record.` : null;
      if (issued > authorized) conflict = (conflict ? conflict + ' ' : '') + `${count(issued)} shares are already issued, more than the ${count(authorized)} authorized.`;
      items.push(makeItem('class', 'common', { label: `${diff ? 'Update class' : 'Class'} ${cls.name}`, detail: diff ? `${count(cls.authorized)} authorized on record, ${count(authorized)} in the record` : 'Already matches', op: { op: 'updateClass', id: cls.id, authorized }, same: !diff, conflict }));
    }
  } else if (stock && !authorized) warnings.push('The record gives no number of authorized shares.');
  // ---- people
  const holderOps = new Map();
  const needHolder = (f) => { if (holderOps.has(f.key)) return; holderOps.set(f.key, true); holderRef(data, f.name, items, { relationship: 'founder', email: f.email }); };
  let issuedTotal = 0;
  for (const f of record.founders) {
    needHolder(f);
    // officers
    if (f.officerRoles.length || f.title) {
      const title = (f.officerRoles.length ? f.officerRoles.map(roleTitle).join(', ') : f.title);
      const cur = (data.company?.signatories || []).find((s) => norm(s.name) === f.key);
      const conflict = cur && norm(cur.title) !== norm(title) ? `${f.name} is on record as ${cur.title}; the record says ${title}.` : null;
      if (f.officerRoles.length) items.push(makeItem('signatory', f.key, { label: `Officer ${f.name}`, detail: title, op: { op: 'addSignatory', name: f.name, title, email: f.email }, same: !!cur && !conflict, conflict }));
    }
    // directors
    if (f.boardMember) {
      const h = findHolder(data, f.name);
      const seated = h && (data.board?.seats || []).some((s) => s.directorId === h.id);
      items.push(makeItem('director', f.key, { label: `Board seat for ${f.name}`, detail: 'A director seat, elected by common holders. Adjust the seat on the Board page if the charter says otherwise.', op: { op: 'addDirector', name: f.name, since: incorporated }, same: !!seated }));
    }
  }
  // ---- founder issuances, with vesting; reconcile with what the ledger already has
  if (stock && cls) {
    for (const f of record.founders) {
      if (!(f.shares > 0)) continue;
      issuedTotal += f.shares;
      const fv = founderVesting(f, incorporated);
      const ex = findFounderIssuance(data, f.name, f.shares);
      const recText = fv ? vestingText(fv.restricted) : 'no vesting';
      // acceleration read from the founder's purchase agreement (only when the caller passed it: the review screen does, the server does not)
      const ao = accelOpt[f.key], acc = ao && ao.usable ? ao : null;
      if (ao && !ao.usable) warnings.push(`${f.name}: ${ao.problem}`);
      const accText = acc ? describeAcceleration(acc.terms) : '';
      const accQuote = acc ? ` Acceleration read from the purchase agreement: "${acc.clause}".${acc.note ? ' ' + acc.note : ''}` : '';
      const recFull = recText + (acc ? `; ${accText}` : '');
      if (fv?.assumed) warnings.push(`${f.name}: the vesting start date is not in the record, so the incorporation date is used.`);
      if (ex) {
        const cur = ledgerVesting(data, ex), curText = cur ? vestingText(cur) : 'no vesting';
        const curAcc = cur ? ledgerAcceleration(data, ex) : null;
        const accDiffers = !!acc && !sameAcceleration(curAcc, acc.terms);
        const accConflict = accDiffers && curAcc && curAcc.acceleration !== 'none' ? `The ledger has: ${describeAcceleration(curAcc)}. The purchase agreement has: ${accText}.` : null;
        const row = { name: f.name, shares: f.shares, ledger: acc && cur ? `${curText}; ${describeAcceleration(curAcc)}` : curText, record: acc ? recFull : recText, status: 'matched' };
        const accelOnly = () => items.push(makeItem('ledger', 'vest:' + f.key, { label: `Record acceleration terms for ${f.name}'s ${count(f.shares)} shares (issued ${ex.date})`, detail: `ledger: ${describeAcceleration(curAcc)} / agreement: ${accText}.${accQuote} Added as a new ledger entry that sets the terms; the original entry is not changed.`, ledger: true,
          op: { op: 'addLedger', entry: { type: 'vesting_amend', date: ex.date, certId: ex.id, ...accelFields(acc.terms), note: `${tag}: acceleration terms from the purchase agreement` } }, conflict: accConflict,
          field: `${f.name}: acceleration`, values: [{ source: 'ledger', label: 'Ledger', date: ex.date, value: curAcc ? describeAcceleration(curAcc) : 'none', current: true }, { source: 'agreement', label: 'Purchase agreement', date: incorporated || '', value: accText }], evidence: { excerpt: acc.clause, source: 'Purchase agreement' } }));
        if (!fv) {
          row.status = cur ? 'ledger-only' : 'matched'; reconciliation.push(row);
          if (acc && cur && accDiffers) { row.status = accConflict ? 'conflict' : 'update'; accelOnly(); }
          else if (acc && !cur) warnings.push(`${f.name}: the purchase agreement has acceleration terms, but there is no vesting schedule on the ledger or in the record to attach them to.`);
          continue;
        }
        if (cur && sameVesting(cur, fv.restricted)) {
          if (acc && accDiffers) { row.status = accConflict ? 'conflict' : 'update'; reconciliation.push(row); accelOnly(); continue; }
          row.status = 'same'; reconciliation.push(row);
          items.push(makeItem('ledger', 'vest:' + f.key, { label: `Vesting for ${f.name}'s issuance`, detail: acc ? `Already on record, including the acceleration terms (${accText})` : 'Already on record', ledger: true, op: null, same: true })); continue;
        }
        row.status = cur ? 'conflict' : 'update'; reconciliation.push(row);
        items.push(makeItem('ledger', 'vest:' + f.key, { label: `Record vesting terms for ${f.name}'s ${count(f.shares)} shares (issued ${ex.date})`, detail: `ledger: ${curText} / record: ${recText}. Added as a new ledger entry that sets the terms; the original entry is not changed, and no second issuance is created.${accQuote}`, ledger: true,
          op: { op: 'addLedger', entry: { type: 'vesting_amend', date: ex.date, certId: ex.id, restricted: { ...fv.restricted, ...(acc ? accelFields(acc.terms) : {}) }, note: `${tag}: vesting terms` } },
          conflict: cur ? `The ledger has ${curText}; the record says ${recText}.${accConflict ? ' ' + accConflict : ''}` : accConflict,
          field: `${f.name}: vesting`, values: [{ source: 'ledger', label: 'Ledger', date: ex.date, value: curText + (acc && cur ? `; ${describeAcceleration(curAcc)}` : ''), current: true }, { source: 'formation', label: 'Formation record', date: incorporated || '', value: recFull }], evidence: acc ? { excerpt: acc.clause, source: 'Purchase agreement' } : null }));
        continue;
      }
      if (acc && !fv) warnings.push(`${f.name}: the purchase agreement has acceleration terms, but the record gives no vesting, so they are not proposed.`);
      const sameHolderOther = findHolder(data, f.name) && effectiveLedger(data).filter((e) => e.type === 'issue' && e.holderId === findHolder(data, f.name).id);
      const entry = { type: 'issue', date: incorporated, classId: cls.id, shares: f.shares, price: 0, note: `${tag}: founder shares. The price paid is not in the record.`, holderName: f.name, ...(fv ? { restricted: { ...fv.restricted, ...(acc ? accelFields(acc.terms) : {}) } } : {}) };
      const problems = [];
      if (sameHolderOther?.length) problems.push(`The ledger already has ${sameHolderOther.map((e) => count(e.shares)).join(', ')} shares issued to ${f.name}, not ${count(f.shares)}. Check that this is not the same issuance.`);
      if (!dateOk(incorporated)) problems.push('There is no issue date.');
      if (f.shares > Math.max(0, (authorized || cls.authorized) - (newCls ? 0 : issuedOf(data, cls.id)))) problems.push(`More than the authorized, unissued ${cls.name} shares.`);
      reconciliation.push({ name: f.name, shares: f.shares, ledger: sameHolderOther?.length ? `${sameHolderOther.map((e) => count(e.shares)).join(', ')} shares` : 'not on the ledger', record: `${count(f.shares)} shares, ${recFull}`, status: sameHolderOther?.length ? 'share-mismatch' : 'new' });
      items.push(makeItem('ledger', 'issue:' + f.key, { label: `Issue ${count(f.shares)} ${cls.name} shares to ${f.name}`, detail: `On ${incorporated || '(no date)'}; ${recFull}. The price paid is not in the record, so it is entered as $0: correct it from the stock purchase agreement.`, ledger: true, op: { op: 'addLedger', entry }, conflict: problems.length ? problems.join(' ') : null, blocked: dateOk(incorporated) ? null : 'The incorporation date is needed.' }));
    }
    const sumOwn = record.founders.reduce((a, f) => a + (f.ownershipPercentage || 0), 0);
    if (record.founders.length && issuedTotal && authorized && issuedTotal > authorized) warnings.push(`The founders' shares (${count(issuedTotal)}) are more than the authorized shares (${count(authorized)}).`);
    if (sumOwn && issuedTotal) { for (const f of record.founders) if (f.ownershipPercentage != null && f.shares && Math.abs((f.shares / issuedTotal) * 100 - f.ownershipPercentage) > 0.5 && Math.abs((f.shares / (issuedTotal + poolShares(record, authorized))) * 100 - f.ownershipPercentage) > 0.5) warnings.push(`${f.name}: ${f.ownershipPercentage}% ownership does not match ${count(f.shares)} shares of ${count(issuedTotal)} issued.`); }
  }
  // ---- the option pool: a proposal, off by default, to be confirmed by the person
  const pool = { shares: Number.isInteger(overrides.poolShares) && overrides.poolShares >= 0 ? overrides.poolShares : poolShares(record, authorized), assumption: '' };
  if (stock && cls && pool.shares > 0) {
    pool.assumption = `${record.equity.poolPercentage}% of fully diluted shares (founders' ${count(record.founders.reduce((a, f) => a + (f.shares || 0), 0))} plus the pool): pool / (founders + pool)`;
    const cur = (data.pools || [])[0];
    const reserved = cur ? deriveState(data, '9999-12-31').pools.find((p) => p.id === cur.id)?.reservedTotal || 0 : 0;
    if (!cur) items.push(makeItem('pool', 'plan', { label: 'Create an equity plan (proposal)', detail: 'A plan that issues Common stock, to hold the proposed pool.', op: { op: 'addPool', name: 'Equity Incentive Plan', classId: cls.id }, defaultOn: false }));
    const delta = pool.shares - reserved;
    items.push(makeItem('ledger', 'pool', { label: `Option pool (proposal): reserve ${count(pool.shares)} shares`, detail: `Confirm the board adopted it. Sized as ${pool.assumption}. The record gives only a percentage, not a plan name or a board adoption date: check the board action before keeping this.${reserved ? ` ${count(reserved)} are already reserved.` : ''}`,
      ledger: true, confirm: 'Confirm the board adopted it', defaultOn: false, same: delta <= 0, op: { op: 'addLedger', entry: { type: 'pool', date: incorporated, shares: delta, note: `${tag}: proposed pool, to be confirmed against the board action`, planName: cur?.name || 'Equity Incentive Plan' } }, blocked: dateOk(incorporated) ? null : 'The incorporation date is needed.' }));
  }
  const order = { stakeholder: 0, class: 1, pool: 2, director: 2.5, profile: 3, ledger: 5, signatory: 9, check: 10 };
  items.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  return { items, warnings, conflicts: items.filter((i) => i.conflict).map((i) => ({ id: i.id, label: i.label, message: i.conflict })), reconciliation, incorporated, pool, filename };
}
// ids selected by default: everything that is on by default and not already on record
export const formationDefaultSelection = (proposal) => proposal.items.filter((i) => i.defaultOn && !i.same && !i.blocked && !i.checkOnly && i.op).map((i) => i.id);

// ---------------------------------------------------------------------------------------------- the checklist
// files: [{ name, kind, founderKey, type, fields (plain values), hasText, recordIndex }]. Returns items { id, group, state: 'ok'|'fail'|'unknown', label, detail }.
export function buildChecklist({ record, files, data = null, proposal = null }) {
  const out = [];
  const add = (group, id, state, label, detail = '') => out.push({ group, id, state, label, detail });
  const founders = record.founders || [];
  const kindOf = (f) => f.kind || '';
  const has = (kind, person) => files.filter((f) => kindOf(f) === kind && (!person || f.founderKey === person));
  const val = (f, k) => (f && f.fields ? f.fields[k] : undefined);
  const listed = (kind, person) => (record.documents || []).some((d) => { const k = kindFromName(d.name, founders); return k.kind === kind && (!person || k.person === person); });
  const label = (kind, person) => `${KINDS[kind].label}${person ? ' for ' + (founders.find((f) => f.key === person)?.name || person) : ''}`;
  const missing = [];
  // present / missing
  const presence = (group, id, title, kinds) => {
    const lacking = kinds.filter(([k, p]) => !has(k, p).length);
    lacking.forEach(([k, p]) => missing.push({ label: label(k, p), inRecord: listed(k, p) }));
    add(group, id, lacking.length ? 'fail' : 'ok', title, lacking.length ? `Missing: ${lacking.map(([k, p]) => label(k, p)).join('; ')}.` : 'All present.');
  };
  // both versions of the certificate of incorporation
  { const a = has('cert_approved').length, s = has('cert_signed').length;
    if (!a) missing.push({ label: label('cert_approved'), inRecord: listed('cert_approved') }); if (!s) missing.push({ label: label('cert_signed'), inRecord: listed('cert_signed') });
    add('Documents', 'cert-both', a && s ? 'ok' : 'fail', 'Both versions of the certificate of incorporation (approved and signed)', a && s ? 'Both files are present.' : `${a ? '' : 'The approved version is missing. '}${s ? '' : 'The signed version is missing.'}`.trim()); }
  presence('Documents', 'bylaws', 'Bylaws', [['bylaws']]);
  presence('Documents', 'tax', 'Tax ID papers (CP 575 letter, SS-4, Form 8821)', [['cp575'], ['ss4'], ['f8821']]);
  presence('Documents', 'corp-actions', 'Incorporation actions (sole incorporator consent, initial board action, secretary certificate, stockholder consent of indemnification agreements)', [['incorporator_consent'], ['board_action'], ['secretary_cert'], ['stockholder_indem_consent']]);
  for (const f of founders) {
    const kinds = []; if (f.shares > 0) kinds.push(['rspa', f.key], ['stock_cert', f.key], ['stock_assignment', f.key], ['ciiaa', f.key]);
    if (f.vesting) kinds.push(['escrow', f.key], ['election_83b', f.key], ['proof_83b', f.key]);
    if (f.boardMember || f.officerRoles.length) kinds.push(['indemnification', f.key]);
    if (kinds.length) presence('Documents', 'docs:' + f.key, `Documents for ${f.name}`, kinds);
  }
  // cross-checks per founder
  for (const f of founders) {
    if (!(f.shares > 0)) continue;
    const rspa = has('rspa', f.key)[0], cert = has('stock_cert', f.key)[0], e83 = has('election_83b', f.key)[0], proof = has('proof_83b', f.key)[0];
    const board = has('board_action')[0];
    const ex = data ? findFounderIssuance(data, f.name, f.shares) : null;
    const holder = data ? findHolder(data, f.name) : null;
    const boardIdx = board ? (() => { for (let n = 1; n <= 10; n++) if (val(board, `issuance${n}_holder`) && norm(val(board, `issuance${n}_holder`)) === f.key) return n; return 0; })() : 0;
    // shares
    const sh = [['record', f.shares], ['purchase agreement', val(rspa, 'shares')], ['stock certificate', val(cert, 'shares')], ['board action', boardIdx ? val(board, `issuance${boardIdx}_shares`) : undefined], ['83(b) election', val(e83, 'shares')], ['ledger', ex ? ex.shares : undefined]].filter(([, v]) => v != null);
    const shDetail = sh.map(([k, v]) => `${k} ${count(v)}`).join('; ');
    const shareState = sh.length < 2 ? 'unknown' : new Set(sh.map(([, v]) => +v)).size === 1 ? 'ok' : 'fail';
    add('Cross-checks', 'shares:' + f.key, shareState, `Share count for ${f.name}: purchase agreement, certificate, board action, 83(b) and ledger`, shareState === 'unknown' ? `Only the record's figure is available${sh.length ? ` (${shDetail})` : ''}: add or read more documents to compare.` : shareState === 'ok' ? `All agree: ${shDetail}.` : `They differ: ${shDetail}.`);
    // price
    const per83 = e83 && val(e83, 'amountPaid') != null && val(e83, 'shares') ? val(e83, 'amountPaid') / val(e83, 'shares') : undefined;
    const pr = [['purchase agreement', val(rspa, 'price')], ['board action', boardIdx ? val(board, `issuance${boardIdx}_price`) : undefined], ['83(b) election (paid / shares)', per83], ['ledger', ex && ex.price > 0 ? ex.price : undefined]].filter(([, v]) => v != null);
    const prState = pr.length < 2 ? 'unknown' : pr.every(([, v]) => Math.abs(v - pr[0][1]) < 1e-6) ? 'ok' : 'fail';
    const money = (v) => '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 });
    add('Cross-checks', 'price:' + f.key, prState, `Price per share for ${f.name}: purchase agreement, board action, 83(b) and ledger`, prState === 'unknown' ? `Fewer than two prices could be read${pr.length ? ` (${pr.map(([k, v]) => `${k} ${money(v)}`).join('; ')})` : ''}.` : `${prState === 'ok' ? 'All agree' : 'They differ'}: ${pr.map(([k, v]) => `${k} ${money(v)}`).join('; ')}.`);
    // acceleration: the purchase agreement's change-in-control clause against the ledger (a line only when one of them has acceleration)
    if (rspa) {
      const ag = accelerationFromFiles(record, [{ kind: 'rspa', founderKey: f.key, fields: rspa.fields }])[f.key];
      const cv = data && ex ? ledgerVesting(data, ex) : null, curAcc = cv ? ledgerAcceleration(data, ex) : null, curHas = !!curAcc && curAcc.acceleration !== 'none';
      const title = `Acceleration terms for ${f.name}: purchase agreement and ledger`, id = 'accel:' + f.key;
      if (ag) {
        const said = ag.usable ? describeAcceleration(ag.terms) : '';
        if (!ag.usable) add('Cross-checks', id, 'unknown', title, ag.problem);
        else if (!cv) add('Cross-checks', id, 'unknown', title, `The agreement says: ${said}. "${ag.clause}" It is not compared with the ledger because the issuance has no vesting there yet; the review proposes the terms with the vesting.`);
        else if (sameAcceleration(curAcc, ag.terms)) add('Cross-checks', id, 'ok', title, `The agreement and the ledger agree: ${said}.${ag.note ? ' ' + ag.note : ''}`);
        else add('Cross-checks', id, 'fail', title, `The agreement says: ${said}. The ledger has: ${describeAcceleration(curAcc)}. "${ag.clause}" The review proposes recording the agreement's terms.${ag.note ? ' ' + ag.note : ''}`);
      } else if (curHas) add('Cross-checks', id, rspa.hasText ? 'fail' : 'unknown', title, rspa.hasText ? `The ledger has: ${describeAcceleration(curAcc)}, but no acceleration clause could be read from the purchase agreement. It may use wording the reader does not recognise: read it.` : `The ledger has: ${describeAcceleration(curAcc)}, but the purchase agreement has no readable text (a scan?), so it was not searched.`);
    }
    // ledger
    if (data) {
      if (!ex) add('Cross-checks', 'ledger:' + f.key, 'unknown', `Ledger issuance for ${f.name}`, holder ? `No issuance of ${count(f.shares)} shares to ${f.name} is on the ledger yet; the review proposes one.` : `${f.name} is not a stakeholder yet; the review proposes adding them and the issuance.`);
      else { const cur = ledgerVesting(data, ex), fv = founderVesting(f, record.incorporatedUtc); const same = !fv || (cur && sameVesting(cur, fv.restricted)); add('Cross-checks', 'ledger:' + f.key, same ? 'ok' : 'fail', `Ledger issuance and vesting for ${f.name}`, same ? `The ledger has ${count(ex.shares)} shares${fv ? ` with the same vesting as the record (${vestingText(cur)})` : ''}.` : `ledger: ${cur ? vestingText(cur) : 'no vesting'} / record: ${vestingText(fv.restricted)}.`); }
    }
    // 83(b)
    if (f.vesting || e83 || proof) {
      add('83(b)', 'e83:' + f.key, e83 ? 'ok' : 'fail', `83(b) election for ${f.name}`, e83 ? 'The election file is present.' : 'No election file was provided.');
      add('83(b)', 'proof:' + f.key, proof ? 'ok' : 'fail', `Proof of 83(b) filing for ${f.name}`, proof ? 'A proof-of-filing file is present.' : 'No proof of filing was provided.');
      const transfer = val(rspa, 'date') || val(e83, 'transferDate');
      const mailed = val(proof, 'mailedOn'), delivered = val(proof, 'deliveredOn'), signed = val(e83, 'signedOn');
      let st = 'unknown', dt = 'The dates could not be read from the documents: check the mailing date against the purchase date by hand (the window is 30 days).';
      if (transfer && mailed) { const d = dayDiff(transfer, mailed); st = d > 30 ? 'fail' : d < 0 ? 'unknown' : 'ok'; dt = d < 0 ? `The proof's mailing date (${mailed}) is before the purchase date (${transfer}): check both.` : `Purchase ${transfer}, mailed ${mailed}: ${d} day${d === 1 ? '' : 's'} later${d > 30 ? ', which is outside the 30-day window' : ', within 30 days'}.`; }
      else if (transfer && delivered) { const d = dayDiff(transfer, delivered); if (d >= 0 && d <= 30) { st = 'ok'; dt = `Purchase ${transfer}, delivered ${delivered} (${d} days later), so it was mailed within 30 days. The mailing date itself was not readable.`; } else dt = `Purchase ${transfer}, delivered ${delivered} (${d} days later). The mailing date was not readable, so the window cannot be checked.`; }
      else if (transfer && signed) dt = `Only the date signed (${signed}) was readable, not the mailing date: purchase ${transfer}. Check the mailing date by hand.`;
      add('83(b)', 'timing:' + f.key, st, `83(b) filed within 30 days of the purchase for ${f.name}`, dt);
    }
  }
  // the pool
  { const board = has('board_action')[0], p = proposal?.pool?.shares || 0;
    if (!board) add('Cross-checks', 'pool', 'unknown', 'Option pool adopted in the board action', 'The board action was not provided, so adoption of the pool could not be looked for.');
    else if (!board.hasText) add('Cross-checks', 'pool', 'unknown', 'Option pool adopted in the board action', 'The board action has no readable text (a scan?), so it was not searched.');
    else if (val(board, 'plan_name')) { const r = val(board, 'plan_reserve'); const differs = r != null && p && Math.abs(r - p) / p > 0.02; add('Cross-checks', 'pool', differs ? 'fail' : 'ok', 'Option pool adopted in the board action', `Found: ${val(board, 'plan_name')}${r != null ? `, ${count(r)} shares reserved` : ''}.${differs ? ` The proposed pool is ${count(p)} shares: they differ.` : ''}`); }
    else add('Cross-checks', 'pool', 'fail', 'Option pool adopted in the board action', 'No equity plan or reserve was found in the board action. It may use wording the reader does not recognise: read it.'); }
  // incorporation date against the filed certificate
  { const certs = [...has('cert_approved'), ...has('cert_signed')].map((f) => val(f, 'filingDate')).filter(Boolean), inc = proposal?.incorporated || record.incorporatedUtc;
    if (certs.length) add('Cross-checks', 'incdate', certs.every((d) => d === inc) ? 'ok' : 'fail', 'Incorporation date against the certificate', certs.every((d) => d === inc) ? `Both read ${inc}.` : `Proposed ${inc || '(none)'}; the certificate says ${[...new Set(certs)].join(', ')}. Use the filed date if they differ.`);
    else add('Cross-checks', 'incdate', 'unknown', 'Incorporation date against the certificate', 'No filing date could be read from a certificate.'); }
  const seen = new Set(), missingList = missing.filter((m) => !seen.has(m.label) && seen.add(m.label));
  for (const d of record.documents || []) { const k = kindFromName(d.name, founders); if (!k.kind) continue; if (!files.some((f) => kindOf(f) === k.kind && (!KINDS[k.kind]?.person || f.founderKey === k.person)) && !seen.has(label(k.kind === 'cert_any' ? 'cert_approved' : k.kind, k.person)) && k.kind !== 'cert_any') { seen.add(label(k.kind, k.person)); missingList.push({ label: label(k.kind, k.person), inRecord: true }); } }
  return { items: out, missing: missingList, note: CHECKLIST_NOTE, counts: { ok: out.filter((i) => i.state === 'ok').length, fail: out.filter((i) => i.state === 'fail').length, unknown: out.filter((i) => i.state === 'unknown').length } };
}
export const STATE_MARK = { ok: '✓', fail: '✗', unknown: '?' };

// ---------------------------------------------------------------------------------------------- links
// data.formationLinks = [{ importId, docId, kind: 'stakeholder'|'ledger', refId, at, by }]: which person and ledger entry a filed formation document belongs to.
export function resolveDocLinks(data, record, file) {
  const out = { stakeholders: [], ledger: [] };
  const f = (record.founders || []).find((x) => x.key === file.founderKey); if (!f) return out;
  const h = findHolder(data, f.name); if (!h) return out;
  out.stakeholders.push(h.id);
  const ex = findFounderIssuance(data, f.name, f.shares); if (ex) out.ledger.push(ex.id);
  return out;
}
export function recordFormationLinks(data, { importId, docId, stakeholders = [], ledger = [], at = new Date().toISOString(), by = '' }) {
  const list = data.formationLinks || (data.formationLinks = []);
  const add = (kind, refId) => { if (!list.some((l) => l.docId === docId && l.kind === kind && l.refId === refId)) list.push({ importId, docId, kind, refId, at, by }); };
  for (const id of new Set(stakeholders)) add('stakeholder', id);
  for (const id of new Set(ledger)) add('ledger', id);
  return list;
}
export const holdersOfDoc = (data, docId) => (data?.formationLinks || []).filter((l) => l.docId === docId && l.kind === 'stakeholder').map((l) => l.refId);

// ---------------------------------------------------------------------------------------------- a summary that is safe to show an assistant or list in the app
// Names, counts and terms only: never a personal-data field (there is none in a parsed record).
export function recordSummary(record) {
  return { id: record.id, status: record.status, company: { legalName: record.company.legalName, state: record.company.state, entityType: record.company.entityType, address: record.company.address, website: record.company.website, incorporated: record.incorporatedUtc },
    equity: record.equity, founders: record.founders.map((f) => ({ name: f.name, shares: f.shares, ownershipPercentage: f.ownershipPercentage, boardMember: f.boardMember, officerRoles: f.officerRoles, vesting: f.vesting ? { months: f.vesting.durationMonths, cliffMonths: f.vesting.cliffMonths, start: f.vesting.start } : null })), documents: record.documents.map((d) => d.name) };
}
export const proposalCounts = (proposal, record) => ({ founders: record.founders.length, documents: record.documents.length, items: proposal.items.filter((i) => !i.same && i.op).length, vestingUpdates: proposal.reconciliation.filter((r) => r.status === 'update').length, conflicts: proposal.conflicts.length, poolProposed: proposal.pool.shares > 0 });
