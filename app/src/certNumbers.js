// @ts-check
// Certificate numbers. A number, once shown, never changes and is never given out twice.
//
// data.numberedFrom says where the two ways of numbering meet. Entries before it are numbered in date order, as older
// versions did, so an old file shows the numbers it always showed. Entries recorded after it are numbered in the order
// recorded, so a backdated issue takes the next free number instead of renumbering what came after its date.
//
// Saved entries never change, so the numbers can be worked out again from the ledger every time. That needs no replay
// of the whole company per correction: a correction, or a backdated entry, can only change the certificates of the
// securities it touches, and only those entries are replayed, as they read just before and just after it.
//
// This module must not import model.js: model.js imports it and passes the replay in.
import { activeCorrections, META_TYPES } from './corrections.js';

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').RawEntry} Entry */
/** @typedef {{ byId: Map<string, string>, counters: Record<string, number> }} Numbers */
/** @typedef {(data: any) => { id: string, classId: string }[]} Replay every certificate, in the order created */
/** @typedef {{ name?: string, kind?: string, prefix?: string, autoPrefix?: string }} Class */

/** Passed to a replay whose certificate numbers nobody will read, so that none are worked out. */
export const UNNUMBERED = /** @type {Numbers} */ ({ byId: new Map(), counters: {} });

/** The prefix older versions made up from the class name when none was entered. */
const derivedPrefix = (/** @type {Class} */ cls) => (
  cls.kind === 'common' ? 'CS' : 'P' + String(cls.name || '').replace(/[^A-Z]/g, '').slice(0, 2)
);

/**
 * @param {Class} cls
 * @returns {string} the prefix of the class's certificate numbers
 */
export const certPrefix = (cls) => cls.prefix || cls.autoPrefix || derivedPrefix(cls);

/**
 * A class with its made-up prefix written down, so that renaming it later does not renumber its certificates.
 * The prefix entered by a person stays in `prefix`, which screens and exports show.
 * @template {Class} C
 * @param {C} cls
 * @returns {C}
 */
export const withPrefix = (cls) => (
  cls.prefix || cls.autoPrefix ? cls : { ...cls, autoPrefix: derivedPrefix(cls) }
);

/**
 * How many entries of the ledger are numbered in date order. A file that does not say was saved by an older version.
 * @param {Data} data
 * @returns {number}
 */
export function numberedFrom(data) {
  const length = data.ledger?.length || 0;
  const from = data.numberedFrom;
  return Number.isInteger(from) && from >= 0 ? Math.min(from, length) : length;
}

/** Entries that act on securities whatever their date: a sale of the company, new vesting terms, a merge. */
const ANY_DATE = ['change_of_control', 'vesting_amend', 'holder_merge', 'split'];

/** Whether counting certificates as the replay creates them would give a number that is not the lasting one. */
function needsHistory(/** @type {Entry[]} */ ledger, /** @type {number} */ from) {
  let latest = '';
  return ledger.some((e, i) => {
    if (e.type === 'correction' || (i >= from && ANY_DATE.includes(e.type))) return true;
    if (META_TYPES.includes(e.type)) return false;
    if (i >= from && e.date < latest) return true;
    if (e.date > latest) latest = e.date;
    return false;
  });
}

/** Sets of ids that depend on each other. */
function groups() {
  /** @type {Map<string, string>} */
  const parent = new Map();
  const root = (/** @type {string} */ key) => {
    let at = key;
    while (parent.has(at)) {
      const next = /** @type {string} */ (parent.get(at));
      if (parent.has(next)) parent.set(at, /** @type {string} */ (parent.get(next)));
      at = next;
    }
    return at;
  };
  const join = (/** @type {string} */ a, /** @type {string} */ b) => {
    const [x, y] = [root(a), root(b)];
    if (x !== y) parent.set(x, y);
  };
  return { root, join };
}

/** The certificate a balance or new certificate came from is named after the entry that made it. */
const madeBy = (/** @type {string} */ certId) => certId.replace(/_r$/, '');
const holderKey = (/** @type {string} */ id) => 'holder:' + id;
/** The values of an entry, or those a correction gives the entry it replaces. */
const bodyOf = (/** @type {Entry} */ e) => (e.type === 'correction' ? e.entry || {} : e);
const endsEverything = (/** @type {Entry} */ b) => b.holderId && !b.grantId && !b.certId;

/** What each entry is about: the security, and the holders whose departure ends all of theirs. */
function related(/** @type {Entry[]} */ ledger) {
  const { root, join } = groups();
  const byId = new Map(ledger.map((e) => [e.id, e]));
  for (const e of ledger) if (e.type === 'holder_merge') join(holderKey(e.fromId), holderKey(e.toId));
  /** The entry a chain of corrections is about. */
  const subject = (/** @type {Entry} */ e) => {
    let at = e;
    while (at.type === 'correction' && byId.get(at.targetId) && byId.get(at.targetId) !== e) {
      at = /** @type {Entry} */ (byId.get(at.targetId));
    }
    return at;
  };
  const leaving = new Set(ledger.filter((e) => subject(e).type === 'terminate' && endsEverything(bodyOf(e)))
    .map((e) => root(holderKey(bodyOf(e).holderId))));
  for (const e of ledger) {
    const b = bodyOf(e);
    const key = subject(e).id;
    join(e.id, key);
    if (b.certId) join(key, madeBy(String(b.certId)));
    if (b.grantId) join(key, b.grantId);
    for (const holder of [b.holderId, b.toHolderId]) {
      if (holder && leaving.has(root(holderKey(holder)))) join(key, root(holderKey(holder)));
    }
    if (subject(e).type === 'holder_merge') join(key, holderKey(subject(e).fromId));
  }
  return { root, subject };
}

