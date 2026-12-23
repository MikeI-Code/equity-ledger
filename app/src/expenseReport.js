// @ts-check
// Expense reports: periods, one row per award, locked periods, journal entries and roll-forwards. A locked period
// keeps the figures it had; what later changes would make different is an adjustment in the first open period.
import { addDays, addMonths, deriveState, fmvAt, uid } from './model.js';
import { roundCents, sumMoney } from './money.js';
import { expenseAwards } from './expenseAwards.js';
import { cumulativeCost, unitsAt, unrecognised } from './expenseCalc.js';
import { callValue, defaultAssumption, unitValue, yearsBetween } from './expenseValue.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').ExpenseReport} Report */
/** @typedef {import('./types.js').ExpenseAward} Award */
/** @typedef {import('./types.js').ExpenseAssumption} Assumption */
/** @typedef {import('./types.js').ExpenseLock} Lock */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ key: string, from: string, to: string }} Period */

export const STANDARDS = /** @type {const} */ ({ asc718: 'ASC 718 (US GAAP)', ifrs2: 'IFRS 2' });
export const GRANULARITY = /** @type {const} */ ({ month: 'Month', quarter: 'Quarter', year: 'Year' });
export const EXCLUDED = /** @type {const} */ ({
  cash_settled: 'Paid in cash: a liability award, remeasured each period. Not measured here.',
  warrant: 'Warrant: include it only if it was issued for services.',
});
/** At most this many columns, so that a mistyped year cannot build thousands. */
const MAX_PERIODS = 600;
const NO_CENTRE = 'Not set';

/** The calendar periods between two dates, the first and last cut to the dates. */
export function periodsBetween(/** @type {string} */ from, /** @type {string} */ to,
  /** @type {Report['granularity']} */ granularity) {
  const months = granularity === 'month' ? 1 : granularity === 'quarter' ? 3 : 12;
  const out = /** @type {Period[]} */ ([]);
  const firstMonth = Math.floor((Number(from.slice(5, 7)) - 1) / months) * months + 1;
  let start = `${from.slice(0, 4)}-${String(firstMonth).padStart(2, '0')}-01`;
  while (start <= to && out.length < MAX_PERIODS) {
    const next = addMonths(start, months);
    const year = start.slice(0, 4);
    const key = granularity === 'month' ? start.slice(0, 7)
      : granularity === 'quarter' ? `${year}-Q${Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1}` : year;
    const end = addDays(next, -1);
    out.push({ key, from: start < from ? from : start, to: end > to ? to : end });
    start = next;
  }
  return out;
}

/** The last lock of a report, if any. */
export const lastLock = (/** @type {Report} */ report) => report.locks?.[report.locks.length - 1];

/** The stored assumption of an award, or the starting one. */
export function assumptionFor(/** @type {CompanyData} */ data, /** @type {Report} */ report,
  /** @type {Award} */ award) {
  const stored = report.assumptions?.[award.id];
  if (stored) return stored;
  return defaultAssumption(award, report, fmvAt(data, award.date, award.date));
}

/** The exercise price in force, in the shares of `date`, counting repricings before it (or on it when asked). */
function strikeOn(/** @type {Award} */ award, /** @type {string} */ date, /** @type {boolean} */ sameDay) {
  const factor = award.factor(date);
  const earlier = (/** @type {string} */ d) => d < date || (sameDay && d === date);
  const last = award.events.filter((e) => e.type === 'reprice' && earlier(e.date)).pop();
  return last ? last.strike / (factor / award.factor(last.date)) : award.strike / factor;
}

/** Added value per grant unit of a repricing: the new terms less the old, both valued on the day. */
function incrementalOf(/** @type {CompanyData} */ data, /** @type {Award} */ award, /** @type {Assumption} */ a,
  /** @type {Row} */ event) {
  const fmv = fmvAt(data, event.date, event.date);
  if (!fmv || !(fmv.value > 0)) return 0;
  const factor = award.factor(event.date);
  const before = strikeOn(award, event.date, false);
  const vesting = award.tranches.reduce((sum, t) => sum + t.units * yearsBetween(event.date, t.date), 0)
    / Math.max(1, award.shares);
  const term = (vesting + yearsBetween(event.date, award.expires)) / 2;
  const value = (/** @type {number} */ strike) => callValue({
    price: fmv.value, strike, term, rate: a.riskFree / 100, volatility: a.volatility / 100,
    yield: (a.dividendYield || 0) / 100,
  });
  return Math.max(0, value(event.strike) - value(before)) * factor;
}

