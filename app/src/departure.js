// @ts-check
// "Person leaves": one action that ends service on every award and unvested share a holder has, shown before it is
// saved and reversible as a whole. It records one departure entry per award, tied together by departureId.
import { deriveState, uid } from './model.js';
import { effectiveLedger } from './corrections.js';
import { previewEntries } from './ledgerCheck.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').DerivedState} State */
/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} Departure
 * @property {string} holderId
 * @property {string} date the day service ends
 * @property {string} reason without_cause, good_reason, for_cause, resignation, death, disability, other
 * @property {string} [exercisableUntil] last day to exercise, instead of what each award and plan say
 * @property {boolean} [repurchase] buy back unvested restricted shares at the price paid
 */
/**
 * What the departure does to one award or certificate.
 * @typedef {object} Effect
 * @property {string} id
 * @property {string} label
 * @property {string} kind the award type, or 'shares' for restricted stock
 * @property {number} vested
 * @property {number} returned unvested units cancelled, or unvested shares bought back
 * @property {number} held unvested units kept until heldUntil because a sale could still vest them
 * @property {string} heldUntil
 * @property {number} exercisable
 * @property {string} lastDay last day to exercise, or ''
 */

/** The awards and restricted shares a holder still serves for on a date. */
function served(/** @type {State} */ state, /** @type {State} */ ever, /** @type {string} */ holderId) {
  const gone = new Set([...ever.grants, ...ever.phantoms].filter((g) => g.terminatedOn).map((g) => g.id));
  const left = new Set(ever.certs.filter((c) => c.restricted?.terminatedOn).map((c) => c.id));
  return {
    grants: [...state.grants, ...state.phantoms]
      .filter((g) => g.holderId === holderId && !gone.has(g.id) && g.outstanding > 0),
    certs: state.certs.filter((c) => c.holderId === holderId && c.restricted && !left.has(c.id)),
  };
}

/** @returns {Effect} */
function grantEffect(/** @type {Row} */ g, /** @type {Row} */ was) {
  const unvested = Math.max(0, g.outstanding - g.exercisable);
  return {
    id: g.id, label: g.label || g.id, kind: g.awardType || 'ISO', vested: g.vested,
    returned: g.cancelled - was.cancelled, held: g.pendingUntil ? unvested : 0, heldUntil: g.pendingUntil || '',
    exercisable: g.exercisable, lastDay: g.windowClosesOn || '',
  };
}

/** @returns {Effect} */
function certEffect(/** @type {Row} */ c, /** @type {number} */ bought) {
  return {
    id: c.id, label: c.label, kind: 'shares', vested: c.vested, returned: bought,
    held: c.pendingUntil ? c.unvested : 0, heldUntil: c.pendingUntil || '', exercisable: 0, lastDay: '',
  };
}

/**
 * Builds the departure and says what it would do. Nothing is changed; save `entries` to record it.
 * @param {CompanyData} data
 * @param {Departure} departure
 * @returns {{ departureId: string, entries: Row[], effects: Effect[], problems: { code: string, message: string }[] }}
 */
export function planDeparture(data, departure) {
  const { holderId, date, reason, exercisableUntil, repurchase } = departure;
  const read = { ...data, ledger: effectiveLedger(data) };
  const before = deriveState(read, date);
  const due = served(before, deriveState(read, '9999-12-31'), holderId);
  const departureId = uid('dep');
  const stamp = { recorded: new Date().toISOString(), date, departureId };
  const ending = (/** @type {Row} */ target) => ({
    id: uid('tx'), type: 'terminate', ...stamp, ...target, reason,
  });
  const entries = /** @type {Row[]} */ ([
    ...due.grants.map((g) => ending({ grantId: g.id, ...(exercisableUntil ? { exercisableUntil } : {}) })),
    ...due.certs.map((c) => ending({ certId: c.id })),
  ]);
  const ended = deriveState({ ...read, ledger: /** @type {any} */ ([...read.ledger, ...entries]) }, date);
  // shares a coming sale could still vest cannot be bought back yet
  const buyBack = new Map(!repurchase ? [] : ended.certs
    .filter((c) => due.certs.some((d) => d.id === c.id) && (c.unvested || 0) > 0 && !c.pendingUntil)
    .map((c) => [c.id, /** @type {number} */ (c.unvested)]));
  for (const [certId, shares] of buyBack) {
    entries.push({ id: uid('tx'), type: 'repurchase', ...stamp, certId, shares });
  }
  const problems = entries.length
    ? previewEntries(data, /** @type {any} */ (entries))
    : [{ code: 'nothing_to_end', message: 'This person has no award or unvested shares to end on that date.' }];
  const was = new Map([...before.grants, ...before.phantoms].map((g) => [g.id, g]));
  const effects = [
    ...[...ended.grants, ...ended.phantoms].filter((g) => was.has(g.id) && due.grants.some((d) => d.id === g.id))
      .map((g) => grantEffect(g, /** @type {Row} */ (was.get(g.id)))),
    ...due.certs.map((d) => certEffect(ended.certs.find((c) => c.id === d.id) || d, buyBack.get(d.id) || 0)),
  ];
  return { departureId, entries, effects, problems };
}

/**
 * The entries in force that were recorded with this one as a single departure.
 * @param {CompanyData} data
 * @param {string} id
 * @returns {string[]} in the order recorded; only `id` itself when it was not part of a departure
 */
export function departurePartners(data, id) {
  const ledger = /** @type {Row[]} */ (effectiveLedger(data));
  const action = ledger.find((e) => e.id === id)?.departureId;
  const together = action ? ledger.filter((e) => e.departureId === action).map((e) => e.id) : [];
  return together.length ? together : [id];
}

/**
 * The corrections that undo a whole departure.
 * @param {CompanyData} data
 * @param {string} departureId
 * @param {{ user: string, reason: string, today: string }} by
 * @returns {{ entries: Row[], problems: { code: string, message: string }[] }}
 */
export function reverseDeparture(data, departureId, { user, reason, today }) {
  const recorded = new Date().toISOString();
  const entries = /** @type {Row[]} */ (effectiveLedger(data))
    .filter((e) => e.departureId === departureId)
    .map((e) => ({
      id: uid('tx'), type: 'correction', recorded, by: user, date: today, targetId: e.id, action: 'void', reason,
    }));
  const problems = entries.length
    ? previewEntries(data, /** @type {any} */ (entries))
    : [{ code: 'nothing_to_reverse', message: 'That departure is not in force.' }];
  return { entries, problems };
}
