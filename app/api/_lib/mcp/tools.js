// The tools the Equity Ledger MCP server offers. Each tool: { name, title, description, inputSchema, annotations, draft?, run(ctx, args) }.
// ctx: { store, keys, companyId, who: { token, user, role, canDraft }, now }.
// run() returns { summary, data } (data is an object, sent as structuredContent) or throws ToolError (sent with isError).
// Draft tools are the only ones that write, and what they write is a pending import: encrypted, per company, never
// applied to the ledger until an owner or admin accepts it in the app.
import { deriveState, capTable, todayLocal } from '../../../src/model.js';
import { toOCF } from '../../../src/ocf.js';
import { omissions } from '../../../src/ocfLimits.js';
import { parseOCF, ocfToLedger, OCFImportError } from '../../../src/ocfImport.js';
import { validateStaged, ENTRY_TYPES, entrySchemas, listSchemas } from '../../../src/pendingImport.js';
import { decryptJson } from '../accounts/datakey.js';
import { stagePending } from '../accounts/mcp.js';
import { parseFormationRecord, proposeFormation, proposalCounts, recordSummary, DROPPED_FIELDS, FormationError } from '../../../src/formationImport.js';
import { blankData } from '../accounts/formationImport.js';
import { effectiveLedger } from '../../../src/corrections.js';
import { sumMoney } from '../../../src/money.js';

export class ToolError extends Error {}

const NEVER = 'Draft tools never change the cap table or ledger. They only save a pending import that a person with owner or admin access must review and accept in Equity Ledger (Pending imports panel). Until then nothing changes.';
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'A calendar date, YYYY-MM-DD.' };
const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false };
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DRAFT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const TARGET = { type: 'string', enum: ['new_company', 'this_company'], description: 'new_company: the import will build a separate new company when accepted (safest). this_company: when accepted, the records are added to this company\'s existing ledger.' };
const OCF_INPUT = {
  files: { type: 'array', minItems: 1, description: 'Open Cap Table Format files, each { name, json } where json is the parsed file content (an object), for example Manifest.ocf.json, Stakeholders.ocf.json, StockClasses.ocf.json, Transactions.ocf.json.',
    items: { type: 'object', properties: { name: { type: 'string' }, json: { type: 'object', description: 'The parsed OCF file.' } }, required: ['name', 'json'], additionalProperties: false } },
  ocf: { type: 'object', description: 'Alternative to files: one OCF object. Either a combined package ({ issuer, stakeholders, stockClasses, stockPlans, transactions, ... }) or a map of file name to parsed file.' },
};

// ---------- helpers ----------
const arr = (v) => Array.isArray(v) ? v : [];
async function load(ctx) {
  const rec = await ctx.store.getData(ctx.companyId);
  if (!rec) throw new ToolError('This company has no data.');
  const data = decryptJson(ctx.keys, ctx.companyId, rec);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ToolError('This company has no cap table data yet (it has not been set up in the app).');
  for (const k of ['stakeholders', 'classes', 'pools', 'ledger', 'fmvs']) if (!Array.isArray(data[k])) data[k] = [];
  if (!data.company) data.company = { name: '' };
  return { data, version: rec.version, updatedAt: rec.updatedAt };
}
const today = (ctx) => todayLocal(new Date(ctx.now));
const asOfOf = (ctx, args) => args.asOf || today(ctx);
function checkDate(v, name) { if (v !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v)) throw new ToolError(`"${name}" must be a real date written YYYY-MM-DD.`); }
const names = (data) => new Map(data.stakeholders.map(s => [s.id, s.name]));
const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 4 });
const pct = (x) => (x * 100).toFixed(2) + '%';

