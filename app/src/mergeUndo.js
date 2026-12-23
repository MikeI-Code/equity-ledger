// @ts-check
// Undoing a stakeholder merge: the record that was merged away returns, with what the merge moved off it.

import { activeCorrections } from './corrections.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').RawEntry} Entry */

const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What a merge has to note so that it can be undone.
 * @param {Data} data the company before the merge
 * @param {Entry} keep
 * @param {Entry} drop
 * @param {Entry} merged the kept record after blank details were copied to it
 * @returns {{ removed: Entry, copied: Record<string, unknown>, movedPromised: string[],
 *   movedRows: { setId: string, row: Entry }[] }}
 */
export function mergeNotes(data, keep, drop, merged) {
  return {
    removed: { ...drop },
    copied: Object.fromEntries(Object.entries(merged).filter(([key, value]) => !same(value, keep[key]))),
    movedPromised: (data.promised || []).filter((/** @type {Entry} */ p) => p.holderId === drop.id)
      .map((/** @type {Entry} */ p) => p.id),
    movedRows: (data.drafts || []).flatMap((/** @type {Entry} */ set) => set.rows
      .filter((/** @type {Entry} */ row) => row.holderId === drop.id)
      .map((/** @type {Entry} */ row) => ({ setId: set.id, row }))),
  };
}

/** Draft rows have no ids, so a moved row is found by what it says; each note takes back one row. */
/** @type {(drafts: Entry[], merge: Entry, liveId: string) => Entry[]} */
function returnRows(drafts, merge, liveId) {
  const waiting = [...merge.movedRows];
  return drafts.map((set) => ({ ...set, rows: set.rows.map((/** @type {Entry} */ row) => {
    const at = waiting.findIndex((w) => w.setId === set.id && same({ ...w.row, holderId: liveId }, row));
    if (at < 0) return row;
    return waiting.splice(at, 1)[0].row;
  }) }));
}

/**
 * The merges that carried the kept record further on, in order: B into C after A into B.
 * @param {Entry[]} merges merges still in force
 * @param {string} id the record the undone merge kept
 * @returns {Entry[]}
 */
function laterMerges(merges, id) {
  const hops = [];
  let at = id;
  for (const merge of merges) {
    if (merge.fromId !== at) continue;
    hops.push(merge);
    at = merge.toId;
  }
  return hops;
}

/** Blanks the details of a record that still read as the given merge copied them. */
/** @type {(record: Entry, copied: Record<string, unknown>) => Entry} */
function without(record, copied) {
  const next = { ...record };
  for (const [key, value] of Object.entries(copied)) if (same(next[key], value)) next[key] = '';
  return next;
}

/**
 * The record as it comes back: without details it had only got from a merge that has been undone since.
 * @param {Entry[]} undone voided merges
 * @param {Entry} record
 * @returns {Entry}
 */
const restoredRecord = (undone, record) => (
  undone.filter((m) => m.toId === record.id && m.copied).reduce((next, m) => without(next, m.copied), { ...record })
);

/**
 * The company with a voided merge's record restored. A detail copied to the kept record is taken back only if it still
 * reads as copied; if that record was merged on, from the record it now is, provided each merge carried the detail.
 * Merges recorded before the details were noted bring back the name alone.
 * @param {Data} data
 * @param {Entry} merge the holder_merge entry
 * @returns {Data}
 */
export function unmerge(data, merge) {
  if (data.stakeholders.some((/** @type {Entry} */ s) => s.id === merge.fromId)) return data;
  const ledger = /** @type {Entry[]} */ (data.ledger || []);
  const corrections = activeCorrections(ledger);
  const isVoid = (/** @type {Entry} */ e) => corrections.get(e.id)?.action === 'void';
  const merges = ledger.filter((e) => e.type === 'holder_merge' && e.id !== merge.id);
  const at = ledger.findIndex((e) => e.id === merge.id);
  const later = ledger.slice(at + 1).filter((e) => e.type === 'holder_merge' && !isVoid(e));
  const hops = laterMerges(later, merge.toId);
  // a merge undone before this one was made had already been taken back out of what this one noted
  const undoneSince = merges.filter((m) => isVoid(m) && ledger.indexOf(corrections.get(m.id) || m) > at);
  const liveId = hops.length ? hops[hops.length - 1].toId : merge.toId;
  const carried = Object.fromEntries(Object.entries(merge.copied || {})
    .filter(([key, value]) => hops.every((hop) => same(hop.copied?.[key], value))));
  const record = merge.removed || { id: merge.fromId, name: merge.fromName, type: 'individual', relationship: '' };
  const kept = data.stakeholders.map((/** @type {Entry} */ s) => (s.id === liveId ? without(s, carried) : s));
  /** @type {Data} */
  const out = { ...data, stakeholders: [...kept, restoredRecord(undoneSince, record)] };
  if (merge.movedRows) out.drafts = returnRows(data.drafts || [], merge, liveId);
  if (merge.movedPromised && data.promised) {
    out.promised = data.promised.map((/** @type {Entry} */ p) => (
      p.holderId === liveId && merge.movedPromised.includes(p.id) ? { ...p, holderId: merge.fromId } : p
    ));
  }
  return out;
}
