// @ts-check
// The only code that overwrites a company's data. Three operations, each audited:
//   putCompanyData     a normal save (owner or admin). It may only add to the ledger: ledgerCheck.js compares it with
//                      what is stored, and the compare-and-set on the version it was checked against leaves no gap.
//                      New entries carry the saver's name and the time, except in a history import into an empty
//                      ledger, which has to be asked for and is audited as one.
//   restoreVersion     an owner puts an earlier version back. This is the one way history moves backwards.
//   clearCompanyData   an owner empties the company (earlier versions stay restorable).
//   putRoleChange      one narrow change by a member with a custom role (accessOps.js), applied here to the stored
//                      company and then checked and compare-and-set like a normal save.
import { requireRole, AccountError, audit, checkData } from './service.js';
import { encryptJson, decryptJson } from './datakey.js';
import { checkSave } from '../../../src/ledgerCheck.js';
import { attributionProblems } from '../../../src/attribution.js';
import { loadAccess, can, noAccess, CUSTOM } from './accessCheck.js';
import { applyOperation } from './accessOps.js';
import { stampFormat } from './dataFormat.js';
import { OPERATIONS } from '../../../src/accessModel.js';
import { portalSaveProblems } from '../portal/saveGuard.js';
import { withCompanyLock } from '../companyLock.js';

/** @typedef {import('./store.js').MemoryAccountStore} Store */
/** @typedef {import('../../../src/types.js').RawData} Data */
/** @typedef {{ user: { id: string, email: string } }} Auth */
/** @typedef {{ store: Store, keys: object, auth: Auth, companyId: string, now: number }} Target */

const WRITE = ['owner', 'admin'];
const OWNER = ['owner'];

/**
 * The 422 answer for a save that breaks a ledger rule.
 * @param {{code: string, message: string, entryId: string}[]} problems
 * @returns {AccountError}
 */
export const refused = (problems) => new AccountError(422, 'ledger_rejected',
  'Not saved. ' + problems.map((p) => p.message).join(' '), { problems });

/**
 * What the audit log keeps about a refused save: rule codes only, never company data.
 * @param {{code: string}[]} problems
 * @returns {{codes: string[], count: number}}
 */
export const refusalDetail = (problems) => (
  { codes: [...new Set(problems.map((p) => p.code))], count: problems.length }
);

/** @type {(ifMatch: unknown) => number} */
function expectedVersion(ifMatch) {
  const expected = Number(ifMatch);
  if (!Number.isInteger(expected) || expected < 1) {
    throw new AccountError(428, 'precondition_required', 'Send If-Match with the version you edited.');
  }
  return expected;
}

/** @param {Record<string, any> | null | undefined} current */
const conflict = (current) => new AccountError(409, 'version_conflict',
  'This company was changed elsewhere. Reload to get the latest version.',
  { version: current?.version ?? null, updatedAt: current?.updatedAt ?? null });

/** The stored record, which must still be at the version the caller edited. */
/** @type {(store: Store, companyId: string, expected: number) => Promise<any>} */
async function currentRecord(store, companyId, expected) {
  const record = await store.getData(companyId);
  if (!record || record.version !== expected) throw conflict(record);
  return record;
}

/**
 * Compare-and-set, then the audit entry.
 * @type {(target: Target, expected: number, data: Data | null, action: string, detail?: object)
 *   => Promise<{version: number, updatedAt: number}>}
 */
async function write({ store, keys, auth, companyId, now }, expected, data, action, detail = {}) {
  const bytes = checkData(data);
  const record = {
    companyId, version: expected + 1, ...encryptJson(keys, companyId, stampFormat(data)), updatedAt: now,
    updatedBy: auth.user.id,
  };
  if (!(await store.casData(companyId, expected, record))) throw conflict(await store.getData(companyId));
  const entry = { companyId, userId: auth.user.id, action, detail: { version: record.version, bytes, ...detail } };
  await audit(store, entry, now);
  return { version: record.version, updatedAt: now };
}