function ocfFiles(args) {
  if (args.files && args.ocf) throw new ToolError('Give either "files" or "ocf", not both.');
  if (args.files) return args.files.map((f, i) => ({ name: String(f.name || 'file-' + i), json: f.json }));
  if (args.ocf) {
    const o = args.ocf;
    if (o.file_type || Array.isArray(o.transactions) || o.issuer) return [{ name: 'package.ocf.json', json: o }];
    return Object.entries(o).map(([name, json]) => ({ name, json }));
  }
  throw new ToolError('Give the OCF data as "files" ([{ name, json }]) or "ocf" (one object).');
}
const countsOf = (report) => ({ stakeholders: report.totals.stakeholders, classes: report.totals.classes, plans: report.totals.plans, entries: report.totals.entries, valuations: report.totals.valuations || 0, mapped: report.mapped, skipped: report.skipped.length, mismatches: report.reconciliation.mismatches });
const reconOf = (r) => ({ asOf: r.asOf, ok: r.ok, mismatches: r.mismatches, totals: r.totals, rowCount: r.rows.length, mismatchedRows: r.rows.filter(x => !x.ok) });
function previewOf(report, extra = {}) {
  return { counts: countsOf(report), mappedByType: report.mappedByType, entryCounts: report.entryCounts, reconciliation: reconOf(report.reconciliation), skipped: report.skipped, warnings: report.warnings, ...extra };
}
const previewText = (what, c, rec) => `${what}: ${c.stakeholders} stakeholders, ${c.classes} share classes, ${c.plans} plans, ${c.entries} ledger entries; ${c.skipped} skipped. Reconciliation ${rec.ok ? 'matches in every row' : rec.mismatches + ' row(s) differ'}.`;
function convertOcf(args, existing) {
  const files = ocfFiles(args);
  try { const res = ocfToLedger(parseOCF(files), { existing }); return { files, res }; }
  catch (e) { if (e instanceof OCFImportError) throw new ToolError(e.message); throw e; }
}
function needDraft(ctx) {
  if (ctx.who.canDraft) return;
  throw new ToolError(ctx.who.token.scope !== 'draft' ? 'This token is read-only. Create a token with the "read and draft" scope in Equity Ledger (Settings, AI assistant access) to stage imports.'
    : 'Your role in this company no longer allows drafting imports (owner or admin is required).');
}
const PENDING_NOTE = 'Saved as a pending import. The cap table and ledger have NOT changed. Ask the user to open Equity Ledger, go to Companies, Pending imports, review it and press accept (or discard).';

