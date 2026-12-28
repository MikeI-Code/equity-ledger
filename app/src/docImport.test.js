// node src/docImport.test.js : the general document import. Every fixture is a hand-written, made-up document
// (fake names, fake EINs such as 00-0000001, a fake Social Security number) and every expected value was worked out by
// hand from the text; some fixtures carry OCR-style noise (letter O for zero, a hyphenated line break).
// Covers: the classifier and the field extractor for every document type, the apply mappings and conflict detection,
// "nothing is applied without confirmation", the EIN masking helpers, and the encrypted document store.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { classifyDocument, extractFields, analyzeDocument, signedElsewhere, parseDate, LOW_CONFIDENCE, DOC_TYPES, TYPE_IDS, fieldLabel, fieldKind, EXPECTED_FIELDS } from './docTypes.js';
import { signedElsewhereHtml } from './docImportUi.js';
import { proposeChanges, applyChanges as applyUnchecked, defaultSelection, NotConfirmedError, findHolder } from './docApply.js';
import { checkSave } from './ledgerCheck.js';
import { maskEin, maskValue, maskEinsInText, scrubEins, exportableData, isSensitiveField } from './docSensitive.js';
import { normalizeOcrText } from './ocrText.js';
import { emptyCompany, deriveState, capTable, elections83b, sampleCompany } from './model.js';
import { holderSnapshot, snapshotsForPublish } from './portal.js';
import { renderYcSafe } from './forms/ycSafe.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { loadKeys, decryptBytes } from '../api/_lib/accounts/datakey.js';
import { sniffType, MAX_FILE_BYTES } from '../api/_lib/accounts/documents.js';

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
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
const collapsed = (t) => normalizeOcrText(t).replace(/\s+/g, ' ');
const v = (r, n) => r.fields[n]?.value;
// every field's snippet must be the exact source text, and must contain something of the value
function snippetsOk(text, r, label) {
  const src = collapsed(text); const bad = [];
  for (const [k, f] of Object.entries(r.fields)) if (!src.includes(f.snippet) || !f.snippet) bad.push(k);
  assert(!bad.length, `${label}: every snippet is exact source text${bad.length ? ' (not: ' + bad.join(', ') + ')' : ''}`);
}

// ======================================================================================== fixtures
const EIN_NOTICE = `Department of the Treasury
Internal Revenue Service
Cincinnati OH 45999-0023
CP 575 A
Notice date: March 18, 2024
Employer Identification Number: OO-OOOOOO1
Form: SS-4
EXAMPLE TEST INC
Legal name: Example Test, Inc.
Business address: 100 Sample Road Suite 1 Springfield, DE 19900
Thank you for applying for an Employer Identifica-
tion Number (EIN). We assigned you EIN 00-0000001. This EIN will identify your business
accounts, tax returns, and documents, even if you have no employees.
Form to file: 1120
Your tax year ends: December`;

const EIN_147C = `Department of the Treasury
Internal Revenue Service
Letter 147C
Date: April 2, 2024
Employer Identification Number: 00-0000002
Legal name: Sample Ventures LLC
Dear Taxpayer:
This letter is in response to your request for verification of your employer identification number (EIN). Our records show EIN 00-0000002 was assigned on January 9, 2023. Form 1065 is the return you must file.`;

const AGENT = `CERTIFICATE OF CHANGE OF REGISTERED AGENT
Name of Corporation: Example Test, Inc.
The registered agent of the corporation in the State of Delaware is hereby changed to Harbor Test Agents LLC, located at 200 Placeholder Avenue, Suite 5, Dover, DE 19901. This change is effective as of April 1, 2024.`;

const CHARTER = `Page 1
State of Delaware
Secretary of State
Division of Corporations
Delivered 10:15 AM 03/12/2024
FILED 10:15 AM 03/12/2024
SR 20240000001 - File Number 0000001

CERTIFICATE OF INCORPORATION OF EXAMPLE TEST, INC.

FIRST: The name of this corporation is Example Test, Inc.
SECOND: The registered office of the corporation in the State of Delaware is 200 Placeholder Avenue, Dover, DE 19901, and the registered agent at that address is Harbor Test Agents LLC.
THIRD: The purpose of the corporation is to engage in any lawful act or activity for which corporations may be organized under the General Corporation Law of the State of Delaware.
FOURTH: The total number of shares of stock which the Corporation is authorized to issue is 15,000,000 shares, consisting of 1O,OOO,OOO shares of Common Stock, par value $0.00001 per share, and 5,000,000 shares of Series Seed Preferred Stock, par value $0.00001 per share.
FIFTH: The name and mailing address of the sole incorporator are as follows: Name: Jordan Fixture Mailing Address: 300 Demo Street, Wilmington, DE 19801
I, THE UNDERSIGNED, for the purpose of forming a corporation under the laws of the State of Delaware, do make this certificate.
Jordan Fixture, Sole Incorporator

Authentication: 000000001
Date: 03-12-2024`;

const AMENDMENT = `State of Delaware
Secretary of State
Division of Corporations
Delivered 09:05 AM 11/04/2025
FILED 09:05 AM 11/04/2025
SR 20250000002 - File Number 0000001
CERTIFICATE OF AMENDMENT OF CERTIFICATE OF INCORPORATION OF EXAMPLE TEST, INC.
Example Test, Inc., a corporation organized under the General Corporation Law of the State of Delaware, certifies:
1. The first paragraph of Article FOURTH of the Certificate of Incorporation is hereby amended to read: The total number of shares of stock which the Corporation is authorized to issue is 25,000,000 shares, consisting of 18,000,000 shares of Common Stock, par value $0.00001 per share, and 7,000,000 shares of Series Seed Preferred Stock, par value $0.00001 per share.
2. This amendment was duly adopted in accordance with Section 242 of the General Corporation Law of the State of Delaware.
Authentication: 000000077`;

const RESIDENT_AGENT = `STATEMENT OF CHANGE OF RESIDENT AGENT
Name of Entity: Sample Holdings, Inc.
The corporation hereby appoints Desert Test Agents LLC as its new resident agent, whose office is located at 400 Fixture Road, Carson City, NV 89701. Effective date: May 2, 2024.`;

const CA_STATEMENT = `State of California
Secretary of State
STATEMENT OF INFORMATION
(California Stock, Agricultural Cooperative and Foreign Corporation)
1. Name of Corporation: Example Test, Inc.
2. Entity Number: 5550001
3. Street Address of Principal Executive Office: 500 Sample Lane, Suite 2, San Francisco, CA 94105
4. Agent for Service of Process: Golden Test Agents Inc. 600 Placeholder Blvd, Sacramento, CA 95814
Date Filed: June 3, 2024`;

const GOOD_STANDING = `Delaware
The First State
I, JANE PLACEHOLDER, SECRETARY OF STATE OF THE STATE OF DELAWARE, DO HEREBY CERTIFY "EXAMPLE TEST, INC." IS DULY INCORPORATED UNDER THE LAWS OF THE STATE OF DELAWARE AND IS IN GOOD STANDING AND HAS A LEGAL CORPORATE EXISTENCE SO FAR AS THE RECORDS OF THIS OFFICE SHOW, AS OF THE TWENTIETH DAY OF MAY, A.D. 2024.
AND I DO HEREBY FURTHER CERTIFY THAT THE FRANCHISE TAXES HAVE BEEN PAID TO DATE.
0000001 8300
SR# 20240000002
Authentication: 000000002
Date: 05-20-24`;

const FRANCHISE = `State of Delaware
Division of Corporations
ANNUAL FRANCHISE TAX REPORT NOTICE
Corporation Name: Example Test, Inc.
File Number: 0000001
Tax Year: 2024
Annual Report and Franchise Tax due.
Total Tax Due: $400.00
Due Date: March 1, 2025`;

const BYLAWS = `BYLAWS OF EXAMPLE TEST, INC.
(a Delaware corporation)
Article I - Offices
Section 1.1 Registered Office. The registered office of the Corporation is in the State of Delaware.
Article II - Stockholders
Section 2.1 Annual Meeting. An annual meeting of stockholders shall be held each year.
Article III - Directors
Section 3.1 Number. The Board of Directors shall consist of three (3) directors, who need not be stockholders.
Article VIII - General Provisions
Section 8.1 Fiscal Year. The fiscal year of the Corporation shall end on December 31 of each year.
Certificate of Adoption by the Secretary`;

const BYLAWS_RANGE = `AMENDED AND RESTATED BYLAWS OF SAMPLE LABS, INC.
Article III - Directors
Section 3.2 Number of Directors. The number of directors shall be not less than three (3) nor more than seven (7), with the exact number fixed from time to time by resolution of the Board of Directors.
Article VIII - General Provisions
Section 8.1 Fiscal Year. The fiscal year of the Corporation shall end on the last day of June of each year.
Section 8.2 Secretary. The Secretary keeps the minutes.
Certificate of Adoption`;

const BOARD_CONSENT = `UNANIMOUS WRITTEN CONSENT OF THE BOARD OF DIRECTORS OF EXAMPLE TEST, INC.
Effective as of March 20, 2024
The undersigned, being all of the directors of Example Test, Inc., a Delaware corporation (the "Corporation"), acting by unanimous written consent pursuant to Section 141(f) of the General Corporation Law of the State of Delaware, hereby adopt the following resolutions:
Stock Issuance
RESOLVED, that the Corporation is authorized to issue and sell 4,000,000 shares of Common Stock to Alex Founder at a purchase price of $0.0001 per share, payable in cash.
Equity Plan
RESOLVED FURTHER, that the Board adopts the 2024 Equity Incentive Plan and reserves 1,500,000 shares of Common Stock for issuance under it.
Option Grant
RESOLVED FURTHER, that the Corporation grants to Jordan Tester an incentive stock option to purchase 50,000 shares of Common Stock at an exercise price of $0.12 per share.
409A Valuation
RESOLVED FURTHER, that the Board adopts the 409A valuation report dated March 1, 2024, which determined the fair market value of the Common Stock to be $0.12 per share.
Officers
RESOLVED FURTHER, that the Board appoints Alex Founder as Chief Executive Officer and appoints Sam Sample as Secretary.`;

