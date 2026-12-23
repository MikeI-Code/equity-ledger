// Importing completed e-signature envelopes from another SignuDoc instance (see SIGNED-IMPORT.md).
// Pure and isomorphic: the browser, the account server and `npm test` all run this file. Nothing here reads or writes a
// store; text extraction is passed in (`getPdfText`), so the caller decides between pdf.js in a browser and in Node.
//
// What SignuDoc produces for a completed envelope (read from its source, signudoc/src/lib/services/pdf-finalize.ts and
// docs/api.md), and so what this file reads:
//   * the signed PDF            GET /api/v1/envelopes/{id}/files/signed      "<title> - signed.pdf"
//   * the certificate of completion, also a PDF   .../files/certificate      "<title> - certificate.pdf"
//     Both PDFs are sealed with a PAdES signature by the issuing install. The certificate is plain drawn text:
//       SignuDoc Certificate of Completion / Envelope ID: / Document title: / Source PDF: / Source document hash: /
//       Signed document SHA-256: / Audit trail fingerprint (SHA-256): / Status: / Completed at: / Signers
//       "1. Name <email> | Signed at <UTC>" with "Signed from IP <ip>" under it / Audit events / How to check this record
//     The recipient copy (emailed to signers) has the emails and IP addresses redacted.
//   * the envelope as JSON (id, title, status, completedAt, signers, metadata) and the audit trail as JSON (with IPs)
// There is no export bundle and no zip: the app reads the PDFs, optionally the JSON, and zips made by the person.
//
// The hash we can check is the one the issuing install printed in its certificate: SHA-256 of the signed PDF's exact
// bytes. We do not validate the PAdES seal itself (see SIGNED-IMPORT.md, "What verification does and does not prove").
import { effectiveLedger } from './corrections.js';

export class SignedImportError extends Error { constructor(message, code = 'invalid') { super(message); this.name = 'SignedImportError'; this.code = code; } }

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const VERIFY = { verified: 'verified', hash_mismatch: 'hash_mismatch', no_certificate: 'no_certificate', certificate_unreadable: 'certificate_unreadable' };
export const VERIFY_LABEL = { verified: 'Verified', hash_mismatch: 'Hash mismatch', no_certificate: 'No certificate', certificate_unreadable: 'Certificate not recognised' };
export const VERIFY_HELP = {
  verified: 'The SHA-256 of the signed PDF equals the hash printed in the certificate of completion.',
  hash_mismatch: 'The signed PDF does not match what its certificate says. It may have been changed after signing, or the files do not belong together. Do not rely on it.',
  no_certificate: 'No certificate of completion came with this file, so its integrity cannot be checked against the issuing install.',
  certificate_unreadable: 'A certificate was supplied but it is not a SignuDoc certificate of completion we can read, so the hash could not be checked.',
};
export const isVerified = (v) => v?.status === VERIFY.verified;

const enc = new TextEncoder();
export const bytesOf = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
export async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', bytesOf(bytes));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export const looksLikePdf = (bytes) => { const b = bytesOf(bytes); return b.length > 8 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d; };
// A PAdES seal puts a /ByteRange in the signature dictionary. This only says a seal is present, not that it is valid.
export function hasSeal(bytes) { return new TextDecoder('latin1').decode(bytesOf(bytes)).includes('/ByteRange'); }

// ---------------------------------------------------------------------------------------------- source identity
// The source instance is the origin of its URL. Uploaded files carry no instance address (the certificate does not name
// the install), so for those it is whatever the person types, or empty.
export function originOf(url) {
  const s = String(url ?? '').trim(); if (!s) return '';
  let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s); } catch { return ''; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  return u.origin.toLowerCase();
}
// One envelope id is unique within an instance, so (source origin, envelope id) names it; with no envelope id (no
// certificate and no JSON) the file hash stands in. Hashed so the table holds no readable address or id.
export const sourceKey = (origin, envelopeId, sha256 = '') => sha256Hex(enc.encode(`${origin || ''}|${envelopeId ? 'env:' + envelopeId : 'sha256:' + sha256}`));

// ---------------------------------------------------------------------------------------------- the certificate
const TS = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?';
const toIso = (s) => { const m = new RegExp(`^(${TS}) UTC$`).exec(String(s || '').trim()); if (!m) return ''; const t = Date.parse(m[1] + 'Z'); return Number.isNaN(t) ? '' : new Date(t).toISOString(); };
const collapse = (t) => String(t ?? '').replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim();
const between = (t, from, to) => { const m = new RegExp(from + '\\s*(.*?)\\s*(?=' + to + ')', 'i').exec(t); return m ? m[1].trim() : ''; };

