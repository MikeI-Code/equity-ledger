// @ts-check
// Authorized shares and plan reserves, on every date a save affects. A backdated entry or a void changes what was
// outstanding on later dates too, not only on its own date and today.
import { deriveState } from './model.js';
import { effectiveLedger } from './corrections.js';
import { UNNUMBERED } from './certNumbers.js';
import { unusedReserve } from './reserve.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').RawEntry} Entry */
/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').DerivedState} State */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */
/**
 * What one replay saw at the end of each day that has entries.
 * @typedef {{ date: string, issued: Map<string, number>, short: Map<string, number>,
 *   authorized: Map<string, number> }} DayTotals
 */
/** @typedef {{ data: Data, state: State, days: DayTotals[] }} Side */

const END = '9999-12-31';
// Pool shortfalls are confirmed with a full replay per date, so a very faulty import is checked on the worst of them.
const MAX_POOL_DATES = 60;

const num = (/** @type {number} */ n) => Math.round(n).toLocaleString('en-US');
/** @type {(code: string, message: string) => Problem} */
const problem = (code, message) => ({ code, message, entryId: '' });

/**
 * The replay hook that records the totals of each day.
 * @param {DayTotals[]} days filled in date order
 * @returns {NonNullable<import('./types.js').ReplayOptions['onDay']>}
 */
export const recordDays = (days) => (date, certs, pools, classes) => {
  const issued = new Map();
  for (const c of certs) {
    if (c.status === 'outstanding') issued.set(c.classId, (issued.get(c.classId) || 0) + c.shares);
  }
  const short = new Map(pools.map((p) => [p.id, Math.max(0, p.granted - p.returned - p.reservedTotal)]));
  // a split can change the number authorized from its date
  days.push({ date, issued, short, authorized: new Map((classes || []).map((c) => [c.id, Number(c.authorized)])) });
};

/** The earliest date on which the two ledgers read differently, or the end when they read the same. */
/** @type {(previous: Data, next: Data) => string} */
function earliestChange(previous, next) {
  const read = (/** @type {Data} */ data) => new Map(
    effectiveLedger(data).map((e) => [e.id, { date: e.date, text: JSON.stringify({ ...e, correctedBy: undefined }) }]),
  );
  const before = read(previous);
  const after = read(next);
  let earliest = END;
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(id);
    const now = after.get(id);
    if (was?.text === now?.text) continue;
    for (const date of [was?.date, now?.date]) if (date && date < earliest) earliest = date;
  }
  return earliest;
}

const onOrBefore = (/** @type {DayTotals[]} */ days, /** @type {string} */ date) => (
  days.findLast((d) => d.date <= date)
);

/**
 * The date on which a class is furthest over its limit because of this change. A split can change the limit.
 * @returns {{ over: number, issued: number, date: string, inForce: number } | null}
 */
function worstOverIssue(
  /** @type {{ before: Side, after: Side, dates: string[], id: string, limit: number, oldLimit: number }} */ of,
) {
  let worst = null;
  for (const date of of.dates) {
    const now = onOrBefore(of.after.days, date);
    const then = onOrBefore(of.before.days, date);
    const issued = now?.issued.get(of.id) || 0;
    const inForce = now?.authorized.get(of.id) ?? of.limit;
    const already = Math.max(0, (then?.issued.get(of.id) || 0) - (then?.authorized.get(of.id) ?? of.oldLimit));
    const over = issued - inForce;
    if (over > already && !(worst && worst.over >= over)) worst = { over, issued, date, inForce };
  }
  return worst;
}

/** @type {(before: Side, after: Side, from: string) => Problem[]} */
function authorizedProblems(before, after, from) {
  const dates = [...new Set([...before.days, ...after.days].map((d) => d.date).filter((d) => d >= from)), END].sort();
  const out = [];
  for (const cls of after.data.classes || []) {
    const limit = Number(cls.authorized);
    if (!Number.isFinite(limit)) continue;
    const old = Number((before.data.classes || []).find((/** @type {Entry} */ c) => c.id === cls.id)?.authorized);
    const oldLimit = Number.isFinite(old) ? old : limit;
    const worst = worstOverIssue({ before, after, dates, id: cls.id, limit, oldLimit });
    if (!worst) continue;
    // the date is only worth naming when the shortfall is not there today
    const last = after.days.at(-1);
    const today = (last?.issued.get(cls.id) || 0) - (last?.authorized.get(cls.id) ?? limit);
    const when = today < worst.over ? ` on ${worst.date}` : '';
    out.push(problem('over_authorized', `${cls.name}: ${num(worst.issued)} shares would be issued${when} but only `
      + `${num(worst.inForce)} are authorized.`));
  }
  return out;
}

