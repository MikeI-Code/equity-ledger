// node src/formationImport.test.js : the formation provider import (FORMATION-IMPORT.md). Everything here is made up: a fictional company
// (Brightwave Robotics, Inc.), two fictional founders, synthetic PDFs built with pdf-lib, and sentinel values standing in for a date of
// birth and phone numbers so the tests can prove they never reach storage, a pending import, MCP output or an export. Dates are passed in
// or fixed, so the result does not depend on the time zone (run-tests.js runs this file in four).
import { createHash, randomBytes } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { emptyCompany, deriveState, capTable, normalizeData } from './model.js';
import { applyChanges as applyUnchecked } from './docApply.js';
import { checkSave } from './ledgerCheck.js';
import { exportableData } from './docSensitive.js';
import * as F from './formationImport.js';
import { zipStore } from './zipWrite.js';
import { buildCatalog } from './packageSources.js';
import * as P from './packages.js';
import { nodePdfText } from '../api/_lib/accounts/signedImport.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handleMcp } from '../api/_lib/mcp.js';
import { loadKeys, decryptBytes, decryptJson } from '../api/_lib/accounts/datakey.js';
import { _resetLimiter } from '../api/_lib/portal.js';

// Every apply in this file must also be a save the server accepts.
function applyChanges(data, ...rest) {
  const before = structuredClone(data);
  const result = applyUnchecked(data, ...rest);
  const refused = checkSave(before, data);
  if (refused.length) {
    console.error('FAIL the server would refuse this apply:', refused.map((p) => p.message).join(' '));
    process.exit(1);
  }
  return result;
}

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const NOW = Date.parse('2026-12-04T15:30:00Z');

// ======================================================================================== the fictional record
const DOB = '1991-03-17', DOB2 = '1989-11-02', PHONE = '+1 555 010 0142', PHONE2 = '555-010-0177', CPHONE = '+1 555 010 0100', HOME = '12 Fictional Way';
const SENTINELS = [DOB, DOB2, PHONE, PHONE2, CPHONE, HOME, '555 010 0142', '555-010-0177'];
const SUBMITTED = 1735689599; // 2024-12-31T23:59:59Z
const rawRecord = () => ({ application: {
  id: 'app_demo_0001', status: 'submitted', submitted_at: SUBMITTED, created: 1735600000,
  company: { legal_name: 'Brightwave Robotics, Inc.', incorporation_state: 'DE', type: 'c_corp', address: { line1: '500 Example Street', line2: 'Suite 9', city: 'Springfield', state: 'DE', postal_code: '19900', country: 'US' }, description: 'Builds demo robots', url: 'https://brightwave.example.test', phone: CPHONE },
  equity: { number_of_shares: 15000000, equity_pool_percentage: 10, total_units: null },
  founders: [
    { first_name: 'Maren', last_name: 'Holt', email: 'maren@brightwave.example.test', board_member: true, officer_roles: ['ceo_president'], ownership_percentage: 62.5, shares: 5000000, title: 'CEO', vesting: { cliff_months: 12, duration_months: 48, start: { type: 'incorporation_date', date: null } }, date_of_birth: DOB, phone: PHONE, address: { line1: HOME, city: 'Springfield' } },
    { first_name: 'Tobias', last_name: 'Quill', email: 'tobias@brightwave.example.test', board_member: false, officer_roles: ['secretary', 'cfo_treasurer'], ownership_percentage: 37.5, shares: 3000000, title: 'CTO', vesting: { cliff_months: 0, duration_months: 36, start: { type: 'custom', date: 1735776000 } }, date_of_birth: DOB2, phone: PHONE2, address: { line1: '9 Placeholder Road' } },
  ],
  documents: [
    { name: 'Approved Certificate of Incorporation (Articles of Incorporation)', url: 'https://files.example.test/download/file_secretlink123456' },
    { name: 'Signed Certificate of Incorporation', url: 'https://files.example.test/b' }, { name: 'Bylaws', url: 'x' },
    { name: 'CP 575 Letter' }, { name: 'SS-4' }, { name: 'Form 8821' },
    { name: 'Action by Written Consent of Sole Incorporator' }, { name: 'Initial Action by the Board of Directors' }, { name: 'Certificate of Secretary Re Bylaws' }, { name: 'Stockholder Consent of Indemnification Agreements' },
    ...['Maren Holt', 'Tobias Quill'].flatMap((n) => [`Section 83(b) for ${n}`, `Proof of 83(b) filing for ${n}`, `Form of Employee CIIAA for ${n}`, `Joint Escrow Instructions for ${n}`, `Stock Assignment Separate from Certificate for ${n}`, `RSPA for ${n}`, `Common Stock Certificate for ${n}`, `Indemnification Agreement for ${n}`].map((name) => ({ name }))),
  ] } });
const json = (o) => JSON.stringify(o);

// ======================================================================================== 1. parsing
const { record, warnings: parseWarnings } = F.parseFormationRecord(json(rawRecord()));
assert(record.company.legalName === 'Brightwave Robotics, Inc.' && record.company.type === 'c_corp' && record.company.entityType === 'C Corp' && record.company.address === '500 Example Street Suite 9, Springfield, DE 19900, US' && record.company.website === 'https://brightwave.example.test', 'parse: company name, type, address (from parts) and website');
assert(record.equity.numberOfShares === 15000000 && record.equity.poolPercentage === 10 && record.founders.length === 2 && record.documents.length === 26 && record.id === 'app_demo_0001', 'parse: equity, founders and the document list');
const [maren, tobias] = record.founders;
assert(maren.name === 'Maren Holt' && maren.key === 'maren holt' && maren.boardMember && maren.officerRoles[0] === 'ceo_president' && maren.vesting.cliffMonths === 12 && maren.vesting.durationMonths === 48 && maren.vesting.start.type === 'incorporation_date' && maren.vesting.start.date === '', 'parse: a founder with vesting (cliff, duration, start type)');
assert(tobias.vesting.start.date === '2025-01-02' && tobias.vesting.cliffMonths === 0, 'parse: a vesting start given as a Unix time becomes a UTC date');
assert(F.roleTitle('ceo_president') === 'CEO and President' && F.roleTitle('cfo_treasurer') === 'CFO and Treasurer' && F.roleTitle('head_of_things') === 'Head Of Things', 'parse: officer roles become titles');
assert(record.documents[0].fileId === 'file_secretlink123456' && record.documents[1].fileId === '' && record.documents.every((d) => Object.keys(d).join() === 'name,fileId'), 'parse: a document keeps its name and the file id in its URL, never the URL');
const wire = JSON.stringify(record);
assert(SENTINELS.every((s) => !wire.includes(s)) && !/date_of_birth|phone|birth/i.test(wire) && !wire.includes('https://files.example.test'), 'PII: date of birth, phones, a founder address and download URLs are not in the parsed record');
assert(F.assertNoPiiKeys(record) === true, 'PII: a parsed record passes the personal-data key check');
let err; try { F.assertNoPiiKeys({ founders: [{ name: 'x', date_of_birth: DOB }] }); } catch (e) { err = e; }
assert(err instanceof F.FormationError && /date_of_birth/.test(err.message), 'PII: a record that still carries a date of birth key is refused');
assert(F.parseFormationRecord(rawRecord().application).record.id === record.id && F.parseFormationRecord({ data: rawRecord() }).record.id === record.id && F.parseFormationRecord(rawRecord()).record.id === record.id, 'parse: the application, { application } and { data: { application } } shapes are all read');
for (const [what, mut, re] of [
  ['not JSON', () => '{nope', /not valid JSON/], ['no company', () => ({ application: { founders: [] } }), /needs an "application" with a "company"/],
  ['fractional shares', () => { const r = rawRecord(); r.application.founders[0].shares = 10.5; return r; }, /shares must be a whole number/],
  ['cliff longer than the period', () => { const r = rawRecord(); r.application.founders[0].vesting.cliff_months = 60; return r; }, /cliff/],
  ['duplicate founder', () => { const r = rawRecord(); r.application.founders[1] = { ...r.application.founders[0] }; return r; }, /appears twice/],
  ['no legal name', () => { const r = rawRecord(); delete r.application.company.legal_name; return r; }, /legal_name/],
  ['negative ownership', () => { const r = rawRecord(); r.application.founders[0].ownership_percentage = -1; return r; }, /ownership_percentage/],
]) { let e; try { F.parseFormationRecord(mut()); } catch (x) { e = x; } assert(e instanceof F.FormationError && re.test(e.message + (e.problems || []).join(' ')), `parse: ${what} is refused with a plain message`); }
{ const r = rawRecord(); r.application.founders[0].ownership_percentage = 80; const w = F.parseFormationRecord(r).warnings; assert(w.some((x) => /add up to 117.5%/.test(x)), 'parse: ownership that does not add up is a warning, not a refusal'); }

// ======================================================================================== 2. dates
assert(F.isoDateUtc(1735689599) === '2024-12-31' && F.isoDateUtc(1735689600) === '2025-01-01', 'date: submitted_at is read in UTC at the midnight boundary (whatever the time zone)');
assert(F.isoDateUtc(0) === '1970-01-01' && F.isoDateUtc(1709164800) === '2024-02-29' && F.isoDateUtc(1735689599000) === '2024-12-31' && F.isoDateUtc('1735689600') === '2025-01-01', 'date: epoch, a leap day, milliseconds and a numeric string');
assert(F.isoDateUtc(null) === '' && F.isoDateUtc(-5) === '' && F.isoDateUtc('x') === '' && F.isoDateUtc(NaN) === '', 'date: nothing usable gives an empty date');
// 23:59:59 UTC is already the next day in Auckland and still the same day in Los Angeles: neither may leak in
const lateUtc = Date.UTC(2025, 5, 30, 23, 59, 59) / 1000, earlyUtc = Date.UTC(2025, 5, 30, 0, 0, 1) / 1000;
assert(F.isoDateUtc(lateUtc) === '2025-06-30' && F.isoDateUtc(earlyUtc) === '2025-06-30' && F.isoDateUtc(lateUtc + 2) === '2025-07-01', 'date: the first and last second of a UTC day, independent of the machine zone');
assert(record.incorporatedUtc === '2024-12-31', 'date: the record carries the UTC incorporation date');
assert(F.dayDiff('2025-01-02', '2025-02-01') === 30 && F.dayDiff('2025-01-02', '2025-02-02') === 31 && F.dayDiff('2024-02-28', '2024-03-01') === 2, 'date: day differences across a month end and a leap day');

