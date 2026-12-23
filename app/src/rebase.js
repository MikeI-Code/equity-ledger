// @ts-check
// "Keep my version" after someone else saved first. The ledger is append-only, so their entries are never replaced:
// the entries I added go on top of theirs. Everything else is a three-way merge (what I changed wins).
import { canonical } from './ledgerCheck.js';
import { numberedFrom } from './certNumbers.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').RawEntry} Entry */

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => canonical(a) === canonical(b);
/**
 * @param {unknown} v
 * @returns {v is Entry[]}
 */
const hasIds = (v) => Array.isArray(v) && v.every((x) => isObject(x) && x.id !== undefined);

/** @type {(base: Entry[], mine: Entry[], theirs: Entry[]) => Entry[]} */
function mergeRecords(base, mine, theirs) {
  const before = new Map(base.map((r) => [r.id, r]));
  const myNow = new Map(mine.map((r) => [r.id, r]));
  const theirIds = new Set(theirs.map((r) => r.id));
  const out = [];
  for (const record of theirs) {
    const was = before.get(record.id);
    const now = myNow.get(record.id);
    // I removed it and they did not touch it: it stays removed.
    if (was && !now && same(was, record)) continue;
    out.push(now ? merge(was, now, record) : record);
  }
  for (const record of mine) if (!before.has(record.id) && !theirIds.has(record.id)) out.push(record);
  return out;
}

/** @type {(base: any, mine: any, theirs: any) => any} */
function merge(base, mine, theirs) {
  if (same(mine, base)) return theirs;
  if (same(theirs, base)) return mine;
  if (hasIds(mine) && hasIds(theirs)) return mergeRecords(hasIds(base) ? base : [], mine, theirs);
  if (isObject(mine) && isObject(theirs)) {
    const keys = new Set([...Object.keys(theirs), ...Object.keys(mine)]);
    const merged = [...keys].map((k) => /** @type {[string, any]} */ ([k, merge(base?.[k], mine[k], theirs[k])]));
    return Object.fromEntries(merged.filter(([, v]) => v !== undefined));
  }
  return mine;
}

/** Grants and SAFEs store their number (ES-3). Two people can pick the same one, so my unsaved one moves up. */
/** @type {(entry: Entry, used: Set<string>) => Entry} */
function relabel(entry, used) {
  const parts = typeof entry.label === 'string' && entry.label.match(/^(.*?)(\d+)$/);
  if (!parts || !used.has(entry.label)) {
    used.add(entry.label);
    return entry;
  }
  let n = Number(parts[2]);
  while (used.has(parts[1] + n)) n += 1;
  used.add(parts[1] + n);
  return { ...entry, label: parts[1] + n };
}

/**
 * My unsaved changes, put on top of the version saved elsewhere.
 * @param {Data|null} base the version I started from
 * @param {Data|null} mine my copy
 * @param {Data|null} theirs what is saved now
 * @returns {Data|null}
 */
export function rebase(base, mine, theirs) {
  if (!theirs || !mine) return mine || theirs;
  const ledgerOf = (/** @type {Data|null} */ data) => /** @type {Entry[]} */ (data?.ledger || []);
  const known = new Set([...ledgerOf(base), ...ledgerOf(theirs)].map((e) => e.id));
  const used = new Set(ledgerOf(theirs).map((e) => e.label).filter(Boolean));
  const added = ledgerOf(mine).filter((e) => !known.has(e.id)).map((e) => relabel(e, used));
  const merged = merge(base || {}, mine, theirs);
  // where numbering by date ends is theirs: their entries are the saved ones (certNumbers.js)
  // with nothing saved there is nothing of theirs to keep, so my file's numbering stands
  const marked = merged.numberedFrom === undefined ? {}
    : { numberedFrom: numberedFrom(ledgerOf(theirs).length ? theirs : mine) };
  return { ...merged, ...marked, ledger: [...ledgerOf(theirs), ...added] };
}
