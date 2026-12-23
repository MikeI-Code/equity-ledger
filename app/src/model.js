// Core equity methods: everything is derived from an append-only ledger of transactions.
// Pure functions only (no DOM), so they can be tested on their own.

import { replayTenderBuyback } from './tenderReplay.js';
import { normalizeOcrText } from './ocrText.js';
import { effectiveLedger, mergedName } from './corrections.js';
import { keptNumbers, certPrefix, withPrefix, numberedFrom, UNNUMBERED } from './certNumbers.js';
import { allocate, multiplyMoney, roundCents, roundTo, sumMoney } from './money.js';
import { unusedReserve } from './reserve.js';
import { antiDilution, applyAdjustment } from './antiDilution.js';
import { mergeNotes } from './mergeUndo.js';
import {
  applySplit, applyReprice, convertCertificate, splitFactor, classesAt, restrictedPart,
} from './equityEvents.js';
import { closingDate, lapsedUnits } from './exerciseWindow.js';
import {
  isPhantom, offerStatus, isAccepted, isRefused, nextOffer, approvalFrom, applyOutcome, netExercise,
  timeOnly, earnedBy, undecidedUnits, carried, roundingShortfall,
} from './awardEvents.js';
import { expensedAwards, unvalued, reversedUnits } from './expense.js';
import {
  OFFER_LABELS, offerLabel, awardChecks, awardDates, cashSettledFor, paymentMismatches,
} from './awardViews.js';
import { earlyRule } from './exerciseTerms.js';

// A difference of two prices, without the binary noise of the subtraction.
const roundDiff = (price) => roundTo(price, 10);
/**
 * @param {string} [p]
 * @returns {string}
 */
export const uid = (p = 'id') => p + '_' + Math.random().toString(36).slice(2, 10);

/**
 * @param {import('./types.js').Day} a
 * @param {import('./types.js').Day} b
 * @returns {number}
 */
export function monthsBetween(a, b) {
  const d1 = new Date(a), d2 = new Date(b);
  let m = (d2.getUTCFullYear() - d1.getUTCFullYear()) * 12 + (d2.getUTCMonth() - d1.getUTCMonth());
  // the last day of a shorter month completes it, as addMonths() dates that installment
  if (d2.getUTCDate() < d1.getUTCDate()
    && d2.getUTCDate() < new Date(Date.UTC(d2.getUTCFullYear(), d2.getUTCMonth() + 1, 0)).getUTCDate()) m -= 1;
  return m;
}

// UTC arithmetic throughout: date-only strings parse as UTC, so local-time methods shift days in some time zones.
/**
 * @param {import('./types.js').Day} date
 * @param {number} n
 * @returns {import('./types.js').Day}
 */
