// @ts-check
// A SAFE or note conversion is two records: the shares issued and the mark that the SAFE converted. Removing or
// changing one of them alone would count the investment twice, or lose it.
import { effectiveLedger } from './corrections.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').RawEntry} Entry */
/** @typedef {{ convert: Entry, issues: Entry[] }} Conversion */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */

/**
 * The first run of neighbouring issues whose shares add up to the number wanted.
 * @param {Entry[]} issues in the order recorded
 * @param {number} shares
 * @returns {Entry[]} empty when there is none
 */
function runAddingUp(issues, shares) {
  let from = 0;
  let sum = 0;
  for (let to = 0; to < issues.length; to += 1) {
    sum += issues[to].shares;
    while (sum > shares && from < to) {
      sum -= issues[from].shares;
      from += 1;
    }
    if (sum === shares) return issues.slice(from, to + 1);
  }
  return [];
}

/** @typedef {Conversion & { at: number }} Placed */

/**
 * Gives conversions recorded before the link existed their certificates: same holder, date and number of shares.
 * A single certificate is matched first; one conversion may also have issued several.
 * @param {Placed[]} groups conversions, the ones with linked issues already filled
 * @param {Entry[]} issues unlinked 'SAFE conversion' issues
 * @param {(group: Placed, issue: Entry) => boolean} fits same holder and date
 */
function matchUnlinked(groups, issues, fits) {
  const free = new Set(issues);
  const waiting = groups.filter((g) => !g.issues.length);
  const take = (/** @type {Placed} */ group, /** @type {Entry[]} */ found) => {
    for (const issue of found) {
      group.issues.push(issue);
      free.delete(issue);
    }
  };
  for (const g of waiting) {
    const single = [...free].find((e) => fits(g, e) && e.shares === g.convert.shares);
    if (single) take(g, [single]);
  }
  for (const g of waiting.filter((w) => !w.issues.length)) {
    take(g, runAddingUp([...free].filter((e) => fits(g, e)), g.convert.shares));
  }
}

/**
 * The conversion an issue belongs to: the first one of its SAFE recorded after it, else the last one before.
 * @param {Entry[]} ledger as stored
 * @returns {Conversion[]}
 */
function conversions(ledger) {
  const holders = new Map(ledger.filter((e) => e.type === 'safe').map((e) => [e.id, e.holderId]));
  const groups = ledger.map((convert, at) => ({ convert, at, issues: /** @type {Entry[]} */ ([]) }))
    .filter((g) => g.convert.type === 'safe_convert');
  /** @type {Entry[]} */
  const unlinked = [];
  ledger.forEach((e, at) => {
    if (e.type !== 'issue') return;
    if (e.safeId) {
      const same = groups.filter((g) => g.convert.safeId === e.safeId);
      (same.find((g) => g.at > at) || same.at(-1))?.issues.push(e);
    } else if (e.source === 'SAFE conversion') unlinked.push(e);
  });
  matchUnlinked(groups, unlinked,
    (g, e) => g.convert.date === e.date && holders.get(g.convert.safeId) === e.holderId);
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
