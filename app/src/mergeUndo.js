// @ts-check
// Undoing a stakeholder merge: the record that was merged away returns, with what the merge moved off it.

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
/** @type {(drafts: Entry[], merge: Entry) => Entry[]} */
function returnRows(drafts, merge) {
  const waiting = [...merge.movedRows];
  return drafts.map((set) => ({ ...set, rows: set.rows.map((/** @type {Entry} */ row) => {
    const at = waiting.findIndex((w) => w.setId === set.id && same({ ...w.row, holderId: merge.toId }, row));
    if (at < 0) return row;
    return waiting.splice(at, 1)[0].row;
  }) }));
}

/**
 * The company with a voided merge's record restored. A detail copied to the kept record is taken back only if it still
 * reads as copied. Merges recorded before the details were noted bring back the name alone.
 * @param {Data} data
 * @param {Entry} merge the holder_merge entry
 * @returns {Data}
 */
export function unmerge(data, merge) {
  if (data.stakeholders.some((/** @type {Entry} */ s) => s.id === merge.fromId)) return data;
  const record = merge.removed || { id: merge.fromId, name: merge.fromName, type: 'individual', relationship: '' };
  const restored = data.stakeholders.map((/** @type {Entry} */ s) => {
    if (s.id !== merge.toId || !merge.copied) return s;
    const next = { ...s };
    for (const [key, value] of Object.entries(merge.copied)) if (same(next[key], value)) next[key] = '';
    return next;
  });
  /** @type {Data} */
  const out = { ...data, stakeholders: [...restored, { ...record }] };
  if (merge.movedRows) out.drafts = returnRows(data.drafts || [], merge);
  if (merge.movedPromised && data.promised) {
    out.promised = data.promised.map((/** @type {Entry} */ p) => (
      p.holderId === merge.toId && merge.movedPromised.includes(p.id) ? { ...p, holderId: merge.fromId } : p
    ));
  }
  return out;
}