const HOLDER_CONSENT = `ACTION BY WRITTEN CONSENT OF THE SOLE STOCKHOLDER OF EXAMPLE TEST, INC.
Dated: April 5, 2024
The undersigned, being the sole stockholder of Example Test, Inc., a Delaware corporation, acting by written consent pursuant to Section 228 of the General Corporation Law of the State of Delaware, adopts the following resolutions:
RESOLVED, that the number of directors is fixed at three.
RESOLVED FURTHER, that the stockholder elects Pat Sample as Treasurer.`;

const RSPA = `RESTRICTED STOCK PURCHASE AGREEMENT
This Restricted Stock Purchase Agreement (this "Agreement") is made as of March 15, 2024, by and between Example Test, Inc., a Delaware corporation (the "Company"), and Alex Founder (the "Purchaser").
1. Purchase and Sale of Stock. Subject to the terms and conditions of this Agreement, the Purchaser hereby purchases 4,000,000 shares of the Company's Common Stock (the "Shares") at a purchase price of $0.0001 per share, for an aggregate purchase price of $400.00.
2. Vesting. The Shares shall vest over forty-eight (48) months, with a twelve (12) month cliff, in equal monthly installments, beginning on the Vesting Commencement Date of March 15, 2024.
3. Repurchase Option. If the Purchaser's service ends, the Company shall have the right to repurchase all unvested Shares at the original purchase price (the "Repurchase Option").`;

const FSPA = `FOUNDER STOCK PURCHASE AGREEMENT
This Founder Stock Purchase Agreement is made on June 3, 2024 by and between Sample Labs Inc., a Delaware corporation, and Riley Tester ("Purchaser"). Purchaser agrees to purchase 2,500,000 shares of the Company's Common Stock at a purchase price of $0.001 per share. The Shares vest over four (4) years in equal quarterly installments, subject to the Company's Repurchase Option.`;

const E83B = `Election Under Section 83(b) of the Internal Revenue Code of 1986
The undersigned taxpayer hereby elects, pursuant to Section 83(b), to include in gross income as compensation for services the excess (if any) of the fair market value of the property described below over the amount paid for the property.
1. Taxpayer's name: Alex Founder   Address: 1 Demo Lane, Springfield, DE 19900   Taxpayer identification number: 000-00-0000
2. The property with respect to which the election is made is 4,000,000 shares of common stock of Example Test, Inc.
3. The property was transferred on March 15, 2024. The taxable year for which the election is made is calendar year 2024.
4. The property is subject to a repurchase option that lapses as the shares vest.
5. The fair market value at the time of transfer (determined without regard to any restriction other than a restriction which by its terms will never lapse) of the property is $400.00.
6. For the property transferred, the undersigned paid $400.00.
Dated: March 20, 2024`;

const SAFE_TEXT = `THIS INSTRUMENT AND ANY SECURITIES ISSUABLE PURSUANT HERETO HAVE NOT BEEN REGISTERED UNDER THE SECURITIES ACT OF 1933
EXAMPLE TEST, INC.
SAFE
(Simple Agreement for Future Equity)
THIS CERTIFIES THAT in exchange for the payment by Northwind Seed Fund (the “Investor”) of $750,000 (the “Purchase Amount”) on or about May 1, 2025, Example Test, Inc., a Delaware corporation (the “Company”), issues to the Investor the right to certain shares of the Company’s Capital Stock, subject to the terms described below.
This Safe is one of the forms available at http://ycombinator.com/documents and the Company and the Investor agree that neither one has modified the form, except to fill in blanks and bracketed terms.
The “Post-Money Valuation Cap” is $15,000,000. See Section 2 for certain additional defined terms.`;

const UNKNOWN = `Dear team, the offsite lunch is moved to Thursday at noon. Please bring your own water bottle. Thanks, Casey`;

// ======================================================================================== helpers
assert(parseDate('March 14, 2024') === '2024-03-14' && parseDate('03/14/2024') === '2024-03-14' && parseDate('03-14-24') === '2024-03-14' && parseDate('14th day of March, 2024') === '2024-03-14' && parseDate('the twelfth day of March A.D. 2024'.replace(/^the /, '')) === '2024-03-12' && parseDate('2024-03-14') === '2024-03-14', 'parseDate reads the date shapes used by the documents');
assert(parseDate('February 30, 2024') === '' && parseDate('13/40/2024') === '' && parseDate('soon') === '', 'parseDate rejects impossible dates');
assert(TYPE_IDS.length === 25 && Object.keys(DOC_TYPES).every((t) => typeof DOC_TYPES[t] === 'string'), 'twenty-five types including unknown, each with a label');

