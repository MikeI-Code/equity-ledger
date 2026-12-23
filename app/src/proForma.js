// @ts-check
// A pro forma cap table: today's table beside the one that results when chosen SAFEs and notes convert and chosen
// warrants and awards are exercised or settled, on a date and at terms the person gives. Nothing is recorded.
import { capTable, conversionOf, convertibleAmount, deriveState } from './model.js';
import { multiplyMoney, roundCents, roundPrice, sumMoney } from './money.js';
import { netWithheld } from './awardEvents.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').ProForma} ProForma */
/** @typedef {Record<string, any>} Row */

/** Rounds of the solver for conversion shares, which count towards their own cap price. */
const PASSES = 500;

/**
 * The SAFEs and notes and the awards that could be included, as they stand on the date.
 * @param {CompanyData} data
 * @param {string} date
 */
export function proFormaChoices(data, date) {
  const state = deriveState(data, date);
  return {
    state,
    safes: state.safes.filter((s) => s.status === 'outstanding'),
    // phantom units are cash and are never in this list
    awards: state.grants.filter((g) => g.outstanding > 0),
  };
}

/**
 * Shares for each converting SAFE or note. The price is the one typed, or the lower of the cap price
 * (cap / company capitalisation, which includes the converting shares) and the discounted price per share.
 * @param {Row[]} chosen SAFEs with the amount converting and the typed price
 * @param {number} capitalisation fully diluted before conversion
 * @param {number} price the assumed price per share, or 0
 * @returns {{ rows: Row[], problems: string[] }}
 */
function convertSafes(chosen, capitalisation, price) {
  const priceOf = (/** @type {Row} */ s, /** @type {number} */ total) => {
    if (s.typed > 0) return s.typed;
    const atCap = s.cap > 0 ? s.cap / total : Infinity;
    const atDiscount = price > 0 ? price * (1 - (s.discount || 0)) : Infinity;
    return Math.min(atCap, atDiscount);
  };
  const usable = chosen.filter((s) => Number.isFinite(priceOf(s, capitalisation)));
  const problems = chosen.filter((s) => !usable.includes(s)).map((s) => (
    `${s.label}: it has no cap, so give a price per share to convert it.`
  ));
  let shares = usable.map(() => 0);
  for (let i = 0; i < PASSES; i += 1) {
    const total = capitalisation + shares.reduce((a, b) => a + b, 0);
    shares = usable.map((s) => s.converting / priceOf(s, total));
  }
  const total = capitalisation + shares.reduce((a, b) => a + b, 0);
  // converting amounts that take the whole of their caps or more have no solution: the figures never settle
  const settled = usable.every((s, i) => (
    Math.abs(s.converting / priceOf(s, total) - shares[i]) <= Math.max(0.5, shares[i] * 1e-9)
  ));
  if (!settled) {
    const words = 'These SAFEs and notes cannot all convert at their caps: together they would take more than the '
      + 'whole company. Give a price per share, or convert fewer.';
    return { rows: [], problems: [...problems, words] };
  }
  const rows = usable.map((s, i) => ({
    id: s.id, label: s.label, holderId: s.holderId, amount: roundCents(s.converting),
    price: priceOf(s, total), shares: Math.round(shares[i]),
  }));
  return { rows, problems };
}

/** Units to exercise: what was typed, or what could be exercised on the date. */
function unitsFor(/** @type {Row} */ g, /** @type {Row} */ chosen) {
  const asked = chosen.units === undefined || chosen.units === '' ? g.exercisable : Number(chosen.units);
  return Number.isInteger(asked) && asked >= 0 ? Math.min(asked, g.outstanding) : null;
}

/**
 * What one exercise or settlement does.
 * @param {Row} g the award
 * @param {Row} chosen
 * @param {number} price the assumed value per share
 * @returns {{ problem: string } | { units: number, issued: number, cash: number }}
 */
function exerciseOf(g, chosen, price) {
  const units = unitsFor(g, chosen);
  if (units === null) return { problem: `${g.label}: give a whole number of units.` };
  if (g.awardType === 'RSU') return { units, issued: units, cash: 0 };
  const byValue = g.awardType === 'SAR' || chosen.net;
  if (!byValue) return { units, issued: units, cash: multiplyMoney(units, g.strike) };
  if (!(price > 0)) return { problem: `${g.label}: give a price per share to work out the shares.` };
  if (price <= g.strike) return { problem: `${g.label}: nothing to issue, its price is not below the share price.` };
  // a SAR pays its gain in shares; a net exercise keeps back the shares that cover the price
  const issued = g.awardType === 'SAR'
    ? Math.floor((units * (price - g.strike)) / price)
    : Math.max(0, units - netWithheld(units, g.strike, price));
  return { units, issued, cash: 0 };
}

/** A SAR settled in cash, which is the default, issues nothing: its gain is paid to the holder. */
function cashSar(/** @type {Row} */ g, /** @type {Row} */ chosen, /** @type {number} */ price) {
  const units = unitsFor(g, chosen);
  if (units === null) return { problem: `${g.label}: give a whole number of units.` };
  if (!(price > 0)) return { problem: `${g.label}: give a price per share to work out the payment.` };
  if (price <= g.strike) return { problem: `${g.label}: nothing to pay, its price is not below the share price.` };
  return { units, issued: 0, cash: 0, payout: multiplyMoney(units, roundPrice(price - g.strike)) };
}

