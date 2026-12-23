// @ts-check
// The fields a Word template may use, and their values for one record. The list is closed: a template that asks for
// anything else cannot be used, so that no document goes out with a {{field}} left in it.
import { isDay } from './ledgerRules.js';
import { deriveState, vestingSchedule } from './model.js';
import { effectiveLedger } from './corrections.js';
import { multiplyMoney } from './money.js';
import { sharePrice } from './fmt.js';
import { inCurrency, reportingCurrency } from './currency.js';
import { SIGNATURE_MARKS } from './docxHtml.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {Record<string, any>} Row */
/** @typedef {'award' | 'certificate' | 'plan' | 'holder'} RecordKind */
/**
 * @typedef {object} Inputs what the person filling gives
 * @property {string} [date] of an exercise
 * @property {string | number} [shares] being exercised
 * @property {boolean} [early] the exercise takes units that have not vested
 * @property {string} [tenderId] the tender offer a notice is about; the latest one when absent
 */
/**
 * @typedef {object} Resolved
 * @property {Record<string, string>} values by field name; '' where the company has no value
 * @property {Record<string, string>[]} schedule the vesting rows
 * @property {string} holderId '' for a plan document
 * @property {string} title who and what the document is for
 */

/** @type {Record<string, { label: string, record: RecordKind, signers: string }>} */
export const PURPOSES = {
  grant_notice: { label: 'Grant notice', record: 'award', signers: 'company and holder' },
  option_agreement: { label: 'Option agreement', record: 'award', signers: 'company and holder' },
  exercise_agreement: { label: 'Exercise agreement', record: 'award', signers: 'company and holder' },
  certificate: { label: 'Share certificate', record: 'certificate', signers: 'company' },
  plan_document: { label: 'Plan document', record: 'plan', signers: 'company' },
  tender_notice: { label: 'Tender offer notice', record: 'holder', signers: 'company and holder' },
  other: { label: 'Other letter or agreement', record: 'holder', signers: 'company and holder' },
};

/** @type {[group: string, fields: [name: string, label: string][]][]} */
const GROUPS = [
  ['company', [['name', 'Company name'], ['state', 'State of incorporation'], ['address', 'Company address'],
    ['incorporated', 'Date of incorporation'], ['signer_name', 'Who signs for the company'],
    ['signer_title', "That person's title"]]],
  ['holder', [['name', 'Holder name'], ['email', 'Email'], ['address', 'Address'], ['title', 'Job title'],
    ['relationship', 'Relationship to the company'], ['employee_id', 'Employee number']]],
  ['award', [['number', 'Award number'], ['type', 'Award type'], ['shares', 'Number of shares or units'],
    ['price', 'Exercise or purchase price per share'], ['total_price', 'Total price'], ['grant_date', 'Grant date'],
    ['vest_start', 'Vesting start date'], ['vesting_months', 'Vesting length in months'],
    ['cliff_months', 'Cliff in months'], ['interval_months', 'Months between vesting dates'],
    ['expiry_date', 'Expiry date (as set on the award)']]],
  ['plan', [['name', 'Plan name'], ['share_class', 'Share class'], ['reserve', 'Shares reserved'],
    ['adopted_on', 'Plan adoption date'], ['board_approved_on', 'Board approval date'],
    ['stockholder_approved_on', 'Stockholder approval date'], ['expires_on', 'Plan expiry date']]],
  ['certificate', [['number', 'Certificate number'], ['shares', 'Number of shares'], ['class', 'Share class'],
    ['issue_date', 'Issue date'], ['price_per_share', 'Price per share'], ['total_paid', 'Total paid']]],
  ['tender', [['name', 'Tender offer name'], ['class', 'Share class'], ['price', 'Price per share offered'],
    ['shares_sought', 'Most shares the buyer will take'], ['opens_on', 'Opening date'], ['closes_on', 'Closing date']]],
  ['exercise', [['date', 'Exercise date'], ['shares', 'Shares being exercised'], ['total_price', 'Total to pay']]],
  ['vesting', [['date', 'Vesting date (repeats the table row)'], ['shares', 'Shares vesting on that date'],
    ['cumulative', 'Total vested by that date']]],
  ['signature', [['company', "The company's signature line"], ['holder', "The holder's signature line"]]],
];

/** Which groups of fields exist for each kind of record. */
const KIND_GROUPS = {
  award: ['company', 'holder', 'award', 'plan', 'vesting', 'signature'],
  certificate: ['company', 'holder', 'certificate', 'signature'],
  plan: ['company', 'plan', 'signature'],
  holder: ['company', 'holder', 'signature'],
};

/**
 * @param {string} purpose
 * @returns {{ name: string, label: string }[]} every field a template for this purpose may use
 */
