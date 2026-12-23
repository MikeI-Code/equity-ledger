// @ts-check
// The terms of an offered award, built from the company's records as they are now. The server builds these for the
// holder to read and keeps the exact copy that was accepted. The holder's page never imports this file.
import { AWARD_LABELS, addMonths, awardTypeOf, vestingSchedule } from './model.js';
import { windowDays } from './exerciseWindow.js';
import { effectiveLedger } from './corrections.js';

/** @typedef {Record<string, any>} Row */

/** Award types whose grant notice can be sent for signature. */
export const NOTICE_TYPES = ['ISO', 'NSO'];
const PRICED = ['ISO', 'NSO', 'SAR', 'WARRANT', 'RSA'];

/** Every award that can carry an offer. */
export const offerableAwards = (/** @type {Row} */ state) => /** @type {Row[]} */ (
  [...state.grants, ...state.phantoms, ...state.rsaAwards]
);

/** The type of an award; restricted stock is kept apart from the other grants. */
export const awardKind = (/** @type {Row} */ state, /** @type {Row} */ g) => (
  state.rsaAwards.includes(g) ? 'RSA' : awardTypeOf(g)
);

/**
 * The stakeholder records that are one person: the one given and any it was merged into.
 * @param {Row} data
 * @param {string} holderId
 * @returns {Set<string>}
 */
export function sameHolder(data, holderId) {
  const ids = new Set([holderId]);
  const merges = effectiveLedger(/** @type {any} */ (data)).filter((e) => e.type === 'holder_merge');
  let last = 0;
  while (ids.size !== last) {
    last = ids.size;
    for (const e of /** @type {Row[]} */ (merges)) if (ids.has(e.fromId)) ids.add(e.toId);
  }
  return ids;
}

const lastDay = (/** @type {Row} */ g, /** @type {string} */ type) => (
  g.expiresOn || (['ISO', 'NSO', 'SAR'].includes(type) ? addMonths(g.date, 120) : '')
);

function leavingTerm(/** @type {Row} */ g, /** @type {Row | undefined} */ plan, /** @type {string} */ type) {
  if (!['ISO', 'NSO', 'SAR'].includes(type)) return '';
  const days = windowDays([g.exerciseWindow, plan?.exerciseWindow], 'other');
  return days === null ? 'until the award expires' : `${days} days after the last day of service`;
}

/**
 * What the holder is asked to accept. Every value is a plain word or number, so that it can be shown and kept as is.
 * @param {Row} data the company
 * @param {Row} state derived from it
 * @param {Row} g an award of that state
 * @returns {Row}
 */
export function offerTerms(data, state, g) {
  const type = awardKind(state, g);
  const vesting = type === 'RSA' ? { ...g.restricted, shares: g.shares, date: g.date } : g;
  const plan = data.pools.find((/** @type {Row} */ p) => p.id === g.poolId);
  const holder = data.stakeholders.find((/** @type {Row} */ s) => s.id === g.holderId);
  return {
    company: data.company?.name || '',
    holder: holder?.name || '',
    grantNumber: g.label || '',
    awardType: /** @type {Record<string, string>} */ (AWARD_LABELS)[type],
    plan: plan?.name || '',
    grantDate: g.date,
    units: g.shares,
    ...(PRICED.includes(type) ? { pricePerUnit: g.strike || 0 } : {}),
    vestingStart: vesting.vestStart || g.date,
    vestingMonths: vesting.months || 0,
    cliffMonths: vesting.cliffMonths || 0,
    schedule: vestingSchedule(vesting).map((r) => ({ date: r.date, units: r.shares })),
    conditions: (g.conditions || []).map((/** @type {Row} */ c) => ({
      name: c.name, size: c.units === undefined ? `${c.pct}% of the award` : `${c.units} units`, due: c.due || '',
    })),
    expiresOn: lastDay(g, type),
    afterLeaving: leavingTerm(g, plan, type),
  };
}

const at = (/** @type {unknown} */ v) => (typeof v === 'number' ? v : Date.parse(String(v || '')) || 0);

/**
 * Whether anything recorded after a moment may have changed an award's terms: a split, a new price or a correction.
 * @param {Row} data
 * @param {string} grantId
 * @param {number} since when the notice was made
 * @param {string} [through] splits and new prices dated after this day are left out: they apply to what the terms have
 *   become by then, not to them. A correction always counts, whatever it is dated.
 * @returns {boolean}
 */
export function termsChangedSince(data, grantId, since, through = '9999-12-31') {
  const ledger = /** @type {Row[]} */ (data.ledger);
  const touches = (/** @type {Row | undefined} */ e) => !!e
    && (e.type === 'split' || e.id === grantId || (e.type === 'reprice' && e.grantId === grantId));
  return ledger.some((e) => at(e.recorded) > since && (
    e.type === 'correction' ? touches(ledger.find((t) => t.id === e.targetId)) || touches(e.entry)
      : String(e.date) <= through && (e.type === 'split' || (e.type === 'reprice' && e.grantId === grantId))
  ));
}
