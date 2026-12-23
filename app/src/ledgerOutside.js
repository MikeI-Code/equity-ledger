// @ts-check
// Classes, plans and share values are not in the ledger, yet the ledger is read through them. Changing them must not
// alter what was already issued: no new entry would explain the difference.
import { deriveState, todayLocal } from './model.js';
import { effectiveLedger } from './corrections.js';
import { isWindow } from './exerciseWindow.js';
import { planFieldProblem, isExtra } from './fieldRules.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').DerivedState} State */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */
/** A class or plan as stored, not yet checked. */
/** @typedef {import('./types.js').RawEntry} Row */

/** @type {(code: string, message: string, entryId?: string) => Problem} */
const problem = (code, message, entryId = '') => ({ code, message, entryId });
const finite = (/** @type {unknown} */ v) => (
  v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))
);

/** The authorized count is a limit, so it cannot be dropped, and a new class must have one. */
/** @type {(previous: Data, next: Data) => Problem[]} */
function authorizedFieldProblems(previous, next) {
  const before = new Map((previous.classes || []).map((/** @type {Row} */ c) => [c.id, c]));
  const out = [];
  for (const cls of next.classes || []) {
    const old = before.get(cls.id);
    const whole = finite(cls.authorized) && Number.isSafeInteger(Number(cls.authorized))
      && Number(cls.authorized) >= 0;
    if (old ? finite(old.authorized) && !finite(cls.authorized) : !whole) {
      out.push(problem('bad_authorized', `${cls.name}: enter the authorized shares as a whole number.`));
    }
  }
  return out;
}

/** A class in use keeps its kind, and a plan that has granted keeps its class. */
/** @type {(previous: Data, next: Data, state: State) => Problem[]} */
function frozenProblems(previous, next, state) {
  const out = [];
  // options name only their plan, so a plan that has granted puts its class in use
  const granting = new Set(state.grants.map((g) => g.poolId));
  const used = new Set([...state.allCerts, ...state.grants].map((x) => x.classId)
    .concat(state.pools.filter((p) => granting.has(p.id)).map((p) => p.classId)));
  for (const old of previous.classes || []) {
    const now = (next.classes || []).find((/** @type {Row} */ c) => c.id === old.id);
    if (now && now.kind !== old.kind && used.has(old.id)) {
      out.push(problem('class_in_use', `${old.name}: shares are recorded in this class, so its kind cannot change.`));
    }
  }
  const drawnOn = new Set(effectiveLedger(previous).filter((e) => e.type === 'grant' || e.type === 'issue')
    .map((e) => e.poolId));
  for (const old of previous.pools || []) {
    const now = (next.pools || []).find((/** @type {Row} */ p) => p.id === old.id);
    if (now && old.classId && now.classId !== old.classId && drawnOn.has(old.id)) {
      out.push(problem('class_in_use', `${old.name}: awards were made from this plan, so its share class cannot `
        + 'change.'));
    }
  }
  return out;
}

/** New or changed plans and people must carry fields the app can read. */
function detailProblems(/** @type {Data} */ previous, /** @type {Data} */ next) {
  const changed = (/** @type {string} */ key) => {
    const old = new Map((previous[key] || []).map((/** @type {Row} */ x) => [x.id, JSON.stringify(x)]));
    return (next[key] || []).filter((/** @type {Row} */ x) => old.get(x.id) !== JSON.stringify(x));
  };
  const plans = changed('pools').flatMap((/** @type {Row} */ p) => {
    const why = planFieldProblem(p);
    return why ? [problem('bad_value', `${p.name}: ${why}.`)] : [];
  });
  const people = changed('stakeholders').filter((/** @type {Row} */ s) => (
    (s.extra && !isExtra(s.extra)) || (s.department !== undefined && typeof s.department !== 'string')
  )).map((/** @type {Row} */ s) => (
    problem('bad_value', `${s.name}: the department and extra fields must be short text.`)
  ));
  return [...plans, ...people];
}

/** An award of someone who has left whose last day to exercise reads differently. */
function changedWindow(/** @type {State} */ was, /** @type {State} */ now) {
  const closes = new Map(now.grants.map((g) => [g.id, g.windowClosesOn || '']));
  return was.grants.find((g) => g.terminatedOn && (g.windowClosesOn || '') !== closes.get(g.id));
}