export function fieldsFor(purpose) {
  const kind = PURPOSES[purpose]?.record || 'holder';
  const extra = /** @type {Record<string, string>} */ ({ exercise_agreement: 'exercise', tender_notice: 'tender' });
  const groups = [...KIND_GROUPS[kind], ...(extra[purpose] ? [extra[purpose]] : [])];
  return [{ name: 'today', label: "Today's date" }, ...GROUPS.filter(([group]) => groups.includes(group))
    .flatMap(([group, fields]) => fields.map(([name, label]) => ({ name: `${group}.${name}`, label })))];
}

/** @type {Record<string, string>} */
const AWARD_NAMES = {
  ISO: 'Incentive stock option', NSO: 'Non-qualified stock option', RSU: 'Restricted stock unit',
  RSA: 'Restricted stock award', SAR: 'Stock appreciation right', WARRANT: 'Warrant', PHANTOM: 'Phantom unit',
};

/** Missing stays '', so that zero is a value. */
const text = (/** @type {unknown} */ v) => (v === undefined || v === null ? '' : String(v));
const count = (/** @type {unknown} */ v) => (typeof v === 'number' ? v.toLocaleString('en-US') : '');
const money = (/** @type {unknown} */ v) => (typeof v === 'number' ? sharePrice(v) : '');
const total = (/** @type {number} */ quantity, /** @type {unknown} */ price) =>
  (typeof price === 'number' ? money(multiplyMoney(quantity, price)) : '');
const prefixed = (/** @type {string} */ group, /** @type {Record<string, string>} */ values) =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [`${group}.${name}`, value]));

/** Awards of every kind that can have a document: options, units, phantom units and restricted stock. */
function awardsOf(/** @type {CompanyData} */ data, /** @type {Row} */ state) {
  const stored = new Map(effectiveLedger(data).map((e) => [e.id, /** @type {Row} */ (e)]));
  const restricted = state.rsaAwards.map((/** @type {Row} */ a) => ({
    ...stored.get(a.id), ...a, awardType: 'RSA',
  }));
  return /** @type {Row[]} */ ([...state.grants, ...state.phantoms, ...restricted]);
}

const holderName = (/** @type {CompanyData} */ data, /** @type {string} */ id) =>
  data.stakeholders.find((s) => s.id === id)?.name || 'Unknown';

/**
 * @param {CompanyData} data
 * @param {string} purpose
 * @param {string} today
 * @returns {{ id: string, holderId: string, title: string }[]} what a template of this purpose can be filled for
 */
export function recordsFor(data, purpose, today) {
  const kind = PURPOSES[purpose]?.record;
  if (kind === 'plan') return data.pools.map((p) => ({ id: p.id, holderId: '', title: p.name }));
  if (kind === 'holder') return data.stakeholders.map((s) => ({ id: s.id, holderId: s.id, title: s.name }));
  const state = deriveState(data, today);
  const records = kind === 'certificate' ? state.certs : awardsOf(data, state);
  return records.map((r) => ({
    id: r.id, holderId: r.holderId, title: `${r.label} ${holderName(data, r.holderId)}`,
  }));
}

function companyValues(/** @type {CompanyData} */ data, /** @type {string} */ purpose) {
  const co = data.company;
  const wanted = purpose === 'certificate' ? 'certificates' : 'grants';
  const signer = (co.signatories || []).find((/** @type {Row} */ s) => !s.signs?.length || s.signs.includes(wanted));
  return prefixed('company', {
    name: text(co.name), state: text(co.state), address: text(co.address), incorporated: text(co.incorporated),
    signer_name: text(signer?.name), signer_title: text(signer?.title),
  });
}

function holderValues(/** @type {CompanyData} */ data, /** @type {string} */ id) {
  const s = data.stakeholders.find((x) => x.id === id);
  return prefixed('holder', {
    name: text(s?.name), email: text(s?.email), address: text(s?.address), title: text(s?.title),
    relationship: text(s?.relationship), employee_id: text(s?.employeeId),
  });
}

function planValues(/** @type {CompanyData} */ data, /** @type {Row} */ state, /** @type {string} */ id) {
  const plan = state.pools.find((/** @type {Row} */ p) => p.id === id);
  return prefixed('plan', {
    name: text(plan?.name), share_class: text(data.classes.find((c) => c.id === plan?.classId)?.name),
    reserve: count(plan?.reservedTotal), adopted_on: text(plan?.adoptedOn),
    board_approved_on: text(plan?.boardApprovedOn), stockholder_approved_on: text(plan?.stockholderApprovedOn),
    expires_on: text(plan?.expiresOn),
  });
}

