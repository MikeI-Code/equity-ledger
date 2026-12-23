// @ts-check
// Reads back the marks this app writes on its own OCF files (ocfMarkers.js): vesting figures, departures, splits and
// the other things OCF states only in part. A file from elsewhere has no marks and is read as before.
import { LEAVING_REASONS, isWindow } from './exerciseWindow.js';
import { isConditions } from './fieldRules.js';
import { marksOf } from './ocfMarkers.js';

/** @typedef {Record<string, any>} Row */

const figure = (/** @type {string | undefined} */ text) => {
  const n = Number(text);
  return text !== undefined && text !== '' && Number.isFinite(n) && n >= 0 ? n : undefined;
};
const isDay = (/** @type {string | undefined} */ text) => /^\d{4}-\d{2}-\d{2}$/.test(text || '');

/**
 * The exact vesting schedule of an issuance, or null when it carries none.
 * @param {Row} tx
 * @returns {{ vestStart: string, months: number, cliffMonths: number, every: number } | null}
 */
export function markedVesting(tx) {
  const m = marksOf(tx).vesting;
  const [months, cliffMonths, every] = [figure(m?.months), figure(m?.cliff), figure(m?.every)];
  if (!m || !isDay(m.start) || months === undefined || cliffMonths === undefined || !every) return null;
  return { vestStart: m.start, months, cliffMonths, every };
}

/** The exercise window an award was marked with, over the one read from the OCF windows. */
export function markedWindow(/** @type {Row} */ tx) {
  try {
    const days = JSON.parse(marksOf(tx).window?.days || 'null');
    return isWindow(days) ? { exerciseWindow: days } : {};
  } catch {
    return {};
  }
}

/**
 * A restricted stock award read back as the award it was, not as plain shares. One that was declined is offered and
 * then declined again, so that it still shows until the day it was.
 * @param {Row} issue the issue entry the OCF issuance reads as
 * @param {Row} tx
 * @param {boolean} refused whether the file cancels it as a declined offer
 * @returns {Row}
 */
export function restrictedAward(issue, tx, refused) {
  if (!marksOf(tx).rsa) return issue;
  const { restricted, price, ...entry } = issue;
  return {
    ...entry, type: 'grant', awardType: 'RSA', optionType: 'RSA', strike: price, label: tx.custom_id || tx.id,
    ...restricted, ...(refused ? { offer: { status: 'offered' } } : {}),
  };
}

const isText = (/** @type {unknown} */ v) => typeof v === 'string' && v.length <= 200;
const isCount = (/** @type {unknown} */ v) => Number.isSafeInteger(v) && Number(v) >= 0;
const json = (/** @type {string | undefined} */ text) => {
  try {
    return JSON.parse(text || 'null');
  } catch {
    return null;
  }
};

/**
 * The tender offer a company buyback was marked with, field by field, in the ids of the imported records. The file is
 * not trusted: an offer is what lets a buyback take vested shares, so one that does not add up is dropped.
 * @param {Row} tx
 * @param {Map<string, string>} classes OCF class id to imported id
 * @returns {Row | null}
 */
export function markedTender(tx, classes) {
  const offer = json(marksOf(tx).tender?.offer);
  const classId = offer && classes.get(offer.classId);
  const sound = classId && isText(offer.id) && offer.id && isText(offer.name ?? '') && offer.buyer === 'company'
    && Number.isFinite(offer.price) && offer.price > 0 && isDay(offer.opensOn) && isDay(offer.closesOn)
    && isCount(offer.maxShares) && isCount(offer.perHolderLimit) && !offer.cancelled;
  if (!sound) return null;
  const { id, name, price, buyer, opensOn, closesOn, maxShares, perHolderLimit } = offer;
  return { id, name: name || 'Tender offer', classId, price, buyer, opensOn, closesOn, maxShares, perHolderLimit,
    holderIds: [] };
}

/**
 * The acceleration terms, conditions and results an award or restricted stock was marked with.
 * @param {Row} tx
 * @returns {{ acceleration: Row, conditions: Row, results: Row[] }} empty where the file says nothing usable
 */
export function markedTerms(tx) {
  const marks = marksOf(tx);
  const terms = json(marks.accel?.terms) || {};
  const conditions = json(marks.conditions?.list);
  const results = json(marks.results?.list);
  const figures = ['accelPct', 'doubleTriggerWindowMonths', 'preWindowMonths']
    .filter((key) => Number.isFinite(terms[key]) && terms[key] >= 0 && terms[key] <= 1200);
  return {
    acceleration: ['single', 'double'].includes(terms.acceleration) ? {
      acceleration: terms.acceleration, ...Object.fromEntries(figures.map((key) => [key, terms[key]])),
      ...(terms.accelIfNotAssumed === true ? { accelIfNotAssumed: true } : {}),
    } : {},
    conditions: isConditions(conditions) ? { conditions } : {},
    results: (Array.isArray(results) ? results : []).filter((r) => r && isDay(r.date) && isText(r.conditionId)
      && Number.isFinite(r.pct) && r.pct >= 0 && r.pct <= 100),
  };
}