/** A plan that has had options lapse cannot change where lapsed options go: its past balance would change. */
function recycleProblems(/** @type {Data} */ previous, /** @type {Data} */ next) {
  const recycles = (/** @type {Row | undefined} */ p) => p?.recycle !== false;
  const changed = (previous.pools || []).filter((/** @type {Row} */ old) => {
    const now = (next.pools || []).find((/** @type {Row} */ p) => p.id === old.id);
    return now && recycles(old) !== recycles(now);
  });
  if (!changed.length) return [];
  const today = deriveState(/** @type {CompanyData} */ (previous), todayLocal());
  // lapsed when a window closed, or at expiry after the holder had gone
  const lapsed = (/** @type {Row} */ g) => g.windowLapsed || (g.expired && g.terminatedOn && g.lapsed);
  return changed.filter((/** @type {Row} */ p) => today.grants.some((g) => g.poolId === p.id && lapsed(g)))
    .map((/** @type {Row} */ p) => problem('history_rewritten', `${p.name}: options have already lapsed under this `
      + 'plan, so whether lapsed options return to it cannot change. Adjust the reserve instead.'));
}

/** A plan's exercise window, when it has one, must be one the app can read. */
function windowProblems(/** @type {Data} */ previous, /** @type {Data} */ next) {
  const before = new Map((previous.pools || []).map((/** @type {Row} */ p) => [p.id, p.exerciseWindow]));
  return (next.pools || []).filter((/** @type {Row} */ p) => p.exerciseWindow !== undefined
    && JSON.stringify(p.exerciseWindow) !== JSON.stringify(before.get(p.id)) && !isWindow(p.exerciseWindow))
    .map((/** @type {Row} */ p) => problem('bad_value', `${p.name}: the exercise window must be whole numbers of days `
      + 'by leaving reason.'));
}

/** The saved ledger, read through the new classes, plans and values, must give the same certificates and payouts. */
/** @type {(previous: Data, next: Data, state: State) => Problem[]} */
function rewriteProblems(previous, next, state) {
  const outside = (/** @type {Data} */ d) => JSON.stringify([d.classes, d.pools, d.fmvs]);
  if (outside(previous) === outside(next)) return [];
  // A correction in the same save explains its own difference, so both sides are read with it.
  const added = (next.ledger || []).slice((previous.ledger || []).length)
    .filter((/** @type {Row} */ e) => e.type === 'correction');
  const saved = added.length ? { ...previous, ledger: [...(previous.ledger || []), ...added] } : previous;
  let was = state;
  let now;
  try {
    if (added.length) was = deriveState(/** @type {CompanyData} */ (saved), '9999-12-31');
    const mixed = { ...saved, classes: next.classes, pools: next.pools, fmvs: next.fmvs };
    now = deriveState(/** @type {CompanyData} */ (mixed), '9999-12-31');
  } catch {
    return []; // a missing class or plan is reported as an unknown reference
  }
  const certs = new Map(now.allCerts.map((c) => [c.id, c]));
  const reopened = changedWindow(was, now);
  if (reopened) {
    return [problem('history_rewritten', `This change would alter the last day to exercise ${reopened.label}, whose `
      + 'holder has left. Change the plan back, or correct the departure instead.', reopened.id)];
  }
  const changed = was.allCerts.find((c) => {
    const other = certs.get(c.id);
    return !other || other.label !== c.label || other.classId !== c.classId || other.shares !== c.shares;
  });
  const payouts = new Map(now.payouts.map((p) => [p.id, p]));
  const paid = was.payouts.find((p) => {
    const other = payouts.get(p.id);
    return !other || other.shares !== p.shares || other.cash !== p.cash || other.fmv !== p.fmv;
  });
  if (!changed && !paid) return [];
  const what = changed ? `certificate ${changed.label}` : `the payment on ${paid?.label}`;
  return [problem('history_rewritten', `This change would alter ${what}, which is already recorded. Change the class, `
    + 'plan or share value back, or correct the ledger entry first.', changed?.id || paid?.id)];
}

/**
 * Problems with how classes, plans and share values changed.
 * @param {Data} previous
 * @param {Data} next
 * @param {State | undefined} state the previous data replayed to the end, when it could be
 * @returns {Problem[]}
 */
export function outsideProblems(previous, next, state) {
  const fields = [...authorizedFieldProblems(previous, next), ...windowProblems(previous, next),
    ...detailProblems(previous, next)];
  if (!state) return fields;
  return [...fields, ...frozenProblems(previous, next, state), ...recycleProblems(previous, next),
    ...rewriteProblems(previous, next, state)];
}
