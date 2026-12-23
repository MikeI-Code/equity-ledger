// @ts-check
// Export to Open Cap Table Format, import again, and compare holdings, vesting, plan balances and prices on several
// dates, for every kind of ledger entry. What the format cannot carry has to be named in the file.
import { deriveState, AWARD_TYPES } from './model.js';
import { classesAt } from './equityEvents.js';
import { toOCF } from './ocf.js';
import { ocfToLedger } from './ocfImport.js';
import { companyFromDraft, applyDraftToData } from './pendingImport.js';
import { checkNewCompany, checkSave } from './ledgerCheck.js';
import { ENTRY_RULES } from './ledgerRules.js';

let failed = false;
const assert = (/** @type {unknown} */ ok, /** @type {string} */ what) => {
  console.log(ok ? 'ok' : 'FAIL', what);
  if (!ok) failed = true;
};

/** @typedef {Record<string, any>} Row */

const holders = [
  { id: 'ada', name: 'Ada Example', type: 'individual', relationship: 'employee' },
  { id: 'bo', name: 'Bo Sample', type: 'individual', relationship: 'investor' },
];
const classes = () => [
  { id: 'com', name: 'Common', kind: 'common', prefix: 'CS', authorized: 10000000, issuePrice: 0.001, par: 0.001 },
  { id: 'pre', name: 'Seed Preferred', kind: 'preferred', prefix: 'PS', authorized: 5000000, issuePrice: 2,
    liqPref: 1, seniority: 1, conversionRatio: 1, antiDilution: 'broad' },
];
const reserve = { id: 'p0', type: 'pool', date: '2024-01-02', poolId: 'plan', shares: 1000000 };

/** A made-up company around some ledger entries. */
const company = (/** @type {Row[]} */ entries, /** @type {Row} */ pool = {}) => /** @type {any} */ ({
  company: { name: 'Acme Test Inc.', state: 'Delaware', incorporated: '2024-01-01' },
  stakeholders: holders, classes: classes(), fmvs: [],
  pools: [{ id: 'plan', name: 'Example Plan', classId: 'com', ...pool }],
  ledger: [reserve, ...entries],
});

const grant = (/** @type {Row} */ more = {}) => ({
  id: 'g1', type: 'grant', date: '2024-02-01', holderId: 'ada', poolId: 'plan', shares: 4800, strike: 0.5,
  optionType: 'NSO', vestStart: '2024-02-01', months: 48, cliffMonths: 12, every: 1, label: 'ES-1', ...more,
});
const stock = (/** @type {Row} */ more = {}) => ({
  id: 's1', type: 'issue', date: '2024-01-10', holderId: 'ada', classId: 'com', shares: 48000, price: 0.01, ...more,
});
const preferred = stock({ id: 'sp', holderId: 'bo', classId: 'pre', shares: 1000, price: 2 });
const founder = stock({ restricted: { vestStart: '2024-01-10', months: 48, cliffMonths: 12, every: 1 } });
const exercise = (/** @type {Row} */ more = {}) => (
  { id: 'x1', type: 'exercise', date: '2025-06-01', grantId: 'g1', shares: 1000, ...more }
);
const leave = (/** @type {Row} */ more = {}) => (
  { id: 't1', type: 'terminate', date: '2027-07-15', reason: 'resignation', ...more }
);
const split = (/** @type {Row} */ more = {}) => ({
  id: 'sl', type: 'split', date: '2026-03-01', classId: 'all', numerator: 2, denominator: 1, rounding: 'down', ...more,
});
const safe = (/** @type {Row} */ more = {}) => ({
  id: 'sf', type: 'safe', kind: 'safe', date: '2024-05-01', holderId: 'bo', amount: 100000, cap: 5000000,
  discount: 20, rate: 0, maturity: '', label: 'SAFE-1', ...more,
});

const sale = (/** @type {Row} */ more = {}) => ({ id: 'coc', type: 'change_of_control', date: '2025-03-01', ...more });
const launch = { id: 'c', name: 'Launch', kind: 'event', due: '2027-01-01', units: 1000 };
const met = (/** @type {number} */ pct) => (
  { id: 'pf', type: 'performance', date: '2024-06-01', grantId: 'g1', conditionId: 'c', pct }
);

