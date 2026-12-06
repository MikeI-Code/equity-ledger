// What can go in a package: the catalog. One entry per document, from every source the app has:
//   generated documents (certificates, grant notices, SAFE terms, consents, agreements, formation packets, investor updates,
//   the ownership summary, funding history and incumbency), uploaded originals (Documents > Import a document), signed
//   documents and their certificates of completion, reports as CSV, the Open Cap Table export, and valuation draft reports.
// Pure: everything that needs the page (rendering a document, reading an upload, fetching a signed PDF) is passed in
// through `ctx`, so this runs under `npm test` with fakes.
//   ctx = { data, asOf, today,
//           html(kind, id)        -> string | null   generated documents (main.js docHtml)
//           csv(name)             -> string          'captable' | 'ledger' | 'stakeholders'
//           ocf()                 -> string          the OCF export as JSON text
//           uploads               -> [{ id, filename, mime, type, typeLabel, uploadedAt }] | null
//                                    formation: true for a document filed by the formation import (FORMATION-IMPORT.md); holderIds: the stakeholders it is linked to
//           loadUpload(id)        -> Uint8Array      the original, byte for byte
//           envelopes             -> [{ id, docRef, title, status, completedAt, files? }]
//           loadSigned(id, kind)  -> Uint8Array,     kind: 'signed' | 'certificate'
//           signedImports         -> [{ id, title, completedAt, verification: {status, label}, sourceOrigin, hasCertificate, holderIds }] | null
//                                    signed envelopes imported from another SignuDoc instance (SIGNED-IMPORT.md), filed ones only
//           loadImported(id, kind)-> Uint8Array }    the original bytes, unchanged
import { deriveState, fundingRounds, PACKET_DOCS } from './model.js';
import { TEMPLATES } from './templates.js';
import { parseDocRef } from './signhelp.js';
import { csvText } from './packages.js';
import { allDecisions, decisionRows, resolvedConflicts } from './decisions.js';

export const roundKey = (r) => `${r.kind}|${r.date}|${r.name}`;
export const roundOptions = (data) => fundingRounds(data).map(r => ({ key: roundKey(r), label: `${r.name} (${r.date})` }));

// Document types that are corporate formation records, and the ones that exist to carry the company EIN.
const FORMATION_TYPES = new Set(['ein_notice', 'ein_verification', 'agent_designation', 'charter', 'charter_amendment', 'franchise_tax', 'bylaws', 'written_consent', 'stock_purchase', 'election_83b', 'ss4', 'form_8821', 'incorporator_consent', 'secretary_certificate', 'ciiaa', 'indemnification', 'escrow_instructions', 'stock_assignment', 'stock_certificate', 'proof_83b']);
const EIN_TYPES = new Set(['ein_notice', 'ein_verification', 'ss4', 'form_8821']);
const MIME_EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };
const extOf = (name, mime) => (/\.(pdf|png|jpe?g)$/i.exec(String(name || ''))?.[1] || MIME_EXT[mime] || 'bin').toLowerCase().replace('jpeg', 'jpg');
const stem = (name) => String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
const dateOf = (v) => { if (!v) return ''; const d = typeof v === 'number' ? new Date(v) : new Date(String(v)); return Number.isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toISOString().slice(0, 10); };