/** What a cash-out paid above the value of what it bought, which is further cost. */
function excessOf(/** @type {CompanyData} */ data, /** @type {Award} */ award, /** @type {Assumption} */ a,
  /** @type {Row} */ event) {
  const fmv = fmvAt(data, event.date, event.date);
  if (!fmv || !(fmv.value > 0)) return 0;
  const strike = strikeOn(award, event.date, true);
  const each = award.type === 'RSU' || award.type === 'RSA' ? fmv.value : callValue({
    price: fmv.value, strike, term: yearsBetween(event.date, award.expires) / 2, rate: a.riskFree / 100,
    volatility: a.volatility / 100, yield: (a.dividendYield || 0) / 100,
  });
  return Math.max(0, event.amount - each * event.dayUnits);
}

/**
 * An award with the policy it is measured under, and why it is left out when it is.
 * @param {CompanyData} data
 * @param {Report} report
 * @param {Award} award
 */
export function measured(data, report, award) {
  const assumption = assumptionFor(data, report, award);
  const ifrs = report.standard === 'ifrs2';
  const value = unitValue(award, assumption);
  const market = award.conditions.some((c) => c.kind === 'market');
  const marketValue = assumption.marketValue == null ? null : Number(assumption.marketValue);
  let missing = '';
  if (award.excluded && !(award.excluded === 'warrant' && assumption.include)) missing = award.excluded;
  else if (value === null) missing = 'no_value';
  else if (market && marketValue === null) missing = 'no_market_value';
  const assessments = Object.fromEntries(award.conditions.map((c) => (
    [c.id, report.probability?.[`${award.id}:${c.id}`] || []]
  )));
  /** @type {import('./expenseCalc.js').Policy} */
  const policy = {
    graded: ifrs || report.attribution === 'graded',
    serviceStart: !ifrs && award.date > award.start ? award.date : award.start,
    estimate: ifrs || report.forfeiture === 'estimate',
    rate: (Number(report.forfeitureRate) || 0) / 100,
    value: value || 0, marketValue: marketValue || 0, assessments, treatments: report.treatments || {},
    incremental: (e) => incrementalOf(data, award, assumption, e),
    excess: (e) => excessOf(data, award, assumption, e),
  };
  return { award, assumption, policy, value, missing };
}

/** Every award measured under a report. */
export function measuredAwards(/** @type {CompanyData} */ data, /** @type {Report} */ report) {
  const { awards, otherRestricted } = expenseAwards(data);
  return { items: awards.map((a) => measured(data, report, a)), otherRestricted };
}

const centreOf = (/** @type {CompanyData} */ data, /** @type {string} */ holderId) => (
  data.stakeholders.find((s) => s.id === holderId)?.costCenter || NO_CENTRE
);

/** The awards of a report: today's, and any that a lock holds but the ledger no longer does. */
function reportRows(/** @type {CompanyData} */ data, /** @type {Report} */ report,
  /** @type {ReturnType<typeof measuredAwards>['items']} */ items) {
  const lock = lastLock(report);
  const rows = new Map(items.map((m) => [m.award.id, {
    id: m.award.id, label: m.award.label, holderId: m.award.holderId, type: m.award.type,
    costCentre: centreOf(data, m.award.holderId), missing: m.missing,
    // an award that has become unmeasurable or been left out since a lock counts as nothing from now on
    cost: (/** @type {string} */ date) => (m.missing ? 0 : roundCents(cumulativeCost(m.award, date, m.policy))),
  }]));
  for (const [id, held] of Object.entries(lock?.awards || {})) {
    if (!rows.has(id)) {
      rows.set(id, {
        id, label: held.label, holderId: held.holderId, type: held.type, costCentre: held.costCentre, missing: '',
        cost: () => 0,
      });
    }
  }
  return [...rows.values()];
}

/** The periods after the lock, each with what it charges; the first carries the adjustment to locked periods. */
function openFigures(/** @type {ReturnType<typeof reportRows>} */ rows, /** @type {Period[]} */ open,
  /** @type {Lock | undefined} */ lock) {
  return open.map((period, index) => ({
    ...period, locked: false,
    rows: rows.map((r) => {
      const start = r.cost(addDays(period.from, -1));
      const held = lock && index === 0 ? lock.awards[r.id]?.cumulative || 0 : start;
      const amount = sumMoney([r.cost(period.to), -held]);
      return { id: r.id, costCentre: r.costCentre, amount, prior: sumMoney([start, -held]) };
    }).filter((x) => x.amount !== 0 || x.prior !== 0),
  }));
}

