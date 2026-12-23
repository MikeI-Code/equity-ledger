// @ts-check
// A SAFE or note conversion is two records: the shares issued and the mark that the SAFE converted. Removing or
// changing one of them alone would count the investment twice, or lose it.
import { effectiveLedger } from './corrections.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').RawEntry} Entry */
/** @typedef {{ convert: Entry, issues: Entry[] }} Conversion */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */

/**
 * The conversion an issue belongs to: the first one of its SAFE recorded after it, else the last one before.
 * Issues recorded before the link existed are matched by holder, date and number of shares, one to one.
 * @param {Entry[]} ledger as stored
 * @returns {Conversion[]}
 */
function conversions(ledger) {
  const holders = new Map(ledger.filter((e) => e.type === 'safe').map((e) => [e.id, e.holderId]));
  const groups = ledger.map((convert, at) => ({ convert, at, issues: /** @type {Entry[]} */ ([]) }))
    .filter((g) => g.convert.type === 'safe_convert');
  const unlinked = new Set(groups);
  ledger.forEach((e, at) => {
    if (e.type !== 'issue') return;
    if (e.safeId) {
      const same = groups.filter((g) => g.convert.safeId === e.safeId);
      (same.find((g) => g.at > at) || same.at(-1))?.issues.push(e);
    } else if (e.source === 'SAFE conversion') {
      const match = [...unlinked].find((g) => g.convert.date === e.date && g.convert.shares === e.shares
        && holders.get(g.convert.safeId) === e.holderId && !g.issues.length);
      if (!match) return;
      match.issues.push(e);
      unlinked.delete(match);
    }
  });
  return groups.filter((g) => g.issues.length);
}

/** How a conversion reads once corrections are applied. */
/** @type {(data: Data) => (group: Conversion) => { half: boolean, whole: boolean, agrees: boolean }} */
function reader(data) {
  const now = new Map(effectiveLedger(data).map((e) => [e.id, e]));
  return ({ convert, issues }) => {
    const present = [convert, ...issues].filter((e) => now.has(e.id)).length;
    const whole = present === issues.length + 1;
    const c = now.get(convert.id);
    const rows = issues.map((i) => now.get(i.id));
    const holder = now.get(c?.safeId)?.holderId;
    const agrees = whole && rows.reduce((sum, i) => sum + i?.shares, 0) === c?.shares
      && rows.every((i) => i?.date === c?.date && i?.holderId === holder);
    return { half: present > 0 && !whole, whole, agrees };
  };
}

/**
 * Conversions that the change leaves half done.
 * @param {Data} previous
 * @param {Data} next
 * @returns {Problem[]}
 */
export function conversionProblems(previous, next) {
  const was = reader(previous);
  const is = reader(next);
  return conversions(/** @type {Entry[]} */ (next.ledger || [])).filter((group) => {
    const before = was(group);
    const after = is(group);
    return (after.half && !before.half) || (before.agrees && after.whole && !after.agrees);
  }).map(({ convert }) => ({
    code: 'half_conversion',
    message: `The SAFE conversion dated ${convert.date} and the shares it issued go together. Remove both, then record `
      + 'the conversion again if it should stand.',
    entryId: convert.id,
  }));
}

/**
 * The entries that have to be removed together with this one, itself included.
 * @param {Data} data
 * @param {string} id
 * @returns {string[]} ids in the order recorded
 */
export function conversionPartners(data, id) {
  const group = conversions(/** @type {Entry[]} */ (data.ledger || []))
    .find((g) => g.convert.id === id || g.issues.some((i) => i.id === id));
  if (!group) return [id];
  const live = new Set(effectiveLedger(data).map((e) => e.id));
  return [...group.issues, group.convert].map((e) => e.id).filter((x) => x === id || live.has(x));
}
