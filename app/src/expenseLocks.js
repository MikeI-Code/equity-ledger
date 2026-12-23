// @ts-check
// A locked period of an expense report is final. The save check refuses a save that changes, removes or reorders a
// lock, drops a report that has one, or moves the range or period length it was locked with.
/** @typedef {{ code: string, message: string, entryId: string }} Problem */
/** @typedef {Record<string, any>} Row */

const list = (/** @type {unknown} */ v) => /** @type {Row[]} */ (Array.isArray(v) ? v : []);
const problem = (/** @type {string} */ message) => ({ code: 'locked_period', message, entryId: '' });

/** JSON with sorted keys: a copy that only orders its keys differently is the same. */
const stable = (/** @type {unknown} */ v) => JSON.stringify(v, (_, x) => (
  x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x
));

/** What is wrong with one report that had locks, or with its new locks. */
function reportProblem(/** @type {Row} */ old, /** @type {Row | undefined} */ now) {
  const held = list(old.locks);
  if (!now) return held.length ? `${old.name}: it has locked periods, so it cannot be deleted.` : '';
  const locks = list(now.locks);
  if (held.some((lock, i) => stable(lock) !== stable(locks[i]))) {
    return `${old.name}: a locked period cannot be changed or removed.`;
  }
  if (held.length && (old.from !== now.from || old.granularity !== now.granularity)) {
    return `${old.name}: the start date and period length are fixed once a period is locked.`;
  }
  return '';
}

/** Each lock must end after the one before it. */
const forward = (/** @type {Row} */ report) => list(report.locks)
  .every((lock, i, all) => typeof lock?.through === 'string' && (!i || lock.through > all[i - 1].through));

/**
 * @param {Record<string, any>} previous the saved company
 * @param {Record<string, any>} next
 * @returns {Problem[]}
 */
export function lockProblems(previous, next) {
  const after = new Map(list(next.expenseReports).map((r) => [r.id, r]));
  const changed = list(previous.expenseReports).map((r) => reportProblem(r, after.get(r.id))).filter(Boolean);
  const disordered = list(next.expenseReports).filter((r) => !forward(r))
    .map((r) => `${r.name}: a new lock must end after the last one.`);
  return [...changed, ...disordered].map(problem);
}
