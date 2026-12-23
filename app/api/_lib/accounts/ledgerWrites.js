// @ts-check
// The only code that overwrites a company's data. Three operations, each audited:
//   putCompanyData     a normal save (owner or admin). It may only add to the ledger: ledgerCheck.js compares it with
//                      what is stored, and the compare-and-set on the version it was checked against leaves no gap.
//                      New entries carry the saver's name and the time, except in a history import into an empty
//                      ledger, which has to be asked for and is audited as one.
//   restoreVersion     an owner puts an earlier version back. This is the one way history moves backwards.
//   clearCompanyData   an owner empties the company (earlier versions stay restorable).
import { requireRole, AccountError, audit, checkData } from './service.js';
import { encryptJson, decryptJson } from './datakey.js';
import { checkSave } from '../../../src/ledgerCheck.js';
import { attributionProblems } from '../../../src/attribution.js';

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
    companyId, version: expected + 1, ...encryptJson(keys, companyId, data), updatedAt: now, updatedBy: auth.user.id,
  };
  if (!(await store.casData(companyId, expected, record))) throw conflict(await store.getData(companyId));
  const entry = { companyId, userId: auth.user.id, action, detail: { version: record.version, bytes, ...detail } };
  await audit(store, entry, now);
  return { version: record.version, updatedAt: now };
}

/**
 * Save the company's data over the version the caller edited.
 * @param {Store} store account store
 * @param {object} keys data encryption keys
 * @param {Auth} auth signed-in user and session
 * @param {string} companyId
 * @param {{data: Data|null, ifMatch: number|string, importHistory?: boolean}} change
 * @param {number} [now]
 * @returns {Promise<{version: number, updatedAt: number}>}
 */
export async function putCompanyData(store, keys, auth, companyId, change, now = Date.now()) {
  const { data, ifMatch } = change;
  await requireRole(store, auth.user.id, companyId, WRITE);
  const expected = expectedVersion(ifMatch);
  checkData(data);
  const record = await currentRecord(store, companyId, expected);
  const previous = decryptJson(keys, companyId, record);
  const broken = checkSave(previous, data);
  const imported = change.importHistory === true && !previous?.ledger?.length;
  let problems = broken;
  if (!problems.length && !imported) problems = attributionProblems(previous, data, auth.user.email, now);
  if (problems.length) {
    const detail = { version: expected, ...refusalDetail(problems) };
    await audit(store, { companyId, userId: auth.user.id, action: 'data.refused', detail }, now);
    throw refused(problems);
  }
  const target = { store, keys, auth, companyId, now };
  if (!imported) return write(target, expected, data, 'data.updated');
  return write(target, expected, data, 'data.history_imported', { entries: data?.ledger?.length || 0 });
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
export async function restoreVersion(store, keys, auth, companyId, version, ifMatch, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, OWNER);
  const old = await store.getVersion(companyId, Number(version));
  if (!old) throw new AccountError(404, 'not_found', 'That version is no longer kept.');
  const current = await store.getData(companyId);
  const expected = expectedVersion(ifMatch ?? current?.version);
  const data = decryptJson(keys, companyId, old);
  return write({ store, keys, auth, companyId, now }, expected, data, 'data.restored', { restored: Number(version) });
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
  return write({ store, keys, auth, companyId, now }, expected, null, 'data.cleared');
}