// Reads the text of a SignuDoc certificate (the sender's or the recipient's copy). Whitespace and line breaks do not matter.
// -> { recognized, completed, envelopeId, title, sourcePdf, sourceHash, signedSha256, auditFingerprint, status, completedAt, redacted, signers[] }
export function parseCertificateText(text) {
  const t = collapse(text);
  const head = /SignuDoc (Certificate of Completion|Audit Certificate)/i.exec(t);
  const envelopeId = /Envelope ID:\s*([A-Za-z0-9_-]{4,128})/.exec(t)?.[1] || '';
  const out = { recognized: !!head && !!envelopeId, kind: head ? (/completion/i.test(head[1]) ? 'completion' : 'audit') : '', completed: false, envelopeId, title: '', sourcePdf: '', sourceHash: '', signedSha256: '', auditFingerprint: '', status: '', completedAt: '', redacted: false, signers: [] };
  if (!out.recognized) return out;
  out.title = between(t, 'Document title:', 'Source PDF:');
  out.sourcePdf = between(t, 'Source PDF:', 'Source document hash:');
  out.sourceHash = /Source document hash:\s*([0-9a-fA-F]{32,128})/.exec(t)?.[1]?.toLowerCase() || '';
  out.signedSha256 = /Signed document SHA-256:\s*([0-9a-fA-F]{64})(?![0-9a-fA-F])/.exec(t)?.[1]?.toLowerCase() || '';
  out.auditFingerprint = /Audit trail fingerprint \(SHA-256\):\s*([0-9a-fA-F]{64})(?![0-9a-fA-F])/.exec(t)?.[1]?.toLowerCase() || '';
  out.status = /Status:\s*(Completed|Declined|Voided|Sent|Draft)/.exec(t)?.[1] || '';
  out.completed = out.kind === 'completion' && out.status === 'Completed';
  const term = new RegExp(`(Completed|Declined|Voided|Recorded) at:\\s*(${TS} UTC|—)`).exec(t);
  out.completedAt = term ? toIso(term[2]) : '';
  // signers: from just after the terminal timestamp to the next section heading
  let sec = term ? t.slice(term.index + term[0].length) : t;
  const stop = /\s(Approvals|Copy recipients|Audit events|How to check this record)\s/.exec(sec);
  if (stop) sec = sec.slice(0, stop.index);
  const re = new RegExp(`(?:^|\\s)(\\d{1,3})\\.\\s+([^|<>]+?)\\s*(?:<([^<>\\s]+@[^<>\\s]+)>)?\\s*(\\|\\s*Approver\\s*)?\\|\\s*(Signed at|Approved at|Declined at|Rejected at|Awaiting (?:signature|approval)(?: when envelope was [a-z]+)?|Not reached)\\s*(${TS} UTC|—)?`, 'g');
  const found = [...sec.matchAll(re)];
  found.forEach((m, i) => {
    const chunk = sec.slice(m.index + m[0].length, i + 1 < found.length ? found[i + 1].index : sec.length);
    const acted = /^(Signed|Approved|Declined|Rejected) at/.exec(m[5]);
    out.signers.push({ step: +m[1], name: m[2].trim(), email: (m[3] || '').toLowerCase(), role: m[4] ? 'approver' : 'signer',
      status: acted ? (/^(Signed|Approved)/.test(acted[1]) ? 'signed' : 'declined') : /^Not reached/.test(m[5]) ? 'pending' : 'notified',
      signedAt: acted && /^(Signed|Approved)/.test(acted[1]) && m[6] ? toIso(m[6]) : '', ip: /(?:Signed|Approved) from IP ([0-9a-fA-F:.]+)/.exec(chunk)?.[1] || '' });
  });
  out.redacted = out.signers.length > 0 && out.signers.every((s) => !s.email);
  return out;
}

