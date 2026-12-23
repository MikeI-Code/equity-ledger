// @ts-check
// Corrections to a saved ledger. Saved entries are never edited or removed: a later entry says what changed.
//   { type: 'correction', targetId, action: 'replace' | 'void', entry?, reason }
//   { type: 'holder_merge', fromId, toId, fromName }   two stakeholder records that are one person
// effectiveLedger() is what every calculation reads; the stored ledger is what the history view shows.
// Which correction wins is decided by the order entries were recorded in (their position in the ledger), never by date,
// and a correction can only name an entry recorded before it, so there can be no cycles.
// This module must not import model.js: model.js imports it.

/** @typedef {import('./types.js').RawEntry} Entry */

/** Entry types that only change how other entries are read. */
export const META_TYPES = ['correction', 'holder_merge'];

/** Fields of an entry that a replacement cannot change. */
const FIXED = ['id', 'type', 'recorded', 'by'];

/** How many times the corrections of a ledger have been worked out; a test counts it for each page. */
export const correctionReads = { total: 0 };

/**
 * The correction in force for every entry that has one.
 * @param {Entry[]} ledger
 * @returns {Map<string, Entry>} target id -> the correction that applies to it
 */
export function activeCorrections(ledger) {
  correctionReads.total += 1;
  const inForce = new Map();
  const position = new Map();
  ledger.forEach((e, i) => { if (!position.has(e.id)) position.set(e.id, i); });
  // Backwards, so that what later entries did to a correction is known before the correction is read.
  for (let i = ledger.length - 1; i >= 0; i -= 1) {
    const e = ledger[i];
    if (e.type !== 'correction') continue;
    const onThis = inForce.get(e.id);
    if (onThis && onThis.action === 'void') continue;
    const body = onThis ? { ...e, ...onThis.entry, id: e.id, type: e.type, targetId: e.targetId } : e;
    const earlier = position.has(body.targetId) && position.get(body.targetId) < i;
    if (earlier && !inForce.has(body.targetId)) inForce.set(body.targetId, body);
  }
  return inForce;
}

/**
 * An entry as replaced by a correction.
 * @param {Entry} original
 * @param {Entry} correction
 * @returns {Entry}
 */
function replaced(original, correction) {
  const next = { ...correction.entry };
  for (const key of FIXED) {
    if (original[key] === undefined) delete next[key];
    else next[key] = original[key];
  }
  next.date = next.date || original.date;
  next.correctedBy = correction.id;
  return next;
}

/**
 * Stakeholder id -> the id it has been merged into (following later merges).
 * @param {Entry[]} ledger
 * @param {Map<string, Entry>} inForce
 * @returns {Map<string, string>}
 */
function mergedIds(ledger, inForce) {
  const direct = new Map();
  for (const e of ledger) {
    if (e.type !== 'holder_merge' || inForce.get(e.id)?.action === 'void') continue;
    if (e.fromId !== e.toId) direct.set(e.fromId, e.toId);
  }
  const final = new Map();
  for (const from of direct.keys()) {
    const seen = new Set([from]);
    let to = /** @type {string} */ (direct.get(from));
    while (direct.has(to) && !seen.has(to)) {
      seen.add(to);
      to = direct.get(to);
    }
    final.set(from, to);
  }
  return final;
}

/** @param {{ledger?: Entry[]}} data @returns {Map<string, string>} merged id -> the record it is now */
function mergesInForce(data) {
  const ledger = data.ledger || [];
  return mergedIds(ledger, activeCorrections(ledger));
}

/**
 * The stakeholder a record is today: itself, or the one it was merged into. Undone merges do not count.
 * This and sameHolder are the only answers to "who is this"; portal rows keep the id they were written under.
 * @param {{ledger?: Entry[]}} data
 * @param {string} holderId
 * @returns {string}
 */
export function keptHolder(data, holderId) {
  return mergesInForce(data).get(holderId) || holderId;
}

/**
 * Every stakeholder id that is one person today: the kept record and all merged into it, in either direction.
 * @param {{ledger?: Entry[]}} data
 * @param {string} holderId
 * @returns {Set<string>} always holds holderId
 */
export function sameHolder(data, holderId) {
  const merged = mergesInForce(data);
  const kept = merged.get(holderId) || holderId;
  return new Set([holderId, kept, ...[...merged].filter(([, to]) => to === kept).map(([from]) => from)]);
}

/**
 * An entry with merged stakeholder ids replaced by the ids kept.
 * @param {Entry} e
 * @param {Map<string, string>} merged
 * @returns {Entry}
 */
function withKeptHolders(e, merged) {
  const holder = merged.get(e.holderId);
  const to = merged.get(e.toHolderId);
  if (!holder && !to) return e;
  return { ...e, ...(holder ? { holderId: holder } : {}), ...(to ? { toHolderId: to } : {}) };
}

/**
 * The ledger as it reads today: voided entries left out, replaced entries substituted (same id and place) and merged
 * stakeholders resolved. Corrections and merges themselves are not in the result.
 * @template {Entry} E
 * @param {{ledger?: E[]}} data
 * @returns {E[]} the stored array itself when nothing was corrected, so callers must not mutate it
 */
export function effectiveLedger(data) {
  const ledger = data.ledger || [];
  if (!ledger.some((e) => META_TYPES.includes(e.type))) return ledger;
  const inForce = activeCorrections(ledger);
  const merged = mergedIds(ledger, inForce);
  /** @type {E[]} */
  const out = [];
  for (const e of ledger) {
    if (META_TYPES.includes(e.type)) continue;
    const c = inForce.get(e.id);
    if (c?.action === 'void') continue;
    out.push(/** @type {E} */ (withKeptHolders(c ? replaced(e, c) : e, merged)));
  }
  return out;
}

/**
 * Name of a stakeholder record that was merged away, for history screens.
 * @param {{ledger?: Entry[]}} data
 * @param {string} id
 * @returns {string} '' when the id was never merged
 */
export function mergedName(data, id) {
  return (data.ledger || []).find((e) => e.type === 'holder_merge' && e.fromId === id)?.fromName || '';
}

/**
 * An entry and every correction made to it (and to those corrections), in the order recorded.
 * @param {{ledger?: Entry[]}} data
 * @param {string} id
 * @returns {Entry[]}
 */
export function entryHistory(data, id) {
  const ids = new Set([id]);
  const out = [];
  for (const e of data.ledger || []) {
    if (e.id === id) out.push(e);
    else if (e.type === 'correction' && ids.has(e.targetId)) {
      ids.add(e.id);
      out.push(e);
    }
  }
  return out;
}

/**
 * Whether an entry has been removed by a correction.
 * @param {{ledger?: Entry[]}} data
 * @param {string} id
 * @returns {boolean}
 */
export const isVoided = (data, id) => activeCorrections(data.ledger || []).get(id)?.action === 'void';

/**
 * The entry 'Undo last recorded' voids: the latest one that is still in force. A void is never picked, so pressing it
 * twice goes further back instead of bringing the first entry back.
 * @param {{ledger?: Entry[]}} data
 * @returns {Entry|null}
 */
export function lastUndoable(data) {
  const ledger = data.ledger || [];
  const inForce = activeCorrections(ledger);
  for (let i = ledger.length - 1; i >= 0; i -= 1) {
    const e = ledger[i];
    const isVoid = e.type === 'correction' && e.action === 'void';
    if (!isVoid && inForce.get(e.id)?.action !== 'void') return e;
  }
  return null;
}
