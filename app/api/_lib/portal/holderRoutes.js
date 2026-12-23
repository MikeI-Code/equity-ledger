// @ts-check
// The HTTP side of holder views: cap table levels and beneficiaries, for administrators and holders.
// ../portal.js checks who is calling; these handle the rest.

import { createAccountStore } from '../accounts/store.js';
import { loadKeys } from '../accounts/datakey.js';
import { CAP_TABLE_LEVELS, DEFAULT_LEVEL, holderCompany, levelOf } from './capTableView.js';
import { exportAll, readOwn, saveOwn } from './beneficiaries.js';
import { PortalError } from './service.js';
import { holderIdentity } from './identity.js';
import { keptHolder, sameHolder } from '../../../src/corrections.js';

/** @typedef {Record<string, any>} Store an account store (accounts/store.js) */

const json = (/** @type {number} */ status, /** @type {unknown} */ body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const notFound = () => new PortalError(404, 'not_found', 'No such route.');

/**
 * The level that applies to each person, under the id of the kept record.
 * @param {Store} accounts
 * @param {Record<string, string | undefined>} env
 * @param {string} companyId
 * @param {any[]} rows the stored levels
 */
async function effectiveLevels(accounts, env, companyId, rows) {
  const { data } = await holderIdentity(accounts, env, companyId, '');
  const people = new Set(rows.map((r) => keptHolder(data || {}, r.holderId)));
  return Object.fromEntries(await Promise.all([...people].map(async (kept) => (
    [kept, await levelOf(accounts, companyId, { data, kept, ids: sameHolder(data || {}, kept) })]
  ))));
}

/**
 * /admin/holder-... Only a signed-in owner or admin of the company: the shared admin token is not enough for
 * other people's personal details.
 * @param {{ path: string, method: string, data: any, env: Record<string, string | undefined>, now: number,
 *   scope: { companyId: string, via: string, userId?: string }, accounts?: Store }} request
 */
export async function holderAdminRoute({ path, method, data, env, now, scope, accounts: given }) {
  if (scope.via !== 'session') {
    throw new PortalError(403, 'account_required', 'Sign in as an owner or admin of this company to do this.');
  }
  const accounts = given || (await createAccountStore(env));
  const { companyId } = scope;
  const userId = scope.userId || '';
  if (path === '/admin/holder-settings' && method === 'GET') {
    const rows = await accounts.listCapTableLevels(companyId);
    const saved = await accounts.listBeneficiaries(companyId);
    return json(200, {
      levels: await effectiveLevels(accounts, env, companyId, rows),
      beneficiaries: saved.filter((/** @type {any} */ r) => r.entries > 0).length,
    });
  }
  if (path === '/admin/holder-settings' && method === 'POST') {
    const holderId = String(data.holderId || '');
    const level = String(data.level || '');
    if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(holderId) || !CAP_TABLE_LEVELS.includes(level)) {
      throw new PortalError(400, 'invalid_request', 'Choose a person and one of: ' + CAP_TABLE_LEVELS.join(', ') + '.');
    }
    // the default is normally no row; where a merged record has its own level, the default has to be written
    // down, or that record's level would apply instead
    const { ids } = await holderIdentity(accounts, env, companyId, holderId);
    const others = await Promise.all([...ids].filter((id) => id !== holderId)
      .map((id) => accounts.getCapTableLevel(companyId, id)));
    await accounts.setCapTableLevel({ companyId, holderId,
      level: level === DEFAULT_LEVEL && !others.some(Boolean) ? null : level, updatedAt: now, updatedBy: userId });
    await accounts.addAudit({ companyId, userId, action: 'portal.cap_table_level',
      detail: { personId: holderId, level }, at: now });
    return json(200, { holderId, level });
  }
  if (path === '/admin/holder-beneficiaries' && method === 'GET') {
    const { data: company } = await holderIdentity(accounts, env, companyId, '');
    const csv = await exportAll({ accounts, keys: loadKeys(env), companyId, data: company }, userId, now);
    return new Response(csv, {
      status: 200,
      headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff', 'content-disposition': 'attachment; filename="beneficiaries.csv"' },
    });
  }
  throw notFound();
}

/**
 * GET and POST /beneficiaries for the signed-in holder. A guest holds nothing and has none.
 * @param {{ method: string, data: any, env: Record<string, string | undefined>, now: number,
 *   session: { holderId: string, companyId: string, name: string, email: string, guest: boolean },
 *   accounts?: Store }} request
 */
export async function beneficiaryRoute({ method, data, env, now, session, accounts: given }) {
  if (session.guest) throw new PortalError(403, 'forbidden', 'Your access is for sending documents only.');
  const accounts = given || (await createAccountStore(env));
  const companyId = await holderCompany(accounts, session, env);
  if (!companyId) throw new PortalError(503, 'not_configured', 'Beneficiaries are not set up on this server.');
  const { data: company } = await holderIdentity(accounts, env, companyId, session.holderId);
  const context = { accounts, keys: loadKeys(env), companyId, data: company };
  if (method === 'GET') return json(200, await readOwn(context, session, now));
  if (method === 'POST') return json(200, await saveOwn(context, session, data.beneficiaries, now));
  throw notFound();
}

/**
 * A person whose access is removed starts again at the default level. Their beneficiaries are kept: the company
 * may need them after access ends.
 * @param {Store} accounts
 * @param {string} companyId
 * @param {string} holderId
 */
export async function forgetLevel(accounts, companyId, holderId) {
  await accounts.setCapTableLevel({ companyId, holderId, level: null });
}