function scheduleOf(/** @type {Row} */ award, /** @type {Row} */ state) {
  const fullyVested = !award.conditions?.length && !award.months;
  const rows = fullyVested
    ? [{ date: award.vestStart || award.date, shares: award.shares, cumulative: award.shares }]
    : vestingSchedule(/** @type {any} */ (award), state.changesOfControl);
  return rows.map((/** @type {Row} */ r) =>
    prefixed('vesting', { date: r.date, shares: count(r.shares), cumulative: count(r.cumulative) }));
}

function awardValues(/** @type {Row} */ g) {
  const price = typeof g.strike === 'number' ? g.strike : undefined;
  return prefixed('award', {
    number: text(g.label), type: AWARD_NAMES[g.awardType] || text(g.awardType), shares: count(g.shares),
    price: money(price), total_price: total(g.shares, price), grant_date: text(g.date),
    vest_start: text(g.vestStart), vesting_months: text(g.months), cliff_months: text(g.cliffMonths),
    interval_months: text(g.every), expiry_date: text(g.expiresOn),
  });
}

function certificateValues(/** @type {CompanyData} */ data, /** @type {Row} */ cert) {
  return prefixed('certificate', {
    number: text(cert.label), shares: count(cert.shares),
    class: text(data.classes.find((c) => c.id === cert.classId)?.name), issue_date: text(cert.date),
    price_per_share: money(cert.price), total_paid: total(cert.shares, cert.price),
  });
}

function exerciseValues(/** @type {Row} */ award, /** @type {Inputs} */ inputs) {
  const shares = Number(inputs.shares);
  // no more than can be exercised now, so that an agreement is never made for unvested units by mistake
  const most = (inputs.early ? award.outstanding : award.exercisable) || 0;
  const valid = Number.isInteger(shares) && shares > 0 && shares <= most;
  return prefixed('exercise', {
    date: isDay(inputs.date) ? text(inputs.date) : '', shares: valid ? count(shares) : '',
    total_price: valid ? total(shares, award.strike) : '',
  });
}

function tenderValues(/** @type {CompanyData} */ data, /** @type {string | undefined} */ id) {
  const offers = /** @type {Row[]} */ (/** @type {Row} */ (data).tenderOffers || []);
  const offer = id ? offers.find((o) => o.id === id)
    : offers.filter((o) => !o.cancelledOn).sort((a, b) => String(b.opensOn).localeCompare(String(a.opensOn)))[0];
  return prefixed('tender', {
    name: text(offer?.name), class: text(data.classes.find((c) => c.id === offer?.classId)?.name),
    price: money(offer?.price), shares_sought: count(offer?.maxShares), opens_on: text(offer?.opensOn),
    closes_on: text(offer?.closesOn),
  });
}

/**
 * The values of every field for one record, as the company's records stand.
 * @param {CompanyData} data
 * @param {{ purpose: string, recordId: string, today: string, inputs?: Inputs }} request
 * @returns {Resolved | null} null when the record no longer exists
 */
export function resolveFields(data, request) {
  return inCurrency(reportingCurrency(data), () => fieldValues(data, request));
}

/** @returns {Resolved | null} */
function fieldValues(/** @type {CompanyData} */ data,
  /** @type {{ purpose: string, recordId: string, today: string, inputs?: Inputs }} */ request) {
  const { purpose, recordId, today, inputs = {} } = request;
  const record = recordsFor(data, purpose, today).find((r) => r.id === recordId);
  if (!record) return null;
  const kind = PURPOSES[purpose].record;
  const state = deriveState(data, today);
  /** @type {Record<string, string>} */
  const values = {
    today, ...companyValues(data, purpose),
    'signature.company': SIGNATURE_MARKS.company, 'signature.holder': SIGNATURE_MARKS.holder,
  };
  /** @type {Record<string, string>[]} */
  let schedule = [];
  if (record.holderId) Object.assign(values, holderValues(data, record.holderId));
  if (purpose === 'tender_notice') Object.assign(values, tenderValues(data, inputs.tenderId));
  if (kind === 'plan') Object.assign(values, planValues(data, state, recordId));
  if (kind === 'certificate') {
    const cert = /** @type {Row} */ (state.certs.find((c) => c.id === recordId));
    Object.assign(values, certificateValues(data, cert));
  }
  if (kind === 'award') {
    const award = /** @type {Row} */ (awardsOf(data, state).find((g) => g.id === recordId));
    Object.assign(values, awardValues(award), planValues(data, state, award.poolId));
    if (purpose === 'exercise_agreement') Object.assign(values, exerciseValues(award, inputs));
    schedule = scheduleOf(award, state);
  }
  return { values, schedule, holderId: record.holderId, title: record.title };
}