// ======================================================================================== EIN notice (CP 575), with OCR noise
{
  const c = classifyDocument(EIN_NOTICE); eq(c.type, 'ein_notice', 'CP 575 is classified as an EIN notice'); assert(c.confidence >= 0.8 && c.signals.length >= 3, 'CP 575: high confidence with its signals listed');
  const r = extractFields('ein_notice', EIN_NOTICE);
  eq(v(r, 'ein'), '00-0000001', 'CP 575: EIN read through O-for-zero OCR noise');
  assert(r.fields.ein.confidence < 0.95 && r.fields.ein.confidence >= LOW_CONFIDENCE, 'CP 575: a repaired EIN has reduced (but not low) confidence');
  eq(v(r, 'legalName'), 'Example Test, Inc.', 'CP 575: legal name'); eq(v(r, 'dateAssigned'), '2024-03-18', 'CP 575: notice date as the date assigned'); eq(v(r, 'taxForm'), '1120', 'CP 575: tax form 1120');
  snippetsOk(EIN_NOTICE, r, 'CP 575');
  eq(r.warnings, [], 'CP 575: no warnings');
}
// ======================================================================================== EIN verification (147C)
{
  eq(classifyDocument(EIN_147C).type, 'ein_verification', '147C is classified as an EIN verification letter');
  const r = extractFields('ein_verification', EIN_147C);
  eq(v(r, 'ein'), '00-0000002', '147C: EIN'); eq(v(r, 'legalName'), 'Sample Ventures LLC', '147C: legal name stops before the salutation');
  eq(v(r, 'dateAssigned'), '2023-01-09', '147C: date assigned'); eq(v(r, 'letterDate'), '2024-04-02', '147C: letter date'); eq(v(r, 'taxForm'), '1065', '147C: tax form 1065');
  assert(r.fields.taxForm.confidence < LOW_CONFIDENCE, '147C: a form found only by a bare mention is low confidence');
  snippetsOk(EIN_147C, r, '147C');
}
// ======================================================================================== registered agent
{
  eq(classifyDocument(AGENT).type, 'agent_designation', 'a change of registered agent is classified');
  const r = extractFields('agent_designation', AGENT);
  eq(v(r, 'agentName'), 'Harbor Test Agents LLC', 'agent: name'); eq(v(r, 'agentAddress'), '200 Placeholder Avenue, Suite 5, Dover, DE 19901', 'agent: address');
  eq(v(r, 'effectiveDate'), '2024-04-01', 'agent: effective date'); eq(v(r, 'state'), 'Delaware', 'agent: state'); eq(v(r, 'company'), 'Example Test, Inc.', 'agent: company');
  snippetsOk(AGENT, r, 'agent');
}
// ======================================================================================== resident agent, statement of information, good standing
{
  eq(classifyDocument(RESIDENT_AGENT).type, 'agent_designation', 'a change of resident agent (Nevada wording) is an agent change');
  const r = extractFields('agent_designation', RESIDENT_AGENT);
  eq([v(r, 'agentName'), v(r, 'agentAddress'), v(r, 'effectiveDate'), v(r, 'state')], ['Desert Test Agents LLC', '400 Fixture Road, Carson City, NV 89701', '2024-05-02', 'Nevada'], 'resident agent: name, address, date and state');
  snippetsOk(RESIDENT_AGENT, r, 'resident agent');

  eq(classifyDocument(CA_STATEMENT).type, 'annual_report', 'a California statement of information is a state annual report');
  const s = extractFields('annual_report', CA_STATEMENT);
  eq([v(s, 'name'), v(s, 'state'), v(s, 'fileNumber'), v(s, 'filingDate')], ['Example Test, Inc.', 'California', '5550001', '2024-06-03'], 'statement: name, state, entity number, date filed');
  eq(v(s, 'agentName'), 'Golden Test Agents Inc.', 'statement: the agent for service of process'); eq(v(s, 'agentAddress'), '600 Placeholder Blvd, Sacramento, CA 95814', 'statement: the agent address');
  eq(v(s, 'principalAddress'), '500 Sample Lane, Suite 2, San Francisco, CA 94105', 'statement: the principal executive office');
  snippetsOk(CA_STATEMENT, s, 'statement');

  eq(classifyDocument(GOOD_STANDING).type, 'good_standing', 'a Delaware good standing certificate is not a franchise tax notice');
  const g = extractFields('good_standing', GOOD_STANDING);
  eq([v(g, 'name'), v(g, 'state'), v(g, 'status'), v(g, 'certificateDate'), v(g, 'fileNumber'), v(g, 'authenticationNumber')], ['EXAMPLE TEST, INC.', 'Delaware', 'Good standing', '2024-05-20', '0000001', '000000002'], 'good standing: name, state, status, date, file number, authentication');
  snippetsOk(GOOD_STANDING, g, 'good standing');
  for (const t of [AGENT, CHARTER, FRANCHISE]) assert(!['annual_report', 'good_standing'].includes(classifyDocument(t).type), 'the new types do not take over an existing fixture');
}
// ======================================================================================== certificate of incorporation (Delaware certified copy)
{
  eq(classifyDocument(CHARTER).type, 'charter', 'a certified charter with its state cover page is a certificate of incorporation (not an agent change)');
  const r = extractFields('charter', CHARTER);
  eq(v(r, 'name'), 'Example Test, Inc.', 'charter: name'); eq(v(r, 'state'), 'Delaware', 'charter: state');
  eq([v(r, 'class1_name'), v(r, 'class1_kind'), v(r, 'class1_authorized'), v(r, 'class1_par')], ['Common', 'common', 10000000, 0.00001], 'charter: Common class read through 1O,OOO,OOO noise');
  eq([v(r, 'class2_name'), v(r, 'class2_kind'), v(r, 'class2_authorized'), v(r, 'class2_par')], ['Series Seed Preferred', 'preferred', 5000000, 0.00001], 'charter: preferred series');
  eq(v(r, 'totalAuthorized'), 15000000, 'charter: total authorized');
  eq(v(r, 'filingDate'), '2024-03-12', 'charter: filing date from the cover page'); eq(v(r, 'fileNumber'), '0000001', 'charter: state file number');
  eq(v(r, 'authenticationNumber'), '000000001', 'charter: authentication number'); eq(v(r, 'incorporator'), 'Jordan Fixture', 'charter: sole incorporator');
  assert(/10,000,000 shares of Common Stock/.test(r.fields.class1_name.snippet) && /par value \$0\.00001/.test(r.fields.class1_name.snippet), 'charter: a class snippet shows the authorization and par value clause');
  eq(v(r, 'agentName'), 'Harbor Test Agents LLC', 'charter: the registered agent named in Article SECOND'); eq(v(r, 'agentAddress'), '200 Placeholder Avenue, Dover, DE 19901', 'charter: the registered office address');
  snippetsOk(CHARTER, r, 'charter');
  eq(r.warnings, [], 'charter: no warnings');
}
// ======================================================================================== certificate of amendment
{
  eq(classifyDocument(AMENDMENT).type, 'charter_amendment', 'a certificate of amendment is classified as an amendment');
  const r = extractFields('charter_amendment', AMENDMENT);
  eq([v(r, 'class1_name'), v(r, 'class1_authorized')], ['Common', 18000000], 'amendment: new Common authorization'); eq([v(r, 'class2_name'), v(r, 'class2_authorized')], ['Series Seed Preferred', 7000000], 'amendment: new preferred authorization');
  eq(v(r, 'totalAuthorized'), 25000000, 'amendment: total'); eq(v(r, 'filingDate'), '2025-11-04', 'amendment: filing date'); eq(v(r, 'fileNumber'), '0000001', 'amendment: file number');
  eq(v(r, 'authenticationNumber'), '000000077', 'amendment: authentication number'); eq(v(r, 'amendmentKind'), 'amendment', 'amendment: kind');
  assert(!r.fields.incorporator, 'amendment: no incorporator is invented');
  snippetsOk(AMENDMENT, r, 'amendment');
  const restated = `AMENDED AND RESTATED CERTIFICATE OF INCORPORATION OF EXAMPLE TEST, INC. The name of this corporation is Example Test, Inc. The total number of shares is 20,000,000 shares, consisting of 20,000,000 shares of Common Stock, par value $0.0001 per share. Filed 03/01/2026`;
  eq(classifyDocument(restated).type, 'charter_amendment', 'an amended and restated certificate is treated as an amendment'); eq(v(extractFields('charter_amendment', restated), 'amendmentKind'), 'restated', 'restated: kind');
}
// ======================================================================================== franchise tax
{
  eq(classifyDocument(FRANCHISE).type, 'franchise_tax', 'a franchise tax notice is classified');
  const r = extractFields('franchise_tax', FRANCHISE);
  eq(v(r, 'taxYear'), 2024, 'franchise tax: year'); eq(v(r, 'amount'), 400, 'franchise tax: amount'); eq(v(r, 'dueDate'), '2025-03-01', 'franchise tax: due date'); eq(v(r, 'fileNumber'), '0000001', 'franchise tax: file number'); eq(v(r, 'company'), 'Example Test, Inc.', 'franchise tax: company');
  snippetsOk(FRANCHISE, r, 'franchise tax');
}
// ======================================================================================== bylaws
{
  eq(classifyDocument(BYLAWS).type, 'bylaws', 'bylaws are classified');
  const r = extractFields('bylaws', BYLAWS);
  eq([v(r, 'boardSizeMode'), v(r, 'boardSize')], ['fixed', 3], 'bylaws: board fixed at three (3)'); eq(v(r, 'fiscalYearEnd'), '12-31', 'bylaws: fiscal year end December 31'); eq(v(r, 'company'), 'EXAMPLE TEST, INC.', 'bylaws: company');
  snippetsOk(BYLAWS, r, 'bylaws');
  eq(classifyDocument(BYLAWS_RANGE).type, 'bylaws', 'amended and restated bylaws are classified');
  const q = extractFields('bylaws', BYLAWS_RANGE);
  eq([v(q, 'boardSizeMode'), v(q, 'boardMin'), v(q, 'boardMax')], ['range', 3, 7], 'bylaws: a range of three to seven'); eq(v(q, 'fiscalYearEnd'), '06-30', 'bylaws: last day of June');
  snippetsOk(BYLAWS_RANGE, q, 'bylaws (range)');
  const byRes = extractFields('bylaws', 'BYLAWS OF TEST CO. Article III Section 3.1 The number of directors shall be fixed from time to time by resolution of the Board of Directors. Article I Section 1.1 Secretary.');
  eq(v(byRes, 'boardSizeMode'), 'resolution', 'bylaws: "fixed by resolution"'); assert(!byRes.fields.fiscalYearEnd && byRes.warnings.some((w) => /fiscal year/i.test(w)), 'bylaws: no fiscal year end stated -> no field and a warning');
}
// ======================================================================================== written consents
{
  eq(classifyDocument(BOARD_CONSENT).type, 'written_consent', 'a board consent is classified');
  const r = extractFields('written_consent', BOARD_CONSENT);
  eq(v(r, 'consentType'), 'board', 'consent: board'); eq(v(r, 'effectiveDate'), '2024-03-20', 'consent: date'); eq(v(r, 'company'), 'Example Test, Inc.', 'consent: company');
  eq([v(r, 'issuance1_holder'), v(r, 'issuance1_shares'), v(r, 'issuance1_price'), v(r, 'issuance1_class')], ['Alex Founder', 4000000, 0.0001, 'Common Stock'], 'consent: stock issuance with holder, shares, price, class');
  eq([v(r, 'plan_name'), v(r, 'plan_reserve')], ['2024 Equity Incentive Plan', 1500000], 'consent: plan adoption and reserve size');
  eq([v(r, 'grant1_holder'), v(r, 'grant1_shares'), v(r, 'grant1_strike'), v(r, 'grant1_type')], ['Jordan Tester', 50000, 0.12, 'ISO'], 'consent: option grant');
  eq([v(r, 'valuation409a_adopted'), v(r, 'valuation409a_fmv'), v(r, 'valuation409a_date')], [true, 0.12, '2024-03-01'], 'consent: 409A adoption');
  eq([v(r, 'officer1_name'), v(r, 'officer1_title'), v(r, 'officer2_name'), v(r, 'officer2_title')], ['Alex Founder', 'Chief Executive Officer', 'Sam Sample', 'Secretary'], 'consent: officer appointments');
  snippetsOk(BOARD_CONSENT, r, 'board consent');
  eq(classifyDocument(HOLDER_CONSENT).type, 'written_consent', 'a stockholder consent is classified');
  const h = extractFields('written_consent', HOLDER_CONSENT);
  eq(v(h, 'consentType'), 'stockholder', 'consent: stockholder'); eq(v(h, 'effectiveDate'), '2024-04-05', 'consent: dated'); eq([v(h, 'officer1_name'), v(h, 'officer1_title')], ['Pat Sample', 'Treasurer'], 'stockholder consent: officer election');
  assert(h.warnings.length === 0 && !h.fields.issuance1_holder, 'stockholder consent: nothing is invented');
  snippetsOk(HOLDER_CONSENT, h, 'stockholder consent');
}
// ======================================================================================== stock purchase agreements
{
  eq(classifyDocument(RSPA).type, 'stock_purchase', 'a restricted stock purchase agreement is classified');
  const r = extractFields('stock_purchase', RSPA);
  eq([v(r, 'purchaser'), v(r, 'company')], ['Alex Founder', 'Example Test, Inc.'], 'RSPA: purchaser and company'); eq([v(r, 'shares'), v(r, 'price'), v(r, 'class')], [4000000, 0.0001, 'Common Stock'], 'RSPA: shares, price, class');
  eq(v(r, 'date'), '2024-03-15', 'RSPA: date');
  eq([v(r, 'vestingMonths'), v(r, 'vestingCliff'), v(r, 'vestingEvery'), v(r, 'vestingStart'), v(r, 'repurchaseOption')], [48, 12, 1, '2024-03-15', true], 'RSPA: vesting (48 months, 12 cliff, monthly, start) and the repurchase option');
  snippetsOk(RSPA, r, 'RSPA');
  eq(classifyDocument(FSPA).type, 'stock_purchase', 'a founder stock purchase agreement is classified');
  const f = extractFields('stock_purchase', FSPA);
  eq([v(f, 'purchaser'), v(f, 'company'), v(f, 'shares'), v(f, 'price'), v(f, 'date')], ['Riley Tester', 'Sample Labs Inc.', 2500000, 0.001, '2024-06-03'], 'founder SPA: parties, shares, price, date');
  eq([v(f, 'vestingMonths'), v(f, 'vestingEvery'), v(f, 'repurchaseOption')], [48, 3, true], 'founder SPA: four years quarterly with a repurchase option');
  assert(!f.fields.vestingCliff && !f.fields.vestingStart, 'founder SPA: no cliff or start date is invented');
  snippetsOk(FSPA, f, 'founder SPA');
}
// ======================================================================================== 83(b)
{
  eq(classifyDocument(E83B).type, 'election_83b', 'an 83(b) election is classified');
  const r = extractFields('election_83b', E83B);
  eq(v(r, 'taxpayer'), 'Alex Founder', '83(b): taxpayer'); eq(v(r, 'shares'), 4000000, '83(b): shares'); eq(v(r, 'transferDate'), '2024-03-15', '83(b): date of transfer');
  eq([v(r, 'amountPaid'), v(r, 'fairMarketValue')], [400, 400], '83(b): amount paid and fair market value'); eq(v(r, 'taxYear'), 2024, '83(b): tax year'); eq(v(r, 'signedOn'), '2024-03-20', '83(b): date signed');
  assert(!JSON.stringify(r).includes('000-00-0000'), '83(b): the taxpayer identification number is never read');
  snippetsOk(E83B, r, '83(b)');
}
// ======================================================================================== YC post-money SAFE
{
  eq(classifyDocument(SAFE_TEXT).type, 'safe', 'a SAFE with the YC wording is classified');
  const r = extractFields('safe', SAFE_TEXT);
  eq([v(r, 'investor'), v(r, 'amount'), v(r, 'date'), v(r, 'company'), v(r, 'state')], ['Northwind Seed Fund', 750000, '2025-05-01', 'Example Test, Inc.', 'Delaware'], 'SAFE: investor, amount, date, company and state from the YC sentence');
  eq([v(r, 'cap'), v(r, 'safeKind')], [15000000, 'cap'], 'SAFE: post-money valuation cap'); assert(!r.fields.discount, 'SAFE: no discount invented');
  assert(r.fields.investor.confidence >= 0.9, 'SAFE: the exact YC sentence gives high confidence');
  snippetsOk(SAFE_TEXT, r, 'SAFE');
  // the repo's own YC form text, filled in by renderYcSafe, is the anchor: all three official forms must be read back
  const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  const cap = plain(renderYcSafe('cap', { company: 'Example Test, Inc.', investor: 'Harbor Test Angels', amount: 250000, cap: 12000000, date: '2025-06-10', state: 'Delaware' }));
  eq(classifyDocument(cap).type, 'safe', 'the rendered YC cap form is classified as a SAFE');
  const rc = extractFields('safe', cap);
  eq([v(rc, 'investor'), v(rc, 'amount'), v(rc, 'date'), v(rc, 'cap'), v(rc, 'safeKind'), v(rc, 'company'), v(rc, 'state')], ['Harbor Test Angels', 250000, '2025-06-10', 12000000, 'cap', 'Example Test, Inc.', 'Delaware'], 'the rendered YC cap form: every value read from its exact wording');
  const disc = plain(renderYcSafe('discount', { company: 'Example Test, Inc.', investor: 'Harbor Test Angels', amount: 100000, discountPct: 20, date: '2025-06-10', state: 'Delaware' }));
  const rd = extractFields('safe', disc);
  eq([classifyDocument(disc).type, v(rd, 'discount'), v(rd, 'safeKind'), v(rd, 'amount')], ['safe', 0.2, 'discount', 100000], 'the rendered YC discount form: Discount Rate 80% is a 20% discount');
  const mfn = plain(renderYcSafe('mfn', { company: 'Example Test, Inc.', investor: 'Harbor Test Angels', amount: 50000, date: '2025-06-10', state: 'Delaware' }));
  eq([classifyDocument(mfn).type, v(extractFields('safe', mfn), 'safeKind')], ['safe', 'mfn'], 'the rendered YC MFN form is a SAFE of kind mfn');
}
// ======================================================================================== FAST advisor agreement (Skala + SignWell)
let fastText = ''; // a complete one, for the server test further down
{
  const ID = '00000000-aaaa-4bbb-8ccc-000000000001';
  const block = (who) => `Signatures COMPANY Signature {{signature: 1:y:::::40}} Date {{autofill_date_signed:1:y:::::20}} Company Example Test, Inc Name Alex Founder Title CEO Email alex@example.test Address 1 Sample Road, Springfield ${who} Signature {{signature: 2:y:::::40}} Date {{autofill_date_signed:2:y:::::20}} Name Robin Q. Adviser Email Robin@advice.test Address 2 Sample Road, Springfield [ Remainder of Page Intentionally Left Blank ] Mar 14, 2026 Mar 09, 2026 Document ID: ${ID}`;
  const FAST = `skala.io 1 FOUNDER ADVISOR STANDARD TEMPLATE 3.0 Version 1.0 (August 2025)
This Founder Advisor Standard Template 3.0 (“ FAST ” or “ Agreement ”) is entered into by the parties listed below as of the date of the later signature (“ Effective Date ”). This FAST is one of the forms available at https://www.skala.io/fast.
“ Advisor Commitment ” 5 hours per month “ Advisory Services ” General advice “ Advisor Compensation ” Equity “ Equity Terms ” Form: Restricted Stock Number of Shares: 48,000 (1 % of company capitalization as of the Effective Date) Subject to regular dilution provisions Cliff: Yes: 3 months Vesting: Yes: 2-year monthly “ Exclusive Relationships ” No
${block('ADVISOR')} skala.io 2 1. Services. Advisor agrees to serve.
DEFINITIVE AGREEMENTS STOCK PURCHASE AGREEMENT “ Purchaser’s Shares ” Means 48,000 shares of Company’s common stock being acquired by Purchaser. “ Per-Share Price ” means $0.0001. “ Purchase Price ” means $4.80.
${block('P URCHASER')} 2. REPURCHASE OPTION AND VESTING 2.2. Vesting. 12.5% of the Shares will vest on the date 3 months from the Effective Date, and an additional 1/24 of the Shares will vest on the last day of each month thereafter until all of the Shares have vested. 2.3. Repurchase of Unvested Shares. Company will repurchase any unvested Shares. 2.4. Acceleration upon a Change of Control. Any unvested Shares will vest immediately prior to completion of a Change of Control. 3. RIGHT OF FIRST REFUSAL
Document ID: ${ID}`;
  const ev = (d, t, who, what) => `${d} ${t} UTC ${who} IP: 192.0.2.10`.replace('WHAT', what);
  const AUDIT = `
Completed Document Audit Report Completed with SignWell.com Title: Founder Advisor Standard Template (FAST) 3.0 Document ID: ${ID} Time Zone: (GMT+00:00) Coordinated Universal Time Files FAST 3.0.docx - 8 pages Mar 09, 2026 18:50:36 UTC Activity
${ev('Mar 09, 2026', '18:50:36', 'Alex Founder created the document via API (alex@example.test)')} ${ev('Mar 09, 2026', '18:51:02', 'Alex Founder signed the document (alex@example.test)')}
${ev('Mar 14, 2026', '18:38:03', 'Robin Q. Adviser first viewed document (robin@advice.test)')} ${ev('Mar 14, 2026', '18:42:56', 'Robin Q. Adviser signed the document (robin@advice.test)')} Document ID: ${ID}`;
  const r = analyzeDocument(FAST + AUDIT);
  eq([r.type, r.confidence >= 0.8], ['fast_agreement', true], 'FAST: recognised, not taken for the stock purchase agreement inside it');
  eq(['advisor', 'advisorEmail', 'company', 'equityForm', 'shares', 'price', 'class', 'vestingMonths', 'vestingCliff', 'vestingEvery', 'accelerationType', 'accelerationPct', 'date', 'signingId', 'includesPurchaseAgreement'].map((n) => v(r, n)),
    ['Robin Q. Adviser', 'robin@advice.test', 'Example Test, Inc', 'Restricted stock', 48000, 0.0001, 'Common Stock', 24, 3, 1, 'single', 100, '2026-03-14', ID, true], 'FAST: every key term, and the later signature is the date');
  eq(v(r, 'signatures'), 'Alex Founder (alex@example.test) 2026-03-09 18:51 UTC; Robin Q. Adviser (robin@advice.test) 2026-03-14 18:42 UTC', "FAST: who signed and when, from SignWell's report");
  eq(r.warnings, [], 'FAST: a complete file has no warnings'); snippetsOk(FAST + AUDIT, r, 'FAST');
  eq(classifyDocument(RSPA).type, 'stock_purchase', 'FAST: an ordinary stock purchase agreement is still one');
  // signatures that cannot be confirmed leave the date empty
  const half = analyzeDocument(FAST + AUDIT.replace('Robin Q. Adviser signed the document', 'Robin Q. Adviser declined the document'));
  assert(!half.fields.date && half.warnings.some((w) => /does not show a signature by Robin Q. Adviser/.test(w)), 'FAST: one side unsigned gives no date and says who');
  const none = analyzeDocument(FAST); assert(none.warnings.some((w) => /audit report was not found/.test(w)) && none.fields.date.confidence < LOW_CONFIDENCE, 'FAST: without the audit report the printed date is marked for checking');
  assert(!analyzeDocument(FAST.replaceAll('Mar 14, 2026 Mar 09, 2026', 'Mar 09, 2026')).fields.date, 'FAST: one printed date and no report is not both signatures');
  assert(analyzeDocument(FAST + AUDIT.replaceAll(ID, ID.replace(/1$/, '2'))).warnings.some((w) => /may belong to another document/.test(w)), "FAST: another document's audit report is noticed");
  assert(analyzeDocument(FAST.replace('Means 48,000', 'Means 84,000') + AUDIT).warnings.some((w) => /84,000/.test(w)), 'FAST: two different share counts are noticed');
  eq(['vestingMonths', 'vestingCliff'].map((n) => v(analyzeDocument(FAST.replace('Cliff: Yes: 3 months Vesting: Yes: 2-year monthly', 'Cliff: No Vesting: No') + AUDIT), n)), [0, 0], 'FAST: no cliff and no vesting are read as none');

  // the signature state shown in Documents: read from the stored text, only when the report covers every party
  const sig = (text, type = 'fast_agreement') => signedElsewhere({ type, text });
  eq(sig(r.text), { service: 'SignWell', id: ID, signers: [{ name: 'Alex Founder', on: '2026-03-09' }, { name: 'Robin Q. Adviser', on: '2026-03-14' }] }, 'FAST: a stored agreement shows who signed on SignWell');
  eq([sig(half.text), sig(none.text), sig(FAST + AUDIT.replaceAll(ID, ID.replace(/1$/, '2'))), sig(r.text, 'safe'), sig(''), signedElsewhere(null)], [null, null, null, null, null, null], 'FAST: one side unsigned, no report, another document\'s report, another type or no text is not shown as signed');
  fastText = r.text;
  const cell = signedElsewhereHtml({ service: 'SignWell', signers: [{ name: '<img src=x onerror=1>', on: '2026-03-09' }] });
  assert(/Signed on SignWell/.test(cell) && !cell.includes('<img'), 'FAST: a name read from the file is escaped');

  // the proposal: a stakeholder and equity in waiting, never the ledger
  const co = () => { const d = emptyCompany('Example Test, Inc.'); d.classes = [{ id: 'cs', name: 'Common Stock', kind: 'common', authorized: 10000000, par: 0.0001 }]; return d; };
  const go = (d, x = r) => proposeChanges('fast_agreement', x.fields, d, { filename: 'fast.pdf' });
  const put = (d, p = go(d)) => applyChanges(d, p, { selected: defaultSelection(p), confirmed: true, by: 'a@b.test', docId: 'doc_1' });
  let d = co(), p = go(d); const ledger = JSON.stringify(d.ledger);
  eq(p.items.map((i) => [i.kind, i.ledger, i.blocked]), [['stakeholder', false, null], ['promise', false, null], ['check', false, null]], 'FAST: proposes a stakeholder, equity in waiting and one thing to check');
  assert(/83\(b\) election was due by 2026-04-13/.test(p.items[2].detail), 'FAST: the signed purchase agreement raises the 83(b) date');
  put(d); const w = d.promised[0], h = d.stakeholders[0];
  eq([h.name, h.email, h.relationship, w.holderId === h.id, w.form, w.shares, w.classId, w.agreedOn, w.waitMonths, w.months, w.cliffMonths, w.acceleration, w.importedFrom, JSON.stringify(d.ledger) === ledger], ['Robin Q. Adviser', 'robin@advice.test', 'advisor', true, 'shares', 48000, 'cs', '2026-03-14', 3, 24, 3, 'single', 'doc_1', true], 'FAST: applying adds both and leaves the ledger alone');
  p = go(d); eq([p.items.find((i) => i.kind === 'promise').same, defaultSelection(p)], [true, []], 'FAST: the same agreement again adds nothing');
  d.promised[0].shares = 100; assert(/already has 100 in Equity in waiting/.test(go(d).items.find((i) => i.kind === 'promise').blocked), 'FAST: a different open promise is not added to');
  d = co(); d.stakeholders = [{ id: 's1', name: 'Rob Adviser', email: 'ROBIN@advice.test', type: 'individual', relationship: 'advisor' }]; put(d);
  eq([d.stakeholders.length, d.promised[0].holderId], [1, 's1'], 'FAST: someone on record under a shorter name is matched by email');
  d.promised = []; d.ledger.push({ id: 't', type: 'issue', date: '2026-04-01', holderId: 's1', classId: 'cs', shares: 48000, price: 0.0001 });
  assert(/already in the ledger/.test(go(d).items.find((i) => i.kind === 'promise').blocked), 'FAST: shares already issued are not promised again');
  d = co(); d.classes = []; assert(go(d).items.find((i) => i.kind === 'promise').blocked === 'Choose a share class.', 'FAST: needs a share class');
  const opt = analyzeDocument(FAST.replace('Form: Restricted Stock Number of Shares', 'Form: Stock Options Number of Options') + AUDIT);
  d = co(); d.pools = []; assert(v(opt, 'equityForm') === 'Stock options' && /equity plan/.test(go(d, opt).items.find((i) => i.kind === 'promise').blocked), 'FAST: options need an equity plan');
  d = co(); p = go(d); let threw = ''; try { applyChanges(d, p, { selected: [p.items[1].id], confirmed: true }); } catch (e) { threw = e.message; }
  assert(/needs the stakeholder Robin/.test(threw) && !d.promised?.length, 'FAST: the equity cannot be added without the person');
  assert(!go(co(), half).items.some((i) => i.kind === 'promise'), 'FAST: nothing is promised until both sides have signed');
}
// ======================================================================================== unknown, and classifier discipline
{
  const c = classifyDocument(UNKNOWN); eq([c.type, c.confidence], ['unknown', 0], 'an ordinary message is unknown');
  const r = extractFields('unknown', UNKNOWN); eq(r.fields, {}, 'unknown: no fields'); assert(r.warnings.length === 1, 'unknown: a warning explains');
  const a = analyzeDocument(UNKNOWN); assert(a.type === 'unknown' && a.text.includes('offsite') && Object.keys(a.fields).length === 0, 'unknown: analyzeDocument keeps the text and no fields');
  eq(analyzeDocument(RSPA, 'safe').type, 'safe', 'a type chosen by the person overrides the classifier'); eq(analyzeDocument(RSPA, 'safe').confidence, 1, '... and has full confidence');
  assert(classifyDocument(`This agreement mentions bylaws and a registered agent and the certificate of incorporation in passing, nothing more.`).type === 'unknown', 'passing mentions do not classify a document');
  assert(classifyDocument(CHARTER).type !== 'agent_designation' && classifyDocument(BOARD_CONSENT).type !== 'bylaws' && classifyDocument(SAFE_TEXT).type !== 'stock_purchase', 'close neighbours are told apart (charter vs agent, consent vs bylaws, SAFE vs purchase agreement)');
  assert(fieldLabel('ein') && /Share class 2: authorized shares/.test(fieldLabel('class2_authorized')) && fieldKind('dueDate') === 'date' && fieldKind('shares') === 'number' && fieldKind('repurchaseOption') === 'bool' && fieldKind('legalName') === 'text', 'field labels and input kinds');
  assert(TYPE_IDS.every((t) => Array.isArray(EXPECTED_FIELDS[t])), 'every type lists its expected fields');
}
// OCR noise on a whole document: the same values come out
{
  const noisy = RSPA.replace('4,000,000', '4,OOO,OOO').replace('Repurchase Option.', 'Repurchase Op-\ntion.').replace(/\n/g, '\n\n').replace('is made as of', 'is made\nas of');
  const r = analyzeDocument(noisy);
  eq([r.type, v(r, 'shares'), v(r, 'date'), v(r, 'vestingMonths')], ['stock_purchase', 4000000, '2024-03-15', 48], 'noisy RSPA (O for zero, hyphenated break, blank lines) reads the same');
}