// ---------------------------------------------------------------------------------------------- verification
// -> { status, label, sha256, printedSha256, sealPresent, certificateSha256, checks[{id, ok, text}], checkedAt }
export function verifyEnvelope({ signedSha256, sealPresent = false, certificate = null, certificateProvided = false, certificateSha256 = '', api = null, now = Date.now() }) {
  const checks = [], add = (id, ok, text) => checks.push({ id, ok, text });
  let status;
  const printed = certificate?.signedSha256 || '';
  if (!certificateProvided) { status = VERIFY.no_certificate; add('certificate', false, 'No certificate of completion was supplied.'); }
  else if (!certificate?.recognized) { status = VERIFY.certificate_unreadable; add('certificate', false, 'The certificate file is not a SignuDoc certificate we can read.'); }
  else if (!certificate.completed) { status = VERIFY.certificate_unreadable; add('certificate', false, `The certificate does not describe a completed envelope (${certificate.status || 'status unknown'}).`); }
  else if (!printed) { status = VERIFY.certificate_unreadable; add('certificate', false, 'The certificate does not print a signed document hash.'); }
  else {
    add('certificate', true, 'A SignuDoc certificate of completion was read.');
    const ok = printed === signedSha256;
    add('hash', ok, ok ? `The signed PDF's SHA-256 equals the certificate's (${signedSha256.slice(0, 12)}...).` : `The signed PDF's SHA-256 is ${signedSha256.slice(0, 12)}... but the certificate says ${printed.slice(0, 12)}....`);
    status = ok ? VERIFY.verified : VERIFY.hash_mismatch;
    if (api) {
      const idOk = !api.id || api.id === certificate.envelopeId;
      add('envelope_id', idOk, idOk ? 'The certificate and the source instance agree on the envelope id.' : `The certificate is for envelope ${certificate.envelopeId} but the source instance sent envelope ${api.id}.`);
      if (!idOk) status = VERIFY.hash_mismatch;
      if (api.completedAt && certificate.completedAt) {
        const same = Math.abs(Date.parse(api.completedAt) - Date.parse(certificate.completedAt)) < 2000;
        add('completed_at', same, same ? 'The completion times agree.' : 'The completion time on the certificate differs from the source instance.');
      }
    }
  }
  if (certificate?.redacted) add('redacted', true, 'This is the recipient copy of the certificate: signer emails and IP addresses are redacted in it.');
  add('seal', sealPresent, sealPresent ? 'The signed PDF carries a digital seal (not validated here).' : 'No digital seal was found in the signed PDF.');
  return { status, label: VERIFY_LABEL[status], sha256: signedSha256, printedSha256: printed, sealPresent, certificateSha256, checks, checkedAt: new Date(now).toISOString() };
}

const stemOf = (name) => String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/\s+-\s+(signed|certificate)$/i, '').trim();

