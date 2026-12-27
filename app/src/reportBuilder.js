// Custom report builder (requirement 3.2): pick a source, columns, filters and a sort, preview, save.
// Pure functions plus HTML-string renderers; no DOM access, so it runs under node.
// Saved definitions live in data.customReports. Builder definitions carry a `source` field;
// the older "customised library report" entries ({id, base, name, opts}) have `base` instead,
// so use isBuilderDef() to tell them apart.
import { todayLocal, deriveState, capTable } from './model.js';
import { defuseFormula } from './csv.js';
import { effectiveLedger } from './corrections.js';
import { multiplyMoney } from './money.js';
import { personDetails } from './awardViews.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => todayLocal();

export const OPS = [['eq', 'is'], ['neq', 'is not'], ['gt', 'is greater than'], ['lt', 'is less than'], ['contains', 'contains']];
export const isBuilderDef = (c) => !!c && typeof c.source === 'string';

const nameOf = (data, id) => data.stakeholders.find(s => s.id === id)?.name || '';
const clsOf = (data, id) => data.classes.find(c => c.id === id)?.name || '';
const f = (key, label, type = 'text') => ({ key, label, type });

const TX_LABEL = { anti_dilution: 'Conversion price adjusted', cash_out: 'Vested units cashed out', performance: 'Performance result', offer: 'Award offer updated', approval: 'Grant approved', correction: 'Entry corrected', holder_merge: 'Stakeholders merged', vesting_amend: 'Vesting terms recorded', issue: 'Shares issued', transfer: 'Shares transferred', cancel_cert: 'Certificate cancelled', pool: 'Plan reserve increased', grant: 'Options granted', exercise: 'Options exercised', terminate: 'Service terminated', safe: 'SAFE recorded', safe_convert: 'SAFE converted', safe_amend: 'SAFE terms amended', repurchase: 'Shares repurchased' };