// ---------- tools ----------
export const TOOLS = [
  {
    name: 'get_company', title: 'Company overview', annotations: READ, inputSchema: NO_ARGS,
    description: 'Read-only. Name, state and incorporation date of the company this token is for, how many stakeholders, share classes, plans and ledger entries it has, the data version, and what this token is allowed to do.',
    async run(ctx) {
      const { data, version, updatedAt } = await load(ctx);
      const c = await ctx.store.getCompany(ctx.companyId);
      const dates = effectiveLedger(data).map(e => e.date).filter(Boolean).sort();
      const out = { companyId: ctx.companyId, name: data.company.name || c?.name || '', state: data.company.state || '', incorporated: data.company.incorporated || '',
        counts: { stakeholders: data.stakeholders.length, shareClasses: data.classes.length, plans: data.pools.length, ledgerEntries: effectiveLedger(data).length, documents: arr(data.documents).length, valuations: data.fmvs.length },
        ledgerDateRange: dates.length ? { first: dates[0], last: dates[dates.length - 1] } : null, dataVersion: version, updatedAt,
        access: { yourRole: ctx.who.role, tokenScope: ctx.who.token.scope, canStageDrafts: ctx.who.canDraft } };
      return { summary: `${out.name || 'Company'}: ${out.counts.stakeholders} stakeholders, ${out.counts.shareClasses} share classes, ${out.counts.ledgerEntries} ledger entries. This token can ${ctx.who.canDraft ? 'read and stage drafts' : 'only read'}.`, data: out };
    },
  },
  {
    name: 'get_cap_table', title: 'Cap table', annotations: READ,
    description: 'Read-only. Ownership as of a date, by holder (shares by class, options and awards outstanding, fully diluted, percentages as fractions of 1) or by share class (authorized, issued, percentage of outstanding). Figures come from the same calculation the app uses.',
    inputSchema: { type: 'object', properties: { asOf: { ...DATE, description: 'Read the table as of this date. Default: today.' }, by: { type: 'string', enum: ['holder', 'class'], description: 'Group by holder (default) or by share class.' } }, additionalProperties: false },
    async run(ctx, args) {
      checkDate(args.asOf, 'asOf');
      const { data } = await load(ctx); const asOf = asOfOf(ctx, args), by = args.by || 'holder';
      const st = deriveState(data, asOf), ct = capTable(data, st), nm = names(data), cn = new Map(data.classes.map(c => [c.id, c.name]));
      const safes = st.safes.filter(s => s.status === 'outstanding');
      const totals = { outstandingShares: ct.outstanding, optionsAndAwardsOutstanding: ct.optionsOut, unusedPlanReserve: ct.poolAvailable, fullyDiluted: ct.fullyDiluted, outstandingSafesAndNotes: { count: safes.length, amount: sumMoney(safes.map(s => s.amount)) } };
      if (by === 'class') {
        const rows = st.classes.map(c => ({ classId: c.id, name: c.name, kind: c.kind, authorized: c.authorized, issued: ct.classTotals[c.id] || 0, pctOutstanding: ct.convertedOutstanding ? (ct.convertedTotals[c.id] || 0) / ct.convertedOutstanding : 0 }));
        return { summary: `Cap table by class as of ${asOf}: ${fmt(ct.outstanding)} shares outstanding in ${rows.filter(r => r.issued).length} class(es); ${fmt(ct.fullyDiluted)} fully diluted.`, data: { asOf, by, classes: rows, totals } };
      }
      const rows = ct.rows.map(r => ({ holderId: r.holderId, name: nm.get(r.holderId) || r.holderId, shares: r.shares, byClass: Object.entries(r.byClass).map(([classId, shares]) => ({ classId, className: cn.get(classId) || classId, shares })), optionsAndAwards: r.options, fullyDiluted: r.fd, pctOutstanding: r.pctOutstanding, pctFullyDiluted: r.pctFD, amountInvested: Math.round((Number(r.cash) || 0) * 100) / 100 }));
      return { summary: `Cap table by holder as of ${asOf}: ${rows.length} holders, ${fmt(ct.outstanding)} shares outstanding, ${fmt(ct.fullyDiluted)} fully diluted. Top: ${rows.slice(0, 3).map(r => `${r.name} ${pct(r.pctFullyDiluted)}`).join(', ') || 'none'}.`, data: { asOf, by, holders: rows, totals } };
    },
  },
  {
    name: 'list_stakeholders', title: 'Stakeholders', annotations: READ, inputSchema: NO_ARGS,
    description: 'Read-only. Every stakeholder record: id, name, type (individual or entity), relationship, email and title.',
    async run(ctx) {
      const { data } = await load(ctx);
      const rows = data.stakeholders.map(s => ({ id: s.id, name: s.name, type: s.type || 'individual', relationship: s.relationship || '', email: s.email || '', title: s.title || '', ...(s.department ? { department: s.department } : {}), ...(s.extra ? { extra: s.extra } : {}) }));
      return { summary: `${rows.length} stakeholders.`, data: { stakeholders: rows } };
    },
  },
  {
    name: 'list_securities', title: 'Securities', annotations: READ,
    description: 'Read-only. Outstanding shares (by certificate; restricted stock carries its vesting schedule and acceleration terms), option, RSU, SAR and warrant grants (with vesting and exercise state) and SAFEs or notes, optionally filtered by type and holder. As of today.',
    inputSchema: { type: 'object', properties: { type: { type: 'string', enum: ['shares', 'options', 'rsu', 'phantom', 'safe', 'warrant', 'all'], description: 'shares: certificates; options: ISO, NSO and SAR grants; rsu; phantom: cash-settled units, never shares; warrant; safe: SAFEs and convertible notes. Default all.' }, holderId: { type: 'string', description: 'Only this stakeholder id.' } }, additionalProperties: false },
    async run(ctx, args) {
      const { data } = await load(ctx); const st = deriveState(data, today(ctx)), nm = names(data);
      const cn = new Map(data.classes.map(c => [c.id, c.name])), pn = new Map(data.pools.map(p => [p.id, p.name]));
      const rows = [];
      for (const c of st.certs) rows.push({ id: c.id, label: c.label, type: 'shares', holderId: c.holderId, holder: nm.get(c.holderId) || c.holderId, classId: c.classId, className: cn.get(c.classId) || '', date: c.date, quantity: c.shares, outstanding: c.shares, price: c.price, ...(st.rsaAwards.find(a => a.id === c.awardId)?.offerStatus ? { offerStatus: st.rsaAwards.find(a => a.id === c.awardId).offerStatus } : {}), restricted: !!c.restricted, vested: c.restricted ? c.vested : c.shares, ...(c.restricted ? { vestStart: c.restricted.vestStart, months: c.restricted.months, cliffMonths: c.restricted.cliffMonths || 0, acceleration: c.restricted.acceleration || 'none', ...(c.restricted.acceleration && c.restricted.acceleration !== 'none' ? { accelPct: c.restricted.accelPct ?? 100, ...(c.restricted.acceleration === 'double' ? { doubleTriggerWindowMonths: c.restricted.doubleTriggerWindowMonths ?? 12, preWindowMonths: c.restricted.preWindowMonths ?? 3 } : {}) } : {}), ...(c.restricted.accelIfNotAssumed ? { accelIfNotAssumed: true } : {}) } : {}), status: 'outstanding', source: c.source });
      for (const g of [...st.grants, ...st.phantoms]) {
        const t = g.awardType === 'PHANTOM' ? 'phantom' : g.awardType === 'RSU' ? 'rsu' : g.awardType === 'WARRANT' ? 'warrant' : 'options';
        rows.push({ id: g.id, label: g.label, type: t, awardType: g.awardType, holderId: g.holderId, holder: nm.get(g.holderId) || g.holderId, planId: g.poolId || null, plan: pn.get(g.poolId) || '', date: g.date, quantity: g.shares, exercised: g.exercised, cancelled: g.cancelled, outstanding: g.outstanding, vested: g.vested, exercisable: g.exercisable, strike: g.strike, vestStart: g.vestStart, months: g.months, cliffMonths: g.cliffMonths || 0, expiresOn: g.expiresOn || null, lastDayToExercise: g.windowClosesOn || null, lapsed: g.lapsed || 0, status: g.expired ? 'expired' : g.outstanding > 0 ? 'outstanding' : 'closed' , ...(g.offerStatus ? { offerStatus: g.offerStatus } : {}), ...(g.approval ? { approval: g.approval } : {}), ...(g.conditions ? { conditions: g.conditions, outcomes: g.outcomes || {} } : {}) });
      }
      for (const s of st.safes) rows.push({ id: s.id, label: s.label || s.id, type: 'safe', kind: s.kind || 'safe', holderId: s.holderId, holder: nm.get(s.holderId) || s.holderId, date: s.date, amount: s.amount, cap: s.cap || 0, discount: s.discount || 0, rate: s.rate || 0, maturity: s.maturity || '', mfn: !!s.mfn, status: s.status });
      const want = args.type || 'all';
      const out = rows.filter(r => (want === 'all' || r.type === want) && (!args.holderId || r.holderId === args.holderId));
      return { summary: `${out.length} securities${want === 'all' ? '' : ' of type ' + want}${args.holderId ? ' for ' + (nm.get(args.holderId) || args.holderId) : ''}.`, data: { asOf: st.asOf, securities: out } };
    },
  },
  {
    name: 'get_ledger', title: 'Ledger', annotations: READ,
    description: 'Read-only. Ledger entries (issuances, grants, exercises, transfers, SAFEs and so on) in date order, optionally between two dates. Returns at most `limit` entries (default 100, maximum 500) and says if more exist.',
    inputSchema: { type: 'object', properties: { from: { ...DATE, description: 'First date to include.' }, to: { ...DATE, description: 'Last date to include.' }, limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum entries to return. Default 100.' } }, additionalProperties: false },
    async run(ctx, args) {
      checkDate(args.from, 'from'); checkDate(args.to, 'to');
      const { data } = await load(ctx); const limit = args.limit || 100;
      const all = effectiveLedger(data).filter(e => (!args.from || e.date >= args.from) && (!args.to || e.date <= args.to)).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
      const entries = all.slice(0, limit);
      return { summary: `${entries.length} of ${all.length} ledger entries${all.length > limit ? ' (more exist; narrow the dates or raise the limit)' : ''}.`, data: { total: all.length, returned: entries.length, truncated: all.length > limit, entries } };
    },
  },
  {
    name: 'list_documents', title: 'Documents', annotations: READ, inputSchema: NO_ARGS,
    description: 'Read-only. Metadata of documents saved in the company (id, template, title, dates, status). Document contents and field values are not returned.',
    async run(ctx) {
      const { data } = await load(ctx);
      const skip = new Set(['values', 'html', 'body', 'content', 'text', 'data']);
      const docs = arr(data.documents).map(d => Object.fromEntries(Object.entries(d || {}).filter(([k, v]) => !skip.has(k) && (typeof v === 'string' ? v.length <= 200 : ['number', 'boolean'].includes(typeof v)))));
      return { summary: `${docs.length} saved documents (metadata only).`, data: { documents: docs } };
    },
  },
  {
    name: 'export_ocf', title: 'Export as Open Cap Table Format', annotations: READ,
    description: 'Read-only. The company as Open Cap Table Format (OCF) files, as { files: [{ name, json }] }. The output can be given straight to preview_import_ocf or stage_import_ocf on another company. The export is a draft: validate it against the OCF schema before relying on it.',
    inputSchema: { type: 'object', properties: { asOf: { ...DATE, description: 'Include transactions up to this date. Default: everything.' } }, additionalProperties: false },
    async run(ctx, args) {
      checkDate(args.asOf, 'asOf');
      const { data } = await load(ctx);
      const files = Object.entries(toOCF(data, { asOf: args.asOf })).map(([name, json]) => ({ name, json }));
      const left = omissions(data, args.asOf);
      const gaps = left.length ? ` Not in the files: ${left.join(' ')}` : '';
      return { summary: `Exported ${files.length} OCF files: ${files.map(f => f.name).join(', ')}.${gaps}`, data: { files, notIncluded: left } };
    },
  },
  {
    name: 'preview_import_ocf', title: 'Preview an OCF import', annotations: READ,
    description: 'Parses Open Cap Table Format data and shows what would be imported: counts, a reconciliation of the converted ledger against the totals in the OCF itself, anything skipped (with reasons) and warnings. Changes nothing and saves nothing. Use it before stage_import_ocf.',
    inputSchema: { type: 'object', properties: { ...OCF_INPUT, target: TARGET }, additionalProperties: false },
    async run(ctx, args) {
      const existing = args.target === 'this_company' ? (await load(ctx)).data : null;
      const { res } = convertOcf(args, existing);
      const p = previewOf(res.report, { company: res.draft.company });
      return { summary: previewText('Preview of the OCF import (nothing was saved)', p.counts, p.reconciliation), data: p };
    },
  },
  {
    name: 'stage_import_ocf', title: 'Stage an OCF import as a draft', annotations: DRAFT, draft: true,
    description: `Stages Open Cap Table Format data as a pending import for a person to review. ${NEVER} Needs a read and draft token and an owner or admin membership. Run preview_import_ocf first and tell the user what was skipped.`,
    inputSchema: { type: 'object', properties: { ...OCF_INPUT, target: TARGET }, required: ['target'], additionalProperties: false },
    async run(ctx, args) {
      needDraft(ctx);
      const existing = args.target === 'this_company' ? (await load(ctx)).data : null;
      const { files, res } = convertOcf(args, existing);
      if (!res.draft.classes.some(c => c.kind === 'common') && !(existing?.classes || []).some(c => c.kind === 'common')) throw new ToolError('These files have no common stock class, which the ledger needs. Nothing can be staged.');
      if (!res.draft.entries.length && !res.draft.stakeholders.length) throw new ToolError('There is nothing in these files that can be imported.');
      const p = previewOf(res.report);
      const rec = await stagePending(ctx.store, ctx.keys, ctx.who, ctx.companyId, { kind: 'ocf', target: args.target, payload: { kind: 'ocf', target: args.target, files }, counts: p.counts }, ctx.now);
      return { summary: `${PENDING_NOTE} ${previewText('Staged', p.counts, p.reconciliation)}`, data: { importId: rec.id, status: 'pending', target: args.target, changesAppliedToCapTable: false, message: PENDING_NOTE, ...p } };
    },
  },
  {
    name: 'stage_entries', title: 'Stage structured records as a draft', annotations: DRAFT, draft: true,
    description: `Stages records you hold in another shape (stakeholders, share classes, plans and ledger entries) as a pending import for a person to review. ${NEVER} Needs a read and draft token and an owner or admin membership. Input is validated strictly: unknown fields, wrong types, bad dates and dangling references are rejected with a list of problems, and nothing is saved. Ids you invent must be unique and are what entries use to refer to each other. Dates are YYYY-MM-DD; money in dollars; discount and rate as fractions (0.2 = 20%). Entry types and their fields are in the schema; "certId" refers to an earlier issue, exercise, settle or transfer entry, "grantId" to an earlier grant, "safeId" to an earlier safe. Records are reconciled like an OCF import: every entry must take effect, no class may exceed its authorized shares, and optional "expected" totals from the source system are compared with the derived cap table.`,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['entries'],
      properties: {
        target: { ...TARGET, description: 'this_company (default): records may refer to stakeholders, classes and plans already in this company, and are added to its ledger when accepted. new_company: a separate company is built from the payload alone.' },
        company: { type: 'object', description: 'new_company only: details of the new company.', additionalProperties: false, properties: { name: { type: 'string' }, state: { type: 'string' }, incorporated: DATE } },
        stakeholders: listSchemas.stakeholders, classes: listSchemas.classes, plans: listSchemas.plans,
        entries: { type: 'array', maxItems: 5000, description: 'Ledger entries; each is an object of one of the listed types.', items: { oneOf: entrySchemas() } },
        expected: { type: 'object', additionalProperties: false, description: 'Optional figures the source system reports, to be checked against the cap table derived from these records.', properties: { outstandingShares: { type: 'integer', minimum: 0 }, fullyDiluted: { type: 'integer', minimum: 0 }, byHolder: { type: 'array', items: { type: 'object', required: ['holderId', 'shares'], additionalProperties: false, properties: { holderId: { type: 'string' }, shares: { type: 'integer', minimum: 0 } } } } } },
      },
    },
    async run(ctx, args) {
      needDraft(ctx);
      const target = args.target || 'this_company';
      if (!['this_company', 'new_company'].includes(target)) throw new ToolError('"target" must be this_company or new_company.');
      const { target: _t, ...input } = args;
      const existing = target === 'this_company' ? (await load(ctx)).data : null;
      const v = validateStaged(input, existing);
      if (v.errors) throw new ToolError(`Nothing was saved. ${v.errors.length} problem(s):\n- ` + v.errors.slice(0, 40).join('\n- ') + (v.errors.length > 40 ? `\n- ... and ${v.errors.length - 40} more` : ''));
      const p = previewOf(v.report, { company: v.draft.company });
      const rec = await stagePending(ctx.store, ctx.keys, ctx.who, ctx.companyId, { kind: 'entries', target, payload: { kind: 'entries', target, input }, counts: p.counts }, ctx.now);
      return { summary: `${PENDING_NOTE} ${previewText('Staged', p.counts, p.reconciliation)}`, data: { importId: rec.id, status: 'pending', target, changesAppliedToCapTable: false, message: PENDING_NOTE, ...p } };
    },
  },
  {
    name: 'preview_formation_record', title: 'Preview a formation record import', annotations: READ,
    description: 'Read-only. Parses a company-formation service export (the "application" JSON: company, equity, founders with vesting, document list) and shows what would be proposed against this company: profile changes, authorized shares, officers and directors, founder issuances, vesting updates for issuances already on the ledger, and an option pool proposal. Date of birth, phone numbers and founder addresses are discarded and never shown. Changes nothing and saves nothing.',
    inputSchema: { type: 'object', properties: { record: { type: 'object', description: 'The formation record: { application: { ... } } or the application object itself.' } }, required: ['record'], additionalProperties: false },
    async run(ctx, args) { const p = await formationPreview(ctx, args); return { summary: p.summary + ' Nothing was saved.', data: p.data }; },
  },
  {
    name: 'stage_formation_record', title: 'Stage a formation record as a draft', annotations: DRAFT, draft: true,
    description: `Stages a company-formation service record (the "application" JSON, for example one you read from that service's own connector) as a pending import for a person to review. ${NEVER} Needs a read and draft token and an owner or admin membership. Date of birth, phone numbers and founder addresses are discarded when the record is read: do not try to pass them on. The reviewer then adds the formation documents (PDFs or a zip) in the app, where they are matched to the record and cross-checked. The record is proposals only: authorized shares, officers, directors, founder issuances with vesting, and an option pool that the person must confirm the board adopted.`,
    inputSchema: { type: 'object', properties: { record: { type: 'object', description: 'The formation record: { application: { ... } } or the application object itself.' } }, required: ['record'], additionalProperties: false },
    async run(ctx, args) {
      needDraft(ctx);
      const p = await formationPreview(ctx, args);
      const rec = await stagePending(ctx.store, ctx.keys, ctx.who, ctx.companyId, { kind: 'formation', target: 'this_company', payload: { kind: 'formation', record: p.record, docs: [] }, counts: p.counts }, ctx.now);
      return { summary: `${PENDING_NOTE} ${p.summary}`, data: { importId: rec.id, status: 'pending', target: 'this_company', changesAppliedToCapTable: false, message: PENDING_NOTE, ...p.data } };
    },
  },
];

async function formationPreview(ctx, args) {
  let parsed;
  try { parsed = parseFormationRecord(args.record); } catch (e) { if (e instanceof FormationError) throw new ToolError(e.message + (e.problems?.length ? '\n- ' + e.problems.slice(0, 20).join('\n- ') : '')); throw e; }
  let data; try { data = (await load(ctx)).data; } catch { data = blankData(); }
  const { record, warnings } = parsed;
  const proposal = proposeFormation(record, data, {});
  const counts = proposalCounts(proposal, record);
  const out = {
    record: recordSummary(record), counts, warnings: [...warnings, ...proposal.warnings],
    proposals: proposal.items.filter(i => i.op || i.same).map(i => ({ kind: i.kind, label: i.label, detail: i.detail, alreadyOnRecord: !!i.same, conflict: i.conflict || null, needsConfirmation: i.confirm || null, changesLedger: !!i.ledger })),
    vestingReconciliation: proposal.reconciliation, optionPool: { proposedShares: proposal.pool.shares, basis: proposal.pool.assumption, note: 'A proposal only. Confirm the board adopted it before keeping it.' },
    notImported: DROPPED_FIELDS,
  };
  return { record, counts, data: out, summary: `Formation record for ${record.company.legalName}: ${record.founders.length} founders, ${record.documents.length} listed documents, ${counts.items} proposed change(s), ${counts.vestingUpdates} vesting update(s) to existing issuances, ${counts.conflicts} conflict(s).` };
}

export const toolDefs = (who) => TOOLS.filter(t => !t.draft || who.canDraft).map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));
export { ENTRY_TYPES };