/** Everything that round-trips, by name. */
const CASES = {
  'shares issued': company([stock(), preferred]),
  'restricted stock': company([founder]),
  'vesting block on an issue': company([stock({ vesting: { months: 24, cliff: 6 } })]),
  'shares issued from a plan': company([stock({ poolId: 'plan' })]),
  'vesting amended': company([stock(), { id: 'va', type: 'vesting_amend', date: '2024-02-01', certId: 's1',
    restricted: { vestStart: '2024-01-10', months: 36, cliffMonths: 0, every: 3 } }]),
  'restricted stock repurchased': company([founder,
    { id: 'rp', type: 'repurchase', date: '2025-07-01', certId: 's1', terminated: true }]),
  'restricted stock holder leaves': company([founder, leave({ certId: 's1', date: '2025-07-01' })]),
  'transfer': company([stock(), { id: 'tr', type: 'transfer', date: '2025-01-05', certId: 's1', toHolderId: 'bo',
    shares: 1000 }]),
  'transfer of restricted stock': company([founder, { id: 'tr', type: 'transfer', date: '2025-07-05', certId: 's1',
    toHolderId: 'bo', shares: 12000 }]),
  'certificate cancelled': company([stock(), { id: 'cc', type: 'cancel_cert', date: '2025-01-05', certId: 's1' }]),
  'tender buyback': /** @type {any} */ ({ ...company([stock(), { id: 'tb', type: 'repurchase', date: '2025-01-05',
    certId: 's1', shares: 1000, price: 3, tenderId: 'tender1' }]), tenderOffers: [{ id: 'tender1', name: 'Buyback',
    classId: 'com', price: 3, buyer: 'company', opensOn: '2024-11-01', closesOn: '2024-12-31', maxShares: 5000,
    perHolderLimit: 0, holderIds: [] }] }),
  'reserve changes': company([{ id: 'p1', type: 'pool', date: '2024-03-01', poolId: 'plan', shares: -5000 }]),
  'option grant': company([grant()]),
  'incentive option': company([grant({ optionType: 'ISO', awardType: 'ISO', expiresOn: '2034-02-01' })]),
  'grant with no award type': company([grant({ optionType: undefined })]),
  'grant expiring': company([grant({ expiresOn: '2027-02-01' })]),
  'grant vested at once': company([grant({ months: 0, cliffMonths: 0 })]),
  'uneven schedule': company([grant({ months: 10, cliffMonths: 0, every: 3 })]),
  'cliff as long as the schedule': company([grant({ months: 12, cliffMonths: 12 })]),
  'warrant': company([grant({ awardType: 'WARRANT', optionType: 'WARRANT', poolId: undefined, classId: 'com',
    months: 0, cliffMonths: 0, expiresOn: '2029-02-01' }), exercise()]),
  'restricted stock award': company([grant({ awardType: 'RSA', optionType: 'RSA' }),
    leave({ certId: 'g1', date: '2025-07-01' })]),
  'declined restricted stock award': company([grant({ awardType: 'RSA', optionType: 'RSA',
    offer: { status: 'offered' } }), { id: 'of', type: 'offer', date: '2024-03-01', grantId: 'g1',
    status: 'declined' }]),
  'exercise': company([grant(), exercise()]),
  'net exercise': company([grant(), exercise({ method: 'net', fmv: 2, withheldToPool: true })]),
  'net exercise then certificate cancelled': company([grant(), exercise({ method: 'net', fmv: 2 }),
    { id: 'cc', type: 'cancel_cert', date: '2025-07-05', certId: 'x1' }]),
  'early exercise': company([grant({ allowEarlyExercise: true }),
    exercise({ date: '2024-03-01', shares: 4800, early: true })]),
  'early exercise, holder leaves': company([grant({ allowEarlyExercise: true }),
    exercise({ date: '2024-03-01', shares: 4800, early: true }), leave({ grantId: 'g1' })]),
  'early exercise, leaves, repurchased': company([grant({ allowEarlyExercise: true }),
    exercise({ date: '2024-03-01', shares: 4800, early: true }), leave({ grantId: 'g1' }),
    { id: 'rp', type: 'repurchase', date: '2027-08-01', certId: 'x1', shares: 600 }]),
  'early exercise, repurchased as leaving': company([grant({ allowEarlyExercise: true }),
    exercise({ date: '2024-03-01', shares: 4800, early: true }),
    { id: 'rp', type: 'repurchase', date: '2027-07-15', certId: 'x1', shares: 600, terminated: true,
      terminationReason: 'without_cause' }]),
  'part exercised early, repurchased as leaving': company([grant({ allowEarlyExercise: true }),
    exercise({ date: '2024-03-01', shares: 2000, early: true }),
    { id: 'rp', type: 'repurchase', date: '2025-07-15', certId: 'x1', shares: 500, terminated: true,
      terminationReason: 'without_cause' }]),
  'SAR paid in cash': company([grant({ awardType: 'SAR', optionType: 'SAR' }), exercise({ fmv: 3 })]),
  'SAR paid in shares': company([grant({ awardType: 'SAR', optionType: 'SAR' }),
    exercise({ fmv: 3, settleIn: 'shares' })]),
  'units settled': company([grant({ awardType: 'RSU', optionType: 'RSU', strike: 0 }),
    { id: 'st', type: 'settle', date: '2025-06-01', grantId: 'g1', shares: 1000 }]),
  'units forfeited': company([grant(), { id: 'ff', type: 'forfeit', date: '2025-06-01', grantId: 'g1',
    shares: 1000 }]),
  'cash out': company([grant(), { id: 'co', type: 'cash_out', date: '2025-06-01', grantId: 'g1', units: 500,
    pricePerUnit: 2, amount: 1000 }]),
  'offer declined': company([grant({ offer: { status: 'offered' } }),
    { id: 'of', type: 'offer', date: '2024-03-01', grantId: 'g1', status: 'declined' }]),
  'holder leaves, window lapses': company([grant(), leave({ grantId: 'g1', date: '2026-05-15' })]),
  'every award of a leaver': company([grant(), grant({ id: 'g2', label: 'ES-2' }),
    leave({ holderId: 'ada', date: '2026-05-15' })]),
  'leaver inside an open window': company([grant(), leave({ grantId: 'g1', date: '2026-12-01' })]),
  'lapse that stays out of the plan': company([grant(), leave({ grantId: 'g1', date: '2026-05-15' })],
    { recycle: false }),
  'window that never closes': company([grant({ exerciseWindow: { default: null } }),
    leave({ grantId: 'g1', date: '2026-05-15' })]),
  'split of every class': company([stock(), preferred, grant(), split({ authorizedBefore: { com: 10000000,
    pre: 5000000 }, authorizedAfter: { com: 20000000, pre: 10000000 } })]),
  'split of common only': company([stock(), preferred, grant(), split({ classId: 'com' })]),
  'split of preferred only': company([stock(), preferred, split({ classId: 'pre', numerator: 3,
    denominator: 2 })]),
  'split after an exercise': company([grant(), exercise(), split()]),
  'conversion to common': company([preferred, { id: 'cv', type: 'convert_class', date: '2025-01-05', certId: 'sp',
    shares: 400, toClassId: 'com', ratio: 1.5 }]),
  'repricing': company([grant(), { id: 'rr', type: 'reprice', date: '2025-01-05', grantId: 'g1', strike: 0.2,
    reason: 'Board repricing' }]),
  'anti-dilution after a split': company([preferred, split(), { id: 'ad', type: 'anti_dilution',
    date: '2026-04-01', classId: 'pre', priceBefore: 1, priceAfter: 0.8 }]),
  'anti-dilution then a split': company([preferred, { id: 'ad', type: 'anti_dilution', date: '2025-04-01',
    classId: 'pre', priceBefore: 2, priceAfter: 1.6 }, split({ classId: 'com' })]),
  'SAFE': company([safe()]),
  'note': company([safe({ kind: 'note', rate: 6, maturity: '2027-05-01', label: 'N-1' })]),
  'SAFE terms amended': company([safe(), { id: 'sa', type: 'safe_amend', date: '2024-08-01', safeId: 'sf',
    cap: 4000000, discount: 25 }]),
  'SAFE converted': company([safe(), stock({ id: 'sc', date: '2025-03-01', holderId: 'bo', classId: 'pre',
    shares: 60000, price: 1.6, source: 'SAFE conversion', safeId: 'sf' }),
  { id: 'cn', type: 'safe_convert', date: '2025-03-01', safeId: 'sf', shares: 60000 }]),
  'sale speeds up vesting': company([grant({ acceleration: 'single' }), sale(), exercise({ shares: 4800 })]),
  'sale, then the holder leaves': company([grant({ acceleration: 'single', accelPct: 50 }), sale(),
    leave({ grantId: 'g1', date: '2025-07-01' })]),
  'leaving soon after a sale': company([grant({ acceleration: 'double' }), sale({ acquirerAssumes: true }),
    leave({ grantId: 'g1', date: '2025-07-01', reason: 'without_cause' })]),
  // the departure cancels nothing on its day: the unvested units wait three months for a sale
  'double trigger, left and no sale came': company([grant({ acceleration: 'double' }),
    leave({ grantId: 'g1', date: '2025-06-01', reason: 'without_cause' })]),
  'double trigger RSU, left and no sale came': company([grant({ acceleration: 'double', awardType: 'RSU',
    optionType: 'RSU', strike: 0 }), leave({ grantId: 'g1', date: '2025-06-01', reason: 'without_cause' })]),
  'double trigger, sale once the wait was over': company([grant({ acceleration: 'double' }),
    leave({ grantId: 'g1', date: '2025-06-01', reason: 'without_cause' }), sale({ date: '2025-11-01' })]),
  'double trigger RSU in part, sale after leaving': company([grant({ acceleration: 'double', accelPct: 50,
    awardType: 'RSU', optionType: 'RSU', strike: 0 }),
  leave({ grantId: 'g1', date: '2025-06-01', reason: 'without_cause' }), sale({ date: '2025-08-01' })]),
  'double trigger, sale after leaving': company([grant({ acceleration: 'double' }),
    leave({ grantId: 'g1', date: '2025-06-01', reason: 'good_reason' }), sale({ date: '2025-08-01' })]),
  'double trigger in part, sale after leaving': company([grant({ acceleration: 'double', accelPct: 50 }),
    leave({ holderId: 'ada', date: '2025-06-01', reason: 'without_cause' }), sale({ date: '2025-08-01' })]),
  'restricted stock sped up by a sale': company([stock({ restricted: { vestStart: '2024-01-10', months: 48,
    cliffMonths: 12, every: 1, acceleration: 'single' } }), sale()]),
  'condition met and exercised early': company([grant({ conditions: [launch] }), met(100),
    exercise({ date: '2024-07-01', shares: 1000 })]),
  'condition met in part, holder leaves': company([grant({ conditions: [launch] }), met(40),
    leave({ grantId: 'g1', date: '2025-07-01' })]),
  'units earned by a condition settled': company([grant({ awardType: 'RSU', optionType: 'RSU', strike: 0,
    conditions: [launch] }), met(100), { id: 'st', type: 'settle', date: '2024-07-01', grantId: 'g1', shares: 1000 }]),
  'warrant forfeited': company([grant({ awardType: 'WARRANT', optionType: 'WARRANT', poolId: undefined,
    classId: 'com' }), { id: 'ff', type: 'forfeit', date: '2025-06-01', grantId: 'g1', shares: 1000 }]),
  'corrected and merged': /** @type {any} */ ({ ...company([stock(), stock({ id: 's2', holderId: 'bo' }),
    { id: 'c1', type: 'correction', date: '2024-02-01', targetId: 's1', action: 'void', reason: 'entered twice' },
    { id: 'hm', type: 'holder_merge', date: '2024-02-02', fromId: 'bo', toId: 'ada', fromName: 'Bo Sample' }]) }),
};

