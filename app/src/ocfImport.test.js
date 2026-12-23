// Tests for the Open Cap Table Format importer. Fixtures are small hand-written OCF files with the expected
// numbers worked out by hand in the comments. run-tests.js runs this file in four time zones.
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { sampleCompany, deriveState, capTable } from './model.js';
import { toOCF } from './ocf.js';
import { parseOCF, parseOCFInput, readZip, ocfToLedger, draftData, normDate, OCFImportError } from './ocfImport.js';

const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } else console.log('ok', m); };
const throwsOCF = async (fn, re, m) => { try { await fn(); assert(false, m + ' (did not throw)'); } catch (e) { assert(e instanceof OCFImportError && re.test(e.message), `${m}: "${e.message}"`); } };

// ---------- fixture builders ----------
const num = (n) => String(n);
const usd = (n) => ({ amount: String(n), currency: 'USD' });
const wrap = (file_type, items) => ({ file_type, items });
const stakeholders = [['A', 'Alice Adams', 'INDIVIDUAL', 'FOUNDER'], ['B', 'Bay Capital', 'INSTITUTION', 'INVESTOR'], ['C', 'Carol Chen', 'INDIVIDUAL', 'EMPLOYEE']].map(([id, n, t, r]) => ({ object_type: 'STAKEHOLDER', id, name: { legal_name: n }, stakeholder_type: t, current_relationship: r }));
const classes = [
  { object_type: 'STOCK_CLASS', id: 'com', name: 'Common', class_type: 'COMMON', default_id_prefix: 'CS', initial_shares_authorized: '10000000', votes_per_share: '1', seniority: '2' },
  { object_type: 'STOCK_CLASS', id: 'pre', name: 'Series A Preferred', class_type: 'PREFERRED', default_id_prefix: 'PA', initial_shares_authorized: '2000000', votes_per_share: '1', seniority: '1', price_per_share: usd('1.00'), liquidation_preference_multiple: '1', conversion_rights: [{ type: 'STOCK_CLASS_CONVERSION_RIGHT', conversion_mechanism: { type: 'RATIO_CONVERSION', ratio: { numerator: '1', denominator: '1' } } }] },
];
const plan = { object_type: 'STOCK_PLAN', id: 'plan', plan_name: '2024 Plan', board_approval_date: '2024-01-02', initial_shares_reserved: '1000000', stock_class_ids: ['com'] };
const vt48 = { object_type: 'VESTING_TERMS', id: 'vt48', name: '48/12', description: 'x', allocation_type: 'CUMULATIVE_ROUNDING', vesting_conditions: [
  { id: 'start', trigger: { type: 'VESTING_START_DATE' }, next_condition_ids: ['cliff'] },
  { id: 'cliff', portion: { numerator: '12', denominator: '48' }, trigger: { type: 'VESTING_SCHEDULE_RELATIVE', period: { type: 'MONTHS', length: 12, occurrences: 1 }, relative_to_condition_id: 'start' }, next_condition_ids: ['monthly'] },
  { id: 'monthly', portion: { numerator: '1', denominator: '48', remainder: true }, trigger: { type: 'VESTING_SCHEDULE_RELATIVE', period: { type: 'MONTHS', length: 1, occurrences: 36 }, relative_to_condition_id: 'cliff' }, next_condition_ids: [] },
] };
const fx = (tx, extra = {}) => ({
  'Manifest.ocf.json': { file_type: 'OCF_MANIFEST_FILE', ocf_version: '1.2.0', issuer: { id: 'iss', legal_name: 'Acme, Inc.', formation_date: '2024-01-01', country_of_formation: 'US', country_subdivision_of_formation: 'US-DE' }, ...extra.manifest },
  'Stakeholders.ocf.json': wrap('OCF_STAKEHOLDERS_FILE', stakeholders),
  'StockClasses.ocf.json': wrap('OCF_STOCK_CLASSES_FILE', classes),
  'StockPlans.ocf.json': wrap('OCF_STOCK_PLANS_FILE', [plan]),
  'VestingTerms.ocf.json': wrap('OCF_VESTING_TERMS_FILE', [vt48]),
  'Transactions.ocf.json': wrap('OCF_TRANSACTIONS_FILE', tx),
  ...(extra.files || {}),
});
const stockIss = (id, sec, who, cls, qty, px, date, more = {}) => ({ object_type: 'TX_STOCK_ISSUANCE', id, date, security_id: sec, custom_id: sec, stakeholder_id: who, stock_class_id: cls, share_price: usd(px), quantity: num(qty), security_law_exemptions: [], stock_legend_ids: [], ...more });
const run = (tx, extra) => ocfToLedger(fx(tx, extra));
const dataOf = (r) => draftData(r.draft);
const st = (r, asOf) => { const d = dataOf(r); return { d, s: deriveState(d, asOf || r.report.asOf), }; };
const held = (r, holder, cls, asOf) => st(r, asOf).s.certs.filter(c => c.holderId === holder && c.classId === cls).reduce((a, c) => a + c.shares, 0);
const optsOf = (r, holder, asOf) => st(r, asOf).s.grants.filter(g => g.holderId === holder).reduce((a, g) => a + g.outstanding, 0);

