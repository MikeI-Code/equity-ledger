// @ts-check
// Events that change what is already held: a stock split, preferred shares converting to another class and a new
// exercise price. model.js applies them while it replays the ledger, in date order, so a date before one of them
// shows the old numbers and voiding it restores them. This module must not import model.js.
import { effectiveLedger } from './corrections.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').SplitEntry} SplitEntry */
/** @typedef {Record<string, any>} Row */

/** Whether a split covers a class. */
export const covers = (/** @type {Row} */ split, /** @type {string} */ classId) => (
  split.classId === 'all' || split.classId === classId
);

const times = (/** @type {number} */ n, /** @type {Row} */ split) => (
  Math.floor((n * split.numerator) / split.denominator)
);
const per = (/** @type {number} */ price, /** @type {Row} */ split) => (
  Number(((price * split.denominator) / split.numerator).toPrecision(12))
);
const usable = (/** @type {Row} */ s) => (
  Number.isSafeInteger(s.numerator) && s.numerator > 0 && Number.isSafeInteger(s.denominator) && s.denominator > 0
);

/**
 * How many shares of a class (common unless named) one share of an earlier date has become.
 * @param {CompanyData} data
 * @param {string} after a value or price dated this day
 * @param {string} upTo expressed in the shares of this day
 * @param {string} [classId]
 * @returns {number}
 */
export function splitFactor(data, after, upTo, classId) {
  const entries = /** @type {Row[]} */ (data.ledger || []);
  const mayHaveOne = entries.some((e) => e.type === 'split' || e.entry?.type === 'split');
  if (!mayHaveOne) return 1;
  const of = classId || data.classes.find((c) => c.kind === 'common')?.id;
  return /** @type {Row[]} */ (effectiveLedger(data))
    .filter((e) => e.type === 'split' && e.date > after && e.date <= upTo && of && covers(e, of)
      && usable(e))
    .reduce((factor, e) => (factor * e.numerator) / e.denominator, 1);
}

/** A value the entry gives for one class: by class id, or bare when only that class is split. */
const given = (/** @type {Row} */ split, /** @type {any} */ values, /** @type {string} */ id) => {
  if (values && typeof values === 'object') return values[id];
  return split.classId === 'all' ? undefined : values;
};

/**
 * Takes a new authorized number or par from the split, unless the class record has been changed since the split was
 * entered: then the record is the newer statement and stands.
 */
function restate(/** @type {Row} */ cls, /** @type {string} */ field, /** @type {Row} */ terms) {
  const value = given(terms.split, terms.after, cls.id);
  if (value != null && (cls[field] ?? null) === (given(terms.split, terms.before, cls.id) ?? null)) cls[field] = value;
}

/** The terms of each class after a split. The company's own records keep the terms as first entered. */
function splitClasses(/** @type {Row[]} */ classes, /** @type {Row} */ split) {
  const ratio = split.numerator / split.denominator;
  const all = split.classId === 'all';
  const common = classes.find((c) => c.kind === 'common');
  const chosen = classes.find((c) => c.id === split.classId);
  for (const cls of classes) {
    const covered = covers(split, cls.id);
    if (covered) {
      if (cls.issuePrice) cls.issuePrice = per(cls.issuePrice, split);
      restate(cls, 'authorized', { split, before: split.authorizedBefore, after: split.authorizedAfter });
      restate(cls, 'par', { split, before: split.parBefore, after: split.parAfter });
    }
    // preferred counts stay when only common is split, so each preferred share converts into more common
    if (cls.kind !== 'preferred' || all) continue;
    if (covered) cls.conversionRatio = (cls.conversionRatio || 1) / ratio;
    else if (chosen && chosen === common) cls.conversionRatio = (cls.conversionRatio || 1) * ratio;
  }
}

const GRANT_COUNTS = ['cancelled', 'exercised', 'forfeited', 'forfeitedUnvested', 'forfeitedVested', 'sharesIssued',
  'settled', 'lateExercised', 'cashedOut', 'performanceMissed', 'refused', 'withheldReturned'];

