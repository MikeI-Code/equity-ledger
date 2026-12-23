// @ts-check
// How what the replay works out, and the newer ledger events, are written to and read from Open Cap Table Format.
import { deriveState, todayLocal, addDays } from './model.js';
import { effectiveLedger } from './corrections.js';
import { mark } from './ocfMarkers.js';
import { closingDate } from './exerciseWindow.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').ExerciseWindow} ExerciseWindow */

/** OCF's names for why service ended. */
const OCF_REASONS = /** @type {const} */ ({
  without_cause: 'INVOLUNTARY_OTHER', good_reason: 'VOLUNTARY_GOOD_CAUSE', for_cause: 'INVOLUNTARY_WITH_CAUSE',
  resignation: 'VOLUNTARY_OTHER', death: 'INVOLUNTARY_DEATH', disability: 'INVOLUNTARY_DISABILITY',
});

/**
 * Vested units that lapsed when an exercise window closed. Units a later sale sped up have a window of their own,
 * so one award can lapse twice.
 * @param {CompanyData} data
 * @param {string} [asOf]
 * @returns {Record<string, unknown>[]}
 */
export function lapseTransactions(data, asOf) {
  const day = asOf || todayLocal();
  const state = deriveState(data, day);
  const lapsedOn = (/** @type {string} */ id, /** @type {string} */ date) => (
    deriveState(data, date).grants.find((x) => x.id === id)?.windowLapsed || 0
  );
  return state.grants.flatMap((/** @type {Record<string, any>} */ g) => {
    if (!g.windowLapsed || !g.windowClosesOn) return [];
    const lapse = (/** @type {string} */ id, /** @type {string} */ date, /** @type {number} */ units) => (units > 0 ? [{
      object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', id, date, security_id: 'sec_' + g.id,
      quantity: String(units), reason_text: 'Exercise window closed: vested options lapsed',
      comments: [mark('derived', { by: 'lapse' })],
    }] : []);
    const later = g.accelerated && g.accelDate > g.terminatedOn
      ? closingDate(g, data.pools.find((p) => p.id === g.poolId),
        { date: g.accelDate, reason: g.terminationReason, exercisableUntil: g.exercisableUntil }) : '';
    // counted in the shares of the day it lapsed, not of today: a later split is exported on its own
    const first = addDays(g.windowClosesOn, 1);
    const second = later > g.windowClosesOn && later < day ? addDays(later, 1) : '';
    return [
      ...lapse(`tx_${g.id}_lapse`, first, lapsedOn(g.id, first)),
      ...(second ? lapse(`tx_${g.id}_lapse_sale`, second, lapsedOn(g.id, second) - lapsedOn(g.id, later)) : []),
    ];
  });
}

/**
 * Awards whose offer was declined or ran out: OCF knows them as cancellations.
 * @param {CompanyData} data
 * @param {string} [asOf]
 * @returns {Record<string, unknown>[]}
 */
export function refusalTransactions(data, asOf) {
  const state = deriveState(data, asOf || todayLocal());
  const refused = [
    ...state.grants.filter((g) => g.refused),
    ...state.rsaAwards.filter((a) => a.offerStatus === 'declined' || a.offerStatus === 'expired'),
  ];
  return refused.map((/** @type {Record<string, any>} */ g) => {
    const date = g.offer.decidedOn || (g.offerStatus === 'expired' ? addDays(g.offer.expiresOn, 1) : g.date);
    // restricted stock is a certificate in OCF, not a plan security
    const stock = state.rsaAwards.includes(/** @type {any} */ (g));
    // counted in the shares of that day: a later split is exported on its own
    const then = stock ? null : deriveState(data, date).grants.find((x) => x.id === g.id);
    return {
      object_type: stock ? 'TX_STOCK_CANCELLATION' : 'TX_EQUITY_COMPENSATION_CANCELLATION',
      id: 'tx_' + g.id + '_refused', date, security_id: 'sec_' + g.id,
      quantity: String(then?.refused || (stock ? g.shares : g.refused)),
      reason_text: g.offerStatus === 'expired' ? 'Offer expired' : 'Offer declined',
      ...(stock ? { comments: [mark('refused')] } : {}),
    };
  });
}