// ======================================================================================== apply mappings and conflicts
const fieldsOf = (text, type) => extractFields(type, text).fields;
const fresh = () => { const d = emptyCompany('Example Test, Inc.'); d.company.incorporated = '2024-03-12'; return d; };
const snap = (d) => JSON.stringify(d);
const item = (p, id) => p.items.find((i) => i.id === id);
const confirmApply = (d, p, ids, o = {}) => applyChanges(d, p, { selected: ids ?? defaultSelection(p), confirmed: true, by: 'tester@example.test', filename: 'doc.pdf', docId: 'doc_test', now: '2025-01-02T03:04:05.000Z', ...o });

// ---- EIN
{
  const d = fresh(); const before = snap(d);
  const p = proposeChanges('ein_notice', fieldsOf(EIN_NOTICE, 'ein_notice'), d);
  assert(snap(d) === before, 'proposeChanges does not change the company data');
  const e = item(p, 'profile:company.ein');
  assert(e && e.to === '00-0000001' && !e.conflict && e.sensitive && e.defaultOn, 'EIN: proposed as a company profile update, sensitive, on by default');
  eq(item(p, 'profile:company.taxForm').to, '1120', 'EIN notice: the tax form is proposed too');
  const res = confirmApply(d, p);
  assert(d.company.ein === '00-0000001' && d.company.taxForm === '1120' && res.applied.length === 2, 'EIN: applying sets the company EIN and tax form');
  assert(res.applied.every((a) => !JSON.stringify(a).includes('00-0000001')), 'EIN: the applied summary never contains the EIN');
  eq(d.imports.at(-1).format, 'document', 'applying is recorded in the import history');
  // conflict
  const d2 = fresh(); d2.company.ein = '00-0000009';
  const p2 = proposeChanges('ein_notice', fieldsOf(EIN_NOTICE, 'ein_notice'), d2);
  const c2 = item(p2, 'profile:company.ein');
  assert(c2.conflict && !c2.defaultOn && !defaultSelection(p2).includes(c2.id) && !c2.conflict.includes('0000009') && !c2.conflict.includes('0000001'), 'EIN conflict: the EIN differs, is off by default, and the message masks both numbers');
  assert(p2.conflicts.length === 1, 'EIN conflict: listed in conflicts');
  confirmApply(d2, p2); assert(d2.company.ein === '00-0000009', 'EIN conflict: unselected, the existing EIN is kept');
  confirmApply(d2, p2, [c2.id]); assert(d2.company.ein === '00-0000001', 'EIN conflict: replaced only when the person selects it');
  const d3 = fresh(); d3.company.ein = '00-0000001'; assert(item(proposeChanges('ein_notice', fieldsOf(EIN_NOTICE, 'ein_notice'), d3), 'profile:company.ein').same, 'EIN: an identical EIN is shown as already on record');
  const d4 = fresh(); d4.company.name = 'Other Corp.';
  assert(item(proposeChanges('ein_notice', fieldsOf(EIN_NOTICE, 'ein_notice'), d4), 'check:legalName')?.conflict, 'EIN: a legal name that differs from the company is flagged');
}
// ---- charter
{
  const d = fresh(); const before = snap(d);
  const p = proposeChanges('charter', fieldsOf(CHARTER, 'charter'), d);
  assert(snap(d) === before, 'charter: proposing changes nothing');
  assert(item(p, 'profile:company.fileNumber').to === '0000001' && item(p, 'profile:company.state').same === true, 'charter: file number proposed, matching state shown as on record');
  const pref = item(p, 'class:series seed preferred');
  assert(pref.kind === 'class' && pref.op.op === 'addClass' && pref.op.cls.authorized === 5000000 && pref.op.cls.kind === 'preferred', 'charter: the preferred class is created');
  const com = item(p, 'class:common'); assert(com.op.op === 'updateClass' && com.op.par === 0.00001 && !com.conflict, 'charter: the existing Common class (same authorized count) only gets its par value');
  confirmApply(d, p);
  assert(d.classes.length === 2 && d.classes.find((c) => c.name === 'Series Seed Preferred').authorized === 5000000 && d.classes.find((c) => c.kind === 'common').par === 0.00001 && d.company.fileNumber === '0000001', 'charter: applying creates the class, sets par and the file number');
  const d2 = fresh(); d2.classes[0].authorized = 8000000;
  const p2 = proposeChanges('charter', fieldsOf(CHARTER, 'charter'), d2);
  const c2 = item(p2, 'class:common');
  assert(c2.conflict && /8,000,000 authorized on record, 10,000,000 in the document/.test(c2.conflict) && !c2.defaultOn, 'charter conflict: a class with different authorized shares is shown and off by default');
  confirmApply(d2, p2); assert(d2.classes[0].authorized === 8000000, 'charter conflict: not applied unless selected');
  const d3 = fresh(); d3.company.name = 'Different Name Inc.'; d3.company.incorporated = '2023-01-01';
  const p3 = proposeChanges('charter', fieldsOf(CHARTER, 'charter'), d3);
  assert(item(p3, 'profile:company.name').conflict && item(p3, 'profile:company.incorporated').conflict, 'charter conflict: a different name and incorporation date are flagged');
  // issued shares above the new authorization
  const d4 = fresh(); const hid = 'sh_x'; d4.stakeholders.push({ id: hid, name: 'Holder One' }); d4.ledger.push({ id: 'tx_1', type: 'issue', date: '2024-04-01', holderId: hid, classId: d4.classes[0].id, shares: 9000000, price: 0.0001 });
  const c4 = item(proposeChanges('charter_amendment', { ...fieldsOf(AMENDMENT, 'charter_amendment'), class1_authorized: { value: 5000000 } }, d4), 'class:common');
  assert(/9,000,000 shares are already issued, more than the 5,000,000 authorized/.test(c4.conflict), 'amendment conflict: shares already issued exceed the new authorization');
  const pa = proposeChanges('charter_amendment', fieldsOf(AMENDMENT, 'charter_amendment'), fresh());
  assert(!pa.items.some((i) => i.id === 'profile:company.incorporated') && item(pa, 'class:common').conflict, 'amendment: the incorporation date is untouched; a changed authorized count is a conflict to confirm');
}
// ---- agent
{
  const d = fresh(); d.company.agent = { name: 'Old Agent LLC', address: '1 Old Street', through: '2025-12-31' };
  const p = proposeChanges('agent_designation', fieldsOf(AGENT, 'agent_designation'), d);
  const a = item(p, 'profile:company.agent'); assert(a.conflict && /Old Agent LLC/.test(a.conflict) && !a.defaultOn, 'agent: a different agent on record is a conflict');
  confirmApply(d, p, [a.id]); assert(d.company.agent.name === 'Harbor Test Agents LLC' && d.company.agent.through === '2025-12-31' && d.company.agent.since === '2024-04-01', 'agent: applied, keeping the plan-paid-through date');
  const p2 = proposeChanges('agent_designation', fieldsOf(AGENT, 'agent_designation'), fresh()); assert(!item(p2, 'profile:company.agent').conflict && item(p2, 'profile:company.agent').defaultOn, 'agent: no conflict when none is on record');
}
// ---- charter agent, annual report, good standing
{
  const pc = proposeChanges('charter', fieldsOf(CHARTER, 'charter'), fresh());
  assert(item(pc, 'profile:company.agent')?.defaultOn && item(pc, 'profile:company.agent').op.value.address === '200 Placeholder Avenue, Dover, DE 19901', 'charter: the registered agent is proposed when none is on record');
  // a California statement for a Delaware company: its agent is the California agent, so it is a conflict, off by default
  const de = fresh(); const pd = proposeChanges('annual_report', fieldsOf(CA_STATEMENT, 'annual_report'), de);
  const ag = item(pd, 'profile:company.agent'); assert(ag && !ag.defaultOn && /filed in California/.test(ag.conflict), 'statement from another state: the agent is a conflict, off by default');
  assert(!item(pd, 'profile:company.fileNumber') && item(pd, 'check:reportFileNumber'), 'statement from another state: its file number is not offered as the state file number');
  assert(item(pd, 'profile:company.address')?.defaultOn, 'statement: the principal office is offered as the company address');
  // the same statement for a California company applies its agent and file number
  const ca = fresh(); ca.company.state = 'California'; const pca = proposeChanges('annual_report', fieldsOf(CA_STATEMENT, 'annual_report'), ca);
  confirmApply(ca, pca);
  eq([ca.company.agent?.name, ca.company.fileNumber, ca.company.address], ['Golden Test Agents Inc.', '5550001', '500 Sample Lane, Suite 2, San Francisco, CA 94105'], 'statement from the home state: agent, file number and address applied');
  // good standing: confirms the file number, flags a different name and a bad status
  const pg = proposeChanges('good_standing', fieldsOf(GOOD_STANDING, 'good_standing'), fresh());
  assert(item(pg, 'profile:company.fileNumber')?.defaultOn && !item(pg, 'check:certName') && !item(pg, 'check:certStatus'), 'good standing: file number offered; the all-caps name matches; status is fine');
  const pg2 = proposeChanges('good_standing', { ...fieldsOf(GOOD_STANDING, 'good_standing'), status: { value: 'Forfeited' }, name: { value: 'Other Co, Inc.' } }, fresh());
  assert(item(pg2, 'check:certStatus') && item(pg2, 'check:certName'), 'good standing: a forfeited status and another name are flagged');
}
// ---- franchise tax
{
  const d = fresh();
  const p = proposeChanges('franchise_tax', fieldsOf(FRANCHISE, 'franchise_tax'), d);
  const t = item(p, 'task:2025-03-01'); assert(t && t.op.date === '2025-03-01' && /franchise tax 2024: pay \$400/.test(t.op.title), 'franchise tax: a deadline is proposed');
  confirmApply(d, p); assert(d.tasks.length === 1 && d.tasks[0].date === '2025-03-01' && d.company.fileNumber === '0000001', 'franchise tax: applying adds the deadline task and the file number');
  assert(item(proposeChanges('franchise_tax', fieldsOf(FRANCHISE, 'franchise_tax'), d), 'task:2025-03-01').same, 'franchise tax: the same deadline is not added twice');
}
// ---- bylaws
{
  const d = fresh(); d.board = { seats: [{ id: 's1', label: 'Seat 1' }, { id: 's2', label: 'Seat 2' }] };
  const p = proposeChanges('bylaws', fieldsOf(BYLAWS, 'bylaws'), d);
  assert(item(p, 'profile:company.fiscalYearEnd').to === '12-31' && item(p, 'profile:company.bylaws').op.value.boardSize === 3, 'bylaws: fiscal year end and board size proposed');
  assert(/bylaws fix the board at 3 but 2 seats/.test(item(p, 'check:seats').conflict) && item(p, 'check:seats').checkOnly, 'bylaws: a board seat count that differs is flagged, informational only');
  confirmApply(d, p); assert(d.company.fiscalYearEnd === '12-31' && d.company.bylaws.boardSizeMode === 'fixed', 'bylaws: applied');
  let threw = false; try { confirmApply(d, p, ['check:seats']); } catch { threw = true; } assert(threw, 'bylaws: an informational item cannot be applied');
}
// ---- written consent: stock and grants become DRAFT sets, never ledger entries
{
  const d = fresh(); const before = snap(d);
  const p = proposeChanges('written_consent', fieldsOf(BOARD_CONSENT, 'written_consent'), d, { filename: 'consent.pdf' });
  assert(snap(d) === before, 'consent: proposing changes nothing');
  const sh = item(p, 'draft:shares'), op = item(p, 'draft:options');
  assert(sh && sh.op.rows[0].shares === 4000000 && sh.op.rows[0].price === 0.0001 && !sh.ledger, 'consent: the stock issuance is a draft issuance set (not ledger-changing)');
  assert(op && op.op.rows[0].shares === 50000 && op.op.rows[0].strike === 0.12 && /Vesting is not read from a consent/.test(op.detail), 'consent: the option grant is a draft grant set, vesting left to be completed');
  assert(item(p, 'stakeholder:alex founder') && item(p, 'stakeholder:jordan tester'), 'consent: holders that are not in the company are proposed as new stakeholders');
  const pool = item(p, 'ledger:pool'); assert(pool.ledger && pool.op.entry.shares === 1500000 && pool.op.entry.date === '2024-03-20', 'consent: the plan reserve is a ledger-changing entry, flagged as such');
  assert(item(p, 'pool:plan').op.name === '2024 Equity Incentive Plan', 'consent: the adopted plan is proposed');
  const f = item(p, 'fmv:v409a'); assert(f.op.value === 0.12 && f.op.date === '2024-03-01', 'consent: a 409A value is proposed');
  assert(item(p, 'signatory:alex founder').op.title === 'Chief Executive Officer' && item(p, 'signatory:sam sample').op.title === 'Secretary', 'consent: officers are proposed as signatories');
  // apply everything except ledger items: no ledger entry may appear
  const ids = defaultSelection(p).filter((i) => !i.startsWith('ledger:'));
  const ledgerBefore = d.ledger.length;
  const res = confirmApply(d, p, ids);
  assert(d.ledger.length === ledgerBefore && res.ledgerEntryIds.length === 0, 'consent: applying the non-ledger items adds no ledger entry');
  assert(d.drafts.length === 2 && d.drafts[0].status === 'draft' && d.drafts[0].rows[0].holderId === findHolder(d, 'Alex Founder').id && d.drafts[0].kind === 'shares', 'consent: two draft sets exist, unapproved, with the new holders resolved');
  assert(d.drafts[1].rows[0].poolId === d.pools[0].id, 'consent: the grant rows use an equity plan');
  assert(d.fmvs.length === 1 && d.company.signatories.length === 2 && d.pools.some((x) => x.name === '2024 Equity Incentive Plan'), 'consent: valuation, signatories and plan applied');
  // the reserve entry only on explicit selection, and it is a normal ledger entry
  const res2 = confirmApply(d, proposeChanges('written_consent', fieldsOf(BOARD_CONSENT, 'written_consent'), d), ['ledger:pool']);
  assert(res2.ledgerEntryIds.length === 1 && d.ledger.length === ledgerBefore + 1 && d.ledger.at(-1).type === 'pool' && d.ledger.at(-1).shares === 1500000 && d.ledger.at(-1).importedFrom === 'doc_test', 'consent: the reserve entry is added only when selected, and points back at the document');
  assert(deriveState(d, '2025-01-01').pools.find((x) => x.name === '2024 Equity Incentive Plan').reservedTotal === 1500000, 'consent: the ledger reserve takes effect in the derived cap table');
  // an issuance over the authorized shares conflicts
  const big = { ...fieldsOf(BOARD_CONSENT, 'written_consent'), issuance1_shares: { value: 99000000 } };
  assert(/only 10,000,000 are authorized and unissued/.test(item(proposeChanges('written_consent', big, fresh()), 'draft:shares').conflict), 'consent: an issuance larger than the authorized shares is a conflict');
  // a missing class blocks the issuance
  const noCls = { ...fieldsOf(BOARD_CONSENT, 'written_consent'), issuance1_class: { value: 'Series Z Preferred Stock' } };
  const pb = proposeChanges('written_consent', noCls, fresh()); assert(pb.items.some((i) => i.blocked && /Series Z Preferred/.test(i.blocked)), 'consent: an unknown share class blocks the draft row');
}
// ---- RSPA -> issue with restricted vesting, then 83(b)
const rspaData = () => { const d = fresh(); return d; };
{
  const d = rspaData();
  const p = proposeChanges('stock_purchase', fieldsOf(RSPA, 'stock_purchase'), d, { filename: 'rspa.pdf' });
  const iss = item(p, 'ledger:issue');
  assert(iss.ledger && iss.op.entry.type === 'issue' && iss.op.entry.shares === 4000000 && iss.op.entry.price === 0.0001 && iss.op.entry.restricted.months === 48 && iss.op.entry.restricted.cliffMonths === 12 && iss.op.entry.restricted.vestStart === '2024-03-15' && iss.op.entry.restricted.every === 1, 'RSPA: proposes an issue with restricted vesting (48 months, 12 cliff, monthly)');
  assert(item(p, 'stakeholder:alex founder').op.relationship === 'founder' && p.warnings.some((w) => /83\(b\)/.test(w)), 'RSPA: the purchaser is proposed as a founder stakeholder; an 83(b) reminder is given');
  const n = d.ledger.length; confirmApply(d, p);
  assert(d.ledger.length === n + 1 && d.ledger.at(-1).holderId === findHolder(d, 'Alex Founder').id, 'RSPA: applying records the issue against the new stakeholder');
  const st = deriveState(d, '2024-03-16'); const cert = st.certs.find((c) => c.shares === 4000000);
  assert(cert && cert.restricted && cert.restricted.months === 48 && cert.awardType === 'RSA', 'RSPA: the ledger derives restricted stock (RSA) from the entry');
  // duplicate detection
  const dup = proposeChanges('stock_purchase', fieldsOf(RSPA, 'stock_purchase'), d);
  assert(/identical issuance/.test(item(dup, 'ledger:issue').conflict) && !item(dup, 'ledger:issue').defaultOn, 'RSPA: an identical existing issuance is a conflict');
  // 83(b) marks the matching issuance
  const pe = proposeChanges('election_83b', fieldsOf(E83B, 'election_83b'), d);
  const el = pe.items.find((i) => i.kind === 'election'); assert(el && !el.conflict && !el.blocked && el.op.filedOn === '2024-03-20', '83(b): matched to the restricted issuance, with the signed date');
  const sBefore = elections83b(d, deriveState(d, '2024-03-25'), '2024-03-25').find((r) => r.txId === el.op.txId); assert(sBefore.status === 'due', '83(b): before importing, the tracker shows the election as due');
  confirmApply(d, pe);
  const sAfter = elections83b(d, deriveState(d, '2024-03-25'), '2024-03-25').find((r) => r.txId === el.op.txId); assert(sAfter.status === 'filed' && sAfter.filedOn === '2024-03-20' && sAfter.proofSaved, '83(b): applying marks the matching issuance as filed, with proof saved');
  // conflicts and blocks
  const bad = proposeChanges('election_83b', { ...fieldsOf(E83B, 'election_83b'), shares: { value: 3000000 }, amountPaid: { value: 999 } }, d);
  assert(/covers 3,000,000 shares/.test(bad.items.find((i) => i.kind === 'election').conflict) && /999/.test(bad.items.find((i) => i.kind === 'election').conflict), '83(b): different shares or amount paid are conflicts');
  const none = proposeChanges('election_83b', fieldsOf(E83B, 'election_83b'), fresh());
  assert(none.items.some((i) => i.blocked) && none.items.every((i) => !i.op), '83(b): with no matching issuance nothing can be applied');
  let threw = false; try { confirmApply(fresh(), none, none.items.map((i) => i.id)); } catch { threw = true; } assert(threw, '83(b): applying a blocked item throws');
  const noDate = proposeChanges('election_83b', { ...fieldsOf(E83B, 'election_83b'), signedOn: undefined }, d);
  assert(/date the election was signed/.test(noDate.items.find((i) => i.kind === 'election').blocked), '83(b): without a signed date the election cannot be marked filed');
}
// ---- SAFE
{
  const d = fresh();
  const p = proposeChanges('safe', fieldsOf(SAFE_TEXT, 'safe'), d, { filename: 'safe.pdf' });
  const s = item(p, 'ledger:safe');
  assert(s.ledger && s.op.entry.type === 'safe' && s.op.entry.amount === 750000 && s.op.entry.cap === 15000000 && s.op.entry.discount === 0 && s.op.entry.date === '2025-05-01' && s.op.entry.label === 'SAFE-1', 'SAFE: proposes a safe entry with amount, cap and date');
  assert(item(p, 'stakeholder:northwind seed fund').op.holderType === 'entity' && item(p, 'stakeholder:northwind seed fund').op.relationship === 'investor', 'SAFE: the investor is proposed as an entity stakeholder');
  confirmApply(d, p);
  const st = deriveState(d, '2025-06-01'); assert(st.safes.length === 1 && st.safes[0].cap === 15000000 && st.safes[0].status === 'outstanding', 'SAFE: applying makes an outstanding SAFE in the derived state');
  assert(/identical SAFE/.test(item(proposeChanges('safe', fieldsOf(SAFE_TEXT, 'safe'), d), 'ledger:safe').conflict), 'SAFE: a duplicate (same investor, amount, date) is a conflict');
}
// ---- unknown
{
  const d = fresh(); const p = proposeChanges('unknown', {}, d); assert(p.items.length === 0 && p.warnings.length === 1, 'unknown: nothing is proposed');
}