/**
 * The figures of a report.
 * @param {CompanyData} data
 * @param {Report} report
 */
export function buildReport(data, report) {
  const { items, otherRestricted } = measuredAwards(data, report);
  const lock = lastLock(report);
  const rows = reportRows(data, report, items);
  const locked = (report.locks || []).flatMap((l) => l.periods).filter((p) => p.from <= report.to)
    .map((p) => ({ ...p, locked: true }));
  const openFrom = lock ? addDays(lock.through, 1) : report.from;
  const open = openFrom <= report.to ? periodsBetween(openFrom, report.to, report.granularity) : [];
  const periods = [...locked, ...openFigures(rows, open, lock)];
  const first = report.locks?.[0];
  const byAward = rows.map((r) => {
    const opening = first ? first.opening[r.id] || 0 : r.cost(addDays(report.from, -1));
    const cells = periods.map((p) => p.rows.find((x) => x.id === r.id));
    const amounts = cells.map((c) => c?.amount || 0);
    return {
      id: r.id, label: r.label, holderId: r.holderId, type: r.type, costCentre: r.costCentre, missing: r.missing,
      opening, amounts, prior: sumMoney(cells.map((c) => c?.prior || 0)), closing: sumMoney([opening, ...amounts]),
    };
  });
  const totals = periods.map((p) => ({
    key: p.key, from: p.from, to: p.to, locked: p.locked,
    amount: sumMoney(p.rows.map((x) => x.amount)), prior: sumMoney(p.rows.map((x) => x.prior)),
  }));
  return { periods, totals, byAward, items, otherRestricted, rollForward: rollForward(byAward, totals) };
}

/** Cumulative cost from opening to closing. */
function rollForward(/** @type {Row[]} */ byAward, /** @type {Row[]} */ totals) {
  const opening = sumMoney(byAward.map((r) => r.opening));
  const prior = sumMoney(totals.map((t) => t.prior));
  const current = byAward.flatMap((r) => r.amounts);
  const net = sumMoney(current);
  const reversed = sumMoney(current.filter((n) => n < 0));
  // the adjustments to locked periods are shown on their own line, not as charges or reversals of this range
  const charged = sumMoney([net, -prior, -reversed]);
  return { opening, charged, reversed, prior, closing: sumMoney([opening, net]) };
}

/**
 * Cost by cost centre for each period.
 * @param {ReturnType<typeof buildReport>} built
 */
export function byCostCentre(built) {
  const centres = [...new Set(built.periods.flatMap((p) => p.rows.map((r) => r.costCentre)))].sort();
  return centres.map((centre) => ({
    centre,
    amounts: built.periods.map((p) => sumMoney(p.rows.filter((r) => r.costCentre === centre).map((r) => r.amount))),
  }));
}

/**
 * One balanced pair of lines for each period and cost centre; a net reversal swaps the sides.
 * @param {ReturnType<typeof buildReport>} built
 * @param {Report} report
 */
export function journalEntries(built, report) {
  const equity = report.standard === 'ifrs2' ? 'Share-based payment reserve (equity)' : 'Additional paid-in capital';
  const lines = [];
  const centres = byCostCentre(built);
  for (const [index, period] of built.periods.entries()) {
    for (const { centre, amounts } of centres) {
      const amount = amounts[index];
      if (!amount) continue;
      const expense = `Share-based compensation expense - ${centre}`;
      const [debit, credit] = amount > 0 ? [expense, equity] : [equity, expense];
      lines.push({ period: period.key, date: period.to, costCentre: centre, debit, credit, amount: Math.abs(amount) });
    }
  }
  return lines;
}

/**
 * Locks every open period up to the end of one. The figures are kept as they are now.
 * @param {CompanyData} data
 * @param {Report} report
 * @param {string} through the last day of an open period
 * @param {{ by: string, on: string }} who
 * @returns {{ report: Report } | { problem: string }}
 */
