// @ts-check
// The cost recognised for one award by a date, using only what had happened by then. Every figure of the reports is
// a difference between two of these, so true-ups, reversals and catch-ups all come out of the same subtraction.
//
// Attribution is by calendar day over the service period (service start to vest date; under ASC 718 service starts no
// earlier than the grant date, under IFRS 2 it may start with vesting). ASC 718 allows straight-line
// for awards that vest on service only, never below the value already vested; otherwise, and always under IFRS 2,
// each tranche is spread over its own period. Performance conditions count when assessed probable, at the expected
// payout; market conditions count whatever the outcome, their odds being inside the entered fair value.
import { addDays } from './model.js';
import { yearsBetween } from './expenseValue.js';

/** @typedef {import('./types.js').ExpenseAward} Award */
/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} Policy
 * @property {boolean} graded spread each tranche over its own period
 * @property {string} serviceStart the day attribution starts
 * @property {boolean} estimate expect forfeitures at a yearly rate and true up
 * @property {number} rate the yearly forfeiture rate, a fraction
 * @property {number} value fair value of a unit at grant
 * @property {number} marketValue fair value of a unit that vests on a market condition
 * @property {Record<string, { date: string, probable: boolean, pct: number }[]>} assessments by condition id
 * @property {Record<string, 'forfeiture' | 'cancellation'>} treatments by forfeit entry id
 * @property {(event: Row) => number} incremental added value per unit of a repricing
 * @property {(event: Row) => number} excess cash paid above the value of units bought back
 */

const DAY_MS = 86400000;
const days = (/** @type {string} */ from, /** @type {string} */ to) => (
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS)
);

/**
 * The part of a service period rendered by the end of a day. The period runs from `start` up to, not through, `end`.
 * @param {string} start
 * @param {string} end
 * @param {string} at
 * @returns {number}
 */
export function served(start, end, at) {
  const length = days(start, end);
  if (length <= 0) return at >= start ? 1 : 0;
  return Math.min(1, Math.max(0, (days(start, at) + 1) / length));
}

/** Splits off up to `units` of a lot, leaving the rest where it was. */
function take(/** @type {Row[]} */ lots, /** @type {Row} */ lot, /** @type {number} */ units) {
  if (units >= lot.units) return lot;
  lot.units -= units;
  const part = /** @type {Row} */ ({ ...lot, units, extra: [...lot.extra] });
  lots.push(part);
  return part;
}

/** Applies `change` to up to `units` of the lots that pass, latest vesting first. Returns what was not found. */
function latest(/** @type {Row[]} */ lots, /** @type {number} */ units, /** @type {(l: Row) => boolean} */ pass,
  /** @type {(l: Row) => void} */ change) {
  let left = units;
  for (const lot of lots.filter(pass).sort((a, b) => b.vests.localeCompare(a.vests))) {
    if (left <= 0) break;
    const part = take(lots, lot, left);
    left -= part.units;
    change(part);
  }
  return left;
}

const unvestedAt = (/** @type {string} */ date) => (/** @type {Row} */ l) => !l.gone && !l.met && l.vests > date;

/** @type {Record<string, (lots: Row[], e: Row, policy: Policy, award: Award) => void>} */
const EVENTS = {
  terminate(lots, e) {
    for (const lot of lots) if (unvestedAt(e.date)(lot)) lot.gone = 'forfeited';
  },
  forfeit(lots, e, policy) {
    // units given up while still serving are a cancellation: what is left of their cost is recognised now
    const how = e.byCompany ? 'forfeiture' : policy.treatments[e.entryId] || 'cancellation';
    latest(lots, e.units, unvestedAt(e.date), (lot) => {
      if (how === 'forfeiture') lot.gone = 'forfeited';
      else Object.assign(lot, { vests: e.date, met: true, done: 'cancelled' });
    });
  },
  accelerate(lots, e) {
    const sped = (/** @type {Row} */ lot) => Object.assign(lot, { vests: e.date, met: true, done: 'sped', gone: '' });
    // units waiting on a performance condition vest by its outcome, never by acceleration
    const left = latest(lots, e.units, (l) => unvestedAt(e.date)(l) && !l.condition, sped);
    // a second trigger after a departure brings back what the departure had removed
    latest(lots, left, (l) => l.gone === 'forfeited' && !l.condition && l.vests > e.date, sped);
  },
  outcome(lots, e) {
    for (const lot of lots.filter((l) => l.condition === e.conditionId && !l.gone && !l.met)) {
      const earned = Math.floor((lot.units * e.pct) / 100);
      if (lot.kind === 'market') {
        // met: the service is complete. Not met: the cost carries on to the due date, the units do not vest
        if (e.pct > 0) Object.assign(lot, { vests: e.date, met: true });
        else lot.unearned = true;
        continue;
      }
      if (earned < lot.units) take(lots, lot, lot.units - earned).gone = 'forfeited';
      if (earned > 0) Object.assign(lot, { vests: e.date, met: true });
    }
  },
  reprice(lots, e, policy, award) {
    const add = policy.incremental(e);
    if (!(add > 0)) return;
    // units already exercised are not repriced; they are the earliest ones
    let used = award.events.filter((x) => (x.type === 'exercise' || x.type === 'cashout') && x.date <= e.date)
      .reduce((sum, x) => sum + x.units, 0);
    for (const lot of [...lots].filter((l) => !l.gone).sort((a, b) => a.vests.localeCompare(b.vests))) {
      const skip = Math.min(used, lot.units);
      used -= skip;
      if (skip < lot.units) {
        const part = take(lots, lot, lot.units - skip);
        part.extra.push({ value: add, from: e.date });
      }
    }
  },
};