/** Writes the refusal to the audit log and throws it. */
async function refuse(/** @type {Target} */ { store, auth, companyId, now }, /** @type {number} */ expected,
  /** @type {{code: string, message: string, entryId: string}[]} */ problems) {
  const detail = { version: expected, ...refusalDetail(problems) };
  await audit(store, { companyId, userId: auth.user.id, action: 'data.refused', detail }, now);
  throw refused(problems);
}

/**
 * Save the company's data over the version the caller edited.
 * @param {Store} store account store
 * @param {object} keys data encryption keys
 * @param {Auth} auth signed-in user and session
 * @param {string} companyId
 * @param {{data: Data|null, ifMatch: number|string, importHistory?: boolean}} change
 * @param {number} [now]
 * @param {() => Promise<any>} [portal] the portal store, so that a save cannot contradict what happened there
 * @returns {Promise<{version: number, updatedAt: number}>}
 */
export async function putCompanyData(store, keys, auth, companyId, change, now = Date.now(), portal = undefined) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  const expected = expectedVersion(change.ifMatch);
  checkData(change.data);
  const target = { store, keys, auth, companyId, now };
  return withCompanyLock(store, companyId, async () => {
    // again, now that it is this save's turn: whoever is sending it may have been removed meanwhile
    await requireRole(store, auth.user.id, companyId, WRITE);
    return checkedPut(target, expected, change, portal);
  });
}

/**
 * The check and the write of a save, with the company locked so that nothing changes in the portal in between.
 * @type {(target: Target, expected: number, change: {data: Data|null, importHistory?: boolean},
 *   portal?: () => Promise<any>) => Promise<{version: number, updatedAt: number}>}
 */
async function checkedPut(target, expected, change, portal) {
  const { store, keys, auth, companyId, now } = target;
  const { data } = change;
  const record = await currentRecord(store, companyId, expected);
  const previous = decryptJson(keys, companyId, record);
  const broken = checkSave(previous, data);
  const imported = change.importHistory === true && !previous?.ledger?.length;
  let problems = broken;
  if (!problems.length && !imported) problems = attributionProblems(previous, data, auth.user.email, now);
  // an imported history names requests and answers too, so it is held to them like any save
  if (!problems.length) problems = await portalSaveProblems(portal, companyId, previous, data);
  if (problems.length) await refuse(target, expected, problems);
  if (!imported) return write(target, expected, data, 'data.updated');
  return write(target, expected, data, 'data.history_imported', { entries: data?.ledger?.length || 0 });
}

/**
 * The saved records, or null when a newer release wrote them: restoring an older version is the way back from that.
 * @returns {Data | null}
 */
function readable(/** @type {any} */ keys, /** @type {string} */ companyId, /** @type {any} */ record) {
  try {
    return decryptJson(keys, companyId, record);
  } catch (e) {
    if (/** @type {{ code?: string }} */ (e).code === 'data_too_new') return null;
    throw e;
  }
}

/**
 * Put an earlier version back as the newest one. Owners only: it can take entries out of the ledger.
 * @param {Store} store account store
 * @param {object} keys data encryption keys
 * @param {Auth} auth signed-in user and session
 * @param {string} companyId
 * @param {number} version the version to bring back
 * @param {number} [ifMatch] the current version, when the caller knows it
 * @param {number} [now]
 * @returns {Promise<{version: number, updatedAt: number}>}
 */
export async function restoreVersion(store, keys, auth, companyId, version, ifMatch, now = Date.now(),
  portal = undefined) {
  await requireRole(store, auth.user.id, companyId, OWNER);
  const old = await store.getVersion(companyId, Number(version));
  if (!old) throw new AccountError(404, 'not_found', 'That version is no longer kept.');
  const target = { store, keys, auth, companyId, now };
  return withCompanyLock(store, companyId, async () => {
    await requireRole(store, auth.user.id, companyId, OWNER);
    const current = await store.getData(companyId);
    const expected = expectedVersion(ifMatch ?? current?.version);
    const data = decryptJson(keys, companyId, old);
    const previous = current && readable(keys, companyId, current);
    const problems = await portalSaveProblems(portal, companyId, previous, data);
    if (problems.length) await refuse(target, expected, problems);
    return write(target, expected, data, 'data.restored', { restored: Number(version) });
  });
}