/**
 * The schedule as it was before any split: what has vested is worked out on it and then split, so that a split never
 * takes a vested unit away (recomputing from the rounded total could).
 */
function splitBasis(/** @type {Row} */ held, /** @type {number} */ shares, /** @type {Row} */ split) {
  const basis = held.vestBasis || { shares, conditions: held.conditions, ratios: [] };
  return { ...basis, ratios: [...basis.ratios, [split.numerator, split.denominator]] };
}

function splitGrant(/** @type {Row} */ g, /** @type {Row} */ split) {
  g.vestBasis = splitBasis(g, g.shares, split);
  const outstanding = times(g.shares - g.exercised - g.cancelled, split);
  for (const field of GRANT_COUNTS) if (g[field]) g[field] = times(g[field], split);
  g.shares = g.exercised + g.cancelled + outstanding;
  for (const field of ['strike', 'originalStrike']) if (g[field]) g[field] = per(g[field], split);
  // copies: the conditions still belong to the ledger entry they came from
  if (g.conditions) {
    g.conditions = g.conditions.map((/** @type {Row} */ c) => (
      c.units == null ? c : { ...c, units: times(c.units, split) }
    ));
  }
  if (g.outcomes) {
    g.outcomes = Object.fromEntries(Object.entries(g.outcomes).map(([id, o]) => (
      // what was recorded, and after how many splits, so that vesting can round once on the sum
      [id, { ...o, units: times(o.units, split), recorded: o.recorded ?? o.units,
        after: o.after ?? g.vestBasis.ratios.length - 1 }]
    )));
  }
}

function splitPool(/** @type {Row} */ pool, /** @type {Row} */ split) {
  const available = times(pool.reservedTotal - pool.granted + pool.returned, split);
  pool.granted = times(pool.granted, split);
  pool.returned = times(pool.returned, split);
  pool.reservedTotal = available + pool.granted - pool.returned;
}

/**
 * The schedule of one of the two certificates a transfer makes of restricted stock. Once a split has rounded the
 * figures, vesting is worked out on the whole certificate and then divided, so that no vested unit is lost.
 * @param {Row} held the restriction of the certificate being divided
 * @param {number} moved shares transferred
 * @param {number} of shares the certificate held
 * @param {boolean} [rest] for the certificate that keeps the balance
 * @returns {Row}
 */
export function restrictedPart(held, moved, of, rest = false) {
  const cut = (/** @type {number} */ whole) => {
    if (!held.vestBasis) return (whole * (rest ? of - moved : moved)) / of;
    const part = Math.floor((whole * moved) / of);
    return rest ? whole - part : part;
  };
  return {
    ...held, original: cut(held.original), ...(held.before ? { before: cut(held.before) } : {}),
    ...(held.vestBasis ? {
      vestBasis: { ...held.vestBasis, ratios: [...held.vestBasis.ratios, [moved, of, rest]] },
    } : {}),
  };
}

/** Returns the fraction of a share the certificate loses, for cash in lieu. */
function splitCert(/** @type {Row} */ c, /** @type {Row} */ split) {
  const shares = times(c.shares, split);
  const fraction = ((c.shares * split.numerator) % split.denominator) / split.denominator;
  // tied to this certificate: copies made from it later (a balance, a transfer) start from their own figures
  if (c.issued?.id !== c.id) c.issued = { id: c.id, shares: c.shares, price: c.price };
  c.shares = shares;
  if (c.price) c.price = per(c.price, split);
  if (c.restricted) {
    const { original, before } = c.restricted;
    c.restricted = {
      ...c.restricted, original: times(original, split), ...(before ? { before: times(before, split) } : {}),
      vestBasis: splitBasis(c.restricted, original, split),
    };
  }
  if (!shares) c.status = 'cancelled';
  return fraction;
}

/**
 * The company's classes with the terms a split or anti-dilution adjustment gave them on the replayed date.
 * @param {CompanyData} data
 * @param {{ splits?: unknown[], adjustments?: unknown[], classes?: Row[] }} state
 * @returns {CompanyData['classes']}
 */
