// Where uploaded documents live. One interface, two backends:
//   server mode        the account API: the PDF and the record are separate AES-GCM ciphertexts per company (see
//                      api/_lib/accounts/documents.js); viewers read, owners and admins write.
//   browser-only mode  IndexedDB ("equity-ledger-documents"), keyed by the signed-in account. The file never leaves
//                      this browser.
// A record: { id, filename, mime, size, type, typeLabel, uploadedAt, uploadedBy, sha256, text, fields: {name: value},
//   snippets: {name: source text}, applied: [{id, label}], status }.
import { signedElsewhere } from './docTypes.js';
import { docList, docGet, docPutRecord, docPutFile, docFile, docDelete } from './store.js';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const ACCEPTED = /\.(?:pdf|png|jpe?g)$/i;

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export function newDocId() {
  const a = new Uint8Array(9); crypto.getRandomValues(a);
  return 'doc_' + btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const summary = (r, size, mime) => ({ signedImport: r.signedImport, id: r.id, filename: r.filename, type: r.type, typeLabel: r.typeLabel, size: r.size ?? size, mime: r.mime ?? mime, uploadedAt: r.uploadedAt, uploadedBy: r.uploadedBy, sha256: r.sha256, applied: r.applied || [], signedElsewhere: signedElsewhere(r), status: r.status || 'filed', formation: r.formation ? { importId: r.formation.importId, path: r.formation.path || '' } : null });

// ---------------------------------------------------------------------------------------------- IndexedDB
const DB = 'equity-ledger-documents', STORE = 'docs';
function openDb(idb) {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB, 1);
    req.onupgradeneeded = () => { const s = req.result.createObjectStore(STORE, { keyPath: 'key' }); s.createIndex('owner', 'owner'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('This browser could not open its document storage.'));
  });
}
const wrap = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
function idbStore({ owner, idb = globalThis.indexedDB }) {
  if (!idb) throw new Error('This browser has no document storage (IndexedDB).');
  const key = (id) => owner + '|' + id;
  const run = async (mode, fn) => { const db = await openDb(idb); try { const tx = db.transaction(STORE, mode); const out = await fn(tx.objectStore(STORE)); await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }); return out; } finally { db.close(); } };
  return {
    kind: 'browser', canWrite: true,
    list: async () => (await run('readonly', (s) => wrap(s.index('owner').getAll(owner)))).map((x) => summary(x.record, x.bytes?.byteLength)).sort((a, b) => b.uploadedAt - a.uploadedAt),
    get: async (id) => { const x = await run('readonly', (s) => wrap(s.get(key(id)))); if (!x) throw new Error('Document not found.'); return x.record; },
    // file and record together, so a half-saved upload cannot exist
    put: async (record, bytes) => { await run('readwrite', (s) => wrap(s.put({ key: key(record.id), owner, record: { ...record, size: bytes.byteLength }, bytes }))); },
    updateRecord: async (record) => { await run('readwrite', async (s) => { const x = await wrap(s.get(key(record.id))); if (!x) throw new Error('Document not found.'); await wrap(s.put({ ...x, record: { ...record, size: x.bytes.byteLength } })); }); },
    file: async (id) => { const x = await run('readonly', (s) => wrap(s.get(key(id)))); if (!x) throw new Error('Document not found.'); return { blob: new Blob([x.bytes], { type: x.record.mime || 'application/octet-stream' }), filename: x.record.filename }; },
    remove: async (id) => { await run('readwrite', (s) => wrap(s.delete(key(id)))); },
  };
}

// ---------------------------------------------------------------------------------------------- server
function serverStore({ companyId, canWrite }) {
  return {
    kind: 'server', canWrite,
    list: async () => (await docList(companyId)).documents,
    get: async (id) => (await docGet(companyId, id)).document,
    put: async (record, bytes) => { await docPutFile(companyId, record.id, bytes); await docPutRecord(companyId, record.id, record); },
    updateRecord: async (record) => { await docPutRecord(companyId, record.id, record); },
    file: (id) => docFile(companyId, id),
    remove: async (id) => { await docDelete(companyId, id); },
  };
}

// ctx: { serverMode, companyId, canWrite, owner } -> the store for the open company
export function createDocStore({ serverMode, companyId, canWrite, owner, idb }) {
  if (serverMode) { if (!companyId) throw new Error('Open a company first.'); return serverStore({ companyId, canWrite }); }
  return { ...idbStore({ owner: String(owner || '').toLowerCase() || 'local', idb }), canWrite };
}

// Saves a blob as a file download.
export function saveBlob(blob, filename) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