// ======================================================================================== nothing applied without confirmation
{
  const d = fresh(); const p = proposeChanges('ein_notice', fieldsOf(EIN_NOTICE, 'ein_notice'), d); const before = snap(d);
  let err = null; try { applyChanges(d, p, { selected: defaultSelection(p), by: 'x' }); } catch (e) { err = e; }
  assert(err instanceof NotConfirmedError && snap(d) === before, 'applyChanges without confirmed: true throws and changes nothing');
  err = null; try { applyChanges(d, p, { selected: defaultSelection(p), confirmed: 'yes' }); } catch (e) { err = e; }
  assert(err instanceof NotConfirmedError && snap(d) === before, 'a truthy but non-true confirmation is not a confirmation');
  const none = applyChanges(d, p, { selected: [], confirmed: true });
  assert(none.applied.length === 0 && snap(d) === before, 'confirmed with nothing selected applies nothing and records nothing');
  assert(proposeChanges('safe', fieldsOf(SAFE_TEXT, 'safe'), d) && snap(d) === before && defaultSelection(proposeChanges('safe', fieldsOf(SAFE_TEXT, 'safe'), d)).includes('ledger:safe'), 'proposals never touch the data; a ledger item is only a default selection, applied by an explicit confirmed call');
  // a holder that is not selected cannot be silently invented for a ledger entry
  const ps = proposeChanges('safe', fieldsOf(SAFE_TEXT, 'safe'), fresh());
  let missing = false; try { confirmApply(fresh(), ps, ['ledger:safe']); } catch { missing = true; } assert(missing, 'a ledger entry whose new stakeholder is not also selected is refused');
}

