// @ts-check
// How offers, performance conditions, phantom units and the newer details of people appear on pages and in reports.
// This module imports only money.js, so model.js, the reports and the printed documents can all use it.
import { multiplyMoney } from './money.js';

/** @typedef {Record<string, any>} Row */

/** Status words for an offer that is not yet an accepted award. */
export const OFFER_LABELS = /** @type {Record<string, string>} */ ({
  offered: 'Awaiting acceptance', declined: 'Offer declined', expired: 'Offer expired',
});

const REFUSED = ['declined', 'expired'];

const awards = (/** @type {Row} */ state) => [...state.grants, ...state.phantoms, ...state.rsaAwards];

/** The offer status of a restricted stock certificate whose award is not an accepted one, or ''. */
export function offerLabel(/** @type {Row} */ state, /** @type {Row} */ cert) {
  const award = state.rsaAwards.find((/** @type {Row} */ a) => a.id === cert.awardId);
  return OFFER_LABELS[award?.offerStatus] || '';
}

/**
 * Data health: grants with no recorded approval (once the company records approvals at all), and performance results
 * that are overdue.
 * @param {Row} state
 * @returns {{ level: 'warning' | 'info', text: string }[]}
 */
export function awardChecks(state) {
  const list = awards(state);
  const approvedFrom = list.filter((g) => g.approval).map((g) => g.date).sort()[0];
  const unapproved = approvedFrom
    ? list.filter((g) => !g.approval && g.date >= approvedFrom
      && !g.refused && !REFUSED.includes(g.offerStatus)).map((g) => ({
      level: /** @type {const} */ ('warning'), text: `Grant ${g.label} has no recorded approval.`,
    }))
    : [];
  const overdue = list.flatMap((g) => (g.conditions || [])
    .filter((/** @type {Row} */ c) => c.due && c.due < state.asOf && !g.outcomes?.[c.id] && g.outstanding > 0)
    .map((/** @type {Row} */ c) => ({
      level: /** @type {const} */ ('info'),
      text: `Grant ${g.label}: no result is recorded for "${c.name}", due ${c.due}.`,
    })));
  return [...unapproved, ...overdue];
}

/**
 * Exercises whose recorded payment is no longer the units times the price in force, as after a repricing or the
 * correction of one. The payment stays as recorded.
 * @param {Row[]} entries the ledger as it reads now
 * @param {Row} state
 * @returns {{ id: string, level: 'warning', text: string }[]}
 */
export function paymentMismatches(entries, state) {
  const paid = new Map(entries.filter((e) => e.type === 'exercise' && e.payment?.amount != null)
    .map((e) => [e.id, Number(e.payment.amount)]));
  const cost = (/** @type {Row} */ x) => multiplyMoney(x.units, x.strike);
  return state.exercises.filter((/** @type {Row} */ x) => x.method !== 'net' && paid.has(x.id)
    && Math.abs(Number(paid.get(x.id)) - cost(x)) > 0.005).map((/** @type {Row} */ x) => ({
    id: x.id,
    level: /** @type {const} */ ('warning'),
    text: `The exercise dated ${x.date} records a payment of ${Number(paid.get(x.id)).toFixed(2)}, `
      + `but ${x.units} units at the price in force come to ${cost(x).toFixed(2)}. Check the payment.`,
  }));
}

/**
 * Coming dates from offers and performance conditions.
 * @param {Row} state
 * @returns {{ date: string, title: string, detail: string, link: string }[]}
 */
export function awardDates(state) {
  return awards(state).flatMap((g) => {
    // restricted stock has no grant page
    const link = state.rsaAwards.includes(g) ? 'stakeholder/' + g.holderId : 'grant/' + g.id;
    const offer = g.offerStatus === 'offered' && g.offer.expiresOn
      ? [{
        date: g.offer.expiresOn, title: `${g.label}: offer closes`, detail: 'The award must be accepted by then.', link,
      }]
      : [];
    const due = g.outstanding > 0 ? (g.conditions || [])
      .filter((/** @type {Row} */ c) => c.due && !g.outcomes?.[c.id])
      .map((/** @type {Row} */ c) => ({
        date: c.due, title: `${g.label}: record the result of "${c.name}"`, link,
        detail: 'A performance condition is due.',
      })) : [];
    return [...offer, ...due];
  });
}

/**
 * A person's phantom units and cash-outs, only when they have any.
 * @param {Row} state
 * @param {string} holderId
 * @returns {{ phantoms?: Row[], cashOuts?: Row[] }}
 */
export function cashSettledFor(state, holderId) {
  const phantoms = state.phantoms.filter((/** @type {Row} */ g) => g.holderId === holderId);
  const cashOuts = state.cashOuts.filter((/** @type {Row} */ c) => c.holderId === holderId);
  return { ...(phantoms.length ? { phantoms } : {}), ...(cashOuts.length ? { cashOuts } : {}) };
}

/**
 * The phantom units and cash-outs of an equity statement.
 * @param {Row} es the statement
 * @param {{ esc: (v: unknown) => string, n: (v: number) => string, m: (v: number) => string,
 *   p: (v: number) => string }} format
 * @returns {string} HTML
 */
export function cashSettledHtml(es, { esc, n, m, p }) {
  const phantoms = es.phantoms ? '<h3>Phantom units (paid in cash, not shares)</h3><table><tr><th>Grant</th>'
    + '<th>Base price</th><th>Granted</th><th>Vested and not paid</th><th>Outstanding</th></tr>'
    + es.phantoms.map((/** @type {Row} */ g) => `<tr><td>${esc(g.label)}</td><td>${p(g.strike || 0)}</td>`
      + `<td>${n(g.shares)}</td><td>${n(g.exercisable)}</td><td>${n(g.outstanding)}</td></tr>`).join('')
    + '</table>' : '';
  const paid = es.cashOuts ? '<h3>Vested units paid out in cash</h3><table><tr><th>Date</th><th>Grant</th>'
    + '<th>Units</th><th>Amount recorded</th></tr>'
    + es.cashOuts.map((/** @type {Row} */ c) => `<tr><td>${esc(c.date)}</td><td>${esc(c.label)}</td>`
      + `<td>${n(c.units)}</td><td>${m(c.amount)}</td></tr>`).join('') + '</table>' : '';
  return phantoms + paid;
}

/** A person's department and other details, as one line each, only when recorded. */
export function personDetails(/** @type {Row} */ s) {
  const extra = Object.entries(s.extra || {}).map(([key, value]) => `${key}: ${value}`).join('; ');
  return { ...(s.department ? { department: s.department } : {}), ...(extra ? { extra } : {}) };
}

/** Report columns for those details, for the companies that use them. */
export function detailColumns(/** @type {Row | undefined} */ data) {
  const people = /** @type {Row[]} */ (data?.stakeholders || []);
  const has = (/** @type {string} */ key) => people.some((s) => personDetails(s)[/** @type {'extra'} */ (key)]);
  return [...(has('department') ? [['department', 'Department']] : []),
    ...(has('extra') ? [['extra', 'Other details']] : [])];
}
