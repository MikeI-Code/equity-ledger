// @ts-check
// Custom roles: an owner defines them and gives them out; a member who holds one reads their own view of the
// company here. No HTTP: accessRoutes.js serves these. The narrow saves are in ledgerWrites.js (putRoleChange).
import { sha256, randomToken, newId } from '../portal/crypto.js';
import { encryptBytes, decryptJson } from './datakey.js';
import { AccountError, requireRole, normEmail, audit, INVITE_TTL_MS, dropInvitesOf, endKeysOf } from './service.js';
import { withCompanyLock } from '../companyLock.js';
import { CUSTOM, roleScope, openRole, loadAccess, noAccess, can } from './accessCheck.js';
import { buildAccessView, viewCsv } from './accessView.js';
import { parseRole, isScoped } from '../../../src/accessModel.js';

/** @typedef {import('./store.js').MemoryAccountStore} Store */
/** @typedef {import('../../../src/accessModel.js').RoleDef} RoleDef */
/** @typedef {{ user: { id: string, email: string } }} Auth */
/** @typedef {{ store: Store, keys: any, auth: Auth, companyId: string, now: number }} Target */

export const MAX_ROLES = 50;
const OWNER = ['owner'];
const invalid = (/** @type {string} */ message) => new AccountError(400, 'invalid_request', message);
const noRole = () => new AccountError(404, 'not_found', 'Role not found.');
const day = (/** @type {number} */ now) => new Date(now).toISOString().slice(0, 10);

const asOwner = (/** @type {Target} */ t) => requireRole(t.store, t.auth.user.id, t.companyId, OWNER);
const log = (/** @type {Target} */ t, /** @type {string} */ action, /** @type {object} */ detail) => (
  audit(t.store, { companyId: t.companyId, userId: t.auth.user.id, action, detail }, t.now)
);

/** The company data of a role preview or a member's view. */
async function companyData(/** @type {Target} */ t) {
  const record = await t.store.getData(t.companyId);
  if (!record) throw new AccountError(404, 'not_found', 'Company not found.');
  return { version: record.version, data: decryptJson(t.keys, t.companyId, record) };
}

/**
 * Every role of the company, for owners and admins.
 * @param {Target} t
 */
export async function listRoles(t) {
  await requireRole(t.store, t.auth.user.id, t.companyId, ['owner', 'admin']);
  const records = await t.store.listRoles(t.companyId);
  return { roles: records.map((r) => ({ id: r.id, ...openRole(t.keys, t.companyId, r) })) };
}

// What the audit log keeps of a definition: never the department names, which are company data.
const roleDetail = (/** @type {string} */ roleId, /** @type {RoleDef} */ def) => ({
  roleId,
  permissions: Object.entries(def.permissions).flatMap(([area, actions]) => actions.map((a) => `${area}:${a}`)),
  limited: isScoped(def),
});

/**
 * Create a role (no id) or replace one. It applies to everyone holding it from their next request.
 * @param {Target} t
 * @param {string | null} roleId
 * @param {unknown} input the definition
 */
export async function saveRole(t, roleId, input) {
  await asOwner(t);
  const parsed = parseRole(input);
  if (!parsed.role) throw invalid(parsed.problem);
  const existing = await t.store.listRoles(t.companyId);
  const old = existing.find((r) => r.id === roleId);
  if (roleId && !old) throw noRole();
  if (!old && existing.length >= MAX_ROLES) throw invalid(`A company may have at most ${MAX_ROLES} roles.`);
  const name = parsed.role.name.toLowerCase();
  if (existing.some((r) => r.id !== roleId && openRole(t.keys, t.companyId, r).name.toLowerCase() === name)) {
    throw invalid('There is already a role with that name.');
  }
  const id = old?.id || newId('role');
  const sealed = encryptBytes(t.keys, t.companyId, Buffer.from(JSON.stringify(parsed.role)), roleScope(id));
  await t.store.putRole({
    id, companyId: t.companyId, createdAt: old?.createdAt || t.now, updatedAt: t.now, ...sealed,
  });
  await log(t, old ? 'role.updated' : 'role.created', roleDetail(id, parsed.role));
  return { id, ...parsed.role };
}

const liveInvites = async (/** @type {Target} */ t) => (
  (await t.store.listInvites(t.companyId)).filter((i) => !i.usedAt && i.expiresAt > t.now)
);

/**
 * Delete a role nobody holds.
 * @param {Target} t
 * @param {string} roleId
 */
