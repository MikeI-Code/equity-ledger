// @ts-check
// What a ledger entry of each type must carry. ledgerCheck.js applies these to NEW entries only, so data saved by
// older versions is never rejected. Unknown extra fields are allowed: a newer app may add them.
// To add an entry type, add one line to ENTRY_RULES (and teach deriveState about it).

import { isWindow, LEAVING_REASONS } from './exerciseWindow.js';
import { isConditions, isOffer, isApproval, isTags, OFFER_STATUSES } from './fieldRules.js';

/**
 * Field rules. A trailing '?' means the field may be left out (or be null).
 *   count  whole number above zero        delta  whole number, not zero (plan reserve adjustments go down)
 *   whole  whole number, zero or more     money  finite number, zero or more
 *   paid   money above zero               day    real YYYY-MM-DD date ('' allowed when optional)
 *   holder | class | pool                 id of a record in the company ('' allowed when optional)
 *   cert | grant | safe                   id of a certificate, grant or SAFE the ledger creates
 *   text   non-empty string               oldId / newId: stakeholder ids of a merge
 * @type {Record<string, {fields: Record<string, string>, oneOf?: string[]}>}
 */
export const ENTRY_RULES = {
  issue: {
    fields: {
      holderId: 'holder', classId: 'class', shares: 'count', price: 'money?', poolId: 'pool?', safeId: 'safe?',
    },
  },
  transfer: { fields: { certId: 'cert', toHolderId: 'holder', shares: 'count', tenderId: 'text?' } },
  cancel_cert: { fields: { certId: 'cert' } },
  repurchase: { fields: { certId: 'cert', shares: 'count?', price: 'money?', tenderId: 'text?' } },
  pool: { fields: { poolId: 'pool', shares: 'delta' } },
  grant: {
    fields: {
      holderId: 'holder', shares: 'count', poolId: 'pool?', classId: 'class?', strike: 'money?', vestStart: 'day?',
      months: 'whole?', cliffMonths: 'whole?', every: 'whole?', expiresOn: 'day?', exerciseWindow: 'window?',
      conditions: 'conditions?', offer: 'offer?', approval: 'approval?', allowEarlyExercise: 'flag?',
    },
  },
  exercise: {
    fields: {
      grantId: 'grant', shares: 'count', fmv: 'money?', method: 'method?', withheldShares: 'whole?',
      withheldToPool: 'flag?', early: 'flag?',
    },
  },
  cash_out: { fields: { grantId: 'grant', units: 'count', pricePerUnit: 'money', amount: 'money' } },
  performance: { fields: { grantId: 'grant', conditionId: 'text', pct: 'money' } },
  offer: { fields: { grantId: 'grant', status: 'offerStatus', expiresOn: 'day?', envelopeId: 'text?' } },
  approval: {
    fields: { grantId: 'grant', consentId: 'text?', approvedOn: 'day?', ref: 'text?' },
    oneOf: ['consentId', 'approvedOn', 'ref'],
  },
  split: {
    fields: {
      classId: 'classOrAll', numerator: 'count', denominator: 'count', rounding: 'down', authorizedBefore: 'terms?',
      authorizedAfter: 'terms?', parBefore: 'terms?', parAfter: 'terms?',
    },
  },
  convert_class: { fields: { certId: 'cert', shares: 'count', toClassId: 'class', ratio: 'paid?' } },
  reprice: { fields: { grantId: 'grant', strike: 'money', reason: 'text', approvalRef: 'text?' } },
  anti_dilution: {
    fields: {
      classId: 'class', priceBefore: 'paid', priceAfter: 'paid', basis: 'text?', newIssuePrice: 'money?',
      reason: 'text?',
    },
  },
  settle: { fields: { grantId: 'grant', shares: 'count?' } },
  forfeit: { fields: { grantId: 'grant', shares: 'count?' } },
  terminate: {
    fields: {
      grantId: 'grant?', certId: 'cert?', holderId: 'holder?', exercisableUntil: 'day?', reason: 'leavingReason?',
    },
    oneOf: ['grantId', 'certId', 'holderId'],
  },
  change_of_control: { fields: {} },
  safe: {
    fields: { holderId: 'holder', amount: 'paid', cap: 'money?', discount: 'money?', rate: 'money?', maturity: 'day?' },
  },
  safe_convert: { fields: { safeId: 'safe', shares: 'whole?' } },
  safe_amend: { fields: { safeId: 'safe', cap: 'money?', discount: 'money?' } },
  vesting_amend: { fields: { certId: 'cert' } },
  correction: { fields: { targetId: 'text', reason: 'text' } },
  holder_merge: { fields: { fromId: 'text', toId: 'holder', fromName: 'text' } },
};