// Everything about one envelope that is read from its files. signed: {name, bytes}; certificate: {name, bytes} | null;
// api / events: the source instance's JSON when it was pulled (optional); text: the signed PDF's text if the caller already
// read it (with text recognition); getPdfText(bytes) -> Promise<string> reads the text layer.
export async function analyzeEnvelope({ signed, certificate = null, api = null, events = null, source = '', text = null, getPdfText = null, now = Date.now() }) {
  if (!signed || !looksLikePdf(signed.bytes)) throw new SignedImportError(`${signed?.name || 'The signed file'} is not a PDF.`, 'not_pdf');
  if (signed.bytes.length > MAX_FILE_BYTES) throw new SignedImportError(`${signed.name} is larger than 25 MB.`, 'too_large');
  if (certificate && !looksLikePdf(certificate.bytes)) throw new SignedImportError(`${certificate.name} is not a PDF.`, 'not_pdf');
  if (certificate && certificate.bytes.length > MAX_FILE_BYTES) throw new SignedImportError(`${certificate.name} is larger than 25 MB.`, 'too_large');
  const warnings = [];
  const sha = await sha256Hex(signed.bytes);
  let cert = null, certText = '';
  if (certificate) {
    try { certText = getPdfText ? await getPdfText(certificate.bytes) : ''; cert = parseCertificateText(certText); }
    catch (e) { warnings.push('The certificate could not be read: ' + (e?.message || e)); cert = null; }
  }
  if (cert?.recognized && cert.kind === 'audit' && !cert.completed) throw new SignedImportError(`${certificate.name} belongs to an envelope that was not completed (${cert.status || 'no status'}). Only completed envelopes are imported.`, 'not_completed');
  if (api && api.status && api.status !== 'completed') throw new SignedImportError(`The envelope ${api.id || ''} is ${api.status}, not completed.`, 'not_completed');
  let body = text;
  if (body == null && getPdfText) { try { body = await getPdfText(signed.bytes); } catch (e) { body = ''; warnings.push('The text of the signed PDF could not be read: ' + (e?.message || e)); } }
  body = String(body || '').slice(0, 80000); // the head of the text is what is classified; keeps the stored record small
  const certSha = certificate ? await sha256Hex(certificate.bytes) : '';
  const verification = verifyEnvelope({ signedSha256: sha, sealPresent: hasSeal(signed.bytes), certificate: cert, certificateProvided: !!certificate, certificateSha256: certSha, api, now });
  const id = cert?.recognized ? cert.envelopeId : api?.id || '';
  const apiSigners = (api?.signers || []).filter((s) => s.role !== 'cc');
  const signers = (cert?.recognized && cert.signers.length ? cert.signers : apiSigners.map((s, i) => ({ step: s.step || i + 1, name: s.name, email: s.email, role: s.role, status: s.status, signedAt: s.signedAt || '', ip: '' })))
    .map((s) => {
      const a = apiSigners.find((x) => x.email && s.email && x.email.toLowerCase() === s.email.toLowerCase()) || apiSigners.find((x) => x.name === s.name);
      const ev = (events || []).find((e) => e.event === 'signed' && e.actor?.email && s.email && e.actor.email.toLowerCase() === s.email.toLowerCase());
      return { name: s.name, email: s.email || a?.email || '', role: s.role || 'signer', step: s.step, status: s.status, signedAt: s.signedAt || a?.signedAt || '', ip: s.ip || ev?.ipAddress || '' };
    });
  const title = (cert?.recognized && cert.title) || api?.title || stemOf(signed.name) || 'Signed document';
  const completedAt = (cert?.recognized && cert.completedAt) || api?.completedAt || '';
  const origin = originOf(source);
  if (cert?.recognized && !cert.completed && cert.kind === 'completion') warnings.push(`The certificate status is ${cert.status}.`);
  return {
    envelope: { id, title, status: 'completed', completedAt, signers, redacted: !!cert?.redacted, sourcePdf: cert?.sourcePdf || '', sourceHash: cert?.sourceHash || '', auditFingerprint: cert?.auditFingerprint || '' },
    verification, text: body,
    files: { signed: { name: signed.name, size: signed.bytes.length, sha256: sha }, certificate: certificate ? { name: certificate.name, size: certificate.bytes.length, sha256: certSha } : null },
    source: { url: String(source || ''), origin },
    sourceKey: await sourceKey(origin, id, sha),
    warnings, auditEvents: sanitizeEvents(events),
  };
}
// The audit trail of a pulled envelope, kept with the record. Only the fields the API documents, capped.
export function sanitizeEvents(events) {
  if (!Array.isArray(events)) return null;
  const s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
  return events.slice(0, 500).map((e) => ({ at: s(e?.at, 40), event: s(e?.event, 60), actor: { type: s(e?.actor?.type, 20), email: s(e?.actor?.email, 200) }, ipAddress: s(e?.ipAddress, 64) }));
}