const DATES = ['2024-02-15', '2025-03-01', '2025-07-15', '2025-09-01', '2025-12-31', '2026-06-30', '2026-12-10',
  '2027-12-31', '2028-06-01', '2031-01-01'];

/** What a company holds on a date, in names rather than ids. */
function picture(/** @type {any} */ data, /** @type {string} */ date) {
  const state = /** @type {any} */ (deriveState(data, date));
  const who = (/** @type {string} */ id) => data.stakeholders.find((/** @type {Row} */ s) => s.id === id)?.name;
  const cls = (/** @type {string} */ id) => data.classes.find((/** @type {Row} */ c) => c.id === id)?.name;
  const sorted = (/** @type {unknown[]} */ rows) => rows.map((r) => JSON.stringify(r)).sort();
  return {
    shares: sorted(state.certs.map((/** @type {Row} */ c) => [who(c.holderId), cls(c.classId), c.shares,
      c.unvested || 0, +(c.price || 0).toFixed(8)])),
    awards: sorted(state.grants.filter((/** @type {Row} */ g) => g.outstanding > 0).map((/** @type {Row} */ g) => (
      [who(g.holderId), g.outstanding, g.exercisable, +(g.strike || 0).toFixed(8)]))),
    plans: sorted(state.pools.map((/** @type {Row} */ p) => [p.name, p.available])),
    classes: sorted(classesAt(data, state).map((c) => [c.name, +(c.issuePrice || 0).toFixed(8),
      +(c.conversionRatio || 1).toFixed(8), c.authorized])),
    safes: sorted(state.safes.filter((/** @type {Row} */ s) => s.status === 'outstanding').map(
      (/** @type {Row} */ s) => [who(s.holderId), s.kind || 'safe', s.amount, s.cap || 0, s.discount || 0,
        s.rate || 0, s.maturity || ''])),
  };
}

