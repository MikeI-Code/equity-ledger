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
  return deriveState(data, asOf || todayLocal()).grants.flatMap((g) => (g.windowLapsed && g.windowClosesOn ? [{
    object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', id: 'tx_' + g.id + '_lapse',
    date: addDays(g.windowClosesOn, 1), security_id: 'sec_' + g.id, quantity: String(g.windowLapsed),
    reason_text: 'Exercise window closed: vested options lapsed',
  }] : []));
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