// ---------- 1. priced issuance ----------
// A gets 5,000,000 common at $0.0001; B buys 1,000,000 Series A at $1.00. Reserve 1,000,000 unused.
// Fully diluted = 5,000,000 + 1,000,000 + 1,000,000 = 7,000,000.
{
  const r = run([stockIss('t1', 's1', 'A', 'com', 5000000, '0.0001', '2024-01-05'), stockIss('t2', 's2', 'B', 'pre', 1000000, '1.00', '2024-03-01')]);
  assert(r.draft.stakeholders.length === 3 && r.draft.classes.length === 2 && r.draft.plans.length === 1, 'priced issuance: stakeholders, classes and plan converted');
  assert(r.draft.company.name === 'Acme, Inc.' && r.draft.company.state === 'Delaware' && r.draft.company.incorporated === '2024-01-01', 'company from the manifest issuer');
  assert(held(r, 'A', 'com') === 5000000 && held(r, 'B', 'pre') === 1000000, 'priced issuance: holdings');
  const ct = capTable(dataOf(r), st(r).s);
  assert(ct.fullyDiluted === 7000000 && ct.outstanding === 6000000 && ct.poolAvailable === 1000000, 'priced issuance: fully diluted 7,000,000');
  const iss = r.draft.entries.find(e => e.type === 'issue' && e.classId === 'pre');
  assert(iss.price === 1 && iss.shares === 1000000 && iss.date === '2024-03-01', 'priced issuance: entry price, shares, date');
  assert(r.draft.entries.every(e => e.origin && e.origin.format === 'ocf' && e.origin.id && e.origin.object_type), 'every entry carries its OCF origin');
  assert(iss.origin.id === 't2' && iss.origin.object_type === 'TX_STOCK_ISSUANCE', 'origin names the OCF transaction');
  const pref = r.draft.classes.find(c => c.id === 'pre');
  assert(pref.kind === 'preferred' && pref.issuePrice === 1 && pref.liqPref === 1 && pref.authorized === 2000000 && pref.conversionRatio === 1, 'preferred class terms');
  assert(r.report.reconciliation.ok && r.report.reconciliation.totals.fullyDiluted === 7000000 && r.report.reconciliation.totals.expectedFullyDiluted === 7000000, 'priced issuance reconciles');
  assert(r.report.skipped.length === 0 && r.report.mapped === 3 + 2 + 1 + 1 + 2, `all ${r.report.mapped} objects mapped, none skipped`);
}

