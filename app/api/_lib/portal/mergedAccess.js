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
export async function removeAccess({ store, company, env, scope, now }, holderId) {
  const ids = company
    ? (await holderIdentity(company.accounts, env, company.companyId, holderId)).ids : new Set([holderId]);
  let revoked = false;
  for (const id of ids) {
    if (company) await rooms.endAllFor(company.accounts, company.companyId, id, now);
    // the id asked for is validated even when it is empty; the others come from the company's own record
    revoked = (await revokeHolder(store, id, scope)).revoked || revoked;
    // after access is gone, so that a failure here cannot leave the person signed in
    if (company) await forgetLevel(company.accounts, company.companyId, id);
  }
  return { revoked };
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