export function addMonths(date, n) {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

// Today's date on the person's own calendar (not UTC, which is already tomorrow in the US evening).
/**
 * @param {Date} [now]
 * @returns {import('./types.js').Day}
 */
export function todayLocal(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
// Add days to a 'YYYY-MM-DD' date in UTC, so daylight-saving changes never move it.
/**
 * @param {import('./types.js').Day} date
 * @param {number} n
 * @returns {import('./types.js').Day}
 */
export function addDays(date, n) {
  const x = new Date(String(date).slice(0, 10) + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

// ---------- Vesting ----------
// Time-based vesting: total months, cliff months, release every `every` months.
function baseVested(grant, asOf) {
  const basis = grant.vestBasis; // kept by a split: what has vested on the old figures, then split
  if (basis) {
    const then = baseVested({ ...grant, shares: basis.shares, vestBasis: undefined }, asOf);
    if (then >= basis.shares) return grant.shares;
    return Math.min(grant.shares, carried(then, basis.ratios));
  }
  // A warrant with no vesting terms is fully vested from the day it is issued.
  if (!grant.months && String(grant.awardType || '').toUpperCase() === 'WARRANT') return grant.shares;
  const end = grant.terminatedOn && grant.terminatedOn < asOf ? grant.terminatedOn : asOf;
  const m = monthsBetween(grant.vestStart, end);
  if (m < 0 || m < (grant.cliffMonths || 0)) return 0;
  const total = grant.months || 1;
  if (m >= total) return grant.shares;
  const every = grant.every || 1;
  const steps = Math.floor(m / every) * every;
  return Math.min(grant.shares, Math.floor((grant.shares * steps) / total));
}

// ---------- Acceleration ----------
// Terms live on each grant (or on a restricted cert's `restricted` block):
//   acceleration 'none' | 'single' | 'double'   accelPct (default 100)
//   doubleTriggerWindowMonths (default 12) / preWindowMonths (default 3)   accelIfNotAssumed (bool)
// Company-level events are ledger entries { type: 'change_of_control', date, acquirerAssumes? }.
// Rules:
//  - Single trigger: at a change of control (CoC) while the holder is still in service, accelPct of what is
//    unvested on the CoC date vests at once.
//  - Double trigger: needs a CoC AND a qualifying termination (without_cause or good_reason) with the
//    termination between preWindowMonths before the CoC and doubleTriggerWindowMonths after it. Vesting
//    accelerates on the later of the two dates by accelPct of what was unvested at termination.
//    Resignation, for_cause and 'other' never qualify.
//  - Pre-CoC termination (double trigger, qualifying reason): the unvested shares are held "in limbo" for
//    preWindowMonths instead of being cancelled/repurchased. A CoC inside that period accelerates them;
//    when the period ends with no CoC they are cancelled (grants) or become repurchasable (restricted stock).
//  - Not assumed: if the CoC has acquirerAssumes === false and the grant has accelIfNotAssumed, ALL unvested
//    units vest at the CoC (any acceleration setting, accelPct ignored) while the holder is in service.
//  - Whatever accelPct leaves unvested keeps vesting on the normal schedule (until termination).
export const TERMINATION_REASONS = { without_cause: 'Without cause', good_reason: 'Good reason', for_cause: 'For cause', resignation: 'Resignation', death: 'Death', disability: 'Disability', other: 'Other' };
export const QUALIFYING_REASONS = ['without_cause', 'good_reason'];
/**
 * @param {string | undefined} r
 * @returns {import('./types.js').TerminationReason}
 */
export const terminationReasonOf = (r) => (TERMINATION_REASONS[r] ? r : 'other');
const cocList = (data) => effectiveLedger(data).filter(e => e.type === 'change_of_control').sort((a, b) => a.date.localeCompare(b.date));

// Accelerated shares for one award as of a date. `grant` needs shares, vesting fields, acceleration terms,
// terminatedOn and terminationReason. Returns { amount, date, reason, coc, windowEnd }.
export function accelerationAmount(grant, asOf, cocs) {
  if (grant.conditions?.length) return accelerationAmount(timeOnly(grant), asOf, cocs);
  const none = { amount: 0, date: null, reason: '', coc: null, windowEnd: null };
  if (!cocs || !cocs.length) return none;
  const mode = grant.acceleration || 'none';
  const pct = grant.accelPct == null || grant.accelPct === '' ? 100 : Math.max(0, Math.min(100, +grant.accelPct));
  const win = grant.doubleTriggerWindowMonths == null ? 12 : +grant.doubleTriggerWindowMonths;
  const pre = grant.preWindowMonths == null ? 3 : +grant.preWindowMonths;
  const T = grant.terminatedOn || null;
  const left = (d) => grant.shares - baseVested({ ...grant, terminatedOn: T && T < d ? T : null }, d);
  for (const c of cocs) {
    if (c.date > asOf) break;
    const inService = !T || T >= c.date;
    if (inService && c.acquirerAssumes === false && grant.accelIfNotAssumed) {
      const amount = left(c.date);
      if (amount > 0) return { amount, date: c.date, reason: 'not_assumed', coc: c, windowEnd: null };
    }
    if (mode === 'single' && inService) {
      const amount = Math.floor(left(c.date) * pct / 100);
      if (amount > 0) return { amount, date: c.date, reason: 'single_trigger', coc: c, windowEnd: null };
    }
    if (mode === 'double' && T && QUALIFYING_REASONS.includes(grant.terminationReason) && T >= addMonths(c.date, -pre) && T <= addMonths(c.date, win)) {
      const date = T > c.date ? T : c.date;
      if (date > asOf) continue;
      const amount = Math.floor(left(T) * pct / 100);
      if (amount > 0) return { amount, date, reason: 'double_trigger', coc: c, windowEnd: addMonths(c.date, win) };
    }
  }
  return none;
}

// A qualifying termination under a double trigger with no CoC yet: the end of the pre-CoC limbo period, or ''.
export function accelLimboUntil(grant, asOf, cocs) {
  if ((grant.acceleration || 'none') !== 'double' || !grant.terminatedOn || !QUALIFYING_REASONS.includes(grant.terminationReason)) return '';
  const until = addMonths(grant.terminatedOn, grant.preWindowMonths == null ? 3 : +grant.preWindowMonths);
  if ((cocs || []).some(c => c.date <= asOf)) return ''; // a CoC has happened: accelerated now, or the window is the post-CoC one
  return until >= asOf ? until : '';
}

/**
 * @param {Record<string, any>} grant
 * @param {import('./types.js').Day} asOf
 * @param {import('./types.js').ChangeOfControlEntry[]} [cocs]
 * @returns {number}
 */
export function vestedShares(grant, asOf, cocs) {
  if (grant.conditions?.length) {
    // conditioned units vest when their outcome is recorded, the rest with time
    return conditionedVested(grant, asOf, cocs);
  }
  const base = baseVested(grant, asOf);
  if (!cocs || !cocs.length || base >= grant.shares) return base;
  return Math.min(grant.shares, base + accelerationAmount(grant, asOf, cocs).amount);
}

// Units with performance conditions: what has vested with time, plus what each recorded outcome earned.
function conditionedVested(grant, asOf, cocs) {
  const cut = grant.terminatedOn && grant.terminatedOn < asOf ? grant.terminatedOn : asOf;
  const time = timeOnly(grant);
  const earned = earnedBy(grant, cut).reduce((a, o) => a + o.units, 0);
  const total = vestedShares(time, asOf, cocs) + earned;
  if (!grant.vestBasis) return total;
  const unsplit = { ...time, shares: time.vestBasis.shares, vestBasis: undefined };
  const short = roundingShortfall(grant, baseVested(unsplit, asOf), baseVested(time, asOf) + earned, cut);
  return Math.min(grant.shares, total + short);
}

// After a split the two parts no longer add up row by row, so each date shows the combined vested figure.
function sampledSchedule(grant, cocs) {
  const outcomes = new Set(earnedBy(grant, '9999-12-31').filter((o) => o.units > 0).map((o) => o.date));
  // dates from before the split's rounding too: the combined figure can rise where the time part alone does not
  const time = timeOnly(grant);
  const timed = vestingSchedule(time, cocs);
  const unsplit = vestingSchedule({ ...time, shares: time.vestBasis.shares, vestBasis: undefined }, cocs);
  const sped = new Map(timed.filter((r) => r.accelerated).map((r) => [r.date, r.reason]));
  const accelerated = accelerationAmount(grant, '9999-12-31', cocs).amount > 0;
  const rows = [];
  let prev = 0;
  for (const date of [...new Set([...[...timed, ...unsplit].map((r) => r.date), ...outcomes])].sort()) {
    const v = vestedShares(accelerated ? grant : { ...grant, terminatedOn: null }, date, cocs);
    if (v > prev) {
      rows.push({ date, shares: v - prev, cumulative: v, ...(outcomes.has(date) ? { performance: true } : {}),
        ...(sped.has(date) ? { accelerated: true, reason: sped.get(date) } : {}) });
      prev = v;
    }
  }
  return rows;
}

/**
 * @param {import('./types.js').Grant | import('./types.js').GrantEntry} grant
 * @param {import('./types.js').ChangeOfControlEntry[]} [cocs]
 * @returns {import('./types.js').VestingRow[]}
 */
export function vestingSchedule(grant, cocs) {
  if (grant.conditions?.length && grant.vestBasis) return sampledSchedule(grant, cocs);
  if (grant.conditions?.length) {
    const rows = [...vestingSchedule(timeOnly(grant), cocs), ...earnedBy(grant, '9999-12-31')
      .filter((o) => o.units > 0).map((o) => ({ date: o.date, shares: o.units, cumulative: 0, performance: true }))];
    let total = 0;
    return rows.sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({ ...r, cumulative: (total += r.shares) }));
  }
  const rows = [];
  let prev = 0;
  const every = grant.every || 1;
  const acc = accelerationAmount(grant, '9999-12-31', cocs);
  const dates = [];
  for (let m = every; m <= grant.months; m += every) {
    if (m < (grant.cliffMonths || 0)) continue;
    dates.push(addMonths(grant.vestStart, m));
  }
  if (!acc.amount) {
    for (const date of dates) {
      const v = vestedShares({ ...grant, terminatedOn: null }, date);
      if (v > prev) { rows.push({ date, shares: v - prev, cumulative: v }); prev = v; }
    }
    return rows;
  }
  // with acceleration: sample the real (terminated, accelerated) vesting on each date, plus the trigger date
  const all = [...new Set([...dates, acc.date])].sort();
  for (const date of all) {
    const v = vestedShares(grant, date, cocs);
    if (v > prev) { rows.push({ date, shares: v - prev, cumulative: v, ...(date === acc.date ? { accelerated: true, reason: acc.reason } : {}) }); prev = v; }
  }
  return rows;
}

// ---------- Awards ----------
// Every grant has an awardType: ISO, NSO, RSU, RSA, SAR or WARRANT. Older saved data only has
// optionType (ISO, NSO or RSU), so the type falls back to that, and then to ISO.
export const AWARD_TYPES = ['ISO', 'NSO', 'RSU', 'RSA', 'SAR', 'WARRANT', 'PHANTOM'];
export const AWARD_LABELS = { PHANTOM: 'Phantom units (paid in cash)', ISO: 'Incentive stock options (ISO)', NSO: 'Non-qualified stock options (NSO)', RSU: 'Restricted stock units (RSU)', RSA: 'Restricted stock awards (RSA)', SAR: 'Stock appreciation rights (SAR)', WARRANT: 'Warrants' };
/**
 * @param {{ awardType?: string, optionType?: string }} g
 * @returns {import('./types.js').AwardType}
 */
export const awardTypeOf = (g) => { const t = String(g.awardType || g.optionType || 'ISO').toUpperCase(); return AWARD_TYPES.includes(t) ? t : 'ISO'; };

// Units vested as of a date, after any units given up before they vested (taken from the end of
// the schedule) or after they vested (taken from what has vested).
function vestedNet(g, date, cocs) {
  const cap = g.shares - (g.forfeitedUnvested || 0) - (g.performanceMissed || 0);
  return Math.max(0, Math.min(vestedShares(g, date, cocs), cap) - (g.forfeitedVested || 0) - (g.cashedOut || 0));
}

// Restricted stock (an RSA, or founder shares bought subject to vesting) is issued up front; the
// company can buy back what has not vested. cert.restricted = { vestStart, months, cliffMonths, every, original, terminatedOn }.
const restrictedAsGrant = (r) => ({ shares: r.original, vestStart: r.vestStart, months: r.months, cliffMonths: r.cliffMonths, every: r.every, terminatedOn: r.terminatedOn, terminationReason: r.terminationReason, acceleration: r.acceleration, accelPct: r.accelPct, doubleTriggerWindowMonths: r.doubleTriggerWindowMonths, preWindowMonths: r.preWindowMonths, accelIfNotAssumed: r.accelIfNotAssumed, vestBasis: r.vestBasis });
export function restrictedVested(c, asOf, cocs) {
  const r = c.restricted;
  if (!r || !r.months) return c.shares;
  return Math.min(c.shares, Math.max(0, vestedShares(restrictedAsGrant(r), asOf, cocs) - (r.before || 0)));
}
// the acceleration terms copied from a grant/entry (or a packet's vesting block, which uses `accel`) onto a restricted block
const accelTerms = (e, v) => {
  const mode = (v && (v.accel || v.acceleration)) || e.acceleration || e.accel || 'none';
  const o = { acceleration: ['single', 'double'].includes(mode) ? mode : 'none' };
  const src = { ...(v || {}), ...e };
  if (src.accelPct != null && src.accelPct !== '') o.accelPct = +src.accelPct;
  if (src.doubleTriggerWindowMonths != null && src.doubleTriggerWindowMonths !== '') o.doubleTriggerWindowMonths = +src.doubleTriggerWindowMonths;
  if (src.preWindowMonths != null && src.preWindowMonths !== '') o.preWindowMonths = +src.preWindowMonths;
  if (src.accelIfNotAssumed) o.accelIfNotAssumed = true;
  return o;
};

// the acceleration fields a vesting_amend carries: flat on the entry, or inside its `restricted` or `vesting` block (flat wins)
const ACCEL_KEYS = ['acceleration', 'accelPct', 'doubleTriggerWindowMonths', 'preWindowMonths', 'accelIfNotAssumed'];
const amendCarriesAccel = (a) => [a, a.restricted, a.vesting].some(b => b && (b.acceleration !== undefined || b.accel !== undefined));
const amendAccelSource = (a) => {
  const o = {};
  for (const b of [a.vesting, a.restricted, a]) if (b) { if (b.accel !== undefined && b.acceleration === undefined) o.acceleration = b.accel; for (const k of ACCEL_KEYS) if (b[k] !== undefined) o[k] = b[k]; }
  return o;
};

// Plain-English summary of acceleration terms (a grant, a restricted block, or a packet using `acceleration` / `accel`), for screens and documents.
/**
 * @param {import('./types.js').AccelerationTerms} t
 * @returns {string}
 */
export function describeAcceleration(t) {
  const x = t || {};
  const mode = x.acceleration || x.accel || 'none';
  const blank = (v) => v == null || v === '';
  const pct = blank(x.accelPct) ? 100 : Math.max(0, Math.min(100, +x.accelPct));
  const win = blank(x.doubleTriggerWindowMonths) ? 12 : +x.doubleTriggerWindowMonths;
  const pre = blank(x.preWindowMonths) ? 3 : +x.preWindowMonths;
  const mo = (n) => `${n} month${n === 1 ? '' : 's'}`;
  const parts = [];
  if (mode === 'single') parts.push(`Single trigger: ${pct}% of the unvested shares vest on a sale of the company`);
  else if (mode === 'double') parts.push(`Double trigger: ${pct}% of the unvested shares vest if the holder is let go without cause or leaves for good reason ${pre > 0 ? `from ${mo(pre)} before to ${mo(win)} after` : `within ${mo(win)} after`} a sale of the company`);
  if (x.accelIfNotAssumed) parts.push(parts.length ? 'everything unvested vests if the buyer does not take over the award' : 'Everything unvested vests if the buyer does not take over the award');
  return parts.join('; ') || 'No acceleration';
}

// ---------- Exercise window (exerciseWindow.js) ----------
/** Vested units of a departed holder that have lapsed by a date. */
function lapsedAt(g, date, cocs, pools) {
  if (!g.windowClosesOn || date <= g.windowClosesOn) return 0;
  const vested = vestedNet(g, date, cocs);
  const accel = accelerationAmount(g, date, cocs);
  const laterClosesOn = accel.amount && accel.date > g.terminatedOn
    ? closingDate(g, pools.find(x => x.id === g.poolId), { date: accel.date, reason: g.terminationReason, exercisableUntil: g.exercisableUntil }) : '';
  return lapsedUnits({
    date, closesOn: g.windowClosesOn, laterClosesOn, unexercised: Math.max(0, vested - g.exercised),
    later: Math.max(0, vested - vestedNet(g, g.terminatedOn, cocs)),
  });
}
/** Plan balances with what has lapsed by a date returned, for the day totals the save check looks at. */
const poolsWithLapses = (pools, grants, date, cocs, known) => {
  const more = new Map(); // plan -> units that have come back by this day
  for (const g of grants) {
    if (!(g.windowClosesOn && date > g.windowClosesOn) && !g.offer) continue;
    const pool = poolFor(pools, g);
    if (!pool) continue;
    let back = g.windowClosesOn && pool.recycle !== false ? settledLapse(g, date, cocs, pools, known) : 0;
    if (g.offer && offerStatus(g.offer, date) === 'expired') back += Math.max(0, g.shares - g.exercised - g.cancelled);
    if (back) more.set(pool.id, (more.get(pool.id) || 0) + back);
  }
  return pools.map((p) => (more.has(p.id) ? { ...p, returned: p.returned + more.get(p.id) } : p));
};
/**
 * lapsedAt() for the day-by-day totals. Once a window has closed the figure only changes when the award does, so it is
 * worked out once per state of the award; without this a long ledger works through every closed window on every day.
 * A sale of the company can still move it, so nothing is kept when one is on record.
 */
function settledLapse(g, date, cocs, pools, known) {
  // nothing is kept while the window is open: an award with an offer is looked at before it closes
  if (cocs.length || !(date > g.windowClosesOn)) return lapsedAt(g, date, cocs, pools);
  const kept = known.get(g);
  const results = g.outcomes ? Object.keys(g.outcomes).length : 0;
  if (kept && kept.exercised === g.exercised && kept.cancelled === g.cancelled && kept.shares === g.shares
    && kept.closes === g.windowClosesOn && kept.left === g.terminatedOn && kept.results === results) return kept.units;
  const units = lapsedAt(g, date, cocs, pools);
  known.set(g, { exercised: g.exercised, cancelled: g.cancelled, shares: g.shares, closes: g.windowClosesOn,
    left: g.terminatedOn, results, units });
  return units;
}
/** The plan an award draws on. Phantom units draw on none. */
const poolFor = (pools, g) => (isPhantom(g) ? undefined : pools.find((x) => x.id === g.poolId));
/** Cancels what is left of an award whose offer was turned down or ran out, and returns it to the plan. */
function withdraw(g, pools) {
  const left = Math.max(0, g.shares - g.exercised - g.cancelled);
  g.cancelled += left; g.refused = (g.refused || 0) + left;
  const p = poolFor(pools, g); if (p) p.returned += left;
}
/** The same for restricted stock awarded up front: its certificates are cancelled. */
function withdrawStock(award, certs, pools) {
  for (const c of certs) {
    if (c.awardId !== award.id || c.status !== 'outstanding') continue;
    c.status = 'cancelled';
    const p = pools.find((x) => x.id === c.poolId); if (p) p.returned += c.shares;
  }
}
/** Stops vesting on restricted stock, and notes it on the restricted stock award it came from. */
function endRestriction(c, date, reason, rsaAwards) {
  if (c.status !== 'outstanding' || !c.restricted || c.restricted.terminatedOn) return;
  c.restricted = { ...c.restricted, terminatedOn: date, terminationReason: reason };
  const award = rsaAwards.find((a) => a.id === c.awardId);
  if (award) award.terminatedOn = date;
}
/** Ends service for one award, and fixes the last day it can be exercised. */
function endService(g, e, pool, note) {
  const reason = terminationReasonOf(e.reason);
  const before = g.windowClosesOn;
  g.terminatedOn = e.date; g.terminationReason = reason; g.exercisableUntil = e.exercisableUntil;
  g.windowClosesOn = closingDate(g, pool, { date: e.date, reason, exercisableUntil: e.exercisableUntil });
  // a second departure must not reopen a window: saved ones stand, and a new one is refused
  if (before && (!g.windowClosesOn || g.windowClosesOn > before)) note(e, 'terminate_again', 1);
}

// ---------- Ledger → current state ----------
// opts.problems, when given, collects entries that could not take effect in full (see ledgerCheck.js). opts.labels keeps
// certificate numbers from moving when an earlier issue is corrected.
/** How many times a whole ledger has been replayed; a test holds each page to a number that does not grow. */
export const replays = { total: 0 };
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').Day} [asOf]
 * @param {import('./types.js').ReplayOptions} [opts]
 * @returns {import('./types.js').DerivedState}
 */
export function deriveState(data, asOf = todayLocal(), opts = {}) {
  replays.total += 1;
  const note = (e, code, missing) => { if (opts.problems && missing > 0) opts.problems.push({ entryId: e.id, type: e.type, code, amount: missing }); };
  const kept = opts.labels || keptNumbers(data, (part) => deriveState(part, '9999-12-31', { labels: UNNUMBERED }).allCerts);
  const certs = [];      // share certificates
  const grants = [];     // option, RSU, SAR and warrant grants
  const safes = [];      // SAFEs
  const repurchases = [], forfeits = [], payouts = [], cashOuts = [];
  const rsaAwards = []; // restricted stock awards as made; the shares themselves are certificates
  const pools = data.pools.map(p => ({ ...p, reservedTotal: 0, granted: 0, returned: 0 }));
  const counters = { ...kept?.counters };
  const nextCert = (cls, certId) => {
    const before = kept?.byId.get(certId);
    if (before) return before;
    const prefix = certPrefix(cls);
    counters[prefix] = (counters[prefix] || 0) + 1;
    return prefix + '-' + counters[prefix];
  };
  const classes = data.classes.map(c => ({ ...c })); // a split changes their terms from its date
  const clsById = Object.fromEntries(classes.map(c => [c.id, c]));
  const commonCls = classes.find(c => c.kind === 'common');
  const adjustments = []; // anti-dilution adjustments applied
  const exercises = []; // as recorded on the day, whatever later changes the price or the share count
  const splits = [];
  const awardFor = (id) => grants.find((x) => x.id === id) || rsaAwards.find((x) => x.id === id);
  const grantClass = (g) => { const pool = pools.find(x => x.id === g.poolId); return clsById[g.classId] || clsById[pool ? pool.classId : commonCls.id] || commonCls; };
  // Restricted stock keeps its schedule when it is split by a transfer.
  const scaled = (c, n, rest) => (c.restricted ? restrictedPart(c.restricted, n, c.shares, rest) : undefined);
  // one holder's departure from one award: the window is fixed and what has not vested goes back to the plan
  const leaveGrant = (g, e) => {
    endService(g, e, pools.find(x => x.id === g.poolId), note);
    const outst = g.shares - g.exercised - g.cancelled;
    if (accelLimboUntil(g, e.date, cocs)) { limbo.push(g); return; }
    const unvested = Math.max(0, outst - Math.max(0, vestedNet(g, e.date, cocs) - g.exercised));
    g.cancelled += unvested;
    const p = poolFor(pools, g); if (p) p.returned += unvested;
  };
  const entries = [...effectiveLedger(data)].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let day = ''; // for opts.onDay, which sees the totals at the end of each day that has entries
  const known = new WeakMap(); // closed windows already worked out, for those totals
  const cocs = cocList(data).filter(c => c.date <= asOf);
  // vesting_amend entries (append-only corrections: the vesting terms of an issuance, e.g. from a formation record) replace the terms of the issue they name
  // A vesting_amend can carry the schedule (a `restricted` block, or a `vesting` { months, cliff, vestStart? }), the acceleration
  // terms (flat on the entry, or inside `restricted` / `vesting`), or both. The latest entry that carries each part wins; a part an
  // amendment does not mention keeps the value from the issue itself.
  const vestAmend = new Map(), accelAmend = new Map();
  for (const e of entries) if (e.type === 'vesting_amend' && e.date <= asOf && e.certId) {
    if (e.restricted || (e.vesting && +e.vesting.months > 0)) vestAmend.set(e.certId, e);
    if (amendCarriesAccel(e)) accelAmend.set(e.certId, e);
  }
  const limbo = [];      // grants whose holder left (qualifying, double trigger) before any change of control
  for (const e of entries) {
    if (e.date > asOf) continue;
    if (day && e.date !== day) opts.onDay?.(day, certs, poolsWithLapses(pools, grants, day, cocs, known), classes);
    day = e.date;
    switch (e.type) {
      case 'issue': {
        const cls = clsById[e.classId];
        const cert = { id: e.id, label: nextCert(cls, e.id), holderId: e.holderId, classId: e.classId, shares: e.shares, price: e.price || 0, date: e.date, status: 'outstanding', source: e.source || 'purchase' };
        const va = vestAmend.get(e.id), aa = accelAmend.get(e.id);
        const rv = (va && (va.restricted || { vestStart: va.vesting.vestStart || e.date, months: +va.vesting.months, cliffMonths: +va.vesting.cliff || 0, every: 1 })) || e.restricted || (e.vesting && +e.vesting.months > 0 ? { vestStart: e.date, months: +e.vesting.months, cliffMonths: +e.vesting.cliff || 0, every: 1 } : null);
        if (rv) { cert.restricted = { vestStart: rv.vestStart || e.date, months: +rv.months || 0, cliffMonths: +rv.cliffMonths || 0, every: +rv.every || 1, original: e.shares, ...(aa ? accelTerms(amendAccelSource(aa), {}) : accelTerms(e.restricted || {}, e.vesting || {})) }; cert.awardType = 'RSA'; cert.awardLabel = e.label || ''; }
        if (e.poolId) { cert.poolId = e.poolId; const p = pools.find(x => x.id === e.poolId); if (p) p.granted += e.shares; }
        certs.push(cert);
        break;
      }
      case 'transfer': {
        const c = certs.find(x => x.id === e.certId && x.status === 'outstanding');
        if (!c || e.shares > c.shares) { note(e, 'transfer_over', e.shares - (c ? c.shares : 0)); break; }
        c.status = 'transferred';
        const cls = clsById[c.classId];
        certs.push({ ...c, id: e.id, label: nextCert(cls, e.id), holderId: e.toHolderId, shares: e.shares, date: e.date, status: 'outstanding', source: 'transfer from ' + c.label, restricted: scaled(c, e.shares), heldSince: undefined, viaTransfer: true });
        if (c.shares > e.shares) certs.push({ ...c, heldSince: c.heldSince || c.date, id: e.id + '_r', label: nextCert(cls, e.id + '_r'), shares: c.shares - e.shares, date: e.date, status: 'outstanding', source: 'balance of ' + c.label, restricted: scaled(c, e.shares, true) });
        break;
      }
      case 'cancel_cert': {
        const c = certs.find(x => x.id === e.certId);
        note(e, 'cancel_unavailable', c && c.status === 'outstanding' ? 0 : 1);
        if (c) c.status = 'cancelled';
        break;
      }
      case 'repurchase': {
        // The company buys back unvested restricted shares, by default at the price the holder paid.
        const c = certs.find(x => x.id === e.certId && x.status === 'outstanding');
        if (e.tenderId) { // a tender offer buys vested shares (tenderReplay.js)
          const unvested = c?.restricted ? c.shares - restrictedVested(c, e.date, cocs) : 0;
          const rest = (left) => ({ label: nextCert(clsById[c.classId], e.id + '_r'), restricted: scaled(c, e.shares, true) });
          note(e, 'repurchase_over', replayTenderBuyback(e, { cert: c, unvested, certs, repurchases, remainder: rest }));
          break;
        }
        if (!c || !c.restricted) { note(e, 'repurchase_over', e.shares || 1); break; }
        // a termination recorded with the repurchase (e.terminationReason) counts for acceleration; a qualifying
        // double-trigger departure with no CoC yet cannot be repurchased until the pre-CoC period has passed
        // shares bought early: leaving ends the option they came from too, unless that is already recorded
        const source = e.terminated && c.earlyFrom ? grants.find(g => g.id === c.earlyFrom) : null;
        if (source && !source.terminatedOn) {
          const departure = { ...e, reason: e.terminationReason };
          leaveGrant(source, departure);
          for (const other of certs) if (other !== c && other.earlyFrom === source.id) endRestriction(other, e.date, terminationReasonOf(e.terminationReason), rsaAwards);
        }
        const rc = e.terminated && !c.restricted.terminatedOn ? { ...c, restricted: { ...c.restricted, terminatedOn: e.date, terminationReason: terminationReasonOf(e.terminationReason) } } : c;
        if (accelLimboUntil(restrictedAsGrant(rc.restricted), e.date, cocs) > e.date) {
          if (e.terminated) c.restricted = rc.restricted; else note(e, 'repurchase_held', e.shares || 1);
          break;
        }
        const unvested = c.shares - restrictedVested(rc, e.date, cocs);
        const n = Math.min(e.shares == null ? unvested : e.shares, unvested);
        const award = e.terminated && rsaAwards.find((a) => a.id === c.awardId);
        if (award) award.terminatedOn = rc.restricted.terminatedOn;
        if (!e.terminated) note(e, 'repurchase_over', (e.shares ?? Math.max(1, unvested)) - Math.max(0, n));
        if (!(n > 0)) { if (e.terminated) c.restricted = rc.restricted; break; } // nothing to buy back (all vested, e.g. accelerated), but the departure still counts
        const px = e.price != null ? +e.price : c.price;
        c.status = 'repurchased';
        repurchases.push({ id: e.id, certId: c.id, certLabel: c.label, holderId: c.holderId, classId: c.classId, shares: n, price: px, amount: n * px, date: e.date, reason: e.reason || '' });
        const p = pools.find(x => x.id === c.poolId); if (p) p.returned += n;
        if (c.shares > n) {
          const r = { ...rc.restricted };
          certs.push({ ...c, id: e.id + '_r', label: nextCert(clsById[c.classId], e.id + '_r'), shares: c.shares - n, status: 'outstanding', source: 'balance of ' + c.label + ' after repurchase', restricted: r });
        }
        break;
      }
      case 'split': {
        const done = applySplit(e, { certs, grants, pools, classes, repurchases, classOf: grantClass });
        if (done) splits.push(done);
        break;
      }
      case 'reprice': {
        const g = grants.find(x => x.id === e.grantId);
        if (!applyReprice(e, g) || lapsedAt(g, e.date, cocs, pools) >= g.shares - g.exercised - g.cancelled) note(e, 'reprice_unavailable', 1);
        break;
      }
      case 'convert_class': {
        const c = certs.find(x => x.id === e.certId && x.status === 'outstanding');
        const made = convertCertificate(e, { cert: c, from: c && clsById[c.classId], to: clsById[e.toClassId], number: nextCert });
        if (!made) note(e, 'convert_unavailable', 1); else certs.push(...made);
        break;
      }
      case 'anti_dilution': {
        if (!applyAdjustment(e, clsById[e.classId])) note(e, 'adjust_unavailable', 1);
        else adjustments.push({ id: e.id, date: e.date, classId: e.classId });
        break;
      }
      case 'pool': {
        const p = pools.find(x => x.id === e.poolId); if (p) p.reservedTotal += e.shares;
        break;
      }
      case 'grant': {
        const type = awardTypeOf(e);
        const p = poolFor(pools, { ...e, awardType: type }); if (p) p.granted += e.shares;
        if (type === 'RSA') {
          // restricted stock is issued at grant as a certificate, not tracked as units
          const cls = grantClass(e);
          certs.push({ id: e.id, label: nextCert(cls, e.id), holderId: e.holderId, classId: cls.id, shares: e.shares, price: +e.strike || 0, date: e.date, status: 'outstanding', source: 'restricted stock award ' + (e.label || ''), awardType: 'RSA', awardLabel: e.label || '', poolId: e.poolId || undefined,
            awardId: e.id,
            restricted: { vestStart: e.vestStart || e.date, months: +e.months || 0, cliffMonths: +e.cliffMonths || 0, every: +e.every || 1, original: e.shares, ...accelTerms(e) } });
          rsaAwards.push({ id: e.id, holderId: e.holderId, label: e.label || '', date: e.date, shares: e.shares,
            strike: +e.strike || 0, poolId: e.poolId, terminatedOn: null, exercised: 0, cancelled: 0,
            restricted: certs[certs.length - 1].restricted, ...(e.offer ? { offer: { ...e.offer } } : {}),
            ...(e.approval ? { approval: { ...e.approval } } : {}) });
          break;
        }
        grants.push({ ...e, awardType: type, optionType: e.optionType || type, exercised: 0, settled: 0, cancelled: 0, forfeited: 0, forfeitedUnvested: 0, forfeitedVested: 0, cashPaid: 0, sharesIssued: 0, terminatedOn: null,
          performanceMissed: 0, cashedOut: 0, vestBasis: undefined, ...(e.conditions ? { conditions: e.conditions.map((c) => ({ ...c })) } : {}) });
        if (e.offer?.status === 'declined') withdraw(grants[grants.length - 1], pools);
        break;
      }
      case 'exercise': {
        const g = grants.find(x => x.id === e.grantId);
        if (!g) { note(e, 'exercise_over', e.shares); break; }
        if (g.expiresOn && e.date > g.expiresOn) { note(e, 'exercise_lapsed', e.shares); break; }
        if (isPhantom(g)) { note(e, 'phantom_shares', e.shares); break; }
        if (!isAccepted(g, e.date)) { note(e, 'offer_open', e.shares); break; }
        // an early exercise buys units before they vest, while the holder is still there; not conditioned ones
        const early = !!e.early && !g.terminatedOn && !g.conditions?.length;
        const left = g.shares - g.exercised - g.cancelled;
        const avail = early ? left : Math.min(vestedNet(g, e.date, cocs) - g.exercised, left);
        const n = Math.min(e.shares, avail);
        note(e, 'exercise_over', e.shares - Math.max(0, n));
        if (!(n > 0)) break;
        // An exercise saved after the window closed still takes effect; the save check refuses new ones.
        const open = vestedNet(g, e.date, cocs) - g.exercised - lapsedAt(g, e.date, cocs, pools);
        const late = early ? 0 : Math.max(0, n - Math.max(0, open));
        if (late) { note(e, 'exercise_window', late); g.lateExercised = (g.lateExercised || 0) + late; }
        const cls = grantClass(g);
        if (g.awardType === 'SAR') {
          // pays the gain over the base price, as cash or as shares worth that gain at the current value
          const f = e.fmv != null ? { value: +e.fmv } : fmvAt(data, e.date);
          if (!f || !(f.value > 0)) { note(e, 'exercise_no_value', n); break; }
          const spread = Math.max(0, f.value - g.strike);
          const mode = e.settleIn || g.settleIn || 'cash';
          g.exercised += n;
          let issued = 0;
          if (mode === 'shares') {
            issued = Math.floor(n * spread / f.value);
            if (issued > 0) certs.push({ id: e.id, label: nextCert(cls, e.id), holderId: g.holderId, classId: cls.id, shares: issued, price: 0, date: e.date, status: 'outstanding', source: 'SAR settlement of ' + g.label });
            g.sharesIssued += issued;
          } else g.cashPaid += n * spread;
          payouts.push({ id: e.id, grantId: g.id, label: g.label, holderId: g.holderId, date: e.date, units: n, base: g.strike, fmv: f.value, spread, mode, cash: mode === 'shares' ? 0 : n * spread, shares: issued });
          const p = poolFor(pools, g); if (p) p.returned += n - issued; // units not paid in shares go back to the plan
          break;
        }
        const net = e.method === 'net' ? netExercise(e, n, g.strike) : null;
        if (e.method === 'net' && (early || !net || (e.withheldShares ?? net.withheld) !== net.withheld)) { note(e, 'exercise_net', n); break; }
        // units already used up on the grant's schedule: what was bought early vests after them
        const before = g.exercised + g.forfeitedVested + g.cashedOut;
        const unvested = early && n > vestedNet(g, e.date, cocs) - g.exercised;
        g.exercised += n;
        if (net && e.withheldToPool) {
          g.withheldReturned = (g.withheldReturned || 0) + net.withheld;
          const p = poolFor(pools, g); if (p) p.returned += net.withheld;
        }
        exercises.push({ id: e.id, grantId: g.id, date: e.date, units: n, strike: g.strike, classId: cls.id,
          ...(net ? { method: 'net', ...net } : {}), ...(early ? { early } : {}) });
        // a net exercise pays no cash, so the certificate records none
        certs.push({ id: e.id, label: nextCert(cls, e.id), holderId: g.holderId, classId: cls.id, shares: net ? net.issued : n, price: net ? 0 : g.strike, date: e.date, status: 'outstanding', source: (net ? 'net exercise of ' : 'exercise of ') + g.label,
          ...(net ? { netExercise: true } : {}),
          ...(unvested ? { poolId: g.poolId, earlyFrom: g.id, restricted: { vestStart: g.vestStart, months: +g.months || 0,
            cliffMonths: +g.cliffMonths || 0, every: +g.every || 1, original: g.shares, before, ...accelTerms(g),
            ...(g.vestBasis ? { vestBasis: g.vestBasis } : {}) } } : {}) });
        break;
      }
      case 'cash_out': {
        // vested units cancelled for a recorded payment
        const g = grants.find(x => x.id === e.grantId);
        if (!g) { note(e, 'cash_out_over', e.units); break; }
        if (!isAccepted(g, e.date)) { note(e, 'offer_open', e.units); break; }
        const gone = g.expiresOn && e.date > g.expiresOn;
        const open = vestedNet(g, e.date, cocs) - g.exercised - lapsedAt(g, e.date, cocs, pools);
        const n = gone ? 0 : Math.max(0, Math.min(e.units, open, g.shares - g.exercised - g.cancelled));
        note(e, 'cash_out_over', e.units - n);
        if (!n) break;
        g.cashedOut += n; g.cancelled += n; g.cashPaid += +e.amount || 0;
        const p = poolFor(pools, g); if (p) p.returned += n;
        cashOuts.push({ id: e.id, grantId: g.id, label: g.label, holderId: g.holderId, date: e.date, units: n,
          pricePerUnit: +e.pricePerUnit, amount: +e.amount });
        break;
      }
      case 'performance': {
        const g = grants.find(x => x.id === e.grantId);
        const open = g && !isRefused(g, e.date);
        const unvested = open ? g.shares - g.exercised - g.cancelled - Math.max(0, vestedNet(g, e.date, cocs) - g.exercised) : 0;
        const missed = open ? applyOutcome(e, g, unvested) : null;
        if (missed === null) { note(e, 'performance_unavailable', 1); break; }
        const p = poolFor(pools, g); if (p) p.returned += missed;
        break;
      }
      case 'offer': {
        const g = awardFor(e.grantId);
        const offer = nextOffer(e, g);
        if (!offer) { note(e, 'offer_closed', 1); break; }
        g.offer = offer;
        if (offer.status !== 'declined') break;
        if (grants.includes(g)) withdraw(g, pools); else withdrawStock(g, certs, pools);
        break;
      }
      case 'approval': {
        const g = awardFor(e.grantId);
        if (g) g.approval = approvalFrom(e); else note(e, 'approval_unavailable', 1);
        break;
      }
      case 'settle': {
        // vested RSUs turn into shares; the holder pays nothing
        const g = grants.find(x => x.id === e.grantId);
        if (!g || g.awardType !== 'RSU') { note(e, 'settle_over', e.shares || 1); break; }
        if (!isAccepted(g, e.date)) { note(e, 'offer_open', e.shares || 1); break; }
        const avail = Math.min(vestedNet(g, e.date, cocs) - g.exercised, g.shares - g.exercised - g.cancelled);
        const n = Math.min(e.shares == null ? avail : e.shares, avail);
        note(e, 'settle_over', (e.shares ?? Math.max(1, avail)) - Math.max(0, n));
        if (!(n > 0)) break;
        const cls = grantClass(g);
        g.exercised += n; g.settled += n;
        certs.push({ id: e.id, label: nextCert(cls, e.id), holderId: g.holderId, classId: cls.id, shares: n, price: 0, date: e.date, status: 'outstanding', source: 'settlement of ' + g.label });
        break;
      }
      case 'forfeit': {
        // the holder gives up awards that have not been exercised or settled; unvested units go first
        const g = grants.find(x => x.id === e.grantId);
        if (!g) { note(e, 'forfeit_over', e.shares || 1); break; }
        const outst = isRefused(g, e.date) ? 0 : g.shares - g.exercised - g.cancelled;
        const n = Math.min(e.shares == null ? outst : e.shares, outst);
        note(e, 'forfeit_over', (e.shares ?? Math.max(1, outst)) - Math.max(0, n));
        if (!(n > 0)) break;
        const exercisable = Math.max(0, vestedNet(g, e.date, cocs) - g.exercised);
        const fromUnvested = Math.min(n, Math.max(0, outst - exercisable));
        note(e, 'forfeit_lapsed', n - fromUnvested - Math.max(0, exercisable - lapsedAt(g, e.date, cocs, pools)));
        g.forfeitedUnvested += fromUnvested; g.forfeitedVested += n - fromUnvested;
        g.cancelled += n; g.forfeited += n;
        const p = poolFor(pools, g); if (p) p.returned += n;
        forfeits.push({ id: e.id, grantId: g.id, label: g.label, awardType: g.awardType, holderId: g.holderId, shares: n, date: e.date, reason: e.reason || '' });
        break;
      }
      case 'terminate': {
        // by grantId (one grant), certId (restricted stock) or holderId (every award that holder has).
        // e.reason: without_cause | good_reason | for_cause | resignation | other (default; old entries have none).
        const reason = terminationReasonOf(e.reason);
        const gs = e.grantId ? grants.filter(x => x.id === e.grantId) : e.holderId && !e.certId ? grants.filter(x => x.holderId === e.holderId && !x.terminatedOn) : [];
        for (const g of gs) leaveGrant(g, e);
        const cs = e.certId ? certs.filter(x => x.id === e.certId) : e.holderId && !e.grantId ? certs.filter(x => x.holderId === e.holderId) : [];
        // shares bought early stop vesting with the grant they came from
        for (const c of certs) if (gs.some((g) => g.id === c.earlyFrom)) cs.push(c);
        for (const c of cs) endRestriction(c, e.date, reason, rsaAwards);
        break;
      }
      case 'change_of_control':
        break; // applied through `cocs` wherever vesting is computed
      case 'safe':
        safes.push({ ...e, status: 'outstanding' });
        break;
      case 'safe_convert': {
        const s = safes.find(x => x.id === e.safeId);
        note(e, 'safe_unavailable', s && s.status === 'outstanding' ? 0 : 1);
        if (s) s.status = 'converted';
        break;
      }
      case 'safe_amend': {
        // e.g. an MFN holder adopting a later SAFE's better terms: the new terms apply from e.date.
        const s = safes.find(x => x.id === e.safeId && x.status === 'outstanding');
        note(e, 'safe_unavailable', s ? 0 : 1);
        if (s) { if (e.cap != null) s.cap = e.cap; if (e.discount != null) s.discount = e.discount; s.amendedOn = e.date; s.amendedFrom = e.fromSafeId || null; }
        break;
      }
    }
  }
  if (day) opts.onDay?.(day, certs, poolsWithLapses(pools, grants, day, cocs, known), classes);
  // limbo grants: a change of control in the pre-window vests their unvested units; once the window has
  // closed without one, what is still unvested is cancelled. Inside the window the units stay outstanding.
  for (const g of limbo) {
    const until = accelLimboUntil(g, asOf, cocs);
    g.pendingUntil = until || null;
    if (until) continue;
    const outst = g.shares - g.exercised - g.cancelled;
    const unvested = Math.max(0, outst - Math.max(0, vestedNet(g, asOf, cocs) - g.exercised));
    g.cancelled += unvested;
    const p = poolFor(pools, g); if (p) p.returned += unvested;
  }
  // offers that ran out unanswered
  for (const g of grants) if (offerStatus(g.offer, asOf) === 'expired') withdraw(g, pools);
  for (const a of rsaAwards) {
    if (a.offer) a.offerStatus = offerStatus(a.offer, asOf);
    if (a.offerStatus === 'expired' || a.offer?.status === 'declined') withdrawStock(a, certs, pools);
  }
  for (const g of grants) {
    if (g.offer) g.offerStatus = offerStatus(g.offer, asOf);
    g.vested = vestedNet(g, asOf, cocs);
    const ac = accelerationAmount(g, asOf, cocs);
    g.accelerated = ac.amount; // shares that vested early at the trigger (some would have vested by schedule since)
    g.accelReason = g.accelerated ? ac.reason : '';
    g.accelDate = g.accelerated ? ac.date : null;
    g.accelWindowEnd = g.acceleration === 'double' && cocs.length ? addMonths(cocs[0].date, g.doubleTriggerWindowMonths == null ? 12 : +g.doubleTriggerWindowMonths) : null;
    g.outstanding = g.shares - g.exercised - g.cancelled;
    g.exercisable = isAccepted(g, asOf) ? Math.max(0, Math.min(g.vested - g.exercised, g.outstanding)) : 0;
    if (g.conditions) g.undecided = Math.min(g.outstanding, undecidedUnits(g));
    // vested options left after a departure lapse when the exercise window closes, and return to the plan
    // after a split the vested figure is finer than the rounded balance, so never lapse more than is left
    const shut = Math.min(lapsedAt(g, asOf, cocs, pools), Math.max(0, g.outstanding));
    if (shut > 0) {
      g.windowLapsed = shut; g.lapsed = shut;
      g.outstanding -= shut; g.exercisable = Math.max(0, g.exercisable - shut);
      const p = pools.find(x => x.id === g.poolId); if (p && p.recycle !== false) p.returned += shut;
    }
    // a grant with an expiry date (warrants, or options with a shorter term) lapses after it
    if (g.expiresOn && g.expiresOn < asOf && (g.outstanding > 0 || g.windowLapsed)) {
      g.expired = true; g.lapsed = g.outstanding + (g.windowLapsed || 0);
      // options left by someone who had gone are a lapse after leaving, which a plan with recycle off keeps
      const p = poolFor(pools, g);
      if (p && !(p.recycle === false && g.terminatedOn && g.terminatedOn <= g.expiresOn)) p.returned += g.outstanding;
      g.outstanding = 0; g.exercisable = 0;
    }
  }
  for (const c of certs) if (c.restricted) {
    c.vested = restrictedVested(c, asOf, cocs); c.unvested = c.shares - c.vested;
    const rg = restrictedAsGrant(c.restricted), ac = accelerationAmount(rg, asOf, cocs);
    c.accelerated = ac.amount;
    c.accelReason = c.accelerated ? ac.reason : ''; c.accelDate = c.accelerated ? ac.date : null;
    c.pendingUntil = accelLimboUntil(rg, asOf, cocs) || null;
  }
  for (const p of pools) p.available = p.reservedTotal - p.granted + p.returned;
  // phantom units are kept apart, so that nothing that counts shares picks them up
  return { changesOfControl: cocs, certs: certs.filter(c => c.status === 'outstanding'), allCerts: certs,
    grants: grants.filter((g) => !isPhantom(g)), phantoms: grants.filter(isPhantom), rsaAwards, safes, pools,
    repurchases, forfeits, payouts, cashOuts, exercises, splits, adjustments, classes, asOf };
}

// ---------- Cap table ----------
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @returns {import('./types.js').CapTable}
 */
export function capTable(data, state) {
  const convert = conversionOf(data, state);
  const rows = {};
  const converted = {}; // holder -> class -> shares counted as the common they convert into
  const row = (id) => rows[id] || (rows[id] = { holderId: id, byClass: {}, options: 0, shares: 0, cash: 0 });
  for (const c of state.certs) {
    const r = row(c.holderId);
    r.byClass[c.classId] = (r.byClass[c.classId] || 0) + c.shares;
    r.shares += c.shares;
    const own = converted[c.holderId] || (converted[c.holderId] = {});
    own[c.classId] = (own[c.classId] || 0) + convert(c.classId, c.shares);
    r.cash = sumMoney([r.cash, multiplyMoney(c.shares, c.price || 0)]);
  }
  for (const s of state.safes) if (s.status === 'outstanding') row(s.holderId).cash = sumMoney([row(s.holderId).cash, s.amount]);
  for (const g of state.grants) if (g.outstanding > 0) row(g.holderId).options += g.outstanding;
  const poolAvailable = state.pools.reduce((a, p) => a + Math.max(0, p.available), 0);
  const outstanding = Object.values(rows).reduce((a, r) => a + r.shares, 0);
  const optionsOut = Object.values(rows).reduce((a, r) => a + r.options, 0);
  const classTotals = {};
  const convertedTotals = {};
  for (const c of state.certs) {
    classTotals[c.classId] = (classTotals[c.classId] || 0) + c.shares;
    convertedTotals[c.classId] = (convertedTotals[c.classId] || 0) + convert(c.classId, c.shares);
  }
  const sum = (parts) => Object.values(parts || {}).reduce((a, n) => a + n, 0);
  const convertedOutstanding = sum(convertedTotals);
  const fullyDiluted = convertedOutstanding + optionsOut + poolAvailable;
  const list = Object.values(rows).map(r => {
    const own = sum(converted[r.holderId]);
    const fd = own + r.options;
    return { ...r, fd, pctOutstanding: convertedOutstanding ? own / convertedOutstanding : 0,
      pctFD: fullyDiluted ? fd / fullyDiluted : 0 };
  }).sort((a, b) => b.fd - a.fd);
  return { rows: list, outstanding, optionsOut, poolAvailable, fullyDiluted, classTotals,
    converted, convertedTotals, convertedOutstanding };
}

/**
 * Preferred shares count as the common they convert into wherever ownership is worked out. The ratio is the one in
 * force on the state's date; each certificate is rounded down as a conversion of it would be.
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @returns {(classId: string, shares: number) => number}
 */
export function conversionOf(data, state) {
  const ratios = new Map(classesAt(data, state).filter((c) => c.kind === 'preferred')
    .map((c) => [c.id, +c.conversionRatio || 1]));
  return (classId, shares) => {
    const ratio = ratios.get(classId) || 1;
    return ratio === 1 ? shares : Math.floor(shares * ratio + 1e-9);
  };
}

// Whoever paid anything, judged on the price and amount recorded rather than on a total rounded to the cent.
const payingHolders = (state) => new Set([
  ...state.certs.filter(c => c.price > 0 && c.shares > 0),
  ...state.safes.filter(x => x.status === 'outstanding' && x.amount > 0),
].map(x => x.holderId));

// ---------- Financing round (pro forma) ----------
// Pre-money is "fully diluted": it includes the pool top-up and converting SAFEs.
// SAFE price = min(post-money cap / company capitalisation, round price × (1 - discount)), where
// company capitalisation leaves out this round's pool top-up (as the YC post-money SAFE defines it).
// SAFEs and convertible notes live in one list; a note (kind 'note') converts its
// principal plus simple interest accrued up to the conversion date.
/**
 * @param {import('./types.js').Safe | import('./types.js').SafeEntry} s
 * @param {import('./types.js').Day} onDate
 * @returns {number}
 */
export function convertibleAmount(s, onDate) {
  if (s.kind !== 'note' || !s.rate) return s.amount;
  const days = Math.max(0, (new Date(onDate) - new Date(s.date)) / 86400000);
  return s.amount * (1 + s.rate * days / 365);
}

/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {import('./types.js').RoundInput} input
 * @returns {import('./types.js').RoundModel}
 */
export function modelRound(data, state, { preMoney, investment, targetPoolPct, includeSafes = true, extraSafes = [], onDate,
  antiDilutionInPreMoney = true }) {
  const ct = capTable(data, state);
  const F = ct.fullyDiluted;
  const poolNow = ct.poolAvailable;
  const when = onDate || state.asOf;
  const safes = [...(includeSafes ? state.safes.filter(s => s.status === 'outstanding') : []), ...extraSafes]
    .map(s => ({ ...s, converting: convertibleAmount(s, when) }));
  // Protected classes get more common on conversion when the round is cheaper (antiDilution.js). By default those
  // shares sit in the pre-money, so the price and the shares are solved together.
  const protect = antiDilution({
    classes: classesAt(data, state), certs: state.certs,
    bases: { broad: ct.convertedOutstanding + ct.optionsOut, narrow: ct.convertedOutstanding },
  });
  const solve = (adjust, rounds) => {
    let poolAdd = 0, safeShares = safes.map(() => 0), price = preMoney / F, newShares = 0, extra = 0;
    for (let i = 0; i < rounds; i++) {
      const preFD = F + poolAdd + safeShares.reduce((a, b) => a + b, 0) + (antiDilutionInPreMoney ? extra : 0);
      price = preMoney / preFD;
      newShares = investment / price;
      extra = adjust && price > 0 ? adjust(price, investment).total : 0;
      const post = preFD + newShares + (antiDilutionInPreMoney ? 0 : extra);
      poolAdd = Math.max(0, targetPoolPct * post - poolNow);
      // Company capitalisation for a post-money cap (YC post-money SAFE): everything outstanding,
      // the existing unissued pool and the converting SAFEs and notes themselves, but NOT the pool
      // increase made for this round, so the SAFE holders are not diluted by the new money's top-up
      // and the founders are. It is read before this round's anti-dilution shares, which the round causes.
      const capBase = F + safeShares.reduce((a, b) => a + b, 0);
      safeShares = safes.map(s => {
        const capPrice = s.cap ? s.cap / capBase : Infinity;
        const discPrice = price * (1 - (s.discount || 0));
        return s.converting / Math.min(capPrice, discPrice);
      });
    }
    const settled = price > 1e-6 && Math.abs(
      preMoney / (F + poolAdd + safeShares.reduce((a, b) => a + b, 0) + (antiDilutionInPreMoney ? extra : 0)) - price,
    ) <= price * 1e-6;
    return { poolAdd, safeShares, price, newShares, settled };
  };
  let solved = solve(protect, protect ? 3000 : 500);
  // With a heavy ratchet and a low pre-money no price satisfies the terms: model without it and say so.
  const infeasible = !!protect
    && (!solved.settled || (antiDilutionInPreMoney && protect.worthAtNoPrice(investment) >= preMoney));
  if (infeasible) solved = solve(null, 500);
  const { price } = solved;
  const round = (x) => Math.round(x);
  const poolAdd = round(solved.poolAdd), newShares = round(solved.newShares);
  const safeShares = solved.safeShares.map(round);
  const adjustment = protect && !infeasible ? protect(price, investment) : null;
  const post = F + poolAdd + newShares + safeShares.reduce((a, b) => a + b, 0) + (adjustment ? adjustment.total : 0);
  return {
    price, preFD: F, poolAdd, newShares, post,
    postMoney: roundCents(price * post),
    safes: safes.map((s, i) => ({ safe: s, shares: safeShares[i], amount: roundCents(s.converting), price: s.converting / safeShares[i] })),
    ...(protect ? { antiDilution: {
      ...(adjustment || { rows: [], byHolder: {}, byClass: {}, total: 0 }), inPreMoney: antiDilutionInPreMoney, infeasible,
    } } : {}),
  };
}

// ---------- Pro-rata rights in a priced round ----------
// A SAFE holder with a pro-rata right may buy into the new round up to their share of the company
// just before the new money: (shares they hold + their SAFE conversion shares) divided by everything
// outstanding before the new investors (including converted SAFEs and the pool top-up). The right is
// taken out of the round, so the round size stays the same and the lead's allocation shrinks.
export function proRataRights(data, state, r) {
  const ct = capTable(data, state);
  const base = r.post - r.newShares;
  // Preferred classes can carry the right too (an investors' rights agreement), often only for
  // "major investors" holding at least a set number of shares of that class.
  const prefRights = classesAt(data, state).filter(c => c.kind === 'preferred' && c.proRata);
  const classLabels = (id) => {
    const row = ct.rows.find(x => x.holderId === id);
    return prefRights.filter(c => (row?.byClass?.[c.id] || 0) > 0 && (row.byClass[c.id] >= (+c.majorInvestorMin || 0))).map(c => c.name);
  };
  const ids = [...new Set([...r.safes.filter(s => s.safe.proRata && s.safe.holderId).map(s => s.safe.holderId), ...ct.rows.map(x => x.holderId).filter(id => classLabels(id).length)])];
  const rows = ids.map(id => {
    const conv = r.safes.filter(s => s.safe.holderId === id).reduce((a, s) => a + s.shares, 0);
    const owned = (ct.rows.find(x => x.holderId === id)?.fd || 0) + conv + (r.antiDilution?.byHolder[id] || 0);
    const p = base > 0 ? owned / base : 0;
    const maxShares = Math.floor(p * r.newShares);
    return { holderId: id, labels: [...r.safes.filter(s => s.safe.holderId === id && s.safe.proRata).map(s => s.safe.label), ...classLabels(id)], owned, pct: p, maxShares, maxAmount: multiplyMoney(maxShares, r.price) };
  });
  const totalShares = rows.reduce((a, x) => a + x.maxShares, 0);
  return {
    rows, totalShares, totalAmount: sumMoney(rows.map(x => x.maxAmount)),
    leadShares: r.newShares - totalShares, leadAmount: multiplyMoney(r.newShares - totalShares, r.price),
  };
}

// ---------- Investor rights: major investors and information rights ----------
// A preferred class can grant pro-rata and information rights, either to every holder or only to
// "major investors" holding at least majorInvestorMin shares of it (as in a standard investors'
// rights agreement).
export function majorInvestors(data, state) {
  const ct = capTable(data, state);
  const prefs = classesAt(data, state).filter(c => c.kind === 'preferred');
  return ct.rows.filter(r => prefs.some(c => (r.byClass[c.id] || 0) > 0)).map(r => {
    const held = prefs.filter(c => (r.byClass[c.id] || 0) > 0);
    const qualifies = held.filter(c => (c.proRata || c.infoRights) && r.byClass[c.id] >= (+c.majorInvestorMin || 0));
    const prefShares = held.reduce((a, c) => a + r.byClass[c.id], 0);
    return {
      holderId: r.holderId, classes: held.map(c => c.name), prefShares,
      asConverted: held.reduce((a, c) => a + ct.converted[r.holderId][c.id], 0), pctFD: r.fd / ct.fullyDiluted,
      major: qualifies.length > 0, proRata: qualifies.some(c => c.proRata), info: qualifies.some(c => c.infoRights),
      shortBy: qualifies.length ? 0 : Math.min(...held.filter(c => c.proRata || c.infoRights).map(c => (+c.majorInvestorMin || 0) - r.byClass[c.id]), Infinity),
    };
  }).sort((a, b) => b.asConverted - a.asConverted);
}

export const INFO_TERMS = { annualDays: 120, quarterlyDays: 45, budget: true };
// What information rights oblige the company to send, by calendar fiscal year: audited or annual
// financials within annualDays of year end, quarterly financials within quarterlyDays of each of the
// first three quarters, and next year's budget 30 days before the year ends. Starts with the first
// issue of a class carrying information rights; data.company.infoSent records what went out.
export function infoReports(data, asOf, { aheadMonths = 12 } = {}) {
  const ids = new Set(data.classes.filter(c => c.kind === 'preferred' && c.infoRights).map(c => c.id));
  const first = effectiveLedger(data).filter(t => t.type === 'issue' && ids.has(t.classId) && t.date <= asOf).map(t => t.date).sort()[0];
  if (!first) return [];
  const terms = { ...INFO_TERMS, ...(data.company.infoTerms || {}) };
  const sent = data.company.infoSent || {};
  const plus = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const horizon = addMonths(asOf, aheadMonths);
  const out = [];
  const push = (key, kind, title, periodEnd, due) => {
    if (periodEnd < first || due > horizon) return;
    const sentOn = sent[key] || null;
    out.push({ key, kind, title, periodEnd, due, sentOn, status: sentOn ? (sentOn > due ? 'sent late' : 'sent') : due < asOf ? 'overdue' : 'due' });
  };
  for (let y = +first.slice(0, 4); y <= +horizon.slice(0, 4); y++) {
    [['03-31', 1], ['06-30', 2], ['09-30', 3]].forEach(([md, q]) => push(`q-${y}-${q}`, 'quarterly', `Q${q} ${y} financial statements`, `${y}-${md}`, plus(`${y}-${md}`, +terms.quarterlyDays || 45)));
    if (terms.budget) push(`budget-${y + 1}`, 'budget', `${y + 1} budget`, `${y}-12-31`, `${y}-12-01`);
    push(`annual-${y}`, 'annual', `${y} annual financial statements`, `${y}-12-31`, plus(`${y}-12-31`, +terms.annualDays || 120));
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}

// ---------- SAFE scenario: one holder's ownership under round terms ----------
// Splits the post-round company into the chosen holder, other holders, option pool,
// SAFE/note holders and new investors, and repeats it across a range of pre-money values.
export function safeScenario(data, state, terms, holderId) {
  const ct = capTable(data, state);
  const split = (preMoney) => {
    const r = modelRound(data, state, { ...terms, preMoney });
    const holder = ct.rows.find(x => x.holderId === holderId);
    const holderSafe = r.safes.filter(s => s.safe.holderId === holderId).reduce((a, s) => a + s.shares, 0);
    const holderShares = (holder ? holder.fd : 0) + holderSafe + (r.antiDilution?.byHolder[holderId] || 0);
    const safeShares = r.safes.reduce((a, s) => a + s.shares, 0) - holderSafe;
    const pool = ct.poolAvailable + r.poolAdd;
    const others = r.post - holderShares - safeShares - pool - r.newShares;
    return {
      round: r, preMoney,
      parts: { holder: holderShares / r.post, others: others / r.post, pool: pool / r.post, safes: safeShares / r.post, investors: r.newShares / r.post },
      holderShares, holderValue: holderShares * r.price,
    };
  };
  const base = split(terms.preMoney);
  const before = ct.rows.find(x => x.holderId === holderId);
  const nowPct = before ? before.fd / ct.fullyDiluted : 0;
  const range = [0.5, 0.67, 0.83, 1, 1.17, 1.33, 1.5, 1.75, 2].map(m => split(terms.preMoney * m));
  return { ...base, nowPct, change: base.parts.holder - nowPct, range };
}

// Post-round shares by class: existing classes, the new preferred class, options and pool.
export function proFormaByClass(data, state, r, newClassName) {
  const ct = capTable(data, state);
  const rows = classesAt(data, state).map(c => ({ name: c.name, shares: (ct.convertedTotals[c.id] || 0) + (r.antiDilution?.byClass[c.id] || 0) }));
  rows.push({ name: newClassName + ' (new money)', shares: r.newShares });
  rows.push({ name: newClassName + ' (from SAFEs)', shares: r.safes.reduce((a, s) => a + s.shares, 0) });
  rows.push({ name: 'Options outstanding', shares: ct.optionsOut });
  rows.push({ name: 'Option pool available', shares: ct.poolAvailable + r.poolAdd });
  return rows.filter(x => x.shares > 0).map(x => ({ ...x, pct: x.shares / r.post }));
}

// ---------- Exit waterfall ----------
// Pays liquidation preferences by seniority, lets non-participating (or capped) preferred
// convert when common is worth more, and treats in-the-money options as exercised.
// Outstanding SAFEs and convertible notes are paid too, following the YC post-money SAFE's
// liquidity-event terms: each gets the greater of its cash-out amount (the purchase amount; a
// note's principal plus accrued interest) or what it would get as common at its cap. Cash-outs of
// SAFEs rank with the most junior preferred (the SAFE says "on par with preferred"); notes are debt
// and rank ahead of all stock. The conversion shares at a cap are amount × L / cap, where L, the
// liquidity capitalisation, is everything outstanding as converted, outstanding options and the
// converting SAFEs and notes themselves (not the unissued pool). An uncapped SAFE gets its cash-out.
const NOTE_SENIORITY = 1e9;
// Holder totals to the cent that add up to everything paid out, and each holder's parts to their total.
function roundPayouts(holders) {
  const size = (amount) => Math.max(0, amount);
  const totals = allocate(holders.reduce((a, h) => a + h.total, 0), holders.map(h => size(h.total)));
  holders.forEach((h, i) => {
    h.total = totals[i];
    const amounts = allocate(h.total, h.parts.map(p => size(p.amount)));
    h.parts.forEach((p, j) => { p.amount = amounts[j]; });
  });
}

/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {number} exitValue
 * @returns {import('./types.js').Waterfall}
 */
export function waterfall(data, state, exitValue) {
  const prefs = classesAt(data, state).filter(c => c.kind === 'preferred');
  const commonIds = classesAt(data, state).filter(c => c.kind === 'common').map(c => c.id);
  const sharesByClass = {};
  for (const c of state.certs) sharesByClass[c.classId] = (sharesByClass[c.classId] || 0) + c.shares;
  const commonShares = commonIds.reduce((a, id) => a + (sharesByClass[id] || 0), 0);
  let options = state.grants.filter(g => g.outstanding > 0);

  // Every security that can take a preference or convert: preferred classes, then SAFEs and notes.
  const instr = prefs.map(p => {
    const n = sharesByClass[p.id] || 0;
    return { id: p.id, seniority: p.seniority || 0, owed: n * p.issuePrice * (p.liqPref || 1), asConv: n * (p.conversionRatio || 1),
      participating: !!p.participating, capTotal: p.participationCap ? n * p.issuePrice * p.participationCap : Infinity, canConvert: !(p.participating && !p.participationCap) };
  });
  const convs = state.safes.filter(s => s.status === 'outstanding');
  if (convs.length) {
    const asConvAll = classesAt(data, state).reduce((a, c) => a + (sharesByClass[c.id] || 0) * (c.kind === 'preferred' ? (c.conversionRatio || 1) : 1), 0);
    const base = asConvAll + options.reduce((a, g) => a + g.outstanding, 0);
    const amounts = convs.map(s => convertibleAmount(s, state.asOf));
    const fraction = convs.reduce((a, s, i) => a + (s.cap ? amounts[i] / s.cap : 0), 0);
    const L = fraction < 1 ? base / (1 - fraction) : Infinity;
    const juniorPref = prefs.length ? Math.min(...prefs.map(p => p.seniority || 0)) : 0;
    convs.forEach((s, i) => instr.push({
      id: 'safe:' + s.id, safe: s, seniority: s.kind === 'note' ? NOTE_SENIORITY : juniorPref, owed: amounts[i],
      asConv: s.cap && isFinite(L) ? amounts[i] * L / s.cap : 0, participating: false, capTotal: Infinity, canConvert: !!s.cap && isFinite(L),
    }));
  }

  const evaluate = (convert, opts) => {
    const optShares = opts.reduce((a, g) => a + g.outstanding, 0);
    const optCash = opts.reduce((a, g) => a + g.outstanding * g.strike, 0);
    let rem = exitValue + optCash;
    const pay = {};
    const prefPaid = {};
    // seniority groups, highest first; pari passu within a group
    const groups = [...new Set(instr.map(p => p.seniority))].sort((a, b) => b - a);
    for (const g of groups) {
      const members = instr.filter(p => p.seniority === g && !convert[p.id]);
      const total = members.reduce((a, p) => a + p.owed, 0);
      const paid = Math.min(rem, total);
      members.forEach(p => { prefPaid[p.id] = total ? paid * p.owed / total : 0; pay[p.id] = prefPaid[p.id]; });
      rem -= paid;
    }
    // participants in the residual
    const parts = [{ id: '__common', shares: commonShares + optShares, cap: Infinity }];
    for (const p of instr) {
      if (convert[p.id]) parts.push({ id: p.id, shares: p.asConv, cap: Infinity });
      else if (p.participating) parts.push({ id: p.id, shares: p.asConv, cap: p.capTotal - (prefPaid[p.id] || 0) });
    }
    let active = parts.filter(x => x.shares > 0);
    for (let guard = 0; guard < 50 && rem > 1e-9 && active.length; guard++) {
      const totalShares = active.reduce((a, x) => a + x.shares, 0);
      const per = rem / totalShares;
      const capped = active.filter(x => x.shares * per > x.cap);
      if (!capped.length) {
        for (const x of active) pay[x.id] = (pay[x.id] || 0) + x.shares * per;
        rem = 0; break;
      }
      for (const x of capped) { pay[x.id] = (pay[x.id] || 0) + Math.max(0, x.cap); rem -= Math.max(0, x.cap); }
      active = active.filter(x => !capped.includes(x));
    }
    const commonPer = commonShares + optShares ? (pay.__common || 0) / (commonShares + optShares) : 0;
    return { pay, commonPer, optCash, unallocated: rem };
  };

  const solve = (opts) => {
    const convert = {};
    for (let it = 0; it < 30; it++) {
      let changed = false;
      for (const p of instr) {
        if (!p.canConvert) continue; // uncapped participating preferred and uncapped SAFEs never convert
        const cur = evaluate(convert, opts).pay[p.id] || 0;
        const flipped = evaluate({ ...convert, [p.id]: !convert[p.id] }, opts).pay[p.id] || 0;
        if (flipped > cur + 1e-6) { convert[p.id] = !convert[p.id]; changed = true; }
      }
      if (!changed) break;
    }
    return { convert, ...evaluate(convert, opts) };
  };

  let res = solve(options);
  for (let it = 0; it < 10; it++) {
    const inMoney = options.filter(g => g.strike < res.commonPer);
    if (inMoney.length === options.length) break;
    options = inMoney;
    res = solve(options);
  }

  // per holder
  const holders = {};
  const parts = new Map(); // by what was paid for: a class id, a SAFE, or common and options
  const add = (id, amt, kind, source) => {
    const h = holders[id] || (holders[id] = { holderId: id, total: 0, parts: [] });
    const part = { kind, amount: amt };
    h.total += amt; h.parts.push(part);
    if (!parts.has(source)) parts.set(source, []);
    parts.get(source).push(part);
  };
  const paidFor = (source) => sumMoney((parts.get(source) || []).map(p => p.amount));
  for (const c of state.certs) {
    const cls = classesAt(data, state).find(x => x.id === c.classId);
    if (cls.kind === 'common') add(c.holderId, c.shares * res.commonPer, cls.name, '__common');
    else {
      const clsShares = sharesByClass[cls.id] || 1;
      add(c.holderId, (res.pay[cls.id] || 0) * c.shares / clsShares, cls.name + (res.convert[cls.id] ? ' (converted)' : ' (preference)'), cls.id);
    }
  }
  const safePay = instr.filter(p => p.safe).map(p => ({ safe: p.safe, amount: res.pay[p.id] || 0, converted: !!res.convert[p.id], cashOut: p.owed, shares: p.asConv }));
  for (const x of safePay) add(x.safe.holderId, x.amount, (x.safe.label || (x.safe.kind === 'note' ? 'Note' : 'SAFE')) + (x.converted ? ' (converted)' : x.safe.kind === 'note' ? ' (repaid)' : ' (cash-out)'), 'safe:' + x.safe.id);
  for (const g of options) add(g.holderId, g.outstanding * (res.commonPer - g.strike), 'Options ' + g.label, '__common');
  roundPayouts(Object.values(holders));
  // by class and by SAFE are sums of what the holders get, so the two tables agree to the cent
  const classPay = prefs.map(p => ({ cls: p, amount: paidFor(p.id), converted: !!res.convert[p.id] }));
  for (const x of safePay) { x.amount = paidFor('safe:' + x.safe.id); x.cashOut = roundCents(x.cashOut); }
  // common and options together, counting what option holders pay to exercise
  const optionCash = options.reduce((a, g) => a + g.outstanding * g.strike, 0);
  const commonPay = sumMoney([paidFor('__common'), optionCash]);
  return { commonPer: res.commonPer, classPay, safePay, commonPay, holders: Object.values(holders).sort((a, b) => b.total - a.total), optionsInMoney: options.length, unallocated: res.unallocated };
}

// ---------- Common stock value estimate (probability-weighted scenarios) ----------
export function estimateFMV(data, state, { scenarios, discountRate, dlom }) {
  const totalP = scenarios.reduce((a, s) => a + s.probability, 0) || 1;
  const rows = scenarios.map(s => {
    const w = waterfall(data, state, s.exitValue);
    const pv = w.commonPer / Math.pow(1 + discountRate, s.years);
    return { ...s, commonPer: w.commonPer, pv, weighted: pv * s.probability / totalP };
  });
  const marketable = rows.reduce((a, r) => a + r.weighted, 0);
  return { rows, marketable, fmv: marketable * (1 - dlom) };
}

// ---------- Key dates (for the "as of" picker) ----------
const MILESTONE = { cash_out: 'Awards cashed out', performance: 'Performance result', offer: 'Award offer updated', approval: 'Grant approved', issue: 'Shares issued', pool: 'Plan reserve changed', grant: 'Options granted', safe: 'SAFE signed', safe_convert: 'SAFEs converted', exercise: 'Options exercised', transfer: 'Shares transferred', terminate: 'Service ended', settle: 'RSUs settled', forfeit: 'Award given up', repurchase: 'Shares repurchased', change_of_control: 'Change of control' };
export function milestoneDates(data) {
  const byDate = {};
  for (const t of effectiveLedger(data)) {
    const cls = t.type === 'issue' ? data.classes.find(c => c.id === t.classId) : null;
    const label = cls && cls.kind === 'preferred' ? cls.name + ' financing' : MILESTONE[t.type] || t.type;
    (byDate[t.date] = byDate[t.date] || new Set()).add(label);
  }
  return Object.keys(byDate).sort().reverse().map(date => ({ date, label: [...byDate[date]].join(', ') }));
}

// ---------- Data health checks ----------
// Things that are probably wrong in the records, so they can be fixed before reports go out.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @returns {import('./types.js').HealthIssue[]}
 */
export function healthChecks(data, state) {
  const issues = [];
  const issued = {};
  for (const c of state.certs) issued[c.classId] = (issued[c.classId] || 0) + c.shares;
  for (const cls of classesAt(data, state)) {
    const reserved = state.pools.filter(p => p.classId === cls.id).reduce((a, p) => a + Math.max(0, p.available) , 0);
    if ((issued[cls.id] || 0) + reserved > cls.authorized) issues.push({ level: 'error', text: `${cls.name}: issued shares plus unused plan reserve (${Math.round((issued[cls.id] || 0) + reserved).toLocaleString()}) exceed the ${cls.authorized.toLocaleString()} authorized.` });
  }
  for (const p of state.pools) if (p.available < 0) issues.push({ level: 'error', text: `${p.name} has granted ${Math.abs(p.available).toLocaleString()} more options than it reserves.` });
  for (const c of state.certs) if (!c.price && !c.netExercise && c.source !== 'transfer') issues.push({ level: 'warning', text: `Certificate ${c.label} has no price paid recorded.` });
  const inc = data.company.incorporated;
  for (const t of effectiveLedger(data)) if (inc && t.date < inc) issues.push({ level: 'warning', text: `A ledger entry (${t.type}) is dated ${t.date}, before incorporation on ${inc}.` });
  for (const g of state.grants) {
    const prefBefore = state.certs.filter(c => c.date <= g.date && classesAt(data, state).find(x => x.id === c.classId)?.kind === 'preferred');
    const priced = ['ISO', 'NSO', 'SAR'].includes(awardTypeOf(g)); // RSUs and warrants may have no price tied to a 409A
    if (g.strike <= 0 && awardTypeOf(g) !== 'RSU' && awardTypeOf(g) !== 'WARRANT') issues.push({ level: 'error', text: `Grant ${g.label} has no exercise price.` });
    if (priced && data.fmvs && data.fmvs.length) {
      const f = fmvAt(data, g.date, state.asOf);
      if (!f) issues.push({ level: 'warning', text: `Grant ${g.label} was made before any recorded 409A value.` });
      else if (!f.valid) issues.push({ level: 'warning', text: `Grant ${g.label} was made when the 409A value ${f.roundAfter ? 'was out of date after a priced round' : 'had expired'}.` });
      else if ((g.originalStrike ?? g.strike) < f.value) issues.push({ level: 'error', text: `Grant ${g.label} has an exercise price below the 409A value at grant (${f.value}); this risks tax penalties for the holder.` });
    }
    for (const change of g.strikeHistory || []) {
      const then = fmvAt(data, change.date);
      if (priced && then && change.to < then.value) issues.push({ level: 'error', text: `Grant ${g.label} was repriced below the 409A value on ${change.date} (${then.value}); this risks tax penalties for the holder.` });
    }
    if (prefBefore.length && (g.originalStrike ?? g.strike) > Math.max(...prefBefore.map(c => c.price))) issues.push({ level: 'warning', text: `Grant ${g.label} has an exercise price above the latest preferred price; check it.` });
  }
  for (const g of state.grants) if (g.lateExercised) issues.push({ level: 'warning', text: `Grant ${g.label}: ${g.lateExercised.toLocaleString()} units were exercised after the exercise window closed on ${g.windowClosesOn}; check the departure date or record an extension.` });
  issues.push(...awardChecks(state), ...paymentMismatches(effectiveLedger(data), state));
  const twoYearsAgo = addMonths(state.asOf, -24);
  for (const s of state.safes) if (s.status === 'outstanding' && s.kind === 'note' && s.maturity && s.maturity < state.asOf) issues.push({ level: 'warning', text: `${s.label} passed its maturity date (${s.maturity}) without converting; agree an extension or repayment.` });
  for (const s of state.safes) if (s.status === 'outstanding' && s.kind !== 'note' && s.date < twoYearsAgo) issues.push({ level: 'info', text: `${s.label} has been outstanding for more than two years.` });
  for (const s of data.stakeholders) if (!s.email) issues.push({ level: 'info', text: `${s.name} has no email address, so they can't be invited to view their holdings.` });
  return issues;
}

// ---------- Compliance & tax ----------
// 409A / fair market value records: data.fmvs = [{ id, date, value, source }].
// A value is treated as current for 12 months, unless a priced round closes after it.
// Records made by the valuation workbench carry a `type` ('independent' | 'board' | 'internal'). An independent appraisal
// stays current for 12 months from its report date; every other record (and older records with no type) from its date.
// A company approaching an IPO or sale can choose a shorter refresh interval (6, 3 or 1 month) for its own (board or
// internal) values. An independent appraisal always keeps its 12-month current period; the valuation alerts only
// recommend a refresh at the shorter interval for those.
export const REFRESH_INTERVALS = [12, 6, 3, 1];
export function valuationRefreshMonths(data) {
  const s = data && data.valuationSettings;
  return s && s.ipoApproaching && REFRESH_INTERVALS.includes(+s.refreshMonths) ? +s.refreshMonths : 12;
}
export const fmvExpiry = (f, data) => (f.type === 'independent' && f.reportDate ? addMonths(f.reportDate, 12) : addMonths(f.date, f.type === 'independent' ? 12 : valuationRefreshMonths(data)));
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').Day} date
 * @returns {(import('./types.js').Fmv & { expires: import('./types.js').Day, expired: boolean, roundAfter: import('./types.js').Day | null, valid: boolean }) | null}
 */
export function fmvAt(data, date, unitsAsOf = date) {
  const list = (data.fmvs || []).filter(f => f.date <= date).sort((a, b) => b.date.localeCompare(a.date));
  const f = list[0]; if (!f) return null;
  const expires = fmvExpiry(f, data);
  const pref = new Set(data.classes.filter(c => c.kind === 'preferred').map(c => c.id));
  const roundAfter = effectiveLedger(data).find(t => t.type === 'issue' && pref.has(t.classId) && t.date > f.date && t.date <= date);
  const value = f.value / splitFactor(data, f.date, unitsAsOf); // in the shares of unitsAsOf
  return { ...f, value, expires, expired: date > expires, roundAfter: roundAfter ? roundAfter.date : null, valid: date <= expires && !roundAfter };
}

// 409A history: each value with its change from the one before, the latest preferred price on that
// day and common's ratio to it (the "common discount" a valuation report shows), how long it stayed
// current and why it stopped, and the option grants priced while it was the value in force.
export function fmvHistory(data, asOf) {
  const list = [...(data.fmvs || [])].sort((a, b) => a.date.localeCompare(b.date));
  const pref = new Set(data.classes.filter(c => c.kind === 'preferred').map(c => c.id));
  const prefIssues = effectiveLedger(data).filter(t => t.type === 'issue' && pref.has(t.classId) && t.source !== 'SAFE conversion').sort((a, b) => a.date.localeCompare(b.date));
  const grants = effectiveLedger(data).filter(t => t.type === 'grant' && t.date <= asOf);
  return list.map((f, i) => {
    const prev = list[i - 1];
    const lastPref = [...prefIssues].reverse().find(t => t.date <= f.date);
    const prefPrice = lastPref ? (+lastPref.price || +data.classes.find(c => c.id === lastPref.classId)?.issuePrice || 0) / splitFactor(data, lastPref.date, f.date, lastPref.classId) : 0;
    const next = list[i + 1];
    const expires = fmvExpiry(f, data);
    const round = prefIssues.find(t => t.date > f.date);
    const stops = [next && { date: next.date, why: 'replaced by a newer value' }, round && { date: round.date, why: 'priced round closed' }, { date: expires, why: valuationRefreshMonths(data) === 12 || f.type === 'independent' ? '12 months passed' : `${valuationRefreshMonths(data)} month${valuationRefreshMonths(data) === 1 ? '' : 's'} passed` }]
      .filter(Boolean).sort((a, b) => a.date.localeCompare(b.date))[0];
    const priced = grants.filter(g => fmvAt(data, g.date)?.id === f.id);
    return {
      ...f, change: prev && prev.value ? f.value / prev.value - 1 : null, prefPrice, ratio: prefPrice ? f.value / prefPrice : null,
      until: stops.date, endedBy: stops.date <= asOf ? stops.why : null, current: f.date <= asOf && stops.date > asOf,
      grants: priced.length, grantShares: priced.reduce((a, g) => a + g.shares, 0),
      below: priced.filter(g => g.strike < fmvAt(data, g.date).value).length, staleGrants: priced.filter(g => !fmvAt(data, g.date).valid).length,
    };
  });
}

// Standard normal CDF to about 1e-15: erf from the series erf(z) = 2/sqrt(pi) * exp(-z^2) * sum 2^n z^(2n+1) / (2n+1)!!
// (all terms positive, so no cancellation), accurate for |z| below about 6.5.
export function normCdf(x) {
  if (x === Infinity) return 1; if (x === -Infinity) return 0;
  const z = Math.abs(x) / Math.SQRT2;
  if (z > 6.5) return x > 0 ? 1 : 0;
  let term = z, sum = z;
  for (let n = 1; n < 400; n++) { term *= 2 * z * z / (2 * n + 1); sum += term; if (term < sum * 1e-17) break; }
  const erf = 2 / Math.sqrt(Math.PI) * Math.exp(-z * z) * sum;
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}
export function blackScholesCall(S, K, T, r, sigma) {
  if (T <= 0 || sigma <= 0) return Math.max(0, S - K * Math.exp(-r * T));
  const d1 = (Math.log(S / K) + (r + sigma * sigma / 2) * T) / (sigma * Math.sqrt(T));
  const d2 = d1 - sigma * Math.sqrt(T);
  return S * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2);
}

// Stock-based compensation expense: each grant's fair value at grant (Black-Scholes with the
// "simplified" expected term = (vesting years + 10-year contract) / 2), recognised straight-line
// over the vesting months. On termination, expense stops and unvested expense is reversed.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {{ volatility?: number, riskFree?: number }} [assumptions]
 * @returns {import('./types.js').SbcExpense}
 */
export function sbcExpense(data, state, { volatility = 0.6, riskFree = 0.04 } = {}) {
  const byYear = {};
  const grants = expensedAwards(state).map(g => {
    const type = awardTypeOf(g);
    const rsa = type === 'RSA';
    // restricted stock is kept as made, so it is valued in the shares of its own day
    const f = fmvAt(data, g.date, rsa ? g.date : state.asOf);
    const row = { grantId: g.id, label: g.label, holderId: g.holderId, awardType: type, fmvMissing: !f };
    const why = unvalued(type, f);
    if (why) return { ...row, missing: why, fmvUsed: null, perOption: null, fairValue: null, recognised: 0, remaining: null };
    const K = +(g.originalStrike ?? g.strike) || 0; // expense is measured at grant
    const S = f ? f.value : K;
    const T = ((g.months || 48) / 12 + 10) / 2;
    // restricted stock is owned at once, so it is worth its value less what was paid for it
    const perOption = rsa ? Math.max(0, S - K) : blackScholesCall(S, K, T, riskFree, volatility);
    const missed = reversedUnits(g);
    const fair = perOption * g.shares;
    const stop = g.terminatedOn && g.terminatedOn <= state.asOf ? g.terminatedOn : state.asOf;
    let recognised = 0, shown = 0;
    const book = (year, amount) => {
      recognised += amount;
      const next = roundCents(recognised);
      byYear[year] = sumMoney([byYear[year] || 0, next - shown]);
      shown = next;
    };
    let units = g.shares;
    for (let m = 0; m < (g.months || 1); m++) {
      const monthStart = addMonths(g.vestStart || g.date, m);
      if (monthStart >= stop) break;
      // a result that was not met takes back its part of what was already booked
      while (missed.length && missed[0].date <= monthStart) {
        const gone = missed.shift();
        book(gone.date.slice(0, 4), -(recognised * gone.units) / units);
        units -= gone.units;
      }
      book(monthStart.slice(0, 4), (perOption * units) / (g.months || 1));
    }
    for (const gone of missed.filter((r) => r.date <= stop)) {
      book(gone.date.slice(0, 4), -(recognised * gone.units) / units);
      units -= gone.units;
    }
    const expected = perOption * units;
    if (g.terminatedOn && g.terminatedOn <= state.asOf) {
      const keep = expected * (vestedShares(g, g.terminatedOn) / units);
      const reversal = recognised - keep;
      if (reversal > 0) book(g.terminatedOn.slice(0, 4), -reversal);
    }
    return { ...row, missing: '', fmvUsed: S, perOption, fairValue: roundCents(units === g.shares ? fair : expected), recognised: shown, remaining: g.terminatedOn ? 0 : roundCents(roundCents(expected) - shown) };
  });
  return {
    grants, missing: grants.filter((g) => g.missing === 'no_value').length,
    byYear: Object.entries(byYear).sort().map(([year, amount]) => ({ year, amount })),
  };
}

/** When the units of an option first become exercisable: all on the first day when it may be exercised early. */
function firstExercisable(g, plan) {
  // leaving later does not take back that the units could be exercised from the start
  if (!earlyRule({ ...g, terminatedOn: null }, plan)) return vestingSchedule(g);
  return [{ date: g.offer?.acceptedAt?.slice(0, 10) || g.date, shares: g.shares }];
}

// ISO $100K rule: per person, ISOs first becoming exercisable in one calendar year are ISOs only
// up to $100,000 of value (shares × fair value at grant), taken in grant order; the rest is NSO.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @returns {import('./types.js').IsoSplitRow[]}
 */
export function isoSplit(data, state) {
  const used = {}; // holderId|year -> dollars used
  const out = [];
  const isos = state.grants.filter(g => awardTypeOf(g) === 'ISO' && !g.refused).sort((a, b) => a.date.localeCompare(b.date));
  for (const g of isos) {
    const f = fmvAt(data, g.date, state.asOf); const value = f ? f.value : g.strike;
    let iso = 0, nso = 0; const years = {};
    for (const r of firstExercisable(g, state.pools.find(p => p.id === g.poolId))) years[r.date.slice(0, 4)] = (years[r.date.slice(0, 4)] || 0) + r.shares;
    for (const [y, shares] of Object.entries(years)) {
      const key = g.holderId + '|' + y; const left = Math.max(0, 100000 - (used[key] || 0));
      const fit = value > 0 ? Math.min(shares, Math.floor(left / value)) : shares;
      iso += fit; nso += shares - fit; used[key] = (used[key] || 0) + fit * value;
    }
    out.push({ grantId: g.id, label: g.label, holderId: g.holderId, valuePerShare: value, isoShares: iso, nsoShares: nso });
  }
  return out;
}

/**
 * The value per share on the day of an exercise: the one recorded on it, which the exercise was worked out at, else the
 * 409A record. Where the two differ the note says so.
 * @param {import('./types.js').CompanyData} data
 * @param {{ date: string, fmv?: number | string }} entry
 * @returns {{ value: number | null, note: string }}
 */
export function valueOnExercise(data, entry) {
  const record = fmvAt(data, entry.date)?.value ?? null;
  const recorded = Number(entry.fmv) > 0 ? Number(entry.fmv) : null;
  if (recorded === null) return { value: record, note: '' };
  const differs = record !== null && Number(record) !== recorded;
  return { value: recorded, note: differs ? `The exercise used ${recorded}; the 409A record says ${record}.` : '' };
}

// Form 3921: one record per ISO exercise in a calendar year.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {number | string} year
 * @returns {import('./types.js').Form3921Row[]}
 */
export function form3921(data, year) {
  const grants = Object.fromEntries(effectiveLedger(data).filter(t => t.type === 'grant').map(t => [t.id, t]));
  const made = new Map(deriveState(data, '9999-12-31').exercises.map(x => [x.id, x]));
  return effectiveLedger(data).filter(t => t.type === 'exercise' && t.date.startsWith(String(year)) && grants[t.grantId] && awardTypeOf(grants[t.grantId]) === 'ISO')
    .map(t => { const g = grants[t.grantId]; const { value, note } = valueOnExercise(data, t); return { holderId: g.holderId, grantLabel: g.label, grantDate: g.date, exerciseDate: t.date, exercisePrice: made.get(t.id)?.strike ?? g.strike, fmvOnExercise: value,
      shares: made.get(t.id)?.issued ?? t.shares, ...(note ? { fmvNote: note } : {}) }; });
}

// QSBS (Section 1202) holding-period estimate for shares bought directly from the company.
// Shares issued after 2025-07-04: 50% excluded after 3 years, 75% after 4, 100% after 5, cap $15M;
// earlier shares: 100% after 5 years, cap $10M. The cap is the larger of that and 10× basis.
// Company-level tests (C-corp, gross assets, active business) are inputs, not derived.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {{ grossAssets?: number, cCorp?: boolean }} [facts]
 * @returns {import('./types.js').QsbsRow[]}
 */
export function qsbsStatus(data, state, { grossAssets = 0, cCorp = true } = {}) {
  const newRules = (d) => d > '2025-07-04';
  const assetLimit = (d) => newRules(d) ? 75000000 : 50000000;
  // shares that came by transfer were not bought from the company, nor is what they later convert into
  return state.certs.filter(c => !c.viaTransfer && !String(c.source || '').startsWith('transfer')).map(c => {
    const since = c.heldSince || c.date; // a balance or converted certificate keeps the day the shares were acquired
    const years = monthsBetween(since, state.asOf) / 12;
    const nr = newRules(since);
    const pctExcluded = nr ? (years >= 5 ? 1 : years >= 4 ? 0.75 : years >= 3 ? 0.5 : 0) : (years >= 5 ? 1 : 0);
    const basis = c.shares * (c.price || 0);
    const companyOk = cCorp && grossAssets <= assetLimit(since);
    return { certId: c.id, label: c.label, holderId: c.holderId, date: since, years, pctExcluded: companyOk ? pctExcluded : 0, cap: Math.max(nr ? 15000000 : 10000000, 10 * basis), fullDate: addMonths(since, 60), companyOk };
  });
}

// ---------- Stakeholder management ----------
// Which ledger entries name a stakeholder (as holder, buyer or SAFE holder).
export function stakeholderRefs(data, id) {
  // Voided entries still name their holder in the history, so they count; a merged record's entries have moved.
  const entries = mergedName(data, id) ? effectiveLedger(data) : [...new Set([...effectiveLedger(data), ...data.ledger])];
  // by id: a corrected entry appears both as stored and as it reads now
  return new Set(entries.filter(t => t.holderId === id || t.toHolderId === id).map(t => t.id ?? t)).size
    + (data.drafts || []).reduce((a, s) => a + s.rows.filter(r => r.holderId === id).length, 0)
    + (data.promised || []).filter(p => p.holderId === id).length;
}
// Invite / access status, shown next to each stakeholder.
export function accessStatus(data, state, s) {
  const holds = state.certs.some(c => c.holderId === s.id) || [...state.grants, ...state.phantoms].some(g => g.holderId === s.id && g.outstanding > 0) || state.safes.some(x => x.holderId === s.id && x.status === 'outstanding');
  if (!holds) return { code: 'none', label: 'No holdings yet' };
  if (!s.email) return { code: 'noemail', label: 'Needs an email to be invited' };
  if (s.invitedOn) return { code: 'invited', label: 'Invited ' + s.invitedOn };
  return { code: 'ready', label: 'Ready to invite' };
}
// Review queue: likely duplicates (same employee ID, same email, same name ignoring case and
// punctuation) and records missing what tax documents need.
export function stakeholderReview(data, state) {
  const items = [];
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const groups = (key, label) => {
    const m = {};
    for (const s of data.stakeholders) { const k = key(s); if (k) (m[k] = m[k] || []).push(s); }
    for (const list of Object.values(m)) if (list.length > 1) items.push({ kind: 'duplicate', reason: label, ids: list.map(s => s.id) });
  };
  groups(s => s.employeeId && norm(s.employeeId), 'Same employee ID');
  groups(s => s.email && s.email.trim().toLowerCase(), 'Same email');
  groups(s => norm(s.name), 'Same name');
  const seen = new Set();
  const dedup = items.filter(i => { const k = [...i.ids].sort().join('|'); if (seen.has(k)) return false; seen.add(k); return true; });
  const team = ['employee', 'international employee', 'executive', 'officer', 'ex-employee'];
  for (const s of data.stakeholders) {
    const exercised = state.grants.some(g => g.holderId === s.id && g.exercised > 0);
    if (exercised && !s.address) dedup.push({ kind: 'missing', reason: 'Exercised options but no mailing address (needed for Form 3921)', ids: [s.id] });
    if (team.includes((s.relationship || '').toLowerCase()) && state.grants.some(g => g.holderId === s.id) && !s.employeeId) dedup.push({ kind: 'missing', reason: 'Option holder without an employee ID', ids: [s.id] });
  }
  return dedup;
}
// Merge one stakeholder into another. Saved ledger entries are left as they were: a 'holder_merge' entry says the two
// records are one (effectiveLedger resolves it). Drafts and promises move to the kept record, blank details are filled
// from the merged one, and the merged record is removed.
export function mergeStakeholders(data, keepId, dropId, { by = '', date = todayLocal() } = {}) {
  if (keepId === dropId) return data;
  const keep = data.stakeholders.find(s => s.id === keepId), drop = data.stakeholders.find(s => s.id === dropId);
  if (!keep || !drop) return data;
  const swap = (v) => v === dropId ? keepId : v;
  const merged = { ...keep };
  for (const k of ['email', 'title', 'employeeId', 'costCenter', 'address', 'department', 'extra']) if (!merged[k] && drop[k]) merged[k] = drop[k];
  const record = { id: uid('tx'), recorded: new Date().toISOString(), by, type: 'holder_merge', date, fromId: dropId, toId: keepId, fromName: drop.name, note: `${drop.name} merged into ${keep.name}`,
    ...mergeNotes(data, keep, drop, merged) };
  return {
    ...data,
    stakeholders: data.stakeholders.filter(s => s.id !== dropId).map(s => s.id === keepId ? merged : s),
    ledger: [...data.ledger, record],
    drafts: (data.drafts || []).map(s => ({ ...s, rows: s.rows.map(r => ({ ...r, holderId: swap(r.holderId) })) })),
    ...(data.promised ? { promised: data.promised.map(p => ({ ...p, holderId: swap(p.holderId) })) } : {}),
  };
}

// Rule 701: compensatory equity sold in any 12 months must stay under the greatest of $1M,
// 15% of total assets, or 15% of the outstanding class; over $10M needs extra disclosure.
// Options count at their aggregate exercise price on the grant date.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {{ totalAssets?: number }} [facts]
 * @returns {import('./types.js').Rule701}
 */
export function rule701(data, state, { totalAssets = 0 } = {}) {
  const since = addMonths(state.asOf, -12);
  const grants = state.grants.filter(g => g.date > since && g.date <= state.asOf && !g.refused);
  const sold = sumMoney(grants.map(g => multiplyMoney(g.shares, g.originalStrike ?? g.strike)));
  const commonIds = classesAt(data, state).filter(c => c.kind === 'common').map(c => c.id);
  const commonOut = state.certs.filter(c => commonIds.includes(c.classId)).reduce((a, c) => a + c.shares, 0);
  const shares = grants.reduce((a, g) => a + g.shares, 0);
  const dollarLimit = Math.max(1000000, 0.15 * totalAssets);
  const shareLimit = Math.floor(0.15 * commonOut);
  return { since, sold, shares, grants: grants.length, dollarLimit, shareLimit, withinLimit: sold <= dollarLimit || shares <= shareLimit, disclosureNeeded: sold > 10000000 };
}

// Delaware franchise tax: the state bills by the authorized-shares method unless the company
// asks for the assumed-par-value method, which uses gross assets and is usually far lower.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {{ grossAssets?: number }} [facts]
 * @returns {import('./types.js').FranchiseTax}
 */
export function delawareFranchiseTax(data, state, { grossAssets = 0 } = {}) {
  const authorized = classesAt(data, state).reduce((a, c) => a + (+c.authorized || 0), 0);
  const issued = state.certs.reduce((a, c) => a + c.shares, 0);
  const byShares = Math.min(200000, authorized <= 5000 ? 175 : authorized <= 10000 ? 250 : 250 + Math.ceil((authorized - 10000) / 10000) * 85);
  let byPar = null, assumedPar = null, capital = null;
  if (issued > 0 && grossAssets > 0) {
    assumedPar = grossAssets / issued;
    capital = classesAt(data, state).reduce((a, c) => a + (+c.authorized || 0) * Math.max(assumedPar, +c.par || 0), 0);
    byPar = Math.min(200000, Math.max(400, Math.ceil(capital / 1000000) * 400));
  }
  return { authorized, issued, byShares, byPar, assumedPar, capital, due: byPar == null ? byShares : Math.min(byShares, byPar), reportFee: 50 };
}

// ---------- Deadlines calendar ----------
// Due dates worked out from the records (filings, tax forms, 409A renewals, note maturities,
// exercise windows, cliffs), plus the company's own tasks in data.tasks [{id,date,title,done}].
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {{ from?: import('./types.js').Day, months?: number, lookBackDays?: number }} [window]
 * @returns {import('./types.js').Deadline[]}
 */
export function deadlines(data, state, { from = state.asOf, months = 12, lookBackDays = 60 } = {}) {
  const out = [];
  const startStr = addDays(from, -lookBackDays), end = addMonths(from, months);
  const add = (date, title, detail, link, kind = 'filing', still = false) => { if ((still || date >= startStr) && date <= end) out.push({ date, title, detail, link, kind, overdue: date < from }); };
  const plusDays = addDays;
  const y0 = +from.slice(0, 4);
  for (const y of [y0, y0 + 1]) {
    if (/delaware/i.test(data.company.state || '') && !(data.company.filings || []).some(f => +f.year === y - 1) && +(data.company.incorporated || '0').slice(0, 4) < y) add(`${y}-03-01`, 'Delaware annual report and franchise tax', 'Due every March 1. The authorized-shares method can produce a large bill; the assumed-par-value method is usually far lower.', 'settings');
    const isoEx = form3921(data, y - 1);
    if (isoEx.length) {
      add(`${y}-01-31`, `Form 3921 statements to employees (${y - 1} exercises)`, `${isoEx.length} ISO exercise${isoEx.length === 1 ? '' : 's'} to report.`, 'documents', 'tax');
      add(`${y}-03-31`, `File Form 3921 with the IRS electronically (${y - 1})`, 'Paper filing is due February 28.', 'compliance', 'tax');
    }
  }
  const optionsInUse = state.grants.length || state.pools.some(p => p.reservedTotal);
  const f = fmvAt(data, from);
  if (optionsInUse) {
    if (!f) add(from, 'Get a 409A valuation', 'No value is on record; options should not be granted without one.', 'compliance', 'tax');
    else if (f.roundAfter) add(f.roundAfter, 'Refresh the 409A valuation', 'A priced round closed after the last value.', 'compliance', 'tax', true);
    else add(f.expires, 'Refresh the 409A valuation', `The ${f.date} value stops being current.`, 'compliance', 'tax', true);
  }
  for (const r of infoReports(data, from, { aheadMonths: months })) if (!r.sentOn) add(r.due, `Send ${r.title} to major investors`, 'Required by the information rights in your investors’ rights agreement.', 'rights', 'investor', r.due >= addMonths(from, -12));
  for (const s of state.safes.filter(x => x.status === 'outstanding' && x.kind === 'note' && x.maturity)) add(s.maturity, `${s.label} matures`, 'Convert, extend or repay the note.', 'safes', 'finance', true);
  const pref = new Set(classesAt(data, state).filter(c => c.kind === 'preferred').map(c => c.id));
  const firstSale = {};
  for (const t of effectiveLedger(data)) if ((t.type === 'safe') || (t.type === 'issue' && pref.has(t.classId) && t.source !== 'SAFE conversion')) { const k = t.type === 'safe' ? 'safe-' + t.id : 'round-' + t.classId; if (!firstSale[k] || t.date < firstSale[k].date) firstSale[k] = t; }
  for (const t of Object.values(firstSale)) add(plusDays(t.date, 15), 'File Form D with the SEC', `Due 15 days after the first sale on ${t.date}; state notice filings may also apply.`, 'ledger', 'filing');
  for (const g of [...state.grants, ...state.phantoms]) {
    if (g.windowClosesOn && g.exercisable > 0) add(g.windowClosesOn, `${g.label}: exercise window closes`, 'Vested options not exercised by this date lapse and return to the plan. ISO treatment is lost 3 months after service ends.', 'grant/' + g.id, 'people');
    if (!g.terminatedOn && g.cliffMonths) add(addMonths(g.vestStart, g.cliffMonths), `${g.label}: cliff`, 'The first block of options vests.', 'grant/' + g.id, 'people');
    if (g.acceleration === 'double' && g.outstanding > 0) {
      const coc = (state.changesOfControl || [])[0];
      if (g.pendingUntil) add(g.pendingUntil, `${g.label}: pre-sale protection period ends`, 'Unvested units are held until then in case a sale follows the without-cause or good-reason departure; after it they are cancelled.', 'grant/' + g.id, 'people', true);
      else if (coc && !g.terminatedOn && g.accelWindowEnd) add(g.accelWindowEnd, `${g.label}: double-trigger window ends`, `A without-cause or good-reason termination before this date accelerates ${g.accelPct == null ? 100 : g.accelPct}% of unvested units (sale on ${coc.date}).`, 'grant/' + g.id, 'people', true);
    }
    if (g.outstanding > 0 && (g.awardType !== 'PHANTOM' || g.expiresOn)) add(g.expiresOn || addMonths(g.date, 120), `${g.label}: ${g.awardType === 'WARRANT' ? 'warrant expires' : 'options expire'}`, g.expiresOn ? 'The expiry date set on the award.' : 'Ten years after grant.', 'grant/' + g.id, 'people');
  }
  for (const d of awardDates(state)) add(d.date, d.title, d.detail, d.link, 'people', true);
  for (const c of state.certs) if (c.restricted && c.restricted.acceleration === 'double' && c.unvested > 0) {
    const coc = (state.changesOfControl || [])[0], r = c.restricted;
    if (c.pendingUntil) add(c.pendingUntil, `${c.label}: pre-sale protection period ends`, 'The company cannot repurchase the unvested shares until then, in case a sale follows the departure.', 'ledger', 'people', true);
    else if (coc && !r.terminatedOn) add(addMonths(coc.date, r.doubleTriggerWindowMonths == null ? 12 : +r.doubleTriggerWindowMonths), `${c.label}: double-trigger window ends`, `A without-cause or good-reason termination before this date accelerates unvested restricted shares (sale on ${coc.date}).`, 'ledger', 'people', true);
  }
  for (const p of data.packets || []) {
    if (p.voided || p.election83b?.mailedOn || !p.date) continue;
    const ps = packetStatus(p, from);
    add(ps.due83b, '83(b) election deadline', 'Mail the election to the IRS within 30 days of the share purchase; there is no extension.', 'cofounder/' + p.id, 'tax', true);
  }
  for (const r of elections83b(data, state, from)) {
    if (r.packetId || !(r.status === 'due' || r.status === 'missed')) continue;
    add(r.due, `${r.label}: 83(b) election deadline`, `Mail the election to the IRS within 30 days of the ${r.date} share purchase; there is no extension.`, 'manage?tab=83b', 'tax', true);
  }
  const ent = entityProfile(data, from);
  if (ent.agent.renewsOn) add(ent.agent.renewsOn, 'Registered agent plan renews', `Renews automatically 28 days before the incorporation anniversary (${ent.anniversary}).`, 'entity', 'filing');
  for (const p of promisedEquity(data, from)) if (p.status === 'waiting' || p.status === 'ready') add(p.eligibleOn, `Equity in waiting: ${data.stakeholders.find(s => s.id === p.holderId)?.name || 'Unknown'}`, `The waiting period on ${p.shares.toLocaleString('en-US')} promised ${p.form === 'shares' ? 'shares' : 'options'} ends. Issue them or cancel the promise.`, 'waiting', 'people', true);
  for (const t of data.tasks || []) if (!t.done) add(t.date, t.title, 'Your task', 'deadlines', 'task');
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- Acceleration "what if" ----------
// accelerationPreview(data, state, { cocDate, acquirerAssumes, terminations: [{ holderId | grantId, date, reason }] })
// Replays the ledger with a hypothetical change of control and terminations and compares vesting with the
// same date without them. Rows cover every grant and restricted certificate that has unvested shares.
export function accelerationPreview(data, state, { cocDate, acquirerAssumes, terminations = [] } = {}) {
  const dates = [state.asOf, cocDate, ...terminations.map(t => t.date)].filter(Boolean);
  const asOf = dates.reduce((a, b) => (b > a ? b : a));
  const extra = [];
  if (cocDate) extra.push({ id: 'whatif_coc', type: 'change_of_control', date: cocDate, note: 'What-if', ...(acquirerAssumes != null ? { acquirerAssumes } : {}) });
  terminations.forEach((t, i) => extra.push({ id: 'whatif_t' + i, type: 'terminate', date: t.date, reason: t.reason, ...(t.grantId ? { grantId: t.grantId } : { holderId: t.holderId }) }));
  const before = deriveState(data, asOf), after = deriveState({ ...data, ledger: [...data.ledger, ...extra] }, asOf);
  const rows = [];
  for (const g of after.grants) {
    const b = before.grants.find(x => x.id === g.id);
    if (g.shares - (b ? b.vested : 0) <= 0 && !g.accelerated) continue;
    rows.push({ kind: 'grant', id: g.id, label: g.label, holderId: g.holderId, awardType: g.awardType, acceleration: g.acceleration || 'none', shares: g.shares, vestedBefore: b ? b.vested : 0, vestedAfter: g.vested, accelerated: g.accelerated, reason: g.accelReason, pendingUntil: g.pendingUntil || null, unvestedAfter: Math.max(0, g.outstanding - Math.max(0, g.vested - g.exercised)) });
  }
  for (const c of after.certs) {
    if (!c.restricted) continue;
    const b = before.certs.find(x => x.id === c.id);
    rows.push({ kind: 'cert', id: c.id, label: c.label, holderId: c.holderId, awardType: c.awardType || 'RSA', acceleration: c.restricted.acceleration || 'none', shares: c.shares, vestedBefore: b ? b.vested : c.vested, vestedAfter: c.vested, accelerated: c.accelerated, reason: c.accelReason, pendingUntil: c.pendingUntil || null, unvestedAfter: c.unvested });
  }
  return { asOf, rows, totalAccelerated: rows.reduce((a, r) => a + r.accelerated, 0) };
}

// ---------- Most-favoured-nation (MFN) SAFEs ----------
// An MFN SAFE may adopt the terms of a SAFE the company issues later if they are better for the
// investor. A later SAFE counts when its terms are at least as good on both cap (lower, or any cap
// versus none) and discount (higher), and better on one. The best one has the lowest cap, then
// the highest discount.
const capBetter = (a, b) => (a || Infinity) < (b || Infinity); // a cap of 0 means no cap
export function mfnUpgrades(data, state) {
  const out = [];
  const safes = state.safes.filter(s => s.kind !== 'note');
  for (const s of safes) {
    if (!s.mfn || s.status !== 'outstanding') continue;
    const later = safes.filter(o => o.id !== s.id && o.date > s.date && o.date <= state.asOf);
    const better = later.filter(o => !capBetter(s.cap, o.cap) && (o.discount || 0) >= (s.discount || 0) && (capBetter(o.cap, s.cap) || (o.discount || 0) > (s.discount || 0)));
    if (!better.length) continue;
    better.sort((a, b) => (a.cap || Infinity) - (b.cap || Infinity) || (b.discount || 0) - (a.discount || 0));
    const best = better[0];
    out.push({ safeId: s.id, label: s.label, holderId: s.holderId, current: { cap: s.cap || 0, discount: s.discount || 0 }, offer: { cap: best.cap || 0, discount: best.discount || 0 }, fromSafeId: best.id, fromLabel: best.label, fromDate: best.date, candidates: better.length });
  }
  return out;
}

// ---------- Voting power ----------
// One vote per common share; preferred votes as if converted (shares x conversion ratio).
// Classes marked voting === false carry no votes. Outstanding options and SAFEs carry none.
export function votingPower(data, state) {
  const cls = Object.fromEntries(classesAt(data, state).map(c => [c.id, c]));
  const byHolder = {}, byClass = {};
  let nonVoting = 0;
  for (const c of state.certs) {
    const k = cls[c.classId];
    if (!k || k.voting === false) { nonVoting += c.shares; continue; }
    const v = c.shares * (k.kind === 'preferred' ? (+k.conversionRatio || 1) : 1);
    byHolder[c.holderId] = (byHolder[c.holderId] || 0) + v;
    byClass[c.classId] = (byClass[c.classId] || 0) + v;
  }
  const total = Object.values(byHolder).reduce((a, b) => a + b, 0);
  const rows = Object.entries(byHolder).map(([holderId, votes]) => ({ holderId, votes, pct: total ? votes / total : 0 })).sort((a, b) => b.votes - a.votes);
  // The fewest holders who together control more than half of the votes.
  let run = 0, control = 0; for (const r of rows) { if (run * 2 > total) break; run += r.votes; control++; }
  const prefVotes = classesAt(data, state).filter(c => c.kind === 'preferred').reduce((a, c) => a + (byClass[c.id] || 0), 0);
  return { total, rows, byClass: Object.entries(byClass).map(([classId, votes]) => ({ classId, votes, pct: total ? votes / total : 0 })), nonVotingShares: nonVoting, controlGroupSize: total ? control : 0, preferredPct: total ? prefVotes / total : 0 };
}

// When the records were last touched: a ledger with no entries for a year is likely out of date.
export function lastActivity(data) {
  return effectiveLedger(data).reduce((m, t) => (t.date > m ? t.date : m), '');
}

// ---------- Add a co-founder:a document packet, signatures, issuance and the 83(b) clock ----------
// data.packets = [{id, type: 'hire_cofounder', holderId, shares, price, months, cliff, accel, prior, date,
// created, voided, docs: {rspa|consent|ciiaa|guide: {status: 'prepared'|'sent'|'signed', sentOn, signedOn}},
// txId (once shares are issued), election83b: {mailedOn, tracking}}].
export const PACKET_DOCS = [
  ['rspa', 'Stock purchase agreement', true],
  ['consent', 'Board consent approving the issuance', true],
  ['ciiaa', 'Invention and IP assignment', true],
  ['escrow', 'Joint escrow instructions', true],
  ['assign', 'Stock assignment separate from certificate', true],
  ['guide', '83(b) election guide', false],
];
export function packetStatus(p, asOf) {
  const signable = PACKET_DOCS.filter(d => d[2]);
  const docs = PACKET_DOCS.map(([key, name, needsSig]) => ({ key, name, needsSig, ...(p.docs?.[key] || { status: 'prepared' }) }));
  const signed = docs.filter(d => d.needsSig && d.status === 'signed').length;
  const sent = docs.filter(d => d.needsSig && d.status !== 'prepared').length;
  const status = p.voided ? 'voided' : p.txId ? 'issued' : signed === signable.length ? 'ready' : sent ? 'out for signature' : 'prepared';
  // The 83(b) election must reach the IRS within 30 days of the share transfer (the purchase date).
  const due = p.date ? (() => { const x = new Date(p.date + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 30); return x.toISOString().slice(0, 10); })() : null;
  const daysLeft = due ? Math.round((Date.parse(due) - Date.parse(asOf)) / 86400000) : null;
  const e = p.election83b || {};
  const election = p.voided ? 'n/a' : e.mailedOn ? (e.mailedOn <= due ? 'filed' : 'filed late') : daysLeft < 0 ? 'missed' : 'due';
  return { docs, signed, signable: signable.length, status, due83b: due, daysLeft, election, purchasePrice: multiplyMoney(+p.shares || 0, +p.price || 0) };
}
// The same shape the formation service's transaction summary list uses: name, type, voided,
// document count and one packet per document with its status.
export function transactionSummaries(data, nameOf = (id) => id) {
  return (data.packets || []).map(p => ({ id: p.id, name: `Add co-founder: ${nameOf(p.holderId)}`, type: p.type || 'hire_cofounder', voided: !!p.voided, document_count: PACKET_DOCS.length, packets: PACKET_DOCS.map(([k]) => ({ type: k, status: p.docs?.[k]?.status || 'prepared' })) }));
}

// ---------- SAFE fundraise pipeline ----------
// data.fundraise = {target, cap, discount (0-1), closeBy, offers: [{id, holderId, amount, cap, discount,
// status: 'draft'|'sent'|'signed'|'funded'|'withdrawn', created, sentOn, signedOn, fundedOn, txId}]}.
// A post-money SAFE converts into amount / post-money cap of the company, so that is each offer's stake.
export const OFFER_FLOW = ['draft', 'sent', 'signed', 'funded'];
export function fundraiseSummary(data) {
  const f = data.fundraise || {};
  const rows = (f.offers || []).map(o => {
    const cap = +o.cap || +f.cap || 0, discount = o.discount != null && o.discount !== '' ? +o.discount : +f.discount || 0;
    return { ...o, cap, discount, stake: cap ? o.amount / cap : null };
  });
  const live = rows.filter(r => r.status !== 'withdrawn');
  const sum = (xs) => xs.reduce((a, r) => a + (+r.amount || 0), 0);
  const raised = sum(live.filter(r => r.status === 'funded'));
  const committed = sum(live.filter(r => r.status === 'signed' || r.status === 'funded'));
  const offered = sum(live);
  const stakeOf = (xs) => xs.reduce((a, r) => a + (r.stake || 0), 0);
  const target = +f.target || 0;
  return {
    target, raised, committed, offered,
    pctOfTarget: target ? raised / target : null,
    remaining: target ? Math.max(0, target - committed) : null,
    stakeFunded: stakeOf(live.filter(r => r.status === 'funded')),
    stakeCommitted: stakeOf(live.filter(r => r.status === 'signed' || r.status === 'funded')),
    stakeIfAll: stakeOf(live),
    byStatus: Object.fromEntries([...OFFER_FLOW, 'withdrawn'].map(s => [s, { count: rows.filter(r => r.status === s).length, amount: sum(rows.filter(r => r.status === s)) }])),
    rows,
  };
}

// ---------- Company profile: registered agent and good standing ----------
// data.company.agent = {name, address, through}; data.company.filings = [{id, year, filedOn, amount}]
// where `year` is the calendar year an annual report covers (due March 1 of the next year).
const shiftDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export function nextAnniversary(inc, asOf) {
  if (!inc) return null;
  const md = inc.slice(5);
  let y = +asOf.slice(0, 4);
  if (`${y}-${md}` < asOf) y++;
  return `${y}-${md === '02-29' ? '02-28' : md}`;
}
export function annualReportsDue(data, asOf) {
  const inc = data.company.incorporated;
  if (!inc || !/delaware/i.test(data.company.state || '')) return [];
  const filed = new Set((data.company.filings || []).map(f => +f.year));
  const out = [];
  for (let y = +inc.slice(0, 4); `${y + 1}-03-01` <= asOf; y++) out.push({ year: y, due: `${y + 1}-03-01`, filed: filed.has(y) });
  return out;
}
export function entityProfile(data, asOf) {
  const c = data.company, a = c.agent || {};
  const anniversary = nextAnniversary(c.incorporated, asOf);
  let renewsOn = null;
  if (a.name && anniversary) {
    renewsOn = shiftDays(anniversary, -28);
    if (renewsOn < asOf) renewsOn = shiftDays(nextAnniversary(c.incorporated, shiftDays(anniversary, 1)), -28);
  }
  const status = !a.name ? 'missing' : a.through && a.through < asOf ? 'lapsed' : a.through && a.through <= shiftDays(asOf, 30) ? 'renewing soon' : 'active';
  const reports = annualReportsDue(data, asOf);
  const missing = reports.filter(r => !r.filed);
  const checks = [
    { label: 'Registered agent appointed and paid up', ok: status === 'active' || status === 'renewing soon', required: true, detail: status === 'missing' ? 'Every corporation needs a registered agent in its state of incorporation to receive legal and government notices.' : status === 'lapsed' ? `The plan ended on ${a.through}. Renew it or appoint a new agent.` : `Active${a.through ? ' through ' + a.through : ''}.` },
    { label: 'Annual reports and franchise tax filed', ok: !missing.length, required: true, detail: !reports.length ? 'Nothing due yet.' : missing.length ? `Missing: ${missing.map(r => `${r.year} report (due ${r.due})`).join(', ')}. Late filings add a $200 penalty plus 1.5% interest a month on unpaid tax.` : `All ${reports.length} filed.` },
    { label: 'Federal tax ID (EIN) on file', ok: !!c.ein, required: false, detail: c.ein ? 'On file.' : 'Needed for payroll, bank accounts and tax forms.' },
    { label: 'Company address on file', ok: !!c.address, required: false, detail: c.address ? 'On file.' : 'Used on certificates, notices and tax forms.' },
    { label: 'Company representative named', ok: !!c.representative, required: false, detail: c.representative ? 'Named.' : 'The person who receives notices forwarded by the registered agent.' },
  ];
  return { anniversary, agent: { ...a, status, renewsOn }, reports, checks, goodStanding: checks.filter(x => x.required).every(x => x.ok) };
}

// ---------- Dashboard: tasks and recommendations ----------
// Tasks are things to do now, worked out from the company's own records; recommendations are
// suggestions that fit its situation. Each has a link to the page that deals with it.
export function nextSteps(data, state, { twoStepOn = true } = {}) {
  const tasks = [], recs = [];
  const ct = capTable(data, state);
  const errors = healthChecks(data, state).filter(i => i.level === 'error');
  if (errors.length) tasks.push({ id: 'health', title: `Fix ${errors.length} data problem${errors.length === 1 ? '' : 's'}`, text: errors[0].text, link: 'captable', action: 'Review data health' });
  for (const s of (data.drafts || []).filter(x => x.status !== 'issued')) tasks.push({ id: 'draft-' + s.id, title: `Finish draft set "${s.name}"`, text: s.status === 'approved' ? 'Approved and ready to issue to the ledger.' : `${s.rows.length} row${s.rows.length === 1 ? '' : 's'} waiting for approval.`, link: 'draft/' + s.id, action: 'Open draft' });
  for (const p of promisedEquity(data, state.asOf).filter(x => x.status === 'ready')) tasks.push({ id: 'waiting-' + p.id, title: `Issue equity to ${data.stakeholders.find(s => s.id === p.holderId)?.name || 'Unknown'}`, text: `Their waiting period ended on ${p.eligibleOn}. ${p.shares.toLocaleString('en-US')} ${p.form === 'shares' ? 'shares' : 'options'} are promised and not yet issued.`, link: 'waiting', action: 'Review' });
  const reserved = state.pools.reduce((a, p) => a + p.reservedTotal, 0);
  if (!reserved) tasks.push({ id: 'plan', title: 'Get ready to hire your first employee', text: 'Set aside an option plan reserve so you can grant options to new hires.', link: 'settings', action: 'Set up a plan' });
  const noEmail = data.stakeholders.filter(s => !s.email).length;
  if (noEmail) tasks.push({ id: 'emails', title: 'Add stakeholder contact emails', text: `${noEmail} stakeholder${noEmail === 1 ? ' has' : 's have'} no email, so they can't be reached about their holdings.`, link: 'stakeholders', action: 'Add emails' });
  if (!twoStepOn) tasks.push({ id: '2fa', title: 'Turn on two-step sign-in', text: 'Protect the ownership records with a code from an authenticator app.', link: 'security', action: 'Turn on' });

  const openConv = state.safes.filter(s => s.status === 'outstanding');
  const hasPreferred = state.certs.some(c => classesAt(data, state).find(k => k.id === c.classId)?.kind === 'preferred');
  if (openConv.length) recs.push({ id: 'safemodel', title: 'See how your SAFEs and notes will convert', text: `${openConv.length} outstanding. Model the next priced round to see the dilution before you negotiate.`, link: 'safemodel', action: 'Model SAFEs' });
  else if (!hasPreferred) recs.push({ id: 'raise', title: 'Raising your first money?', text: 'Model a SAFE or a priced round to see what investors would own.', link: 'safemodel', action: 'Model a raise' });
  const optionsInUse = state.grants.length || reserved;
  const f = fmvAt(data, state.asOf);
  if (optionsInUse && !(f && f.valid)) recs.push({ id: '409a', title: 'Issuing options? Get a current 409A value', text: f ? (f.roundAfter ? 'A priced round closed after your last 409A value.' : 'Your last 409A value is more than 12 months old.') : 'No 409A value is on record yet.', link: 'compliance', action: 'Record a value' });
  const direct = state.certs.filter(c => !String(c.source || '').startsWith('transfer'));
  if (direct.length) recs.push({ id: 'qsbs', title: 'You may be eligible for the QSBS tax break', text: 'Shares bought directly from the company can exclude gains after a holding period. Check where each certificate stands.', link: 'compliance', action: 'Check holding periods' });
  const last = lastActivity(data);
  if (last && addMonths(last, 12) < state.asOf) recs.push({ id: 'stale', title: 'Your records may be out of date', text: `Nothing has been recorded since ${last}. Check that every issuance, grant, exercise and transfer since then is in the ledger.`, link: 'ledger', action: 'Review the ledger' });
  for (const u of mfnUpgrades(data, state)) recs.push({ id: 'mfn-' + u.safeId, title: `${u.label} can adopt better terms`, text: `It has a most-favoured-nation clause and ${u.fromLabel} (${u.fromDate}) was issued on better terms.`, link: 'safes', action: 'Review MFN terms' });
  if (reserved && ct.fullyDiluted && ct.poolAvailable / ct.fullyDiluted < 0.05) recs.push({ id: 'pool', title: 'Your option pool is running low', text: `Only ${(100 * ct.poolAvailable / ct.fullyDiluted).toFixed(1)}% of fully diluted shares are left to grant. Plan a top-up in the next round.`, link: 'round', action: 'Model a top-up' });
  if (isoSplit(data, state).some(r => r.nsoShares > 0)) recs.push({ id: 'iso', title: 'Some options exceed the ISO $100K limit', text: 'Part of those grants will be taxed as non-qualified options.', link: 'compliance', action: 'View the split' });
  return { tasks, recommendations: recs, snapshot: { fullyDiluted: ct.fullyDiluted, stakeholders: data.stakeholders.length } };
}

// ---------- Draft sets (issue equity) ----------
// Issuances are prepared as a named draft set of rows, checked as a batch, approved, and only
// then written to the ledger together. Drafts never change the cap table until issued.
// set = { id, name, kind: 'shares'|'options', status: 'draft'|'approved'|'issued', date, rows: [...] }
// shares row: { holderId, classId, shares, price }; options row: { holderId, poolId, shares, strike, vestStart, months, cliffMonths, every, optionType }
export function checkDraftSet(data, set) {
  const issues = [];
  const st = deriveState(data, '9999-12-31');
  if (!set.rows.length) issues.push('Add at least one row.');
  set.rows.forEach((r, i) => {
    const n = `Row ${i + 1}`;
    if (!data.stakeholders.some(s => s.id === r.holderId)) issues.push(`${n}: choose a stakeholder.`);
    if (!(r.shares > 0)) issues.push(`${n}: quantity must be more than zero.`);
    if (set.kind === 'shares') {
      if (!data.classes.some(c => c.id === r.classId)) issues.push(`${n}: choose a share class.`);
      if (!(r.price > 0)) issues.push(`${n}: enter the price paid per share.`);
    } else {
      if (!data.pools.some(p => p.id === r.poolId)) issues.push(`${n}: choose an equity plan.`);
      if (!(r.strike > 0)) issues.push(`${n}: enter an exercise price.`);
      if (!(r.months > 0)) issues.push(`${n}: enter the vesting length in months.`);
      if ((r.cliffMonths || 0) > (r.months || 0)) issues.push(`${n}: the cliff can't be longer than the vesting.`);
    }
  });
  if (set.kind === 'shares') {
    for (const cls of st.classes) {
      const want = set.rows.filter(r => r.classId === cls.id).reduce((a, r) => a + (r.shares || 0), 0);
      if (!want) continue;
      const issued = st.certs.filter(c => c.classId === cls.id).reduce((a, c) => a + c.shares, 0);
      const reserved = unusedReserve(st, cls.id);
      const left = cls.authorized - issued - reserved;
      if (want > left) issues.push(`${cls.name}: this set issues ${want.toLocaleString()} but only ${Math.max(0, left).toLocaleString()} are authorized and unreserved.`);
    }
  } else {
    for (const p of st.pools) {
      const want = set.rows.filter(r => r.poolId === p.id).reduce((a, r) => a + (r.shares || 0), 0);
      if (want > p.available) issues.push(`${p.name}: this set grants ${want.toLocaleString()} but only ${Math.max(0, p.available).toLocaleString()} are available.`);
    }
  }
  return issues;
}

// ---------- Equity in waiting ----------
// Equity a company has agreed to give someone who has not finished a waiting period yet, such as an advisor in the first
// three months. It is a promise and not a security: nothing here reaches the ledger, the cap table or the option pool
// until it is issued through a draft set.
// data.promised = [{ id, holderId, form: 'options'|'shares', shares, agreedOn, waitMonths, poolId | classId,
//   months, cliffMonths, every, agreement, note, acceleration?, accelPct?, importedFrom?, draftId?, cancelledOn?, cancelReason? }]
// status: waiting (inside the period) | ready (period over) | drafting (in an open draft set) | issued | cancelled.
// It is worked out from the draft set, so deleting the draft or its row puts the promise back.
export function promisedEquity(data, asOf = todayLocal()) {
  return (data.promised || []).map(p => {
    const eligibleOn = addMonths(p.agreedOn, p.waitMonths || 0);
    const set = p.draftId && (data.drafts || []).find(s => s.id === p.draftId && s.rows.some(r => r.promiseId === p.id));
    const status = set?.status === 'issued' ? 'issued' : p.cancelledOn ? 'cancelled' : set ? 'drafting' : eligibleOn <= asOf ? 'ready' : 'waiting';
    return { ...p, eligibleOn, status, daysLeft: Math.max(0, Math.round((Date.parse(eligibleOn) - Date.parse(asOf)) / 86400000)), issuedOn: status === 'issued' ? set.issuedOn : '' };
  });
}
export const isOpenPromise = (p) => ['waiting', 'ready', 'drafting'].includes(p.status);
// Totals for open promises, and plans that could not cover them all.
export function promisedSummary(data, state) {
  const open = promisedEquity(data, state.asOf).filter(isOpenPromise);
  const sum = (l) => l.reduce((a, p) => a + p.shares, 0), short = [];
  for (const pool of state.pools) { const want = sum(open.filter(p => p.form !== 'shares' && p.poolId === pool.id)); if (want > pool.available) short.push({ poolId: pool.id, name: pool.name, want, available: Math.max(0, pool.available) }); }
  return { open, total: sum(open), ready: open.filter(p => p.status === 'ready').length, short };
}
export function checkPromise(data, p) {
  if (!data.stakeholders.some(s => s.id === p.holderId)) return 'Choose a stakeholder.';
  if (!Number.isInteger(p.shares) || p.shares < 1) return 'Enter a whole number of shares or options.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.agreedOn || '')) return 'Enter the date of the agreement.';
  if (!Number.isInteger(p.waitMonths) || p.waitMonths < 0) return 'Enter the waiting period in whole months.';
  if (!Number.isInteger(p.months) || p.months < 0 || (p.form !== 'shares' && !p.months)) return 'Enter the vesting length in months.';
  if (!Number.isInteger(p.cliffMonths) || p.cliffMonths < 0 || p.cliffMonths > p.months) return "The cliff can't be longer than the vesting.";
  if (p.form === 'shares' ? !data.classes.some(c => c.id === p.classId) : !data.pools.some(x => x.id === p.poolId)) return p.form === 'shares' ? 'Choose a share class.' : 'Choose an equity plan. Set one up under Settings first if there is none.';
  return '';
}
// The draft set that issues one promise. Vesting counts from the agreement, so time already served is not lost. `price` is
// the exercise price of options or the price paid per share.
export function promiseDraft(data, p, { id, price, at = new Date().toISOString() }) {
  const vest = { vestStart: p.agreedOn, months: p.months, cliffMonths: p.cliffMonths || 0, every: p.every || 1, ...(p.acceleration ? { acceleration: p.acceleration, accelPct: p.accelPct } : {}) };
  const row = { holderId: p.holderId, shares: p.shares, promiseId: p.id, ...(p.form === 'shares'
    ? { classId: p.classId, price, ...(p.months ? { restricted: vest } : {}) }
    : { poolId: p.poolId, strike: price, optionType: 'NSO', ...vest }) };
  return { id, name: `Equity for ${data.stakeholders.find(s => s.id === p.holderId)?.name || 'Unknown'}`, kind: p.form === 'shares' ? 'shares' : 'options', status: 'draft', rows: [row], created: at, updated: at };
}

export function draftSetEntries(data, set, date) {
  let n = data.ledger.filter(t => t.type === 'grant').length;
  return set.rows.map(r => set.kind === 'shares'
    ? { type: 'issue', date, holderId: r.holderId, classId: r.classId, shares: r.shares, price: r.price, ...(r.restricted ? { restricted: r.restricted } : {}), draftSet: set.id, note: set.name }
    : { type: 'grant', date, label: 'ES-' + (++n), holderId: r.holderId, poolId: r.poolId, optionType: r.optionType || 'ISO', shares: r.shares, strike: r.strike, vestStart: r.vestStart || date, months: r.months, cliffMonths: r.cliffMonths || 0, every: r.every || 1, draftSet: set.id, note: set.name });
}

// Fully diluted ownership before and after the set, per stakeholder it touches.
export function draftImpact(data, set, asOf) {
  const before = capTable(data, deriveState(data, asOf));
  const withSet = { ...data, ledger: [...data.ledger, ...draftSetEntries(data, set, asOf).map((e, i) => ({ id: 'draft_' + i, ...e }))] };
  const after = capTable(withSet, deriveState(withSet, asOf));
  const ids = [...new Set(set.rows.map(r => r.holderId))];
  return {
    fdBefore: before.fullyDiluted, fdAfter: after.fullyDiluted,
    holders: ids.map(id => ({ holderId: id, before: before.rows.find(r => r.holderId === id)?.pctFD || 0, after: after.rows.find(r => r.holderId === id)?.pctFD || 0 })),
  };
}

// ---------- Employee equity roll-up ----------
// One row per person whose relationship makes them part of the team, with what they hold,
// how much has vested, when vesting ends, what vests in the next twelve months, and
// per-calendar-year vesting (last year, this year, next year). Shares held outright count
// as vested; options vest on their schedule and stop at termination.
export const TEAM_RELATIONSHIPS = ['founder', 'employee', 'international employee', 'executive', 'officer', 'ex-employee'];
export function employeeEquity(data, state) {
  const asOf = state.asOf;
  const year = +asOf.slice(0, 4);
  const yearEnd = (y) => `${y}-12-31`;
  const vestedAt = (g, date) => vestedShares(g, date);
  return data.stakeholders
    .filter(s => TEAM_RELATIONSHIPS.includes((s.relationship || '').toLowerCase()))
    .map(s => {
      const certs = state.certs.filter(c => c.holderId === s.id);
      const grants = state.grants.filter(g => g.holderId === s.id);
      const shares = certs.reduce((a, c) => a + c.shares, 0);
      let optOut = 0, optVested = 0, ntm = 0, lastYear = 0, thisYear = 0, nextYear = 0, finalDate = '';
      for (const g of grants) {
        const outstanding = g.outstanding;
        optOut += outstanding;
        optVested += g.exercisable;
        ntm += vestedAt(g, addMonths(asOf, 12)) - vestedAt(g, asOf);
        lastYear += vestedAt(g, yearEnd(year - 1)) - vestedAt(g, yearEnd(year - 2));
        thisYear += vestedAt(g, yearEnd(year)) - vestedAt(g, yearEnd(year - 1));
        nextYear += vestedAt(g, yearEnd(year + 1)) - vestedAt(g, yearEnd(year));
        const end = g.terminatedOn ? null : addMonths(g.vestStart, g.months || 0);
        if (end && end > finalDate) finalDate = end;
      }
      const types = [...new Set(certs.map(c => classesAt(data, state).find(k => k.id === c.classId)?.name || 'Shares'))];
      if (grants.length) types.push('Options');
      return {
        holderId: s.id, name: s.name, email: s.email || '', relationship: s.relationship, title: s.title || '', employeeId: s.employeeId || '',
        securityTypes: types.join(', '),
        outstanding: shares + optOut, vested: shares + optVested, unvested: optOut - optVested,
        finalVestingDate: finalDate, ntm, lastYear, thisYear, nextYear,
      };
    });
}

// ---------- Company setup (guided onboarding) ----------
// Reads the key facts out of pasted certificate-of-incorporation text: the company name, the
// state, and each class of stock with its authorized count and par value.
export function parseCharter(text) {
  const t = normalizeOcrText(text).replace(/\s+/g, ' ');
  const out = { name: '', state: '', classes: [], par: null };
  const nm = t.match(/name of (?:this|the) corporation is:?\s*["“]?([A-Z0-9][^".”]*?(?:,? Inc|,? Corp(?:oration)?|,? Co|,? Ltd|,? LLC|,? PBC)\.?)["”]?(?=[\s.,;]|$)/i) || t.match(/name of (?:this|the) corporation is:?\s*["“]?([^".”]{2,80})["”]?\./i);
  if (nm) out.name = nm[1].trim();
  const st = t.match(/(?:laws of the|General Corporation Law of the|Business Corporation Act of the) State of ([A-Z][a-z]+(?: [A-Z][a-z]+)?)/) || t.match(/State of (Delaware|Nevada|Wyoming|California|New York|Texas|Florida|Washington|Massachusetts)/);
  if (st) out.state = st[1];
  const num = (s) => +String(s).replace(/,/g, '');
  const parMatch = t.match(/par value (?:of )?\$?\s*([0-9]*\.?[0-9]+)/i) || t.match(/\$\s*([0-9]*\.[0-9]+) par value/i);
  if (parMatch) out.par = +parMatch[1];
  const re = /([0-9][0-9,]{2,}) shares (?:shall be |are |of which shall be )?(?:designated (?:as )?)?(?:of )?["“]?((?:Series [A-Z0-9-]+ )?(?:Class [A-Z] )?(?:Common|Preferred) Stock)["”]?/gi;
  const seen = new Set();
  for (const m of t.matchAll(re)) {
    const name = m[2].replace(/\s+Stock$/i, '').replace(/\b\w/g, c => c.toUpperCase()).trim();
    if (seen.has(name.toLowerCase())) continue; seen.add(name.toLowerCase());
    const after = t.slice(m.index, m.index + 200).match(/par value (?:of )?\$?\s*([0-9]*\.?[0-9]+)/i);
    out.classes.push({ name, kind: /preferred/i.test(name) ? 'preferred' : 'common', authorized: num(m[1]), par: after ? +after[1] : out.par });
  }
  const total = t.match(/total number of shares[^.]*?is ([0-9][0-9,]+)/i);
  out.totalAuthorized = total ? num(total[1]) : out.classes.reduce((a, c) => a + c.authorized, 0);
  return out;
}

// Where each onboarding step stands, and what the review step should flag.
export const SETUP_STEPS = [['company', 'Company details'], ['admin', 'Account administrator'], ['signatories', 'Signatories'], ['classes', 'Share classes'], ['shareholders', 'Shareholders'], ['safes', 'SAFEs (optional)'], ['review', 'Review']];
export function setupProgress(data) {
  const st = deriveState(data, '9999-12-31'); const c = data.company || {};
  const issued = (id) => st.certs.filter(x => x.classId === id).reduce((a, x) => a + x.shares, 0);
  const done = {
    company: !!(c.name && c.incorporated && (c.state || c.country)),
    admin: !!(c.admin && c.admin.name && c.admin.email),
    signatories: (c.signatories || []).length > 0,
    classes: data.classes.length > 0 && st.classes.every(k => k.authorized > 0),
    shareholders: st.certs.length > 0,
    safes: true,
    review: !!data.setupDone,
  };
  const problems = [];
  if (!done.company) problems.push({ step: 'company', text: 'Company name, jurisdiction and incorporation date are needed.' });
  if (!done.admin) problems.push({ step: 'admin', text: 'Name an account administrator with an email.' });
  if (!done.signatories) problems.push({ step: 'signatories', text: 'Add at least one officer who signs certificates and consents.' });
  for (const k of st.classes) if (issued(k.id) > k.authorized) problems.push({ step: 'classes', text: `${k.name}: ${issued(k.id).toLocaleString('en-US')} issued but only ${k.authorized.toLocaleString('en-US')} authorized.` });
  if (!done.shareholders) problems.push({ step: 'shareholders', text: 'No shareholders yet: add the founders\' shares at least.' });
  const charterTotal = c.charterAuthorized;
  if (charterTotal && charterTotal !== st.classes.reduce((a, k) => a + (+k.authorized || 0), 0)) problems.push({ step: 'classes', text: `The certificate of incorporation authorizes ${charterTotal.toLocaleString('en-US')} shares in total, but the share classes add up to ${st.classes.reduce((a, k) => a + (+k.authorized || 0), 0).toLocaleString('en-US')}.` });
  const required = SETUP_STEPS.filter(([k]) => !['safes', 'review'].includes(k));
  return { done, problems, complete: required.filter(([k]) => done[k]).length, of: required.length, ready: problems.length === 0 };
}

// ---------- Sample company ----------
/**
 * @returns {import('./types.js').CompanyData}
 */
export function sampleCompany() {
  const s = (name, relationship, type = 'individual', title = '') => ({ id: uid('sh'), name, relationship, type, email: '', title });
  const f1 = s('Alex Rivera', 'founder', 'individual', 'Chief Executive Officer'), f2 = s('Sam Chen', 'founder', 'individual', 'Chief Technology Officer'), e1 = s('Jordan Lee', 'employee', 'individual', 'Robotics Engineer'), e2 = s('Priya Patel', 'employee', 'individual', 'Product Designer'), a1 = s('Morgan Diaz', 'advisor');
  const inv1 = s('Northwind Seed Fund', 'investor', 'entity'), inv2 = s('Harbor Angels', 'investor', 'entity');
  const common = { id: uid('cls'), name: 'Common', kind: 'common', prefix: 'CS', authorized: 20000000, issuePrice: 0.0001, liqPref: 0, participating: false, seniority: 0, conversionRatio: 1 };
  const seed = { id: uid('cls'), name: 'Series Seed Preferred', kind: 'preferred', prefix: 'PS', authorized: 3000000, issuePrice: 1.0, liqPref: 1, participating: false, participationCap: 0, seniority: 1, conversionRatio: 1 };
  const pool = { id: uid('pool'), name: '2024 Equity Incentive Plan', classId: common.id };
  const L = [];
  const add = (e) => L.push({ id: uid('tx'), ...e });
  add({ type: 'issue', date: '2024-01-15', holderId: f1.id, classId: common.id, shares: 4500000, price: 0.0001, note: 'Founder stock' });
  add({ type: 'issue', date: '2024-01-15', holderId: f2.id, classId: common.id, shares: 3500000, price: 0.0001, note: 'Founder stock' });
  add({ type: 'pool', date: '2024-02-01', poolId: pool.id, shares: 1500000, note: 'Board approved plan' });
  add({ type: 'issue', date: '2024-06-01', holderId: inv1.id, classId: seed.id, shares: 1500000, price: 1.0, note: 'Seed round' });
  add({ type: 'issue', date: '2024-06-01', holderId: inv2.id, classId: seed.id, shares: 500000, price: 1.0, note: 'Seed round' });
  add({ type: 'grant', date: '2024-03-01', label: 'ES-1', holderId: e1.id, poolId: pool.id, shares: 400000, strike: 0.12, vestStart: '2024-03-01', months: 48, cliffMonths: 12, every: 1, optionType: 'ISO' });
  add({ type: 'grant', date: '2024-09-01', label: 'ES-2', holderId: e2.id, poolId: pool.id, shares: 250000, strike: 0.25, vestStart: '2024-09-01', months: 48, cliffMonths: 12, every: 1, optionType: 'ISO' });
  add({ type: 'grant', date: '2024-04-01', label: 'ES-3', holderId: a1.id, poolId: pool.id, shares: 50000, strike: 0.12, vestStart: '2024-04-01', months: 24, cliffMonths: 0, every: 1, optionType: 'NSO' });
  add({ type: 'safe', date: '2025-05-01', holderId: inv2.id, amount: 750000, cap: 15000000, discount: 0.2, label: 'SAFE-1' });
  return normalizeData({
    company: { name: 'Example Robotics, Inc.', state: 'Delaware', incorporated: '2024-01-10' },
    stakeholders: [f1, f2, e1, e2, a1, inv1, inv2],
    classes: [common, seed],
    pools: [pool],
    ledger: L,
    fmvs: [
      { id: uid('fmv'), date: '2024-02-15', value: 0.12, source: 'Independent 409A' },
      { id: uid('fmv'), date: '2024-08-15', value: 0.25, source: 'Independent 409A (after seed)' },
      { id: uid('fmv'), date: '2025-09-01', value: 0.30, source: 'Independent 409A' },
    ],
  });
}

/**
 * @param {string} name
 * @returns {import('./types.js').CompanyData}
 */
export function emptyCompany(name) {
  const common = { id: uid('cls'), name: 'Common', kind: 'common', prefix: 'CS', authorized: 10000000, issuePrice: 0.0001, liqPref: 0, participating: false, seniority: 0, conversionRatio: 1 };
  return normalizeData({ company: { name, state: 'Delaware', incorporated: todayLocal() }, stakeholders: [], classes: [common], pools: [{ id: uid('pool'), name: 'Equity Incentive Plan', classId: common.id }], ledger: [] });
}

// ---------- Funding rounds and the company's journey ----------
// One row per financing: the founding common issuance, each priced (preferred) round and each
// SAFE or note. Post-money for a priced round is its price times the fully diluted count on its
// last closing day; a SAFE's is its post-money cap (when it has one).
/**
 * @param {import('./types.js').CompanyData} data
 * @returns {import('./types.js').FundingRound[]}
 */
export function fundingRounds(data) {
  const byDate = (a, b) => a.date.localeCompare(b.date);
  const out = [];
  const common = data.classes.filter(c => c.kind === 'common').map(c => c.id);
  const founding = effectiveLedger(data).filter(t => t.type === 'issue' && common.includes(t.classId) && !t.source).sort(byDate);
  if (founding.length) {
    const first = founding[0].date;
    const day = founding.filter(t => t.date === first);
    const fd = capTable(data, deriveState(data, first)).fullyDiluted;
    const cash = sumMoney(day.map(t => multiplyMoney(t.shares, t.price || 0)));
    const pps = day[0].price || 0;
    out.push({ kind: 'common', classId: day[0].classId,
      name: data.classes.find(c => c.id === day[0].classId)?.name || 'Common', date: first, close: first, price: pps, cash, shares: day.reduce((a, t) => a + t.shares, 0), investors: new Set(day.map(t => t.holderId)).size, fd, post: pps * fd });
  }
  for (const c of data.classes.filter(k => k.kind === 'preferred')) {
    const iss = effectiveLedger(data).filter(t => t.type === 'issue' && t.classId === c.id).sort(byDate);
    if (!iss.length) continue;
    const close = iss[iss.length - 1].date;
    const closing = deriveState(data, close);
    const fd = capTable(data, closing).fullyDiluted;
    const pps = c.issuePrice || iss[0].price || 0;
    out.push({ kind: 'priced', name: c.name, date: iss[0].date, close, price: pps, cash: sumMoney(iss.filter(t => t.source !== 'SAFE conversion').map(t => multiplyMoney(t.shares, t.price || 0))), shares: iss.reduce((a, t) => a + t.shares, 0), investors: new Set(iss.map(t => t.holderId)).size, fd, classId: c.id,
      post: commonEquivalentPrice(data, closing, { classId: c.id, price: pps, date: iss[0].date }) * fd });
  }
  for (const s of effectiveLedger(data).filter(t => t.type === 'safe').sort(byDate)) {
    const fd = capTable(data, deriveState(data, s.date)).fullyDiluted;
    out.push({ kind: s.kind === 'note' ? 'note' : 'safe', name: s.label || 'SAFE', date: s.date, close: s.date, price: s.cap && fd ? s.cap / fd : 0, cash: s.amount, shares: 0, investors: 1, fd, post: s.cap || 0 });
  }
  return out.sort(byDate);
}

// What a class's shares convert into on the state's date: preferred by its ratio, everything else one for one.
function ratioOf(data, state, classId) {
  const cls = classesAt(data, state).find((c) => c.id === classId);
  return cls?.kind === 'preferred' ? +cls.conversionRatio || 1 : 1;
}

// A price paid for one share of a class on an earlier day, as the price of each common share it converts into on the
// state's date. Only the class's own splits adjust the price; what a split of common does is already in the ratio.
function commonEquivalentPrice(data, state, { classId, price, date }) {
  return price / splitFactor(data, date, state.asOf, classId) / ratioOf(data, state, classId);
}

// The "journey": fully diluted shares, money raised to date and post-money after each financing.
export function journey(data) {
  let raised = 0;
  return fundingRounds(data).map(r => { raised = sumMoney([raised, r.cash]); return { date: r.date, label: r.name, fd: r.fd, raised, post: r.post }; });
}

// Headline numbers for the ownership overview: investors (anyone who has paid in), fully
// diluted shares, cash raised, and the current value by last round price and by last post-money.
export function capOverview(data, state) {
  const ct = capTable(data, state);
  const rounds = fundingRounds(data).filter(r => r.date <= state.asOf);
  const priced = rounds.filter(r => r.kind !== 'safe' && r.kind !== 'note');
  const last = priced[priced.length - 1];
  const paid = payingHolders(state);
  const investors = ct.rows.filter(r => paid.has(r.holderId)).length;
  const cash = sumMoney(rounds.map(r => r.cash));
  const lastPostAny = [...rounds].reverse().find(r => r.post > 0);
  return { investors, fullyDiluted: ct.fullyDiluted, cash, lastPrice: last ? last.price : 0, 
    byPrice: last ? commonEquivalentPrice(data, state, last) * ct.fullyDiluted : 0,
    byValuation: lastPostAny ? lastPostAny.post : 0, lastRound: last || null };
}

// Ownership by share class: issued shares of each class, then options and the free pool,
// each as a share of outstanding and of fully diluted.
export function classOwnership(data, state) {
  const ct = capTable(data, state);
  const rows = classesAt(data, state).map(c => ({ id: c.id, name: c.name, shares: ct.classTotals[c.id] || 0 })).filter(r => r.shares > 0);
  const withPct = rows.map(r => ({ ...r,
    pctOutstanding: ct.convertedOutstanding ? ct.convertedTotals[r.id] / ct.convertedOutstanding : 0,
    pctFD: ct.fullyDiluted ? ct.convertedTotals[r.id] / ct.fullyDiluted : 0 }));
  if (ct.optionsOut) withPct.push({ id: 'options', name: 'Options outstanding', shares: ct.optionsOut, pctOutstanding: 0, pctFD: ct.optionsOut / ct.fullyDiluted });
  if (ct.poolAvailable) withPct.push({ id: 'pool', name: 'Pool available', shares: ct.poolAvailable, pctOutstanding: 0, pctFD: ct.poolAvailable / ct.fullyDiluted });
  return withPct;
}

// Investors ranked by money paid in (shares bought plus outstanding SAFEs and notes).
export function topInvestors(data, state, n = 5) {
  const paid = payingHolders(state);
  return capTable(data, state).rows.filter(r => paid.has(r.holderId)).sort((a, b) => b.cash - a.cash || b.fd - a.fd).slice(0, n)
    .map(r => ({ holderId: r.holderId, cash: r.cash, fd: r.fd, pctFD: r.pctFD }));
}

// Equity awards summary: per plan, reserved, granted, exercised, cancelled, outstanding,
// vested and still free, plus counts of holders.
export function awardsSummary(data, state) {
  return state.pools.map(p => {
    const gs = state.grants.filter(g => g.poolId === p.id);
    const sum = (f) => gs.reduce((a, g) => a + f(g), 0);
    return { id: p.id, name: p.name, reserved: p.reservedTotal, granted: sum(g => g.shares), exercised: sum(g => g.exercised), cancelled: sum(g => g.cancelled), outstanding: sum(g => g.outstanding), vested: sum(g => Math.max(0, g.vested - g.exercised)), available: p.available, holders: new Set(gs.filter(g => g.outstanding > 0).map(g => g.holderId)).size };
  });
}

// SAFE terms: how this company's SAFEs mix a valuation cap and a discount, the investor count,
// and where each cap sits against benchmark caps the person enters (25th/50th/75th).
export function safeTermsMix(data, { benchmarks } = {}) {
  const list = effectiveLedger(data).filter(t => t.type === 'safe' && t.kind !== 'note');
  const kind = (s) => s.cap && s.discount ? 'cap-discount' : s.cap ? 'cap' : s.discount ? 'discount' : 'neither';
  const mix = { cap: 0, 'cap-discount': 0, discount: 0, neither: 0 };
  for (const s of list) mix[kind(s)]++;
  const caps = list.filter(s => s.cap).map(s => s.cap).sort((a, b) => a - b);
  const median = caps.length ? (caps.length % 2 ? caps[(caps.length - 1) / 2] : (caps[caps.length / 2 - 1] + caps[caps.length / 2]) / 2) : 0;
  const b = benchmarks && benchmarks.p50 ? benchmarks : null;
  const position = (cap) => !b || !cap ? null : cap < (b.p25 || 0) ? 'below 25th percentile' : cap < b.p50 ? '25th–50th percentile' : cap < (b.p75 || Infinity) ? '50th–75th percentile' : 'above 75th percentile';
  const investors = new Set(list.map(s => s.holderId)).size;
  const band = investors < 5 ? 'Under 5' : investors < 10 ? '5-9' : investors < 15 ? '10-14' : investors < 20 ? '15-19' : '20 or more';
  return { count: list.length, total: sumMoney(list.map(s => s.amount)), mix, share: Object.fromEntries(Object.entries(mix).map(([k, v]) => [k, list.length ? v / list.length : 0])), medianCap: median, investors, band, rows: list.map(s => ({ id: s.id, label: s.label, holderId: s.holderId, amount: s.amount, cap: s.cap || 0, discount: s.discount || 0, kind: kind(s), position: position(s.cap) })) };
}

// ---------- Saved scenarios ----------
// A waterfall scenario: sale price, debt repaid first (not convertible), and the projected exit
// date, which decides what has been issued by then. A finance-round scenario: a priced round
// on a date. Both are recomputed from the ledger whenever they're opened.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').Scenario} s
 * @returns {import('./types.js').ScenarioRunRound | import('./types.js').ScenarioRunSale}
 */
export function runScenario(data, s) {
  const date = s.date || todayLocal();
  const state = deriveState(data, date);
  if (s.type === 'round') {
    const r = modelRound(data, state, { preMoney: +s.preMoney, investment: +s.investment, targetPoolPct: (+s.poolPct || 0) / 100, includeSafes: s.includeSafes !== false, onDate: date });
    const ct = capTable(data, state);
    const after = {};
    for (const row of ct.rows) after[row.holderId] = row.fd;
    for (const x of r.safes) after[x.safe.holderId] = (after[x.safe.holderId] || 0) + x.shares;
    for (const [id, extra] of Object.entries(r.antiDilution?.byHolder || {})) after[id] = (after[id] || 0) + extra;
    const holders = Object.entries(after).map(([holderId, fd]) => ({ holderId, before: ct.rows.find(x => x.holderId === holderId)?.pctFD || 0, after: fd / r.post, value: multiplyMoney(fd, r.price) })).sort((a, b) => b.after - a.after);
    return { type: 'round', date, round: r, holders, newInvestorPct: r.newShares / r.post, poolPct: (ct.poolAvailable + r.poolAdd) / r.post };
  }
  const debt = Math.max(0, +s.debt || 0);
  const net = Math.max(0, +s.exitValue - debt);
  const w = waterfall(data, state, net);
  return { type: 'waterfall', date, exitValue: +s.exitValue, debt, net, commonPer: w.commonPer, holders: w.holders.map(h => ({ holderId: h.holderId, payout: h.total, share: net ? h.total / net : 0 })).sort((a, b) => b.payout - a.payout), classPay: w.classPay };
}

// ---------- Equity statement ("equity slip") for one person ----------
// What someone holds on a date, in plain numbers: shares by class, each grant's vested,
// unvested and exercisable options, the next vesting date, what it would cost to exercise,
// what it's worth at the latest 409A value and at the last preferred price, and what it would
// pay at a few company sale prices (run through the exit payout, so preferences count).
/**
 * Units of an award that have not vested. While an offer waits for its answer nothing can be exercised, but what has
 * vested still counts as vested.
 * @param {any} g an award from deriveState()
 * @returns {number}
 */
export function unvestedLeft(g) {
  const vested = g.offerStatus === 'offered' ? Math.min(g.vested - g.exercised, g.outstanding) : g.exercisable;
  return Math.max(0, g.outstanding - Math.max(0, vested));
}

/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {string} holderId
 * @param {{ exitValues?: number[] }} [options]
 * @returns {import('./types.js').EquityStatement}
 */
export function equityStatement(data, state, holderId, { exitValues = [] } = {}) {
  const certs = state.certs.filter(c => c.holderId === holderId);
  const byClass = {};
  for (const c of certs) byClass[c.classId] = (byClass[c.classId] || 0) + c.shares;
  const shares = certs.reduce((a, c) => a + c.shares, 0);
  const f = fmvAt(data, state.asOf); const fmv = f ? f.value : 0;
  const lastPref = effectiveLedger(data).filter(t => t.type === 'issue' && classesAt(data, state).find(k => k.id === t.classId)?.kind === 'preferred' && t.date <= state.asOf && t.source !== 'SAFE conversion').sort((a, b) => b.date.localeCompare(a.date))[0];
  const roundPrice = lastPref ? commonEquivalentPrice(data, state, lastPref) : 0;
  const perCommon = lastPref && ratioOf(data, state, lastPref.classId) !== 1;
  const convert = conversionOf(data, state);
  const asCommon = certs.reduce((a, c) => a + convert(c.classId, c.shares), 0);
  const grants = state.grants.filter(g => g.holderId === holderId).map(g => {
    const vestedLeft = g.exercisable;
    const next = g.terminatedOn ? null : vestingSchedule(g, state.changesOfControl).find(r => r.date > state.asOf) || null;
    return { ...(OFFER_LABELS[g.offerStatus] ? { offer: OFFER_LABELS[g.offerStatus] } : {}), id: g.id, label: g.label, type: g.optionType, granted: g.shares, strike: g.strike, exercised: g.exercised, cancelled: g.cancelled, outstanding: g.outstanding, vested: g.outstanding - unvestedLeft(g), unvested: unvestedLeft(g), next, vestEnd: addMonths(g.vestStart, g.months || 0), terminatedOn: g.terminatedOn, expires: g.expiresOn || addMonths(g.date, 120),
      costToExercise: multiplyMoney(vestedLeft, g.strike),
      spreadAtFmv: multiplyMoney(g.outstanding, roundDiff(Math.max(0, fmv - g.strike))),
      spreadAtRound: multiplyMoney(g.outstanding, roundDiff(Math.max(0, roundPrice - g.strike))) };
  });
  const sum = (k) => grants.reduce((a, g) => a + g[k], 0);
  const cashSettled = cashSettledFor(state, holderId);
  const scenarios = exitValues.map(v => { const w = waterfall(data, state, v); const h = w.holders.find(x => x.holderId === holderId); return { exit: v, payout: h ? h.total : 0, commonPer: w.commonPer }; });
  return { ...cashSettled, holderId, asOf: state.asOf, byClass, shares, fmv, fmvDate: f ? f.date : null, roundPrice, grants,
    ...(perCommon ? { roundPerCommon: true } : {}),
    options: { outstanding: sum('outstanding'), vested: sum('vested'), unvested: sum('unvested'), costToExercise: sumMoney(grants.map(g => g.costToExercise)) },
    value: {
      sharesAtFmv: multiplyMoney(asCommon, fmv), optionsAtFmv: sumMoney(grants.map(g => g.spreadAtFmv)),
      sharesAtRound: multiplyMoney(asCommon, roundPrice), optionsAtRound: sumMoney(grants.map(g => g.spreadAtRound)),
    },
    scenarios };
}

// ---------- Consents (board and shareholder written consents) ----------
// Board: each listed director has one vote; the default for action without a meeting is
// unanimous. Shareholders: votes are shares held on the date (preferred counted as converted),
// and a consent passes with a majority of all outstanding votes (more than half) or with at
// least the percentage set. A consent fails once the votes still out can't carry it.
export function consentVoters(data, state, c) {
  if (c.body === 'board') return (c.participants || []).map(id => ({ holderId: id, weight: 1 }));
  const cls = Object.fromEntries(classesAt(data, state).map(k => [k.id, k]));
  const by = {};
  for (const x of state.certs) {
    const k = cls[x.classId]; if (c.classIds?.length && !c.classIds.includes(x.classId)) continue;
    if (k?.voting === false) continue;
    by[x.holderId] = (by[x.holderId] || 0) + x.shares * (k?.kind === 'preferred' ? (k.conversionRatio || 1) : 1);
  }
  return Object.entries(by).map(([holderId, weight]) => ({ holderId, weight })).sort((a, b) => b.weight - a.weight);
}
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {import('./types.js').Consent} c
 * @returns {import('./types.js').ConsentTally}
 */
export function consentTally(data, state, c) {
  const voters = consentVoters(data, state, c);
  const total = voters.reduce((a, v) => a + v.weight, 0);
  const resp = c.responses || {};
  const sum = (ans) => voters.filter(v => resp[v.holderId]?.answer === ans).reduce((a, v) => a + v.weight, 0);
  const yes = sum('approve'), no = sum('reject'), out = total - yes - no;
  const rule = c.threshold || (c.body === 'board' ? 'unanimous' : 'majority');
  const meets = (w) => !total ? false : rule === 'unanimous' ? w >= total : rule === 'majority' ? w * 2 > total : w / total >= +rule / 100 - 1e-12;
  const passed = meets(yes);
  const failed = !passed && !meets(yes + out);
  const needed = !total ? 0 : rule === 'unanimous' ? total : rule === 'majority' ? Math.floor(total / 2) + 1 : Math.ceil(total * +rule / 100);
  return { voters, total, yes, no, out, rule, passed, failed, needed, status: c.withdrawn ? 'withdrawn' : !c.circulated ? 'draft' : passed ? 'passed' : failed ? 'failed' : 'circulating' };
}

// ---------- Board of directors: seats and who elects them ----------
// data.board.seats = [{ id, label, electedBy: 'common' | 'preferred' | 'all' | <classId>, directorId, since }].
// Each seat is elected by the votes of one group of stockholders (as the charter's voting
// provisions usually say: "the holders of Series A elect one director"). Within a group, a holder
// with more than half the votes controls that seat on their own.
export const BOARD_GROUPS = { common: 'Common holders', preferred: 'Preferred holders (as converted)', all: 'All stockholders together' };
export function electorate(data, state, electedBy) {
  const cls = Object.fromEntries(classesAt(data, state).map(k => [k.id, k]));
  const by = {};
  for (const x of state.certs) {
    const k = cls[x.classId]; if (!k || k.voting === false) continue;
    const inGroup = electedBy === 'all' || electedBy === k.id || electedBy === k.kind;
    if (!inGroup) continue;
    by[x.holderId] = (by[x.holderId] || 0) + x.shares * (k.kind === 'preferred' ? (+k.conversionRatio || 1) : 1);
  }
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  const rows = Object.entries(by).map(([holderId, votes]) => ({ holderId, votes, pct: total ? votes / total : 0 })).sort((a, b) => b.votes - a.votes);
  return { total, rows, controller: rows[0] && rows[0].pct > 0.5 ? rows[0].holderId : null };
}
// ---------- Protective provisions: actions that need the preferred holders' approval ----------
export const PROTECTIVE_ACTIONS = [
  ['newRound', 'Issue a new series of preferred (a priced round)'],
  ['senior', 'Create stock senior to or equal with the existing preferred'],
  ['charter', 'Amend the charter in a way that affects the preferred'],
  ['pool', 'Increase the option pool'],
  ['sale', 'Sell or merge the company, or sell most of its assets'],
  ['dividend', 'Pay dividends or buy back shares'],
  ['debt', 'Borrow above an agreed limit'],
  ['board', 'Change the number of board seats'],
  ['dissolve', 'Dissolve the company'],
];
export const PROTECTIVE_DEFAULT = { threshold: 50, actions: ['newRound', 'senior', 'charter', 'sale', 'dividend', 'board', 'dissolve'] };
// Approval is by the preferred voting together as converted: more than half for 50, otherwise at
// least the percentage. The smallest approving group takes the largest holders first; a holder
// can block alone when everyone else together can't reach the threshold.
export function protectiveProvisions(data, state) {
  const terms = { ...PROTECTIVE_DEFAULT, ...(data.company.protective || {}) };
  const e = electorate(data, state, 'preferred');
  const th = +terms.threshold || 50;
  const meets = (w) => e.total > 0 && (th === 50 ? w * 2 > e.total : w / e.total >= th / 100 - 1e-12);
  const coalition = []; let w = 0;
  for (const r of e.rows) { if (meets(w)) break; coalition.push(r); w += r.votes; }
  const vetoes = e.rows.filter(r => !meets(e.total - r.votes));
  return { terms, threshold: th, total: e.total, rows: e.rows, coalition: meets(w) ? coalition : [], vetoes, applies: (key) => e.total > 0 && terms.actions.includes(key) };
}

export function boardComposition(data, state) {
  const seats = (data.board?.seats || []).map(s => {
    const e = electorate(data, state, s.electedBy);
    const k = classesAt(data, state).find(c => c.id === s.electedBy);
    const group = BOARD_GROUPS[s.electedBy] || (k ? `${k.name} holders` : 'Unknown group');
    return { ...s, group, investor: s.electedBy === 'preferred' || k?.kind === 'preferred', electors: e.rows.length, controller: e.controller, top: e.rows[0] || null, vacant: !s.directorId };
  });
  const byGroup = {};
  for (const s of seats) (byGroup[s.group] = byGroup[s.group] || { group: s.group, seats: 0, filled: 0 }), byGroup[s.group].seats++, s.vacant || byGroup[s.group].filled++;
  const size = seats.length, majority = Math.floor(size / 2) + 1;
  // Who could fill a majority of seats alone: the controller of enough seats' electorates.
  const ctl = {};
  for (const s of seats) if (s.controller) ctl[s.controller] = (ctl[s.controller] || 0) + 1;
  const dominant = Object.entries(ctl).find(([, n]) => size && n >= majority)?.[0] || null;
  const directors = new Set(seats.filter(s => s.directorId).map(s => s.directorId));
  const consentList = new Set(data.consentSetup?.board?.participants || []);
  const checks = [];
  const vac = seats.filter(s => s.vacant).length;
  if (vac) checks.push({ level: 'warning', text: `${vac} seat${vac === 1 ? ' is' : 's are'} vacant.` });
  if (size && size % 2 === 0) checks.push({ level: 'info', text: 'The board has an even number of seats, so votes can tie.' });
  const notOnConsents = [...directors].filter(id => !consentList.has(id));
  const notSeated = [...consentList].filter(id => !directors.has(id));
  if (size && (notOnConsents.length || notSeated.length)) checks.push({ level: 'warning', text: 'The directors who sign board consents differ from the seated directors.', notOnConsents, notSeated });
  if (seats.some(s => !s.electors)) checks.push({ level: 'warning', text: 'A seat is elected by a group that holds no voting shares yet.' });
  return { seats, size, majority, filled: size - vac, investorSeats: seats.filter(s => s.investor).length, groups: Object.values(byGroup), dominant, checks };
}

// Projected dilution: after a round that dilutes everyone by d, each holder keeps (1 - d) of
// their stake. With round size and pre-money the dilution is size / (pre-money + size), and a
// pool top-up taken from the pre-money adds to it.
export function projectedDilution({ raise = 0, preMoney = 0, poolTopUpPct = 0, dilutionPct } = {}) {
  if (dilutionPct != null && dilutionPct !== '') return Math.min(0.99, Math.max(0, +dilutionPct / 100));
  const post = +preMoney + +raise;
  if (!post) return 0;
  const investor = +raise / post;
  return Math.min(0.99, 1 - (1 - investor) * (1 - Math.max(0, +poolTopUpPct) / 100));
}

// ---------- Vesting templates ----------
// data.vestingTemplates = [{ id, name, months, cliffMonths, every, acceleration: 'none'|'single'|'double' }].
// Picking one in the grant form fills the vesting fields; the grant keeps its own copy of the terms.
export const ACCELERATION = { none: 'No acceleration', single: 'Single trigger (full vesting on a sale)', double: 'Double trigger (full vesting on a sale plus termination)' };
export const DEFAULT_VESTING_TEMPLATES = [
  { id: 'vt_4y_cliff', name: '4 years, 1-year cliff, monthly', months: 48, cliffMonths: 12, every: 1, acceleration: 'none' },
  { id: 'vt_2y', name: '2 years, monthly, no cliff', months: 24, cliffMonths: 0, every: 1, acceleration: 'none' },
  { id: 'vt_4y_quarterly', name: '4 years, 1-year cliff, quarterly', months: 48, cliffMonths: 12, every: 3, acceleration: 'none' },
];
/**
 * @param {import('./types.js').CompanyData} data
 * @returns {import('./types.js').VestingTemplate[]}
 */
export function vestingTemplates(data) {
  return Array.isArray(data.vestingTemplates) ? data.vestingTemplates : DEFAULT_VESTING_TEMPLATES.map(t => ({ ...t }));
}
// The fields a grant takes from a template.
export function applyVestingTemplate(t) {
  return { months: +t.months, cliffMonths: +t.cliffMonths || 0, every: +t.every || 1, acceleration: ACCELERATION[t.acceleration] ? t.acceleration : 'none' };
}
// Returns a message when a template can't be used, or '' when it is fine.
export function checkVestingTemplate(t) {
  if (!String(t.name || '').trim()) return 'Give the template a name.';
  if (!(+t.months >= 1)) return 'Vesting must last at least one month.';
  if (!(+t.cliffMonths >= 0) || +t.cliffMonths > +t.months) return 'The cliff cannot be longer than the vesting period.';
  if (!(+t.every >= 1) || +t.every > +t.months) return 'Choose how often units vest, from every 1 month up to the whole period.';
  if (!ACCELERATION[t.acceleration || 'none']) return 'Choose an acceleration option.';
  return '';
}

// Older saved data won't have the newer fields: give them defaults so every screen can rely on them.
/**
 * @param {any} data
 * @returns {import('./types.js').CompanyData}
 */
export function normalizeData(data) {
  if (!data) return data;
  data.numberedFrom = numberedFrom(data);
  if (Array.isArray(data.classes)) data.classes = data.classes.map(withPrefix);
  if (!Array.isArray(data.vestingTemplates)) data.vestingTemplates = DEFAULT_VESTING_TEMPLATES.map(t => ({ ...t }));
  if (!Array.isArray(data.elections83b)) data.elections83b = [];
  if (!Array.isArray(data.valuationEvents)) data.valuationEvents = []; // material events that can make a value out of date (valuation.js)
  if (!Array.isArray(data.decisions)) data.decisions = []; // the decision record (decisions.js); older files have none
  if (!Array.isArray(data.securityColumns)) data.securityColumns = [...DEFAULT_SEC_COLUMNS];
  migrateDataRooms(data);
  return data;
}

// ---------- Document packages ----------
// Packages (packages.js) replaced the old data rooms. A saved data room was { id, name, items: ['ownership', 'rounds',
// 'incumbency', 'safe:<id>', 'doc:<id>'], created }. normalizeData() turns each into a package of the Investor data room
// preset, in place and once: the id, name and date are kept, each old key becomes the item reference 'gen:<key>', and
// data.dataRooms is removed. A package that already has the same id is left alone, so running it again changes nothing.
export const DATA_ROOM_PRESET = 'investor-data-room';
export function migrateDataRooms(data) {
  if (!Array.isArray(data.packages)) data.packages = [];
  if (!Array.isArray(data.dataRooms)) return data;
  const have = new Set(data.packages.map(p => p.id));
  data.dataRooms.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const id = r.id || 'room_' + (i + 1);
    if (have.has(id)) return;
    have.add(id);
    const created = r.created || r.updated || '';
    data.packages.push({ id, name: r.name || 'Data room', preset: DATA_ROOM_PRESET, recipient: { name: '', email: '', note: '' }, purpose: 'Investor due diligence',
      items: (Array.isArray(r.items) ? r.items : []).filter(k => typeof k === 'string' && k).map(k => ({ ref: 'gen:' + k })),
      includeEin: false, createdBy: '', createdAt: created, updatedAt: r.updated || created, migratedFrom: 'dataRoom', log: [], shares: [] });
  });
  delete data.dataRooms;
  return data;
}

// ---------- 83(b) election tracker ----------
// Restricted stock (RSAs, founder stock bought subject to vesting) needs an election mailed to the IRS
// within 30 days of the purchase. One row per such issuance; the record of what was mailed lives in
// data.elections83b = [{ id, txId, filedOn, tracking, proofSaved, notNeeded }] (a record can also be added
// by hand for any issuance), or in the co-founder packet that issued the shares.
/**
 * @param {import('./types.js').CompanyData} data
 * @param {import('./types.js').DerivedState} state
 * @param {import('./types.js').Day} [asOf]
 * @returns {import('./types.js').Election83b[]}
 */
export function elections83b(data, state, asOf = state.asOf) {
  const recs = data.elections83b || [];
  const packets = data.packets || [];
  const out = [];
  for (const t of effectiveLedger(data)) {
    if (t.date > asOf) continue;
    const rec = recs.find(r => r.txId === t.id);
    const early = t.type === 'exercise' && t.early ? state.allCerts.find(c => c.id === t.id && c.restricted) : null;
    const award = t.type === 'grant' && awardTypeOf(t) === 'RSA' ? state.rsaAwards.find(a => a.id === t.id) : null;
    // nothing has been transferred while an offer is open or after it is refused; the clock starts on acceptance
    if (award && ['offered', 'declined', 'expired'].includes(award.offerStatus)) continue;
    const taken = award?.offer?.decidedOn || award?.offer?.acceptedAt?.slice(0, 10) || '';
    const transferred = taken > t.date ? taken : t.date;
    const restricted = !!early || (t.type === 'issue' && (t.restricted || (t.vesting && +t.vesting.months > 0))) || (t.type === 'grant' && awardTypeOf(t) === 'RSA');
    if (!restricted && !(rec && (t.type === 'issue' || t.type === 'grant'))) continue;
    const packet = packets.find(p => p.txId === t.id && !p.voided);
    const pe = packet?.election83b || {};
    const filedOn = rec?.filedOn || pe.mailedOn || '';
    const due = shiftDays(transferred, 30);
    const notNeeded = !!rec?.notNeeded;
    const status = notNeeded ? 'not needed' : filedOn ? (filedOn <= due ? 'filed' : 'filed late') : due < asOf ? 'missed' : 'due';
    const proofSaved = !!(rec?.proofSaved || pe.proofSaved);
    out.push({
      txId: t.id, packetId: packet?.id || null, recordId: rec?.id || null, holderId: early?.holderId || t.holderId, shares: t.shares, date: t.date,
      label: t.label || early?.label || data.stakeholders.find(s => s.id === t.holderId)?.name || t.id,
      due, daysLeft: Math.round((Date.parse(due) - Date.parse(asOf)) / 86400000), status, filedOn,
      tracking: rec?.tracking || pe.tracking || '', proofSaved, needsProof: !!filedOn && !proofSaved && !notNeeded, manual: !restricted,
    });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}

// ---------- Securities table (Manage equity) ----------
export const SEC_TABS = [['all', 'All'], ['shares', 'Shares'], ['ISO', 'ISOs'], ['NSO', 'NSOs'], ['RSU', 'RSUs'], ['RSA', 'RSAs'], ['SAR', 'SARs'], ['WARRANT', 'Warrants'], ['convertibles', 'SAFEs & notes'], ['forfeited', 'Given up'], ['83b', '83(b) elections']];
export const SEC_COLUMNS = [['label', 'ID'], ['holder', 'Holder'], ['type', 'Type'], ['cls', 'Class or plan'], ['date', 'Issued'], ['quantity', 'Quantity'], ['vested', 'Vested'], ['outstanding', 'Outstanding'], ['price', 'Price or strike'], ['value', 'Cost to exercise or paid'], ['expires', 'Expires'], ['status', 'Status']];
export const DEFAULT_SEC_COLUMNS = ['label', 'holder', 'type', 'quantity', 'outstanding', 'price', 'date', 'status'];
const SEC_TYPE_LABEL = { PHANTOM: 'Phantom', ISO: 'ISO', NSO: 'NSO', RSU: 'RSU', RSA: 'RSA', SAR: 'SAR', WARRANT: 'Warrant' };

// One row per security (certificate, award or convertible), each with the actions that apply to it.
export function securityRows(data, state) {
  const name = (id) => data.stakeholders.find(s => s.id === id)?.name || 'Unknown';
  const clsOf = (id) => classesAt(data, state).find(c => c.id === id);
  const rows = [];
  for (const c of state.certs) {
    const cls = clsOf(c.classId);
    const restricted = !!c.restricted;
    const actions = [{ key: 'transfer', label: 'Transfer' }, { key: 'cancelcert', label: 'Cancel' }];
    if (restricted && c.unvested > 0) actions.splice(1, 0, { key: 'repurchase', label: 'Repurchase' });
    rows.push({
      id: c.id, kind: 'cert', tabs: restricted ? ['shares', 'RSA'] : ['shares'], label: c.label, holderId: c.holderId, holder: name(c.holderId),
      type: restricted ? 'RSA' : cls?.kind === 'preferred' ? 'Preferred' : 'Common', cls: cls?.name || '', date: c.date,
      quantity: c.shares, vested: restricted ? c.vested : c.shares, outstanding: c.shares, price: c.price || 0, value: multiplyMoney(c.shares, c.price || 0),
      expires: '', status: offerLabel(state, c) || (restricted && c.unvested > 0 ? 'Vesting' : 'Outstanding'), actions,
    });
  }
  for (const g of [...state.grants, ...state.phantoms]) {
    const type = awardTypeOf(g);
    const pool = state.pools.find(p => p.id === g.poolId);
    const offer = OFFER_LABELS[g.offerStatus];
    const status = offer ? offer : g.expired ? 'Expired' : g.terminatedOn ? 'Service ended' : g.outstanding <= 0 ? (g.exercised ? (type === 'RSU' ? 'Settled' : 'Exercised') : 'Given up') : g.vested >= g.shares ? 'Fully vested' : 'Vesting';
    const actions = [];
    if (g.exercisable > 0 && !g.expired && type !== 'PHANTOM') actions.push(type === 'RSU' ? { key: 'settle', label: 'Settle' } : { key: 'exercise', label: type === 'SAR' ? 'Exercise (pay out)' : 'Exercise' });
    if (g.outstanding > 0) actions.push({ key: 'forfeit', label: 'Cancel / give up' });
    rows.push({
      id: g.id, kind: 'grant', tabs: [type], label: g.label, holderId: g.holderId, holder: name(g.holderId), type: SEC_TYPE_LABEL[type],
      cls: pool?.name || clsOf(g.classId)?.name || '', date: g.date, quantity: g.shares, vested: g.vested, outstanding: g.outstanding,
      price: g.strike || 0, value: multiplyMoney(g.outstanding, g.strike || 0), expires: g.expiresOn || (type === 'WARRANT' ? '' : addMonths(g.date, 120)), status, actions,
    });
  }
  for (const s of state.safes) rows.push({
    id: s.id, kind: 'safe', tabs: ['convertibles'], label: s.label, holderId: s.holderId, holder: name(s.holderId), type: s.kind === 'note' ? 'Note' : 'SAFE', cls: '', date: s.date,
    quantity: 0, vested: 0, outstanding: 0, price: 0, value: s.amount, expires: s.maturity || '', status: s.status === 'outstanding' ? 'Outstanding' : 'Converted', actions: [],
  });
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}
// Keep rows on one tab that contain the filter text in any visible field.
export function filterSecurities(rows, { tab = 'all', q = '' } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  return rows.filter(r => (tab === 'all' || r.tabs.includes(tab)) && (!needle || [r.label, r.holder, r.type, r.cls, r.status, r.date].some(x => String(x || '').toLowerCase().includes(needle))));
}
// Awards given up and restricted shares bought back, newest first.
export function givenUpList(state) {
  return [
    ...state.forfeits.map(f => ({ id: f.id, kind: 'forfeit', date: f.date, label: f.label, type: f.awardType, holderId: f.holderId, shares: f.shares, amount: 0, reason: f.reason })),
    ...state.repurchases.map(r => ({ id: r.id, kind: 'repurchase', date: r.date, label: r.certLabel, type: 'RSA', holderId: r.holderId, shares: r.shares, amount: r.amount, reason: r.reason })),
  ].sort((a, b) => b.date.localeCompare(a.date));
}
