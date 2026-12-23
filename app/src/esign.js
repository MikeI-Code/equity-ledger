// E-signature adapter for a self-hosted SignuDoc install (its /api/v1 envelope API).
// The API key must stay on a server, so this module never calls the API itself: it builds the
// PDF + envelope request that the server bridge (app/api) forwards to POST /api/v1/envelopes, and
// reads back the envelope object or a webhook delivery to update signature status.

// Packet documents that need signatures, and who signs each (see packetSigners).
const SIGN_ROLES = {
  rspa: ['company', 'party'],
  consent: ['directors'],
  ciiaa: ['company', 'party'],
  escrow: ['company', 'party', 'agent'],
  assign: ['party'],
};
// Signer roles for every template id (templates.js) and for SAFEs / convertibles.
//   company   = the company's first signatory      party = the counterparty / holder
//   directors = every signatory who signs consents  agent = escrow agent (the company secretary)
//   investor  = the SAFE or note holder
export const TEMPLATE_ROLES = {
  nda: ['company', 'party'],
  advisor: ['company', 'party'],
  ip: ['company', 'party'],
  contractor: ['company', 'party'],
  founderstock: ['company', 'party'],
  warrant: ['company', 'party'],
  promissory: ['company', 'party'],
  consent: ['directors'],
  escrow: ['company', 'party', 'agent'],
  stockassign: ['party'],
  election83b: ['party'],
  offer: ['company', 'party'],
  'consulting-individual': ['company', 'party'],
  'consulting-company': ['company', 'party'],
  'ss-term-sheet': ['company', 'party'],
  'ss-investment-agreement': ['company', 'party'],
  'ss-restated-certificate': ['company'],
  'ss-board-consent': ['directors'],
  'ss-stockholder-consent': ['party'],
  'ss-investor-questionnaire': ['party'],
  'ssn-term-sheet': ['company', 'party'],
  'ssn-promissory-note': ['company', 'party'],
  'ssn-board-consent': ['directors'],
  'ssn-investor-questionnaire': ['party'],
  // documents made from the company's own Word templates (wordTemplatePages.js); the key ends in the purpose
  'word-grant_notice': ['company', 'party'],
  'word-option_agreement': ['company', 'party'],
  'word-exercise_agreement': ['company', 'party'],
  'word-certificate': ['company'],
  'word-plan_document': ['company'],
  'word-tender_notice': ['company', 'party'],
  'word-other': ['company', 'party'],
};
export const SAFE_ROLES = ['company', 'investor'];
export const PACKET_ROLES = SIGN_ROLES;
export const rolesFor = (kind, docId) => kind === 'packet' ? (SIGN_ROLES[docId] || []) : kind === 'safe' ? SAFE_ROLES : (TEMPLATE_ROLES[docId] || ['company', 'party']);

const ref = (s) => String(s).replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 60);
const ROLE_LABEL = { party: 'Counterparty', investor: 'Investor', agent: 'Escrow agent (company secretary)', director: 'Director' };

// Resolve a "party" given as a stakeholder id or as {name, email}.
function person(data, p) {
  if (!p) return null;
  if (typeof p === 'object') return p.name ? { name: p.name, email: p.email || '' } : null;
  const s = (data.stakeholders || []).find(x => x.id === p);
  return s ? { name: s.name, email: s.email || '' } : null;
}
function secretary(data) {
  const sigs = data.company.signatories || [];
  return sigs.find(s => /secretary/i.test(s.title || '')) || sigs[0] || data.company.admin || null;
}

// Signers for a role list: [{ref, name, email, role, label, step?}] (`label` is printed on the signature page).
export function signersForRoles(data, roles, parties = {}, { holderId } = {}) {
  const sigs = data.company.signatories || [];
  const out = [];
  const refFor = (prefix, v, s) => ref(prefix + (typeof v === 'string' ? v : s.name));
  for (const r of roles) {
    if (r === 'company') { const s = sigs[0] || data.company.admin; if (s) out.push({ ref: 'company', name: s.name, email: s.email || '', role: 'company', label: `Company${s.title ? ', ' + s.title : ''}` }); }
    if (r === 'party') { const v = parties.party ?? holderId, s = person(data, v); if (s) out.push({ ref: refFor('holder-', v, s), ...s, role: 'party', label: ROLE_LABEL.party }); }
    if (r === 'investor') { const v = parties.investor ?? parties.party ?? holderId, s = person(data, v); if (s) out.push({ ref: refFor('investor-', v, s), ...s, role: 'investor', label: ROLE_LABEL.investor }); }
    if (r === 'agent') { const s = person(data, parties.agent) || secretary(data); if (s) out.push({ ref: 'escrow-agent', name: s.name, email: s.email || '', role: 'agent', label: ROLE_LABEL.agent }); }
    if (r === 'directors') {
      const ds = sigs.filter(s => !(s.signs || []).length || s.signs.includes('consents'));
      (ds.length ? ds : sigs.slice(0, 1)).forEach((s, i) => out.push({ ref: 'director-' + (i + 1), name: s.name, email: s.email || '', step: 1, role: 'director', label: 'Director' }));
    }
  }
  return out;
}

