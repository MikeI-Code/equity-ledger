// @ts-check
// Closing a modelled priced round. Everything it changes is worked out first and applied in one step, so a round
// that cannot be saved leaves nothing behind.
import { proRataRights, uid } from './model.js';
import { roundPrice } from './money.js';
import { withPrefix } from './certNumbers.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').DerivedState} State */
/** @typedef {import('./types.js').RoundModel} RoundModel */
/** @typedef {import('./types.js').ShareClass} ShareClass */
/** @typedef {import('./pageContext.js').Ui['roundForm']} RoundForm */
/** @typedef {{ st: State, f: RoundForm, r: RoundModel, date: string, by: string }} Round */

/** A round with a pool top-up needs a plan to put the shares in; a company without one gets it with the round. */
export const needsPlan = (/** @type {CompanyData} */ data, /** @type {RoundModel} */ r) => (
  r.poolAdd > 0 && !data.pools.length
);

/**
 * What the person agreed to when they confirmed: the price, the shares and whether a plan is made.
 * @param {CompanyData} data
 * @param {RoundModel} r
 * @returns {string} equal for two rounds that would record the same figures
 */
export const terms = (data, r) => JSON.stringify([
  roundPrice(r.price), r.newShares, r.poolAdd, needsPlan(data, r), r.safes.map((s) => [s.safe.id, s.shares]),
  (r.antiDilution?.rows || []).map((a) => [a.classId, a.priceBefore, a.priceAfter]),
]);

/**
 * The preferred class the round creates.
 * @param {CompanyData} data
 * @param {Round} round
 * @returns {ShareClass}
 */
function newClass(data, { f, r }) {
  const seniority = Math.max(0, ...data.classes.map((c) => c.seniority || 0)) + 1;
  return withPrefix({
    id: uid('cls'),
    name: f.className,
    kind: 'preferred',
    authorized: r.newShares + r.safes.reduce((a, s) => a + s.shares, 0),
    issuePrice: roundPrice(r.price),
    liqPref: 1,
    participating: false,
    participationCap: 0,
    seniority,
    conversionRatio: 1,
  });
}

/**
 * The ledger entries of the round: the pool top-up, SAFE conversions, pro-rata purchases and the lead's shares.
 * @param {CompanyData} data with the new class, investor and plan already in it
 * @param {Round & { classId: string, investorId: string }} round
 * @returns {Record<string, unknown>[]}
 */
function roundEntries(data, { st, f, r, date, by, classId, investorId }) {
  /** @type {Record<string, unknown>[]} */
  const entries = [];
  const add = (/** @type {Record<string, unknown>} */ entry) => {
    entries.push({ id: uid('tx'), recorded: new Date().toISOString(), by, ...entry });
  };
  if (r.poolAdd > 0) {
    add({ type: 'pool', date, poolId: data.pools[0].id, shares: r.poolAdd, note: f.className + ' pool top-up' });
  }
  const issue = (/** @type {string} */ holderId, /** @type {number} */ shares, /** @type {object} */ rest) =>
    add({ type: 'issue', date, holderId, classId, shares, ...rest });
  // a SAFE that converts into no shares records nothing: the server refuses an entry of zero shares
  for (const s of r.safes.filter((row) => row.shares > 0)) {
    issue(s.safe.holderId, s.shares, { price: roundPrice(s.price), source: 'SAFE conversion', safeId: s.safe.id });
    add({ type: 'safe_convert', date, safeId: s.safe.id, shares: s.shares });
  }
  const pr = proRataRights(data, st, r);
  const take = !!(f.proRataTake && pr.rows.length);
  if (take) {
    for (const x of pr.rows.filter((row) => row.maxShares > 0)) {
      issue(x.holderId, x.maxShares, { price: roundPrice(r.price), note: f.className + ' (pro-rata)' });
    }
  }
  const leadShares = take ? pr.leadShares : r.newShares;
  if (leadShares > 0) issue(investorId, leadShares, { price: roundPrice(r.price), note: f.className });
  // a down round lowers the conversion price of the protected classes: that is recorded, not only modelled
  for (const a of (r.antiDilution?.rows || []).filter((row) => row.priceAfter < row.priceBefore)) {
    add({
      type: 'anti_dilution', date, classId: a.classId, basis: a.term, priceBefore: a.priceBefore,
      priceAfter: a.priceAfter, newIssuePrice: roundPrice(r.price), note: f.className + ' down round',
    });
  }
  return entries;
}

/**
 * The company as it reads once the round is closed. The company given is not changed.
 * @param {CompanyData} data
 * @param {Round} round
 * @returns {CompanyData}
 */
export function closedRound(data, round) {
  const cls = newClass(data, round);
  const stakeholders = [...data.stakeholders];
  let investorId = stakeholders.find((s) => s.name === round.f.investor)?.id;
  if (!investorId) {
    investorId = uid('sh');
    const investor = { id: investorId, name: round.f.investor, type: 'entity', relationship: 'investor', email: '' };
    stakeholders.push(/** @type {import('./types.js').Stakeholder} */ (investor));
  }
  const pools = [...data.pools];
  if (needsPlan(data, round.r)) {
    const common = data.classes.find((c) => c.kind === 'common');
    pools.push(/** @type {import('./types.js').Pool} */ (
      { id: uid('pool'), name: 'Equity Incentive Plan', classId: common?.id }
    ));
  }
  const next = { ...data, classes: [...data.classes, cls], stakeholders, pools };
  const entries = roundEntries(next, { ...round, classId: cls.id, investorId });
  return { ...next, ledger: [...data.ledger, .../** @type {any[]} */ (entries)] };
}