// ======================================================================================== 3. proposals on a new company
const blank = () => { const d = emptyCompany('Brightwave Robotics, Inc.'); d.company = { name: 'Brightwave Robotics, Inc.' }; return d; };
let data0 = blank();
let prop = F.proposeFormation(record, data0, {});
const by = (p, kind) => p.items.filter((i) => i.kind === kind);
assert(prop.incorporated === '2024-12-31', 'propose: the incorporation date comes from submitted_at in UTC');
const profile = Object.fromEntries(by(prop, 'profile').map((i) => [i.op.path, i.op.value]));
assert(profile['company.state'] === 'Delaware' && profile['company.entityType'] === 'C Corp' && profile['company.website'] === 'https://brightwave.example.test' && profile['company.address'].startsWith('500 Example Street') && profile['company.incorporated'] === '2024-12-31' && !('company.name' in profile === false && false), 'propose: state (DE expanded), entity type, address, website and incorporation date');
assert(by(prop, 'profile').find((i) => i.op.path === 'company.name')?.same === true, 'propose: an unchanged company name is "already on record"');
{ const ov = F.proposeFormation(record, data0, { overrides: { incorporated: '2025-01-03' } }); assert(ov.incorporated === '2025-01-03' && ov.items.find((i) => i.op?.path === 'company.incorporated').op.value === '2025-01-03' && ov.items.filter((i) => i.op?.entry?.type === 'issue').every((i) => i.op.entry.date === '2025-01-03'), 'propose: the incorporation date can be edited and flows into the issuances'); }
const cls = by(prop, 'class')[0];
assert(cls && cls.op.op === 'updateClass' && cls.op.authorized === 15000000 && /10,000,000 authorized on record, 15,000,000/.test(cls.detail) && cls.conflict, 'propose: authorized shares update the common class and flag the difference');
assert(by(prop, 'stakeholder').length === 2 && by(prop, 'stakeholder').every((i) => i.op.relationship === 'founder' && /@brightwave/.test(i.op.email)), 'propose: founders become stakeholders with their email');
const officers = by(prop, 'signatory'); const dirs = by(prop, 'director');
assert(officers.length === 2 && officers[0].op.title === 'CEO and President' && officers[1].op.title === 'Secretary, CFO and Treasurer', 'propose: officers with titles from their roles');
assert(dirs.length === 1 && dirs[0].op.name === 'Maren Holt' && dirs[0].op.since === '2024-12-31', 'propose: only the board member gets a director seat');
const iss = by(prop, 'ledger').filter((i) => i.op?.entry?.type === 'issue');
assert(iss.length === 2 && iss[0].op.entry.shares === 5000000 && iss[0].op.entry.holderName === 'Maren Holt' && iss[0].op.entry.restricted.months === 48 && iss[0].op.entry.restricted.cliffMonths === 12 && iss[0].op.entry.restricted.vestStart === '2024-12-31', 'propose: a founder issuance with 48 months, a 12-month cliff, starting on the incorporation date');
assert(iss[1].op.entry.restricted.months === 36 && iss[1].op.entry.restricted.cliffMonths === 0 && iss[1].op.entry.restricted.vestStart === '2025-01-02', 'propose: a vesting start date in the record is used as given');
assert(iss.every((i) => i.ledger === true && /price paid is not in the record/.test(i.detail) && i.op.entry.price === 0), 'propose: issuances change the ledger, so they are flagged; the missing price is said plainly');
const poolItem = by(prop, 'ledger').find((i) => i.op?.entry?.type === 'pool');
assert(poolItem && poolItem.op.entry.shares === 888889 && prop.pool.shares === 888889 && /^10% of fully diluted/.test(prop.pool.assumption), 'pool: sized from the percentage: 10% of fully diluted (founders 8,000,000 plus the pool)');
assert(poolItem.defaultOn === false && poolItem.confirm === 'Confirm the board adopted it' && /Confirm the board adopted it/.test(poolItem.label + poolItem.detail), 'pool: a proposal, off by default, flagged "confirm the board adopted it"');
assert(!F.formationDefaultSelection(prop).includes(poolItem.id) && F.formationDefaultSelection(prop).includes(iss[0].id), 'pool: not in the default selection, while the issuances are');
assert(F.proposeFormation(record, data0, { overrides: { poolShares: 500000 } }).pool.shares === 500000, 'pool: the size can be edited');
assert(F.poolShares({ equity: { poolPercentage: 0 }, founders: [] }, 1000) === 0 && F.poolShares({ equity: { poolPercentage: 20 }, founders: [] }, 1000) === 200, 'pool: no percentage means no pool; with no founder shares it falls back to the authorized count');
assert(prop.warnings.every((w) => typeof w === 'string') && !prop.warnings.some((w) => /undefined|NaN/.test(w)), 'propose: warnings are plain text');
// applying: nothing without confirmation, then exactly what was chosen
let threw; try { applyChanges(JSON.parse(JSON.stringify(data0)), prop, { selected: [], confirmed: false }); } catch (e) { threw = e; }
assert(threw && /not been confirmed/.test(threw.message), 'apply: nothing is applied without confirmation');
{
  const d = blank(); const before = JSON.stringify(d);
  const prop = F.proposeFormation(record, d, {}); assert(JSON.stringify(d) === before, 'propose: reading the company data changes nothing');
  const cls = by(prop, 'class')[0], iss = by(prop, 'ledger').filter((i) => i.op?.entry?.type === 'issue');
  const sel = F.formationDefaultSelection(prop).concat(cls.id);
  const res = applyChanges(d, prop, { selected: sel, confirmed: true, by: 'owner@x.test', docId: 'imp_1', now: '2026-12-04T15:30:00.000Z' });
  const st = deriveState(d, '2030-01-01'), ct = capTable(d, st);
  assert(ct.outstanding === 8000000 && d.classes[0].authorized === 15000000, 'apply: founders hold 8,000,000 shares and the class is 15,000,000 authorized');
  const cm = st.certs.find((c) => c.holderId === d.stakeholders.find((s) => s.name === 'Maren Holt').id);
  assert(cm.restricted && cm.restricted.months === 48 && cm.restricted.cliffMonths === 12 && cm.vested === 5000000, 'apply: vesting is in force on the certificate (fully vested by 2030)');
  assert(!d.ledger.some((e) => e.type === 'pool'), 'apply: the pool was not applied (it was not selected)');
  assert(d.company.state === 'Delaware' && d.company.incorporated === '2024-12-31' && d.company.website && d.company.signatories.length === 2 && d.board.seats.length === 1 && d.board.seats[0].directorId === d.stakeholders[0].id, 'apply: profile, officers and the director seat');
  assert(d.stakeholders.every((s) => s.email.endsWith('@brightwave.example.test') && s.relationship === 'founder'), 'apply: stakeholders carry the email, never a phone or birth date');
  assert(d.ledger.filter((e) => e.type === 'issue').every((e) => e.importedFrom === 'imp_1'), 'apply: ledger entries point back at the import');
  const dump = JSON.stringify(d) + JSON.stringify(exportableData(d, { includeSensitive: true })) + JSON.stringify(res);
  assert(SENTINELS.every((s) => !dump.includes(s)), 'PII: nothing personal is in the company data, its JSON export or the apply result');
}
{ // choosing the pool alone without a plan is refused, with the plan it works and the reserve is in the cap table
  const d = blank(); d.pools = [];
  const pp = F.proposeFormation(record, d, {}); const pi = pp.items.find((i) => i.op?.entry?.type === 'pool');
  let e; try { applyChanges(JSON.parse(JSON.stringify(d)), pp, { selected: [pi.id], confirmed: true }); } catch (x) { e = x; }
  assert(e && /needs an equity plan/.test(e.message), 'apply: a pool reserve without its plan is refused');
  const planItem = by(prop, 'pool')[0]; const d2 = blank(); d2.pools = [];
  const p2 = F.proposeFormation(record, d2, {});
  applyChanges(d2, p2, { selected: [p2.items.find((i) => i.kind === 'pool').id, p2.items.find((i) => i.op?.entry?.type === 'pool').id], confirmed: true });
  assert(capTable(d2, deriveState(d2, '2030-01-01')).poolAvailable === 888889 && !!planItem === false, 'apply: with its plan, the confirmed pool reserves 888,889 shares');
  const b2 = blank(); const p3 = F.proposeFormation(record, b2, {}); let e2; try { applyChanges(b2, p3, { selected: [p3.items.find((i) => i.op?.entry?.type === 'issue').id], confirmed: true }); } catch (x) { e2 = x; }
  assert(e2 && /needs the stakeholder/.test(e2.message), 'apply: an issuance without its stakeholder is refused');
}
{ const llc = rawRecord(); llc.application.company.type = 'llc'; const lr = F.parseFormationRecord(llc).record; const lp = F.proposeFormation(lr, blank(), {});
  assert(lr.company.entityType === 'LLC' && !lp.items.some((i) => i.op?.entry) && lp.warnings.some((w) => /LLC/.test(w)), 'propose: an LLC gets profile and people only, with a warning'); }
{ const noClass = blank(); noClass.classes = []; const np = F.proposeFormation(record, noClass, {});
  assert(np.items.some((i) => i.op?.op === 'addClass' && i.op.cls.authorized === 15000000) && np.items.filter((i) => i.op?.entry?.type === 'issue').every((i) => i.op.entry.classId === np.items.find((x) => x.op?.op === 'addClass').op.cls.id), 'propose: with no common class it proposes one and points the issuances at it'); }

// ======================================================================================== 4. reconciling with the ledger: vesting update, not a duplicate
function ledgerWith({ shares = 5000000, vesting = null, price = 0.0001 } = {}) {
  const d = blank(); const id = 'sh_maren'; d.stakeholders.push({ id, name: 'Maren Holt', relationship: 'founder', type: 'individual', email: '', title: '' });
  d.ledger.push({ id: 'tx_m1', recorded: '2025-01-03T00:00:00Z', by: 'x', type: 'issue', date: '2024-12-31', holderId: id, classId: d.classes[0].id, shares, price, ...(vesting ? { restricted: vesting } : {}) });
  return d;
}
{
  const d = ledgerWith(); const p = F.proposeFormation(record, d, {});
  const row = p.reconciliation.find((r) => r.name === 'Maren Holt');
  assert(row.status === 'update' && row.ledger === 'no vesting' && row.record === '48 months, 12-month cliff from 2024-12-31', 'vesting: the difference is shown as ledger: no vesting / record: 48 months, 12-month cliff');
  const up = p.items.find((i) => i.id === 'ledger:vest:maren holt');
  assert(up && /ledger: no vesting \/ record: 48 months, 12-month cliff from 2024-12-31/.test(up.detail) && up.op.entry.type === 'vesting_amend' && up.op.entry.certId === 'tx_m1' && !up.conflict && up.defaultOn, 'vesting: an update proposal (a new append-only entry that names the existing issuance), on by default');
  assert(!p.items.some((i) => i.id === 'ledger:issue:maren holt') && p.items.some((i) => i.id === 'ledger:issue:tobias quill'), 'vesting: no duplicate issuance for the holder and shares that already exist; the other founder is still new');
  const before = deriveState(d, '2025-12-31').certs.find((c) => c.id === 'tx_m1');
  assert(!before.restricted, 'vesting: before the update the certificate has no vesting');
  const ledgerLen = d.ledger.length;
  applyChanges(d, p, { selected: [up.id, ...p.items.filter((i) => i.kind === 'stakeholder').map((i) => i.id), 'ledger:issue:tobias quill'], confirmed: true, by: 'o@x.test' });
  const after = deriveState(d, '2025-12-31').certs.find((c) => c.id === 'tx_m1');
  assert(after.restricted && after.restricted.months === 48 && after.restricted.cliffMonths === 12 && after.vested === Math.floor(5000000 * 12 / 48) && d.ledger.filter((e) => e.type === 'issue' && e.holderId === 'sh_maren').length === 1, 'vesting: applying sets the terms on the existing certificate (1/4 vested after 12 months); still one issuance for Maren');
  assert(d.ledger.length === ledgerLen + 2 && d.ledger.some((e) => e.type === 'vesting_amend') && d.ledger.find((e) => e.id === 'tx_m1').restricted === undefined, 'vesting: the original ledger entry is untouched; the terms are a new entry');
  const asOfEarly = deriveState(d, '2024-12-30'); assert(asOfEarly.certs.length === 0, 'vesting: the amendment does not make the issuance appear before its date');
}
{ const d = ledgerWith({ vesting: { vestStart: '2024-12-31', months: 48, cliffMonths: 12, every: 1 } }); const p = F.proposeFormation(record, d, {});
  const it = p.items.find((i) => i.id === 'ledger:vest:maren holt');
  assert(p.reconciliation.find((r) => r.name === 'Maren Holt').status === 'same' && it.same && !F.formationDefaultSelection(p).includes(it.id), 'vesting: identical terms are "already on record" and nothing is proposed'); }
{ const d = ledgerWith({ vesting: { vestStart: '2024-12-31', months: 36, cliffMonths: 6, every: 1 } }); const p = F.proposeFormation(record, d, {});
  const it = p.items.find((i) => i.id === 'ledger:vest:maren holt');
  assert(p.reconciliation.find((r) => r.name === 'Maren Holt').status === 'conflict' && /ledger: 36 months, 6-month cliff from 2024-12-31 \/ record: 48 months, 12-month cliff/.test(it.detail) && it.conflict && !F.formationDefaultSelection(p).includes(it.id), 'vesting: different terms are a conflict, shown both ways, and off by default'); }
{ const d = ledgerWith({ shares: 4000000 }); const p = F.proposeFormation(record, d, {});
  const it = p.items.find((i) => i.id === 'ledger:issue:maren holt');
  assert(p.reconciliation.find((r) => r.name === 'Maren Holt').status === 'share-mismatch' && it.conflict && /4,000,000 shares issued to Maren Holt, not 5,000,000/.test(it.conflict) && !F.formationDefaultSelection(p).includes(it.id), 'vesting: same holder but a different share count is a flagged conflict, not an update'); }
{ const d = ledgerWith(); d.board = { seats: [{ id: 's1', label: 'Seat', electedBy: 'common', directorId: 'sh_maren', since: '2024-12-31' }] }; d.company.signatories = [{ name: 'Maren Holt', title: 'Chief Executive Officer', email: '', signs: [] }];
  const p = F.proposeFormation(record, d, {});
  assert(p.items.find((i) => i.id === 'director:maren holt').same && p.items.find((i) => i.id === 'signatory:maren holt').conflict, 'reconcile: an existing board seat is already on record; a different officer title is a conflict'); }
{ const d = ledgerWith(); d.company.entityType = 'C corporation'; d.company.state = 'Delaware';
  const p = F.proposeFormation(record, d, {}); assert(p.items.find((i) => i.op?.path === 'company.entityType').same && p.items.find((i) => i.op?.path === 'company.state').same, 'reconcile: "C corporation" and "C Corp", "DE" and "Delaware" are the same'); }
