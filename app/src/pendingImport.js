// Pending imports: drafts an AI assistant staged through the MCP server (see MCP.md). Pure and browser-safe, so the
// server validates with the same code the app uses to review and apply them.
//   validateStaged(input, existing)   strict check of a structured payload (stakeholders, classes, plans, entries)
//                                     -> { errors: [...] } | { draft, report }
//   resolvePending(payload, existing) -> { draft, report, names } for either kind ('ocf' or 'entries'); throws when invalid
//   companyFromDraft(draft, name, o)  the stored company for a "new company" import
//   applyDraftToData(data, draft, m, o)  the "add to this company" path (the OCF drawer and Pending imports share it)
// Nothing here writes anywhere: callers decide what to do with the result.
import { deriveState, capTable, normalizeData, uid } from './model.js';
import { parseOCF, ocfToLedger, normDate, draftData } from './ocfImport.js';
import { recordDecision } from './decisions.js';
import { isConditions, isOffer, isApproval, isTags, isExtra } from './fieldRules.js';
import { effectiveLedger } from './corrections.js';

export class StagedImportError extends Error {
  constructor(errors) { super(errors.slice(0, 5).join(' ') + (errors.length > 5 ? ` (and ${errors.length - 5} more)` : '')); this.name = 'StagedImportError'; this.errors = errors; }
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const realDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && normDate(s) === s;

// Field kinds: id, str, bool, date, int (any integer), int+ (>0), int0 (>=0), num (>=0), num+ (>0), frac (0..1),
// enum:a|b, ref:holder|class|pool|cert|grant|safe
const KINDS = {
  issue: { req: { holderId: 'ref:holder', classId: 'ref:class', shares: 'int+', price: 'num' }, opt: { poolId: 'ref:pool', safeId: 'ref:safe', source: 'str', label: 'str', vesting: 'vesting' } },
  grant: { req: { label: 'str', holderId: 'ref:holder', shares: 'int+', strike: 'num', optionType: 'enum:ISO|NSO|RSU|SAR|WARRANT|PHANTOM', vestStart: 'date', months: 'int+' },
    opt: { poolId: 'ref:pool', classId: 'ref:class', awardType: 'enum:ISO|NSO|RSU|SAR|WARRANT|PHANTOM', cliffMonths: 'int0', every: 'int+', expiresOn: 'date', settleIn: 'enum:cash|shares',
      conditions: 'conditions', offer: 'offer', approval: 'approval', allowEarlyExercise: 'bool' } },
  exercise: { req: { grantId: 'ref:grant', shares: 'int+' }, opt: { method: 'enum:cash|net', fmv: 'num', withheldShares: 'int0', withheldToPool: 'bool', early: 'bool' } },
  cash_out: { req: { grantId: 'ref:grant', units: 'int+', pricePerUnit: 'num', amount: 'num' }, opt: {} },
  performance: { req: { grantId: 'ref:grant', conditionId: 'str', pct: 'num' }, opt: {} },
  offer: { req: { grantId: 'ref:grant', status: 'enum:offered|accepted|declined' }, opt: { expiresOn: 'date', envelopeId: 'str' } },
  approval: { req: { grantId: 'ref:grant' }, opt: { consentId: 'str', approvedOn: 'date', ref: 'str' }, oneOf: ['consentId', 'approvedOn', 'ref'] },
  settle: { req: { grantId: 'ref:grant' }, opt: { shares: 'int+' } },
  forfeit: { req: { grantId: 'ref:grant' }, opt: { shares: 'int+', reason: 'str' } },
  terminate: { req: {}, opt: { grantId: 'ref:grant', certId: 'ref:cert', holderId: 'ref:holder', reason: 'enum:without_cause|good_reason|for_cause|resignation|death|disability|other', exercisableUntil: 'date' }, oneOf: ['grantId', 'certId', 'holderId'] },
  transfer: { req: { certId: 'ref:cert', toHolderId: 'ref:holder', shares: 'int+' }, opt: {} },
  cancel_cert: { req: { certId: 'ref:cert' }, opt: {} },
  repurchase: { req: { certId: 'ref:cert' }, opt: { shares: 'int+', price: 'num', reason: 'str' } },
  pool: { req: { poolId: 'ref:pool', shares: 'int' }, opt: {} },
  safe: { req: { holderId: 'ref:holder', amount: 'num+' }, opt: { kind: 'enum:safe|note', cap: 'num', discount: 'frac', rate: 'frac', maturity: 'date', label: 'str', mfn: 'bool' } },
  safe_convert: { req: { safeId: 'ref:safe' }, opt: { shares: 'int+' } },
  change_of_control: { req: {}, opt: { acquirerAssumes: 'bool' } },
  split: { req: { classId: 'str', numerator: 'int+', denominator: 'int+', rounding: 'enum:down' }, opt: {} },
  convert_class: { req: { certId: 'ref:cert', shares: 'int+', toClassId: 'str' }, opt: { ratio: 'num+' } },
  reprice: { req: { grantId: 'ref:grant', strike: 'num', reason: 'str' }, opt: { approvalRef: 'str' } },
  vesting_amend: { req: { certId: 'ref:cert' }, opt: { vesting: 'schedule', acceleration: 'enum:none|single|double', accelPct: 'pct', doubleTriggerWindowMonths: 'int0', preWindowMonths: 'int0', accelIfNotAssumed: 'bool' }, oneOf: ['vesting', 'acceleration'] },
};
// Acceleration terms use the grant field names. They only make sense together: a percent or window needs a trigger,
// and the windows are for a double trigger (months after a sale / months before it).
const ACCEL_FIELDS = ['accelPct', 'doubleTriggerWindowMonths', 'preWindowMonths', 'accelIfNotAssumed'];
function accelProblem(o) {
  const mode = o.acceleration;
  if (mode === undefined) { const k = ACCEL_FIELDS.find(f => o[f] !== undefined); return k ? `"${k}" needs "acceleration" (single or double).` : ''; }
  if (mode === 'none') { const k = ['accelPct', 'doubleTriggerWindowMonths', 'preWindowMonths'].find(f => o[f] !== undefined); return k ? `"${k}" does not apply when "acceleration" is none.` : ''; }
  if (mode === 'single') { const k = ['doubleTriggerWindowMonths', 'preWindowMonths'].find(f => o[f] !== undefined); return k ? `"${k}" applies to a double trigger only.` : ''; }
  return '';
}
const VESTING_ACCEL = { acceleration: 'enum:none|single|double', accelPct: 'pct', doubleTriggerWindowMonths: 'int0', preWindowMonths: 'int0', accelIfNotAssumed: 'bool' };
export const ENTRY_TYPES = Object.keys(KINDS);
const CERT_SOURCES = new Set(['issue', 'exercise', 'settle', 'transfer', 'convert_class']);
const STAKEHOLDER = { req: { id: 'id', name: 'str' }, opt: { type: 'enum:individual|entity', relationship: 'str', email: 'str', title: 'str', department: 'str', extra: 'extra' } };
const CLASS = { req: { id: 'id', name: 'str', kind: 'enum:common|preferred', authorized: 'int0' },
  opt: { prefix: 'str', issuePrice: 'num', liqPref: 'num', participating: 'bool', participationCap: 'num', seniority: 'int0', conversionRatio: 'num+', voting: 'bool' } };
const PLAN = { req: { id: 'id', name: 'str', classId: 'ref:class' }, opt: {} };
const COMPANY = { req: {}, opt: { name: 'str', state: 'str', incorporated: 'date' } };

const MAX_ENTRIES = 5000, MAX_LIST = 2000;

// ---------- JSON Schema for the same specs (the MCP tool advertises exactly what is enforced) ----------
function kindSchema(kind) {
  if (kind === 'id') return { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,64}$', description: 'Your own unique id: 1-64 letters, digits, _ . : or -.' };
  if (kind === 'str') return { type: 'string', maxLength: 300 };
  if (kind === 'bool') return { type: 'boolean' };
  if (kind === 'date') return { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD' };
  if (kind === 'int') return { type: 'integer', description: 'Whole number, not zero (negative lowers the reserve).' };
  if (kind === 'int+') return { type: 'integer', minimum: 1 };
  if (kind === 'int0') return { type: 'integer', minimum: 0 };
  if (kind === 'num') return { type: 'number', minimum: 0 };
  if (kind === 'num+') return { type: 'number', exclusiveMinimum: 0 };
  if (kind === 'frac') return { type: 'number', minimum: 0, maximum: 1, description: 'A fraction: 0.2 means 20%.' };
  if (kind.startsWith('enum:')) return { type: 'string', enum: kind.slice(5).split('|') };
  if (NESTED[kind]) return NESTED[kind].schema;
  if (kind === 'pct') return { type: 'integer', minimum: 1, maximum: 100, description: 'Whole percent, 1 to 100 (default 100).' };
  const vestBase = { months: { type: 'integer', minimum: 1 }, cliff: { type: 'integer', minimum: 0, description: 'Cliff in months, up to months.' } };
  if (kind === 'schedule') return { type: 'object', description: 'A replacement vesting schedule for the issued shares: monthly vesting from the issue date.', required: ['months'], additionalProperties: false, properties: vestBase };
  if (kind === 'vesting') return { type: 'object', description: 'Makes the shares restricted stock that vests monthly. Optional acceleration terms use the same fields and meaning as an award grant: acceleration "single" vests accelPct of what is unvested when the company is sold; "double" also needs the holder to be terminated without cause or for good reason between preWindowMonths before and doubleTriggerWindowMonths after the sale (default 3 before, 12 after).', required: ['months'], additionalProperties: false, properties: { ...vestBase, ...Object.fromEntries(Object.entries(VESTING_ACCEL).map(([k, v]) => [k, kindSchema(v)])) } };
  if (kind.startsWith('ref:')) return { type: 'string', description: `Id of a ${kind.slice(4)} (in this company or in this payload).` };
  return {};
}
function specSchema(spec, extra = {}, description = '') {
  const properties = { ...extra }; for (const [k, v] of Object.entries({ ...spec.opt, ...spec.req })) properties[k] = kindSchema(v);
  return { type: 'object', additionalProperties: false, ...(description ? { description } : {}), required: [...(extra.type ? ['type'] : []), ...Object.keys(extra).filter(k => k !== 'type' && k !== 'note'), ...Object.keys(spec.req)], properties };
}
const TEXT = { type: 'string' };
/** Nested values, checked by the same rules as a save. */
const NESTED = {
  conditions: { ok: isConditions, say: 'must be a list of conditions, each with id, name, kind (event, target or market) and units or pct.', schema: { type: 'array', maxItems: 20, items: { type: 'object', required: ['id', 'name', 'kind'], properties: { id: TEXT, name: TEXT, kind: TEXT, due: TEXT, units: { type: 'integer' }, pct: { type: 'number' }, minPct: { type: 'number' }, maxPct: { type: 'number' } } } } },
  offer: { ok: isOffer, say: 'must be { status: offered|accepted|declined|expired, expiresOn? }.', schema: { type: 'object', properties: { status: TEXT, expiresOn: TEXT, acceptedAt: TEXT, envelopeId: TEXT } } },
  approval: { ok: isApproval, say: 'must be { consentId?, approvedOn?, ref? }.', schema: { type: 'object', properties: { consentId: TEXT, approvedOn: TEXT, ref: TEXT } } },
  tags: { ok: isTags, say: 'must be up to 20 short labels.', schema: { type: 'array', maxItems: 20, items: TEXT } },
  extra: { ok: isExtra, say: 'must be up to 50 short named text values.', schema: { type: 'object', additionalProperties: TEXT } },
};

const ENTRY_HELP = {
  cash_out: 'Vested units cancelled for a recorded payout; amount is units times pricePerUnit. Records it, pays nothing.',
  performance: 'The result of a performance condition on a grant; pct 0 means not met.',
  offer: 'An award offered to, accepted by or declined by the holder.',
  approval: 'The approval of a grant: give a consent id, a date or a reference.',
  split: 'Stock split: numerator new shares for denominator old ones; classId or "all"; rounding "down".',
  convert_class: 'Preferred shares of a certificate (certId) convert into the common class toClassId.',
  reprice: 'A new exercise price for an option or warrant grant from this date; say why.',
  issue: 'Shares issued to a holder. "vesting" makes them restricted stock.', grant: 'Option, RSU, SAR or warrant grant with a vesting schedule (months, cliffMonths, every).', exercise: 'Exercise of vested options or warrants.', settle: 'Settlement of vested RSUs into shares.',
  forfeit: 'The holder gives up unexercised awards.', terminate: 'End of service; give grantId, certId or holderId.', transfer: 'Move shares from a certificate to another holder.', cancel_cert: 'Cancel a certificate.', repurchase: 'Company buys back unvested restricted shares.',
  pool: 'Plan reserve change (positive adds shares to the reserve).', safe: 'A SAFE or convertible note.', safe_convert: 'A SAFE or note converts (record the resulting shares as an issue entry too).', change_of_control: 'A sale of the company; affects acceleration.',
  vesting_amend: 'Records or corrects the vesting terms of earlier issued shares (certId is an issue entry): give "vesting" (a replacement monthly schedule), acceleration terms ("acceleration" single or double, "accelPct", "doubleTriggerWindowMonths", "preWindowMonths", "accelIfNotAssumed"), or both. A part you leave out keeps its earlier value. The issue entry itself is never rewritten.',
};
export const entrySchemas = () => ENTRY_TYPES.map(t => specSchema({ req: KINDS[t].req, opt: { ...KINDS[t].opt, note: 'str', tags: 'tags' } }, { id: kindSchema('id'), type: { type: 'string', const: t }, date: kindSchema('date') }, `${t}: ${ENTRY_HELP[t]}`));
export const listSchemas = {
  stakeholders: { type: 'array', maxItems: MAX_LIST, description: 'People and entities. Each needs a unique id and a name.', items: specSchema(STAKEHOLDER) },
  classes: { type: 'array', maxItems: MAX_LIST, description: 'Share classes. At least one "common" class must exist (here or already in the company).', items: specSchema(CLASS) },
  plans: { type: 'array', maxItems: MAX_LIST, description: 'Equity plans (pools). classId says which class its exercises are issued in.', items: specSchema(PLAN) },
};

// the strictness lives here: unknown fields and wrong types are errors, never silently dropped
function checkFields(obj, spec, where, errs, refs) {
  if (!isObj(obj)) { errs.push(`${where}: must be an object.`); return false; }
  const all = { ...spec.req, ...spec.opt };
  let ok = true; const bad = (m) => { errs.push(`${where}: ${m}`); ok = false; };
  for (const k of Object.keys(obj)) if (!(k in all) && !(spec.common || []).includes(k)) bad(`unknown field "${k}" (accepted: ${Object.keys(all).join(', ')}).`);
  for (const k of Object.keys(spec.req)) if (obj[k] === undefined || obj[k] === null) bad(`"${k}" is required.`);
  for (const [k, kind] of Object.entries(all)) {
    const v = obj[k]; if (v === undefined) continue;
    const e = (m) => bad(`"${k}" ${m}`);
    if (kind === 'id') { if (typeof v !== 'string' || !ID_RE.test(v)) e('must be a string of 1-64 letters, digits, _ . : or -.'); }
    else if (kind === 'str') { if (typeof v !== 'string' || v.length > 300 || (k === 'name' && !v.trim())) e('must be a non-empty string of at most 300 characters.'); }
    else if (kind === 'bool') { if (typeof v !== 'boolean') e('must be true or false.'); }
    else if (kind === 'date') { if (!realDate(v)) e('must be a real date written YYYY-MM-DD.'); }
    else if (kind === 'int') { if (!isInt(v) || v === 0) e('must be a non-zero whole number.'); }
    else if (kind === 'int+') { if (!isInt(v) || v <= 0) e('must be a whole number above zero.'); }
    else if (kind === 'int0') { if (!isInt(v) || v < 0) e('must be a whole number, zero or more.'); }
    else if (kind === 'num') { if (!isNum(v) || v < 0) e('must be a number, zero or more.'); }
    else if (kind === 'num+') { if (!isNum(v) || v <= 0) e('must be a number above zero.'); }
    else if (kind === 'frac') { if (!isNum(v) || v < 0 || v > 1) e('must be a fraction between 0 and 1 (for example 0.2 for 20%).'); }
    else if (kind.startsWith('enum:')) { const opts = kind.slice(5).split('|'); if (!opts.includes(v)) e(`must be one of ${opts.join(', ')}.`); }
    else if (NESTED[kind]) { if (!NESTED[kind].ok(v)) e(NESTED[kind].say); }
    else if (kind === 'pct') { if (!isInt(v) || v < 1 || v > 100) e('must be a whole percent from 1 to 100.'); }
    else if (kind === 'schedule' || kind === 'vesting') {
      const extra = kind === 'vesting' ? VESTING_ACCEL : {};
      if (!isObj(v) || !isInt(v.months) || v.months <= 0 || (v.cliff !== undefined && (!isInt(v.cliff) || v.cliff < 0 || v.cliff > v.months)) || Object.keys(v).some(x => x !== 'months' && x !== 'cliff' && !(x in extra))) {
        e(kind === 'vesting' ? 'must be { months: whole number above zero, cliff?: whole number up to months, acceleration?: none|single|double, accelPct?: 1-100, doubleTriggerWindowMonths?: whole number, preWindowMonths?: whole number, accelIfNotAssumed?: true|false }.' : 'must be { months: whole number above zero, cliff?: whole number up to months }.');
      } else if (kind === 'vesting') {
        const sub = {}; for (const f of Object.keys(extra)) if (v[f] !== undefined) sub[f] = v[f];
        const subErrs = []; checkFields(sub, { req: {}, opt: extra }, `"${k}"`, subErrs);
        if (subErrs.length) subErrs.forEach(m => bad(m)); else if (accelProblem(sub)) e(accelProblem(sub));
      }
    }
    else if (kind.startsWith('ref:')) {
      const what = kind.slice(4);
      if (typeof v !== 'string') e('must be an id string.');
      else if (refs && !refs.has(what, v, obj)) e(`refers to ${what} "${v}", which is not in this company or in this payload${what === 'cert' ? ' (a certificate comes from an earlier issue, exercise, settle or transfer entry)' : what === 'grant' ? ' (an earlier grant entry)' : what === 'safe' ? ' (an earlier safe entry)' : ''}.`);
    }
  }
  if (spec.oneOf && !spec.oneOf.some(k => obj[k] !== undefined)) bad(`give one of ${spec.oneOf.join(', ')}.`);
  return ok;
}

const arr = (v) => Array.isArray(v) ? v : [];
const clone = (v) => JSON.parse(JSON.stringify(v));

// existing: the company's data (this_company) or null (new_company)
export function validateStaged(input, existing = null) {
  const errs = [];
  if (!isObj(input)) return { errors: ['The payload must be an object with an "entries" list.'] };
  const known = new Set(['company', 'stakeholders', 'classes', 'plans', 'entries', 'expected']);
  for (const k of Object.keys(input)) if (!known.has(k)) errs.push(`Unknown top-level field "${k}" (accepted: ${[...known].join(', ')}).`);
  for (const k of ['stakeholders', 'classes', 'plans']) if (input[k] !== undefined && !Array.isArray(input[k])) errs.push(`"${k}" must be a list.`);
  if (!Array.isArray(input.entries)) errs.push('"entries" must be a list.');
  if (errs.length) return { errors: errs };
  if (input.entries.length > MAX_ENTRIES || ['stakeholders', 'classes', 'plans'].some(k => arr(input[k]).length > MAX_LIST)) return { errors: [`Too many records (limit ${MAX_ENTRIES} entries and ${MAX_LIST} of each other list). Stage in several batches.`] };

  // ids that exist already (this_company) or arrive in this payload
  const ex = existing || {};
  const holders = new Set(arr(ex.stakeholders).map(s => s.id)), classes = new Set(arr(ex.classes).map(s => s.id)), pools = new Set(arr(ex.pools).map(s => s.id));
  const taken = new Set([...holders, ...classes, ...pools, ...arr(ex.ledger).map(e => e.id)]);
  const entryInfo = new Map(effectiveLedger(ex).map(e => [e.id, { type: e.type, date: e.date || '' }]));
  const stakeholders = [], cls = [], plans = [];
  const claim = (id, where) => { if (taken.has(id)) { errs.push(`${where}: id "${id}" is already used${existing ? ' in this company or elsewhere in the payload' : ' in the payload'}.`); return false; } taken.add(id); return true; };
  // pass 1: stakeholders, classes (plans reference classes)
  arr(input.stakeholders).forEach((s, i) => { const w = `stakeholders[${i}]`; if (checkFields(s, STAKEHOLDER, w, errs) && claim(s.id, w)) { holders.add(s.id); stakeholders.push({ id: s.id, name: s.name.trim(), relationship: s.relationship || '', type: s.type || 'individual', email: s.email || '', title: s.title || '' }); } });
  arr(input.classes).forEach((c, i) => {
    const w = `classes[${i}]`; if (!(checkFields(c, CLASS, w, errs) && claim(c.id, w))) return;
    classes.add(c.id);
    cls.push({ id: c.id, name: c.name.trim(), kind: c.kind, prefix: c.prefix || (c.kind === 'common' ? 'CS' : 'PS'), authorized: c.authorized, issuePrice: c.issuePrice ?? 0, liqPref: c.kind === 'preferred' ? (c.liqPref ?? 0) : 0, participating: !!c.participating, ...(c.participationCap != null ? { participationCap: c.participationCap } : {}), seniority: c.seniority ?? 0, conversionRatio: c.conversionRatio ?? 1, ...(c.voting === false ? { voting: false } : {}) });
  });
  const refs = {
    has(what, id, entry) {
      if (what === 'holder') return holders.has(id);
      if (what === 'class') return classes.has(id);
      if (what === 'pool') return pools.has(id);
      const info = entryInfo.get(id); if (!info) return false;
      if (info.date && entry.date && info.date > entry.date) return false; // cannot refer to something that happens later
      if (what === 'cert') return CERT_SOURCES.has(info.type);
      if (what === 'grant') return info.type === 'grant';
      if (what === 'safe') return info.type === 'safe';
      return false;
    },
  };
  arr(input.plans).forEach((p, i) => { const w = `plans[${i}]`; if (checkFields(p, PLAN, w, errs, refs) && claim(p.id, w)) { pools.add(p.id); plans.push({ id: p.id, name: p.name.trim(), classId: p.classId }); } });
  if (input.company !== undefined) checkFields(input.company, COMPANY, 'company', errs);
  if (input.expected !== undefined) {
    if (checkFields(input.expected, { req: {}, opt: { outstandingShares: 'int0', fullyDiluted: 'int0', byHolder: 'list' } }, 'expected', errs)) {
      if (input.expected.byHolder !== undefined && !(Array.isArray(input.expected.byHolder) && input.expected.byHolder.every(h => isObj(h) && typeof h.holderId === 'string' && isInt(h.shares) && h.shares >= 0))) errs.push('expected.byHolder must be a list of { holderId, shares }.');
    }
  }

  // pass 2: entries. Register every id first so references between entries resolve in any order, then check.
  const entries = [];
  const sorted = input.entries.map((e, i) => ({ e, i }));
  sorted.forEach(({ e, i }) => { if (isObj(e) && typeof e.id === 'string' && ID_RE.test(e.id) && KINDS[e.type] && realDate(e.date)) { if (claim(e.id, `entries[${i}]`)) entryInfo.set(e.id, { type: e.type, date: e.date }); } });
  sorted.forEach(({ e, i }) => {
    const w = `entries[${i}]${isObj(e) && e.id ? ` (${e.id})` : ''}`;
    if (!isObj(e)) { errs.push(`${w}: must be an object.`); return; }
    if (typeof e.id !== 'string' || !ID_RE.test(e.id)) { errs.push(`${w}: "id" is required: a string of 1-64 letters, digits, _ . : or -.`); return; }
    if (!KINDS[e.type]) { errs.push(`${w}: unknown "type" ${JSON.stringify(e.type)} (accepted: ${ENTRY_TYPES.join(', ')}).`); return; }
    if (!realDate(e.date)) { errs.push(`${w}: "date" must be a real date written YYYY-MM-DD.`); return; }
    const spec = { ...KINDS[e.type], req: { ...KINDS[e.type].req }, opt: { ...KINDS[e.type].opt, note: 'str', tags: 'tags' }, common: ['id', 'type', 'date'] };
    if (!checkFields(e, spec, w, errs, refs)) return;
    if (e.type === 'vesting_amend') {
      const ap = accelProblem(e); if (ap) { errs.push(`${w}: ${ap}`); return; }
      if (entryInfo.get(e.certId)?.type !== 'issue') { errs.push(`${w}: "certId" must be the id of an issue entry (the shares whose vesting terms are being recorded); "${e.certId}" is ${entryInfo.get(e.certId)?.type ? 'a ' + entryInfo.get(e.certId).type + ' entry' : 'not an entry'}.`); return; }
    }
    if (e.type === 'grant' && e.cliffMonths > e.months) { errs.push(`${w}: "cliffMonths" cannot be longer than "months".`); return; }
    const out = { ...clone(e) };
    entries.push(out);
  });
  if (errs.length) return { errors: errs };

  const company = { name: input.company?.name || 'Imported company', state: input.company?.state || '', incorporated: input.company?.incorporated || '' };
  const draft = { company, stakeholders, classes: cls, plans, fmvs: [], entries: entries.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0) };
  const allClasses = [...arr(ex.classes), ...cls];
  if (!allClasses.some(c => c.kind === 'common')) return { errors: ['There is no common share class. Include one in "classes" (the ledger needs it).'] };
  if (!draft.entries.length && !stakeholders.length && !cls.length && !plans.length) return { errors: ['The payload contains nothing to import.'] };

  const report = reconcileStaged(draft, existing, input.expected, errs);
  if (errs.length) return { errors: errs };
  return { draft, report };
}

// Drafts may not exercise, give up or reopen what an exercise window has closed, although the replay lets saved
// entries of that kind stand.
const WINDOW_CODES = {
  exercise_window: 'is after the exercise window closed',
  forfeit_lapsed: 'gives up units that had already lapsed',
  terminate_again: 'would reopen a window: service already ended',
  exercise_net: 'is a net exercise that cannot be done at that value per share',
  cash_out_over: 'pays out more units than had vested and remained',
  performance_unavailable: 'records a result that the award does not allow',
  offer_closed: 'changes an offer that is not open',
  offer_open: 'acts on an award that was not accepted',
  phantom_shares: 'exercises phantom units, which are paid in cash',
  approval_unavailable: 'approves an award that does not exist by then',
};
// What the saved ledger already contains is not the draft's doing, so only what the draft adds is reported.
function lateProblems(base, existing) {
  const found = (data) => {
    const problems = [];
    try { if (data) deriveState(data, '9999-12-31', { problems }); } catch { return []; } // reported elsewhere
    return problems.filter(p => WINDOW_CODES[p.code]);
  };
  const saved = new Set(found(existing).map(p => p.code + p.entryId));
  return found(base).filter(p => !saved.has(p.code + p.entryId)).map((p) => {
    const e = base.ledger.find(x => x.id === p.entryId);
    return `${e.type} ${e.id} (${e.date}) ${WINDOW_CODES[p.code]}`;
  });
}

// Same idea as the OCF reconciliation, for data that has no OCF file to compare with: derive the cap table from the
// records (merged into the company when adding to it) and check that every entry took effect, that no class is over its
// authorized shares, that no plan reserve went negative, and that the figures the assistant says the source shows match.
function reconcileStaged(draft, existing, expected, errs) {
  const warnings = [], rows = [];
  const base = existing
    ? { ...existing, stakeholders: [...arr(existing.stakeholders), ...draft.stakeholders], classes: [...arr(existing.classes), ...draft.classes], pools: [...arr(existing.pools), ...draft.plans], ledger: [...arr(existing.ledger), ...draft.entries], fmvs: arr(existing.fmvs) }
    : draftData(draft);
  const asOf = draft.entries.reduce((m, e) => e.date > m ? e.date : m, '') || '9999-12-31';
  let st, ct;
  try { st = deriveState(base, asOf); ct = capTable(base, st); } catch (e) { errs.push(`The cap table could not be derived from these records (${e.message}).`); return null; }
  const row = (kind, label, exp, got, ok) => rows.push({ kind, key: label, label, holder: null, cls: null, expected: exp, derived: got, diff: got - exp, ok });
  const applied = {
    issue: (e) => st.allCerts.some(c => c.id === e.id), grant: (e) => [...st.grants, ...st.phantoms].some(g => g.id === e.id) || st.allCerts.some(c => c.id === e.id),
    exercise: (e) => st.allCerts.some(c => c.id === e.id) || st.payouts.some(p => p.id === e.id), settle: (e) => st.allCerts.some(c => c.id === e.id),
    transfer: (e) => st.allCerts.some(c => c.id === e.id), cancel_cert: (e) => st.allCerts.some(c => c.id === e.certId && c.status === 'cancelled'),
    repurchase: (e) => st.repurchases.some(r => r.id === e.id), forfeit: (e) => st.forfeits.some(f => f.id === e.id),
    safe: (e) => st.safes.some(s => s.id === e.id), safe_convert: (e) => st.safes.some(s => s.id === e.safeId && s.status === 'converted'),
    split: (e) => st.splits.some(s => s.id === e.id), convert_class: (e) => st.allCerts.some(c => c.id === e.id),
    reprice: (e) => st.grants.some(g => g.id === e.grantId && g.strike === e.strike),
    cash_out: (e) => st.cashOuts.some(c => c.id === e.id),
  };
  for (const e of draft.entries) {
    const named = e.type === 'convert_class' ? e.toClassId : e.type === 'split' && e.classId !== 'all' ? e.classId : '';
    if (named && !base.classes.some(c => c.id === named)) row('check', `${e.type} ${e.id} names a share class that does not exist`, 0, 1, false);
  }
  for (const e of draft.entries) if (e.type === 'vesting_amend' && !st.allCerts.some(c => c.id === e.certId && c.restricted)) row('check', `vesting_amend ${e.id} (${e.date}) had no effect: the shares it names have no vesting schedule (give a "vesting" schedule in this entry, or record one on the issue)`, 0, 1, false);
  for (const e of draft.entries) { const f = applied[e.type]; if (f && !f(e)) row('check', `${e.type} ${e.id} (${e.date}) had no effect: it is larger than what was available, vested or outstanding on that date, or its target was already used`, 0, 1, false); }
  for (const c of st.classes) { const issued = ct.classTotals[c.id] || 0; if (issued > c.authorized) row('check', `${c.name}: shares issued (${issued.toLocaleString('en-US')}) against ${c.authorized.toLocaleString('en-US')} authorized`, c.authorized, issued, false); }
  for (const p of st.pools) if (p.available < 0) row('check', `${p.name}: grants exceed the plan reserve`, 0, -p.available, false);
  if (isObj(expected)) {
    if (expected.outstandingShares !== undefined) row('shares', 'Shares outstanding', expected.outstandingShares, ct.outstanding, expected.outstandingShares === ct.outstanding);
    if (expected.fullyDiluted !== undefined) row('total', 'Fully diluted shares', expected.fullyDiluted, ct.fullyDiluted, expected.fullyDiluted === ct.fullyDiluted);
    for (const h of arr(expected.byHolder)) { const got = ct.rows.find(r => r.holderId === h.holderId)?.shares || 0; row('shares', `${base.stakeholders.find(s => s.id === h.holderId)?.name || h.holderId}: shares held`, h.shares, got, h.shares === got); }
  }
  for (const p of lateProblems(base, existing)) row('check', p, 0, 1, false);
  if (!rows.length) row('total', 'Every entry took effect; no class or plan limit was exceeded', 0, 0, true);
  const bad = rows.filter(r => !r.ok);
  if (existing) warnings.push('These records are added to the existing ledger; new stakeholders and classes are added as new records and are never matched to ones already there.');
  const byType = {}; for (const e of draft.entries) byType[e.type] = (byType[e.type] || 0) + 1;
  const mappedByType = { Stakeholders: draft.stakeholders.length, 'Share classes': draft.classes.length, Plans: draft.plans.length, ...Object.fromEntries(Object.entries(byType).map(([k, v]) => ['Ledger entries: ' + k, v])) };
  for (const k of Object.keys(mappedByType)) if (!mappedByType[k]) delete mappedByType[k];
  const totals = { expectedFullyDiluted: ct.fullyDiluted, fullyDiluted: ct.fullyDiluted, expectedOutstanding: ct.outstanding, outstanding: ct.outstanding, expectedUnits: ct.optionsOut, units: ct.optionsOut, expectedUnusedReserve: ct.poolAvailable, unusedReserve: ct.poolAvailable, mismatches: bad.length };
  const reconciliation = { asOf, rows, ok: !bad.length, mismatches: bad.length, mismatchedHolders: [], totals, source: 'checks' };
  return { mapped: draft.entries.length + draft.stakeholders.length + draft.classes.length + draft.plans.length, mappedByType, skipped: [], warnings, entryCounts: byType, asOf, reconciliation,
    totals: { stakeholders: draft.stakeholders.length, classes: draft.classes.length, plans: draft.plans.length, entries: draft.entries.length, valuations: 0, ...totals } };
}

// payload: { kind: 'ocf', target, files: [{name, json}] } | { kind: 'entries', target, input }
export function resolvePending(payload, existing = null) {
  if (payload?.kind === 'ocf') {
    const res = ocfToLedger(parseOCF(payload.files), { existing });
    return { draft: res.draft, report: res.report, names: payload.files.map(f => f.name) };
  }
  if (payload?.kind === 'entries') {
    const v = validateStaged(payload.input, existing);
    if (v.errors) throw new StagedImportError(v.errors);
    return { draft: v.draft, report: v.report, names: ['Staged by an AI assistant'] };
  }
  throw new StagedImportError(['This pending import has an unknown kind.']);
}

// Builds the stored company for a new-company import.
export function companyFromDraft(draft, name, { by = '', files = [], report, format = 'ocf' } = {}) {
  const now = new Date().toISOString();
  const co = {
    company: { ...draft.company, name, state: draft.company.state || '', incorporated: draft.company.incorporated || '' },
    stakeholders: draft.stakeholders, classes: draft.classes, pools: draft.plans, fmvs: draft.fmvs,
    ledger: draft.entries.map(e => ({ recorded: now, by, ...e })),
    ...(draft.tenderOffers ? { tenderOffers: draft.tenderOffers } : {}),
    imports: [{ id: uid('imp'), at: now, by, format, files, mapped: report?.mapped || 0, skipped: report?.skipped?.length || 0, mismatches: report?.reconciliation?.mismatches || 0 }],
  };
  return normalizeData(co);
}

// Adds a draft to existing company data (mutates and returns `data`).
export function applyDraftToData(data, draft, meta, { by = '', format = 'ocf' } = {}) {
  data.stakeholders.push(...draft.stakeholders); data.classes.push(...draft.classes); data.pools.push(...draft.plans); (data.fmvs || (data.fmvs = [])).push(...draft.fmvs);
  const now = new Date().toISOString();
  if (draft.tenderOffers) data.tenderOffers = [...(data.tenderOffers || []), ...draft.tenderOffers.filter((o) => !(data.tenderOffers || []).some((had) => had.id === o.id))];
  for (const e of draft.entries) data.ledger.push({ ...e, recorded: now, by });
  (data.imports || (data.imports = [])).push({ id: uid('imp'), at: now, by, format, files: meta.files, mapped: meta.report.mapped, skipped: meta.report.skipped.length, mismatches: meta.report.reconciliation.mismatches });
  recordDecision(data, { actor: by, action: 'accepted', source: 'ocf', at: now, summary: `Imported ${(meta.files || []).join(', ') || 'an Open Cap Table file'}: ${draft.entries.length} ledger entr${draft.entries.length === 1 ? 'y' : 'ies'}, ${draft.stakeholders.length} stakeholder${draft.stakeholders.length === 1 ? '' : 's'}${format === 'assistant' ? ' (staged by an assistant)' : ''}`, ledgerIds: draft.entries.map((e) => e.id) });
  return data;
}