export function classesAt(data, state) {
  if (!state.splits?.length && !state.adjustments?.length) return data.classes;
  const then = new Map((state.classes || []).map((c) => [c.id, c]));
  return data.classes.map((c) => {
    const s = then.get(c.id);
    if (!s) return c;
    const { authorized, par, issuePrice, conversionRatio } = s;
    return { ...c, authorized, issuePrice, conversionRatio, ...(par === undefined ? {} : { par }) };
  });
}

/**
 * Applies a split to the replay as it stands on the split date.
 * @param {Row} split
 * @param {{ certs: Row[], grants: Row[], pools: Row[], classes: Row[], repurchases: Row[],
 *   classOf: (grant: Row) => (Row | undefined) }} held
 * @returns {{ id: string, date: string, dropped: Row[] } | null} null when the ratio is unusable
 */
export function applySplit(split, { certs, grants, pools, classes, repurchases, classOf }) {
  if (!usable(split)) return null;
  const dropped = [];
  for (const g of grants) if (covers(split, classOf(g)?.id || '')) splitGrant(g, split);
  for (const c of certs) {
    if (c.status !== 'outstanding' || !covers(split, c.classId)) continue;
    const fraction = splitCert(c, split);
    if (fraction) {
      dropped.push({ certId: c.id, label: c.label, holderId: c.holderId, classId: c.classId, fraction });
    }
  }
  for (const p of pools) if (covers(split, p.classId)) splitPool(p, split);
  // shares already bought back keep their record; the plan reserve counts them in today's shares
  for (const r of repurchases) if (covers(split, r.classId)) r.sharesNow = times(r.sharesNow ?? r.shares, split);
  splitClasses(classes, split);
  return { id: split.id, date: split.date, dropped };
}

/**
 * Gives a grant its new price. Returns false when there is nothing left to reprice or it has no price.
 * @param {Row} entry
 * @param {Row | undefined} g
 * @returns {boolean}
 */
export function applyReprice(entry, g) {
  if (!g || g.awardType === 'RSU' || !(g.shares - g.exercised - g.cancelled > 0)) return false;
  if (g.expiresOn && entry.date > g.expiresOn) return false;
  g.originalStrike ??= g.strike;
  g.strikeHistory = [...(g.strikeHistory || []), { id: entry.id, date: entry.date, from: g.strike, to: +entry.strike }];
  g.strike = +entry.strike;
  return true;
}

/**
 * Turns preferred shares of a certificate into shares of a common class. The amount paid moves with them.
 * @param {Row} entry
 * @param {{ cert: Row | undefined, from: Row | undefined, to: Row | undefined,
 *   number: (cls: Row, certId: string) => string }} held
 * @returns {Row[] | null} the certificates it makes, or null when it cannot be done
 */
export function convertCertificate(entry, { cert, from, to, number }) {
  if (!cert || from?.kind !== 'preferred' || to?.kind !== 'common' || cert.restricted) return null;
  const ratio = +entry.ratio || from.conversionRatio || 1;
  const n = entry.shares;
  const made = Math.floor(n * ratio + 1e-9);
  if (!(n > 0) || n > cert.shares || !(made > 0)) return null;
  cert.status = 'converted';
  const price = Number(((cert.price * n) / made).toPrecision(12)) || 0;
  const certs = /** @type {Row[]} */ ([{
    id: entry.id, label: number(to, entry.id), holderId: cert.holderId, classId: to.id, shares: made, price,
    date: entry.date, status: 'outstanding', source: 'conversion of ' + cert.label, poolId: cert.poolId,
    // converted stock carries the earlier holding period over (QSBS)
    heldSince: cert.heldSince || cert.date, ...(cert.viaTransfer ? { viaTransfer: true } : {}),
  }]);
  if (cert.shares > n) {
    certs.push({
      ...cert, id: entry.id + '_r', label: number(from, entry.id + '_r'), shares: cert.shares - n,
      date: entry.date, status: 'outstanding', source: 'balance of ' + cert.label,
      heldSince: cert.heldSince || cert.date,
    });
  }
  return certs;
}