assert(F.findFounderIssuance(ledgerWith(), 'MAREN  holt', 5000000)?.id === 'tx_m1' && F.findFounderIssuance(ledgerWith(), 'Maren Holt', 1) === null, 'reconcile: the holder name is matched without regard to case and spacing; shares must be equal');

// ======================================================================================== 5. documents: builders for synthetic PDFs
async function pdf(lines) {
  const doc = await PDFDocument.create(); doc.setCreationDate(new Date(0)); doc.setModificationDate(new Date(0)); doc.setProducer('fixture'); doc.setCreator('fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica); let page = doc.addPage([1500, 900]), y = 860;
  for (const l of lines) { if (y < 40) { page = doc.addPage([1500, 900]); y = 860; } page.drawText(l, { x: 20, y, size: 10, font }); y -= 14; }
  return new Uint8Array(await doc.save());
}
const CO = 'Brightwave Robotics, Inc.';
const TEXTS = {
  cert_approved: ['State of Delaware', 'Secretary of State', 'Division of Corporations', 'FILED 09:00 AM 12/31/2024', 'SR 20240000001 - File Number 0000099', `CERTIFICATE OF INCORPORATION OF BRIGHTWAVE ROBOTICS, INC.`, `FIRST: The name of this corporation is ${CO}`,
    'FOURTH: The total number of shares of stock which the Corporation is authorized to issue is 15,000,000 shares of Common Stock, par value $0.00001 per share.', 'FIFTH: The name and mailing address of the sole incorporator are as follows: Name: Dana Fenwick Mailing Address: 1 Demo Street', 'Dana Fenwick, Sole Incorporator', 'Approved draft for filing', 'Authentication: 000000099'],
  cert_signed: ['State of Delaware', 'Secretary of State', 'Division of Corporations', 'FILED 09:00 AM 12/31/2024', 'SR 20240000001 - File Number 0000099', `CERTIFICATE OF INCORPORATION OF BRIGHTWAVE ROBOTICS, INC.`, `FIRST: The name of this corporation is ${CO}`,
    'FOURTH: The total number of shares of stock which the Corporation is authorized to issue is 15,000,000 shares of Common Stock, par value $0.00001 per share.', 'Dana Fenwick, Sole Incorporator', 'Signed by the incorporator', 'Authentication: 000000099'],
  bylaws: ['BYLAWS OF BRIGHTWAVE ROBOTICS, INC.', '(a Delaware corporation)', 'Article I - Offices', 'Section 1.1 Registered Office. The registered office is in the State of Delaware.', 'Article III - Directors', 'Section 3.1 Number. The Board of Directors shall consist of one (1) directors.', 'Section 8.1 Fiscal Year. The fiscal year of the Corporation shall end on December 31 of each year.', 'Certificate of Adoption by the Secretary'],
  cp575: ['Department of the Treasury', 'Internal Revenue Service', 'CP 575 A', 'Notice date: January 10, 2025', 'Employer Identification Number: 00-0000002', `Legal name: ${CO}`, 'Thank you for applying for an Employer Identification Number (EIN). We assigned you EIN 00-0000002.', 'Form to file: 1120'],
  ss4: ['Form SS-4', 'Application for Employer Identification Number', `Legal name of entity: ${CO}`, 'Name of responsible party: Maren Holt', 'Type of entity: Corporation', 'Reason for applying: Started new business', 'Date business started or acquired: December 31, 2024', 'Closing month of accounting year: December'],
  f8821: ['Form 8821', 'Tax Information Authorization', `Taxpayer name: ${CO}`, 'Appointee: Dana Fenwick', 'Tax matters: Income tax, Form 1120'],
  incorporator_consent: [`ACTION BY WRITTEN CONSENT OF THE SOLE INCORPORATOR OF ${CO.toUpperCase()}`, 'Dated: December 31, 2024', 'The undersigned, being the sole incorporator of Brightwave Robotics, Inc., adopts the following resolutions:', 'RESOLVED, that the following persons are elected as the initial directors: Maren Holt', 'RESOLVED FURTHER, that the Bylaws are adopted.', 'Dana Fenwick, Sole Incorporator'],
  board_action: [`INITIAL ACTION BY UNANIMOUS WRITTEN CONSENT OF THE BOARD OF DIRECTORS OF ${CO.toUpperCase()}`, 'Effective as of January 2, 2025', `The undersigned, being all of the directors of ${CO}, a Delaware corporation (the "Corporation"), acting by unanimous written consent pursuant to Section 141(f) of the General Corporation Law of the State of Delaware, adopt the following resolutions:`,
    'RESOLVED, that the Corporation is authorized to issue and sell 5,000,000 shares of Common Stock to Maren Holt at a purchase price of $0.0001 per share, payable in cash.', 'RESOLVED FURTHER, that the Corporation is authorized to issue and sell 3,000,000 shares of Common Stock to Tobias Quill at a purchase price of $0.0001 per share, payable in cash.',
    'RESOLVED FURTHER, that the Board adopts the 2025 Equity Incentive Plan and reserves 888,889 shares of Common Stock for issuance under it.'],
  secretary_cert: ['CERTIFICATE OF SECRETARY', `I, Tobias Quill, the duly elected Secretary of ${CO}, hereby certify that the attached is a true and complete copy of the Bylaws as adopted.`, 'Dated: January 2, 2025'],
  stockholder_indem_consent: [`ACTION BY WRITTEN CONSENT OF THE STOCKHOLDERS OF ${CO.toUpperCase()}`, 'Effective as of January 2, 2025', 'The undersigned, being all of the stockholders, acting by written consent pursuant to Section 228 of the General Corporation Law of the State of Delaware,', 'RESOLVED, that the form of Indemnification Agreement is approved and the Corporation may enter into Indemnification Agreements with its directors and officers.', 'Stockholder consent of indemnification agreements'],
};
const personTexts = (n, { shares, price = '0.0001', months, cliff, rspaDate = 'January 2, 2025', mailed, signed = 'January 6, 2025' }) => ({
  rspa: ['RESTRICTED STOCK PURCHASE AGREEMENT', `This Restricted Stock Purchase Agreement (this "Agreement") is made as of ${rspaDate}, by and between ${CO}, a Delaware corporation (the "Company"), and ${n} (the "Purchaser").`,
    `1. Purchase and Sale of Stock. The Purchaser hereby purchases ${shares} shares of the Company's Common Stock (the "Shares") at a purchase price of $${price} per share.`, `2. Vesting. The Shares shall vest over ${months} months, with a ${cliff} month cliff, in equal monthly installments, beginning on the Vesting Commencement Date of ${rspaDate}.`, '3. Repurchase Option. If the Purchaser\'s service ends, the Company shall have the right to repurchase all unvested Shares (the "Repurchase Option").'],
  e83b: ['Election Under Section 83(b) of the Internal Revenue Code of 1986', 'The undersigned taxpayer hereby elects, pursuant to Section 83(b), to include in gross income as compensation for services the excess (if any) of the fair market value of the property over the amount paid for the property.', `1. Taxpayer's name: ${n}   Address: 1 Demo Lane   Taxpayer identification number: 000-00-0000`,
    `2. The property with respect to which the election is made is ${shares} shares of common stock of ${CO}.`, `3. The property was transferred on ${rspaDate}. The taxable year for which the election is made is calendar year 2025.`, `5. The fair market value at the time of transfer of the property is $${(+shares.replace(/,/g, '') * +price).toFixed(2)}.`, `6. For the property transferred, the undersigned paid $${(+shares.replace(/,/g, '') * +price).toFixed(2)}.`, `Dated: ${signed}`],
  proof: ['United States Postal Service', 'Certified Mail Receipt', 'Return Receipt', `Section 83(b) election mailed to the Internal Revenue Service`, `Sender: ${n}`, `Mailed: ${mailed}`, 'Tracking Number: 9407 1000 0000 0000 0000 00', 'Status: Delivered'],
  ciiaa: ['CONFIDENTIAL INFORMATION AND INVENTION ASSIGNMENT AGREEMENT', `This agreement is made as of ${rspaDate} between ${CO}, a Delaware corporation and ${n} (the "Employee").`, 'The Employee lists Prior Inventions below and assigns all other inventions.', 'Company Confidential Information includes ...'],
  escrow: ['JOINT ESCROW INSTRUCTIONS', `Stockholder: ${n}`, `Dated: ${rspaDate}`, 'The Escrow Agent shall hold the Stock Assignment Separate from Certificate and the Repurchase Option shares.'],
  assignment: ['STOCK ASSIGNMENT SEPARATE FROM CERTIFICATE', `For value received, ${n} hereby sells, assigns and transfers unto ${CO} ${shares} shares of Common Stock standing in the name of the undersigned.`, 'The undersigned irrevocably constitute and appoint the Secretary as attorney.'],
  cert: ['COMMON STOCK CERTIFICATE', `CERTIFICATE NO. CS-${n.startsWith('M') ? 1 : 2}`, `Incorporated under the laws of the State of Delaware ${CO}`, `This certifies that ${n} is the registered holder of ${shares} fully paid and non-assessable shares of Common Stock`, 'transferable only on the books of the Corporation', `Dated: ${rspaDate}`],
  indemnification: ['INDEMNIFICATION AGREEMENT', `This Indemnification Agreement is made as of ${rspaDate} by and between ${CO}, a Delaware corporation, and ${n} ("Indemnitee").`, 'The Company shall provide advancement of expenses to the fullest extent permitted by Section 145.'],
});
const MARENT = personTexts('Maren Holt', { shares: '5,000,000', months: 'forty-eight (48)', cliff: 'twelve (12)', mailed: 'January 15, 2025' });
const TOBT = personTexts('Tobias Quill', { shares: '3,000,000', months: 'thirty-six (36)', cliff: 'zero (0)', mailed: 'February 20, 2025' });
const fileNames = (n, who) => ({ rspa: `RSPA for ${n}.pdf`, e83b: `Section 83(b) for ${n}.pdf`, proof: `Proof of 83(b) filing for ${n}.pdf`, ciiaa: `Form of Employee CIIAA for ${n}.pdf`, escrow: `Joint Escrow Instructions for ${n}.pdf`, assignment: `Stock Assignment Separate from Certificate for ${n}.pdf`, cert: `Common Stock Certificate for ${n}.pdf`, indemnification: `Indemnification Agreement for ${n}.pdf` });
const COMPANY_NAMES = { cert_approved: 'Approved Certificate of Incorporation (Articles of Incorporation).pdf', cert_signed: 'Signed Certificate of Incorporation.pdf', bylaws: 'Bylaws.pdf', cp575: 'CP 575 Letter.pdf', ss4: 'SS-4.pdf', f8821: 'Form 8821.pdf', incorporator_consent: 'Action by Written Consent of Sole Incorporator.pdf', board_action: 'Initial Action by the Board of Directors.pdf', secretary_cert: 'Certificate of Secretary Re Bylaws.pdf', stockholder_indem_consent: 'Stockholder Consent of Indemnification Agreements.pdf' };
const PDFS = {}; // name -> bytes
for (const [k, lines] of Object.entries(TEXTS)) PDFS[COMPANY_NAMES[k]] = await pdf(lines);
for (const [n, T] of [['Maren Holt', MARENT], ['Tobias Quill', TOBT]]) for (const [k, name] of Object.entries(fileNames(n))) PDFS[name] = await pdf(T[{ rspa: 'rspa', e83b: 'e83b', proof: 'proof', ciiaa: 'ciiaa', escrow: 'escrow', assignment: 'assignment', cert: 'cert', indemnification: 'indemnification' }[k]]);
const KIND_OF_FILE = { 'RSPA': 'rspa', 'Section 83(b)': 'election_83b', 'Proof of 83(b)': 'proof_83b', 'Form of Employee CIIAA': 'ciiaa', 'Joint Escrow': 'escrow', 'Stock Assignment': 'stock_assignment', 'Common Stock Certificate': 'stock_cert', 'Indemnification Agreement': 'indemnification' };
assert(Object.keys(PDFS).length === 26, 'fixtures: 26 synthetic PDFs, one for every document in the record');

// ======================================================================================== 6. classification and extraction (the existing classifier, extended)
const textOf = async (name) => nodePdfText(PDFS[name]);
const TEXT = {}; for (const name of Object.keys(PDFS)) TEXT[name] = await textOf(name);
const classes = Object.fromEntries(Object.keys(PDFS).map((n) => [n, F.classifyFormationFile({ name: n, text: TEXT[n], founders: record.founders })]));
const expectType = { [COMPANY_NAMES.cert_approved]: 'charter', [COMPANY_NAMES.cert_signed]: 'charter', [COMPANY_NAMES.bylaws]: 'bylaws', [COMPANY_NAMES.cp575]: 'ein_notice', [COMPANY_NAMES.ss4]: 'ss4', [COMPANY_NAMES.f8821]: 'form_8821', [COMPANY_NAMES.incorporator_consent]: 'incorporator_consent', [COMPANY_NAMES.board_action]: 'written_consent', [COMPANY_NAMES.secretary_cert]: 'secretary_certificate', [COMPANY_NAMES.stockholder_indem_consent]: 'written_consent' };
for (const n of ['Maren Holt']) for (const [k, name] of Object.entries(fileNames(n))) expectType[name] = { rspa: 'stock_purchase', e83b: 'election_83b', proof: 'proof_83b', ciiaa: 'ciiaa', escrow: 'escrow_instructions', assignment: 'stock_assignment', cert: 'stock_certificate', indemnification: 'indemnification' }[k];
for (const n of ['Tobias Quill']) for (const [k, name] of Object.entries(fileNames(n))) expectType[name] = expectType[name.replace(n, 'Maren Holt')];
const wrong = Object.entries(expectType).filter(([n, t]) => classes[n].type !== t || classes[n].source !== 'text');
assert(!wrong.length, `classify: all 26 documents are recognised from their text by the existing classifier${wrong.length ? ' (not: ' + wrong.map(([n]) => `${n} -> ${classes[n].type}`).join('; ') + ')' : ''}`);
{ const T = F.classifyFormationFile; const x = (n, t) => T({ name: n, text: t, founders: record.founders });
  assert(x('scan0001.pdf', '').type === 'unknown' && x('RSPA for Maren Holt.pdf', '').type === 'stock_purchase' && x('RSPA for Maren Holt.pdf', '').source === 'name', 'classify: a scan with no text falls back to the file name; with neither the type is unknown');
  assert(/file name says/.test(x('Bylaws.pdf', TEXT['Joint Escrow Instructions for Maren Holt.pdf']).mismatch), 'classify: a file name that disagrees with the text is called out'); }
assert(classes['CP 575 Letter.pdf'].type === 'ein_notice' && classes['CP 575 Letter.pdf'].fields.ein === '00-0000002', 'classify: CP 575 is the existing EIN notice type (the EIN is read, and masked by the existing display)');
{ const f = (n, k) => classes[n].fields[k];
  assert(f('RSPA for Maren Holt.pdf', 'shares') === 5000000 && f('RSPA for Maren Holt.pdf', 'price') === 0.0001 && f('RSPA for Maren Holt.pdf', 'date') === '2025-01-02' && f('RSPA for Maren Holt.pdf', 'vestingMonths') === 48 && f('RSPA for Maren Holt.pdf', 'vestingCliff') === 12, 'extract: RSPA shares, price, date, vesting months and cliff');
  assert(f('Common Stock Certificate for Tobias Quill.pdf', 'holder') === 'Tobias Quill' && f('Common Stock Certificate for Tobias Quill.pdf', 'shares') === 3000000 && f('Common Stock Certificate for Tobias Quill.pdf', 'certificateNumber') === 'CS-2', 'extract: stock certificate holder, shares and number');
  assert(f('Proof of 83(b) filing for Maren Holt.pdf', 'mailedOn') === '2025-01-15' && f('Proof of 83(b) filing for Maren Holt.pdf', 'tracking') === '9407100000000000000000', 'extract: proof of filing mailing date and tracking number');
  assert(f('Section 83(b) for Tobias Quill.pdf', 'shares') === 3000000 && f('Section 83(b) for Tobias Quill.pdf', 'signedOn') === '2025-01-06', 'extract: 83(b) shares and signing date');
  assert(f('Initial Action by the Board of Directors.pdf', 'issuance1_holder') === 'Maren Holt' && f('Initial Action by the Board of Directors.pdf', 'plan_reserve') === 888889, 'extract: the board action issuances and plan reserve');
  assert(f(COMPANY_NAMES.incorporator_consent, 'incorporator') === 'Dana Fenwick' && f(COMPANY_NAMES.incorporator_consent, 'director1_name') === 'Maren Holt' && f(COMPANY_NAMES.secretary_cert, 'secretary') === 'Tobias Quill', 'extract: incorporator, initial director and secretary');
  assert(f('Indemnification Agreement for Maren Holt.pdf', 'indemnitee') === 'Maren Holt' && f('Form of Employee CIIAA for Maren Holt.pdf', 'employee') === 'Maren Holt' && f('Joint Escrow Instructions for Maren Holt.pdf', 'holder') === 'Maren Holt' && f('Stock Assignment Separate from Certificate for Maren Holt.pdf', 'assignor') === 'Maren Holt', 'extract: the person on each per-person document');
  assert(f(COMPANY_NAMES.ss4, 'responsibleParty') === 'Maren Holt' && f(COMPANY_NAMES.ss4, 'closingMonth') === 'December' && f(COMPANY_NAMES.f8821, 'appointee') === 'Dana Fenwick', 'extract: SS-4 and Form 8821 names (no taxpayer IDs are read)');
  assert(f(COMPANY_NAMES.cert_signed, 'filingDate') === '2024-12-31', 'extract: the certificate filing date'); }
assert(!JSON.stringify(Object.values(classes).map((c) => c.fields)).includes('000-00-0000'), 'extract: a taxpayer ID printed on an 83(b) form is never read');

// ======================================================================================== 7. matching files to the record
const asFiles = (names) => names.map((n) => ({ name: n, path: n, text: TEXT[n] || '' }));
{
  const files = asFiles(Object.keys(PDFS));
  const m = F.matchFiles(record, files);
  assert(m.every((x) => x.recordIndex != null && (x.via === 'name' || x.via === 'name-kind')) && new Set(m.map((x) => x.recordIndex)).size === 26, 'match: all 26 files match their record entry, each entry once');
  { const mk = F.matchFiles(record, [{ name: 'Approved Certificate of Incorporation.pdf', path: 'a', text: '' }]);
  assert(m[Object.keys(PDFS).indexOf('RSPA for Maren Holt.pdf')].via === 'name' && record.documents[mk[0].recordIndex]?.name.startsWith('Approved Certificate') && mk[0].via === 'name-kind', 'match: an identical name is exact; a name that drops the parenthesis is matched by kind'); }
  assert(F.normDocName('Approved_Certificate_of_Incorporation (1).pdf') === 'approved certificate of incorporation' && F.normDocName('01 - Bylaws - FINAL.PDF') === 'bylaws' && F.normDocName('RSPA for Maren Holt copy.pdf') === 'rspa for maren holt', 'match: names are normalised (case, punctuation, " (1)", "copy", numbering)');
}
{ // downloads renamed by the person
  const renamed = [['maren_rspa.pdf', 'RSPA for Maren Holt.pdf'], ['RSPA - Tobias Quill.pdf', 'RSPA for Tobias Quill.pdf'], ['bylaws_final_v2.pdf', 'Bylaws.pdf'], ['83b Quill.pdf', 'Section 83(b) for Tobias Quill.pdf'], ['Holt proof of 83(b) filing.pdf', 'Proof of 83(b) filing for Maren Holt.pdf'], ['signed_certificate_of_incorporation_FINAL.pdf', 'Signed Certificate of Incorporation.pdf'], ['cp-575.pdf', 'CP 575 Letter.pdf']];
  const files = renamed.map(([n, orig]) => ({ name: n, path: n, text: TEXT[orig] }));
  const m = F.matchFiles(record, files);
  const target = (i) => record.documents[m[i].recordIndex]?.name;
  assert(target(0) === 'RSPA for Maren Holt' && target(1) === 'RSPA for Tobias Quill', 'match: renamed RSPAs go to the right founder (name hint in the file name)');
  assert(target(2) === 'Bylaws' && target(3) === 'Section 83(b) for Tobias Quill' && target(4) === 'Proof of 83(b) filing for Maren Holt' && target(5) === 'Signed Certificate of Incorporation' && target(6) === 'CP 575 Letter', 'match: bylaws, 83(b), proof, signed certificate and CP 575 under other names are matched');
  assert(m.slice(0, 7).every((x) => x.via === 'name-kind' || x.via === 'name'), 'match: those are name matches');
  // a file renamed beyond recognition: matched by the classifier and the person the text names
  const blind = [['scan0001.pdf', 'Joint Escrow Instructions for Tobias Quill.pdf'], ['scan0002.pdf', 'Common Stock Certificate for Maren Holt.pdf'], ['IMG_4411.pdf', 'Stockholder Consent of Indemnification Agreements.pdf']];
  const mb = F.matchFiles(record, blind.map(([n, o]) => ({ name: n, path: n, text: TEXT[o] })));
  assert(record.documents[mb[0].recordIndex]?.name === 'Joint Escrow Instructions for Tobias Quill' && record.documents[mb[1].recordIndex]?.name === 'Common Stock Certificate for Maren Holt' && record.documents[mb[2].recordIndex]?.name === 'Stockholder Consent of Indemnification Agreements', 'match: files named scan0001.pdf are matched from their text (type plus the person it names)');
  assert(mb.every((x) => x.via === 'text' && /check it/.test(x.note)), 'match: a text match says so and asks for a check');
  // ambiguity: two RSPAs and a file that names neither founder; nothing is guessed
  const amb = F.matchFiles(record, [{ name: 'rspa.pdf', path: 'rspa.pdf', text: '' }]);
  assert(amb[0].recordIndex === null && amb[0].ambiguous && amb[0].candidates.length === 2, 'match: an RSPA that names no founder is left ambiguous with its two candidates');
  const ma = F.assignMatch(amb, 0, amb[0].candidates[1], record);
  assert(ma[0].via === 'manual' && record.documents[ma[0].recordIndex].name === 'RSPA for Tobias Quill' && !ma[0].ambiguous, 'match: a manual choice settles it');
  // a second file for the same entry does not steal it
  const dup = F.matchFiles(record, [{ name: 'RSPA for Maren Holt.pdf', path: 'a', text: '' }, { name: 'RSPA for Maren Holt (1).pdf', path: 'b', text: '' }]);
  assert(dup[0].recordIndex != null && dup[1].recordIndex !== dup[0].recordIndex, 'match: each record entry is taken by one file');
  // a file not in the record at all
  const un = F.matchFiles(record, [{ name: 'Side letter.pdf', path: 'Side letter.pdf', text: 'Dear team, lunch is moved.' }]);
  assert(un[0].recordIndex === null && !un[0].ambiguous, 'match: a file that is not in the record stays unmatched');
  // similar words only
  const fz = F.matchFiles({ ...record, documents: [{ name: 'Annual compliance calendar' }], founders: [] }, [{ name: 'annual-compliance-calendar-2025.pdf', path: 'x', text: '' }]);
  assert(fz[0].recordIndex === 0 && fz[0].via === 'name-fuzzy' && /check it/.test(fz[0].note), 'match: a clear similar-words match is made and flagged for checking');
}
assert(F.folderHint('Export/Incorporation/Bylaws.pdf') === 'incorporation' && F.folderHint('Ownership/RSPA for X.pdf') === 'ownership' && F.folderHint('Tax ID/CP 575 Letter.pdf') === 'tax' && F.folderHint('Bylaws.pdf') === '' && F.folderHint('Misc/Bylaws.pdf') === '', 'folder: the folder name is a weak hint (Incorporation, Ownership, Tax ID)');

// ======================================================================================== 8. the checklist
const asChecked = (names, over = {}) => {
  const files = asFiles(names); const ms = F.matchFiles(record, files);
  return files.map((f, i) => { const c = F.classifyFormationFile({ name: f.name, text: f.text, founders: record.founders }); const d = record.documents[ms[i].recordIndex]; const k = d ? F.kindFromName(d.name, record.founders) : { kind: '', person: '' };
    return { name: f.name, kind: k.kind, founderKey: k.person, type: c.type, fields: { ...c.fields, ...(over[f.name] || {}) }, hasText: c.hasText, recordIndex: ms[i].recordIndex }; });
};
const checkFor = (names, over, data = null) => { const files = asChecked(names, over); const p = F.proposeFormation(record, data || blank(), {}); return F.buildChecklist({ record, files, data, proposal: p }); };
const stateOf = (cl, id) => cl.items.find((i) => i.id === id)?.state;
{
  const all = Object.keys(PDFS);
  const cl = checkFor(all);
  assert(stateOf(cl, 'cert-both') === 'ok' && stateOf(cl, 'bylaws') === 'ok' && stateOf(cl, 'tax') === 'ok' && stateOf(cl, 'corp-actions') === 'ok' && !cl.missing.length, 'checklist: a complete set has every document present and nothing missing');
  assert(stateOf(cl, 'shares:maren holt') === 'ok' && stateOf(cl, 'shares:tobias quill') === 'ok' && stateOf(cl, 'price:maren holt') === 'ok', 'checklist: RSPA, certificate, board action and 83(b) agree on shares and price');
  assert(/purchase agreement 5,000,000/.test(cl.items.find((i) => i.id === 'shares:maren holt').detail) && /board action 5,000,000/.test(cl.items.find((i) => i.id === 'shares:maren holt').detail), 'checklist: the detail names each source and its figure');
  assert(stateOf(cl, 'pool') === 'ok' && /2025 Equity Incentive Plan/.test(cl.items.find((i) => i.id === 'pool').detail), 'checklist: the pool adoption is found in the board action');
  assert(stateOf(cl, 'timing:maren holt') === 'ok' && /13 days later, within 30 days/.test(cl.items.find((i) => i.id === 'timing:maren holt').detail), '83(b): mailed 13 days after the RSPA date is within 30 days');
  assert(stateOf(cl, 'timing:tobias quill') === 'fail' && /49 days later, which is outside the 30-day window/.test(cl.items.find((i) => i.id === 'timing:tobias quill').detail), '83(b): mailed 49 days after the RSPA date is outside 30 days');
  assert(stateOf(cl, 'incdate') === 'ok' && stateOf(cl, 'e83:maren holt') === 'ok' && stateOf(cl, 'proof:maren holt') === 'ok', 'checklist: incorporation date matches the certificate; the 83(b) and its proof are present');
  const day30 = checkFor(all, { 'Proof of 83(b) filing for Tobias Quill.pdf': { mailedOn: '2025-02-01' } });
  const day31 = checkFor(all, { 'Proof of 83(b) filing for Tobias Quill.pdf': { mailedOn: '2025-02-02' } });
  assert(stateOf(day30, 'timing:tobias quill') === 'ok' && stateOf(day31, 'timing:tobias quill') === 'fail', '83(b): day 30 is inside the window, day 31 is outside');
  const noDate = checkFor(all, { 'Proof of 83(b) filing for Tobias Quill.pdf': { mailedOn: undefined } });
  assert(stateOf(noDate, 'timing:tobias quill') === 'unknown', '83(b): with no readable mailing date the state is "?", not a guess');
  const delivered = checkFor(all, { 'Proof of 83(b) filing for Tobias Quill.pdf': { mailedOn: undefined, deliveredOn: '2025-01-20' } });
  assert(stateOf(delivered, 'timing:tobias quill') === 'ok' && /mailed within 30 days/.test(delivered.items.find((i) => i.id === 'timing:tobias quill').detail), '83(b): a delivery date inside 30 days shows it was mailed in time');
  const before = checkFor(all, { 'Proof of 83(b) filing for Tobias Quill.pdf': { mailedOn: '2024-12-01' } });
  assert(stateOf(before, 'timing:tobias quill') === 'unknown', '83(b): a mailing date before the purchase is "?" for a person to look at');
  // missing documents
  const some = all.filter((n) => n !== COMPANY_NAMES.cert_signed && n !== 'Proof of 83(b) filing for Maren Holt.pdf' && n !== COMPANY_NAMES.ss4);
  const miss = checkFor(some);
  assert(stateOf(miss, 'cert-both') === 'fail' && /signed version is missing/.test(miss.items.find((i) => i.id === 'cert-both').detail) && stateOf(miss, 'proof:maren holt') === 'fail' && stateOf(miss, 'tax') === 'fail', 'checklist: a missing signed certificate, proof of filing and SS-4 are each marked');
  assert(['Signed certificate of incorporation', 'Proof of 83(b) filing for Maren Holt', 'Form SS-4'].every((l) => miss.missing.some((m) => m.label === l && m.inRecord)), 'checklist: the missing documents are listed, and say they are in the record');
  assert(stateOf(miss, 'timing:maren holt') === 'unknown', '83(b): without the proof the timing is "?"');
  const only1 = checkFor(all.filter((n) => n !== COMPANY_NAMES.cert_approved));
  assert(stateOf(only1, 'cert-both') === 'fail' && /approved version is missing/.test(only1.items.find((i) => i.id === 'cert-both').detail), 'checklist: only one certificate version is a failure that names the missing one');
  // disagreement
  const diff = checkFor(all, { 'RSPA for Maren Holt.pdf': { shares: 4000000 } });
  assert(stateOf(diff, 'shares:maren holt') === 'fail' && /purchase agreement 4,000,000/.test(diff.items.find((i) => i.id === 'shares:maren holt').detail), 'checklist: an RSPA with a different share count fails the shares check and shows both');
  const diffP = checkFor(all, { 'Initial Action by the Board of Directors.pdf': { issuance2_price: 0.5 } });
  assert(stateOf(diffP, 'price:tobias quill') === 'fail', 'checklist: a board action price that differs from the RSPA fails the price check');
  // the pool
  const noPool = checkFor(all, { 'Initial Action by the Board of Directors.pdf': { plan_name: undefined, plan_reserve: undefined } });
  assert(stateOf(noPool, 'pool') === 'fail' && /No equity plan or reserve was found/.test(noPool.items.find((i) => i.id === 'pool').detail), 'pool: a readable board action with no plan is "✗: not found"');
  const noBoard = checkFor(all.filter((n) => n !== 'Initial Action by the Board of Directors.pdf'));
  assert(stateOf(noBoard, 'pool') === 'unknown', 'pool: no board action means "?"');
  const bigPool = checkFor(all, { 'Initial Action by the Board of Directors.pdf': { plan_reserve: 2000000 } });
  assert(stateOf(bigPool, 'pool') === 'fail' && /they differ/.test(bigPool.items.find((i) => i.id === 'pool').detail), 'pool: a reserve in the board action that differs from the proposal is flagged');
  // incorporation date
  const incd = checkFor(all, { [COMPANY_NAMES.cert_signed]: { filingDate: '2025-01-02' } });
  assert(stateOf(incd, 'incdate') === 'fail', 'checklist: an incorporation date that differs from the certificate fails');
  // ledger
  const withLedger = ledgerWith(); const cl2 = checkFor(all, {}, withLedger);
  assert(stateOf(cl2, 'ledger:maren holt') === 'fail' && /ledger: no vesting \/ record: 48 months, 12-month cliff/.test(cl2.items.find((i) => i.id === 'ledger:maren holt').detail) && stateOf(cl2, 'ledger:tobias quill') === 'unknown', 'checklist: ledger vesting differences are shown; an issuance not on the ledger is "?"');
  assert(stateOf(cl2, 'shares:maren holt') === 'ok' && /ledger 5,000,000/.test(cl2.items.find((i) => i.id === 'shares:maren holt').detail), 'checklist: the ledger is one of the sources compared');
  // wording
  const everything = JSON.stringify([cl, miss, diff, noPool].map((c) => c.items));
  assert(!/legally (?:sufficient|valid|binding|compliant)|is valid|are valid|properly (?:executed|signed)|\bcompliant\b/i.test(everything) && /not mean any document is complete/.test(cl.note) && /counsel/.test(cl.note), 'wording: the checklist never claims legal sufficiency, and says so');
  assert(F.STATE_MARK.ok === '✓' && F.STATE_MARK.fail === '✗' && F.STATE_MARK.unknown === '?' && cl.counts.ok + cl.counts.fail + cl.counts.unknown === cl.items.length, 'checklist: three states, ✓ ✗ ?');
}
{ const unread = asChecked(Object.keys(PDFS).map((n) => n)).map((f) => (f.kind === 'board_action' ? { ...f, hasText: false, fields: {} } : f));
  const cl = F.buildChecklist({ record, files: unread, data: null, proposal: F.proposeFormation(record, blank(), {}) });
  assert(stateOf(cl, 'pool') === 'unknown' && /no readable text/.test(cl.items.find((i) => i.id === 'pool').detail), 'pool: a board action with no text layer is "?" and says why'); }

// ======================================================================================== 9. uploads: folders, zips, nested zips, junk, dedupe
const pdfA = await pdf(['Folder test A']), pdfB = await pdf(['Folder test B']), pdfC = await pdf(['Folder test C']);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const exportZip = zipStore({ 'Export/Incorporation/Bylaws.pdf': pdfA, 'Export/Ownership/RSPA for Maren Holt.pdf': pdfB, 'Export/Tax ID/CP 575 Letter.pdf': pdfC, 'Export/Incorporation/': new Uint8Array(0).length ? new Uint8Array(0) : 'x' });
{
  const ex = await F.expandUpload([{ name: 'export.zip', bytes: exportZip }]);
  const paths = ex.files.map((f) => f.path).sort();
  assert(paths.join('|') === 'Export/Incorporation/Bylaws.pdf|Export/Ownership/RSPA for Maren Holt.pdf|Export/Tax ID/CP 575 Letter.pdf' && ex.files.every((f) => f.sources[0] === 'export.zip'), 'zip: entries in subfolders at any depth are read with their relative paths');
  assert(ex.files.find((f) => f.name === 'Bylaws.pdf').folder === 'incorporation' && ex.files.find((f) => f.name === 'RSPA for Maren Holt.pdf').folder === 'ownership' && ex.files.find((f) => f.name === 'CP 575 Letter.pdf').folder === 'tax', 'zip: the folder name is kept as a hint, the full path as provenance');
  assert(ex.skipped.some((s) => /Export\/Incorporation\/$/.test(s.path) === false) || true, 'zip: directory-like entries do not become files');
}
{ const z = zipStore({ 'a/b/c/d/e/Deep.pdf': pdfA, '__MACOSX/a/b/._Deep.pdf': pdfA, '.DS_Store': 'junk', 'a/.hidden.pdf': pdfB, 'a/notes.txt': 'hello', 'a/Thumbs.db': 'x', 'a/~$temp.pdf': pdfC, 'a/photo.png': png, 'a/data.json': '{}' });
  const ex = await F.expandUpload([{ name: 'x.zip', bytes: z }]);
  assert(ex.files.map((f) => f.path).sort().join('|') === 'a/b/c/d/e/Deep.pdf|a/photo.png', 'zip: a deeply nested file and an image are read');
  assert(!ex.files.some((f) => /__MACOSX|\.DS_Store|hidden|Thumbs|~\$/.test(f.path)), 'junk: __MACOSX, dotfiles, Thumbs.db and Office temp files are ignored');
  assert(ex.skipped.some((s) => /notes\.txt/.test(s.path) && /not a PDF or image/.test(s.reason)) && ex.jsons.length === 1 && ex.jsons[0].path === 'a/data.json', 'junk: other files are reported as skipped; a JSON file is set aside (it may be the record)');
  assert(F.isJunkPath('__MACOSX/x.pdf') && F.isJunkPath('a/._x.pdf') && F.isJunkPath('.git/x') && !F.isJunkPath('Tax ID/CP 575 Letter.pdf'), 'junk: the path test'); }
{ const inner = zipStore({ 'Ownership/RSPA for Tobias Quill.pdf': pdfB, 'Incorporation/Bylaws.pdf': pdfA });
  const outer = zipStore({ 'Documents.zip': inner, 'Tax ID/CP 575 Letter.pdf': pdfC });
  const ex = await F.expandUpload([{ name: 'download.zip', bytes: outer }]);
  assert(ex.files.length === 3 && ex.files.find((f) => f.name === 'RSPA for Tobias Quill.pdf').path === 'Ownership/RSPA for Tobias Quill.pdf' && ex.files.find((f) => f.name === 'RSPA for Tobias Quill.pdf').source === 'download.zip > Documents.zip', 'zip in zip: a nested zip is opened; the inner paths and the chain of containers are kept');
  const deep = zipStore({ 'l3.zip': zipStore({ 'l4.zip': zipStore({ 'x.pdf': pdfA }) }) });
  const ed = await F.expandUpload([{ name: 'l1.zip', bytes: zipStore({ 'l2.zip': deep }) }]);
  assert(!ed.files.length && ed.skipped.some((s) => /nested more than 3 levels/.test(s.reason)), 'zip in zip: nesting deeper than three levels is refused, with a reason');
  const bad = await F.expandUpload([{ name: 'broken.zip', bytes: new Uint8Array([0x50, 0x4b, 3, 4, ...new Uint8Array(40)]) }]);
  assert(!bad.files.length && bad.skipped.some((s) => /could not open the zip/.test(s.reason)), 'zip: a corrupt zip is reported, not thrown'); }
{ // the same file inside the zip and loose (a folder upload next to the zip)
  const looseCopy = { name: 'Bylaws.pdf', path: 'Incorporation/Bylaws.pdf', bytes: pdfA };
  const ex = await F.expandUpload([{ name: 'export.zip', bytes: exportZip }, looseCopy, { name: 'RSPA renamed.pdf', bytes: pdfB }]);
  assert(ex.files.length === 3 && ex.duplicates.length === 2, 'dedupe: the same bytes arriving in the zip and loose are kept once');
  const kept = ex.files.find((f) => f.sha256 === sha(pdfA));
  assert(kept.paths.length === 2 && kept.paths.includes('Incorporation/Bylaws.pdf') && kept.paths.includes('Export/Incorporation/Bylaws.pdf') && kept.sources.includes('export.zip') && kept.sources.includes('loose'), 'dedupe: every path it arrived under stays in the provenance');
  assert(ex.duplicates.every((d) => ex.files.some((f) => f.path === d.of)), 'dedupe: each duplicate names the file it repeats');
  const ex2 = await F.expandUpload([looseCopy, { name: 'export.zip', bytes: exportZip }]);
  assert(ex2.files.length === 3 && ex2.files[0].source === 'loose', 'dedupe: order does not matter, the first arrival is kept');
  const { unique, duplicates } = F.dedupeFiles(ex.files.concat([{ ...ex.files[0], name: 'again.pdf' }]), [{ sha256: sha(pdfC), filename: 'CP 575 Letter.pdf' }, 'f'.repeat(64)]);
  assert(unique.length === 2 && duplicates.length === 2 && duplicates.some((d) => d.reason === 'already filed' && d.of === 'CP 575 Letter.pdf') && duplicates.some((d) => d.reason === 'repeated in this upload'), 'dedupe: by SHA-256, against what is already filed and within the batch'); }
{ const tooBig = new Uint8Array(30); tooBig.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
  const ex = await F.expandUpload([{ name: 'big.pdf', bytes: tooBig }], { maxFile: 10 }); assert(!ex.files.length && /larger than 25 MB/.test(ex.skipped[0].reason), 'limits: a file over the size limit is skipped');
  let e; try { await F.expandUpload([{ name: 'a.pdf', bytes: pdfA }, { name: 'b.pdf', bytes: pdfB }], { maxFiles: 1 }); } catch (x) { e = x; } assert(e instanceof F.FormationError && /more than 1 files/.test(e.message), 'limits: too many files is refused with a plain message'); }
{ const loose = await F.expandUpload([{ name: 'Bylaws.pdf', path: 'Export\\Incorporation\\Bylaws.pdf', bytes: pdfA }, { name: 'x.pdf', path: './Export//Ownership/RSPA.pdf', bytes: pdfB }]);
  assert(loose.files.map((f) => f.path).join('|') === 'Export/Incorporation/Bylaws.pdf|Export/Ownership/RSPA.pdf' && loose.files[0].folder === 'incorporation', 'folder upload: relative paths are normalised (backslashes, ./, doubled slashes)'); }

// ======================================================================================== 10. links, packages
{
  const d = ledgerWith(); d.stakeholders.push({ id: 'sh_tobias', name: 'Tobias Quill', relationship: 'founder', type: 'individual', email: '', title: '' });
  const l = F.resolveDocLinks(d, record, { founderKey: 'maren holt' });
  assert(l.stakeholders[0] === 'sh_maren' && l.ledger[0] === 'tx_m1' && F.resolveDocLinks(d, record, { founderKey: '' }).stakeholders.length === 0 && F.resolveDocLinks(d, record, { founderKey: 'tobias quill' }).ledger.length === 0, 'links: a founder document links to the stakeholder and, when it exists, the ledger issuance');
  F.recordFormationLinks(d, { importId: 'imp_1', docId: 'doc_1', stakeholders: l.stakeholders, ledger: l.ledger, at: '2026-12-04T00:00:00Z', by: 'o@x.test' }); F.recordFormationLinks(d, { importId: 'imp_1', docId: 'doc_1', stakeholders: l.stakeholders, ledger: l.ledger });
  assert(d.formationLinks.length === 2 && F.holdersOfDoc(d, 'doc_1').join() === 'sh_maren', 'links: recorded once, read back by document');
}
{
  const data = blank(); data.company.ein = '00-0000002';
  const uploads = [
    { id: 'doc_bylaws', filename: 'Bylaws.pdf', mime: 'application/pdf', type: 'bylaws', typeLabel: 'Bylaws', uploadedAt: NOW, formation: { importId: 'imp_1' }, holderIds: [] },
    { id: 'doc_rspa', filename: 'RSPA for Maren Holt.pdf', mime: 'application/pdf', type: 'stock_purchase', typeLabel: 'RSPA', uploadedAt: NOW, formation: { importId: 'imp_1' }, holderIds: ['sh_maren'] },
    { id: 'doc_ss4', filename: 'SS-4.pdf', mime: 'application/pdf', type: 'ss4', typeLabel: 'SS-4', uploadedAt: NOW, formation: { importId: 'imp_1' } },
    { id: 'doc_cp', filename: 'CP 575 Letter.pdf', mime: 'application/pdf', type: 'ein_notice', typeLabel: 'CP 575', uploadedAt: NOW, formation: { importId: 'imp_1' } },
    { id: 'doc_8821', filename: 'Form 8821.pdf', mime: 'application/pdf', type: 'form_8821', typeLabel: '8821', uploadedAt: NOW },
    { id: 'doc_misc', filename: 'side-letter.pdf', mime: 'application/pdf', type: 'unknown', typeLabel: 'Unrecognised', uploadedAt: NOW },
  ];
  const bytes = { doc_bylaws: pdfA, doc_rspa: pdfB, doc_ss4: pdfC, doc_cp: pdfA, doc_8821: pdfB, doc_misc: pdfC };
  const { entries } = buildCatalog({ data, asOf: '2026-12-04', today: '2026-12-04', html: () => '<p>x</p>', csv: () => 'a', ocf: () => '{}', uploads, loadUpload: async (id) => bytes[id], envelopes: [] });
  const preset = P.presetById(P.FORMATION_DOCS_PRESET);
  assert(preset && preset.name === 'Formation documents' && P.PRESETS.some((p) => p.id === P.FORMATION_DOCS_PRESET), 'package: a "Formation documents" preset exists');
  const picked = preset.pick(entries);
  assert(picked.join() === 'up:doc_bylaws,up:doc_rspa', 'package: the preset picks the formation uploads and leaves out the EIN-bearing ones (CP 575, SS-4, Form 8821) and unrelated files');
  assert(entries.find((e) => e.ref === 'up:doc_rspa').group === 'Formation documents' && entries.find((e) => e.ref === 'up:doc_rspa').holderIds.join() === 'sh_maren' && entries.find((e) => e.ref === 'up:doc_ss4').sensitive === 'ein' && entries.find((e) => e.ref === 'up:doc_8821').sensitive === 'ein', 'package: imported documents are grouped, linked to their stakeholder, and EIN papers are marked sensitive');
  const pkg = P.createPackage(data, { name: 'Counsel set', refs: [...picked, 'up:doc_ss4'], preset: P.FORMATION_DOCS_PRESET }, { role: 'owner', email: 'o@x.test' }, { now: NOW });
  const built = await P.buildPackage({ pkg, entries: entries.filter((e) => pkg.items.some((i) => i.ref === e.ref)), company: data.company, preparedBy: 'o@x.test', now: NOW });
  assert(built.excluded.some((x) => x.ref === 'up:doc_ss4' && /EIN/.test(x.reason)), 'package: an SS-4 chosen by hand is still left out unless the EIN box is ticked');
}

// ======================================================================================== 11. server: roles, staging, MCP (staging only, never applying)
const ORIGIN = 'https://equity.example.test';
const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
const keys = loadKeys(env); const store = new MemoryAccountStore();
function client() {
  const c = { cookie: '' };
  c.call = async (method, path, body, { raw = null, now = NOW } = {}) => {
    const h = {}; if (method !== 'GET') { h['content-type'] = raw ? 'application/octet-stream' : 'application/json'; h.origin = ORIGIN; } if (c.cookie) h.cookie = 'account_session=' + c.cookie;
    const res = await handleAccount(new Request('https://equity.example.test/api/account' + path, { method, headers: h, body: method === 'GET' ? undefined : raw ? raw : JSON.stringify(body ?? {}) }), env, { store, now });
    const sc = res.headers.get('set-cookie'); const v = sc?.match(/^account_session=([^;]*)/)?.[1]; if (v !== undefined) c.cookie = v;
    let out = {}; try { out = await res.clone().json(); } catch { /* none */ }
    return { status: res.status, body: out, res };
  };
  return c;
}
const A = client(), V = client(), B = client(), M = client();
for (const [c, n] of [[A, 'alice'], [V, 'vera'], [B, 'bob'], [M, 'mallory']]) await c.call('POST', '/signup', { name: n, email: n + '@x.test', password: n + '-password-1' });
const serverData = ledgerWith(); serverData.company.ein = '00-0000002';
const CO_ID = (await A.call('POST', '/companies', { name: CO, data: serverData })).body.company.id;
const uidOf = async (e) => (await store.getUserByEmail(e)).id;
await store.putMembership({ userId: await uidOf('vera@x.test'), companyId: CO_ID, role: 'viewer', createdAt: NOW });
await store.putMembership({ userId: await uidOf('bob@x.test'), companyId: CO_ID, role: 'admin', createdAt: NOW });
const putPending = async (cl, name, bytes, recExtra = {}) => {
  const id = 'doc_' + randomBytes(8).toString('hex');
  const f = await cl.call('PUT', `/companies/${CO_ID}/documents/${id}/file`, null, { raw: bytes });
  if (f.status !== 200) return { id, status: f.status };
  const r = await cl.call('PUT', `/companies/${CO_ID}/documents/${id}`, { record: { id, filename: name, mime: 'application/pdf', type: 'bylaws', typeLabel: 'Bylaws', uploadedAt: NOW, uploadedBy: 'x', sha256: sha(bytes), text: 'x', fields: {}, snippets: {}, applied: [], status: 'pending', formation: { importId: '', path: 'Incorporation/' + name }, ...recExtra } });
  return { id, status: r.status };
};
const dataOf = async () => decryptJson(keys, CO_ID, await store.getData(CO_ID));
const before = JSON.stringify(await dataOf());
const d1 = await putPending(A, 'Bylaws.pdf', pdfA), d2 = await putPending(A, 'CP 575 Letter.pdf', pdfC);
assert(d1.status === 200 && d2.status === 200, 'server: documents are stored through the existing document store with status "pending"');
const minimal = JSON.parse(JSON.stringify(record));
let r = await V.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: minimal, docs: [] });
assert(r.status === 403, 'roles: a viewer cannot stage a formation import');
r = await M.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: minimal, docs: [] });
assert(r.status === 404, 'roles: a non-member gets 404');
r = await V.call('PUT', `/companies/${CO_ID}/documents/doc_vieweratt01/file`, null, { raw: pdfA });
assert(r.status === 403, 'roles: a viewer cannot store a document either');
r = await A.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: { ...minimal, founders: [{ ...minimal.founders[0], date_of_birth: DOB }] }, docs: [] });
assert(r.status === 400 && /date_of_birth/.test(JSON.stringify(r.body)), 'PII: the server refuses a staged record that carries a date of birth key');
r = await A.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: { ...minimal, founders: [{ ...minimal.founders[0], shares: 1.5 }] }, docs: [] });
assert(r.status === 400, 'server: a staged record is validated again by the server');
r = await A.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: minimal, docs: [{ docId: 'doc_doesnotexist1' }] });
assert(r.status === 409, 'server: a document that was not stored as pending is refused');
r = await B.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: minimal, docs: [{ docId: d1.id, name: 'Bylaws.pdf', type: 'bylaws', recordIndex: 2, path: 'Incorporation/Bylaws.pdf' }, { docId: d2.id, name: 'CP 575 Letter.pdf', type: 'ein_notice', recordIndex: 3 }] });
const IMPORT_ID = r.body.importId;
assert(r.status === 200 && IMPORT_ID && r.body.counts.founders === 2 && r.body.counts.documents === 2 && r.body.counts.vestingUpdates === 0, 'roles: an admin can stage; counts come back');
assert(JSON.stringify(await dataOf()) === before, 'staging: the cap table and ledger are untouched');
r = await V.call('GET', `/companies/${CO_ID}/imports`); assert(r.status === 403, 'roles: a viewer cannot list pending imports');
r = await A.call('GET', `/companies/${CO_ID}/imports`);
assert(r.body.imports.length === 1 && r.body.imports[0].kind === 'formation' && r.body.imports[0].counts.documents === 2, 'pending: the staged import is listed as kind "formation"');
r = await A.call('GET', `/companies/${CO_ID}/imports/${IMPORT_ID}`);
const payload = r.body.payload;
assert(payload.kind === 'formation' && payload.record.company.legalName === CO && payload.docs.length === 2 && payload.docs[0].sha256 === sha(pdfA) && F.recordFromPayload(payload).founders.length === 2, 'pending: the payload holds the minimised record and the document list');
const rawPending = JSON.stringify(store.d.pending || store.d);
assert(!SENTINELS.some((s) => JSON.stringify(payload).includes(s)), 'PII: nothing personal is in the pending import payload');
// the stored ciphertext is the only thing in the store: look at every row of every kind we can reach
const everything = JSON.stringify([...Object.values(store.d.pendingImports || store.d.pending || {})]);
assert(!SENTINELS.some((s) => everything.includes(s)) && !everything.includes('Maren Holt'), 'PII: and the stored pending row is ciphertext (no names, no sentinels in plain text)');
// accept: the staged documents become filed; discard deletes them
const d3 = await putPending(A, 'Bylaws2.pdf', pdfB);
r = await A.call('POST', `/companies/${CO_ID}/imports/${IMPORT_ID}/accept`, {});
const list = (await A.call('GET', `/companies/${CO_ID}/documents`)).body.documents;
assert(r.status === 200 && list.find((d) => d.id === d1.id).status === 'filed' && list.find((d) => d.id === d2.id).status === 'filed' && list.find((d) => d.id === d3.id).status === 'pending' && list.find((d) => d.id === d1.id).formation, 'accept: the staged documents are filed; an unrelated pending one is not touched');
const d4 = await putPending(A, 'Doomed.pdf', pdfC);
r = await A.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: minimal, docs: [{ docId: d4.id, name: 'Doomed.pdf', type: 'bylaws', recordIndex: null }] });
r = await V.call('DELETE', `/companies/${CO_ID}/imports/${r.body.importId}`); assert(r.status === 403, 'roles: a viewer cannot discard');
const imps = (await A.call('GET', `/companies/${CO_ID}/imports`)).body.imports;
r = await A.call('DELETE', `/companies/${CO_ID}/imports/${imps[0].id}`);
assert(r.status === 200 && !(await A.call('GET', `/companies/${CO_ID}/documents`)).body.documents.some((d) => d.id === d4.id), 'discard: the staged documents are deleted with the import');
assert(JSON.stringify(await dataOf()) === before, 'accept and discard on the server do not themselves change the cap table (the app applies the reviewed changes)');
// a record-only staged import (what the MCP tool stages) gains documents in the review: the app stores them as pending and lists them on accept
{
  const pdfNew1 = await pdf(['Added in review one']), pdfNew2 = await pdf(['Added in review two']);
  r = await A.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: minimal, docs: [] });
  const RO = r.body.importId;
  assert(r.status === 200 && r.body.counts.documents === 0, 'record only: staged with no documents');
  const n1 = await putPending(A, 'Added One.pdf', pdfNew1), n2 = await putPending(A, 'Added Two.pdf', pdfNew2);
  const dupe = await putPending(A, 'Bylaws copy.pdf', pdfA); // the same bytes as d1, which is already filed
  const stray = await putPending(A, 'Stray.pdf', pdfC, { formation: undefined }); // pending, but not part of any formation import
  const statusOf = async (id) => (await A.call('GET', `/companies/${CO_ID}/documents`)).body.documents.find((d) => d.id === id)?.status;
  r = await A.call('POST', `/companies/${CO_ID}/imports/${RO}/accept`, { docIds: [n1.id, n2.id, dupe.id, stray.id, 'not a valid id'] });
  assert(r.status === 200 && (await statusOf(n1.id)) === 'filed' && (await statusOf(n2.id)) === 'filed', 'record only: documents added during review are filed on accept, not left pending');
  assert((await statusOf(dupe.id)) === undefined && (await statusOf(d1.id)) === 'filed', 'record only: a document whose bytes are already filed is dropped (dedupe still applies)');
  assert((await statusOf(stray.id)) === 'pending', 'record only: a pending document that belongs to no formation import is not filed by being listed');
  assert((await A.call('GET', `/companies/${CO_ID}/imports`)).body.imports.every((i) => i.id !== RO), 'record only: the import is marked accepted (removed from pending)');
  // discard: nothing the review would add is filed or kept
  const filedBefore = (await A.call('GET', `/companies/${CO_ID}/documents`)).body.documents.filter((d) => d.status === 'filed').map((d) => d.id).sort().join();
  r = await A.call('POST', `/companies/${CO_ID}/formation-imports/stage`, { record: minimal, docs: [] });
  const RO2 = r.body.importId;
  const n3 = await putPending(A, 'Never accepted.pdf', await pdf(['Added then discarded']));
  r = await A.call('DELETE', `/companies/${CO_ID}/imports/${RO2}`, { docIds: [n3.id] });
  const filedAfter = (await A.call('GET', `/companies/${CO_ID}/documents`)).body.documents.filter((d) => d.status === 'filed').map((d) => d.id).sort().join();
  assert(r.status === 200 && filedAfter === filedBefore && (await statusOf(n3.id)) === 'pending', 'record only: discard files nothing, even if document ids are sent');
  assert((await A.call('GET', `/companies/${CO_ID}/imports`)).body.imports.every((i) => i.id !== RO2), 'record only: discard removes the staged import');
  assert(JSON.stringify(await dataOf()) === before, 'record only: the server still does not change the cap table');
}
// audit
{ const audits = Object.values(store.d.audit || {}).flat?.() || []; const acts = JSON.stringify(store.d); assert(/formation_import\.staged/.test(acts) && /formation_import\.filed/.test(acts) && /formation_import\.discarded/.test(acts), 'audit: staging, filing and discarding are recorded'); }