export function buildCatalog(ctx) {
  const { data } = ctx;
  const st = deriveState(data, ctx.asOf);
  const holder = (id) => data.stakeholders.find(s => s.id === id)?.name || 'Unknown';
  const rounds = fundingRounds(data);
  const founding = rounds.find(r => r.kind === 'common');
  const out = [];
  const add = (e) => out.push({ holderIds: [], roundKeys: [], formation: false, signed: false, sensitive: null, mime: 'text/html', ext: 'html', date: ctx.today, ...e });
  const html = (kind, id) => async () => { const h = ctx.html(kind, id); if (h == null) throw new Error('This document could not be generated.'); return h; };
  const roundOfCert = (c) => rounds.filter(r => (r.kind === 'common' || r.kind === 'priced') && r.name === (data.classes.find(k => k.id === c.classId)?.name) && c.date >= r.date && c.date <= r.close).map(roundKey);
  const roundOfSafe = (s) => rounds.filter(r => (r.kind === 'safe' || r.kind === 'note') && r.date === s.date && r.name === (s.label || 'SAFE')).map(roundKey);

  // ---- generated
  add({ ref: 'gen:ownership', source: 'generated', group: 'Company records', title: 'Ownership summary', load: html('room', 'ownership') });
  add({ ref: 'gen:rounds', source: 'generated', group: 'Company records', title: 'Funding history', load: html('room', 'rounds') });
  add({ ref: 'gen:incumbency', source: 'generated', group: 'Company records', title: 'Certificate of incumbency', formation: true, load: html('room', 'incumbency') });
  for (const c of st.certs) add({ ref: 'gen:cert:' + c.id, source: 'generated', group: 'Share certificates', title: `Share certificate ${c.label} - ${holder(c.holderId)}`, date: c.date, holderIds: [c.holderId], roundKeys: roundOfCert(c), formation: !!founding && c.date === founding.date && rounds[0] === founding, load: html('cert', c.id) });
  for (const g of st.grants) add({ ref: 'gen:grant:' + g.id, source: 'generated', group: 'Option grant notices', title: `Option grant notice ${g.label} - ${holder(g.holderId)}`, date: g.date, holderIds: [g.holderId], load: html('grant', g.id) });
  for (const s of st.safes) add({ ref: 'gen:safe:' + s.id, source: 'generated', group: 'SAFEs and notes', title: `${s.label} terms - ${holder(s.holderId)}`, date: s.date, holderIds: [s.holderId], roundKeys: roundOfSafe(s), load: html('safe', s.id) });
  for (const d of (data.drafts || []).filter(x => x.rows?.length)) add({ ref: 'gen:consent:' + d.id, source: 'generated', group: 'Board consents', title: `Board consent - ${d.name}`, date: dateOf(d.created) || ctx.today, holderIds: [...new Set(d.rows.map(r => r.holderId).filter(Boolean))], load: html('consent', d.id) });
  for (const c of data.consents || []) add({ ref: 'gen:wconsent:' + c.id, source: 'generated', group: 'Written consents', title: c.title || 'Written consent', date: dateOf(c.created) || ctx.today, formation: true, load: html('wconsent', c.id) });
  for (const d of data.documents || []) { const t = TEMPLATES.find(x => x.id === d.templateId); if (t) add({ ref: 'gen:doc:' + d.id, source: 'generated', group: 'Your agreements', title: d.title || t.name, date: dateOf(d.created) || ctx.today, holderIds: d.values?.party ? [d.values.party] : [], load: html('saved', d.id) }); }
  for (const p of data.packets || []) {
    if (p.voided) continue;
    for (const [key, name] of PACKET_DOCS) add({ ref: `gen:pkt:${p.id}:${key}`, source: 'generated', group: 'Founder stock packets', title: `${name} - ${holder(p.holderId)}`, date: p.date || ctx.today, holderIds: [p.holderId], formation: true, load: html('pkt', `${p.id}:${key}`) });
  }
  for (const u of data.updates || []) add({ ref: 'gen:update:' + u.id, source: 'generated', group: 'Investor updates', title: `Investor update - ${u.subject}`, date: u.date || ctx.today, holderIds: u.recipients || [], load: html('update', u.id) });

  // ---- uploaded originals: byte for byte
  for (const u of ctx.uploads || []) {
    const known = u.type && u.type !== 'unknown';
    add({ ref: 'up:' + u.id, source: 'upload', group: u.formation ? 'Formation documents' : 'Uploaded documents', holderIds: u.holderIds || [], fromFormation: !!u.formation, title: known ? `${u.typeLabel || u.type} - ${stem(u.filename)}` : stem(u.filename) || 'Uploaded document', ext: extOf(u.filename, u.mime), mime: u.mime || 'application/octet-stream',
      date: dateOf(u.uploadedAt), formation: FORMATION_TYPES.has(u.type), sensitive: EIN_TYPES.has(u.type) ? 'ein' : null, load: () => ctx.loadUpload(u.id) });
  }

  // ---- signed documents and their certificates of completion
  const holdersOfRef = (ref) => {
    const r = parseDocRef(ref); if (!r) return { holderIds: [], roundKeys: [], formation: false };
    if (r.kind === 'packet') { const p = (data.packets || []).find(x => x.id === r.recordId); return { holderIds: p ? [p.holderId] : [], roundKeys: [], formation: true }; }
    if (r.kind === 'safe') { const s = st.safes.find(x => x.id === r.recordId); return { holderIds: s ? [s.holderId] : [], roundKeys: s ? roundOfSafe(s) : [], formation: false }; }
    if (r.kind === 'template') { const d = (data.documents || []).find(x => x.id === r.recordId); return { holderIds: d?.values?.party ? [d.values.party] : [], roundKeys: [], formation: false }; }
    return { holderIds: [], roundKeys: [], formation: false };
  };
  for (const e of ctx.envelopes || []) {
    const has = (k) => e.files ? !!e.files[k] : (k === 'certificate' ? ['completed', 'declined', 'voided'].includes(e.status) : e.status === 'completed');
    const rel = holdersOfRef(e.docRef), when = dateOf(e.completedAt || e.updatedAt) || ctx.today, title = e.title || 'Signed document';
    if (has('signed')) add({ ref: `sig:${e.id}:signed`, source: 'signed', group: 'Signed documents', title: `${title} (signed)`, ext: 'pdf', mime: 'application/pdf', date: when, signed: true, ...rel, load: () => ctx.loadSigned(e.id, 'signed') });
    if (has('certificate')) add({ ref: `sig:${e.id}:certificate`, source: 'signed', group: 'Signed documents', title: `${title} (certificate of completion)`, ext: 'pdf', mime: 'application/pdf', date: when, signed: e.status === 'completed', ...rel, load: () => ctx.loadSigned(e.id, 'certificate') });
  }

  // ---- signed envelopes imported from another SignuDoc instance: the original signed PDF and its certificate, byte for byte.
  // One that did not verify says so in its title and is not counted as a signed document.
  for (const s of ctx.signedImports || []) {
    const ok = s.verification?.status === 'verified', flag = ok ? '' : ` [${s.verification?.label || 'not verified'}]`, when = dateOf(s.completedAt) || ctx.today, title = s.title || 'Signed document';
    const from = s.sourceOrigin ? ' from ' + s.sourceOrigin.replace(/^https?:\/\//, '') : '';
    const rel = { holderIds: s.holderIds || [], roundKeys: [], formation: false };
    add({ ref: `imp:${s.id}:signed`, source: 'signed', group: 'Signed documents (imported)', title: `${title} (signed, imported${from})${flag}`, ext: 'pdf', mime: 'application/pdf', date: when, signed: ok, ...rel, load: () => ctx.loadImported(s.id, 'signed') });
    if (s.hasCertificate) add({ ref: `imp:${s.id}:certificate`, source: 'signed', group: 'Signed documents (imported)', title: `${title} (certificate of completion, imported${from})${flag}`, ext: 'pdf', mime: 'application/pdf', date: when, signed: ok, ...rel, load: () => ctx.loadImported(s.id, 'certificate') });
  }

  // ---- reports and the OCF export
  add({ ref: 'rep:captable', source: 'report', group: 'Reports', title: `Ownership table as of ${ctx.asOf}`, ext: 'csv', mime: 'text/csv', load: () => ctx.csv('captable') });
  add({ ref: 'rep:ledger', source: 'report', group: 'Reports', title: 'Transaction ledger', ext: 'csv', mime: 'text/csv', load: () => ctx.csv('ledger') });
  add({ ref: 'rep:stakeholders', source: 'report', group: 'Reports', title: 'Stakeholder list', ext: 'csv', mime: 'text/csv', load: () => ctx.csv('stakeholders') });
  add({ ref: 'ocf:export', source: 'ocf', group: 'Reports', title: 'Open Cap Table (OCF) export', ext: 'json', mime: 'application/json', load: () => ctx.ocf() });

  // ---- the decision record and the conflicts that were settled: files like any other, so each gets its SHA-256 in the manifest
  if (allDecisions(data).length) add({ ref: 'rec:decisions', source: 'report', group: 'Decision record', title: 'Decision record (who accepted, rejected or issued what)', ext: 'csv', mime: 'text/csv', load: () => csvText(decisionRows(data)) });
  if (resolvedConflicts(data).length) add({ ref: 'rec:conflicts', source: 'report', group: 'Decision record', title: 'Resolved import conflicts (values by source, evidence, choice)', ext: 'json', mime: 'application/json', load: () => JSON.stringify(resolvedConflicts(data).map((d) => ({ id: d.id, at: d.at, actor: d.actor, source: d.source, summary: d.summary, ledgerIds: d.ledgerIds, docIds: d.docIds, resolution: d.resolution })), null, 2) });

  // ---- valuation draft reports
  for (const r of data.valuationRuns || []) add({ ref: 'val:' + r.id, source: 'valuation', group: 'Valuation reports', title: `Valuation draft report - ${r.label || r.asOf}`, date: dateOf(r.createdAt) || r.asOf || ctx.today, load: html('val', r.id) });

  return { entries: out, rounds: roundOptions(data) };
}

// The package's items in order, matched to catalog entries. Items whose document is gone (a deleted upload, a removed
// agreement) come back in `missing` so the page can say so instead of silently dropping them.
export function resolveItems(pkg, entries) {
  const by = new Map(entries.map(e => [e.ref, e]));
  const found = [], missing = [];
  for (const i of pkg.items || []) { const e = by.get(i.ref); if (e) found.push(e); else missing.push(i); }
  return { found, missing };
}