// ---------------------------------------------------------------------------------------------- picking files
const isCertName = (n) => /\s-\s*certificate\.pdf$/i.test(n) || /(^|[\s_-])certificate(?:[\s_-]of[\s_-]completion)?\.pdf$/i.test(n);
const isSignedName = (n) => /\s-\s*signed\.pdf$/i.test(n);
const dirOf = (n) => String(n).replace(/[^/\\]*$/, '');
const baseOf = (n) => String(n).split(/[\\/]/).pop();
// Groups the files the person chose (already unzipped: [{name, bytes}]) into envelopes. A certificate is paired with the signed
// PDF whose SHA-256 it prints, which works whatever the files are called; leftovers are paired by file name ("X - signed.pdf"
// with "X - certificate.pdf" in the same folder). JSON files from the API (object: "envelope") are attached by envelope id.
// -> { groups: [{ signed, certificate|null, api|null }], orphans: [{ name, reason }], ignored: [name] }
export async function groupFiles(files, { getPdfText }) {
  const pdfs = [], jsons = [], ignored = [], orphans = [];
  for (const f of files) {
    const base = baseOf(f.name);
    if (/^(\.|__MACOSX)/.test(base) || /(^|\/)__MACOSX\//.test(f.name)) { ignored.push(f.name); continue; }
    if (looksLikePdf(f.bytes)) pdfs.push({ ...f, sha: null, cert: null, isCert: false });
    else if (/\.json$/i.test(base)) jsons.push(f);
    else ignored.push(f.name);
  }
  for (const p of pdfs) {
    const nameSaysCert = isCertName(baseOf(p.name)), nameSaysSigned = isSignedName(baseOf(p.name));
    if (nameSaysSigned) continue;
    let parsed = null;
    try { parsed = parseCertificateText(await getPdfText(p.bytes)); } catch { /* an unreadable PDF is simply not a certificate */ }
    if (parsed?.recognized) { p.cert = parsed; p.isCert = true; } else if (nameSaysCert) { p.isCert = true; p.cert = null; }
  }
  const signed = pdfs.filter((p) => !p.isCert), certs = pdfs.filter((p) => p.isCert);
  for (const s of signed) s.sha = await sha256Hex(s.bytes);
  const used = new Set(), groups = [];
  const takeCert = (s, c) => { used.add(c); groups.push({ signed: { name: s.name, bytes: s.bytes }, certificate: { name: c.name, bytes: c.bytes }, certInfo: c.cert, api: null }); };
  const rest = [];
  for (const s of signed) { const c = certs.find((x) => !used.has(x) && x.cert?.signedSha256 && x.cert.signedSha256 === s.sha); if (c) takeCert(s, c); else rest.push(s); }
  for (const s of rest) {
    const c = certs.find((x) => !used.has(x) && dirOf(x.name) === dirOf(s.name) && stemOf(baseOf(x.name)) === stemOf(baseOf(s.name)));
    if (c) takeCert(s, c); else groups.push({ signed: { name: s.name, bytes: s.bytes }, certificate: null, certInfo: null, api: null });
  }
  for (const c of certs) if (!used.has(c)) orphans.push({ name: c.name, reason: 'A certificate with no signed PDF to match it. Add the signed PDF it belongs to.' });
  const apis = [];
  for (const j of jsons) {
    let v; try { v = JSON.parse(new TextDecoder().decode(bytesOf(j.bytes))); } catch { ignored.push(j.name); continue; }
    const list = Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : [v];
    const envs = list.filter((x) => x && x.object === 'envelope' && typeof x.id === 'string');
    if (!envs.length) ignored.push(j.name); else apis.push(...envs);
  }
  for (const g of groups) g.api = apis.find((a) => g.certInfo?.envelopeId && a.id === g.certInfo.envelopeId) || null;
  return { groups, orphans, ignored };
}

// ---------------------------------------------------------------------------------------------- the stored record
// The record kept (encrypted) with the original bytes. importedBy and importedAt are set by whoever stores it, never taken from the files.
export function buildRecord(analysis, { id, importedBy, importedAt, via, filename }) {
  return {
    v: 1, id,
    envelope: analysis.envelope, verification: analysis.verification, files: analysis.files, warnings: analysis.warnings, auditEvents: analysis.auditEvents,
    provenance: { sourceUrl: analysis.source.url, sourceOrigin: analysis.source.origin, envelopeId: analysis.envelope.id, sha256: analysis.files.signed.sha256, certificateSha256: analysis.files.certificate?.sha256 || '', via: via === 'pull' ? 'pull' : 'upload', importedBy, importedAt: new Date(importedAt).toISOString(), filename: filename || analysis.files.signed.name },
    text: analysis.text,
  };
}
export const summaryOf = (rec, row = {}) => ({
  id: rec.id, status: row.status || rec.status || 'filed', title: rec.envelope.title, envelopeId: rec.envelope.id, sourceUrl: rec.provenance.sourceUrl, sourceOrigin: rec.provenance.sourceOrigin, sourceKey: row.sourceKey || rec.sourceKey || '',
  sha256: rec.provenance.sha256, verification: { status: rec.verification.status, label: rec.verification.label }, completedAt: rec.envelope.completedAt, importedAt: rec.provenance.importedAt, importedBy: rec.provenance.importedBy,
  signerCount: rec.envelope.signers.length, hasCertificate: !!rec.files.certificate, size: rec.files.signed.size, certificateSize: rec.files.certificate?.size || 0, filedAt: row.filedAt || null,
});

// ---------------------------------------------------------------------------------------------- duplicates
// existing: summaries of what is already imported (filed or waiting for review). -> the summary it duplicates, or null.
export function findDuplicate(existing, { sourceKey: key, sha256 }) {
  return (existing || []).find((e) => (key && e.sourceKey === key) || (sha256 && e.sha256 === sha256)) || null;
}

// ---------------------------------------------------------------------------------------------- links and reconciliation
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Signers that are already stakeholders (by email, else by exact name) -> [{ signer, stakeholderId, by }]
export function stakeholderLinks(data, signers) {
  const out = [];
  for (const s of signers || []) {
    const sh = (data?.stakeholders || []);
    const byEmail = s.email && sh.find((x) => x.email && x.email.toLowerCase() === s.email.toLowerCase());
    const byName = !byEmail && s.name && sh.find((x) => norm(x.name) === norm(s.name));
    const hit = byEmail || byName;
    if (hit) out.push({ signer: s.name, stakeholderId: hit.id, stakeholderName: hit.name, by: byEmail ? 'email' : 'name' });
  }
  return out;
}
// Proposed ledger items that already exist in the ledger (same type, holder and date, and the same amount or shares) -> [{ item, txId }].
export function ledgerLinks(data, proposal) {
  const out = [], ids = new Set();
  for (const it of proposal?.items || []) {
    if (it.kind !== 'ledger' || it.op?.op !== 'addLedger') continue;
    const e = it.op.entry, h = (data?.stakeholders || []).find((x) => norm(x.name) === norm(e.holderName));
    const tx = h && effectiveLedger(data || {}).find((t) => !ids.has(t.id) && t.type === e.type && t.holderId === h.id && t.date === e.date && (e.amount != null ? +t.amount === +e.amount : +t.shares === +e.shares));
    if (tx) { ids.add(tx.id); out.push({ item: it.id, label: it.label, txId: tx.id }); }
  }
  return out;
}

export const CATEGORY = { duplicate: 'Duplicate', unverified: 'Unverified', conflict: 'Conflict', matched: 'Matched', new: 'New' };
// One row of the reconciliation: where this envelope stands against the company and against what is already imported.
// proposal: from proposeChanges (or null when the text was not read). -> { category, reasons[], links, items }
export function reconcileOne(analysis, { data, existing = [], proposal = null, seen = [] }) {
  const reasons = [];
  const dup = findDuplicate([...existing, ...seen], { sourceKey: analysis.sourceKey, sha256: analysis.files.signed.sha256 });
  const links = { stakeholders: stakeholderLinks(data, analysis.envelope.signers), ledger: proposal ? ledgerLinks(data, proposal) : [] };
  const live = (proposal?.items || []).filter((i) => !i.checkOnly);
  // an item the classifier flags only because the same entry is already in the ledger is a match (it is linked), not a conflict
  const linked = new Set(links.ledger.map((l) => l.item));
  const conflicts = live.filter((i) => i.conflict && !i.same && !linked.has(i.id));
  let category;
  if (dup) { category = 'duplicate'; reasons.push(`Already imported${dup.title ? ` as "${dup.title}"` : ''}${dup.status === 'pending' ? ' (waiting for review)' : ''}.`); }
  else if (!isVerified(analysis.verification)) { category = 'unverified'; reasons.push(VERIFY_LABEL[analysis.verification.status] + ': ' + VERIFY_HELP[analysis.verification.status]); }
  else if (conflicts.length) { category = 'conflict'; reasons.push(...conflicts.map((c) => c.conflict)); }
  else if (links.ledger.length || (live.length && live.every((i) => i.same) )) { category = 'matched'; reasons.push('Matches what the ledger already records.'); }
  else if (links.stakeholders.length && !live.some((i) => i.ledger)) { category = 'matched'; reasons.push('The signers are already stakeholders.'); }
  else { category = 'new'; }
  return { category, reasons, links, items: live.length };
}
export function summarize(rows) {
  const s = { total: rows.length, new: 0, matched: 0, conflict: 0, duplicate: 0, unverified: 0, mismatch: 0 };
  for (const r of rows) { s[r.category]++; if (r.analysis?.verification.status === VERIFY.hash_mismatch) s.mismatch++; }
  return s;
}

// ---------------------------------------------------------------------------------------------- links kept in the company data
// data.signedLinks = [{ importId, envelopeId, kind: 'stakeholder'|'ledger', refId, at, by }]: which people and ledger entries an imported
// signed document belongs to. Appended on accept; never edited.
export function recordLinks(data, { importId, envelopeId, stakeholders = [], ledger = [], at = new Date().toISOString(), by = '' }) {
  const list = data.signedLinks || (data.signedLinks = []);
  const add = (kind, refId) => { if (!list.some((l) => l.importId === importId && l.kind === kind && l.refId === refId)) list.push({ importId, envelopeId, kind, refId, at, by }); };
  for (const id of new Set(stakeholders)) add('stakeholder', id);
  for (const id of new Set(ledger)) add('ledger', id);
  return list;
}
export const linksFor = (data, importId) => (data?.signedLinks || []).filter((l) => l.importId === importId);
