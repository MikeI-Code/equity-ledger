// Formation provider import: the server half (FORMATION-IMPORT.md). No HTTP here: ../accounts.js serves it.
//  - The browser reads the record and the files; what it stages is a pending import (kind 'formation') holding the MINIMISED record
//    (date of birth, phone numbers and founder addresses are not in it), plus the ids of the documents it already stored through the
//    normal document store with status 'pending'. Nothing here touches company data: an owner or admin accepts in the app.
//  - The record is re-validated here from its own fields (a client cannot slip a personal-data key in: assertNoPiiKeys refuses it).
//  - Accepting marks the staged documents filed; discarding deletes them. Both are done by the pending-import resolver.
import { AccountError, requireRole, validId } from './service.js';
import { stagePending } from './mcp.js';
import { documentStatus, setDocumentStatus } from './documents.js';
import { parseFormationRecord, assertNoPiiKeys, FormationError, proposeFormation, proposalCounts } from '../../../src/formationImport.js';

const WRITE = ['owner', 'admin'];
export const MAX_STAGED_DOCS = 300;
const bad = (m, code = 'invalid_request') => new AccountError(400, code, m);
const audit = (store, a, now) => store.addAudit({ companyId: a.companyId, userId: a.userId, action: a.action, detail: a.detail || {}, at: now });
// what proposals are measured against when the company has no data yet
export const blankData = () => ({ company: {}, stakeholders: [], classes: [], pools: [], ledger: [], fmvs: [], elections83b: [], packages: [] });

// A record that was already parsed (the app sends its minimised record) goes back through the same parser, so the same rules and limits apply.
export function sanitizeRecord(r) {
  assertNoPiiKeys(r);
  const raw = { application: { id: r.id, status: r.status, submitted_at: r.submittedAt, created: r.createdAt,
    company: { legal_name: r.company?.legalName, incorporation_state: r.company?.state, type: r.company?.type, address: r.company?.address, url: r.company?.website },
    equity: { number_of_shares: r.equity?.numberOfShares, equity_pool_percentage: r.equity?.poolPercentage, total_units: r.equity?.totalUnits },
    founders: (r.founders || []).map((f) => ({ first_name: f.name, last_name: '', email: f.email, board_member: f.boardMember, officer_roles: f.officerRoles, ownership_percentage: f.ownershipPercentage, shares: f.shares, title: f.title,
      vesting: f.vesting ? { cliff_months: f.vesting.cliffMonths, duration_months: f.vesting.durationMonths, start: f.vesting.start } : undefined })),
    documents: (r.documents || []).map((d) => ({ name: d.name, url: d.fileId || '' })) } };
  return parseFormationRecord(raw).record;
}

// body: { record, docs: [{ docId, name, type, recordIndex, path }] }. -> { importId, counts }
export async function stageFormationImport(store, keys, auth, companyId, body, now = Date.now()) {
  await requireRole(store, auth.user.id, companyId, WRITE);
  let record;
  try { record = sanitizeRecord(body?.record); } catch (e) { if (e instanceof FormationError) throw bad(e.message + (e.problems?.length ? ' ' + e.problems.slice(0, 5).join(' ') : ''), 'invalid_record'); throw e; }
  const docs = Array.isArray(body?.docs) ? body.docs : [];
  if (docs.length > MAX_STAGED_DOCS) throw bad(`Stage at most ${MAX_STAGED_DOCS} documents at a time.`);
  const kept = [];
  for (const d of docs) {
    if (!validId(String(d?.docId || ''))) throw bad('One of the documents has no valid id.');
    const st = await documentStatus(store, keys, companyId, String(d.docId));
    if (!st || st.status !== 'pending' || !st.formation) throw new AccountError(409, 'not_staged', 'A document was not stored for this import. Upload it again.');
    kept.push({ docId: String(d.docId), name: String(d.name || '').slice(0, 300), path: String(d.path || '').slice(0, 400), sha256: st.sha256, type: String(d.type || '').slice(0, 40), recordIndex: Number.isInteger(d.recordIndex) ? d.recordIndex : null });
  }
  const counts = { ...proposalCounts(proposeFormation(record, blankData(), {}), record), documents: kept.length };
  const rec = await stagePending(store, keys, { user: auth.user, token: { id: null, name: 'Formation import' } }, companyId,
    { kind: 'formation', target: 'this_company', payload: { kind: 'formation', record, docs: kept }, counts, extra: { formationDocIds: kept.map((d) => d.docId) } }, now);
  await audit(store, { companyId, userId: auth.user.id, action: 'formation_import.staged', detail: { importId: rec.id, founders: record.founders.length, documents: kept.length } }, now);
  return { importId: rec.id, counts };
}

// Called by the pending-import resolver: accept marks the staged documents filed, discard deletes them. Idempotent.
// extraIds: documents the reviewer added while reviewing (stored as pending by the app, listed in the accept body). Only a pending
// document that carries the formation marker is filed, and one whose bytes are already filed on the company is dropped (dedupe).
export async function settleFormationBatch(store, keys, auth, companyId, importId, docIds, action, now = Date.now(), extraIds = []) {
  let filed = 0, dropped = 0;
  const staged = new Set(docIds || []);
  const extra = action === 'accept' ? [...new Set((Array.isArray(extraIds) ? extraIds : []).map(String))].filter((id) => validId(id) && !staged.has(id)).slice(0, MAX_STAGED_DOCS) : [];
  const filedHashes = new Set();
  if (extra.length) for (const row of await store.listDocuments(companyId)) { if (staged.has(row.id) || extra.includes(row.id)) continue; const st = await documentStatus(store, keys, companyId, row.id); if (st && st.status === 'filed' && st.sha256) filedHashes.add(st.sha256); }
  for (const id of [...(docIds || []), ...extra]) {
    const st = await documentStatus(store, keys, companyId, id);
    if (!st || st.status !== 'pending') continue;
    if (!staged.has(id) && !st.formation) continue; // not part of a formation import: left alone
    if (!staged.has(id) && st.sha256 && filedHashes.has(st.sha256)) { await store.deleteDocument(companyId, id); dropped++; continue; }
    if (!staged.has(id) && st.sha256) filedHashes.add(st.sha256);
    if (action === 'accept') { await setDocumentStatus(store, keys, companyId, id, 'filed', now); filed++; }
    else { await store.deleteDocument(companyId, id); dropped++; }
  }
  await audit(store, { companyId, userId: auth.user.id, action: action === 'accept' ? 'formation_import.filed' : 'formation_import.discarded', detail: { importId, filed, dropped } }, now);
  return { filed, dropped };
}
