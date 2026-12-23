// @ts-check
// Permissions that are asked of new records only: what a plan allows may change later, and saved entries must stand.
import { effectiveLedger } from './corrections.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */

/** @type {(code: string, message: string, entryId: string) => Problem} */
const problem = (code, message, entryId) => ({ code, message, entryId });
const typeOf = (/** @type {Row} */ g) => String(g.awardType || g.optionType || 'ISO').toUpperCase();

/** A new grant must be one its plan still allows. */
function grantProblems(/** @type {Row} */ e, /** @type {Row | undefined} */ plan) {
  if (!plan) return [];
  const out = [];
  if (plan.expiresOn && e.date > plan.expiresOn) {
    out.push(problem('plan_expired', `${plan.name} expired on ${plan.expiresOn}, before this grant.`, e.id));
  }
  if (plan.awardTypes?.length && !plan.awardTypes.includes(typeOf(e))) {
    out.push(problem('award_type_not_allowed', `${plan.name} does not allow ${typeOf(e)} awards.`, e.id));
  }
  return out;
}

/** Early exercise needs the grant or its plan to say so. */
function earlyProblems(/** @type {Row} */ e, /** @type {Row | undefined} */ grant, /** @type {Row[]} */ plans) {
  if (!grant) return [];
  const plan = plans.find((p) => p.id === grant.poolId);
  if (!['ISO', 'NSO'].includes(typeOf(grant))) {
    return [problem('early_not_allowed', 'Only stock options can be exercised early.', e.id)];
  }
  if (grant.conditions?.length) {
    return [problem('early_not_allowed', 'An award with performance conditions cannot be exercised early.', e.id)];
  }
  return (grant.allowEarlyExercise ?? plan?.allowEarlyExercise) ? []
    : [problem('early_not_allowed', `Grant ${grant.label} and its plan do not allow early exercise.`, e.id)];
}

/**
 * Problems with the grants and early exercises a save adds.
 * @param {Data} previous
 * @param {Data} next
 * @returns {Problem[]}
 */
export function awardProblems(previous, next) {
  const before = new Map(/** @type {Row[]} */ (effectiveLedger(previous)).map((e) => [e.id, e]));
  const after = /** @type {Row[]} */ (effectiveLedger(next));
  const grants = new Map(after.filter((e) => e.type === 'grant').map((e) => [e.id, e]));
  const plans = /** @type {Row[]} */ (next.pools || []);
  const out = [];
  for (const e of after) {
    const old = before.get(e.id);
    if (e.type === 'grant' && (!old || old.poolId !== e.poolId || typeOf(old) !== typeOf(e) || old.date !== e.date)) {
      out.push(...grantProblems(e, plans.find((p) => p.id === e.poolId)));
    }
    if (e.type === 'exercise' && e.early && !old?.early) out.push(...earlyProblems(e, grants.get(e.grantId), plans));
  }
  return out;
}
