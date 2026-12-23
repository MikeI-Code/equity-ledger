// @ts-check
// What is due today, worked out from the company data alone: vesting, offers and exercise windows. Nothing from
// before the day a kind was switched on is returned, so switching one on never mails out history.
import {
  deriveState, vestingSchedule, vestedShares, restrictedVested, addDays, todayLocal,
} from '../../../src/model.js';
import { effectiveLedger } from '../../../src/corrections.js';
import { offerStatus } from '../../../src/awardEvents.js';
import { daysUntil } from '../../../src/schedule.js';

/** A day that was missed (the server was off) is still told about for this long. */
const CATCH_UP_DAYS = 7;

/**
 * @typedef {{ mail: string, holderId: string, subject: string, stage: string, date?: string }} Item
 * @typedef {Record<string, any>} Row
 * @typedef {{ data: Row, state: Row, today: string, settings: import('./kinds.js').Settings }} Scan
 */

/**
 * Whether `date` has come, is recent and is not before the kind was switched on.
 * @param {import('./kinds.js').Settings} settings
 * @param {string} kind
 * @param {string} date
 * @param {string} today
 */
export function isFresh(settings, kind, date, today) {
  const since = settings.since[kind] || today;
  return !!date && date >= since && date <= today && daysUntil(date, today) <= CATCH_UP_DAYS;
}
const fresh = (/** @type {Scan} */ scan, /** @type {string} */ kind, /** @type {string} */ date) => (
  isFresh(scan.settings, kind, date, scan.today)
);

/** The smallest of the chosen days that has been reached, or 0 when none has. */
const stageFor = (/** @type {number[]} */ days, /** @type {number} */ left) => days.find((d) => left <= d) || 0;

/** Restricted shares vest too, although they are certificates and not awards. */
function vestingHoldings(/** @type {Row} */ state) {
  const awards = [...state.grants, ...state.phantoms]
    .filter((g) => ['', 'accepted'].includes(offerStatus(g.offer, state.asOf)) && !g.expired)
    .map((g) => ({
      id: g.id, holderId: g.holderId, until: g.terminatedOn, rows: vestingSchedule(g),
      // units given up before they vested, or missed on performance, come off the end of the schedule
      vested: (/** @type {string} */ date) => Math.min(vestedShares(g, date, state.changesOfControl),
        g.shares - (g.forfeitedUnvested || 0) - (g.performanceMissed || 0)),
    }));
  // restricted stock that is still waiting for its holder's answer does not vest for them yet
  const waiting = new Set(state.rsaAwards.filter((/** @type {Row} */ a) => (
    !['', 'accepted'].includes(offerStatus(a.offer, state.asOf)))).map((/** @type {Row} */ a) => a.id));
  const restricted = state.certs.filter((/** @type {Row} */ c) => c.restricted?.months && !waiting.has(c.id))
    .map((/** @type {Row} */ c) => ({
      id: c.id, holderId: c.holderId, until: c.terminatedOn,
      rows: vestingSchedule(/** @type {any} */ ({ ...c.restricted, shares: c.shares })),
      vested: (/** @type {string} */ date) => restrictedVested(c, date, state.changesOfControl),
    }));
  return [...awards, ...restricted];
}

/** @returns {Item[]} */
function vestingItems(/** @type {Scan} */ scan) {
  return vestingHoldings(scan.state).flatMap((h) => h.rows
    .filter((/** @type {Row} */ r) => r.shares > 0 && fresh(scan, 'vesting', r.date) && !(h.until && r.date > h.until)
      // the schedule as granted still has the date; say nothing when nothing more vests on it
      && h.vested(r.date) > h.vested(addDays(r.date, -1)))
    .map((/** @type {Row} */ r) => ({ mail: 'vesting', holderId: h.holderId, subject: h.id, stage: r.date })));
}

/** The day an offer was recorded: from the latest entry that offered the award. */
function offeredOn(/** @type {Row} */ data, /** @type {string} */ awardId) {
  return effectiveLedger(/** @type {any} */ (data))
    .filter((/** @type {Row} */ t) => (t.id === awardId && t.offer) || (t.type === 'offer' && t.grantId === awardId))
    .map((/** @type {Row} */ t) => (t.recorded ? todayLocal(new Date(t.recorded)) : t.date))
    .sort().pop() || '';
}

/** @returns {Item[]} */
function offerItems(/** @type {Scan} */ scan) {
  const { state, today, data, settings } = scan;
  return [...state.grants, ...state.phantoms, ...state.rsaAwards].filter((g) => g.offer).flatMap((g) => {
    const status = offerStatus(g.offer, today);
    const date = g.offer.expiresOn || '';
    const item = { holderId: g.holderId, subject: g.id, date };
    if (status === 'expired') {
      return fresh(scan, 'offer', date) ? [{ ...item, mail: 'offerExpired', stage: date }] : [];
    }
    if (status !== 'offered') return [];
    const out = [];
    const since = settings.since.offer || today;
    if (offeredOn(data, g.id) >= since) out.push({ ...item, mail: 'offerSent', stage: date });
    const days = date ? stageFor(settings.offerDays, daysUntil(today, date)) : 0;
    // not on top of the offer email on the same day
    if (days && offeredOn(data, g.id) < today) out.push({ ...item, mail: 'offerReminder', stage: `${date}:d${days}` });
    return out;
  });
}

/** @returns {Item[]} */
function windowItems(/** @type {Scan} */ scan) {
  const { state, today, settings } = scan;
  return state.grants.flatMap((/** @type {Row} */ g) => {
    const closes = g.windowClosesOn;
    if (!closes || closes < today || g.expired || !(g.exercisable > 0)) return [];
    const days = stageFor(settings.windowDays, daysUntil(today, closes));
    const item = { mail: 'window', holderId: g.holderId, subject: g.id, stage: `${closes}:d${days}`, date: closes };
    return days ? [item] : [];
  });
}

/**
 * @param {Row} data the company
 * @param {string} today
 * @param {import('./kinds.js').Settings} settings
 * @returns {Item[]} for the kinds that are switched on
 */
export function dueItems(data, today, settings) {
  if (!data.ledger?.length) return [];
  const { on } = settings;
  if (!(on.vesting || on.offer || on.offer_reminder || on.window)) return [];
  const scan = { data, today, settings, state: /** @type {Row} */ (deriveState(/** @type {any} */ (data), today)) };
  return [...vestingItems(scan), ...offerItems(scan), ...windowItems(scan)];
}

/**
 * The award an event is about, as it stands today.
 * @param {Row} data
 * @param {string} today
 * @param {string} awardId
 * @returns {{ status: string, expiresOn: string } | null} null when the ledger has no such offer
 */
export function offerNow(data, today, awardId) {
  if (!data.ledger?.length) return null;
  const state = /** @type {Row} */ (deriveState(/** @type {any} */ (data), today));
  const award = [...state.grants, ...state.phantoms, ...state.rsaAwards].find((g) => g.id === awardId);
  if (!award?.offer) return null;
  return { status: offerStatus(award.offer, today), expiresOn: award.offer.expiresOn || '' };
}
