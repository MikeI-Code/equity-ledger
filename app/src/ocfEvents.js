// @ts-check
// How what the replay works out, and the newer ledger events, are written to and read from Open Cap Table Format.
import { deriveState, todayLocal, addDays } from './model.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').ExerciseWindow} ExerciseWindow */

/** OCF's names for why service ended. */
const OCF_REASONS = /** @type {const} */ ({
  without_cause: 'INVOLUNTARY_OTHER', good_reason: 'VOLUNTARY_GOOD_CAUSE', for_cause: 'INVOLUNTARY_WITH_CAUSE',
  resignation: 'VOLUNTARY_OTHER',
});

/**
 * Options that lapsed when an exercise window closed. OCF has no entry for a lapse, so it is written as the
 * cancellation it amounts to, dated the day after the window closed.
 * @param {CompanyData} data
 * @param {string} [asOf]
 * @returns {Record<string, unknown>[]}
 */
export function lapseTransactions(data, asOf) {
  return deriveState(data, asOf || todayLocal()).grants.flatMap((g) => {
    if (!g.windowLapsed || !g.windowClosesOn) return [];
    // counted in the shares of the day it lapsed, not of today: a later split is exported on its own
    const date = addDays(g.windowClosesOn, 1);
    const then = deriveState(data, date).grants.find((x) => x.id === g.id);
    return [{
      object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', id: 'tx_' + g.id + '_lapse', date,
      security_id: 'sec_' + g.id, quantity: String(then?.windowLapsed || g.windowLapsed),
      reason_text: 'Exercise window closed: vested options lapsed',
    }];
  });
}

/** A certificate's number and price on the day it was issued, before any later split. */
export const asIssued = (/** @type {Record<string, any>} */ c) => (c.issued?.id === c.id ? c.issued : c);

/**
 * The OCF transactions for a split, a class conversion or a repricing; [] for any other entry.
 * @param {Record<string, any>} e ledger entry
 * @param {{ certs: Record<string, any>, classes: { id: string }[] }} held the certificates by id
 * @returns {Record<string, unknown>[]}
 */
export function eventTransactions(e, { certs, classes }) {
  const base = { id: 'tx_' + e.id, date: e.date };
  if (e.type === 'split') {
    return classes.filter((c) => e.classId === 'all' || c.id === e.classId).map((c) => ({
      ...base, object_type: 'TX_STOCK_CLASS_SPLIT', id: `tx_${e.id}_${c.id}`, stock_class_id: c.id,
      split_ratio: { numerator: String(e.numerator), denominator: String(e.denominator) },
    }));
  }
  if (e.type === 'reprice') {
    return [{
      ...base, object_type: 'TX_EQUITY_COMPENSATION_REPRICING', security_id: 'sec_' + e.grantId,
      new_exercise_price: { amount: String(e.strike), currency: 'USD' }, reason_text: e.reason,
    }];
  }
  const made = e.type === 'convert_class' ? certs[e.id] : null;
  if (!made) return []; // not this kind of entry, or the conversion did not take effect
  const rest = certs[e.id + '_r'];
  const issuance = (/** @type {Record<string, any>} */ c, /** @type {string} */ suffix) => ({
    object_type: 'TX_STOCK_ISSUANCE', id: `tx_${e.id}_${suffix}`, date: e.date, security_id: 'sec_' + c.id,
    custom_id: c.label, stakeholder_id: c.holderId, stock_class_id: c.classId,
    share_price: { amount: String(asIssued(c).price ?? 0), currency: 'USD' },
    quantity: String(asIssued(c).shares), security_law_exemptions: [], stock_legend_ids: [],
  });
  return [{
    ...base, object_type: 'TX_STOCK_CONVERSION', security_id: 'sec_' + e.certId, quantity_converted: String(e.shares),
    resulting_security_ids: ['sec_' + made.id], ...(rest ? { balance_security_id: 'sec_' + rest.id } : {}),
  }, issuance(made, 'iss'), ...(rest ? [issuance(rest, 'bal')] : [])];
}

/**
 * The exercise windows a grant or its plan sets. A window with no end has no OCF form and is left out.
 * @param {CompanyData} data
 * @param {{ poolId?: string, exerciseWindow?: ExerciseWindow }} grant
 * @returns {{ reason: string, period: number, period_type: 'DAYS' }[]}
 */
export function exerciseWindows(data, grant) {
  const plan = data.pools.find((p) => p.id === grant.poolId);
  return Object.entries(OCF_REASONS).flatMap(([reason, name]) => {
    const key = /** @type {keyof ExerciseWindow} */ (reason);
    const days = [grant.exerciseWindow, plan?.exerciseWindow]
      .flatMap((w) => [w?.[key], w?.default]).find((d) => d !== undefined);
    return typeof days === 'number' ? [{ reason: name, period: days, period_type: /** @type {const} */ ('DAYS') }] : [];
  });
}

/**
 * The exercise window of an OCF award, or nothing when it states none that can be kept.
 * @param {unknown} windows OCF termination_exercise_windows
 * @returns {{ exerciseWindow?: ExerciseWindow }}
 */
export function windowFromOcf(windows) {
  const names = new Map(Object.entries(OCF_REASONS).map(([reason, name]) => [/** @type {string} */ (name), reason]));
  const list = Array.isArray(windows) ? windows : [];
  const found = list.flatMap((w) => {
    const reason = names.get(w?.reason);
    const days = w?.period_type === 'MONTHS' ? Math.round(Number(w.period) * 30.4) : Number(w?.period);
    return reason && ['DAYS', 'MONTHS'].includes(w.period_type) && Number.isSafeInteger(days) && days >= 0
      && days <= 36600 ? [[reason, days]] : [];
  });
  return found.length ? { exerciseWindow: Object.fromEntries(found) } : {};
}
