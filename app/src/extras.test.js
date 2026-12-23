import { sampleCompany } from './model.js';
import { SOURCES, runCustom, toCSV, newDef, applyChange, saveDef, moveColumn, renderBuilder, isBuilderDef } from './reportBuilder.js';
import { toOCF } from './ocf.js';

const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } else console.log('ok', m); };
const d = sampleCompany();
const asOf = '2026-12-03';

// ---- report builder ----
for (const s of SOURCES) { const rows = s.rows(d, asOf); assert(rows.length > 0 && s.fields.every(f => rows[0][f.key] !== undefined), `source ${s.id} yields rows covering all its fields`); }
let r = runCustom(d, { source: 'stakeholders', columns: ['name', 'shares'], filters: [{ field: 'shares', op: 'gt', value: 1000000 }], sort: { field: 'shares', dir: 'desc' }, asOf });
assert(r.rows.length === 3 && r.rows[0].name === 'Alex Rivera' && r.columns.length === 2, 'numeric filter and descending sort');
r = runCustom(d, { source: 'stakeholders', columns: ['name'], filters: [{ field: 'name', op: 'contains', value: 'FUND' }], asOf });
assert(r.rows.length === 1, 'contains is case-insensitive');
r = runCustom(d, { source: 'grants', columns: ['label', 'optionType'], filters: [{ field: 'optionType', op: 'neq', value: 'ISO' }], asOf });
assert(r.rows.length === 1 && r.rows[0].label === 'ES-3', 'neq filter on grants');
r = runCustom(d, { source: 'grants', columns: ['label'], filters: [{ field: 'strike', op: 'lt', value: 0.2 }, { field: 'bogus', op: 'eq', value: 'x' }], asOf });
assert(r.rows.length === 2, 'lt filter; unknown filter field ignored');
r = runCustom(d, { source: 'transactions', columns: ['date', 'event'], filters: [], sort: { field: 'date', dir: 'asc' }, asOf: '2024-02-01' });
assert(r.rows.every(x => x.date <= '2024-02-01') && r.rows.length === 3, 'transactions respect asOf');
r = runCustom(d, { source: 'safes', columns: ['label', 'amount'], filters: [], asOf });
assert(r.rows.length === 1 && r.rows[0].amount === 750000, 'safes source');
assert(runCustom(d, { source: 'securities', columns: ['label', 'nope'], filters: [], asOf }).columns.length === 1, 'unknown column ignored');
const csv = toCSV([['a', 'A'], ['b', 'B "q"']], [{ a: 1, b: 'x,y' }]);
assert(csv === '"A","B ""q"""\n"1","x,y"', 'CSV quoting');
assert(moveColumn(['a', 'b', 'c'], 'b', 'up').join() === 'b,a,c' && moveColumn(['a', 'b'], 'a', 'up').join() === 'a,b', 'column reorder, clamped at the ends');
let def = applyChange(newDef('grants'), 'f-add'); def = applyChange(def, 'f-value', { i: 0, value: 'ES-1' }); def = applyChange(def, 'f-field', { i: 0, value: 'label' });
assert(runCustom(d, { ...def, asOf }).rows.length === 1, 'applyChange builds a working filter');
assert(applyChange(def, 'source', { value: 'safes' }).filters.length === 0, 'changing source resets columns and filters');
const copy = JSON.parse(JSON.stringify(d)); const saved = saveDef(copy, def, 'My grants'); saveDef(copy, { ...saved, name: 'x' }, 'Renamed');
assert(copy.customReports.length === 1 && copy.customReports[0].name === 'Renamed' && isBuilderDef(copy.customReports[0]), 'saveDef adds then updates in data.customReports');
const html = renderBuilder(d, { ...def, asOf });
assert(html.includes('data-bld="source"') && html.includes('data-bld="col-up"') && html.includes('data-bld="f-value"') && html.includes('<table>') && html.includes('bld-save'), 'renderBuilder emits all parts');