/** The day each plan's reserve was last increased. Before it, a shortfall may only be the order of typing. */
function lastIncreases(/** @type {Data} */ data) {
  const from = new Map();
  for (const e of effectiveLedger(data)) {
    if (e.type === 'pool' && e.shares > 0 && e.date > (from.get(e.poolId) || '')) from.set(e.poolId, e.date);
  }
  return from;
}

/** Dates on which a plan may have become short: the day totals ignore lapses, so each is confirmed by replay. */
/** @type {(before: Side, after: Side, from: string, increased: Map<string, string>) => string[]} */
function suspectDates(before, after, from, increased) {
  const growth = new Map();
  for (const day of after.days) {
    if (day.date < from) continue;
    for (const [poolId, short] of day.short) {
      const more = short - (onOrBefore(before.days, day.date)?.short.get(poolId) || 0);
      if (short > 0 && more > 0 && day.date >= (increased.get(poolId) || '')) {
        growth.set(day.date, Math.max(growth.get(day.date) || 0, more));
      }
    }
  }
  return [...growth].sort((a, b) => b[1] - a[1]).slice(0, MAX_POOL_DATES).map(([date]) => date);
}

/** @type {(before: Side, after: Side, from: string) => Problem[]} */
function poolProblems(before, after, from) {
  const increased = lastIncreases(after.data);
  const found = new Map();
  for (const date of [END, ...suspectDates(before, after, from, increased)]) {
    const at = (/** @type {Side} */ side) => (
      date === END ? side.state : deriveState(/** @type {CompanyData} */ (side.data), date, { labels: UNNUMBERED })
    );
    const was = new Map(at(before).pools.map((p) => [p.id, -p.available]));
    for (const p of at(after).pools) {
      if (date < (increased.get(p.id) || '') || -p.available <= Math.max(0, was.get(p.id) || 0)) continue;
      const message = `${p.name}: grants would exceed the plan reserve by ${num(-p.available)}.`;
      found.set(message, problem('over_pool', message));
    }
  }
  return [...found.values()];
}

/** The issue form's rule: an issue may not eat into the plan reserve. Raising a reserve only warns. */
/** @type {(before: Side, after: Side) => Problem[]} */
function reserveProblems(before, after) {
  const issues = (/** @type {Data} */ data) => new Map(effectiveLedger(data).filter((e) => e.type === 'issue')
    .map((e) => [e.id, `${e.classId}:${e.shares}:${e.poolId || ''}`]));
  const old = issues(before.data);
  const now = issues(after.data);
  const changed = new Set(effectiveLedger(after.data)
    .filter((e) => e.type === 'issue' && now.get(e.id) !== old.get(e.id)).map((e) => e.classId));
  const out = [];
  for (const cls of after.data.classes || []) {
    if (!changed.has(cls.id) || !Number.isFinite(Number(cls.authorized))) continue;
    const excess = (/** @type {State} */ state) => {
      const issued = state.certs.filter((c) => c.classId === cls.id).reduce((a, c) => a + c.shares, 0);
      const limit = (state.classes || []).find((c) => c.id === cls.id)?.authorized ?? cls.authorized;
      return Math.max(0, issued + unusedReserve(state, cls.id) - Number(limit));
    };
    const more = excess(after.state) - excess(before.state);
    if (more > 0) {
      out.push(problem('over_reserved', `${cls.name}: not enough authorized shares are left after the plan reserve `
        + `(${num(more)} short).`));
    }
  }
  return out;
}

/**
 * Over-issue and over-grant that the change introduces.
 * @param {Side} before
 * @param {Side} after
 * @returns {Problem[]}
 */
export function limitProblems(before, after) {
  const from = earliestChange(before.data, after.data);
  return [...authorizedProblems(before, after, from), ...poolProblems(before, after, from),
    ...reserveProblems(before, after)];
}
