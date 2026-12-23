// @ts-check
// Which stakeholder records a portal id stands for today, read from the company's saved record.
import { keptHolder, sameHolder } from '../../../src/corrections.js';
import { decryptJson, loadKeys } from '../accounts/datakey.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ data: Row | null, kept: string, ids: Set<string> }} Identity */

/**
 * @param {Row} accounts account store
 * @param {Record<string, string | undefined>} env
 * @param {string} companyId
 * @param {string} holderId
 * @returns {Promise<Identity>} only the id given when the company has no saved record
 */
export async function holderIdentity(accounts, env, companyId, holderId) {
  const record = companyId ? await accounts.getData(companyId) : null;
  if (!record) return { data: null, kept: holderId, ids: new Set([holderId]) };
  const data = /** @type {Row} */ (decryptJson(loadKeys(env), companyId, record));
  return { data, kept: keptHolder(data, holderId), ids: sameHolder(data, holderId) };
}