/**
 * The entries OCF can describe: nothing about phantom units, which are not securities.
 * @param {Record<string, any>[]} entries
 * @returns {Record<string, any>[]}
 */
export function securityEntries(entries) {
  const phantom = new Set(entries.filter((e) => e.type === 'grant'
    && String(e.awardType || e.optionType).toUpperCase() === 'PHANTOM').map((e) => e.id));
  return entries.filter((e) => !phantom.has(e.id) && !phantom.has(e.grantId));
}

/**
 * The awards a departure ended, as one departure each: it may name one award, or a holder and so every award they had
 * then that an earlier departure had not already ended.
 * @param {CompanyData} data
 * @param {Record<string, any>[]} events the ledger in date order
 * @param {Record<string, any>} e the terminate entry
 * @returns {Record<string, any>[]}
 */
export function departedGrants(data, events, e) {
  if (e.grantId) return [e];
  if (!e.holderId || e.certId) return [];
  const before = events.slice(0, events.indexOf(e));
  return deriveState({ ...data, ledger: /** @type {any} */ (before) }, e.date).grants
    .filter((g) => g.holderId === e.holderId && !g.terminatedOn).map((g) => ({ ...e, grantId: g.id }));
}

/**
 * The day the ledger cancels what a departure ends. Usually the day of the departure. Under a double trigger the
 * unvested units wait for a sale: they are settled on the day of the sale, or the day after the wait ends without one.
 */
function settledOn(/** @type {CompanyData} */ data, /** @type {Record<string, any>} */ e) {
  const until = deriveState(data, e.date).grants.find((g) => g.id === e.grantId)?.pendingUntil;
  if (!until) return String(e.date);
  const sale = deriveState(data, until).changesOfControl.find((c) => c.date > e.date);
  return sale ? sale.date : addDays(until, 1);
}

/**
 * Units of a grant that ending service cancelled, and when: the ledger read with and without the departure, so that
 * splits, results, early exercises, forfeits and acceleration are all counted.
 * @param {CompanyData} data
 * @param {Record<string, any>} e the terminate entry
 * @param {string} [asOf] what is still waiting on this day has not been cancelled
 * @returns {{ date: string, units: number }} units is 0 when nothing was cancelled by then
 */
export function cancelledByDeparture(data, e, asOf) {
  const date = settledOn(data, e);
  // only a settlement put off by the wait can be still to come; other departures are written as recorded
  if (date > e.date && date > (asOf || todayLocal())) return { date, units: 0 };
  const ledger = /** @type {Record<string, any>[]} */ (effectiveLedger(data));
  const at = (/** @type {Record<string, any>[]} */ entries) => deriveState(
    { ...data, ledger: /** @type {any} */ (entries) }, date,
  ).grants.find((g) => g.id === e.grantId)?.cancelled || 0;
  return { date, units: at(ledger) - at(ledger.filter((x) => x.id !== e.id)) };
}

/**
 * The cancellation of an option's unvested units when a repurchase of its early-exercised shares is also the departure.
 * Nothing when the repurchase does not say service ended, or the departure is recorded already.
 * @param {CompanyData} data
 * @param {Record<string, any>} e the repurchase entry
 * @param {string | undefined} grantId the option the shares were bought from
 * @param {string} [asOf]
 * @returns {Record<string, unknown>[]}
 */
export function sourceCancellations(data, e, grantId, asOf) {
  if (!e.terminated || !grantId) return [];
  const gone = cancelledByDeparture(data, { id: e.id, date: e.date, grantId }, asOf);
  if (!(gone.units > 0)) return [];
  return [{
    object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', id: `tx_${e.id}_${grantId}`, date: gone.date,
    security_id: 'sec_' + grantId, quantity: String(gone.units),
    reason_text: 'Service ended: unvested options cancelled', comments: [mark('derived', { by: 'departure' })],
  }];
}