// Each source: { id, label, fields:[{key,label,type:'text'|'number'|'date'}], rows(data, asOf) -> [object] }
export const SOURCES = [
  {
    id: 'stakeholders', label: 'Stakeholders',
    fields: [f('name', 'Name'), f('type', 'Type'), f('relationship', 'Relationship'), f('title', 'Job title'), f('email', 'Email'), f('department', 'Department'), f('extra', 'Other details'), f('shares', 'Shares', 'number'), f('options', 'Options outstanding', 'number'), f('fd', 'Fully diluted', 'number'), f('pctFD', '% fully diluted', 'number'), f('cash', 'Amount invested', 'number')],
    rows(data, asOf) {
      const ct = capTable(data, deriveState(data, asOf));
      return data.stakeholders.map(s => { const r = ct.rows.find(x => x.holderId === s.id); return { department: '', extra: '', ...personDetails(s), name: s.name, type: s.type || '', relationship: s.relationship || '', title: s.title || '', email: s.email || '', shares: r?.shares || 0, options: r?.options || 0, fd: r?.fd || 0, pctFD: r?.pctFD || 0, cash: r?.cash || 0 }; });
    },
  },
  {
    id: 'securities', label: 'Certificates / securities',
    fields: [f('label', 'Certificate'), f('holder', 'Holder'), f('class', 'Class'), f('shares', 'Shares', 'number'), f('price', 'Price per share', 'number'), f('amount', 'Amount paid', 'number'), f('date', 'Issued', 'date'), f('source', 'Source'), f('status', 'Status')],
    rows(data, asOf) {
      const st = deriveState(data, asOf);
      return st.allCerts.map(c => ({ label: c.label, holder: nameOf(data, c.holderId), class: clsOf(data, c.classId), shares: c.shares, price: c.price, amount: multiplyMoney(c.shares, c.price), date: c.date, source: c.source || '', status: c.status }));
    },
  },
  {
    id: 'grants', label: 'Grants / awards',
    fields: [f('label', 'Grant'), f('holder', 'Holder'), f('optionType', 'Type'), f('offer', 'Offer status'), f('date', 'Grant date', 'date'), f('strike', 'Exercise price', 'number'), f('shares', 'Granted', 'number'), f('vested', 'Vested', 'number'), f('exercised', 'Exercised', 'number'), f('cancelled', 'Cancelled', 'number'), f('outstanding', 'Outstanding', 'number'), f('exercisable', 'Exercisable', 'number'), f('vestStart', 'Vesting start', 'date'), f('months', 'Vesting months', 'number'), f('cliffMonths', 'Cliff months', 'number'), f('pool', 'Plan'), f('status', 'Status')],
    rows(data, asOf) {
      const st = deriveState(data, asOf);
      return [...st.grants, ...st.phantoms].map(g => ({ offer: g.offerStatus || '', label: g.label, holder: nameOf(data, g.holderId), optionType: g.optionType || '', date: g.date, strike: g.strike, shares: g.shares, vested: g.vested, exercised: g.exercised, cancelled: g.cancelled, outstanding: g.outstanding, exercisable: g.exercisable, vestStart: g.vestStart, months: g.months || 0, cliffMonths: g.cliffMonths || 0, pool: data.pools.find(p => p.id === g.poolId)?.name || '', status: g.terminatedOn ? 'Service ended' : g.vested >= g.shares ? 'Fully vested' : 'Vesting' }));
    },
  },
  {
    id: 'transactions', label: 'Ledger transactions',
    fields: [f('date', 'Date', 'date'), f('event', 'Event'), f('holder', 'Stakeholder'), f('security', 'Security'), f('shares', 'Shares', 'number'), f('price', 'Price', 'number'), f('amount', 'Amount', 'number'), f('note', 'Note'), f('tags', 'Tags')],
    rows(data, asOf) {
      const st = deriveState(data, '9999-12-31');
      const cert = (id) => st.allCerts.find(c => c.id === id);
      return [...effectiveLedger(data)].filter(t => t.date <= asOf).sort((a, b) => (a.date || '').localeCompare(b.date || '')).map(t => {
        const c = t.certId ? cert(t.certId) : null; const g = t.grantId ? effectiveLedger(data).find(x => x.id === t.grantId) : null;
        const holderId = t.holderId || t.toHolderId || c?.holderId || g?.holderId;
        const security = t.classId ? clsOf(data, t.classId) : c ? c.label : g ? g.label : t.poolId ? (data.pools.find(p => p.id === t.poolId)?.name || '') : t.safeId ? (effectiveLedger(data).find(x => x.id === t.safeId)?.label || '') : t.label || '';
        return { date: t.date, event: TX_LABEL[t.type] || t.type, holder: holderId ? nameOf(data, holderId) : '', security, tags: (t.tags || []).join(', '), shares: t.shares || t.units || 0, price: t.price || t.strike || 0, amount: t.amount || (t.shares && t.price ? multiplyMoney(t.shares, t.price) : 0), note: t.note || t.source || '' };
      });
    },
  },
  {
    id: 'safes', label: 'SAFEs',
    fields: [f('label', 'SAFE'), f('holder', 'Holder'), f('date', 'Date', 'date'), f('amount', 'Amount', 'number'), f('cap', 'Valuation cap', 'number'), f('discount', 'Discount', 'number'), f('status', 'Status')],
    rows(data, asOf) {
      const st = deriveState(data, asOf);
      return st.safes.map(s => ({ label: s.label || '', holder: nameOf(data, s.holderId), date: s.date, amount: s.amount || 0, cap: s.cap || 0, discount: s.discount || 0, status: s.status }));
    },
  },
];

export const sourceById = (id) => SOURCES.find(s => s.id === id);

export function newDef(source = 'stakeholders') {
  const s = sourceById(source) || SOURCES[0];
  return { name: '', source: s.id, columns: s.fields.slice(0, 5).map(x => x.key), filters: [], sort: { field: '', dir: 'asc' }, asOf: today() };
}

function matches(row, flt, field) {
  const a = row[flt.field]; const raw = flt.value;
  if (flt.op === 'contains') return String(a ?? '').toLowerCase().includes(String(raw ?? '').toLowerCase());
  const numeric = field?.type === 'number';
  const x = numeric ? Number(a) : String(a ?? '').toLowerCase();
  const y = numeric ? Number(raw) : String(raw ?? '').toLowerCase();
  if (numeric && Number.isNaN(y)) return true; // an unfinished numeric filter doesn't hide everything
  switch (flt.op) { case 'eq': return x === y; case 'neq': return x !== y; case 'gt': return x > y; case 'lt': return x < y; default: return true; }
}