/** The departure a repurchase records with it. */
export function markedRepurchase(/** @type {Row} */ tx) {
  const { left } = marksOf(tx);
  return left ? { terminated: true, terminationReason: left.reason } : {};
}

/**
 * Records a split: one entry for a split of every class, though OCF states it class by class.
 * @param {Row} tx
 * @param {{ classId: string, numerator: number, denominator: number }} terms of this class
 * @param {Map<string, Row>} seen split entries already made, by the id they were exported with
 * @param {() => Row} make a new entry with no class terms
 * @returns {Row | null} the new entry, or null when this class was added to one already made
 */
export function splitEntry(tx, terms, seen, make) {
  const m = marksOf(tx).split || {};
  const all = m.all === '1';
  const key = m.id || String(tx.id);
  const known = seen.get(key);
  const entry = known || { ...make(), classId: all ? 'all' : terms.classId };
  seen.set(key, entry);
  for (const field of ['authorizedBefore', 'authorizedAfter', 'parBefore', 'parAfter']) {
    const value = figure(m[field]);
    if (value === undefined) continue;
    entry[field] = all ? { ...entry[field], [terms.classId]: value } : value;
  }
  return known ? null : entry;
}

/** The adjustment a ratio change records, or null for a plain change of ratio. */
export function markedAdjustment(/** @type {Row} */ tx) {
  const m = marksOf(tx).antidilution;
  const [priceBefore, priceAfter] = [figure(m?.before), figure(m?.after)];
  return priceBefore && priceAfter ? { priceBefore, priceAfter } : null;
}

/** How a SAR exercise was paid. */
export function markedSar(/** @type {Row} */ tx) {
  const m = marksOf(tx).sar;
  const fmv = figure(m?.fmv);
  return fmv && (m?.mode === 'cash' || m?.mode === 'shares') ? { fmv, settleIn: m.mode } : null;
}

/** Puts an entry after the others of its day, but ahead of the kinds that depend on it. */
function place(/** @type {Row[]} */ entries, /** @type {Row} */ entry, /** @type {string[]} */ ahead) {
  const at = entries.findIndex((e) => e.date > entry.date || (e.date === entry.date && ahead.includes(e.type)));
  entries.splice(at < 0 ? entries.length : at, 0, entry);
}

const from = (/** @type {Row} */ tx) => ({ format: 'ocf', id: tx.id, object_type: tx.object_type });

/**
 * Enters what OCF states only as its effects, or not at all: sales of the company, the results of performance
 * conditions, and the departure of everyone marked as having left (before any repurchase of the same day, which is how
 * it was recorded in the first place).
 * @param {Row[]} entries in date order; changed in place
 * @param {Map<string, { tx: Row, kind: string, entryId: string }>} made securities by OCF id
 * @param {Row | null | undefined} issuer
 * @param {(id: string) => string} mint
 */
export function restoreEvents(entries, made, issuer, mint) {
  const sales = json(marksOf(issuer).control?.sales);
  for (const sale of Array.isArray(sales) ? sales : []) {
    if (!isDay(sale?.date)) continue;
    place(entries, {
      id: mint('sale_' + sale.date), type: 'change_of_control', date: sale.date,
      ...(typeof sale.acquirerAssumes === 'boolean' ? { acquirerAssumes: sale.acquirerAssumes } : {}),
    }, []);
  }
  for (const { tx, kind, entryId } of made.values()) {
    if (kind !== 'grant') continue;
    for (const { date, conditionId, pct } of markedTerms(tx).results) {
      place(entries, {
        id: mint(`${tx.id}_${conditionId}`), type: 'performance', date, grantId: entryId, conditionId, pct,
        origin: from(tx),
      }, ['exercise', 'settle', 'cash_out', 'forfeit']);
    }
  }
  for (const { tx, kind, entryId } of made.values()) {
    const m = marksOf(tx).left;
    if (!m || !isDay(m.on) || (kind !== 'grant' && kind !== 'cert')) continue;
    place(entries, {
      id: mint(tx.id + '_left'), type: 'terminate', date: m.on,
      ...(kind === 'grant' ? { grantId: entryId } : { certId: entryId }),
      reason: LEAVING_REASONS.includes(m.reason) ? m.reason : 'other',
      ...(isDay(m.until) ? { exercisableUntil: m.until } : {}), origin: from(tx),
    }, ['repurchase']);
  }
}

/** Whether a cancellation only repeats what replaying a departure or a result will do again. */
export function followsFromReplay(/** @type {Row} */ tx, /** @type {Row | undefined} */ issuance) {
  const by = marksOf(tx).derived?.by;
  const marks = marksOf(issuance);
  return by === 'performance' ? !!marks.results : !!by && !!marks.left;
}