/** The OCF kind of a plan award, and the price field that goes with it. */
export function compensationOf(
  /** @type {Record<string, any>} */ e, /** @type {(n: number) => object} */ money,
) {
  const award = e.awardType || e.optionType;
  const price = money(e.strike || 0);
  if (award === 'RSU') return { compensation_type: 'RSU' };
  if (award === 'SAR') return { compensation_type: e.settleIn === 'shares' ? 'SSAR' : 'CSAR', base_price: price };
  const kind = e.optionType || award;
  const option = kind === 'ISO' || kind === 'NSO' ? `OPTION_${kind}` : 'OPTION';
  return { compensation_type: option, exercise_price: price };
}

/** How an exercise was made, in the comment OCF allows, so that importing the file keeps it. */
export function exerciseComment(/** @type {Record<string, any> | undefined} */ x, /** @type {boolean} */ returned) {
  if (x?.method === 'net') return { comments: [`net_exercise fmv=${x.fmv} returned=${returned ? 1 : 0}`] };
  return x?.early ? { comments: ['early_exercise'] } : {};
}

/**
 * A net exercise or cash-out read back from such a comment.
 * @param {unknown} comments
 * @returns {{ net?: { fmv: number, returned: boolean }, early?: boolean,
 *   cashOut?: { pricePerUnit: number, amount: number } }}
 */
export function fromComments(comments) {
  const text = Array.isArray(comments) ? comments.join('\n') : '';
  const net = /^net_exercise fmv=([\d.]+) returned=([01])$/m.exec(text);
  const paid = /^cash_out price=([\d.]+) amount=([\d.]+)$/m.exec(text);
  return {
    ...(net ? { net: { fmv: Number(net[1]), returned: net[2] === '1' } } : {}),
    ...(/^early_exercise$/m.test(text) ? { early: true } : {}),
    ...(paid ? { cashOut: { pricePerUnit: Number(paid[1]), amount: Number(paid[2]) } } : {}),
  };
}

/** A certificate's number and price on the day it was issued, before any later split. */
export const asIssued = (/** @type {Record<string, any>} */ c) => (c.issued?.id === c.id ? c.issued : c);

/**
 * A buyback by the company (a repurchase of unvested stock, or a tender offer), with what the holder keeps.
 * @param {Record<string, any>} e the repurchase entry
 * @param {{ certs: Record<string, any>, repurchases: Record<string, any>[], offers?: Record<string, any>[] }} held
 * @param {string} currency the company's reporting currency
 * @returns {Record<string, unknown>[]} [] when the repurchase did not take effect
 */
export function repurchaseTransactions(e, { certs, repurchases, offers = [] }, currency) {
  const done = repurchases.find((r) => r.id === e.id);
  if (!done) return [];
  const kept = certs[e.id + '_r'];
  // a tender offer buys shares that are the holder's own; a departure may be recorded with the repurchase
  const marks = [
    // the offer goes along: a save that adds to a company refuses a buyback of vested stock without one
    ...(e.tenderId ? [mark('tender', { id: e.tenderId, offer: offers.find((o) => o.id === e.tenderId) })] : []),
    ...(e.terminated ? [mark('left', { on: e.date, reason: e.terminationReason || 'other' })] : []),
  ];
  const out = [{
    object_type: 'TX_STOCK_REPURCHASE', id: 'tx_' + e.id, date: e.date, security_id: 'sec_' + e.certId,
    quantity: String(done.shares), price: { amount: String(done.price), currency },
    ...(kept ? { balance_security_id: 'sec_' + kept.id } : {}), ...(marks.length ? { comments: marks } : {}),
  }];
  if (!kept) return out;
  return [...out, {
    object_type: 'TX_STOCK_ISSUANCE', id: `tx_${e.id}_bal`, date: e.date, security_id: 'sec_' + kept.id,
    custom_id: kept.label, stakeholder_id: kept.holderId, stock_class_id: kept.classId,
    share_price: { amount: String(asIssued(kept).price ?? 0), currency }, quantity: String(asIssued(kept).shares),
    security_law_exemptions: [], stock_legend_ids: [], comments: ['Balance after repurchase'],
  }];
}

