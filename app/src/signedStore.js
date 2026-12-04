// Where imported signed envelopes live (SIGNED-IMPORT.md). One interface, two backends:
//   server mode        the account API: the signed PDF, the certificate and the record are separate AES-GCM ciphertexts per company
//                      (api/_lib/accounts/signedImport.js). New ones are staged as a pending import; an owner or admin accepts.
//   browser-only mode  IndexedDB, in the same database as uploaded documents (docStore.js), keyed by the signed-in account. There is
//                      no pending store without a server, so an import is filed when it is confirmed in the review.
// A summary: { id, status, title, envelopeId, sourceUrl, sourceOrigin, sourceKey, sha256, verification: {status, label}, completedAt,
//   importedAt, importedBy, signerCount, hasCertificate, size, filedAt }. The full record adds envelope, files, provenance, text.
import { createDocStore, newDocId } from './docStore.js';
import { summaryOf } from './signedImport.js';
import * as remote from './store.js';

function serverBackend({ companyId, canWrite }) {
  return {
    kind: 'server', canWrite, pending: true,
    list: async () => (await remote.sgiList(companyId)).imports,
    get: async (id) => (await remote.sgiGet(companyId, id)).import,
    file: (id, kind) => remote.sgiFile(companyId, id, kind),
    // upload the originals raw, then let the server re-verify, dedupe and park it as pending
    stage: async ({ signedBytes, certBytes, claims }) => {
      const { id } = await remote.sgiBegin(companyId);
      await remote.sgiPutFile(companyId, id, 'signed', signedBytes);
      if (certBytes) await remote.sgiPutFile(companyId, id, 'certificate', certBytes);
      return remote.sgiStage(companyId, id, claims);
    },
    stageBatch: (ids) => remote.sgiBatch(companyId, ids),
    accept: (importId, keep) => remote.acceptPendingImport(companyId, importId, { keep }),
    discard: (importId) => remote.discardPendingImport(companyId, importId),
    pull: { call: (body) => remote.sgiPull(companyId, body), file: (body) => remote.sgiPullFile(companyId, body) },
  };
}

// Two document rows per envelope: the signed PDF carries the record, the certificate points back at it. Neither is ever updated.
function browserBackend({ owner, canWrite, idb }) {
  const docs = createDocStore({ serverMode: false, owner, canWrite, idb });
  const signedRows = async () => (await docs.list()).filter((d) => d.signedImport?.role === 'signed');
  return {
    kind: 'browser', canWrite, pending: false,
    list: async () => (await signedRows()).map((d) => summaryOf(d.signedImport.rec, { status: 'filed', sourceKey: d.signedImport.rec.sourceKey, filedAt: d.uploadedAt })),
    get: async (id) => { const d = (await signedRows()).find((x) => x.id === id); if (!d) throw new Error('Signed import not found.'); return { ...d.signedImport.rec, status: 'filed' }; },
    file: async (id, kind) => {
      const d = (await signedRows()).find((x) => x.id === id); if (!d) throw new Error('Signed import not found.');
      const fid = kind === 'signed' ? id : d.signedImport.certId; if (!fid) throw new Error('This import has no certificate.');
      return docs.file(fid);
    },
    // rec: the record (signedImport.js buildRecord) with sourceKey; bytes as received
    fileNow: async ({ rec, signedBytes, certBytes, by }) => {
      const now = Date.now(), certId = certBytes ? newDocId() : null;
      const base = { mime: 'application/pdf', type: 'signed_import', typeLabel: 'Signed import', uploadedAt: now, uploadedBy: by, status: 'filed', applied: [] };
      if (certBytes) await docs.put({ ...base, id: certId, filename: rec.files.certificate.name, sha256: rec.files.certificate.sha256, signedImport: { role: 'certificate', of: rec.id } }, certBytes);
      await docs.put({ ...base, id: rec.id, filename: rec.files.signed.name, sha256: rec.files.signed.sha256, signedImport: { role: 'signed', certId, rec: { ...rec, status: 'filed' } } }, signedBytes);
      return summaryOf(rec, { status: 'filed', sourceKey: rec.sourceKey, filedAt: now });
    },
  };
}

// ctx: { serverMode, companyId, canWrite, owner, idb? }
export function createSignedStore({ serverMode, companyId, canWrite, owner, idb }) {
  if (serverMode) { if (!companyId) throw new Error('Open a company first.'); return serverBackend({ companyId, canWrite }); }
  return browserBackend({ owner: String(owner || '').toLowerCase() || 'local', canWrite, idb });
}
export const newImportId = () => newDocId().replace(/^doc_/, 'sgi_');
