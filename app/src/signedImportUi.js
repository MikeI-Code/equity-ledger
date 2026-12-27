// "Import signed envelopes": completed e-signature envelopes from another SignuDoc instance become part of the record (SIGNED-IMPORT.md).
//   openSignedImport(ctx)            choose files (PDF, JSON, zip) or pull from another instance -> verify -> reconcile -> stage or file
//   openSignedReview(ctx, pending)   a staged batch (Companies > Pending imports): reconcile again against today's data, then accept or discard
//   openSignedDetails(ctx, summary)  what an imported envelope holds: provenance, verification, signers, downloads
//   signedImportsSection(ctx, list)  the list on the Documents page, and handleSignedAct(ctx, button) for its buttons
// ctx: { getData, user, canWrite, serverMode, store (signedStore.js), applyToData(fn) -> Promise, onDone() }
// Nothing is applied to the ledger and no original is filed until the person confirms; the originals are never changed or re-rendered.
import { openDrawer, closeOverlays, toast, confirmDialog } from './ui.js';
import { analyzeDocument, DOC_TYPES } from './docTypes.js';
import { proposeChanges, applyChanges, defaultSelection } from './docApply.js';
import { proposalHtml } from './docImportUi.js';
import { conflictsFromProposal, resolutionList, unresolved } from './conflicts.js';
import { chooseConflict, confirmUnresolved, refocus } from './conflictsUi.js';
const cfCtx = (e) => ({ current: { label: 'On record' }, incoming: { label: e.analysis?.envelope?.title || e.analysis?.files?.signed?.name || 'Signed document', date: e.analysis?.envelope?.completedAt ? new Date(e.analysis.envelope.completedAt).toISOString().slice(0, 10) : '' }, fields: e.analysis?.fields || {} });
import { readZipEntries } from './ocfImport.js';
import { saveBlob } from './docStore.js';
import { analyzeEnvelope, groupFiles, buildRecord, reconcileOne, summarize, sourceKey, originOf, recordLinks, stakeholderLinks, isVerified, VERIFY, VERIFY_LABEL, VERIFY_HELP, CATEGORY, MAX_FILE_BYTES, SignedImportError } from './signedImport.js';
import { newImportId } from './signedStore.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = (iso) => (iso ? esc(String(iso).slice(0, 10)) : '');
const when = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? '' : new Date(t).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }); };
const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const host = (origin) => String(origin || '').replace(/^https?:\/\//, '');
const VTAG = { verified: 'ok', hash_mismatch: 'bad', no_certificate: 'warn', certificate_unreadable: 'warn' };
const CTAG = { new: 'info', matched: 'ok', conflict: 'bad', duplicate: 'draft', unverified: 'warn' };
export const verifyTag = (v) => `<span class="tag ${VTAG[v.status] || 'warn'}" title="${esc(VERIFY_HELP[v.status] || '')}">${esc(v.label || VERIFY_LABEL[v.status] || v.status)}</span>`;
const MAX_ENTRIES = 400, MAX_ZIP_TOTAL = 400 * 1048576;

// ---------------------------------------------------------------------------------------------- reading
async function pdfLayer(bytes) { const { readPdfTextLayer } = await import('./ocr.js'); return readPdfTextLayer(bytes); }
// The signed PDF's text: the text layer, and text recognition only for a scanned one.
async function bodyText(file, onProgress) {
  let t = ''; try { t = await pdfLayer(file.bytes); } catch { /* fall through to recognition */ }
  if (t.replace(/\s+/g, '').length >= 40) return t;
  const { extractText } = await import('./ocr.js');
  return (await extractText(new File([file.bytes], file.name, { type: 'application/pdf' }), { onProgress })).text;
}
// Files the person chose -> [{name, bytes}], with zips opened. Every size is checked here, before anything is read.
async function expandFiles(list) {
  const out = []; let total = 0;
  for (const f of list) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const isZip = (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) || /\.zip$/i.test(f.name);
    const parts = isZip ? await readZipEntries(bytes, { maxEntryBytes: MAX_FILE_BYTES + 1, maxTotalBytes: MAX_ZIP_TOTAL }) : [{ name: f.name, bytes }];
    for (const p of parts) { total += p.bytes.length; if (total > MAX_ZIP_TOTAL) throw new Error('These files add up to more than 400 MB. Import them in smaller groups.'); out.push(p); }
    if (out.length > MAX_ENTRIES) throw new Error(`That is more than ${MAX_ENTRIES} files. Import them in smaller groups.`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- one envelope's entry
// An entry carries everything the review needs: the analysis (verification, signers, text), what the classifier proposes against
// today's company data, and where the envelope stands (reconciliation). bytes are kept only for new imports; a pending one is on the server.
function enrich(ctx, e, existing, seen) {
  const data = ctx.getData(), a = analyzeDocument(e.analysis.text || '');
  e.type = a.type; e.fields = a.fields;
  e.proposal = proposeChanges(a.type, a.fields, data, { filename: e.analysis.files.signed.name });
  e.recon = reconcileOne(e.analysis, { data, existing, proposal: e.proposal, seen });
  const ok = ['new', 'matched'].includes(e.recon.category);
  e.include = ok && e.include !== false;
  e.selected = new Set(ok ? defaultSelection(e.proposal) : []);
  e.linkOn = true;
  return e;
}
async function entryFromRaw(ctx, raw, existing, seen, onProgress) {
  const analysis = await analyzeEnvelope({ signed: raw.signed, certificate: raw.certificate || null, api: raw.api || null, events: raw.events || null, source: raw.source || '', text: await bodyText(raw.signed, onProgress), getPdfText: pdfLayer });
  return enrich(ctx, { key: newImportId(), id: null, via: raw.via || 'upload', analysis, signed: raw.signed, certificate: raw.certificate || null, api: raw.api || null, events: raw.events || null }, existing, seen);
}
const entryFromRecord = (ctx, rec, existing) => enrich(ctx, { key: rec.id, id: rec.id, via: rec.provenance.via, analysis: { envelope: rec.envelope, verification: rec.verification, files: rec.files, text: rec.text, source: { url: rec.provenance.sourceUrl, origin: rec.provenance.sourceOrigin }, sourceKey: rec.sourceKey, warnings: rec.warnings || [] }, record: rec }, existing, []);

// ---------------------------------------------------------------------------------------------- rendering
const signerRows = (env) => env.signers.length ? `<table><thead><tr><th>Signer</th><th>Email</th><th>Signed at</th><th>IP address</th></tr></thead><tbody>${env.signers.map((s) => `<tr><td>${esc(s.name)}${s.role === 'approver' ? ' <span class="tag">approver</span>' : ''}</td><td>${s.email ? esc(s.email) : '<span class="muted">redacted</span>'}</td><td>${esc(s.signedAt ? when(s.signedAt) : s.status)}</td><td>${s.ip ? esc(s.ip) : '<span class="muted">not recorded</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No signers were read.</p>';
const checksHtml = (v) => `<ul class="issues">${v.checks.map((c) => `<li class="${c.ok ? '' : 'warning'}"><b>${c.ok ? 'ok' : 'note'}</b> ${esc(c.text)}</li>`).join('')}</ul>`;
function verificationBlock(a) {
  const v = a.verification;
  return `<p>${verifyTag(v)} <span class="muted">${esc(VERIFY_HELP[v.status])}</span></p>${checksHtml(v)}
    <p class="muted">SHA-256 of the signed PDF as received <code>${esc(v.sha256)}</code>${v.printedSha256 ? `<br>SHA-256 printed in the certificate <code>${esc(v.printedSha256)}</code>` : ''}</p>`;
}
function detailHtml(S, e) {
  const a = e.analysis, env = a.envelope;
  const links = e.recon.links, linkLine = [...links.stakeholders.map((l) => `${esc(l.signer)} is the stakeholder ${esc(l.stakeholderName)} (by ${l.by})`), ...links.ledger.map((l) => `Already in the ledger: ${esc(l.label)}`)];
  return `<div class="sgi-detail">
    ${verificationBlock(a)}
    <p class="muted">Envelope <code>${esc(env.id || 'unknown')}</code> · completed ${esc(env.completedAt ? when(env.completedAt) : 'at an unknown time')} · from ${esc(a.source.origin ? host(a.source.origin) : 'an uploaded file (source instance not stated)')}${env.redacted ? ' · recipient copy of the certificate: emails and IP addresses are redacted' : ''}</p>
    ${signerRows(env)}
    ${linkLine.length ? `<p><label class="check"><input type="checkbox" data-sgi-link="${esc(e.key)}" ${e.linkOn ? 'checked' : ''}> Link this document to what already exists</label></p><ul class="docimp-items">${linkLine.map((l) => `<li>${l}</li>`).join('')}</ul>` : ''}
    <h3>${esc(DOC_TYPES[e.type] || 'Document')} <span class="muted">(read by the document import classifier)</span></h3>
    ${S.mode === 'stage' ? `<p class="muted">${e.proposal.items.filter((i) => !i.checkOnly).length} change${e.proposal.items.length === 1 ? '' : 's'} can be proposed. You choose them when you review this import; nothing is applied now.</p>` : `<div data-sgi-props="${esc(e.key)}">${proposalHtml(e.proposal, e.selected, e.analysis.warnings || [], { resolved: (e.resolved ||= new Map()), ctx: cfCtx(e) })}</div>`}
  </div>`;
}
function tableHtml(S) {
  const sum = summarize(S.entries.map((e) => ({ category: e.recon.category, analysis: e.analysis })));
  const kpi = (l, v, cls = '') => `<div class="kpi ${cls}"><span>${l}</span><b>${v}</b></div>`;
  const rows = S.entries.map((e) => {
    const a = e.analysis, env = a.envelope, cat = e.recon.category, dup = cat === 'duplicate';
    const names = env.signers.map((s) => s.name).join(', ');
    return `<tr class="${cat === 'unverified' && a.verification.status === VERIFY.hash_mismatch ? 'mismatch' : ''}"><td><input type="checkbox" data-sgi-inc="${esc(e.key)}" ${e.include ? 'checked' : ''} ${dup ? 'disabled' : ''} aria-label="Include ${esc(env.title)}"></td>
      <td><b>${esc(env.title)}</b><div class="muted">${esc(env.id || 'no envelope id')} · ${esc(day(env.completedAt) || 'no date')}</div></td>
      <td>${verifyTag(a.verification)}</td>
      <td><span class="tag ${CTAG[cat]}">${CATEGORY[cat]}</span><div class="muted">${esc(e.recon.reasons[0] || '')}</div></td>
      <td>${esc(names || 'none read')}</td><td>${esc(DOC_TYPES[e.type] || '')}<div class="muted">${e.proposal.items.filter((i) => !i.checkOnly).length} proposed</div></td>
      <td><button type="button" class="btn small ghost" data-sgi-open="${esc(e.key)}" aria-expanded="${S.open.has(e.key)}">${S.open.has(e.key) ? 'Hide' : 'Details'}</button></td></tr>
      ${S.open.has(e.key) ? `<tr><td></td><td colspan="6">${detailHtml(S, e)}</td></tr>` : ''}`;
  }).join('');
  return `<div class="kpis tight">${kpi('Envelopes', sum.total)}${kpi('New', sum.new)}${kpi('Matched to the ledger', sum.matched)}${kpi('Conflicts', sum.conflict)}${kpi('Duplicates (skipped)', sum.duplicate)}${kpi('Unverified', sum.unverified + (sum.mismatch ? ` (${sum.mismatch} mismatch)` : ''))}</div>
    ${sum.mismatch ? '<p class="error" role="alert">At least one signed PDF does not match the hash in its own certificate. Those are flagged and left out unless you tick them.</p>' : ''}
    ${S.notes.length ? `<ul class="issues">${S.notes.map((n) => `<li class="warning"><b>note</b> ${esc(n)}</li>`).join('')}</ul>` : ''}
    <section class="card scroll"><h2>Reconciliation</h2><table><thead><tr><th><span class="sr">Include</span></th><th>Envelope</th><th>Verification</th><th>Status</th><th>Signers</th><th>Reads as</th><th><span class="sr">Details</span></th></tr></thead><tbody>${rows}</tbody></table></section>`;
}
const countFor = (S) => S.entries.filter((e) => e.include).length;
const changeCount = (S) => S.entries.filter((e) => e.include).reduce((n, e) => n + e.selected.size, 0);
function actionsHtml(S) {
  const n = countFor(S), c = changeCount(S);
  const label = S.mode === 'stage' ? `Stage ${n} for review` : S.mode === 'file' ? `File ${n} signed document${n === 1 ? '' : 's'}${c ? ` and apply ${c} change${c === 1 ? '' : 's'}` : ''}` : `Accept ${n}${c ? ` and apply ${c} change${c === 1 ? '' : 's'}` : ''}`;
  return `<div class="row"><button type="button" class="btn primary" data-sgi-go ${n ? '' : 'disabled'}>${esc(label)}</button>${S.mode === 'accept' ? '<button type="button" class="btn danger ghost" data-sgi-discard>Discard all</button>' : ''}<button type="button" class="btn" data-ui="close">Close</button></div>
    <p class="muted">${S.mode === 'stage' ? 'Staging stores the originals encrypted and puts them in Companies, Pending imports. Nothing reaches the ledger or Packages until an owner or admin accepts.' : S.mode === 'file' ? 'The originals are filed exactly as received, with their certificates and where they came from. Ledger changes are applied only as ticked.' : 'Accepting files the ticked originals exactly as received. Unticked ones are deleted. Ledger changes are applied only as ticked.'}</p><p class="error" data-sgi-err role="alert"></p>`;
}

// ---------------------------------------------------------------------------------------------- applying
// Re-proposes against the data as it is now and applies what is ticked, entry by entry, so two documents naming the same new person
// do not add them twice. Used first on a copy (a dry run), then on the real data.
function applyEntries(data, entries, by) {
  const lines = [];
  for (const e of entries) {
    const filename = e.analysis.files.signed.name;
    const proposal = proposeChanges(e.type, e.fields, data, { filename });
    const sel = proposal.items.filter((i) => e.selected.has(i.id) && !i.same && !i.blocked && !i.checkOnly).map((i) => i.id);
    const cs = conflictsFromProposal(proposal, cfCtx(e));
    const res = sel.length || cs.length ? applyChanges(data, proposal, { selected: sel, confirmed: true, by, filename, docId: e.id, source: 'signed', resolutions: resolutionList(cs, e.resolved) }) : { applied: [], ledgerEntryIds: [] };
    if (e.linkOn) recordLinks(data, { importId: e.id, envelopeId: e.analysis.envelope.id, stakeholders: stakeholderLinks(data, e.analysis.envelope.signers).map((l) => l.stakeholderId), ledger: [...e.recon.links.ledger.map((l) => l.txId), ...res.ledgerEntryIds], by });
    lines.push(...res.applied);
  }
  return lines;
}
async function confirmRisky(S) {
  const inc = S.entries.filter((e) => e.include);
  const flagged = inc.filter((e) => !isVerified(e.analysis.verification));
  if (flagged.length && !(await confirmDialog(`Use ${flagged.length} envelope${flagged.length === 1 ? '' : 's'} that did not verify?`, { text: flagged.map((e) => `${e.analysis.envelope.title} (${e.analysis.verification.label})`).join('; ') + '. They are kept, flagged, with that status.', confirmLabel: 'Use them anyway' }))) return false;
  if (S.mode === 'stage') return true;
  const items = inc.flatMap((e) => e.proposal.items.filter((i) => e.selected.has(i.id)));
  const ledger = items.filter((i) => i.ledger), conflicts = items.filter((i) => i.conflict);
  if (ledger.length) return confirmDialog(`Add ${ledger.length} ledger entr${ledger.length === 1 ? 'y' : 'ies'}?`, { text: ledger.map((i) => i.label).join('; ') + '. These change the cap table now.' + (conflicts.length ? ` ${conflicts.length} selected change${conflicts.length === 1 ? ' conflicts' : 's conflict'} with what is on record.` : ''), confirmLabel: 'Add to the ledger' });
  if (conflicts.length) return confirmDialog(`Replace ${conflicts.length} value${conflicts.length === 1 ? '' : 's'} on record?`, { text: conflicts.map((i) => i.label).join('; ') + '. The documents disagree with what is on record; the documents win if you continue.', confirmLabel: 'Replace' });
  return true;
}

// ---------------------------------------------------------------------------------------------- the review (shared by all three modes)
function mountReview(ctx, layer, root, S) {
  const paint = () => { root.innerHTML = `<div data-sgi-table>${tableHtml(S)}</div>${actionsHtml(S)}`; };
  const err = (m) => { const el = root.querySelector('[data-sgi-err]'); if (el) el.textContent = m || ''; };
  const entry = (k) => S.entries.find((e) => e.key === k);
  paint();
  root.addEventListener('change', (ev) => {
    const t = ev.target, k = t.dataset?.sgiInc ?? t.dataset?.sgiLink;
    if (t.matches('[data-sgi-inc]')) { entry(k).include = t.checked; paint(); }
    else if (t.matches('[data-sgi-link]')) entry(k).linkOn = t.checked;
    else if (t.matches('[data-cf-item]')) { const e = entry(t.closest('[data-sgi-props]')?.dataset.sgiProps); if (e) { chooseConflict(t, (e.resolved ||= new Map()), (id, on) => { if (on) e.selected.add(id); else e.selected.delete(id); }); const back = refocus(t); paint(); back(); } }
    else if (t.matches('[data-di-item]')) { const e = entry(t.closest('[data-sgi-props]')?.dataset.sgiProps); if (e) { if (t.checked) e.selected.add(t.dataset.diItem); else e.selected.delete(t.dataset.diItem); root.querySelector('[data-sgi-go]').textContent = actionsLabel(S); } }
  });
  const actionsLabel = (S2) => { const tmp = document.createElement('div'); tmp.innerHTML = actionsHtml(S2); return tmp.querySelector('[data-sgi-go]').textContent; };
  root.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.sgiOpen) { const k = b.dataset.sgiOpen; if (S.open.has(k)) S.open.delete(k); else S.open.add(k); paint(); return; }
    if (b.matches('[data-sgi-discard]')) {
      if (!(await confirmDialog('Discard this pending import?', { text: 'The staged originals are deleted and nothing is added to the company.', confirmLabel: 'Discard', danger: true }))) return;
      try { await S.pending.discard(); ctx.reject?.({ source: 'signed', summary: `Discarded a pending signed import of ${S.entries.length} envelope${S.entries.length === 1 ? '' : 's'}` }); closeOverlays(); toast('Pending import discarded.'); ctx.onDone?.(); } catch (e) { err(e?.message || 'Could not discard.'); }
      return;
    }
    if (!b.matches('[data-sgi-go]')) return;
    err('');
    const inc = S.entries.filter((e) => e.include);
    if (!inc.length || S.busy) return;
    if (!(await confirmUnresolved(inc.flatMap((e) => conflictsFromProposal(e.proposal, cfCtx(e)).filter((c) => !e.resolved?.has(c.id))), new Map()))) return;
    if (!(await confirmRisky(S))) return;
    S.busy = true; b.disabled = true;
    try {
      if (S.mode === 'stage') await stage(ctx, S, inc, b);
      else {
        // 1. a dry run on a copy, so nothing is filed if a change cannot be applied
        applyEntries(JSON.parse(JSON.stringify(ctx.getData())), inc, ctx.user.email);
        if (S.mode === 'file') {
          for (const e of inc) { e.id = e.key; const rec = buildRecord(e.analysis, { id: e.id, importedBy: ctx.user.email, importedAt: Date.now(), via: e.via, filename: e.analysis.files.signed.name }); await ctx.store.fileNow({ rec: { ...rec, sourceKey: e.analysis.sourceKey }, signedBytes: e.signed.bytes, certBytes: e.certificate?.bytes || null, by: ctx.user.email }); }
        }
        const lines = await ctx.applyToData((data) => applyEntries(data, inc, ctx.user.email));
        if (S.mode === 'accept') {
          try { await S.pending.accept(inc.map((e) => e.id)); } catch (e) { toast('The changes were applied but the import could not be marked accepted: ' + (e?.message || e) + ' Open it again and accept; the changes will show as already on record.', 'error'); throw e; }
        }
        closeOverlays();
        toast(`${S.mode === 'file' ? 'Filed' : 'Accepted'} ${inc.length} signed document${inc.length === 1 ? '' : 's'}${lines.length ? ` and applied ${lines.length} change${lines.length === 1 ? '' : 's'}` : ''}.`);
        ctx.onDone?.();
      }
    } catch (e) { err(e?.message || String(e)); } finally { S.busy = false; b.disabled = false; }
  });
}

// Server mode, new import: upload each included envelope (the server re-verifies and de-duplicates), then stage them as one pending import.
async function stage(ctx, S, inc, button) {
  const ok = [], skipped = [], failed = [];
  for (let i = 0; i < inc.length; i++) {
    const e = inc[i]; button.textContent = `Staging ${i + 1} of ${inc.length}…`;
    try {
      const r = await ctx.store.stage({ signedBytes: e.signed.bytes, certBytes: e.certificate?.bytes || null, claims: { via: e.via, sourceUrl: e.analysis.source.url, filename: e.analysis.files.signed.name, certificateFilename: e.certificate?.name, text: e.analysis.text, api: e.api || undefined, events: e.events || undefined } });
      if (r.status === 'duplicate') skipped.push(`${e.analysis.envelope.title}: already imported${r.existing ? ` on ${when(r.existing.importedAt)}` : ''}; skipped.`); else ok.push(r.import.id);
    } catch (x) { failed.push(`${e.analysis.envelope.title}: ${x?.message || x}`); }
  }
  if (ok.length) await ctx.store.stageBatch(ok);
  const root = S.root;
  root.innerHTML = `<section class="card"><h2>${ok.length ? `Staged ${ok.length} for review` : 'Nothing was staged'}</h2>
    ${ok.length ? '<p>Open <b>Companies, Pending imports</b> to review and accept. Until then the ledger and Packages are unchanged.</p>' : ''}
    ${skipped.length ? `<h3>Skipped as duplicates</h3><ul class="issues">${skipped.map((m) => `<li class="warning"><b>note</b> ${esc(m)}</li>`).join('')}</ul>` : ''}
    ${failed.length ? `<h3>Failed</h3><ul class="issues">${failed.map((m) => `<li class="warning"><b>error</b> ${esc(m)}</li>`).join('')}</ul>` : ''}
    <div class="row"><button type="button" class="btn" data-ui="close">Close</button></div></section>`;
  if (ok.length) toast(`Staged ${ok.length} signed envelope${ok.length === 1 ? '' : 's'} for review.`);
  ctx.onDone?.();
}

// ---------------------------------------------------------------------------------------------- the import drawer
export function openSignedImport(ctx) {
  if (!ctx.canWrite) { toast('You have view-only access to this company, so you cannot import.', 'error'); return null; }
  const layer = openDrawer({ title: 'Import signed envelopes', wide: true, sticky: true, html: '<div data-sgi-root></div>' });
  const root = layer.querySelector('[data-sgi-root]');
  const S = { mode: ctx.serverMode ? 'stage' : 'file', entries: [], open: new Set(), notes: [], busy: false, root, key: '', url: '', origin: '', list: [], cursor: null, existing: [] };
  layer._dismiss = () => { S.key = ''; }; // the other instance's API key is dropped when the drawer closes
  const err = (m) => { const e = root.querySelector('[data-sgi-err0]'); if (e) e.textContent = m || ''; };
  const say = (m) => { const e = root.querySelector('[data-sgi-prog]'); if (e) e.textContent = m; };

  const home = () => {
    root.innerHTML = `<p class="muted">Bring in envelopes that were completed on another SignuDoc instance. The signed PDF and its certificate are kept exactly as received, checked against the hash the other instance printed in the certificate, and nothing changes in your ledger until you review it.</p>
      <section class="card"><h2>From files</h2>
        <p class="muted">Choose the files SignuDoc gives you for a completed envelope: <b>“title - signed.pdf”</b> and <b>“title - certificate.pdf”</b>. Several envelopes can go in at once, loose or in a zip. Envelope JSON from its API is optional.</p>
        <label>Address of the instance they came from (optional)<input data-sgi-source placeholder="https://sign.example.com" autocomplete="off"></label>
        <div class="row"><label class="btn primary">Choose files<input type="file" multiple accept=".pdf,.json,.zip,application/pdf,application/json,application/zip" data-sgi-files hidden></label></div></section>
      ${ctx.serverMode ? `<section class="card"><h2>Pull from another instance</h2>
        <p class="muted">Enter its address and an API key. A <b>read only</b> key is enough: this only reads completed envelopes and never changes anything there. The key is used for this session only: it is not saved, not logged, and is dropped when you close this window.</p>
        <label>Instance address<input data-sgi-url placeholder="https://sign.example.com" autocomplete="off" spellcheck="false"></label>
        <label>API key<input type="password" data-sgi-key placeholder="sdk_…" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
        <div class="row"><button type="button" class="btn primary" data-sgi-connect>Connect and list completed envelopes</button></div></section>` : ''}
      <div class="muted" role="status" data-sgi-prog></div><p class="error" data-sgi-err0 role="alert"></p>`;
  };
  home();

  const loadExisting = async () => { try { S.existing = await ctx.store.list(); } catch { S.existing = []; } };
  async function review(raws) {
    await loadExisting();
    const seen = [];
    for (let i = 0; i < raws.length; i++) {
      say(`Reading and checking ${i + 1} of ${raws.length}…`);
      try { const e = await entryFromRaw(ctx, raws[i], S.existing, seen, (p) => say(p.message)); S.entries.push(e); seen.push({ sourceKey: e.analysis.sourceKey, sha256: e.analysis.files.signed.sha256, title: e.analysis.envelope.title, status: 'pending' }); }
      catch (e) { S.notes.push(`${raws[i].signed?.name || 'A file'}: ${e instanceof SignedImportError ? e.message : 'could not be read (' + (e?.message || e) + ').'}`); }
    }
    if (!S.entries.length) { home(); err(S.notes.join(' ') || 'Nothing could be read.'); S.notes = []; return; }
    S.root = root; mountReview(ctx, layer, root, S);
  }

  async function fromFiles(list) {
    try {
      say('Opening the files…');
      const files = await expandFiles(list);
      const { groups, orphans, ignored } = await groupFiles(files, { getPdfText: pdfLayer });
      S.notes = [...orphans.map((o) => `${o.name}: ${o.reason}`), ...(ignored.length ? [`Ignored (not a PDF or envelope JSON): ${ignored.slice(0, 6).join(', ')}${ignored.length > 6 ? ` and ${ignored.length - 6} more` : ''}.`] : [])];
      if (!groups.length) { home(); return err('No signed PDF was found in those files.'); }
      const source = root.querySelector('[data-sgi-source]')?.value || '';
      if (source && !originOf(source)) { home(); return err('That instance address is not a valid web address.'); }
      await review(groups.map((g) => ({ signed: g.signed, certificate: g.certificate, api: g.api, source, via: 'upload' })));
    } catch (e) { home(); err(e?.message || 'Those files could not be read.'); }
  }

  // ---- pulling
  const pullCall = (body) => ctx.store.pull.call({ url: S.url, apiKey: S.key, ...body });
  function pullList() {
    const rows = S.list.map((x) => { const dup = x.dup; return `<tr><td><input type="checkbox" data-sgi-pick="${esc(x.id)}" ${x.pick ? 'checked' : ''} ${dup ? 'disabled' : ''} aria-label="Pull ${esc(x.title)}"></td><td><b>${esc(x.title)}</b><div class="muted">${esc(x.id)}</div></td><td>${esc(day(x.completedAt))}</td><td>${esc(x.signers.map((s) => s.name).join(', '))}</td><td>${dup ? '<span class="tag draft">already imported</span>' : ''}</td></tr>`; }).join('');
    const n = S.list.filter((x) => x.pick).length;
    root.innerHTML = `<section class="card scroll"><h2>Completed envelopes on ${esc(host(S.origin))}</h2><p class="muted">${esc(S.keyInfo || '')} Only completed envelopes are listed. Ones already imported are skipped.</p>
      ${S.list.length ? `<table><thead><tr><th><span class="sr">Pull</span></th><th>Envelope</th><th>Completed</th><th>Signers</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted">There are no completed envelopes this key can see.</p>'}
      <div class="row"><button type="button" class="btn primary" data-sgi-fetch ${n ? '' : 'disabled'}>Fetch ${n} envelope${n === 1 ? '' : 's'}</button>${S.cursor ? '<button type="button" class="btn" data-sgi-more>Load more</button>' : ''}<button type="button" class="btn ghost" data-sgi-back>Back</button></div></section>
      <div class="muted" role="status" data-sgi-prog></div><p class="error" data-sgi-err0 role="alert"></p>`;
  }
  async function connect() {
    S.url = root.querySelector('[data-sgi-url]').value.trim(); S.key = root.querySelector('[data-sgi-key]').value.trim();
    if (!S.url || !S.key) return err('Enter the address and the API key.');
    say('Connecting…'); err('');
    try {
      await loadExisting();
      const r = await pullCall({ op: 'list' });
      S.origin = r.origin; S.cursor = r.nextCursor; S.keyInfo = r.key ? `Key “${r.key.name}” (${r.key.scope || 'read'}).` : '';
      S.list = await markDup(r.envelopes);
      pullList();
    } catch (e) { say(''); err(e?.message || 'Could not connect.'); }
  }
  async function markDup(envs) { const out = []; for (const x of envs) { const k = await sourceKey(S.origin, x.id); out.push({ ...x, dup: !!S.existing.find((s) => s.sourceKey === k), pick: false }); } return out; }
  async function fetchPicked() {
    const picks = S.list.filter((x) => x.pick); const raws = [];
    const btn = root.querySelector('[data-sgi-fetch]'); btn.disabled = true; err('');
    try {
      for (let i = 0; i < picks.length; i++) {
        const x = picks[i]; say(`Fetching ${i + 1} of ${picks.length}: ${x.title}…`);
        const meta = await pullCall({ op: 'envelope', envelopeId: x.id });
        const signed = await ctx.store.pull.file({ url: S.url, apiKey: S.key, op: 'file', envelopeId: x.id, kind: 'signed' });
        const cert = meta.envelope.files?.certificate ? await ctx.store.pull.file({ url: S.url, apiKey: S.key, op: 'file', envelopeId: x.id, kind: 'certificate' }) : null;
        raws.push({ signed: { name: `${x.title} - signed.pdf`, bytes: signed }, certificate: cert ? { name: `${x.title} - certificate.pdf`, bytes: cert } : null, api: meta.envelope, events: meta.events, source: meta.origin, via: 'pull' });
      }
    } catch (e) { btn.disabled = false; say(''); return err(e?.message || 'Could not fetch.'); }
    await review(raws);
  }

  layer.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.matches('[data-sgi-files]')) { const list = [...t.files]; t.value = ''; if (list.length) fromFiles(list); }
    else if (t.matches('[data-sgi-pick]')) { const x = S.list.find((y) => y.id === t.dataset.sgiPick); if (x) { x.pick = t.checked; pullList(); } }
  });
  layer.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.matches('[data-sgi-connect]')) connect();
    else if (b.matches('[data-sgi-fetch]')) fetchPicked();
    else if (b.matches('[data-sgi-back]')) { S.key = ''; home(); }
    else if (b.matches('[data-sgi-more]')) { b.disabled = true; try { const r = await pullCall({ op: 'list', cursor: S.cursor }); S.cursor = r.nextCursor; S.list = [...S.list, ...(await markDup(r.envelopes))]; pullList(); } catch (e) { b.disabled = false; err(e?.message || 'Could not load more.'); } }
  });
  return layer;
}

// ---------------------------------------------------------------------------------------------- reviewing a staged batch
export async function openSignedReview(ctx, pending) {
  if (!ctx.canWrite) { toast('You have view-only access to this company, so you cannot review imports.', 'error'); return null; }
  const layer = openDrawer({ title: 'Review pending signed envelopes', wide: true, sticky: true, html: `<p class="notice" role="status">Staged by <b>${esc(pending.by)}</b> on ${esc(when(new Date(pending.createdAt).toISOString()))}. Nothing has been filed or applied yet. Review each envelope, then accept or discard.</p><div data-sgi-root><p class="muted" role="status">Loading…</p></div>` });
  const root = layer.querySelector('[data-sgi-root]');
  try {
    const ids = pending.payload?.ids || [];
    const recs = []; for (const id of ids) recs.push(await ctx.store.get(id));
    const existing = (await ctx.store.list()).filter((s) => !ids.includes(s.id));
    const S = { mode: 'accept', entries: recs.map((r) => entryFromRecord(ctx, r, existing)), open: new Set(), notes: [], busy: false, root, pending: { accept: async (keep) => { await ctx.store.accept(pending.id, keep); }, discard: () => ctx.store.discard(pending.id) } };
    mountReview(ctx, layer, root, S);
  } catch (e) { root.innerHTML = `<p class="error" role="alert">${esc(e?.message || 'This pending import could not be read.')}</p>`; }
  return layer;
}

// ---------------------------------------------------------------------------------------------- what an imported envelope holds
export async function openSignedDetails(ctx, s) {
  const layer = openDrawer({ title: s.title, wide: true, html: '<p class="muted" role="status">Loading…</p>' });
  const body = layer.querySelector('.overlay-body');
  let rec; try { rec = await ctx.store.get(s.id); } catch (e) { body.innerHTML = `<p class="error" role="alert">${esc(e?.message || 'Could not open this.')}</p>`; return layer; }
  const p = rec.provenance;
  body.innerHTML = `<p>${verifyTag(rec.verification)} <span class="muted">${esc(VERIFY_HELP[rec.verification.status])}</span></p>${checksHtml(rec.verification)}
    <section class="card"><h2>Provenance</h2><table><tbody>
      <tr><th>Source instance</th><td>${esc(p.sourceUrl || p.sourceOrigin || 'not stated (uploaded files)')}</td></tr>
      <tr><th>Envelope id</th><td><code>${esc(p.envelopeId || 'unknown')}</code></td></tr>
      <tr><th>Signed PDF SHA-256</th><td><code>${esc(p.sha256)}</code></td></tr>
      <tr><th>Certificate SHA-256</th><td>${p.certificateSha256 ? `<code>${esc(p.certificateSha256)}</code>` : 'no certificate'}</td></tr>
      <tr><th>Hash printed in the certificate</th><td>${rec.verification.printedSha256 ? `<code>${esc(rec.verification.printedSha256)}</code>` : 'none'}</td></tr>
      <tr><th>Imported</th><td>${esc(when(p.importedAt))} by ${esc(p.importedBy)} (${p.via === 'pull' ? 'pulled from the instance' : 'uploaded files'})</td></tr>
      <tr><th>Completed</th><td>${esc(rec.envelope.completedAt ? when(rec.envelope.completedAt) : 'unknown')}</td></tr></tbody></table></section>
    <section class="card scroll"><h2>Signers</h2>${signerRows(rec.envelope)}</section>
    <div class="row"><button type="button" class="btn" data-sgi-dl="signed">Download the signed PDF</button>${rec.files.certificate ? '<button type="button" class="btn" data-sgi-dl="certificate">Download the certificate</button>' : ''}</div>
    <p class="muted">These are the original bytes, exactly as received. They are never re-rendered or edited.</p>`;
  body.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-sgi-dl]'); if (!b) return;
    try { const f = await ctx.store.file(s.id, b.dataset.sgiDl); saveBlob(f.blob, f.filename); } catch (e) { toast(e?.message || 'Download failed.', 'error'); }
  });
  return layer;
}

// ---------------------------------------------------------------------------------------------- the Documents page list
export function signedImportsSection(ctx, list, error = '') {
  const body = error ? `<p class="error" role="alert">${esc(error)}</p>`
    : list === null ? '<p class="muted">Loading…</p>'
    : !list.length ? '<p class="muted">Nothing imported yet. Choose Import signed envelopes to bring in a completed envelope, with its certificate, from another SignuDoc instance.</p>'
    : `<table><thead><tr><th>Document</th><th>Source</th><th>Verification</th><th>Completed</th><th>Imported</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map((s) => `<tr class="${s.verification.status === VERIFY.hash_mismatch ? 'mismatch' : ''}"><td><b>${esc(s.title)}</b><div class="muted">${esc(s.signerCount)} signer${s.signerCount === 1 ? '' : 's'}${s.status === 'pending' ? ' · <span class="tag pending">waiting for review</span>' : ''}</div></td><td>${esc(s.sourceOrigin ? host(s.sourceOrigin) : 'uploaded files')}</td><td>${verifyTag(s.verification)}</td><td>${esc(day(s.completedAt))}</td><td>${esc(day(s.importedAt))}<span class="muted"> by ${esc(s.importedBy)}</span></td>
      <td class="r"><button class="btn small" data-sgi-act="open" data-id="${esc(s.id)}">Details</button> ${s.status === 'filed' ? `<button class="btn small ghost" data-sgi-act="download" data-id="${esc(s.id)}">Signed PDF</button>${s.hasCertificate ? ` <button class="btn small ghost" data-sgi-act="certificate" data-id="${esc(s.id)}">Certificate</button>` : ''}` : ''}</td></tr>`).join('')}</tbody></table>`;
  return `<section class="card scroll"><div class="row between"><h2>Signed documents imported from other SignuDoc instances</h2>${ctx.canWrite ? '<button class="btn small primary" data-sgi-act="import">Import signed envelopes</button>' : ''}</div>
    <p class="muted">The signed PDF and certificate are kept exactly as received, encrypted, with where they came from and whether they verified. They are offered in Packages.</p>${body}</section>`;
}
export async function handleSignedAct(ctx, b, list) {
  const what = b.dataset.sgiAct;
  if (what === 'import') return openSignedImport(ctx);
  const s = (list || []).find((x) => x.id === b.dataset.id); if (!s) return null;
  if (what === 'open') return openSignedDetails(ctx, s);
  try { const f = await ctx.store.file(s.id, what === 'certificate' ? 'certificate' : 'signed'); saveBlob(f.blob, f.filename); } catch (e) { toast(e?.message || 'Download failed.', 'error'); }
  return null;
}