// ======================================================================================== masking and sensitive data
{
  eq(maskEin('00-0000001'), '••-•••0001', 'maskEin keeps only the last four digits'); eq(maskEin('000000001'), '••-•••0001', 'maskEin accepts unformatted digits'); eq(maskEin(''), '', 'maskEin of nothing is nothing'); assert(!/\d/.test(maskEin('12345')), 'maskEin hides a malformed value completely');
  eq(maskValue('ein', '00-0000001'), '••-•••0001', 'maskValue masks the ein field'); eq(maskValue('legalName', 'Example Test, Inc.'), 'Example Test, Inc.', 'maskValue leaves other fields'); assert(isSensitiveField('ein') && !isSensitiveField('shares'), 'ein is the sensitive field');
  eq(maskEinsInText('EIN 00-0000001 and 12 - 3456789 but not 123-45-6789'), 'EIN ••-•••0001 and ••-•••6789 but not 123-45-6789', 'maskEinsInText masks EIN-shaped tokens only');
  eq(scrubEins({ a: ['x 00-0000001'], b: { c: 'ok' }, n: 3 }), { a: ['x ••-•••0001'], b: { c: 'ok' }, n: 3 }, 'scrubEins works through nested values');
  // exports
  const d = fresh(); d.company.ein = '00-0000001';
  assert(!JSON.stringify(exportableData(d)).includes('00-0000001') && JSON.stringify(exportableData(d, { includeSensitive: true })).includes('00-0000001') && d.company.ein === '00-0000001', 'data export: the EIN is left out unless explicitly included, and the original is untouched');
  // holder portal snapshots
  const s = sampleCompany(); s.company.ein = '00-0000001'; s.stakeholders[0].email = 'holder@example.test'; s.stakeholders[0].portalInvited = true;
  const one = holderSnapshot(s, s.stakeholders[0].id, '2025-01-01');
  assert(!JSON.stringify(one).includes('00-0000001') && !JSON.stringify(one).includes('0000001'), 'holder portal snapshot: the company EIN is not in it');
  s.tasks = [{ id: 't', date: '2025-02-01', title: 'File with EIN 00-0000001', done: false }]; s.packets = [];
  const pub = snapshotsForPublish(s, '2025-01-01'); assert(pub.length === 1 && !JSON.stringify(pub).includes('00-0000001'), 'published snapshots are scrubbed of EIN-shaped values');
  // nothing logs values
  const src = ['docTypes.js', 'docApply.js', 'docSensitive.js', 'docStore.js', 'docImportUi.js', '../api/_lib/accounts/documents.js'].map((f) => readFileSync(new URL('./' + f, import.meta.url), 'utf8')).join('\n');
  assert(!/console\.(log|info|debug|warn|error)/.test(src), 'the document import code never logs (no console calls)');
}