// Returns { columns:[[key,label]], rows:[object], total, source }. Unknown fields are ignored.
export function runCustom(data, def) {
  const src = sourceById(def.source) || SOURCES[0];
  const asOf = def.asOf || today();
  const byKey = Object.fromEntries(src.fields.map(x => [x.key, x]));
  let rows = src.rows(data, asOf);
  for (const flt of def.filters || []) { if (!byKey[flt.field] || flt.value === '' || flt.value == null) continue; rows = rows.filter(r => matches(r, flt, byKey[flt.field])); }
  const sf = def.sort?.field && byKey[def.sort.field];
  if (sf) {
    const dir = def.sort.dir === 'desc' ? -1 : 1;
    rows = [...rows].sort((a, b) => (sf.type === 'number' ? (a[sf.key] - b[sf.key]) : String(a[sf.key] ?? '').localeCompare(String(b[sf.key] ?? ''))) * dir);
  }
  const columns = (def.columns || []).filter(k => byKey[k]).map(k => [k, byKey[k].label]);
  return { columns, rows, total: rows.length, source: src };
}

const csvCell = (v) => `"${defuseFormula(v).replace(/"/g, '""')}"`;
// columns: [[key,label]] (as returned by runCustom); rows: [object]
export function toCSV(columns, rows) {
  return [columns.map(c => csvCell(c[1])), ...rows.map(r => columns.map(([k]) => csvCell(r[k])))].map(l => l.join(',')).join('\n');
}

// Column order helper for the Up/Down buttons (pure; returns a new array).
export function moveColumn(columns, key, dir) {
  const i = columns.indexOf(key); const j = i + (dir === 'up' ? -1 : 1);
  if (i < 0 || j < 0 || j >= columns.length) return [...columns];
  const out = [...columns]; [out[i], out[j]] = [out[j], out[i]]; return out;
}