export async function deleteRole(t, roleId) {
  await asOwner(t);
  if (!(await t.store.getRole(t.companyId, roleId))) throw noRole();
  const held = (await t.store.listMembers(t.companyId)).some((m) => m.roleId === roleId)
    || (await liveInvites(t)).some((i) => i.roleId === roleId);
  if (held) {
    throw new AccountError(409, 'role_in_use', 'Give the people holding or invited to this role another one first.');
  }
  await t.store.deleteRole(t.companyId, roleId);
  await log(t, 'role.deleted', { roleId });
  return { ok: true };
}

/**
 * Move a member to a custom role. changeRole (service.js) moves them back to a built-in one.
 * @param {Target} t
 * @param {string} userId
 * @param {string} roleId
 */
export const assignRole = (t, userId, roleId) => (
  withCompanyLock(t.store, t.companyId, () => setCustomRole(t, userId, roleId)));

async function setCustomRole(/** @type {Target} */ t, /** @type {string} */ userId, /** @type {string} */ roleId) {
  await asOwner(t);
  const target = await t.store.getMembership(userId, t.companyId);
  if (!target) throw new AccountError(404, 'not_found', 'Member not found.');
  if (!(await t.store.getRole(t.companyId, roleId))) throw noRole();
  const owners = (await t.store.listMembers(t.companyId)).filter((m) => m.role === 'owner');
  if (target.role === 'owner' && owners.length <= 1) {
    throw new AccountError(409, 'last_owner', 'A company needs at least one owner.');
  }
  await t.store.putMembership({ ...target, role: CUSTOM, roleId });
  await dropInvitesOf(t.store, t.companyId, userId, CUSTOM);
  await endKeysOf(t.store, t.companyId, userId, CUSTOM, t.now);
  await log(t, 'member.role_changed', { member: userId, role: CUSTOM, roleId });
  return { ok: true };
}

/**
 * Invite someone straight into a custom role.
 * @param {Target} t
 * @param {{email?: unknown, roleId?: unknown}} input
 */
export async function inviteToRole(t, input) {
  await asOwner(t);
  const email = normEmail(input.email);
  const roleId = String(input.roleId || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) throw invalid('Enter a valid email address.');
  if (!(await t.store.getRole(t.companyId, roleId))) throw noRole();
  if ((await t.store.listMembers(t.companyId)).some((m) => m.email === email)) {
    throw new AccountError(409, 'already_member', 'That person is already a member.');
  }
  for (const old of await t.store.listInvites(t.companyId)) {
    if (old.email === email && !old.usedAt) await t.store.deleteInviteById(t.companyId, old.id);
  }
  const token = randomToken(32);
  const invite = {
    key: sha256(token), id: newId('inv'), companyId: t.companyId, email, role: CUSTOM, roleId,
    invitedBy: t.auth.user.id, createdAt: t.now, expiresAt: t.now + INVITE_TTL_MS, usedAt: null, usedBy: null,
  };
  await t.store.putInvite(invite);
  await log(t, 'member.invited', { role: CUSTOM, roleId });
  return { token, id: invite.id, email, role: CUSTOM, expiresAt: invite.expiresAt };
}

/** The member list a role with team access is shown: built-in role names, or "custom". */
const membersFor = async (/** @type {Target} */ t) => (await t.store.listMembers(t.companyId))
  .map((m) => ({ name: m.name, email: m.email, role: m.role }));

const viewFor = async (/** @type {Target} */ t,
  /** @type {import('../../../src/accessModel.js').RoleDef | null} */ def) => {
  const { version, data } = await companyData(t);
  const company = await t.store.getCompany(t.companyId);
  const context = { today: day(t.now), companyName: company?.name || '', members: await membersFor(t) };
  return { version, view: buildAccessView(data, def, context) };
};

/**
 * The signed-in member's own view. Only for custom roles: built-in roles read the company itself.
 * @param {Target} t
 */
export async function myView(t) {
  const access = await loadAccess(t.store, t.keys, t.auth.user.id, t.companyId);
  if (access.role !== CUSTOM) throw invalid('Your role reads the whole company.');
  return viewFor(t, access.def);
}

/**
 * What a definition would show, built by the same code a member's view is, for an owner to check before giving it.
 * @param {Target} t
 * @param {unknown} input the definition, saved or not
 */
export async function previewRole(t, input) {
  await asOwner(t);
  const parsed = parseRole(input);
  if (!parsed.role) throw invalid(parsed.problem);
  return viewFor(t, parsed.role);
}

/**
 * The member's own view as a CSV file.
 * @param {Target} t
 */
export async function exportView(t) {
  const access = await loadAccess(t.store, t.keys, t.auth.user.id, t.companyId);
  if (access.role !== CUSTOM || !can(access, 'reports', 'view')) throw noAccess();
  const { version, view } = await viewFor(t, access.def);
  await log(t, 'data.exported', { version, roleId: access.roleId });
  return viewCsv(view);
}
