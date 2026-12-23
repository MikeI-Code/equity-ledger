// @ts-check
// The administrator's view of access when two records have been merged: one person, one row, and removing access
// removes every sign-in that person has. Without this a merged account would stay open and out of sight.
import { holderIdentity } from './identity.js';
import { keptHolder } from '../../../src/corrections.js';
import { forgetLevel } from './holderRoutes.js';
import * as rooms from './rooms.js';
import { revokeHolder } from './service.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ accounts: Row, keys: any, companyId: string } | null} Company */

/**
 * @param {{ store: any, company: Company, env: Record<string, string | undefined>, scope: any, now: number }} request
 * @param {string} holderId
 * @returns {Promise<{ revoked: boolean }>}
 */
export async function removeAccess(request, holderId) {
  const { company, env } = request;
  // the id asked for goes first, so that records that cannot be read never leave it signed in
  let revoked = await removeOne(request, holderId);
  if (!company) return { revoked };
  const { ids } = await holderIdentity(company.accounts, env, company.companyId, holderId);
  for (const id of ids) if (id !== holderId) revoked = (await removeOne(request, id)) || revoked;
  return { revoked };
}

/** @returns {Promise<boolean>} whether this id had anything to remove */
async function removeOne(
  /** @type {{ store: any, company: Company, scope: any, now: number }} */ { store, company, scope, now },
  /** @type {string} */ id,
) {
  if (company) await rooms.endAllFor(company.accounts, company.companyId, id, now);
  const { revoked } = await revokeHolder(store, id, scope);
  // after access is gone, so that a failure here cannot leave the person signed in
  if (company) await forgetLevel(company.accounts, company.companyId, id);
  return revoked;
}

/** Two rows of one person as one, with what each says; the kept record's own values come first. */
function joined(/** @type {Row} */ main, /** @type {Row} */ other) {
  const out = { ...other, ...Object.fromEntries(Object.entries(main).filter(([, v]) => v)) };
  return { ...out, holderId: main.holderId };
}

/**
 * @param {Company} company
 * @param {Record<string, string | undefined>} env
 * @param {Row[]} rows one per holder id, from holderStatuses
 * @returns {Promise<Row[]>} one per person
 */
export async function onePersonRows(company, env, rows) {
  if (!company) return rows;
  const { data } = await holderIdentity(company.accounts, env, company.companyId, '');
  if (!data) return rows;
  const people = new Map();
  // the kept record's own row first, so that its values win
  const isKept = (/** @type {Row} */ r) => keptHolder(data, r.holderId) === r.holderId;
  for (const row of [...rows].sort((a, b) => Number(isKept(b)) - Number(isKept(a)))) {
    const kept = keptHolder(data, row.holderId);
    const seen = people.get(kept);
    people.set(kept, seen ? joined(seen, row) : { ...row, holderId: kept });
  }
  return [...people.values()];
}