/** Field names as a person would say them. */
export const FIELD_NAMES = {
  holderId: 'stakeholder', toHolderId: 'receiving stakeholder', classId: 'share class', poolId: 'equity plan',
  certId: 'certificate', grantId: 'grant', safeId: 'SAFE or note', shares: 'number of shares', price: 'price',
  strike: 'exercise price', amount: 'amount', cap: 'valuation cap', discount: 'discount', rate: 'interest rate',
  vestStart: 'vesting start date', expiresOn: 'expiry date', maturity: 'maturity date', months: 'vesting months',
  cliffMonths: 'cliff months', every: 'vesting interval', fmv: 'value per share', reason: 'reason',
  toClassId: 'new share class', numerator: 'new shares of the ratio', denominator: 'old shares of the ratio',
  ratio: 'conversion ratio', authorizedAfter: 'authorized shares after the split', parAfter: 'par after the split',
  approvalRef: 'approval', exercisableUntil: 'last day to exercise', exerciseWindow: 'exercise window',
  units: 'number of units', pricePerUnit: 'price per unit', method: 'way of paying', conditionId: 'condition',
  pct: 'percentage earned', status: 'offer status', conditions: 'performance conditions', offer: 'offer',
  approval: 'approval record', consentId: 'consent', approvedOn: 'approval date', ref: 'approval reference',
  withheldShares: 'shares withheld', withheldToPool: 'return of withheld shares', early: 'early exercise',
  allowEarlyExercise: 'early exercise permission', envelopeId: 'signature envelope', tags: 'tags',
  priceBefore: 'old conversion price', priceAfter: 'new conversion price', basis: 'anti-dilution term',
  newIssuePrice: 'price of the new round',
  targetId: 'entry being corrected', tenderId: 'tender offer',
  fromId: 'merged record', toId: 'kept record', fromName: 'merged name',
};

/**
 * Whether a value is a real calendar date written YYYY-MM-DD.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const isNumber = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v);

const isTerms = (/** @type {unknown} */ v) => (
  typeof v === 'object' && v !== null ? Object.values(v).every((n) => isNumber(n) && n >= 0)
    : isNumber(v) && /** @type {number} */ (v) >= 0
);

/**
 * Checks for the rules that are about the value alone (the rest are references, checked against the company).
 * @type {Record<string, {ok: (value: any) => boolean, say: string}>}
 */
export const VALUE_CHECKS = {
  count: { ok: (v) => Number.isSafeInteger(v) && v > 0, say: 'must be a whole number above zero' },
  delta: { ok: (v) => Number.isSafeInteger(v) && v !== 0, say: 'must be a whole number other than zero' },
  whole: { ok: (v) => Number.isSafeInteger(v) && v >= 0, say: 'must be a whole number, zero or more' },
  money: { ok: (v) => isNumber(v) && v >= 0, say: 'must be a number, zero or more' },
  paid: { ok: (v) => isNumber(v) && v > 0, say: 'must be a number above zero' },
  day: { ok: isDay, say: 'must be a real date (YYYY-MM-DD)' },
  text: { ok: (v) => typeof v === 'string' && v.trim() !== '', say: 'is missing' },
  classOrAll: { ok: (v) => typeof v === 'string' && v !== '', say: 'is missing' },
  down: { ok: (v) => v === 'down', say: 'must be down: fractions of a share are dropped' },
  terms: { ok: isTerms, say: 'must be a number, zero or more, or one for each share class' },
  conditions: { ok: isConditions, say: 'must each have an id, a name, a kind, and units or a percentage' },
  offer: { ok: isOffer, say: 'must say offered, accepted, declined or expired' },
  approval: { ok: isApproval, say: 'must give a consent, a date or a reference' },
  offerStatus: {
    ok: (v) => OFFER_STATUSES.includes(v) && v !== 'expired', say: 'must be offered, accepted or declined',
  },
  method: { ok: (v) => v === 'cash' || v === 'net', say: 'must be cash or net' },
  // a reason the replay does not know would quietly get the window for "other"
  leavingReason: {
    ok: (v) => LEAVING_REASONS.includes(v), say: `must be one of: ${LEAVING_REASONS.join(', ').replace(/_/g, ' ')}`,
  },
  flag: { ok: (v) => typeof v === 'boolean', say: 'must be true or false' },
  tags: { ok: isTags, say: 'must be up to 20 short labels' },
  window: { ok: isWindow, say: 'must be whole numbers of days by leaving reason, or empty to run until expiry' },
};

// Vesting lengths drive loops when schedules and expense are calculated, so a crafted value could stall the server.
const MAX_MONTHS = 1200;
const SPANS = ['months', 'cliffMonths', 'every'];
const inRange = (/** @type {unknown} */ v) => (
  v === undefined || v === null || (Number(v) >= 0 && Number(v) <= MAX_MONTHS)
);

/**
 * Vesting lengths, on the entry or in its nested vesting terms, that are not between 0 and 1200 months.
 * @param {Record<string, any>} entry
 * @returns {string[]} field names
 */
export const badSpans = (entry) => (
  [entry, entry.vesting, entry.restricted, entry.entry, entry.entry?.vesting, entry.entry?.restricted]
    .flatMap((terms) => (terms ? SPANS.filter((field) => !inRange(terms[field])) : []))
);