/** A figure a split gives for one class: by class id, or bare when only that class is split. */
const forClass = (/** @type {Record<string, any>} */ e, /** @type {any} */ values, /** @type {string} */ id) => {
  if (values && typeof values === 'object') return values[id];
  return e.classId === 'all' ? undefined : values;
};

/**
 * The OCF transactions for a split, a class conversion or a repricing; [] for any other entry.
 * @param {Record<string, any>} e ledger entry
 * @param {{ certs: Record<string, any>, classes: { id: string, conversionRatio?: number }[] }} held the certificates by
 *   id, and the classes as they stand just after this entry
 * @param {string} [currency] the company's reporting currency
 * @returns {Record<string, unknown>[]}
 */
export function eventTransactions(e, { certs, classes }, currency = 'USD') {
  const base = { id: 'tx_' + e.id, date: e.date };
  const cancel = (/** @type {number} */ quantity, /** @type {string} */ why) => ({
    ...base, object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', security_id: 'sec_' + e.grantId,
    quantity: String(quantity), reason_text: why,
  });
  if (e.type === 'cash_out') {
    return [{
      ...cancel(e.units, `Vested units cashed out for ${e.amount}`),
      comments: [`cash_out price=${e.pricePerUnit} amount=${e.amount}`],
    }];
  }
  if (e.type === 'split') {
    return classes.filter((c) => e.classId === 'all' || c.id === e.classId).map((c) => ({
      ...base, object_type: 'TX_STOCK_CLASS_SPLIT', id: `tx_${e.id}_${c.id}`, stock_class_id: c.id,
      split_ratio: { numerator: String(e.numerator), denominator: String(e.denominator) },
      // OCF splits one class at a time and has no place for the figures the split restated
      comments: [mark('split', {
        id: e.id, all: e.classId === 'all' ? 1 : undefined,
        authorizedBefore: forClass(e, e.authorizedBefore, c.id),
        authorizedAfter: forClass(e, e.authorizedAfter, c.id),
        parBefore: forClass(e, e.parBefore, c.id), parAfter: forClass(e, e.parAfter, c.id),
      })],
    }));
  }
  if (e.type === 'anti_dilution') {
    const cls = classes.find((c) => c.id === e.classId);
    if (!cls) return [];
    // the class's ratio after the change, as the replay has it: splits and earlier adjustments are part of it
    return [{
      ...base, object_type: 'TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT', stock_class_id: e.classId,
      comments: [mark('antidilution', { before: e.priceBefore, after: e.priceAfter })],
      new_ratio_conversion_mechanism: {
        type: 'RATIO_CONVERSION', ratio: { numerator: String(cls.conversionRatio || 1), denominator: '1' },
        conversion_price: { amount: String(e.priceAfter), currency }, rounding_type: 'FLOOR',
      },
    }];
  }
  if (e.type === 'reprice') {
    return [{
      ...base, object_type: 'TX_EQUITY_COMPENSATION_REPRICING', security_id: 'sec_' + e.grantId,
      new_exercise_price: { amount: String(e.strike), currency }, reason_text: e.reason,
    }];
  }
  const made = e.type === 'convert_class' ? certs[e.id] : null;
  if (!made) return []; // not this kind of entry, or the conversion did not take effect
  const rest = certs[e.id + '_r'];
  const issuance = (/** @type {Record<string, any>} */ c, /** @type {string} */ suffix) => ({
    object_type: 'TX_STOCK_ISSUANCE', id: `tx_${e.id}_${suffix}`, date: e.date, security_id: 'sec_' + c.id,
    custom_id: c.label, stakeholder_id: c.holderId, stock_class_id: c.classId,
    share_price: { amount: String(asIssued(c).price ?? 0), currency },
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
