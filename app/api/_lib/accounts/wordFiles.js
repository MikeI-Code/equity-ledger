// @ts-check
// A company's Word templates, the files only: what they are called and what they are for is in the company record.
// Each file is one AES-256-GCM ciphertext, AAD "company:<id>|wordtpl:<id>:file". A stored file never changes (a new
// version is a new file), so a document can always be made again exactly as it was. Members read; owners and admins
// add. No HTTP here: ../accounts.js serves the routes.
import { encryptBytes, decryptBytes } from './datakey.js';
import { AccountError, requireRole, ROLES, validId } from './service.js';
import { openDocx } from '../../../src/docxRead.js';
import { OFFICE_LIMITS } from '../../../src/officeZip.js';

export const MAX_WORD_FILES = 300;
export const MAX_WORD_BYTES = OFFICE_LIMITS.maxFileBytes;
const scope = (/** @type {string} */ id) => `wordtpl:${id}:file`;

/** @typedef {any} Store */
/** @typedef {{ user: { id: string } }} Auth */

const checkId = (/** @type {string} */ id) => {
  if (!validId(id)) throw new AccountError(404, 'not_found', 'Template file not found.');
  return id;
};

/**
 * @param {Store} store
 * @param {any} keys
 * @param {Auth} auth
 * @param {{ companyId: string, fileId: string, bytes: Uint8Array, now?: number }} upload
 */
export async function putWordFile(store, keys, auth, { companyId, fileId, bytes, now = Date.now() }) {
  await requireRole(store, auth.user.id, companyId, ['owner', 'admin']);
  checkId(fileId);
  if (bytes.length > MAX_WORD_BYTES) throw new AccountError(413, 'payload_too_large', 'Templates may be at most 5 MB.');
  try {
    await openDocx(bytes); // the same refusals as in the browser: macros, outside content, tracked changes
  } catch (e) {
    throw new AccountError(400, 'unsupported_file', e instanceof Error ? e.message : 'Not a Word document.');
  }
  if (await store.countWordFiles(companyId) >= MAX_WORD_FILES) {
    throw new AccountError(400, 'invalid_request', `A company can keep at most ${MAX_WORD_FILES} template files.`);
  }
  const file = encryptBytes(keys, companyId, Buffer.from(bytes), scope(fileId));
  const added = await store.insertWordFile({ id: fileId, companyId, size: bytes.length, createdAt: now, file });
  if (!added) throw new AccountError(409, 'exists', 'That file is already stored. Upload a new version instead.');
  await store.addAudit({
    companyId, userId: auth.user.id, action: 'word_template.uploaded', detail: { fileId, size: bytes.length }, at: now,
  });
  return { id: fileId, size: bytes.length };
}

/**
 * @param {Store} store
 * @param {any} keys
 * @param {Auth} auth
 * @param {string} companyId
 * @param {string} fileId
 * @returns {Promise<Buffer>}
 */
export async function getWordFile(store, keys, auth, companyId, fileId) {
  await requireRole(store, auth.user.id, companyId, ROLES);
  return readWordFile(store, keys, companyId, fileId);
}

/**
 * A stored file, for server code that has already decided who may see what is made from it.
 * @param {Store} store
 * @param {any} keys
 * @param {string} companyId
 * @param {string} fileId
 * @returns {Promise<Buffer>}
 */
export async function readWordFile(store, keys, companyId, fileId) {
  const row = await store.getWordFile(companyId, checkId(fileId));
  if (!row) throw new AccountError(404, 'not_found', 'Template file not found.');
  return decryptBytes(keys, companyId, row.file, scope(row.id));
}
