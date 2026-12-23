// @ts-check
// Reads back the marks this app writes on its own OCF files (ocfMarkers.js): vesting figures, departures, splits and
// the other things OCF states only in part. A file from elsewhere has no marks and is read as before.
import { LEAVING_REASONS, isWindow } from './exerciseWindow.js';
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

/**
 * The tender offer a buyback was marked with, in the ids of the imported records; null when there is none.
 * @param {Row} tx
 * @param {Map<string, string>} classes OCF class id to imported id
 * @returns {Row | null}
 */
export function markedTender(tx, classes) {
  try {
    const offer = JSON.parse(marksOf(tx).tender?.offer || 'null');
    const classId = offer && classes.get(offer.classId);
    return classId && typeof offer.id === 'string' ? { ...offer, classId, holderIds: [] } : null;
  } catch {
    return null;
  }
}

/** The departure a repurchase records with it. */
export function markedRepurchase(/** @type {Row} */ tx) {
  const { tender, left } = marksOf(tx);
  return {
    ...(tender?.id ? { tenderId: tender.id } : {}),
    ...(left ? { terminated: true, terminationReason: left.reason } : {}),
  };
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

/**
 * Ends service again for every security marked as belonging to someone who had left. Entered before any repurchase of
 * the same day, which is how the departure was recorded in the first place.
 * @param {Row[]} entries in date order; changed in place
 * @param {Map<string, { tx: Row, kind: string, entryId: string }>} made securities by OCF id
 * @param {(id: string) => string} mint
 */
export function restoreDepartures(entries, made, mint) {
  for (const { tx, kind, entryId } of made.values()) {
    const m = marksOf(tx).left;
    if (!m || !isDay(m.on) || (kind !== 'grant' && kind !== 'cert')) continue;
    const entry = {
      id: mint(tx.id + '_left'), type: 'terminate', date: m.on,
      ...(kind === 'grant' ? { grantId: entryId } : { certId: entryId }),
      reason: LEAVING_REASONS.includes(m.reason) ? m.reason : 'other',
      ...(isDay(m.until) ? { exercisableUntil: m.until } : {}),
      origin: { format: 'ocf', id: tx.id, object_type: tx.object_type },
    };
    const at = entries.findIndex((e) => e.date > entry.date || (e.date === entry.date && e.type === 'repurchase'));
    entries.splice(at < 0 ? entries.length : at, 0, entry);
  }
}

/** Whether a cancellation only repeats what a departure will do again when the ledger is replayed. */
export const followsFromDeparture = (/** @type {Row} */ tx, /** @type {Row | undefined} */ issuance) => (
  !!marksOf(tx).derived && !!marksOf(issuance).left
);
