// @ts-check
// How much of the cap table a holder sees. An administrator sets a level per person; the server builds the view
// from the company's current record on every request, so a change takes effect at once, and copies out only what
// the level allows. Nothing above the level is ever in the response.
//
//   none     their own holdings only: no percentages, no company totals
//   own      their own holdings and their own percentages (the default, and what holders saw before levels)
//   summary  also: totals by share class, awards and the unissued pool. No names, no counts of people
//   full     also: every holder by name, with shares by class, awards and percentage. No contacts, ids or amounts

import { capTable, classOwnership, deriveState, normalizeData, todayLocal } from '../../../src/model.js';
import { scrubEins } from '../../../src/docSensitive.js';
import { holderIdentity } from './identity.js';

export const CAP_TABLE_LEVELS = ['none', 'own', 'summary', 'full'];
export const DEFAULT_LEVEL = 'own';

/** @typedef {Record<string, any>} Store an account store (accounts/store.js) */

/**
 * @param {any} data company data
 * @param {string} asOf
 * @param {'summary' | 'full'} level
 */
export function capTableAt(data, asOf, level) {
  const state = deriveState(data, asOf);
  const table = capTable(data, state);
  const summary = {
    asOf,
    level,
    fullyDiluted: table.fullyDiluted,
    classes: classOwnership(data, state).map((c) => ({ name: c.name, shares: c.shares, pctFD: c.pctFD })),
  };
  if (level !== 'full') return summary;
  const classes = data.classes.filter((/** @type {any} */ c) => table.classTotals[c.id]);
  const names = new Map(data.stakeholders.map((/** @type {any} */ s) => [s.id, s.name]));
  return {
    ...summary,
    columns: classes.map((/** @type {any} */ c) => c.name),
    holders: table.rows.filter((r) => r.fd > 0).map((r) => ({
      name: names.get(r.holderId) || '',
      shares: classes.map((/** @type {any} */ c) => r.byClass[c.id] || 0),
      awards: r.options,
      fullyDiluted: r.fd,
      pctFD: r.pctFD,
    })),
    poolAvailable: table.poolAvailable,
  };
}

/**
 * The snapshot without anything that tells the size of the company.
 * @param {any} snapshot
 */
function ownHoldingsOnly(snapshot) {
  const ownership = { ...snapshot.ownership };
  for (const key of ['pctOutstanding', 'pctFullyDiluted', 'fullyDiluted']) delete ownership[key];
  return { ...snapshot, ownership };
}

/**
 * The company a holder's account belongs to, or '' on a server without company accounts.
 * @param {Store} accounts
 * @param {{ companyId: string }} session
 * @param {Record<string, string | undefined>} env
 */
export async function holderCompany(accounts, session, env) {
  return session.companyId || env.PORTAL_DEFAULT_COMPANY_ID || (await accounts.firstCompanyId()) || '';
}

/**
 * The level that applies to a person who may be more than one record: the one set on the kept record, else the
 * narrowest set on any record merged into it.
 * @param {Store} store
 * @param {string} companyId
 * @param {import('./identity.js').Identity} who
 * @returns {Promise<string>}
 */
async function levelOf(store, companyId, who) {
  const own = await store.getCapTableLevel(companyId, who.kept);
  if (own) return own;
  const others = await Promise.all([...who.ids].map((id) => store.getCapTableLevel(companyId, id)));
  const set = others.filter(Boolean).sort((a, b) => CAP_TABLE_LEVELS.indexOf(a) - CAP_TABLE_LEVELS.indexOf(b));
  return set[0] || DEFAULT_LEVEL;
}

/**
 * A published page that took in another record's holdings is wrong once that merge is undone.
 * @param {any} snapshot
 * @param {Set<string>} ids
 */
const outdated = (snapshot, ids) => !!snapshot?.holder?.includes?.some((/** @type {string} */ id) => !ids.has(id));

/**
 * Adds `capTable` to the holder's view, or takes the company totals out, according to their level. When the level
 * cannot be read, the holder is shown the least, never the most.
 * @param {any} view what /me is about to send
 * @param {{ accounts: () => Promise<Store>, session: { holderId: string, companyId: string },
 *   env: Record<string, string | undefined>, now: number }} context
 */
export async function withCapTableLevel(view, { accounts, session, env, now }) {
  let level = DEFAULT_LEVEL;
  /** @type {Store | null} */
  let store = null;
  /** @type {import('./identity.js').Identity} */
  let who = { data: null, kept: session.holderId, ids: new Set([session.holderId]) };
  let known = false;
  try {
    store = await accounts();
    const companyId = await holderCompany(store, session, env);
    if (companyId) {
      who = await holderIdentity(store, env, companyId, session.holderId);
      level = await levelOf(store, companyId, who);
    }
    known = true;
    if (!CAP_TABLE_LEVELS.includes(level)) level = 'none';
  } catch (e) {
    console.error('[portal] cap table level not read:', /** @type {Error} */ (e).message);
    level = 'none';
  }
  const stored = known ? !outdated(view.snapshot, who.ids) : !view.snapshot?.holder?.includes;
  const current = stored ? view.snapshot : null;
  const snapshot = current && level === 'none' ? ownHoldingsOnly(current) : current;
  const out = { ...view, snapshot, capTableLevel: level };
  if (!store || (level !== 'summary' && level !== 'full')) return out;
  try {
    if (!who.data) return out;
    const data = normalizeData(/** @type {any} */ (who.data));
    // a company that does not know this person is not theirs to look at
    if (!data?.stakeholders?.some((/** @type {any} */ s) => s.id === who.kept)) return out;
    const table = capTableAt(data, todayLocal(new Date(now)), /** @type {'summary' | 'full'} */ (level));
    return { ...out, capTable: scrubEins(table) };
  } catch (e) {
    console.error('[portal] cap table not built:', /** @type {Error} */ (e).message);
    return out;
  }
}