/** Exports, imports and gives back the imported company with the importer's report. */
function roundTrip(/** @type {any} */ data) {
  const { draft, report } = ocfToLedger(toOCF(data));
  return { back: companyFromDraft(draft, draft.company.name, /** @type {any} */ ({ report })), report };
}

for (const [name, data] of Object.entries(CASES)) {
  const { back, report } = roundTrip(data);
  const wrong = DATES.flatMap((date) => {
    const before = picture(data, date);
    const after = picture(back, date);
    return Object.keys(before).filter((key) => (
      String(before[/** @type {'shares'} */ (key)]) !== String(after[/** @type {'shares'} */ (key)])
    )).map((key) => `${date} ${key}: ${before[/** @type {'shares'} */ (key)]} became `
      + `${after[/** @type {'shares'} */ (key)]}`);
  });
  assert(!wrong.length, `${name}: same holdings after a round trip${wrong.length ? ' | ' + wrong[0] : ''}`);
  assert(!report.skipped.length, `${name}: nothing skipped ${report.skipped.map((s) => s.reason).join('; ')}`);
  const bad = report.reconciliation.rows.filter((/** @type {Row} */ r) => !r.ok);
  assert(!bad.length, `${name}: reconciles ${bad.map((/** @type {Row} */ r) => (
    `${r.label} ${r.expected}/${r.derived}`)).join('; ')}`);
  const problems = checkNewCompany(back);
  assert(!problems.length, `${name}: the draft can be saved ${problems.map((p) => p.message).join('; ')}`);
  // and added to a company that already has records, which the save check is stricter about
  const host = company([]);
  const merged = applyDraftToData(structuredClone(host), ocfToLedger(toOCF(data), { existing: host }).draft,
    { files: [], report });
  const refused = checkSave(host, merged);
  assert(!refused.length, `${name}: it can be added to a company ${refused.map((p) => p.message).join('; ')}`);
}