// Who signs each packet document: the company's first signatory for the company, the co-founder,
// every signatory who signs consents for a board consent, and the secretary as escrow agent.
export function packetSigners(data, packet, docKey) {
  return signersForRoles(data, SIGN_ROLES[docKey] || [], {}, { holderId: packet.holderId })
    .map(({ ref, name, email, step }) => ({ ref, name, email, ...(step ? { step } : {}) }));
}

// The JSON for POST /api/v1/envelopes (sent as the `data` part next to the PDF `file`).
// Pass the `fields` from pdf.js renderPdf() to place them exactly; without them a rough guess
// near the bottom of the last page is used (legacy behaviour). `send` is only included when asked,
// otherwise a draft is created.
export function envelopeRequest(data, packet, docKey, { title, pageCount = 1, send = false, expiresInDays = 14, fields: given } = {}) {
  const signers = packetSigners(data, packet, docKey);
  const fields = given || signers.flatMap((s, i) => {
    const y = Math.max(0.05, 0.86 - i * 0.07);
    return [
      { signer: s.ref, type: 'signature', page: pageCount, x: 0.08, y, width: 0.34, height: 0.05 },
      { signer: s.ref, type: 'name', page: pageCount, x: 0.46, y, width: 0.24, height: 0.03 },
      { signer: s.ref, type: 'date', page: pageCount, x: 0.74, y, width: 0.18, height: 0.03 },
    ];
  });
  const req = { title: title || docKey, signers, fields, metadata: { source: 'equity-ledger', kind: 'packet', docId: docKey, recordId: packet.id, packetId: packet.id, doc: docKey } };
  if (send) req.send = { expiresInDays, permittedUseConfirmed: true };
  return req;
}
export const idempotencyKey = (packet, docKey) => `pkt-${packet.id}-${docKey}`;

const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };

// Build everything needed to send one document for signature:
//   buildEnvelope(data, {docId, kind:'template'|'packet'|'safe', html, title, parties, delivery:'email'|'embedded', recordId, expiresInDays})
//   -> {pdfBytes, request, idempotencyKey, pageCount}
// parties: {party?, investor?, agent?}, each a stakeholder id or {name, email}. For packets the
// counterparty defaults to the packet holder (recordId must be the packet id). The key changes when
// the document or signers change, so an edited document is a new envelope while a retry is not.
export async function buildEnvelope(data, { docId, kind = 'template', html, title, parties = {}, delivery = 'email', recordId, expiresInDays = 14 } = {}) {
  if (!docId) throw new Error('docId is required');
  if (!html) throw new Error('html (the rendered document) is required');
  recordId = recordId ?? (kind === 'template' ? docId : undefined);
  const packet = kind === 'packet' ? (data.packets || []).find(p => p.id === recordId) : null;
  if (kind === 'packet' && !packet) throw new Error(`packet ${recordId} not found`);
  const all = signersForRoles(data, rolesFor(kind, docId), parties, { holderId: packet?.holderId });
  if (!all.length) throw new Error('No signers found for this document');
  const missing = all.filter(s => !s.email).map(s => s.name);
  if (missing.length) throw new Error(`Add an email address for ${missing.join(', ')} before sending.`);
  const { renderPdf } = await import('./pdf.js');
  const docTitle = title || docId;
  const pdf = await renderPdf(html, { title: docTitle, signers: all.map(s => ({ ref: s.ref, name: s.name, role: s.label })) });
  const signers = all.map(({ ref, name, email, step }) => ({ ref, name, email, ...(step ? { step } : {}) }));
  const metadata = { source: 'equity-ledger', kind, docId, recordId: recordId ?? null };
  if (packet) { metadata.packetId = packet.id; metadata.doc = docId; }
  const request = { title: docTitle, signers, fields: pdf.fields, metadata, send: { expiresInDays, permittedUseConfirmed: true, ...(delivery === 'embedded' ? { delivery: 'embedded' } : {}) } };
  // sending again what was declined, voided or left to expire must make a new envelope, not replay the dead one
  const dead = (data.signatures || []).filter(s => s.kind === kind && s.docId === docId && (s.recordId ?? null) === (recordId ?? null) && ['declined', 'voided', 'expired'].includes(s.status)).length;
  const key = `el-${kind}-${ref(recordId ?? docId)}-${ref(docId)}-${fnv(html + JSON.stringify(signers) + delivery)}${dead ? '-r' + dead : ''}`;
  return { pdfBytes: pdf.bytes, request, idempotencyKey: key, pageCount: pdf.pageCount };
}

