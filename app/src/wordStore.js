// @ts-check
// Where the Word template files live. Server mode: the account API, encrypted per company. Browser-only mode:
// IndexedDB, keyed by the signed-in account, so that the file never leaves the browser. A stored file never changes.
import { serverMode, currentCompany } from './store.js';

/**
 * @typedef {object} WordStore
 * @property {(id: string, bytes: Uint8Array) => Promise<void>} put
 * @property {(id: string) => Promise<Uint8Array>} get
 */

const DB = 'equity-ledger-word-templates';
const TABLE = 'files';

/** @type {(request: IDBRequest) => Promise<any>} */
const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** @returns {WordStore} */
function browserStore(/** @type {string} */ owner) {
  const key = (/** @type {string} */ id) => `${owner}|${id}`;
  const run = async (/** @type {IDBTransactionMode} */ mode, /** @type {(s: IDBObjectStore) => IDBRequest} */ task) => {
    if (!globalThis.indexedDB) throw new Error('This browser has no document storage (IndexedDB).');
    const opening = indexedDB.open(DB, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(TABLE);
    const db = await done(opening);
    try {
      return await done(task(db.transaction(TABLE, mode).objectStore(TABLE)));
    } finally {
      db.close();
    }
  };
  return {
    put: async (id, bytes) => {
      await run('readwrite', (s) => s.add(bytes, key(id)));
    },
    get: async (id) => {
      const bytes = await run('readonly', (s) => s.get(key(id)));
      if (!bytes) throw new Error('This template file is not in this browser. Upload it again.');
      return bytes;
    },
  };
}

/** @returns {WordStore} */
function serverStore(/** @type {string} */ companyId) {
  const base = /** @type {any} */ (globalThis).EQUITY_ACCOUNT_API || '/api/account';
  const url = (/** @type {string} */ id) =>
    `${base}/companies/${encodeURIComponent(companyId)}/word-templates/${encodeURIComponent(id)}/file`;
  const call = async (/** @type {string} */ id, /** @type {RequestInit} */ init) => {
    const response = await fetch(url(id), { credentials: 'same-origin', ...init }).catch(() => {
      throw new Error('Cannot reach the server. Check your connection.');
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body?.error?.message || `The server refused the request (${response.status}).`);
    }
    return response;
  };
  return {
    put: async (id, bytes) => {
      await call(id, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes.slice() });
    },
    get: async (id) => new Uint8Array(await (await call(id, {})).arrayBuffer()),
  };
}

/**
 * @param {string} owner the signed-in email, for browser-only accounts
 * @returns {WordStore} the store of the company that is open now
 */
export function wordStore(owner) {
  if (!serverMode()) return browserStore(owner.toLowerCase());
  const company = /** @type {{ id: string } | null} */ (currentCompany());
  if (!company) throw new Error('Open a company first.');
  return serverStore(company.id);
}