// ---------- a file dated in the past says what was true then ----------
for (const [name, data] of Object.entries(CASES)) {
  const wrong = DATES.filter((date) => {
    const { draft, report } = ocfToLedger(toOCF(data, { asOf: date }));
    const back = companyFromDraft(draft, draft.company.name, /** @type {any} */ ({ report }));
    return JSON.stringify(picture(back, date)) !== JSON.stringify(picture(data, date)) || !report.reconciliation.ok;
  });
  assert(!wrong.length, `${name}: a file as of a date matches that date ${wrong.join(' ')}`);
}

// leaving by way of a repurchase cancels the unvested options, and the file says so for other readers
{
  const items = /** @type {Row} */ (toOCF(CASES['part exercised early, repurchased as leaving']))[
    'Transactions.ocf.json'].items;
  const gone = items.filter((/** @type {Row} */ t) => t.object_type === 'TX_EQUITY_COMPENSATION_CANCELLATION');
  assert(gone.length === 1 && gone[0].security_id === 'sec_g1' && gone[0].quantity === '2800',
    `the unvested options are cancelled in the file: ${JSON.stringify(gone)}`);
}

// a departure recorded ahead of time is in a file with no date: nothing about it waits
{
  const ahead = company([grant({ months: 1200, cliffMonths: 0 }), leave({ grantId: 'g1', date: '2099-07-15' })]);
  const items = /** @type {Row} */ (toOCF(ahead))['Transactions.ocf.json'].items;
  assert(items.some((/** @type {Row} */ t) => t.date === '2099-07-15' && /^Service ended/.test(t.reason_text || '')),
    'a departure dated ahead keeps its cancellation');
}