/**
 * Empty the company. Owners only.
 * @param {Store} store account store
 * @param {object} keys data encryption keys
 * @param {Auth} auth signed-in user and session
 * @param {string} companyId
 * @param {number} ifMatch the current version
 * @param {number} [now]
 * @returns {Promise<{version: number, updatedAt: number}>}
 */
export async function clearCompanyData(store, keys, auth, companyId, ifMatch, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, OWNER);
  const expected = expectedVersion(ifMatch);
  const target = { store, keys, auth, companyId, now };
  return withCompanyLock(store, companyId, async () => {
    await requireRole(store, auth.user.id, companyId, OWNER);
    return write(target, expected, null, 'data.cleared');
  });
}

/** The member's custom role, which must allow this change. */
async function roleFor(/** @type {Store} */ store, /** @type {any} */ keys, /** @type {string} */ userId,
  /** @type {string} */ companyId, /** @type {string} */ op) {
  const access = await loadAccess(store, keys, userId, companyId);
  if (access.role !== CUSTOM || !access.def || !Object.hasOwn(OPERATIONS, op)) throw noAccess();
  if (!can(access, ...OPERATIONS[op])) throw noAccess();
  return access;
}

/**
 * Save one permitted change for a member with a custom role. Built-in roles save the whole company instead.
 * @param {Store} store account store
 * @param {object} keys data encryption keys
 * @param {Auth} auth signed-in user and session
 * @param {string} companyId
 * @param {{op: unknown, args: unknown, ifMatch: unknown}} change
 * @param {number} [now]
 * @param {() => Promise<any>} [portal] the portal store
 * @returns {Promise<{version: number, updatedAt: number, id: string}>}
 */
export async function putRoleChange(store, keys, auth, companyId, change, now = Date.now(), portal = undefined) {
  const op = String(change.op);
  await roleFor(store, keys, auth.user.id, companyId, op);
  const expected = expectedVersion(change.ifMatch);
  const target = { store, keys, auth, companyId, now };
  return withCompanyLock(store, companyId, async () => {
    const access = await roleFor(store, keys, auth.user.id, companyId, op);
    return checkedRoleChange(target, { access, op, expected }, change, portal);
  });
}

/** The check and the write of a role change, with the company locked. */
async function checkedRoleChange(/** @type {Target} */ target, /** @type {Record<string, any>} */ asked,
  /** @type {{args: unknown}} */ change, /** @type {(() => Promise<any>) | undefined} */ portal) {
  const { store, keys, auth, companyId, now } = target;
  const { access, op, expected } = asked;
  const record = await store.getData(companyId);
  // the current version is all a refused caller learns: not when it was saved
  if (!record || record.version !== expected) throw conflict(record && { version: record.version });
  const previous = decryptJson(keys, companyId, record);
  const args = /** @type {Record<string, any>} */ (change.args && typeof change.args === 'object' ? change.args : {});
  const email = auth.user.email;
  const today = new Date(now).toISOString().slice(0, 10);
  const result = applyOperation(op, { data: previous, role: access.def, args, email, now, today });
  const broken = checkSave(previous, result.data);
  let problems = broken.length ? broken : attributionProblems(previous, result.data, email, now);
  if (!problems.length) problems = await portalSaveProblems(portal, companyId, previous, result.data);
  const about = { op, roleId: access.roleId, ids: result.ids, ...(result.fields ? { fields: result.fields } : {}) };
  if (problems.length) {
    const detail = { version: expected, ...about, ...refusalDetail(problems) };
    await audit(store, { companyId, userId: auth.user.id, action: 'data.refused', detail }, now);
    // the rule's own words can quote a plan's balance or another person's holding
    throw new AccountError(422, 'ledger_rejected',
      'Not saved: this change breaks a ledger rule. Ask an owner or admin to look at it.');
  }
  const saved = await write(target, expected, result.data, 'data.role_change', about);
  return { ...saved, id: result.ids[0] || '' };
}