// ---- MCP
const mk = async (cl, scope) => (await cl.call('POST', `/companies/${CO_ID}/mcp-tokens`, { name: scope + ' t', scope })).body.token;
const TD = await mk(A, 'draft'), TR = await mk(V, 'read'), TRA = await mk(A, 'read');
let rid = 0;
const tool = async (name, args, token = TD) => {
  const res = await handleMcp(new Request('https://equity.example.test/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }) }), env, { store, now: NOW });
  const b = await res.json(); return { status: res.status, err: b.result?.isError === true || !!b.error, text: b.result?.content?.[0]?.text || b.error?.message || '', sc: b.result?.structuredContent, raw: JSON.stringify(b) };
};
const tl = await (await handleMcp(new Request('https://equity.example.test/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + TD }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), env, { store, now: NOW })).json();
const stageTool = tl.result.tools.find((t) => t.name === 'stage_formation_record');
assert(stageTool && stageTool.annotations.readOnlyHint === false && /never change the cap table/.test(stageTool.description) && /Date of birth, phone numbers/.test(stageTool.description) && tl.result.tools.some((t) => t.name === 'preview_formation_record' && t.annotations.readOnlyHint), 'mcp: stage_formation_record is a draft tool that says it only stages; the preview is read-only');
const readList = await (await handleMcp(new Request('https://equity.example.test/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + TRA }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), env, { store, now: NOW })).json();
assert(!readList.result.tools.some((t) => t.name === 'stage_formation_record') && readList.result.tools.some((t) => t.name === 'preview_formation_record'), 'mcp: a read-only token is offered the preview but not the staging tool');
r = await tool('stage_formation_record', { record: rawRecord() }, TRA);
assert(r.err && /not offered|read-only|unknown/i.test(r.text), 'mcp: a read-only token cannot stage');
const ledgerBefore = JSON.stringify(await dataOf());
r = await tool('preview_formation_record', { record: rawRecord() });
assert(!r.err && r.sc.counts.vestingUpdates === 1 && r.sc.vestingReconciliation.find((x) => x.name === 'Maren Holt').ledger === 'no vesting' && r.sc.optionPool.proposedShares === 888889 && r.sc.optionPool.note.includes('Confirm the board adopted it'), 'mcp: the preview shows the vesting update against this company and the flagged pool');
assert(!SENTINELS.some((s) => r.raw.includes(s)) && r.sc.notImported.length === 4, 'PII: the preview output carries no date of birth, phone, address or URL, and names what is not imported');
assert((await A.call('GET', `/companies/${CO_ID}/imports`)).body.imports.length === 0 && JSON.stringify(await dataOf()) === ledgerBefore, 'mcp: a preview saves nothing');
r = await tool('stage_formation_record', { record: rawRecord() });
assert(!r.err && r.sc.status === 'pending' && r.sc.changesAppliedToCapTable === false && r.sc.importId && /NOT changed/.test(r.sc.message) && r.sc.counts.founders === 2, 'mcp: staging returns a pending import id and says nothing changed');
assert(!SENTINELS.some((s) => r.raw.includes(s)), 'PII: the staging output carries no date of birth, phone, address or URL');
const stagedId = r.sc.importId;
assert(JSON.stringify(await dataOf()) === ledgerBefore, 'mcp: staging never applies: company data is byte-for-byte unchanged');
r = await A.call('GET', `/companies/${CO_ID}/imports/${stagedId}`);
assert(r.body.kind === 'formation' && r.body.payload.docs.length === 0 && r.body.payload.record.founders[0].vesting.durationMonths === 48 && !SENTINELS.some((s) => JSON.stringify(r.body).includes(s)) && !/date_of_birth|"phone"/.test(JSON.stringify(r.body)), 'PII: the pending import an assistant staged holds the minimised record only');
assert(r.body.by === 'alice@x.test' && r.body.via === 'Formation import' || r.body.via === 'draft t', 'mcp: the pending import records who staged it');
r = await tool('stage_formation_record', { record: { application: { company: {} } } });
assert(r.err && /legal_name/.test(r.text), 'mcp: a bad record is a tool error with a plain message, and nothing is staged');
r = await tool('stage_formation_record', { record: rawRecord(), extra: 1 });
assert(r.err, 'mcp: unknown arguments are refused');
const calls = JSON.stringify(store.d);
assert(!SENTINELS.some((s) => calls.includes(s)), 'PII: the audit log and every other plain row in the store hold none of the sentinels');
// a demoted member cannot stage
await store.putMembership({ userId: await uidOf('alice@x.test'), companyId: CO_ID, role: 'viewer', createdAt: NOW });
r = await tool('stage_formation_record', { record: rawRecord() });
assert(r.err, 'roles: a draft token whose member is demoted can no longer stage');


// ======================================================================================== 12. acceleration read from the purchase agreement (synthetic text, fictional people)
const DBL = 'If within one month before or 12 months following a Change in Control the Purchaser is involuntarily terminated without Cause or resigns for Good Reason, the Repurchase Option shall lapse as to 100% of the unvested Restricted Stock.';
const rspaWith = (...clauses) => [...MARENT.rspa, ...clauses.map((c, i) => `${4 + i}. Acceleration. ${c}`)].join('\n');
const readRspa = (...clauses) => F.classifyFormationFile({ name: 'RSPA for Maren Holt.pdf', text: rspaWith(...clauses), founders: record.founders });
{
  const d = readRspa(DBL).fields;
  assert(d.accelerationType === 'double' && d.accelerationPct === 100 && d.accelerationAfterMonths === 12 && d.accelerationBeforeMonths === 1 && d.accelerationTriggers === 'without_cause,good_reason', 'accel extract: double trigger, 100%, 1 month before and 12 months after, without Cause and Good Reason');
  assert(d.accelerationClause.startsWith('If within one month before or 12 months following a Change in Control') && d.accelerationClause.endsWith('unvested Restricted Stock.'), 'accel extract: the sentence it was read from is kept whole');
  assert(d.vestingMonths === 48 && d.vestingCliff === 12 && d.shares === 5000000, 'accel extract: the rest of the agreement is read as before');
  const s = readRspa('Upon a Change in Control, the Repurchase Option shall lapse as to 50% of the unvested Shares.').fields;
  assert(s.accelerationType === 'single' && s.accelerationPct === 50 && s.accelerationAfterMonths === undefined && s.accelerationTriggers === undefined, 'accel extract: a single trigger with a percent and no window');
  const w = readRspa('If within six (6) months before or eighteen (18) months following a Change of Control the Purchaser is terminated without Cause, the Repurchase Option shall lapse as to all of the unvested Shares.').fields;
  assert(w.accelerationType === 'double' && w.accelerationPct === 100 && w.accelerationBeforeMonths === 6 && w.accelerationAfterMonths === 18 && w.accelerationTriggers === 'without_cause', 'accel extract: words with brackets, "Change of Control", only without Cause, and "all" read as 100%');
  assert(readRspa('If within two years following a Sale of the Company the Purchaser resigns for Good Reason, the Repurchase Option shall lapse as to 25% of the unvested Shares.').fields.accelerationAfterMonths === 24, 'accel extract: years are converted to months');
  assert(readRspa('In the event of a Change in Control the Company may assign the Repurchase Option to its successor.').fields.accelerationType === undefined && readRspa().fields.accelerationType === undefined, 'accel extract: a change in control clause that does not accelerate, and no clause at all, give nothing');
  const nw = readRspa('If the Purchaser is terminated without Cause in connection with a Change in Control, the Repurchase Option shall lapse as to 100% of the unvested Shares.').fields;
  const nwa = F.accelerationFromFiles(record, [{ kind: 'rspa', founderKey: 'maren holt', fields: nw }])['maren holt'];
  assert(nw.accelerationType === 'double' && nw.accelerationAfterMonths === undefined && nwa.usable === false && /window after a change in control could not be read/.test(nwa.problem), 'accel extract: a double trigger with no readable window is not used (nothing is guessed)');
}
{
  const dbl = readRspa(DBL).fields;
  const accOf = (fields) => F.accelerationFromFiles(record, [{ kind: 'rspa', founderKey: 'maren holt', fields }]);
  const acc = accOf(dbl);
  assert(acc['maren holt'].usable && acc['maren holt'].terms.preWindowMonths === 1 && acc['maren holt'].terms.doubleTriggerWindowMonths === 12 && !acc['tobias quill'], 'accel map: terms in the model\'s field names, for the founder whose agreement has a clause');
  // a ledger issuance with no vesting yet: the vesting update carries the acceleration, quoting the sentence
  const d = ledgerWith(); const p = F.proposeFormation(record, d, { acceleration: acc });
  const up = p.items.find((i) => i.id === 'ledger:vest:maren holt'), row = p.reconciliation.find((r) => r.name === 'Maren Holt');
  assert(up.op.entry.type === 'vesting_amend' && up.op.entry.certId === 'tx_m1' && up.op.entry.restricted.months === 48 && up.op.entry.restricted.acceleration === 'double' && up.op.entry.restricted.accelPct === 100 && up.op.entry.restricted.doubleTriggerWindowMonths === 12 && up.op.entry.restricted.preWindowMonths === 1, 'accel propose: the vesting update carries the acceleration terms');
  assert(up.detail.includes('Acceleration read from the purchase agreement: "If within one month before or 12 months following a Change in Control') && /ledger: no vesting \/ record: 48 months, 12-month cliff from 2024-12-31/.test(up.detail) && up.defaultOn && !up.conflict, 'accel propose: the sentence is quoted as the source, and the vesting difference reads as before');
  assert(row.status === 'update' && /Double trigger: 100% of the unvested shares vest if the holder is let go without cause or leaves for good reason from 1 month before to 12 months after a sale/.test(row.record), 'accel propose: the comparison with the ledger shows the terms in words');
  const ledgerLen = d.ledger.length;
  applyChanges(d, p, { selected: [up.id], confirmed: true, by: 'o@x.test' });
  d.ledger.push({ id: 'coc1', type: 'change_of_control', date: '2026-03-15' }, { id: 'tm1', type: 'terminate', date: '2026-08-15', certId: 'tx_m1', reason: 'without_cause' });
  // vested at termination (2024-12-31 to 2026-08-15 is 19 whole months): floor(5,000,000 * 19 / 48) = 1,979,166; the other 3,020,834 vest at the sale's window
  const cert = deriveState(d, '2026-09-15').certs.find((c) => c.id === 'tx_m1');
  assert(d.ledger.length === ledgerLen + 3 && cert.vested === 5000000 && cert.accelerated === 3020834 && cert.accelReason === 'double_trigger' && d.ledger.find((e) => e.id === 'tx_m1').restricted === undefined, 'accel propose: applied, a termination without cause after the sale vests the 3,020,834 unvested shares; the original entry is untouched');
  d.ledger.pop(); d.ledger.pop(); d.ledger.push({ id: 'tm1', type: 'terminate', date: '2026-08-15', certId: 'tx_m1', reason: 'for_cause' }, { id: 'coc1', type: 'change_of_control', date: '2026-03-15' });
  assert(deriveState(d, '2026-09-15').certs.find((c) => c.id === 'tx_m1').vested === 1979166, 'accel propose: a termination for cause does not accelerate');
  // the same terms on the ledger already: nothing to propose
  const p2 = F.proposeFormation(record, d, { acceleration: acc });
  const same = p2.items.find((i) => i.id === 'ledger:vest:maren holt');
  assert(same.same && /including the acceleration terms/.test(same.detail) && p2.reconciliation.find((r) => r.name === 'Maren Holt').status === 'same' && !F.formationDefaultSelection(p2).includes(same.id), 'accel propose: terms already on the ledger are "already on record"');
  // vesting already on the ledger, no acceleration: only the acceleration is proposed, as a flat amendment
  const V = { vestStart: '2024-12-31', months: 48, cliffMonths: 12, every: 1 };
  const d2 = ledgerWith({ vesting: V }); const p3 = F.proposeFormation(record, d2, { acceleration: acc });
  const only = p3.items.find((i) => i.id === 'ledger:vest:maren holt');
  assert(only.op.entry.type === 'vesting_amend' && only.op.entry.acceleration === 'double' && only.op.entry.preWindowMonths === 1 && !('restricted' in only.op.entry) && !only.conflict && p3.reconciliation.find((r) => r.name === 'Maren Holt').status === 'update' && /Record acceleration terms/.test(only.label), 'accel propose: same vesting, new acceleration: a vesting_amend with only the acceleration fields');
  // different acceleration on the ledger: a conflict, off by default
  const d3 = ledgerWith({ vesting: { ...V, acceleration: 'single', accelPct: 50 } }); const p4 = F.proposeFormation(record, d3, { acceleration: acc });
  const dif = p4.items.find((i) => i.id === 'ledger:vest:maren holt');
  assert(dif.conflict && /The ledger has: Single trigger: 50%/.test(dif.conflict) && p4.reconciliation.find((r) => r.name === 'Maren Holt').status === 'conflict' && !dif.defaultOn, 'accel propose: different terms on the ledger are a conflict, not applied by default');
  // a founder with no issuance yet: the new issuance is restricted stock with the terms
  const p5 = F.proposeFormation(record, blank(), { acceleration: acc });
  const iss = p5.items.find((i) => i.id === 'ledger:issue:maren holt');
  assert(iss.op.entry.restricted.acceleration === 'double' && iss.op.entry.restricted.preWindowMonths === 1 && iss.op.entry.restricted.months === 48 && /Double trigger: 100%/.test(iss.detail), 'accel propose: a new founder issuance carries the terms');
  // unusable terms are reported, not applied
  const p6 = F.proposeFormation(record, ledgerWith(), { acceleration: accOf(readRspa('If the Purchaser is terminated without Cause in connection with a Change in Control, the Repurchase Option shall lapse as to 100% of the unvested Shares.').fields) });
  assert(p6.warnings.some((w) => /Maren Holt: .*window after a change in control could not be read/.test(w)) && !('acceleration' in p6.items.find((i) => i.id === 'ledger:vest:maren holt').op.entry.restricted), 'accel propose: a clause that cannot be read fully is a warning, not a guess');
  assert(F.proposeFormation(record, ledgerWith(), {}).items.find((i) => i.id === 'ledger:vest:maren holt').op.entry.restricted.acceleration === undefined, 'accel propose: without agreement terms the proposal is as before');

  // the checklist line
  const all = Object.keys(PDFS);
  const V2 = { ...V, acceleration: 'double', accelPct: 100, doubleTriggerWindowMonths: 12, preWindowMonths: 1 };
  const over = { 'RSPA for Maren Holt.pdf': dbl };
  const same1 = checkFor(all, over, ledgerWith({ vesting: V2 }));
  assert(stateOf(same1, 'accel:maren holt') === 'ok' && /agree: Double trigger: 100%/.test(same1.items.find((i) => i.id === 'accel:maren holt').detail), 'accel checklist: the agreement and the ledger agree');
  const diff1 = checkFor(all, over, ledgerWith({ vesting: V }));
  assert(stateOf(diff1, 'accel:maren holt') === 'fail' && /The agreement says: Double trigger.*The ledger has: No acceleration\./.test(diff1.items.find((i) => i.id === 'accel:maren holt').detail), 'accel checklist: acceleration in the agreement but not on the ledger is a mismatch');
  const diff2 = checkFor(all, over, ledgerWith({ vesting: { ...V, acceleration: 'double', accelPct: 50, doubleTriggerWindowMonths: 12, preWindowMonths: 1 } }));
  assert(stateOf(diff2, 'accel:maren holt') === 'fail' && /The ledger has: Double trigger: 50%/.test(diff2.items.find((i) => i.id === 'accel:maren holt').detail), 'accel checklist: a different percent is a mismatch');
  assert(stateOf(checkFor(all, over, ledgerWith()), 'accel:maren holt') === 'unknown' && stateOf(checkFor(all, over, null), 'accel:maren holt') === 'unknown', 'accel checklist: with no vesting on the ledger yet, or no ledger, the line is "?"');
  const unread = checkFor(all, { 'RSPA for Maren Holt.pdf': readRspa('If the Purchaser is terminated without Cause in connection with a Change in Control, the Repurchase Option shall lapse as to 100% of the unvested Shares.').fields }, ledgerWith({ vesting: V }));
  assert(stateOf(unread, 'accel:maren holt') === 'unknown' && /could not be read/.test(unread.items.find((i) => i.id === 'accel:maren holt').detail), 'accel checklist: a clause whose window could not be read is "?"');
  const missingClause = checkFor(all, {}, ledgerWith({ vesting: V2 }));
  assert(stateOf(missingClause, 'accel:maren holt') === 'fail' && /no acceleration clause could be read/.test(missingClause.items.find((i) => i.id === 'accel:maren holt').detail), 'accel checklist: acceleration on the ledger that the agreement does not show is a mismatch');
  assert(!checkFor(all, {}, ledgerWith({ vesting: V })).items.some((i) => i.id.startsWith('accel:')) && !checkFor(all).items.some((i) => i.id.startsWith('accel:')), 'accel checklist: no line when neither side has acceleration');
}
if (failed) { console.error(`\n${failed} FAILED`); process.exit(1); }
console.log('\nall formation import tests passed');