// what waits for a sale is cancelled in the file on the day the ledger settles it, and not before
for (const [name, day, quantity] of /** @type {[string, string, string][]} */ ([
  ['double trigger, left and no sale came', '2025-09-02', '3200'],
  ['double trigger in part, sale after leaving', '2025-08-01', '1600'],
  ['double trigger, sale once the wait was over', '2025-09-02', '3200'],
])) {
  const data = CASES[/** @type {'SAFE'} */ (name)];
  const cancelled = (asOf = '') => (
    /** @type {Row} */ (toOCF(data, { asOf }))['Transactions.ocf.json'].items
      .filter((/** @type {Row} */ t) => t.object_type === 'TX_EQUITY_COMPENSATION_CANCELLATION'
        && t.reason_text.startsWith('Service ended'))
      .map((/** @type {Row} */ t) => `${t.date} ${t.quantity}`)
  );
  assert(String(cancelled()) === `${day} ${quantity}`, `${name}: cancelled ${String(cancelled())}`);
  assert(!cancelled('2025-07-15').length, `${name}: not cancelled while it still waits`);
}

// an amendment made later is not in a file dated before it
const amended = company([stock(), { id: 'va', type: 'vesting_amend', date: '2025-06-01', certId: 's1',
  restricted: { vestStart: '2024-01-10', months: 48, cliffMonths: 12, every: 1 } }]);
const earlier = ocfToLedger(toOCF(amended, { asOf: '2024-03-01' })).draft.entries.find((e) => e.type === 'issue');
assert(earlier && !/** @type {Row} */ (earlier).restricted, 'a vesting amendment dated after the file is not in it');

// ---------- a tender buyback read back into a company that has the offer already ----------
{
  const data = CASES['tender buyback'];
  const host = { ...company([]), tenderOffers: structuredClone(data.tenderOffers) };
  const { draft, report } = ocfToLedger(toOCF(data), { existing: host });
  const merged = applyDraftToData(structuredClone(host), draft, { files: [], report });
  const refused = checkSave(host, merged);
  assert(!refused.length, `tender offer already there: can be added ${refused.map((p) => p.message).join('; ')}`);
  // an offer the file only half states is not taken: the buyback is then reported, as for any other file
  const bad = /** @type {Row} */ (toOCF(data));
  for (const item of bad['Transactions.ocf.json'].items) {
    item.comments = item.comments?.map((/** @type {string} */ c) => (c.startsWith('el:tender')
      ? `el:tender id=tender1 offer=${encodeURIComponent(JSON.stringify({ id: 'tender1', classId: 'com',
        price: 'lots', closesOn: 'soon', extra: { anything: 1 } }))}` : c));
  }
  const read = ocfToLedger(bad);
  assert(!read.draft.tenderOffers && read.report.skipped.some((s) => s.id === 'tx_tb'),
    'a tender offer that does not add up is not believed');
}