// ======================================================================================== the encrypted document store
{
  const ORIGIN = 'https://equity.example.test';
  const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
  const keys = loadKeys(env); const store = new MemoryAccountStore(); let NOW = Date.parse('2026-06-15T12:00:00Z');
  const client = () => {
    const c = { cookie: '' };
    c.call = async (method, path, body, { raw, type, origin = ORIGIN } = {}) => {
      const h = {}; if (method !== 'GET') { h['content-type'] = type || 'application/json'; h.origin = origin; } if (c.cookie) h.cookie = 'account_session=' + c.cookie;
      const res = await handleAccount(new Request('https://equity.example.test/api/account' + path, { method, headers: h, body: method === 'GET' ? undefined : (raw || JSON.stringify(body ?? {})) }), env, { store, now: NOW });
      const sc = res.headers.get('set-cookie'); const val = sc?.match(/^account_session=([^;]*)/)?.[1]; if (val !== undefined) c.cookie = val;
      const ct = res.headers.get('content-type') || ''; let out = {};
      if (ct.includes('json')) { try { out = await res.json(); } catch { /* none */ } } else out = Buffer.from(await res.arrayBuffer());
      return { status: res.status, body: out, headers: res.headers };
    };
    return c;
  };
  const A = client(), V = client(), B = client(), M = client();
  for (const [c, n] of [[A, 'alice'], [V, 'vera'], [B, 'bob'], [M, 'mallory']]) await c.call('POST', '/signup', { name: n, email: n + '@x.test', password: n + '-password-1' });
  const CO = (await A.call('POST', '/companies', { name: 'Acme, Inc.', data: emptyCompany('Acme, Inc.') })).body.company.id;
  const OTHER = (await B.call('POST', '/companies', { name: 'Bobco', data: emptyCompany('Bobco') })).body.company.id;
  const uidOf = async (e) => (await store.getUserByEmail(e)).id;
  await store.putMembership({ userId: await uidOf('vera@x.test'), companyId: CO, role: 'viewer', createdAt: NOW });

  // a small PDF-looking file (the store checks magic bytes only) with a marker we can search for in storage
  const MARK = 'ZEBRA-SECRET-MARKER';
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(MARK), randomBytes(2000)]);
  const DOC = 'doc_abc12345';
  const rec = { filename: 'cp575-' + MARK + '.pdf', type: 'ein_notice', typeLabel: DOC_TYPES.ein_notice, uploadedAt: NOW, uploadedBy: 'alice@x.test', sha256: 'f'.repeat(64), text: 'Employer Identification Number: 00-0000001 ' + MARK, fields: { ein: '00-0000001' }, snippets: { ein: 'EIN 00-0000001' }, applied: [{ id: 'profile:company.ein', label: 'Company EIN' }], status: 'applied' };
  const put = (c, co, id, bytes, o = {}) => c.call('PUT', `/companies/${co}/documents/${id}/file`, null, { raw: bytes, type: 'application/octet-stream', ...o });

  let r = await put(V, CO, DOC, pdf); assert(r.status === 403, 'store: a viewer cannot upload');
  r = await put(M, CO, DOC, pdf); assert(r.status === 404, 'store: a non-member cannot upload (404, nothing revealed)');
  r = await put(A, CO, DOC, pdf, { origin: 'https://evil.example.test' }); assert(r.status === 403, 'store: the upload is Origin-checked');
  r = await put(A, CO, DOC, pdf, { type: 'application/json' }); assert(r.status === 415, 'store: the upload must be application/octet-stream');
  r = await put(A, CO, DOC, Buffer.from('MZ not a pdf or image')); assert(r.status === 400 && r.body.error.code === 'unsupported_file', 'store: only PDF, PNG and JPEG are accepted');
  r = await put(A, CO, DOC, Buffer.alloc(MAX_FILE_BYTES + 1, 0x25)); assert(r.status === 413 || r.status === 400, 'store: a file over 25 MB is refused');
  assert(MAX_FILE_BYTES === 25 * 1024 * 1024, 'store: the limit is 25 MB');
  r = await A.call('PUT', `/companies/${CO}/documents/${DOC}`, { record: rec }); assert(r.status === 409 && r.body.error.code === 'file_missing', 'store: a record needs its file first');
  r = await put(A, CO, DOC, pdf); assert(r.status === 200 && r.body.size === pdf.length && r.body.mime === 'application/pdf', 'store: an owner uploads the PDF');
  r = await A.call('PUT', `/companies/${CO}/documents/${DOC}`, { record: rec }); assert(r.status === 200, 'store: and saves its record');
  r = await V.call('PUT', `/companies/${CO}/documents/${DOC}`, { record: rec }); assert(r.status === 403, 'store: a viewer cannot overwrite the record');
  const raw = JSON.stringify(store.d.documents);
  assert(!raw.includes(MARK) && !raw.includes('00-0000001') && !raw.includes('cp575') && !raw.includes(Buffer.from(MARK).toString('base64').slice(0, 12)), 'store: neither the file nor the record (filename, text, EIN) is stored in clear');
  assert(!JSON.stringify(store.d.data).includes(MARK), 'store: the PDF bytes are not inside the company JSON');
  r = await V.call('GET', `/companies/${CO}/documents`); assert(r.status === 200 && r.body.documents.length === 1 && r.body.documents[0].filename === rec.filename && !('text' in r.body.documents[0]), 'store: a viewer lists the documents (without the extracted text)');
  assert(r.body.documents[0].signedElsewhere === null, 'store: a document no other service signed says so');
  await A.call('PUT', `/companies/${CO}/documents/${DOC}`, { record: { ...rec, type: 'fast_agreement', text: fastText, fields: {} } });
  r = await V.call('GET', `/companies/${CO}/documents`);
  eq(r.body.documents[0].signedElsewhere?.signers.map((x) => x.name), ['Alex Founder', 'Robin Q. Adviser'], 'store: the list says who signed a stored agreement, whenever it was filed');
  await A.call('PUT', `/companies/${CO}/documents/${DOC}`, { record: rec });
  r = await V.call('GET', `/companies/${CO}/documents/${DOC}`); assert(r.status === 200 && r.body.document.text.includes('00-0000001') && r.body.document.snippets.ein === 'EIN 00-0000001', 'store: a viewer reads the record, with its text and snippets');
  r = await V.call('GET', `/companies/${CO}/documents/${DOC}/file`); assert(r.status === 200 && Buffer.compare(r.body, pdf) === 0 && r.headers.get('content-type') === 'application/pdf' && /attachment/.test(r.headers.get('content-disposition')) && r.headers.get('x-content-type-options') === 'nosniff', 'store: a viewer downloads the exact bytes, as an attachment');
  r = await M.call('GET', `/companies/${CO}/documents/${DOC}/file`); assert(r.status === 404, 'store: a non-member cannot download');
  r = await B.call('GET', `/companies/${OTHER}/documents/${DOC}/file`); assert(r.status === 404, 'store: another company\'s id does not reach this document');
  // AAD: company and document id
  const row = store.d.documents[DOC];
  let wrongCompany = false; try { decryptBytes(keys, OTHER, row.file, `doc:${DOC}:file`); } catch { wrongCompany = true; }
  let wrongDoc = false; try { decryptBytes(keys, CO, row.file, 'doc:doc_other999:file'); } catch { wrongDoc = true; }
  let wrongKind = false; try { decryptBytes(keys, CO, row.file, `doc:${DOC}:record`); } catch { wrongKind = true; }
  assert(wrongCompany && wrongDoc && wrongKind && Buffer.compare(decryptBytes(keys, CO, row.file, `doc:${DOC}:file`), pdf) === 0, 'store: decrypting with another company, another document id or the record scope fails; the right AAD succeeds');
  let recWrong = false; try { decryptBytes(keys, OTHER, row.rec, `doc:${DOC}:record`); } catch { recWrong = true; }
  assert(recWrong, 'store: the record is bound to its company too');
  // a ciphertext moved onto another company's row does not open through the API
  store.d.documents['doc_moved1234'] = { ...JSON.parse(JSON.stringify(row)), id: 'doc_moved1234', companyId: OTHER };
  r = await B.call('GET', `/companies/${OTHER}/documents/doc_moved1234/file`); assert(r.status === 500 || r.status === 404, 'store: a row copied onto another company/id will not decrypt');
  delete store.d.documents['doc_moved1234'];
  const tampered = JSON.parse(JSON.stringify(row)); tampered.file.tag = Buffer.alloc(16).toString('base64'); store.d.documents[DOC] = tampered;
  r = await A.call('GET', `/companies/${CO}/documents/${DOC}/file`); assert(r.status === 500, 'store: tampered ciphertext fails authentication');
  store.d.documents[DOC] = row;
  assert(store.d.audit.some((a) => a.action === 'document.uploaded') && !JSON.stringify(store.d.audit).includes(MARK) && !JSON.stringify(store.d.audit).includes('cp575'), 'store: the audit log records the upload without its content');
  r = await V.call('DELETE', `/companies/${CO}/documents/${DOC}`); assert(r.status === 403, 'store: a viewer cannot delete');
  r = await A.call('DELETE', `/companies/${CO}/documents/${DOC}`); assert(r.status === 200, 'store: an owner deletes'); r = await A.call('GET', `/companies/${CO}/documents`); assert(r.body.documents.length === 0, 'store: and the list is empty');
  assert(sniffType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])) === 'image/png' && sniffType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])) === 'image/jpeg' && sniffType(Buffer.from('%PDF-1.7')) === 'application/pdf' && sniffType(Buffer.from('GIF89a')) === null, 'store: file type sniffing');
  // deleting a company removes its documents
  await put(A, CO, DOC, pdf); await A.call('PUT', `/companies/${CO}/documents/${DOC}`, { record: rec });
  await A.call('DELETE', `/companies/${CO}`); assert(!store.d.documents[DOC], 'store: deleting the company deletes its documents');
}