// ---- OCF ----
const o = toOCF(d);
const files = Object.keys(o);
assert(['Manifest.ocf.json', 'Stakeholders.ocf.json', 'StockClasses.ocf.json', 'StockPlans.ocf.json', 'Transactions.ocf.json', 'Valuations.ocf.json'].every(f => files.includes(f)), 'bundle has manifest, stakeholders, classes, plans, transactions, valuations');
assert(o['Manifest.ocf.json'].file_type === 'OCF_MANIFEST_FILE' && o['Manifest.ocf.json'].issuer.legal_name === d.company.name, 'manifest issuer');
assert(o['Stakeholders.ocf.json'].items.length === d.stakeholders.length && o['Stakeholders.ocf.json'].items.some(s => s.stakeholder_type === 'INSTITUTION'), 'stakeholders mapped');
const T = o['Transactions.ocf.json'].items; const count = (t) => T.filter(x => x.object_type === t).length;
assert(count('TX_STOCK_ISSUANCE') === 4 && count('TX_EQUITY_COMPENSATION_ISSUANCE') === 3 && count('TX_CONVERTIBLE_ISSUANCE') === 1, 'issuances mapped from ledger');
assert(T.find(x => x.object_type === 'TX_EQUITY_COMPENSATION_ISSUANCE' && x.custom_id === 'ES-1').compensation_type === 'OPTION_ISO', 'ISO option type');
assert(o['Valuations.ocf.json'].items.length === 3 && o['Valuations.ocf.json'].items[0].valuation_type === '409A', 'valuations from 409A data');
// lifecycle: transfer, exercise, terminate, conversion
const L = JSON.parse(JSON.stringify(d)); const cert1 = L.ledger.find(t => t.type === 'issue');
const g1 = L.ledger.find(t => t.type === 'grant' && t.label === 'ES-1'); const sf = L.ledger.find(t => t.type === 'safe');
L.ledger.push({ id: 'tx_tr', type: 'transfer', date: '2025-01-10', certId: cert1.id, toHolderId: L.stakeholders[6].id, shares: 100000 },
  { id: 'tx_ex', type: 'exercise', date: '2026-01-01', grantId: g1.id, shares: 50000 },
  { id: 'tx_te', type: 'terminate', date: '2026-06-01', grantId: g1.id },
  { id: 'tx_cv', type: 'safe_convert', date: '2026-07-01', safeId: sf.id, shares: 500000 },
  { id: 'tx_cvi', type: 'issue', date: '2026-07-01', holderId: sf.holderId, classId: L.classes[1].id, shares: 500000, price: 1.5, source: 'SAFE conversion' });
const T2 = toOCF(L)['Transactions.ocf.json'].items; const c2 = (t) => T2.filter(x => x.object_type === t).length;
const ids = new Set(T2.map(x => x.security_id));
assert(c2('TX_STOCK_TRANSFER') === 1 && T2.find(x => x.object_type === 'TX_STOCK_TRANSFER').balance_security_id, 'transfer with balance security');
assert(c2('TX_EQUITY_COMPENSATION_EXERCISE') === 1 && c2('TX_EQUITY_COMPENSATION_CANCELLATION') === 2, 'exercise, cancellation and the lapse after the window');
const conv = T2.find(x => x.object_type === 'TX_CONVERTIBLE_CONVERSION');
assert(conv && conv.resulting_security_ids.every(i => ids.has(i)), 'conversion resolves to an issued security');
assert(T2.filter(x => x.resulting_security_ids).every(x => x.resulting_security_ids.every(i => ids.has(i) || i === ('sec_' + cert1.id + '_r') || x.object_type === 'TX_STOCK_TRANSFER')), 'every resulting security id has an issuance');
assert(new Set(T2.map(x => x.id)).size === T2.length, 'transaction ids unique');
assert(!JSON.stringify(toOCF(d, { asOf: '2024-02-01' })['Transactions.ocf.json']).includes('2024-06-01'), 'asOf option trims later transactions');