// ---------- what the format cannot carry is named in the file ----------
const LIMITS = {
  'phantom units': [company([grant({ awardType: 'PHANTOM', optionType: 'PHANTOM', poolId: undefined })]),
    /phantom/i],
  'performance conditions': [company([grant({ conditions: [{ id: 'c', name: 'Launch', kind: 'event',
    due: '2026-01-01', units: 1000 }] }), { id: 'pf', type: 'performance', date: '2025-05-01', grantId: 'g1',
    conditionId: 'c', pct: 100 }]), /performance/i],
  'acceleration': [company([grant({ acceleration: 'single' }),
    { id: 'coc', type: 'change_of_control', date: '2025-09-01' }]), /acceleration/i],
  'change of control': [company([{ id: 'coc', type: 'change_of_control', date: '2025-09-01' }]),
    /change of control/i],
  'pending offer': [company([grant({ offer: { status: 'offered' } })]), /offer/i],
  'approval': [company([grant(), { id: 'ap', type: 'approval', date: '2024-02-01', grantId: 'g1',
    ref: 'Consent 1' }]), /approval/i],
  'vesting amendment': [CASES['vesting amended'], /vesting amendment/i],
  'SAFE amendment': [CASES['SAFE terms amended'], /amend/i],
  'corrections': [CASES['corrected and merged'], /correction/i],
};
for (const [name, [data, say]] of /** @type {[string, [any, RegExp]][]} */ (Object.entries(LIMITS))) {
  const files = /** @type {Row} */ (toOCF(data));
  const stated = (files['Manifest.ocf.json'].issuer.comments || []).join('\n');
  assert(say.test(stated), `${name}: the export says it is not in the file`);
  const { report } = ocfToLedger(files);
  assert(report.warnings.some((/** @type {string} */ w) => say.test(w)), `${name}: the import repeats it`);
}
assert(!(/** @type {Row} */ (toOCF(CASES['option grant']))['Manifest.ocf.json'].issuer.comments),
  'a company with nothing left out carries no such note');

// ---------- what other tools read ----------
// the ratio written after an adjustment is the one in force, splits included: 2.00 halved to 1.00, then 1.00 to 0.80
const adjusted = /** @type {Row} */ (toOCF(CASES['anti-dilution after a split']))['Transactions.ocf.json'].items
  .find((/** @type {Row} */ t) => t.object_type === 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT');
const { numerator, denominator } = adjusted.new_ratio_conversion_mechanism.ratio;
assert(Number(numerator) / Number(denominator) === 1.25, `the adjusted ratio is 1.25, not ${numerator}/${denominator}`);
const bought = /** @type {Row} */ (toOCF(CASES['early exercise']))['Transactions.ocf.json'].items
  .find((/** @type {Row} */ t) => t.object_type === 'TX_STOCK_ISSUANCE' && t.security_id === 'sec_x1');
assert(bought.vesting_terms_id, 'shares bought early say how they vest');
const before = /** @type {Row} */ (toOCF(CASES['early exercise, holder leaves'], { asOf: '2027-01-01' }));
assert(!JSON.stringify(before).includes('el:left'), 'a file dated before a departure does not carry it');

// ---------- nothing is forgotten ----------
const used = new Set([...Object.values(CASES), ...Object.values(LIMITS).map(([data]) => data)]
  .flatMap((/** @type {any} */ data) => data.ledger.map((/** @type {Row} */ e) => e.type)));
const missing = Object.keys(ENTRY_RULES).filter((type) => !used.has(type) && type !== 'offer');
assert(!missing.length, `every kind of entry has a case ${missing.join(', ')}`);
const awards = new Set(Object.values(CASES).flatMap((/** @type {any} */ data) => (
  data.ledger.filter((/** @type {Row} */ e) => e.type === 'grant').map((/** @type {Row} */ e) => e.awardType))));
assert(AWARD_TYPES.every((type) => awards.has(type) || type === 'PHANTOM' || type === 'NSO'),
  'every award type has a case');

process.exit(failed ? 1 : 0);