export function lockThrough(data, report, through, { by, on }) {
  if (through >= on) return { problem: 'Lock a period only after it has ended.' };
  const built = buildReport(data, { ...report, to: through });
  const open = built.periods.filter((p) => !p.locked);
  const end = open[open.length - 1];
  // the day after the chosen end must start another period
  const wholePeriod = periodsBetween(through, addDays(through, 1), report.granularity).length === 2;
  if (!end || end.to !== through || !wholePeriod) {
    return { problem: 'Choose the end of a period that is not locked yet.' };
  }
  const previous = lastLock(report);
  const assumptions = { ...report.assumptions };
  for (const m of built.items) assumptions[m.award.id] = assumptions[m.award.id] || m.assumption;
  const awards = Object.fromEntries(built.byAward.map((r) => [r.id, {
    label: r.label, holderId: r.holderId, type: r.type, costCentre: r.costCentre, cumulative: r.closing,
  }]));
  /** @type {Lock} */
  const lock = {
    id: uid('lock'), through, lockedOn: on, by,
    periods: open.map((p) => ({ key: p.key, from: p.from, to: p.to, rows: p.rows })),
    awards,
    opening: previous ? {} : Object.fromEntries(built.byAward.map((r) => [r.id, r.opening])),
    policy: {
      standard: report.standard, attribution: report.attribution, forfeiture: report.forfeiture,
      forfeitureRate: report.forfeitureRate,
    },
    assumptions: Object.fromEntries(built.items.map((m) => [m.award.id, assumptions[m.award.id]])),
  };
  return { report: { ...report, assumptions, locks: [...(report.locks || []), lock] } };
}

const OPTION_TYPES = ['ISO', 'NSO', 'SAR', 'WARRANT'];

/**
 * What was exercised and what was settled for cash in the range, each at the price of its own day. Units are in the
 * shares of the end date; units times price is the same on either side of a split.
 * @param {ReturnType<typeof deriveState>} end
 * @param {Award} award
 * @param {Report} report
 */
function taken(end, award, report) {
  const within = (/** @type {Row} */ x) => x.grantId === award.id && x.date >= report.from && x.date <= report.to;
  const sum = (/** @type {Row[]} */ list, /** @type {(x: Row) => number} */ priceOf) => ({
    units: list.reduce((n, x) => n + Math.floor((x.units * award.factor(report.to)) / award.factor(x.date)), 0),
    value: list.reduce((n, x) => n + x.units * priceOf(x), 0),
  });
  const rights = end.payouts.filter(within);
  return {
    exercised: sum([...end.exercises.filter(within), ...rights], (x) => x.strike ?? x.base),
    cashSettled: sum(end.cashOuts.filter(within), (x) => strikeOn(award, x.date, true)),
  };
}

/** Options outstanding, from opening to closing, with weighted-average prices, in the shares of the end date. */
function optionRollForward(/** @type {CompanyData} */ data, /** @type {Report} */ report,
  /** @type {ReturnType<typeof measuredAwards>['items']} */ items) {
  const start = deriveState(data, addDays(report.from, -1));
  const end = deriveState(data, report.to);
  const names = /** @type {const} */ (['opening', 'granted', 'exercised', 'settled for cash', 'forfeited', 'expired',
    'closing', 'exercisable']);
  const sums = Object.fromEntries(names.map((n) => [n, { units: 0, value: 0 }]));
  for (const { award, missing } of items) {
    if (missing || !OPTION_TYPES.includes(award.type) || award.date > report.to) continue;
    const now = end.grants.find((g) => g.id === award.id);
    const then = start.grants.find((g) => g.id === award.id);
    if (!now) continue;
    const factor = award.factor(report.to) / (then ? award.factor(addDays(report.from, -1)) : 1);
    const of = (/** @type {Row | undefined} */ g, /** @type {string} */ name) => Math.floor((g?.[name] || 0) * factor);
    const opening = of(then, 'outstanding');
    const granted = award.date >= report.from ? Math.floor(award.shares * award.factor(report.to)) : 0;
    const { exercised, cashSettled } = taken(end, award, report);
    const expired = (now.lapsed || 0) - of(then, 'lapsed');
    const units = {
      opening, granted, exercised: exercised.units, 'settled for cash': cashSettled.units, expired,
      closing: now.outstanding, exercisable: now.exercisable,
      forfeited: opening + granted - exercised.units - cashSettled.units - expired - now.outstanding,
    };
    // the opening line keeps the price of that day, so a repricing in the range does not restate it
    const toEnd = then ? award.factor(report.to) / award.factor(addDays(report.from, -1)) : 1;
    const prices = { opening: then ? then.strike / toEnd : 0, granted: award.strike / award.factor(report.to) };
    for (const n of names) {
      sums[n].units += units[n];
      if (n === 'opening' || n === 'granted') sums[n].value += units[n] * prices[n];
      else if (n === 'exercised') sums[n].value += exercised.value;
      else if (n === 'settled for cash') sums[n].value += cashSettled.value;
      else sums[n].value += units[n] * now.strike;
    }
  }
  // the cash line appears only when something was settled that way
  return names.filter((n) => n !== 'settled for cash' || sums[n].units).map((n) => ({
    line: n, units: sums[n].units, price: sums[n].units ? sums[n].value / sums[n].units : null,
  }));
}

