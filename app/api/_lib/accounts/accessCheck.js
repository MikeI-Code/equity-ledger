// @ts-check
// Who a signed-in member is to a company: one of the three built-in roles, or a custom role read fresh from the
// store on every call, so an edit or a removal takes effect at once. A custom role whose definition is missing
// reaches nothing. requireRole (service.js) knows only the built-in roles, so every route that was not opened to
// custom roles on purpose refuses them.
import { AccountError, requireRole } from './service.js';
import { decryptBytes } from './datakey.js';
import { grants, inScope } from '../../../src/accessModel.js';

/** @typedef {import('./store.js').MemoryAccountStore} Store */
/** @typedef {import('../../../src/accessModel.js').RoleDef} RoleDef */
/** @typedef {import('../../../src/accessModel.js').Action} Action */
/** @typedef {{ role: 'owner'|'admin'|'viewer'|'custom', roleId?: string, def: RoleDef | null }} Access */

export const CUSTOM = 'custom';
// not built from ROLES: service.js imports this module on its way to defining it
export const ANY_MEMBER = ['owner', 'admin', 'viewer', CUSTOM];

/** What a role definition is encrypted under, besides the company. */
export const roleScope = (/** @type {string} */ id) => 'role:' + id;

/**
 * @param {object} keys data encryption keys
 * @param {string} companyId
 * @param {any} record stored role
 * @returns {RoleDef}
 */
export const openRole = (keys, companyId, record) => (
  /** @type {RoleDef} */ (JSON.parse(decryptBytes(keys, companyId, record, roleScope(record.id)).toString('utf8')))
);

/**
 * The member's access to a company. Not a member: 404, as everywhere.
 * @param {Store} store
 * @param {object} keys
 * @param {string} userId
 * @param {string} companyId
 * @returns {Promise<Access>}
 */
export async function loadAccess(store, keys, userId, companyId) {
  const member = await requireRole(store, userId, companyId, ANY_MEMBER);
  if (member.role !== CUSTOM) return { role: member.role, def: null };
  const record = member.roleId ? await store.getRole(companyId, member.roleId) : null;
  return { role: CUSTOM, roleId: member.roleId, def: record ? openRole(keys, companyId, record) : null };
}

/**
 * Whether this access allows an action in an area, and on a person when one is named. Other server features should
 * ask this rather than test role names.
 * @param {Access} access
 * @param {string} area
 * @param {Action} action
 * @param {{department?: unknown, costCenter?: unknown}} [person] the stakeholder concerned
 * @returns {boolean}
 */
export function can(access, area, action, person) {
  if (access.role === 'owner' || access.role === 'admin') return true;
  if (access.role === 'viewer') return action === 'view';
  if (!access.def || !grants(access.def, area, action)) return false;
  return person === undefined || inScope(access.def, person);
}

export const noAccess = () => new AccountError(403, 'forbidden', 'Your role does not include this.');

/**
 * For routes that built-in roles may read and a custom role may read with the matching permission.
 * @param {Store} store
 * @param {object} keys
 * @param {string} userId
 * @param {string} companyId
 * @param {string} area
 * @returns {Promise<Access>}
 */
export async function requireView(store, keys, userId, companyId, area) {
  const access = await loadAccess(store, keys, userId, companyId);
  if (!can(access, area, 'view')) throw noAccess();
  return access;
}