// ---------- 2. option grant and exercise ----------
// 48,000 ISO options to C on 2024-01-15 (48 months, 12-month cliff, monthly). On 2025-02-15, 13 months have
// passed: 48,000 x 13/48 = 13,000 vested. C exercises 10,000: 10,000 shares, 38,000 options left, reserve 952,000.
{
  const grant = { object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE', id: 'g1', date: '2024-01-15', security_id: 'sg1', custom_id: 'ES-1', stakeholder_id: 'C', compensation_type: 'OPTION_ISO', stock_plan_id: 'plan', stock_class_id: 'com', quantity: '48000', exercise_price: usd('0.10'), vesting_terms_id: 'vt48', expiration_date: null, termination_exercise_windows: [], security_law_exemptions: [] };
  const start = { object_type: 'TX_VESTING_START', id: 'vs1', date: '2024-01-15', security_id: 'sg1', vesting_condition_id: 'start' };
  const ex = { object_type: 'TX_EQUITY_COMPENSATION_EXERCISE', id: 'x1', date: '2025-02-15', security_id: 'sg1', quantity: '10000', resulting_security_ids: ['sx1'] };
  const res = stockIss('x1i', 'sx1', 'C', 'com', 10000, '0.10', '2025-02-15');
  const r = run([stockIss('t1', 's1', 'A', 'com', 5000000, '0.0001', '2024-01-05'), grant, start, ex, res]);
  const g = r.draft.entries.find(e => e.type === 'grant');
  assert(g.shares === 48000 && g.strike === 0.1 && g.months === 48 && g.cliffMonths === 12 && g.every === 1 && g.vestStart === '2024-01-15' && g.optionType === 'ISO' && g.label === 'ES-1', 'grant: terms and vesting read from the vesting terms');
  assert(held(r, 'C', 'com') === 10000 && optsOf(r, 'C') === 38000, 'exercise: 10,000 shares and 38,000 options left');
  const s = st(r).s;
  assert(s.pools[0].available === 952000, 'exercise: plan reserve 952,000 unused');
  assert(capTable(dataOf(r), s).fullyDiluted === 6000000, 'exercise: fully diluted stays 6,000,000');
  assert(r.draft.entries.filter(e => e.type === 'issue').length === 1, 'the exercise result issuance is not imported as a second issue entry');
  assert(r.report.reconciliation.ok, 'grant and exercise reconcile');
  assert(r.report.skipped.length === 0, 'grant and exercise: nothing skipped');
  // exercising more than has vested must be flagged by the reconciliation (13,000 vested, 20,000 exercised)
  const bad = run([grant, start, { ...ex, quantity: '20000' }, stockIss('x1i', 'sx1', 'C', 'com', 20000, '0.10', '2025-02-15')]);
  assert(!bad.report.reconciliation.ok && bad.report.reconciliation.mismatchedHolders.some(h => h.holder === 'C'), 'over-exercise is flagged for the holder');
}

// ---------- 3. transfer ----------
// A holds 1,000. On 2024-06-01 A transfers 400 to B: A keeps 600 (balance), B holds 400.
{
  const tr = { object_type: 'TX_STOCK_TRANSFER', id: 'tr1', date: '2024-06-01', security_id: 's1', quantity: '400', resulting_security_ids: ['s1t'], balance_security_id: 's1b' };
  const r = run([stockIss('t1', 's1', 'A', 'com', 1000, '0.01', '2024-01-05'), tr, stockIss('tr1i', 's1t', 'B', 'com', 400, '0.01', '2024-06-01'), stockIss('tr1b', 's1b', 'A', 'com', 600, '0.01', '2024-06-01')]);
  assert(held(r, 'A', 'com') === 600 && held(r, 'B', 'com') === 400, 'transfer: A 600, B 400');
  const t = r.draft.entries.find(e => e.type === 'transfer');
  assert(t && t.shares === 400 && t.toHolderId === 'B' && t.certId === r.draft.entries.find(e => e.type === 'issue').id, 'transfer entry points at the source certificate and the transferee');
  assert(r.draft.entries.filter(e => e.type === 'issue').length === 1, 'transfer: result and balance issuances are not separate issue entries');
  assert(r.report.reconciliation.ok && r.report.skipped.length === 0, 'transfer reconciles and nothing is skipped');
  // a transfer whose transferee cannot be identified is skipped, and the reconciliation shows the gap
  const lone = run([stockIss('t1', 's1', 'A', 'com', 1000, '0.01', '2024-01-05'), { ...tr, resulting_security_ids: ['nobody'], balance_security_id: undefined }]);
  assert(lone.report.skipped.some(s => s.id === 'tr1' && /transferee/.test(s.reason)), 'transfer without a transferee is skipped with a reason');
  assert(!lone.report.reconciliation.ok && lone.report.reconciliation.mismatchedHolders.some(h => h.holder === 'A'), 'and A is flagged: OCF says 600 left, the draft still has 1,000');
}

// ---------- 4. cancellation ----------
// A's 1,000-share certificate is cancelled in full: A holds nothing. A partial cancellation cannot be expressed.
{
  const c = { object_type: 'TX_STOCK_CANCELLATION', id: 'c1', date: '2024-09-30', security_id: 's1', quantity: '1000', reason_text: 'Returned to treasury' };
  const r = run([stockIss('t1', 's1', 'A', 'com', 1000, '0.01', '2024-01-05'), c]);
  assert(held(r, 'A', 'com') === 0 && r.draft.entries.some(e => e.type === 'cancel_cert' && e.date === '2024-09-30'), 'cancellation: A holds nothing');
  assert(r.report.reconciliation.ok, 'cancellation reconciles');
  const p = run([stockIss('t1', 's1', 'A', 'com', 1000, '0.01', '2024-01-05'), { ...c, quantity: '300' }]);
  assert(p.report.skipped.some(s => s.id === 'c1' && /partial/.test(s.reason)), 'partial cancellation is skipped with a reason');
  assert(!p.report.reconciliation.ok, 'and the reconciliation shows 700 expected against 1,000');
  const row = p.report.reconciliation.rows.find(x => x.kind === 'shares' && x.holder === 'A');
  assert(row.expected === 700 && row.derived === 1000 && row.diff === 300, 'mismatch row carries expected, derived and the difference');
  // an option cancellation becomes a forfeit and returns units to the plan
  const grant = { object_type: 'TX_PLAN_SECURITY_ISSUANCE', id: 'g1', date: '2024-01-15', security_id: 'sg1', custom_id: 'ES-1', stakeholder_id: 'C', compensation_type: 'OPTION_NSO', stock_plan_id: 'plan', quantity: '1000', exercise_price: usd('1'), vesting_terms_id: 'vt48', security_law_exemptions: [], termination_exercise_windows: [] };
  const oc = run([grant, { object_type: 'TX_PLAN_SECURITY_CANCELLATION', id: 'oc1', date: '2024-06-01', security_id: 'sg1', quantity: '400', reason_text: 'Left the company' }]);
  assert(optsOf(oc, 'C') === 600 && st(oc).s.pools[0].available === 1000000 - 1000 + 400 && oc.draft.entries.find(e => e.type === 'grant').optionType === 'NSO', 'option cancellation: 600 left, 400 back in the plan');
}

// ---------- 5. SAFE ----------
// B invests $500,000 on a SAFE (cap $10M, 20% discount); it is not shares, so it adds no fully diluted shares.
// Then it converts into 250,000 Series A shares at $2.00.
{
  const safe = { object_type: 'TX_CONVERTIBLE_ISSUANCE', id: 'sf1', date: '2024-04-01', security_id: 'ssafe', custom_id: 'SAFE-1', stakeholder_id: 'B', convertible_type: 'SAFE', investment_amount: usd('500000'), seniority: 1, security_law_exemptions: [], conversion_triggers: [{ type: 'AUTOMATIC_ON_CONDITION', trigger_id: 'trg', conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', conversion_mechanism: { type: 'SAFE_CONVERSION', conversion_mfn: false, conversion_valuation_cap: usd('10000000'), conversion_discount: '0.2' } } }] };
  const r = run([stockIss('t1', 's1', 'A', 'com', 5000000, '0.0001', '2024-01-05'), safe]);
  const e = r.draft.entries.find(x => x.type === 'safe');
  assert(e.amount === 500000 && e.cap === 10000000 && e.discount === 0.2 && e.kind === 'safe' && e.holderId === 'B' && e.label === 'SAFE-1' && e.mfn === false, 'SAFE: amount, cap, discount');
  const s = st(r).s;
  assert(s.safes.length === 1 && s.safes[0].status === 'outstanding' && capTable(dataOf(r), s).fullyDiluted === 6000000, 'SAFE adds no shares: fully diluted 6,000,000');
  assert(r.report.reconciliation.ok && r.report.reconciliation.rows.some(x => x.kind === 'safe' && x.expected === 500000 && x.derived === 500000), 'SAFE money reconciles');
  const conv = { object_type: 'TX_CONVERTIBLE_CONVERSION', id: 'cv1', date: '2024-08-01', security_id: 'ssafe', reason_text: 'Series A', trigger_id: 'trg', resulting_security_ids: ['sconv'] };
  const r2 = run([safe, conv, stockIss('cv1i', 'sconv', 'B', 'pre', 250000, '2.00', '2024-08-01')]);
  assert(r2.draft.entries.some(x => x.type === 'safe_convert' && x.shares === 250000) && r2.draft.entries.find(x => x.type === 'issue').source === 'SAFE conversion', 'SAFE conversion: entry and result issue');
  assert(r2.draft.entries.find(x => x.type === 'issue').safeId === r2.draft.entries.find(x => x.type === 'safe').id, 'SAFE conversion: the issue names its SAFE');
  assert(st(r2).s.safes[0].status === 'converted' && held(r2, 'B', 'pre') === 250000 && r2.report.reconciliation.ok, 'SAFE converted: B holds 250,000 Series A');
  const other = run([{ ...safe, conversion_triggers: [{ type: 'ELECTIVE_AT_WILL', trigger_id: 't', conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', conversion_mechanism: { type: 'FIXED_AMOUNT_CONVERSION', converts_to_quantity: '100' } } }] }]);
  assert(other.report.skipped.length === 1 && /mechanism/.test(other.report.skipped[0].reason), 'a convertible with an unmodelled mechanism is skipped');
}

// ---------- 6. split ----------
// A holds 1,000 common; a 2-for-1 split makes it 2,000. The ledger has no split entry, so it is skipped, never
// guessed, and the reconciliation shows A at 2,000 expected against 1,000 in the draft.
{
  const split = { object_type: 'TX_STOCK_CLASS_SPLIT', id: 'sp1', date: '2024-12-01', stock_class_id: 'com', split_ratio: { numerator: '2', denominator: '1' } };
  const r = run([stockIss('t1', 's1', 'A', 'com', 1000, '0.01', '2024-01-05'), split]);
  assert(r.report.skipped.length === 1 && r.report.skipped[0].id === 'sp1' && r.report.skipped[0].object_type === 'TX_STOCK_CLASS_SPLIT' && /split/.test(r.report.skipped[0].reason), 'split is skipped with a reason');
  const row = r.report.reconciliation.rows.find(x => x.kind === 'shares' && x.holder === 'A');
  assert(row.expected === 2000 && row.derived === 1000 && !row.ok && !r.report.reconciliation.ok, 'split: mismatch for A (2,000 expected, 1,000 derived)');
  assert(r.report.reconciliation.mismatchedHolders.length === 1 && r.report.reconciliation.mismatchedHolders[0].name === 'Alice Adams', 'the mismatched holder is named');
  const fd = r.report.reconciliation.rows.find(x => x.kind === 'total');
  assert(fd.expected === 1002000 && fd.derived === 1001000, 'fully diluted: 1,002,000 expected (1,000,000 reserve + 2,000 shares) against 1,001,000 derived');
  // authorized-share adjustments are mapped onto the class
  const adj = { object_type: 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT', id: 'ad1', date: '2024-11-01', stock_class_id: 'com', new_shares_authorized: '20000000' };
  const r2 = run([adj]);
  assert(r2.draft.classes.find(c => c.id === 'com').authorized === 20000000 && r2.report.skipped.length === 0, 'authorized adjustment sets the class authorized shares');
  // a pool adjustment becomes an increment on the plan
  const pa = { object_type: 'TX_STOCK_PLAN_POOL_ADJUSTMENT', id: 'pa1', date: '2025-01-01', stock_plan_id: 'plan', shares_reserved: '1500000' };
  const r3 = run([pa]);
  assert(st(r3).s.pools[0].reservedTotal === 1500000 && r3.report.reconciliation.ok, 'pool adjustment: reserve 1,000,000 -> 1,500,000');
}

// ---------- retraction, vesting, restricted stock, repurchase ----------
{
  const r = run([stockIss('t1', 's1', 'A', 'com', 1000, '0.01', '2024-01-05'), { object_type: 'TX_STOCK_RETRACTION', id: 'rt1', date: '2024-01-06', security_id: 's1', reason_text: 'Issued in error' }]);
  assert(r.draft.entries.filter(e => e.type === 'issue').length === 0 && r.report.skipped.some(s => s.id === 't1' && /retracted/.test(s.reason)) && r.report.reconciliation.ok, 'retraction: the issuance is not imported and the reconciliation agrees');
  // restricted stock with vesting terms and a repurchase of the unvested part
  const rs = stockIss('t1', 's1', 'A', 'com', 4800, '0.01', '2024-01-01', { vesting_terms_id: 'vt48', issuance_type: 'RSA' });
  const vs = { object_type: 'TX_VESTING_START', id: 'vs', date: '2024-01-01', security_id: 's1', vesting_condition_id: 'start' };
  const rp = { object_type: 'TX_STOCK_REPURCHASE', id: 'rp1', date: '2025-01-01', security_id: 's1', quantity: '3600', price: usd('0.01') };
  const r2 = run([rs, vs, rp]);
  const e = r2.draft.entries.find(x => x.type === 'issue');
  assert(e.restricted && e.restricted.months === 48 && e.restricted.cliffMonths === 12 && e.restricted.vestStart === '2024-01-01', 'issuance with vesting terms becomes restricted stock');
  assert(r2.draft.entries.some(x => x.type === 'repurchase' && x.shares === 3600) && held(r2, 'A', 'com') === 1200 && r2.report.reconciliation.ok, 'repurchase of the 3,600 unvested shares leaves 1,200 vested');
  const r3 = run([stockIss('t1', 's1', 'A', 'com', 100, '0.01', '2024-01-01'), { ...rp, quantity: '50' }]);
  assert(r3.report.skipped.some(s => s.id === 'rp1' && /vesting/.test(s.reason)), 'repurchase of stock without vesting is skipped');
  // vesting terms that are not a plain schedule
  const weird = { ...vt48, id: 'vtw', vesting_conditions: [{ id: 'start', trigger: { type: 'VESTING_START_DATE' }, next_condition_ids: ['ev'] }, { id: 'ev', trigger: { type: 'VESTING_EVENT' }, next_condition_ids: [] }] };
  const g = { object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE', id: 'g1', date: '2024-01-15', security_id: 'sg1', stakeholder_id: 'C', compensation_type: 'OPTION_ISO', quantity: '10', vesting_terms_id: 'vtw', security_law_exemptions: [], termination_exercise_windows: [] };
  const r4 = ocfToLedger(fx([g], { files: { 'VestingTerms.ocf.json': wrap('OCF_VESTING_TERMS_FILE', [weird]) } }));
  assert(r4.report.skipped.some(s => s.id === 'g1' && /vesting/.test(s.reason)), 'grant with event-based vesting is skipped, not guessed');
}

// ---------- unknown object types ----------
{
  const items = [{ object_type: 'TX_WIDGET_FROBNICATE', id: 'w1', date: '2024-01-01' }, { object_type: 'TX_STOCK_ACCEPTANCE', id: 'ac1', date: '2024-01-02', security_id: 'nope' }, stockIss('t1', 's1', 'A', 'com', 10, '1', '2024-01-05'), { object_type: 'TX_STOCK_CONVERSION', id: 'cv', date: '2024-02-01', security_id: 's1', quantity_converted: '10', resulting_security_ids: ['sx'] }];
  const files = fx(items, { files: { 'Extra.ocf.json': wrap('OCF_STOCK_LEGEND_TEMPLATES_FILE', [{ object_type: 'STOCK_LEGEND_TEMPLATE', id: 'lg1', name: 'x', text: 'y' }, { object_type: 'MYSTERY', id: 'm1' }]) } });
  const r = ocfToLedger(files);
  const ids = r.report.skipped.map(s => s.id);
  assert(['w1', 'ac1', 'lg1', 'm1', 'cv'].every(i => ids.includes(i)), 'unknown and unmodelled object types are skipped: ' + ids.join(','));
  assert(r.report.skipped.every(s => s.object_type && s.reason), 'every skipped item has an object_type and a reason');
  assert(r.report.skipped.find(s => s.id === 'w1').reason === 'transaction type is not supported', 'unsupported transaction reason');
  assert(held(r, 'A', 'com') === 10, 'known items still import alongside unknown ones');
}

// ---------- a combined package, as another open-source producer writes it ----------
// One JSON: { ocfVersion, issuer, stakeholders, stockClasses, transactions }; numbers as JSON numbers, SAFE terms on the
// trigger, and a stock issuance without a stock_class_id (cannot be placed, so it is skipped, never guessed).
{
  const pkg = { ocfVersion: '1.0.0', generatedAt: '2025-01-01T00:00:00.000Z', issuer: { id: 'co', object_type: 'ISSUER', legal_name: 'Pkg Co', formation_date: '2023-05-05', country_of_formation: 'US', state_of_formation: 'Delaware' },
    stakeholders: [{ id: 'h1', object_type: 'STAKEHOLDER', stakeholder_type: 'INDIVIDUAL', name: { legal_name: 'Una One' }, contact_info: { email: 'una@example.com' } }, { id: 'h2', object_type: 'STAKEHOLDER', stakeholder_type: 'INSTITUTION', name: { legal_name: 'Fund Two' } }],
    stockClasses: [{ id: 'k1', object_type: 'STOCK_CLASS', name: 'Common', class_type: 'COMMON', default_id_prefix: 'CS', shares_authorized: 1000, initial_shares_authorized: 1000, votes_per_share: 1, seniority: 0 }],
    transactions: [{ id: 'i1', object_type: 'TX_STOCK_ISSUANCE', security_id: 'i1', date: '2023-06-01', stakeholder_id: 'h1', quantity: 100, share_price: { amount: '1', currency: 'USD' } },
      { id: 'i2', object_type: 'TX_STOCK_ISSUANCE', security_id: 'i2', date: '2023-06-01', stakeholder_id: 'h1', stock_class_id: 'k1', quantity: 100, share_price: { amount: '1', currency: 'USD' }, security_law_exemptions: [] },
      { id: 's1', object_type: 'TX_CONVERTIBLE_ISSUANCE', security_id: 's1', date: '2023-07-01', stakeholder_id: 'h2', convertible_type: 'SAFE', investment_amount: { amount: '25000', currency: 'USD' }, conversion_triggers: [{ type: 'QUALIFIED_FINANCING', conversion_valuation_cap: { amount: '5000000', currency: 'USD' }, conversion_discount: 0.2 }] }] };
  const r = ocfToLedger(parseOCF({ 'ocf-package.json': JSON.stringify(pkg) }));
  assert(r.draft.company.name === 'Pkg Co' && r.draft.company.state === 'Delaware' && r.draft.stakeholders[0].email === 'una@example.com', 'combined package: issuer and stakeholders read');
  assert(r.draft.entries.filter(e => e.type === 'issue').length === 1 && r.report.skipped.some(s => s.id === 'i1' && /class/.test(s.reason)), 'combined package: issuance without a class is skipped');
  const sf = r.draft.entries.find(e => e.type === 'safe');
  assert(sf && sf.amount === 25000 && sf.cap === 5000000 && sf.discount === 0.2, 'combined package: SAFE terms written on the trigger are read');
}

// ---------- errors ----------
await throwsOCF(() => parseOCF([{ name: 'Stakeholders.ocf.json', text: '{"file_type": "OCF_STAKEHOLDERS_FILE", "items": [' }]), /Stakeholders\.ocf\.json is not valid JSON/, 'malformed JSON');
await throwsOCF(() => parseOCF([{ name: 'x.json', text: '[1,2]' }]), /expected a JSON object/, 'JSON array is not an OCF file');
await throwsOCF(() => parseOCF([{ name: 'package.json', text: '{"name":"x"}' }]), /no "file_type"/, 'JSON without file_type');
await throwsOCF(() => parseOCF([{ name: 'S.ocf.json', json: { file_type: 'OCF_STAKEHOLDERS_FILE' } }]), /no "items"/, 'file without items');
await throwsOCF(() => parseOCF([]), /No files/, 'no files');
{
  const p = parseOCF(fx([]));
  assert(p.manifest && p.objects.stakeholders.length === 3 && p.warnings.length === 0, 'parseOCF reads a files map');
  const loose = parseOCF(Object.entries(fx([])).map(([name, json]) => ({ name, text: JSON.stringify(json) })));
  assert(loose.objects.stockClasses.length === 2, 'parseOCF reads loose JSON text files');
  const noManifest = parseOCF(Object.entries(fx([])).filter(([n]) => n !== 'Manifest.ocf.json').map(([name, json]) => ({ name, json })));
  assert(noManifest.manifest === null && noManifest.warnings.some(w => /No manifest/.test(w)), 'missing manifest is a warning');
  const missing = parseOCF(Object.entries(fx([])).filter(([n]) => n !== 'StockClasses.ocf.json').map(([name, json]) => ({ name, json: name === 'Manifest.ocf.json' ? { ...json, stock_classes_files: [{ filepath: 'StockClasses.ocf.json' }] } : json })));
  assert(missing.warnings.some(w => /StockClasses\.ocf\.json, but that file was not provided/.test(w)), 'manifest listing a missing file is a warning');
}

// ---------- ZIP ----------
function crc(b) { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; } return ~c >>> 0; }
function zip(files, { deflate = true } = {}) {
  const parts = [], cd = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8'), data = deflate ? deflateRawSync(raw) : raw, nm = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8); lh.writeUInt32LE(crc(raw), 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10); ch.writeUInt32LE(crc(raw), 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nm, data); cd.push(ch, nm); off += 30 + nm.length + data.length;
  }
  const cdb = Buffer.concat(cd), eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(cd.length / 2, 8); eo.writeUInt16LE(cd.length / 2, 10); eo.writeUInt32LE(cdb.length, 12); eo.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cdb, eo]));
}
{
  const tx = [stockIss('t1', 's1', 'A', 'com', 5000000, '0.0001', '2024-01-05'), stockIss('t2', 's2', 'B', 'pre', 1000000, '1.00', '2024-03-01')];
  const files = Object.fromEntries(Object.entries(fx(tx)).map(([n, j]) => [n, JSON.stringify(j)]));
  const loose = run(tx);
  for (const deflate of [true, false]) {
    const bytes = zip(files, { deflate });
    const entries = await readZip(bytes);
    assert(entries.length === 6 && entries.some(e => e.name === 'Manifest.ocf.json'), `zip (${deflate ? 'deflate' : 'stored'}): entries read`);
    const parsed = await parseOCFInput([{ name: 'cap-table.ocf.zip', bytes }]);
    const r = ocfToLedger(parsed);
    assert(JSON.stringify(r.draft.entries.map(e => [e.type, e.date, e.shares, e.holderId])) === JSON.stringify(loose.draft.entries.map(e => [e.type, e.date, e.shares, e.holderId])) && r.report.reconciliation.ok, `zip (${deflate ? 'deflate' : 'stored'}): same ledger as loose files`);
  }
  const foldered = await readZip(zip(Object.fromEntries(Object.entries(files).map(([n, t]) => ['export/' + n, t]))));
  assert(foldered.length === 6 && parseOCF(foldered).objects.stakeholders.length === 3, 'zip with a folder prefix');
  const asFiles = await parseOCFInput(Object.entries(files).map(([name, text]) => ({ name, arrayBuffer: async () => new TextEncoder().encode(text).buffer })));
  assert(asFiles.objects.transactions.length === 2, 'parseOCFInput reads loose File-like objects');
  // malformed archives
  const good = zip(files);
  await throwsOCF(() => readZip(new Uint8Array([1, 2, 3, 4, 5])), /not a valid ZIP/, 'zip: too small');
  await throwsOCF(() => readZip(new Uint8Array(200).fill(7)), /not a valid ZIP/, 'zip: random bytes');
  await throwsOCF(() => readZip(good.slice(0, good.length - 30)), /ZIP/, 'zip: truncated');
  const flipped = good.slice(); flipped[52] ^= 0xFF;
  await throwsOCF(() => readZip(flipped), /corrupt|damaged|checksum/, 'zip: corrupted data');
  await throwsOCF(() => parseOCFInput([{ name: 'broken.zip', bytes: new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0]) }]), /broken\.zip/, 'parseOCFInput names the broken zip');
  const exo = zip({ 'a.json': '{}' }); const cdi = exo.findIndex((b, i) => b === 0x50 && exo[i + 1] === 0x4b && exo[i + 2] === 1 && exo[i + 3] === 2); exo[cdi + 10] = 99;
  await throwsOCF(() => readZip(exo), /unsupported compression/, 'zip: unsupported compression');
}

// ---------- dates ----------
{
  assert(normDate('2024-02-29') === '2024-02-29' && normDate('2023-02-29') === null && normDate('2024-13-01') === null && normDate('2024-1-1') === null && normDate(20240101) === null, 'normDate accepts only real calendar dates');
  assert(normDate('2024-03-01T00:00:00Z') === '2024-03-01' && normDate('2024-12-31T23:59:59-08:00') === '2024-12-31', 'a date-time keeps its written date; no time zone shift');
  const dates = ['2024-02-29', '2024-03-10', '2024-11-03', '2024-12-31', '2025-01-01', '2025-03-30'];
  const tx = dates.map((d, i) => stockIss('t' + i, 's' + i, 'A', 'com', 10 + i, '1', d));
  const r = run(tx);
  assert(JSON.stringify(r.draft.entries.filter(e => e.type === 'issue').map(e => e.date)) === JSON.stringify(dates), 'entry dates come through exactly as written (leap day, DST edges, year ends)');
  assert(r.draft.entries.every(e => typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date)), 'dates are plain strings');
  const r2 = run([stockIss('t1', 's1', 'A', 'com', 5, '1', '2024-03-01T00:00:00Z'), stockIss('t2', 's2', 'A', 'com', 5, '1', '2024-02-30'), stockIss('t3', 's3', 'A', 'com', 5, '1', 'March 1st')]);
  assert(r2.draft.entries.filter(e => e.type === 'issue').length === 1 && r2.draft.entries.find(e => e.type === 'issue').date === '2024-03-01' && r2.report.skipped.length === 2 && r2.report.skipped.every(s => /date/.test(s.reason)), 'invalid dates are skipped with a reason');
  assert(r.draft.company.incorporated === '2024-01-01', 'formation date unchanged');
  const src = readFileSync(new URL('./ocfImport.js', import.meta.url), 'utf8');
  assert(!/new Date\(|Date\.parse|Date\.UTC|getTimezoneOffset|toISOString|toLocale(Date|Time)String/.test(src.replace(/toLocaleString\('en-US'\)/g, '')), 'importer source never builds a Date object');
}

// ---------- id collisions when merging into an existing company ----------
{
  const r = ocfToLedger(fx([stockIss('t1', 's1', 'A', 'com', 100, '1', '2024-01-05')]), { existing: { stakeholders: [{ id: 'A', name: 'Alice Adams' }], classes: [{ id: 'com' }], pools: [], ledger: [{ id: 't1' }] } });
  const a = r.draft.stakeholders.find(s => s.name === 'Alice Adams');
  const ie = r.draft.entries.find(e => e.type === 'issue'); assert(a.id !== 'A' && r.draft.classes.find(c => c.name === 'Common').id !== 'com' && ie.id !== 't1', 'colliding ids are renamed');
  assert(ie.holderId === a.id && ie.classId === r.draft.classes.find(c => c.name === 'Common').id, 'and references follow the new ids');
  assert(r.report.warnings.some(w => /Alice Adams/.test(w) && /already exists/.test(w)), 'a same-named stakeholder is warned about');
  assert(r.report.reconciliation.ok, 'renamed records still reconcile');
}

// ---------- round trip: toOCF -> ocfToLedger ----------
function compareCapTables(orig, r, label) {
  const asOf = '9999-12-31';
  const so = deriveState(orig, asOf), d = draftData(r.draft), sd = deriveState(d, asOf);
  const co = capTable(orig, so), cd = capTable(d, sd);
  const hold = (s) => Object.fromEntries(s.certs.map(c => [c.holderId + '|' + c.classId, 0]).map(([k]) => [k, s.certs.filter(c => c.holderId + '|' + c.classId === k).reduce((a, c) => a + c.shares, 0)]));
  assert(JSON.stringify(Object.entries(hold(so)).sort()) === JSON.stringify(Object.entries(hold(sd)).sort()), `${label}: same holdings per holder and class`);
  const opt = (s) => Object.fromEntries(s.grants.map(g => [g.holderId, 0]).map(([k]) => [k, s.grants.filter(g => g.holderId === k).reduce((a, g) => a + g.outstanding, 0)]));
  assert(JSON.stringify(Object.entries(opt(so)).sort()) === JSON.stringify(Object.entries(opt(sd)).sort()), `${label}: same options outstanding per holder`);
  assert(co.fullyDiluted === cd.fullyDiluted && co.outstanding === cd.outstanding && co.poolAvailable === cd.poolAvailable, `${label}: same fully diluted (${co.fullyDiluted}), outstanding and unused reserve`);
  assert(JSON.stringify(co.classTotals) === JSON.stringify(cd.classTotals), `${label}: same class totals`);
  assert(so.safes.length === sd.safes.length && so.safes.reduce((a, s) => a + s.amount, 0) === sd.safes.reduce((a, s) => a + s.amount, 0), `${label}: same SAFEs`);
}
{
  const ex = sampleCompany();
  const bundle = toOCF(ex);
  const r = ocfToLedger(bundle);
  compareCapTables(ex, r, 'example company');
  assert(r.report.reconciliation.ok && r.report.skipped.length === 0, `example company: reconciliation clean, nothing skipped (${r.report.skipped.map(s => s.id + ': ' + s.reason).join('; ')})`);
  assert(r.draft.entries.filter(e => e.type === 'grant').length === 3 && r.draft.entries.filter(e => e.type === 'issue').length === 4 && r.draft.entries.filter(e => e.type === 'safe').length === 1 && r.draft.fmvs.length === 3, 'example company: all grants, issues, the SAFE and the valuations come back');
  const g1 = r.draft.entries.find(e => e.type === 'grant' && e.label === 'ES-1');
  assert(g1.date === '2024-03-01' && g1.vestStart === '2024-03-01' && g1.months === 48 && g1.cliffMonths === 12, 'example company: grant dates and vesting survive');
  // through JSON text and through a zip, as a person would
  const asText = Object.entries(bundle).map(([name, json]) => ({ name, text: JSON.stringify(json) }));
  compareCapTables(ex, ocfToLedger(parseOCF(asText)), 'example company via JSON text');
  compareCapTables(ex, ocfToLedger(parseOCF({ 'ocf.json': bundle })), 'example company via one combined JSON');
  const z = await parseOCFInput([{ name: 'example.ocf.zip', bytes: zip(Object.fromEntries(asText.map(f => [f.name, f.text]))) }]);
  compareCapTables(ex, ocfToLedger(z), 'example company via .ocf.zip');
  // a busier ledger: exercise, transfer, balance, termination, cancellation, SAFE conversion
  const busy = sampleCompany(); const L = busy.ledger;
  const f1 = L.find(e => e.type === 'issue' && e.holderId === busy.stakeholders[0].id), inv2 = L.find(e => e.type === 'issue' && e.holderId === busy.stakeholders[6].id);
  const es1 = L.find(e => e.type === 'grant' && e.label === 'ES-1'), es3 = L.find(e => e.type === 'grant' && e.label === 'ES-3'), safe = L.find(e => e.type === 'safe');
  const seed = busy.classes[1];
  L.push({ id: 'x_ex', type: 'exercise', date: '2026-03-01', grantId: es1.id, shares: 50000 });
  L.push({ id: 'x_tr', type: 'transfer', date: '2025-01-01', certId: f1.id, toHolderId: busy.stakeholders[4].id, shares: 500000 });
  L.push({ id: 'x_term', type: 'terminate', date: '2025-06-01', grantId: es3.id });
  L.push({ id: 'x_cc', type: 'cancel_cert', date: '2025-02-01', certId: inv2.id });
  L.push({ id: 'x_conv_iss', type: 'issue', date: '2025-07-01', holderId: safe.holderId, classId: seed.id, shares: 300000, price: 2.5, source: 'SAFE conversion' });
  L.push({ id: 'x_conv', type: 'safe_convert', date: '2025-07-01', safeId: safe.id, shares: 300000 });
  const rb = ocfToLedger(toOCF(busy));
  compareCapTables(busy, rb, 'busier ledger');
  assert(rb.report.reconciliation.ok && rb.report.skipped.length === 0, `busier ledger: reconciliation clean (${rb.report.skipped.map(s => s.id + ': ' + s.reason).join('; ')})`);
  assert(rb.draft.entries.some(e => e.type === 'transfer' && e.shares === 500000) && rb.draft.entries.some(e => e.type === 'forfeit') && rb.draft.entries.some(e => e.type === 'exercise' && e.shares === 50000), 'busier ledger: transfer, forfeit and exercise come back');
  // moving a vesting start away from the grant date is preserved through TX_VESTING_START
  const late = sampleCompany(); late.ledger.find(e => e.type === 'grant' && e.label === 'ES-2').vestStart = '2024-10-01';
  const rl = ocfToLedger(toOCF(late));
  assert(rl.draft.entries.find(e => e.label === 'ES-2').vestStart === '2024-10-01', 'a vesting start later than the grant date round-trips');
  compareCapTables(late, rl, 'late vesting start');
}

console.log('ocfImport tests passed');