// ---------- argument validation (the JSON Schema subset the tools above use) ----------
export function validateArgs(schema, v, path = 'arguments', errs = []) {
  if (!schema || schema.oneOf || schema.anyOf) return errs;
  const t = schema.type;
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (t === 'object') {
    if (!isObj(v)) { errs.push(`${path} must be an object.`); return errs; }
    for (const k of schema.required || []) if (v[k] === undefined) errs.push(`${path}.${k} is required.`);
    for (const [k, x] of Object.entries(v)) {
      if (schema.properties?.[k]) validateArgs(schema.properties[k], x, `${path}.${k}`, errs);
      else if (schema.additionalProperties === false) errs.push(`${path}.${k} is not accepted (allowed: ${Object.keys(schema.properties || {}).join(', ') || 'none'}).`);
    }
  } else if (t === 'array') {
    if (!Array.isArray(v)) errs.push(`${path} must be a list.`);
    else { if (schema.minItems && v.length < schema.minItems) errs.push(`${path} needs at least ${schema.minItems} item(s).`); if (schema.maxItems && v.length > schema.maxItems) errs.push(`${path} has more than ${schema.maxItems} items.`); if (schema.items) v.forEach((x, i) => validateArgs(schema.items, x, `${path}[${i}]`, errs)); }
  } else if (t === 'string') {
    if (typeof v !== 'string') errs.push(`${path} must be a string.`);
    else { if (schema.enum && !schema.enum.includes(v)) errs.push(`${path} must be one of ${schema.enum.join(', ')}.`); if (schema.pattern && !new RegExp(schema.pattern).test(v)) errs.push(`${path} has the wrong format.`); }
  } else if (t === 'integer' || t === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v) || (t === 'integer' && !Number.isInteger(v))) errs.push(`${path} must be ${t === 'integer' ? 'a whole number' : 'a number'}.`);
    else { if (schema.minimum !== undefined && v < schema.minimum) errs.push(`${path} must be at least ${schema.minimum}.`); if (schema.maximum !== undefined && v > schema.maximum) errs.push(`${path} must be at most ${schema.maximum}.`); }
  } else if (t === 'boolean') { if (typeof v !== 'boolean') errs.push(`${path} must be true or false.`); }
  return errs;
}