/** Awards not yet vested, from opening to closing, with weighted-average grant-date fair values. */
function nonvestedRollForward(/** @type {Report} */ report,
  /** @type {ReturnType<typeof measuredAwards>['items']} */ items) {
  const names = /** @type {const} */ (['opening', 'granted', 'vested', 'forfeited', 'cancelled', 'closing']);
  const sums = Object.fromEntries(names.map((n) => [n, { units: 0, value: 0 }]));
  for (const { award, policy, value, missing } of items) {
    if (missing || award.date > report.to) continue;
    const then = unitsAt(award, addDays(report.from, -1), policy);
    const now = unitsAt(award, report.to, policy);
    const factor = award.factor(report.to);
    const units = {
      opening: then.nonvested,
      granted: award.date >= report.from ? now.granted : 0,
      vested: now.vested - then.vested,
      forfeited: now.forfeited - then.forfeited,
      cancelled: now.cancelled - then.cancelled,
      closing: now.nonvested,
    };
    for (const n of names) {
      const count = Math.round(units[n] * factor);
      sums[n].units += count;
      sums[n].value += count * (Number(value) / factor);
    }
  }
  return names.map((n) => ({
    line: n, units: sums[n].units, price: sums[n].units ? sums[n].value / sums[n].units : null,
  }));
}

const range = (/** @type {number[]} */ values) => (
  values.length ? { low: Math.min(...values), high: Math.max(...values) } : null
);

/** Intrinsic value of what was exercised in the range: value per share less price. */
function intrinsicExercised(/** @type {CompanyData} */ data, /** @type {Report} */ report) {
  const state = deriveState(data, report.to);
  const within = (/** @type {{ date: string }} */ x) => x.date >= report.from && x.date <= report.to;
  const options = state.exercises.filter(within).map((x) => (
    Math.max(0, (x.fmv ?? fmvAt(data, x.date, x.date)?.value ?? x.strike) - x.strike) * x.units
  ));
  const rights = state.payouts.filter(within).map((p) => p.spread * p.units);
  return sumMoney([...options, ...rights].map(roundCents));
}

/**
 * The figures a share-based payment note usually discloses. Income tax effects are not included.
 * @param {CompanyData} data
 * @param {Report} report
 * @param {ReturnType<typeof buildReport>} built
 */
export function disclosure(data, report, built) {
  const measuredOnes = built.items.filter((m) => !m.missing);
  const granted = measuredOnes.filter((m) => m.award.date >= report.from && m.award.date <= report.to);
  const options = granted.filter((m) => OPTION_TYPES.includes(m.award.type) && m.assumption.method === 'black_scholes');
  // in the shares of the end date, like the roll-forwards; units times value is the same either side of a split
  const units = granted.reduce((sum, m) => sum + Math.round(m.award.shares * m.award.factor(report.to)), 0);
  const left = measuredOnes.map((m) => unrecognised(m.award, report.to, m.policy));
  const amount = sumMoney(left.map((x) => roundCents(x.amount)));
  const total = left.reduce((sum, x) => sum + x.amount, 0);
  return {
    expense: sumMoney(built.totals.map((t) => t.amount)),
    options: optionRollForward(data, report, built.items),
    nonvested: nonvestedRollForward(report, built.items),
    unrecognised: amount,
    remainingYears: total ? left.reduce((sum, x) => sum + x.amount * x.years, 0) / total : 0,
    grantFairValue: units ? granted.reduce((sum, m) => sum + Number(m.value) * m.award.shares, 0) / units : null,
    volatility: range(options.map((m) => m.assumption.volatility)),
    riskFree: range(options.map((m) => m.assumption.riskFree)),
    dividendYield: range(options.map((m) => m.assumption.dividendYield || 0)),
    term: range(options.map((m) => Number(m.assumption.term))),
    intrinsicExercised: intrinsicExercised(data, report),
  };
}