/**
 * For each entry, the positions that have to be replayed to see what it changed.
 * @param {Entry[]} ledger
 * @returns {{ scope: (at: number) => number[], groupOf: (at: number) => string }} positions in the order recorded
 */
function scopes(ledger) {
  const { root, subject } = related(ledger);
  /** A sale of the company or a merge can matter to any security, so they are part of every replay. */
  const shared = /** @type {number[]} */ ([]);
  /** @type {Map<string, number[]>} */
  const members = new Map();
  ledger.forEach((e, i) => {
    if (['change_of_control', 'holder_merge', 'split'].includes(subject(e).type)) shared.push(i);
    else {
      const key = root(e.id);
      if (!members.has(key)) members.set(key, []);
      /** @type {number[]} */ (members.get(key)).push(i);
    }
  });
  const groupOf = (/** @type {number} */ at) => root(ledger[at].id);
  const scope = (/** @type {number} */ at) => {
    if (['change_of_control', 'split'].includes(subject(ledger[at]).type)) return ledger.map((e, i) => i);
    return [...(members.get(groupOf(at)) || []), ...shared].sort((a, b) => a - b);
  };
  return { scope, groupOf };
}

/**
 * Which entries can change the certificates of entries recorded before them: corrections and, among the newer
 * entries, those that act whatever their date and those dated before something they depend on.
 * @type {(ledger: Entry[], from: number, groupOf: (at: number) => string) => boolean[]}
 */
function changers(ledger, from, groupOf) {
  /** @type {Map<string, string>} */
  const latest = new Map();
  return ledger.map((e, i) => {
    if (e.type === 'correction') return true;
    const group = groupOf(i);
    const before = latest.get(group) || '';
    if (e.date > before) latest.set(group, e.date);
    return i >= from && (ANY_DATE.includes(e.type) || e.date < before);
  });
}

/** @typedef {{ turn: number, date: string, at: number, seq: number, classId: string }} Seen */

/** Where a certificate comes in the order, by the position of the entry that made it. */
/** @type {(ledger: Entry[], from: number) => (at: number) => number} */
function turns(ledger, from) {
  const next = new Array(ledger.length);
  let correction = from;
  for (let i = ledger.length - 1; i >= 0; i -= 1) {
    next[i] = correction;
    if (ledger[i].type === 'correction') correction = i;
  }
  // older entries are numbered together, by date, up to the first correction that follows them
  return (at) => (at >= from ? at : Math.min(next[at], from) - 0.5);
}

/**
 * The numbers to use for a ledger that cannot simply be counted through.
 * @param {Data} data
 * @param {Replay} replay
 * @returns {Numbers | null} null when counting certificates as they are created is right
 */
export function keptNumbers(data, replay) {
  const ledger = /** @type {Entry[]} */ (data.ledger || []);
  const from = numberedFrom(data);
  if (!needsHistory(ledger, from)) return null;
  const position = new Map(ledger.map((e, i) => [e.id, i]));
  /** @type {Map<string, Seen>} */
  const seen = new Map();
  /** Notes the certificates that exist in one reading of some entries and were not there before. */
  const note = (/** @type {Entry[]} */ entries, /** @type {(at: number) => number} */ turnOf) => {
    const changed = activeCorrections(entries);
    replay({ ...data, ledger: entries }).forEach((cert, seq) => {
      if (seen.has(cert.id)) return;
      const maker = position.has(cert.id) ? cert.id : madeBy(cert.id);
      const at = /** @type {number} */ (position.get(maker));
      const date = changed.get(maker)?.entry?.date || ledger[at].date;
      seen.set(cert.id, { turn: turnOf(at), date, at, seq, classId: cert.classId });
    });
  };
  const usual = turns(ledger, from);
  const { scope, groupOf } = scopes(ledger);
  changers(ledger, from, groupOf).forEach((changes, i) => {
    if (!changes) return;
    // what it brings into being is numbered when it is recorded, not where the older entry that holds it stands
    const positions = scope(i);
    note(positions.filter((p) => p < i).map((p) => ledger[p]), usual);
    note(positions.filter((p) => p <= i).map((p) => ledger[p]), () => i);
  });
  note(ledger, usual);
  return inOrder(data, seen);
}

/** @type {(data: Data, seen: Map<string, Seen>) => Numbers} */
function inOrder(data, seen) {
  const classes = new Map((data.classes || []).map((/** @type {Entry} */ c) => [c.id, c]));
  /** @type {Numbers} */
  const numbers = { byId: new Map(), counters: {} };
  const order = [...seen].sort(([, a], [, b]) => (
    // dates are YYYY-MM-DD, so plain comparison orders them, and is far quicker than localeCompare
    a.turn - b.turn || (a.date < b.date ? -1 : Number(a.date > b.date)) || a.at - b.at || a.seq - b.seq
  ));
  for (const [id, { classId }] of order) {
    const prefix = certPrefix(/** @type {Class} */ (classes.get(classId) || {}));
    numbers.counters[prefix] = (numbers.counters[prefix] || 0) + 1;
    numbers.byId.set(id, prefix + '-' + numbers.counters[prefix]);
  }
  return numbers;
}