// ---- HTML renderers. They emit data-bld attributes only; main.js decides how to react. ----
export function sourcePicker(def) {
  return `<label>Data source<select data-bld="source">${SOURCES.map(s => `<option value="${esc(s.id)}" ${s.id === def.source ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>
  <label>As of<input type="date" data-bld="asOf" value="${esc(def.asOf || today())}"></label>`;
}
export function columnChecklist(def) {
  const src = sourceById(def.source) || SOURCES[0];
  const chosen = def.columns || [];
  const ordered = [...chosen.filter(k => src.fields.some(x => x.key === k)), ...src.fields.map(x => x.key).filter(k => !chosen.includes(k))];
  return `<ul class="steps bld-cols">${ordered.map(k => {
    const fld = src.fields.find(x => x.key === k); const on = chosen.includes(k); const i = chosen.indexOf(k);
    return `<li><label class="check"><input type="checkbox" data-bld="col" data-key="${esc(k)}" ${on ? 'checked' : ''}> ${esc(fld.label)}</label>${on ? `<span class="row"><button type="button" class="btn ghost small" data-bld="col-up" data-key="${esc(k)}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(fld.label)} up">Up</button><button type="button" class="btn ghost small" data-bld="col-down" data-key="${esc(k)}" ${i === chosen.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(fld.label)} down">Down</button></span>` : ''}</li>`;
  }).join('')}</ul>`;
}
export function filterRows(def) {
  const src = sourceById(def.source) || SOURCES[0];
  const rows = (def.filters || []).map((fl, i) => `<div class="row" data-filter="${i}">
    <select data-bld="f-field" data-i="${i}" aria-label="Filter field">${src.fields.map(x => `<option value="${x.key}" ${x.key === fl.field ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
    <select data-bld="f-op" data-i="${i}" aria-label="Filter operator">${OPS.map(([v, l]) => `<option value="${v}" ${v === fl.op ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input data-bld="f-value" data-i="${i}" value="${esc(fl.value)}" aria-label="Filter value">
    <button type="button" class="btn ghost small" data-bld="f-del" data-i="${i}">Remove</button></div>`).join('');
  const sort = def.sort || {};
  return `${rows}<button type="button" class="btn small" data-bld="f-add">Add filter</button>
  <div class="row"><label>Sort by<select data-bld="sort-field"><option value="">(none)</option>${src.fields.map(x => `<option value="${x.key}" ${x.key === sort.field ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
  <label>Order<select data-bld="sort-dir"><option value="asc" ${sort.dir !== 'desc' ? 'selected' : ''}>Ascending</option><option value="desc" ${sort.dir === 'desc' ? 'selected' : ''}>Descending</option></select></label></div>`;
}
// fmt(key, value) optionally returns display HTML for a cell (main.js has fmtCell); default is escaped text.
export function previewTable(data, def, fmt) {
  const r = runCustom(data, def);
  if (!r.columns.length) return '<p class="muted">Pick at least one column.</p>';
  const cell = (k, v) => fmt ? fmt(k, v) : esc(v);
  return `<h2>${esc(r.total)} row${r.total === 1 ? '' : 's'}${r.total > 50 ? ' (first 50 shown)' : ''}</h2>${r.rows.length ? `<table><thead><tr>${r.columns.map(([, l]) => `<th>${esc(l)}</th>`).join('')}</tr></thead><tbody>${r.rows.slice(0, 50).map(row => `<tr>${r.columns.map(([k]) => `<td class="${typeof row[k] === 'number' ? 'r' : ''}">${cell(k, row[k])}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<p class="muted">No rows match these filters.</p>'}`;
}
export function saveForm(def) {
  return `<form class="row" data-form="bld-save"><input name="name" required placeholder="Name for your report" aria-label="Report name" value="${esc(def.name || '')}"><button class="btn primary small">${def.id ? 'Save changes' : 'Save report'}</button></form>`;
}
export function renderBuilder(data, def, fmt) {
  return `<section class="card"><div class="grid-form">${sourcePicker(def)}</div></section>
  <section class="card"><h2>Columns</h2>${columnChecklist(def)}</section>
  <section class="card"><h2>Filters and sort</h2>${filterRows(def)}</section>
  <section class="card">${saveForm(def)}<button type="button" class="btn small" data-bld="csv">Download (CSV)</button> <button type="button" class="btn small" data-bld="xlsx">Download (Excel)</button></section>
  <section class="card scroll">${previewTable(data, def, fmt)}</section>`;
}

// ---- Pure state transitions for change handlers (return a new def). ----
// kind is the data-bld value; p = { value } | { key, checked } | { i, value }.
export function applyChange(def, kind, p = {}) {
  const d = { ...def, columns: [...(def.columns || [])], filters: (def.filters || []).map(x => ({ ...x })), sort: { ...(def.sort || {}) } };
  switch (kind) {
    case 'source': return { ...newDef(p.value), name: d.name, id: d.id, asOf: d.asOf };
    case 'asOf': d.asOf = p.value; break;
    case 'col': d.columns = p.checked ? [...d.columns, p.key] : d.columns.filter(k => k !== p.key); break;
    case 'col-up': d.columns = moveColumn(d.columns, p.key, 'up'); break;
    case 'col-down': d.columns = moveColumn(d.columns, p.key, 'down'); break;
    case 'f-add': d.filters.push({ field: (sourceById(d.source) || SOURCES[0]).fields[0].key, op: 'eq', value: '' }); break;
    case 'f-del': d.filters.splice(p.i, 1); break;
    case 'f-field': if (d.filters[p.i]) d.filters[p.i].field = p.value; break;
    case 'f-op': if (d.filters[p.i]) d.filters[p.i].op = p.value; break;
    case 'f-value': if (d.filters[p.i]) d.filters[p.i].value = p.value; break;
    case 'sort-field': d.sort.field = p.value; break;
    case 'sort-dir': d.sort.dir = p.value; break;
  }
  return d;
}

// Save into data.customReports (mutates data; caller then persists). Returns the saved definition.
export function saveDef(data, def, name) {
  const clean = { id: def.id || 'rep_' + Math.random().toString(36).slice(2, 10), name: (name || def.name || 'Untitled report').trim(), source: def.source, columns: [...def.columns], filters: def.filters.map(x => ({ ...x })), sort: { ...def.sort }, asOf: def.asOf };
  const list = data.customReports || (data.customReports = []);
  const i = list.findIndex(x => x.id === clean.id);
  if (i >= 0) list[i] = clean; else list.push(clean);
  return clean;
}