// What a SignuDoc envelope status means for a packet document.
export function docStatusFromEnvelope(env) {
  if (!env || env.object !== 'envelope') return null;
  if (env.status === 'completed') return { status: 'signed', signedOn: (env.completedAt || '').slice(0, 10) };
  if (env.status === 'declined') return { status: 'declined', declinedOn: (env.declinedAt || '').slice(0, 10), reason: (env.signers || []).find(s => s.declineReason)?.declineReason || '' };
  if (env.status === 'voided') return { status: 'prepared', voidedEnvelope: env.id };
  if (env.status === 'sent') return { status: 'sent', sentOn: (env.sentAt || '').slice(0, 10), signedBy: (env.signers || []).filter(s => s.status === 'signed').length, signerCount: (env.signers || []).length, expired: !!env.expired };
  return { status: 'prepared' };
}

const TERMINAL = new Set(['completed', 'declined', 'voided']);
export const isTerminal = (sig) => TERMINAL.has(sig?.status);

// Track an envelope generically in data.signatures:
// [{envelopeId, kind, docId, recordId, status, signers, sentOn, completedOn}]
export function upsertSignature(data, env) {
  const m = env.metadata || {};
  data.signatures = data.signatures || [];
  const prev = data.signatures.find(x => x.envelopeId === env.id);
  const rec = {
    envelopeId: env.id,
    kind: m.kind || (m.packetId ? 'packet' : 'template'),
    docId: m.docId || m.doc || '',
    recordId: m.recordId ?? m.packetId ?? null,
    title: env.title || prev?.title || '',
    status: env.status === 'sent' && env.expired ? 'expired' : env.status,
    delivery: env.delivery || prev?.delivery || 'email',
    signers: (env.signers || []).map(s => ({ id: s.id, ref: s.ref, name: s.name, email: s.email, status: s.status, signedAt: s.signedAt || null })),
    sentOn: (env.sentAt || prev?.sentOn || '').slice(0, 10) || null,
    completedOn: (env.completedAt || '').slice(0, 10) || null,
  };
  if (env.declinedAt) rec.declinedOn = env.declinedAt.slice(0, 10);
  if (env.voidedAt) rec.voidedOn = env.voidedAt.slice(0, 10);
  if (prev) { Object.assign(prev, rec); return prev; }
  data.signatures.push(rec); return rec;
}

// Accepts an envelope object, a list response ({data:[...]}), or a webhook delivery
// ({type, data:{envelope}}); returns the updates it applied as [{packetId?, doc, status, kind, recordId}].
// Every Equity Ledger envelope is tracked in data.signatures; packet documents also update the packet.
export function applySignuDoc(data, payload) {
  const envs = payload?.object === 'envelope' ? [payload]
    : payload?.data?.envelope ? [payload.data.envelope]
    : Array.isArray(payload?.data) ? payload.data.filter(e => e?.object === 'envelope')
    : Array.isArray(payload) ? payload.filter(e => e?.object === 'envelope') : [];
  const applied = [];
  for (const env of envs) {
    const m = env.metadata || {};
    const p = (data.packets || []).find(x => x.id === (m.packetId ?? (m.kind === 'packet' ? m.recordId : undefined)));
    const pdoc = m.doc || m.docId;
    const isPacketDoc = !!(p && SIGN_ROLES[pdoc]);
    if (!isPacketDoc && m.source !== 'equity-ledger') continue;
    const st = docStatusFromEnvelope(env); if (!st) continue;
    const sig = upsertSignature(data, env);
    if (isPacketDoc) {
      p.docs = p.docs || {};
      p.docs[pdoc] = { ...(p.docs[pdoc] || {}), ...st, envelopeId: env.id };
      applied.push({ packetId: p.id, doc: pdoc, status: st.status, kind: 'packet', recordId: p.id });
    } else applied.push({ doc: sig.docId, status: st.status, kind: sig.kind, recordId: sig.recordId });
  }
  return applied;
}