{ // a certificate that says "record holder" is not bylaws, and a board's first action is not the incorporator's consent it attaches
  const cert = `C-1 Incorporated Under the Laws of the State of Delaware 1,000 Example Widgets, Inc. Common Stock THIS CERTIFIES THAT Pat Example is the record holder of 1,000 Shares of the Common Stock of Example Widgets, Inc. (the "Corporation") transferable only on the books of the Corporation. Pat Example, Secretary. These shares are subject to the BYLAWS OF THE CORPORATION and a Stock Purchase Agreement.`;
  assert(classifyDocument(cert).type === 'stock_certificate', 'type: a certificate naming a record holder is a stock certificate');
  const board = `ACTION BY UNANIMOUS WRITTEN CONSENT IN LIEU OF THE ORGANIZATIONAL MEETING OF THE BOARD OF DIRECTORS OF EXAMPLE WIDGETS, INC. The undersigned, pursuant to Section 141(f), adopt the following. Resolved, that the Action by Written Consent of Sole Incorporator attached as Exhibit A electing the initial directors is ratified. The Bylaws are adopted.`;
  assert(classifyDocument(board).type === 'written_consent', "type: a board's first action is a board consent");
  assert(classifyDocument('ACTION BY WRITTEN CONSENT OF THE SOLE INCORPORATOR OF EXAMPLE WIDGETS, INC. RESOLVED, that Pat Example is elected as the initial director by written consent, to hold office as a member of the Board of Directors. The bylaws are adopted.').type === 'incorporator_consent', "type: the incorporator's own consent stays one");
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