/**
 * The award's units, split into lots with their vest dates and fate, as of a day.
 * @param {Award} award
 * @param {string} known events up to this day count
 * @param {Policy} policy
 * @returns {Row[]}
 */
export function lotsAt(award, known, policy) {
  const lot = (/** @type {Row} */ of) => ({ gone: '', met: false, done: '', extra: [], condition: '', ...of });
  const lots = [
    ...award.tranches.map((t) => lot({ units: t.units, vests: t.date, kind: 'time' })),
    ...award.conditions.map((c) => lot({
      units: c.units, vests: c.due, kind: c.kind === 'market' ? 'market' : 'performance', condition: c.id,
    })),
  ];
  for (const e of award.events) {
    if (e.date <= known) EVENTS[e.type]?.(lots, e, policy, award);
  }
  return lots;
}

/** Whether a lot's service is complete on a day. A performance lot needs its recorded outcome as well. */
const complete = (/** @type {Row} */ l, /** @type {string} */ at) => (
  l.kind === 'performance' ? l.met && l.vests <= at : l.vests <= at
);

/** The share of a performance lot expected to vest, as assessed by the day; 0 while it is not probable. */
function expected(/** @type {Row} */ l, /** @type {string} */ known, /** @type {Policy} */ policy) {
  if (l.kind !== 'performance' || l.met) return 1;
  const latestOne = (policy.assessments[l.condition] || []).filter((a) => a.date <= known)
    .sort((a, b) => a.date.localeCompare(b.date)).pop();
  return latestOne?.probable ? latestOne.pct / 100 : 0;
}

/** What one live lot is expected to cost in the end. */
function lotValue(/** @type {Row} */ l, /** @type {Award} */ award, /** @type {string} */ known,
  /** @type {Policy} */ policy) {
  const value = l.kind === 'market' ? policy.marketValue : policy.value;
  const stays = !policy.estimate || complete(l, known) ? 1
    : (1 - policy.rate) ** yearsBetween(award.date, l.vests);
  return { base: l.units * value * expected(l, known, policy) * stays, stays };
}

/** The added cost of repricings recognised by a day: vested units at once, others over the service left. */
const added = (/** @type {Row} */ l, /** @type {string} */ at, /** @type {number} */ stays) => (
  l.extra.reduce((/** @type {number} */ sum, /** @type {Row} */ x) => (
    sum + l.units * x.value * stays * (l.vests <= x.from ? 1 : served(x.from, l.vests, at))
  ), 0)
);

/**
 * A repricing's added cost on the straight line: units already vested at once, the rest on one line from the
 * repricing to the last vest date, never below what has vested.
 */