/** The class an exercise delivers shares of. */
function classOfAward(/** @type {CompanyData} */ data, /** @type {Row} */ state, /** @type {Row} */ g) {
  const pool = state.pools.find((/** @type {Row} */ p) => p.id === g.poolId);
  return g.classId || pool?.classId || data.classes.find((c) => c.kind === 'common')?.id || '';
}

/** A holder's line before anything converts. */
const startRow = (/** @type {Row | undefined} */ r, /** @type {Record<string, number>} */ converted) => ({
  shares: Object.values(converted || {}).reduce((a, n) => a + n, 0), options: r?.options || 0,
});

/**
 * @param {CompanyData} data
 * @param {ProForma} terms
 * @param {string} today
 */
export function proForma(data, terms, today) {
  const date = terms.date || today;
  const price = roundPrice(Number(terms.price) || 0);
  const { state, safes, awards } = proFormaChoices(data, date);
  const table = /** @type {Row} */ (capTable(data, state));
  const now = capTable(data, deriveState(data, today));
  const convert = conversionOf(data, state);

  const converting = safes.filter((s) => terms.convert?.[s.id]).map((s) => ({
    ...s, converting: convertibleAmount(s, date), typed: Number(terms.convert[s.id].price) || 0,
  }));
  const conversions = convertSafes(converting, table.fullyDiluted, price);
  const problems = [...conversions.problems];

  /** @type {Map<string, { shares: number, options: number }>} */
  const holders = new Map(table.rows.map((/** @type {Row} */ r) => (
    [r.holderId, startRow(r, table.converted[r.holderId])]
  )));
  const line = (/** @type {string} */ id) => {
    const known = holders.get(id) || { shares: 0, options: 0 };
    holders.set(id, known);
    return known;
  };
  for (const c of conversions.rows) line(c.holderId).shares += c.shares;

  /** @type {{ id: string, label: string, holderId: string, type: Row['awardType'], units: number, issued: number,
   *   cash: number, payout?: number }[]} */
  const exercises = [];
  let returned = 0;
  for (const g of awards.filter((a) => terms.exercise?.[a.id])) {
    const inCash = g.awardType === 'SAR' && g.settleIn !== 'shares';
    const done = (inCash ? cashSar : exerciseOf)(g, terms.exercise[g.id], price);
    if ('problem' in done) {
      problems.push(done.problem);
      continue;
    }
    const delivered = convert(classOfAward(data, state, g), done.issued);
    line(g.holderId).options -= done.units;
    line(g.holderId).shares += delivered;
    // units a SAR does not turn into shares go back to its plan
    const plan = g.awardType === 'SAR' && state.pools.find((x) => x.id === g.poolId);
    if (plan && plan.recycle !== false) returned += done.units - done.issued;
    exercises.push({ id: g.id, label: g.label, holderId: g.holderId, type: g.awardType, ...done });
  }

  const pool = table.poolAvailable + returned;
  const sum = (/** @type {(h: { shares: number, options: number }) => number} */ of) => (
    [...holders.values()].reduce((a, h) => a + of(h), 0)
  );
  const outstanding = sum((h) => h.shares);
  const options = sum((h) => h.options);
  const fullyDiluted = outstanding + options + pool;
  const share = (/** @type {number} */ n, /** @type {number} */ of) => (of ? n / of : 0);
  const before = new Map(now.rows.map((r) => [r.holderId, r]));
  const rows = [...new Set([...before.keys(), ...holders.keys()])].map((holderId) => {
    const was = before.get(holderId);
    const is = holders.get(holderId) || { shares: 0, options: 0 };
    const fd = is.shares + is.options;
    return {
      holderId, todayFd: was?.fd || 0, todayPct: was?.pctFD || 0, shares: is.shares, options: is.options, fd,
      pct: share(fd, fullyDiluted), change: share(fd, fullyDiluted) - (was?.pctFD || 0),
    };
  }).sort((a, b) => b.fd - a.fd || b.todayFd - a.todayFd);

  return {
    date, price, rows, conversions: conversions.rows, exercises, problems,
    cash: sumMoney(exercises.map((e) => e.cash)),
    today: {
      outstanding: /** @type {Row} */ (now).convertedOutstanding, options: now.optionsOut, pool: now.poolAvailable,
      fullyDiluted: now.fullyDiluted,
    },
    after: { outstanding, options, pool, fullyDiluted },
  };
}

/**
 * Rows for the CSV export, with the totals at the foot.
 * @param {ReturnType<typeof proForma>} result
 * @param {(id: string) => string} holderName the plain name
 * @returns {{ head: string[], rows: (string | number)[][] }}
 */
export function proFormaRows(result, holderName) {
  const percent = (/** @type {number} */ n) => Number((n * 100).toFixed(4));
  const head = ['Stakeholder', 'Fully diluted today', '% today', 'Pro forma shares', 'Pro forma options',
    'Pro forma fully diluted', 'Pro forma %', 'Change in % points'];
  const rows = result.rows.map((r) => [
    holderName(r.holderId), r.todayFd, percent(r.todayPct), r.shares, r.options, r.fd, percent(r.pct),
    percent(r.change),
  ]);
  const { today, after } = result;
  const pooled = (/** @type {number} */ pool, /** @type {number} */ of) => (of ? percent(pool / of) : 0);
  rows.push(['Available pool', today.pool, pooled(today.pool, today.fullyDiluted), '', '', after.pool,
    pooled(after.pool, after.fullyDiluted), '']);
  rows.push(['Total', today.fullyDiluted, 100, after.outstanding, after.options, after.fullyDiluted, 100, '']);
  return { head, rows };
}
