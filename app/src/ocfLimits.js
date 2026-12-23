// @ts-check
// What a company has on record that Open Cap Table Format cannot carry, or that this app does not put in it. The export
// says so in the file and on screen, so that nothing is dropped without a word.
import { deriveState, todayLocal } from './model.js';
import { effectiveLedger } from './corrections.js';

/** @typedef {Record<string, any>} Row */

const PREFIX = 'OCF cannot hold: ';
// written as comments (ocfMarkers.js), so this app reads them back and no other tool will
const OWN = ': written only in notes this app reads, so other tools will not see them';

const counted = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => (
  `${n} ${n === 1 ? one : many}`
);

/**
 * The records the format cannot hold, one plain sentence each, saying what happens to them.
 * @param {any} data
 * @param {string} [asOf]
 * @returns {string[]} [] when the file holds everything
 */
export function omissions(data, asOf) {
  const day = asOf || todayLocal();
  const state = /** @type {Row} */ (deriveState(data, asOf || '9999-12-31'));
  const ledger = /** @type {Row[]} */ (effectiveLedger(data)).filter((e) => !asOf || e.date <= asOf);
  const of = (/** @type {string} */ type) => ledger.filter((e) => e.type === type).length;
  const awards = [...state.grants, ...state.rsaAwards];
  const terms = [...state.grants, ...state.certs.map((/** @type {Row} */ c) => c.restricted).filter(Boolean)];
  const offered = /** @type {Row} */ (deriveState(data, day));
  const found = /** @type {[number, string, string, string][]} */ ([
    [state.phantoms.length, 'phantom award', 'phantom awards', ', which are paid in cash and are not securities'],
    [state.grants.filter((/** @type {Row} */ g) => g.conditions?.length).length, 'award with performance conditions',
      'awards with performance conditions', OWN],
    [terms.filter((t) => t.acceleration && t.acceleration !== 'none').length, 'set of acceleration terms',
      'sets of acceleration terms', OWN],
    [of('change_of_control'), 'change of control', 'changes of control', OWN],
    [[...offered.grants, ...offered.rsaAwards].filter((a) => a.offerStatus === 'offered').length,
      'offer not yet answered', 'offers not yet answered', ': those awards read back as accepted'],
    [awards.filter((a) => a.approval).length, 'award approval record', 'award approval records', ''],
    [of('vesting_amend'), 'vesting amendment', 'vesting amendments',
      ': the terms in force are written as if they applied from the issue date'],
    [of('safe_amend'), 'SAFE or note amendment', 'SAFE or note amendments', ': only the terms in force are written'],
    [(data.ledger || []).filter((/** @type {Row} */ e) => e.type === 'correction' || e.type === 'holder_merge').length,
      'correction or merge', 'corrections or merges', ': the file has the records as they read now, not their history'],
    [(data.fmvs || []).filter((/** @type {Row} */ v) => v.type === 'board' || v.type === 'internal').length,
      'board or internal valuation', 'board or internal valuations', ', which are not 409A valuations'],
  ]);
  return found.filter(([n]) => n > 0).map(([n, one, many, why]) => `${counted(n, one, many)}${why}.`);
}

/** The same as OCF comments. */
export const omissionComments = (/** @type {any} */ data, /** @type {string} */ asOf = '') => (
  omissions(data, asOf || undefined).map((text) => PREFIX + text)
);

/** The comments of an imported file that say what it does not hold. */
export const statedOmissions = (/** @type {Row | null | undefined} */ issuer) => (
  (Array.isArray(issuer?.comments) ? issuer.comments : [])
    .filter((/** @type {unknown} */ c) => typeof c === 'string' && c.startsWith(PREFIX))
);