function straightAdded(/** @type {Row[]} */ lots, /** @type {string} */ at, /** @type {(l: Row) => number} */ stays) {
  const events = /** @type {Map<string, { from: string, parts: { l: Row, amount: number }[] }>} */ (new Map());
  for (const l of lots) {
    for (const x of l.extra) {
      const key = `${x.from}|${x.value}`;
      const known = events.get(key) || { from: x.from, parts: /** @type {{ l: Row, amount: number }[]} */ ([]) };
      events.set(key, known);
      known.parts.push({ l, amount: l.units * x.value * stays(l) });
    }
  }
  const sum = (/** @type {{ amount: number }[]} */ parts) => parts.reduce((a, p) => a + p.amount, 0);
  return [...events.values()].reduce((total, { from, parts }) => {
    const atOnce = parts.filter((p) => p.l.done || p.l.vests <= from);
    const rest = parts.filter((p) => !atOnce.includes(p));
    const end = rest.reduce((last, p) => (p.l.vests > last ? p.l.vests : last), '');
    const vested = sum(rest.filter((p) => complete(p.l, at)));
    return total + sum(atOnce) + Math.max(end ? sum(rest) * served(from, end, at) : 0, vested);
  }, 0);
}

/** Straight-line over the whole service period, never below the value vested so far. */
function straight(/** @type {Row[]} */ lots, /** @type {string} */ at,
  /** @type {(l: Row) => number} */ base, /** @type {string} */ start) {
  // units recognised at once (cancelled, or sped up by a sale) stand outside the line
  const early = lots.filter((l) => l.done);
  const rest = lots.filter((l) => !l.done);
  const total = rest.reduce((sum, l) => sum + base(l), 0);
  const end = rest.reduce((last, l) => (l.vests > last ? l.vests : last), '');
  const floor = rest.filter((l) => complete(l, at)).reduce((sum, l) => sum + base(l), 0);
  const line = end ? total * served(start, end, at) : 0;
  return Math.max(line, floor) + early.reduce((sum, l) => sum + base(l), 0);
}

/**
 * The cumulative cost of an award, not rounded.
 * @param {Award} award
 * @param {string} at the day the cost is recognised up to
 * @param {Policy} policy
 * @param {string} [known] events and assessments up to this day count; the same day unless asked
 * @returns {number}
 */
export function cumulativeCost(award, at, policy, known = at) {
  if (known < award.date || award.events.some((e) => e.type === 'refused' && e.date <= known)) return 0;
  const lots = lotsAt(award, known, policy).filter((l) => !l.gone);
  const values = new Map(lots.map((l) => [l, lotValue(l, award, known, policy)]));
  const base = (/** @type {Row} */ l) => /** @type {{ base: number }} */ (values.get(l)).base;
  const graded = policy.graded || award.conditions.length > 0;
  const grant = graded
    ? lots.reduce((sum, l) => sum + base(l) * (complete(l, at) ? 1 : served(policy.serviceStart, l.vests, at)), 0)
    : straight(lots, at, base, policy.serviceStart);
  const stays = (/** @type {Row} */ l) => (
    /** @type {{ stays: number }} */ (values.get(l)).stays * expected(l, known, policy)
  );
  const repriced = graded ? lots.reduce((sum, l) => sum + added(l, at, stays(l)), 0) : straightAdded(lots, at, stays);
  const bought = award.events.filter((e) => e.type === 'cashout' && e.date <= known)
    .reduce((sum, e) => sum + policy.excess(e), 0);
  return grant + repriced + bought;
}

/**
 * Units of an award as of a day: not yet vested, vested, forfeited (or not earned) and cancelled.
 * @param {Award} award
 * @param {string} at
 * @param {Policy} policy
 */
export function unitsAt(award, at, policy) {
  const out = { granted: 0, vested: 0, forfeited: 0, cancelled: 0, nonvested: 0 };
  if (at < award.date) return out;
  out.granted = award.shares;
  if (award.events.some((e) => e.type === 'refused' && e.date <= at)) {
    out.forfeited = award.shares;
    return out;
  }
  for (const l of lotsAt(award, at, policy)) {
    if (l.gone || (l.unearned && l.vests <= at)) out.forfeited += l.units;
    else if (l.done === 'cancelled') out.cancelled += l.units;
    else if (complete(l, at)) out.vested += l.units;
    else out.nonvested += l.units;
  }
  return out;
}

/**
 * The cost still to be recognised and the years over which it will be.
 * @param {Award} award
 * @param {string} at
 * @param {Policy} policy
 */
export function unrecognised(award, at, policy) {
  if (at < award.date) return { amount: 0, years: 0 };
  const total = cumulativeCost(award, '9999-12-31', policy, at);
  const amount = Math.max(0, total - cumulativeCost(award, at, policy));
  const last = lotsAt(award, at, policy).filter((l) => !l.gone && l.vests > at)
    .reduce((end, l) => (l.vests > end ? l.vests : end), '');
  return { amount, years: last ? yearsBetween(addDays(at, 1), last) : 0 };
}
