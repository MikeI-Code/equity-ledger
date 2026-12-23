// @ts-check
// Shapes of the nested values that entries, plans and stakeholders carry: performance conditions, offers, approvals,
// tags and extra fields. Used by the save check. This module imports nothing from the app.

const isObject = (/** @type {unknown} */ v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (/** @type {unknown} */ v, /** @type {number} */ max) => (
  typeof v === 'string' && v.trim() !== '' && v.length <= max
);
const isDate = (/** @type {unknown} */ v) => (
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toJSON()?.slice(0, 10) === v
);
const optionalDate = (/** @type {unknown} */ v) => v === undefined || v === null || v === '' || isDate(v);
const optionalPct = (/** @type {unknown} */ v) => (
  v === undefined || v === null || (typeof v === 'number' && v >= 0 && v <= 100)
);
const whole = (/** @type {unknown} */ v) => Number.isSafeInteger(v) && Number(v) > 0;

export const OFFER_STATUSES = ['offered', 'accepted', 'declined', 'expired'];
export const CONDITION_KINDS = ['event', 'target', 'market'];
export const PLAN_AWARD_TYPES = ['ISO', 'NSO', 'RSU', 'RSA', 'SAR', 'WARRANT', 'PHANTOM'];

/** One condition: a name, a kind, a due date, and either a number of units or a percentage of the award. */
function isCondition(/** @type {any} */ c) {
  if (!isObject(c) || !isText(c.id, 80) || !isText(c.name, 200) || !CONDITION_KINDS.includes(c.kind)) return false;
  const units = c.units !== undefined;
  const sized = units ? whole(c.units) && c.pct === undefined : typeof c.pct === 'number' && c.pct > 0 && c.pct <= 100;
  const range = optionalPct(c.minPct) && optionalPct(c.maxPct) && (c.minPct ?? 0) <= (c.maxPct ?? 100);
  return sized && range && optionalDate(c.due);
}

/** A list of conditions with ids of their own. */
export const isConditions = (/** @type {unknown} */ v) => Array.isArray(v) && v.length <= 20 && v.every(isCondition)
  && new Set(v.map((c) => c.id)).size === v.length;

/**
 * Whether the conditions cover no more than the award.
 * @param {Record<string, any>[]} conditions
 * @param {number} shares
 * @returns {boolean}
 */
export const conditionsFit = (conditions, shares) => conditions
  .reduce((sum, c) => sum + (c.units ?? Math.floor((shares * c.pct) / 100)), 0) <= shares;

export const isOffer = (/** @type {any} */ v) => isObject(v) && OFFER_STATUSES.includes(v.status)
  && optionalDate(v.expiresOn) && (v.envelopeId === undefined || typeof v.envelopeId === 'string');

export const isApproval = (/** @type {any} */ v) => isObject(v) && optionalDate(v.approvedOn)
  && ['consentId', 'ref'].every((k) => v[k] === undefined || isText(v[k], 200));

export const isTags = (/** @type {unknown} */ v) => Array.isArray(v) && v.length <= 20 && v.every((t) => isText(t, 40));

/** Extra fields on a person: up to 50 short named values. */
export const isExtra = (/** @type {unknown} */ v) => isObject(v)
  && Object.entries(/** @type {object} */ (v)).length <= 50
  && Object.entries(/** @type {object} */ (v)).every(([key, value]) => isText(key, 60)
    && typeof value === 'string' && value.length <= 500);

/** What is wrong with the newer fields of an equity plan, or ''. */
export function planFieldProblem(/** @type {Record<string, any>} */ plan) {
  const dates = ['adoptedOn', 'boardApprovedOn', 'stockholderApprovedOn', 'expiresOn'];
  if (!dates.every((k) => optionalDate(plan[k]))) return 'the plan dates must be real dates';
  const types = plan.awardTypes;
  if (types !== undefined && !(Array.isArray(types) && types.every((t) => PLAN_AWARD_TYPES.includes(t)))) {
    return 'the allowed award types are not ones the app knows';
  }
  const flags = ['allowEarlyExercise', 'recycle'];
  if (!flags.every((k) => plan[k] === undefined || typeof plan[k] === 'boolean')) return 'a yes or no setting is not';
  const ids = ['documentId', 'vestingTemplateId'];
  return ids.every((k) => plan[k] === undefined || typeof plan[k] === 'string') ? '' : 'a document or template is not';
}
