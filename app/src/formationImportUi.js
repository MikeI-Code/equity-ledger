// The "Import a formation record" drawer (FORMATION-IMPORT.md): paste or choose the formation service export (JSON), add the document set
// (PDFs, a zip, zips inside a zip, or a whole folder), review what was matched and what would change, then apply.
//
//   openFormationImport(ctx)                 start a new import
//   openFormationReview(ctx, pending)        review a staged import (kind 'formation'): by an assistant, or one that was not finished
//   ctx: { getData, user, canWrite, serverMode, companyId, store (docStore), applyToData(fn), stage(body), accept(importId), discard(importId), onDone }
//
// Everything is read in this browser. Nothing is applied until the button is pressed, and the proposals follow the same rules as the
// document importer: ledger changes and conflicts ask a second time. Date of birth, phone numbers and founder addresses are not read at all.
import { openDrawer, closeOverlays, toast, confirmDialog } from './ui.js';
import { applyChanges } from './docApply.js';
import { proposalHtml } from './docImportUi.js';
import { conflictsFromProposal, resolutionList } from './conflicts.js';
import { chooseConflict, confirmUnresolved, refocus } from './conflictsUi.js';
const cfCtx = (S) => ({ current: { label: 'Ledger' }, incoming: { label: 'Formation record', date: S.proposal?.incorporated || '' } });
import { DOC_TYPES } from './docTypes.js';
import { newDocId } from './docStore.js';
import * as F from './formationImport.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.zip,.json,application/pdf,image/png,image/jpeg,application/zip,application/json';
const VIA = { name: 'file name', 'name-kind': 'file name (type and person)', 'name-fuzzy': 'similar words in the file name', text: 'what the document says', manual: 'chosen by you' };
const PRIVACY = 'Date of birth, phone numbers and founder home addresses in the record are not read or kept, and the download links are not kept. Documents are kept encrypted with the company and are never sent anywhere else. The Social Security number or taxpayer ID on a tax form is never read, and the EIN is masked until you choose to show it.';

// ---------------------------------------------------------------------------------------------- reading what the person gave us
// Files from a folder input (webkitRelativePath), a plain file input or a drop. A dropped folder is walked with webkitGetAsEntry.
async function readEntry(entry, prefix, out) {
  if (entry.isFile) { const file = await new Promise((res, rej) => entry.file(res, rej)); out.push({ file, path: prefix + entry.name }); return; }
  if (!entry.isDirectory) return;
  const reader = entry.createReader();
  for (;;) { // readEntries returns at most ~100 at a time: keep going until it returns nothing
    const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const e of batch) await readEntry(e, prefix + entry.name + '/', out);
  }
}
export async function filesFromDrop(dt) {
  const out = [], entries = [];
  for (const it of dt.items || []) { const e = it.webkitGetAsEntry?.(); if (e) entries.push(e); else if (it.kind === 'file') { const f = it.getAsFile(); if (f) out.push({ file: f, path: f.name }); } }
  for (const e of entries) await readEntry(e, '', out);
  if (!entries.length && !out.length) for (const f of dt.files || []) out.push({ file: f, path: f.name });
  return out;
}
const fromInput = (list) => [...list].map((f) => ({ file: f, path: f.webkitRelativePath || f.name }));
async function toItems(picked) { const items = []; for (const p of picked) items.push({ name: p.file.name, path: p.path, bytes: new Uint8Array(await p.file.arrayBuffer()) }); return items; }

async function readText(f, { ocr }) {
  if (f.mime === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    try {
      const { readPdfTextLayer } = await import('./ocr.js');
      const t = await readPdfTextLayer(f.bytes);
      if (t.replace(/\s+/g, '').length >= 40 || !ocr) return t;
    } catch { if (!ocr) return ''; }
  } else if (!ocr) return '';
  try { const { extractText } = await import('./ocr.js'); return (await extractText(new File([f.bytes], f.name, { type: f.mime }))).text || ''; } catch { return ''; }
}

// The one place a pick becomes reviewed files: expand (folders, zips, nested zips), then drop duplicates, read and classify.
async function expandPicked(picked) { return F.expandUpload(await toItems(picked)); }
async function classifyUpload(ex, record, ctx, { ocr, extra = [], onProgress } = {}) {
  const existing = [...(ctx.store ? await ctx.store.list().catch(() => []) : []), ...extra];
  const { unique, duplicates } = F.dedupeFiles(ex.files, existing);
  const files = [];
  let n = 0;
  for (const f of unique) {
    onProgress?.(++n, unique.length);
    const text = await readText(f, { ocr });
    const cls = F.classifyFormationFile({ name: f.name, path: f.path, text, founders: record.founders });
    files.push({ ...f, text, cls, type: cls.type, fields: cls.fields, hasText: cls.hasText });
  }
  return { files, duplicates, skipped: ex.skipped };
}

// ---------------------------------------------------------------------------------------------- building the review model
// files: [{ name, path, paths, sources, folder, mime, size, sha256, bytes?, text, hasText, type, fields, docId? }]
function describeFiles(record, files) {
  const matches = F.matchFiles(record, files.map((f) => ({ name: f.name, path: f.path, text: f.text, classification: f.cls })));
  return matches;
}
function checkFiles(record, files, matches) {
  return files.map((f, i) => {
    const m = matches[i], d = m.recordIndex != null ? record.documents[m.recordIndex] : null;
    const k = d ? F.kindFromName(d.name, record.founders) : { kind: m.kind || '', person: m.person || '' };
    return { name: f.name, kind: k.kind, founderKey: k.person, type: f.type, fields: f.fields || {}, hasText: f.hasText, recordIndex: m.recordIndex };
  });
}
function recompute(S, ctx) {
  S.matches = S.matches?.length === S.files.length ? S.matches : describeFiles(S.record, S.files);
  const cf = checkFiles(S.record, S.files, S.matches);
  // acceleration read from each founder's purchase agreement becomes part of the vesting update, with the sentence quoted
  S.proposal = F.proposeFormation(S.record, ctx.getData(), { overrides: S.overrides, acceleration: F.accelerationFromFiles(S.record, cf) });
  S.checklist = F.buildChecklist({ record: S.record, files: cf, data: ctx.getData(), proposal: S.proposal });
}
const selectedIds = (S) => new Set(S.proposal.items.filter((i) => (S.touched.has(i.id) ? S.touched.get(i.id) : i.defaultOn) && !i.same && !i.blocked && !i.checkOnly && i.op).map((i) => i.id));

// ---------------------------------------------------------------------------------------------- the review pieces
function recordHtml(S) {
  const r = S.record, c = r.company;
  const rows = r.founders.map((f) => `<tr><td>${esc(f.name)}</td><td class="r">${f.shares == null ? '' : Number(f.shares).toLocaleString('en-US')}</td><td>${esc(F.vestingText(F.founderVesting(f, S.proposal.incorporated)) || 'no vesting in the record')}</td><td>${esc([f.boardMember ? 'Director' : '', ...(f.officerRoles || []).map(F.roleTitle)].filter(Boolean).join(', '))}</td></tr>`).join('');
  return `<section class="card"><h2>${esc(c.legalName)}</h2><p class="muted">${esc([c.entityType, c.state, c.address].filter(Boolean).join(' · '))}</p>
    <div class="row"><label>Incorporation date (from the submission time, in UTC) <input type="date" data-fi-inc value="${esc(S.proposal.incorporated || '')}"></label>
    <label>Option pool shares <input inputmode="numeric" data-fi-pool value="${esc(S.proposal.pool.shares || '')}" aria-describedby="fi-pool-note"></label></div>
    <p class="muted" id="fi-pool-note">${esc(S.proposal.pool.shares ? S.proposal.pool.assumption + '. A proposal only: confirm the board adopted it.' : 'The record has no option pool.')}</p>
    <div class="scroll"><table><thead><tr><th>Founder</th><th class="r">Shares</th><th>Vesting</th><th>Roles</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}
function reconcileHtml(S) {
  const rows = S.proposal.reconciliation.filter((r) => r.status !== 'new');
  if (!rows.length) return '';
  const word = { update: 'vesting update', same: 'matches the ledger', conflict: 'different vesting on the ledger', 'share-mismatch': 'different share count' };
  return `<section class="card"><h2>Compared with the ledger</h2><ul class="docimp-items">${rows.map((r) => `<li class="${r.status === 'same' ? '' : 'docimp-conflict'}"><b>${esc(r.name)}</b> <span class="tag ${r.status === 'same' ? 'ok' : 'warn'}">${esc(word[r.status] || r.status)}</span><div class="muted">ledger: ${esc(r.ledger || 'no issuance')} / record: ${esc(r.record || '')}</div></li>`).join('')}</ul></section>`;
}
// the add-documents controls: the same inputs as the start screen (files or a zip, a folder, drag and drop)
function addDocsHtml(S) {
  return `<section class="card"><h2>Add documents</h2><p class="muted">PDFs or images, the zip the service gave you, a zip inside a zip, or the folder it was extracted to. They are matched to the staged record and filed when you accept. Nothing is stored until you do.</p>
    <div class="fi-drop" data-fi-drop tabindex="0" role="group" aria-label="Drop files or a folder here" style="border:2px dashed var(--line);border-radius:var(--r-md);padding:var(--s3);text-align:center">Drop files or a folder here</div>
    <div class="row"><label class="btn small">Choose files or a zip<input type="file" multiple accept="${ACCEPT}" data-fi-files hidden></label><label class="btn small">Choose a folder<input type="file" webkitdirectory directory multiple data-fi-folder hidden></label></div>
    <label class="check"><input type="checkbox" data-fi-ocr ${S.ocr ? 'checked' : ''}> Also read scanned pages with text recognition (slow; the text layer of a PDF is always read)</label>
    <p class="muted" data-fi-adding role="status">${esc(S.notice || '')}</p></section>`;
}
function docsHtml(S, canEdit) {
  if (!S.files.length) return `<section class="card"><h2>Documents</h2><p class="muted">No documents were added${S.record.documents.length ? ` (the record lists ${S.record.documents.length})` : ''}. You can still import the record; the checklist below shows what is missing.</p></section>`;
  const opts = (m) => `<option value="">Not in the record</option>${S.record.documents.map((d, i) => `<option value="${i}" ${m.recordIndex === i ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}`;
  const rows = S.files.map((f, i) => { const m = S.matches[i];
    return `<tr><td>${esc(f.name)}<div class="muted">${esc(f.path !== f.name ? f.path : '')}${f.paths?.length > 1 ? ` · also at ${esc(f.paths.filter((p) => p !== f.path).join(', '))}` : ''}</div></td>
      <td>${esc(DOC_TYPES[f.type] || 'Not recognised')}${f.hasText ? '' : '<div class="muted">no readable text</div>'}</td>
      <td>${canEdit || !f.docId ? `<select data-fi-match="${i}" aria-label="Record entry for ${esc(f.name)}">${opts(m)}</select>` : esc(m.recordIndex != null ? S.record.documents[m.recordIndex].name : 'Not in the record')}${m.via ? `<div class="muted">matched by ${esc(VIA[m.via] || m.via)}</div>` : ''}${m.ambiguous ? '<div class="docimp-why">More than one entry fits. Choose one.</div>' : ''}${m.note && m.via !== 'name' ? `<div class="muted">${esc(m.note)}</div>` : ''}</td>
      <td>${esc(S.links?.[i] || '')}</td></tr>`; }).join('');
  const dups = S.duplicates?.length ? `<p class="muted">${S.duplicates.length} file${S.duplicates.length === 1 ? ' was' : 's were'} left out as duplicates: ${esc(S.duplicates.map((d) => `${d.name} (${d.reason}${d.of ? ' of ' + d.of : ''})`).join('; '))}.</p>` : '';
  const skipped = S.skipped?.length ? `<details><summary>${S.skipped.length} other file${S.skipped.length === 1 ? '' : 's'} ignored</summary><ul>${S.skipped.map((s) => `<li>${esc(s.path)}: ${esc(s.reason)}</li>`).join('')}</ul></details>` : '';
  return `<section class="card"><h2>Documents</h2><p class="muted">Each file is matched to the record by its name, then by what it says. Check the matches marked "what the document says" or "similar words".</p>
    <div class="scroll"><table><thead><tr><th>File</th><th>Recognised as</th><th>Record entry</th><th>Linked to</th></tr></thead><tbody>${rows}</tbody></table></div>${dups}${skipped}</section>`;
}
const checklistHtml = (S) => {
  const c = S.checklist, groups = {};
  for (const it of c.items) (groups[it.group] ||= []).push(it);
  const cls = { ok: 'ok', fail: 'bad', unknown: 'warn' }, word = { ok: 'yes', fail: 'no', unknown: 'unclear' };
  return `<section class="card"><h2>Checklist</h2><p class="muted">${esc(c.note)}</p><p><span class="tag ok">${c.counts.ok} ✓</span> <span class="tag bad">${c.counts.fail} ✗</span> <span class="tag warn">${c.counts.unknown} ?</span></p>
    ${Object.entries(groups).map(([g, list]) => `<h3>${esc(g)}</h3><ul class="docimp-items">${list.map((it) => `<li class="${it.state === 'fail' ? 'docimp-conflict' : ''}"><span class="tag ${cls[it.state]}" aria-label="${word[it.state]}">${F.STATE_MARK[it.state]}</span> <b>${esc(it.label)}</b>${it.detail ? `<div class="muted">${esc(it.detail)}</div>` : ''}</li>`).join('')}</ul>`).join('')}
    ${c.missing.length ? `<h3>Missing documents</h3><ul>${c.missing.map((m) => `<li>${esc(m.label)}${m.inRecord ? ' <span class="muted">(listed in the record)</span>' : ''}</li>`).join('')}</ul>` : ''}</section>`;
};

// ---------------------------------------------------------------------------------------------- applying
async function applySelected(S, ctx, importId, docIds) {
  const sel = [...selectedIds(S)];
  const conflictList = conflictsFromProposal(S.proposal, cfCtx(S));
  if (!(await confirmUnresolved(conflictList, S.resolved))) return false;
  const items = S.proposal.items.filter((i) => sel.includes(i.id));
  const ledger = items.filter((i) => i.ledger), conflicts = items.filter((i) => i.conflict);
  const ok = await confirmDialog(sel.length ? `Apply ${sel.length} change${sel.length === 1 ? '' : 's'} and file ${S.files.length} document${S.files.length === 1 ? '' : 's'}?` : `File ${S.files.length} document${S.files.length === 1 ? '' : 's'}?`, {
    text: (ledger.length ? `${ledger.length} ledger entr${ledger.length === 1 ? 'y' : 'ies'} (${ledger.map((i) => i.label).join('; ')}) change the cap table now. ` : '') + (conflicts.length ? `${conflicts.length} selected change${conflicts.length === 1 ? ' conflicts' : 's conflict'} with what is on record and will replace it. ` : '') + 'You can review everything again from the ledger afterwards.', confirmLabel: 'Apply' });
  if (!ok) return false;
  const opts = { selected: sel, confirmed: true, by: ctx.user.email, docId: importId || 'formation-import', filename: 'formation import', source: 'formation', resolutions: resolutionList(conflictList, S.resolved) };
  if (sel.length || conflictList.length) applyChanges(JSON.parse(JSON.stringify(ctx.getData())), S.proposal, opts); // dry run on a copy: a change that cannot apply stops here
  await ctx.applyToData((data) => {
    const r = sel.length || conflictList.length ? applyChanges(data, S.proposal, opts) : { applied: [] };
    S.files.forEach((f, i) => { const docId = docIds[i]; if (!docId) return; const l = F.resolveDocLinks(data, S.record, { founderKey: checkFiles(S.record, [f], [S.matches[i]])[0].founderKey }); F.recordFormationLinks(data, { importId, docId, stakeholders: l.stakeholders, ledger: l.ledger, by: ctx.user.email }); });
    return r;
  });
  return true;
}
function fileRecord(S, f, i, ctx, status) {
  const m = S.matches[i], d = m.recordIndex != null ? S.record.documents[m.recordIndex] : null;
  return { id: f.docId, filename: f.name, mime: f.mime, type: f.type, typeLabel: DOC_TYPES[f.type] || 'Document', uploadedAt: Date.now(), uploadedBy: ctx.user.email, sha256: f.sha256, text: f.text || '', fields: f.fields || {}, snippets: {}, applied: [], status,
    formation: { importId: '', path: f.path, paths: f.paths || [f.path], sources: f.sources || [], recordName: d?.name || '', matchedBy: m.via || '' } };
}

// ---------------------------------------------------------------------------------------------- the review (new import and staged import)
function mountReview(layer, root, S, ctx, { staged = null } = {}) {
  const canEdit = !staged || !staged.fixed;
  const paint = () => {
    S.links = S.files.map((f, i) => { const k = checkFiles(S.record, [f], [S.matches[i]])[0]; const l = F.resolveDocLinks(ctx.getData(), S.record, { founderKey: k.founderKey }); const h = (ctx.getData().stakeholders || []).find((x) => x.id === l.stakeholders[0]); return h ? h.name + (l.ledger.length ? ' and their issuance' : '') : 'Not linked yet (the stakeholder is created when you apply)'; });
    const n = selectedIds(S).size;
    root.innerHTML = `${S.head || ''}<p class="muted">${esc(PRIVACY)}</p>${recordHtml(S)}${reconcileHtml(S)}${docsHtml(S, canEdit)}${staged ? addDocsHtml(S) : ''}
      <section class="card"><h2>What would change</h2><p class="muted">Nothing changes until you press the button below. Ledger entries and conflicts ask again. Founder shares are listed with a price of $0 because the record has no price: check them against the purchase agreements.</p><div data-fi-proposal>${proposalHtml(S.proposal, selectedIds(S), S.record.warnings || [], { resolved: S.resolved, ctx: cfCtx(S) })}</div></section>
      ${checklistHtml(S)}
      <div class="row"><button type="button" class="btn primary" data-fi-apply>${n ? `Apply ${n} change${n === 1 ? '' : 's'} and file the documents` : 'File the documents'}</button>${staged ? '<button type="button" class="btn danger ghost" data-fi-discard>Discard this import</button>' : ''}<button type="button" class="btn" data-ui="close">Cancel</button></div><p class="error" data-fi-err role="alert"></p>`;
  };
  const err = (m) => { const e = root.querySelector('[data-fi-err]'); if (e) e.textContent = m || ''; };
  const reprop = () => { recompute(S, ctx); paint(); };
  paint();
  layer.addEventListener('change', (ev) => {
    const t = ev.target;
    if (chooseConflict(t, S.resolved, (id, on) => S.touched.set(id, on))) { const back = refocus(t); paint(); back(); return; }
    if (t.matches('[data-di-item]')) { S.touched.set(t.dataset.diItem, t.checked); paint(); return; }
    if (t.matches('[data-fi-inc]')) { S.overrides.incorporated = /^\d{4}-\d{2}-\d{2}$/.test(t.value) ? t.value : undefined; reprop(); return; }
    if (t.matches('[data-fi-pool]')) { const v = String(t.value).replace(/[,\s]/g, ''); S.overrides.poolShares = /^\d+$/.test(v) ? Number(v) : undefined; reprop(); return; }
    if (t.matches('[data-fi-ocr]')) { S.ocr = t.checked; return; }
    if (t.matches('[data-fi-files]') || t.matches('[data-fi-folder]')) { const l = fromInput(t.files); t.value = ''; if (staged) addDocs(l); return; }
    if (t.matches('[data-fi-match]')) { const i = Number(t.dataset.fiMatch); F.assignMatch(S.matches, i, t.value === '' ? null : Number(t.value), S.record); recompute(S, ctx); paint(); }
  });
  // documents added while reviewing a staged import: matched to the staged record, stored (pending) only when the import is accepted
  async function addDocs(picked) {
    if (S.busy || !picked.length) return;
    S.busy = true; err('');
    const note = (m) => { S.notice = m; const e = root.querySelector('[data-fi-adding]'); if (e) e.textContent = m; };
    try {
      note('Reading…');
      const ex = await expandPicked(picked);
      const notes = [];
      if (ex.jsons.length) {
        let same = false;
        if (ex.jsons.length === 1) { try { const r = F.parseFormationRecord(new TextDecoder().decode(ex.jsons[0].bytes)).record; same = JSON.stringify(r.founders.map((f) => [f.name, f.shares])) === JSON.stringify(S.record.founders.map((f) => [f.name, f.shares])) && r.company.legalName === S.record.company.legalName; } catch { /* not a record */ } }
        notes.push(`${ex.jsons.length} JSON file${ex.jsons.length === 1 ? ' was' : 's were'} ignored: the record is already staged${ex.jsons.length === 1 && !same ? ' and this one differs from it (to use a different record, discard this import and start a new one)' : ''}.`);
      }
      const r = await classifyUpload(ex, S.record, ctx, { ocr: S.ocr, extra: S.files, onProgress: (i, n) => note(`Reading ${i} of ${n}…`) });
      const prior = S.matches.map((m) => m.recordIndex);
      r.files.forEach((f) => { f.fresh = true; });
      S.files.push(...r.files);
      S.duplicates = [...(S.duplicates || []), ...r.duplicates]; S.skipped = [...(S.skipped || []), ...(r.skipped || [])];
      S.matches = describeFiles(S.record, S.files);
      prior.forEach((ri, i) => F.assignMatch(S.matches, i, ri, S.record));
      recompute(S, ctx);
      notes.unshift(`${r.files.length} document${r.files.length === 1 ? '' : 's'} added.`);
      S.notice = notes.join(' ');
      paint();
    } catch (e) { note(''); err(e instanceof F.FormationError ? e.message : 'Could not read the documents: ' + (e?.message || e)); }
    S.busy = false;
  }
  layer.addEventListener('dragover', (ev) => { if (staged && ev.target.closest?.('[data-fi-drop]')) ev.preventDefault(); });
  layer.addEventListener('drop', async (ev) => {
    if (!staged || !ev.target.closest?.('[data-fi-drop]')) return;
    ev.preventDefault();
    try { await addDocs(await filesFromDrop(ev.dataTransfer)); } catch (e) { err('Could not read what was dropped: ' + (e?.message || e)); }
  });
  layer.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.matches('[data-fi-discard]')) {
      if (!(await confirmDialog('Discard this import?', { text: 'The staged record and its documents are deleted. Nothing was applied.', confirmLabel: 'Discard', danger: true }))) return;
      try { await staged.discard(); ctx.reject?.({ source: 'formation', summary: 'Discarded a staged formation import' }); closeOverlays(); toast('Import discarded.'); ctx.onDone?.(); } catch (e) { err(e?.message || 'Could not discard.'); }
      return;
    }
    if (!b.matches('[data-fi-apply]') || S.busy) return;
    S.busy = true; b.disabled = true; err('');
    try {
      if (staged) {
        // documents added in this review are stored now (pending) and filed by the server on accept; removed again if nothing is applied
        const stored = [];
        let docIds;
        try {
          for (let i = 0; i < S.files.length; i++) { const f = S.files[i]; if (f.docId) continue; f.docId = newDocId(); const rec = fileRecord(S, f, i, ctx, 'pending'); rec.formation.importId = staged.id; await ctx.store.put(rec, f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength)); stored.push(f.docId); }
          docIds = S.files.map((f) => f.docId);
          if (!(await applySelected(S, ctx, staged.id, docIds))) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
        } catch (e) {
          for (const id of stored) { try { await ctx.store.remove(id); } catch { /* only a pending file */ } }
          S.files.forEach((f) => { if (stored.includes(f.docId)) delete f.docId; });
          if (e.cancelled) { S.busy = false; b.disabled = false; return; }
          throw e;
        }
        try { await staged.accept({ docIds: stored }); } catch (e) { toast('The changes were applied, but the import could not be marked accepted: ' + (e?.message || e), 'error'); }
      } else await saveNew(S, ctx);
      closeOverlays(); toast(`Formation import done: ${S.files.length} document${S.files.length === 1 ? '' : 's'} filed.`); ctx.onDone?.();
    } catch (e) { err(e?.message || 'The import could not be completed.'); }
    S.busy = false; b.disabled = false;
  });
}

// A new import. Server mode: the documents go in as pending, the record is staged as a pending import, the reviewed changes are applied and
// the import is accepted (so an interrupted import is left as a pending import to finish or discard). Browser-only mode: apply and file.
async function saveNew(S, ctx) {
  const ids = S.files.map(() => newDocId());
  S.files.forEach((f, i) => { f.docId = ids[i]; });
  if (!ctx.serverMode) {
    if (!(await applySelected(S, ctx, 'formation-' + Date.now(), ids))) throw new Error('Cancelled.');
    for (let i = 0; i < S.files.length; i++) await ctx.store.put(fileRecord(S, S.files[i], i, ctx, 'filed'), S.files[i].bytes.buffer.slice(S.files[i].bytes.byteOffset, S.files[i].bytes.byteOffset + S.files[i].bytes.byteLength));
    return;
  }
  // confirm first, so nothing is stored for an import the person backs out of
  const sel = selectedIds(S);
  if (sel.size) applyChanges(JSON.parse(JSON.stringify(ctx.getData())), S.proposal, { selected: [...sel], confirmed: true, by: ctx.user.email, docId: 'dry-run' });
  const stored = [];
  try {
    for (let i = 0; i < S.files.length; i++) { await ctx.store.put(fileRecord(S, S.files[i], i, ctx, 'pending'), S.files[i].bytes.buffer.slice(S.files[i].bytes.byteOffset, S.files[i].bytes.byteOffset + S.files[i].bytes.byteLength)); stored.push(ids[i]); }
    const staged = await ctx.stage({ record: S.record, docs: S.files.map((f, i) => ({ docId: ids[i], name: f.name, path: f.path, type: f.type, recordIndex: S.matches[i].recordIndex })) });
    if (!(await applySelected(S, ctx, staged.importId, ids))) { await ctx.discard(staged.importId); throw new Error('Cancelled.'); }
    try { await ctx.accept(staged.importId); } catch (e) { toast('The changes were applied, but the import could not be marked accepted: ' + (e?.message || e), 'error'); }
  } catch (e) {
    if (!S.staged) for (const id of stored) { try { await ctx.store.remove(id); } catch { /* it is only a pending file */ } }
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------- the start screen
export function openFormationImport(ctx) {
  if (!ctx.canWrite) { toast('You have view-only access to this company, so you cannot import a formation record.', 'error'); return null; }
  const layer = openDrawer({ title: 'Import a formation record', wide: true, sticky: true, html: '<div data-fi-root></div>' });
  const root = layer.querySelector('[data-fi-root]');
  const S = { picked: [], recordText: '', ocr: false, busy: false, overrides: {}, touched: new Map(), resolved: new Map() };
  const err = (m) => { const e = root.querySelector('[data-fi-err]'); if (e) e.textContent = m || ''; };
  const start = () => {
    root.innerHTML = `<p class="muted">Import the export from a company formation service: the record (JSON) and the document set. The record becomes proposals for the company profile, officers and directors, founder shares with vesting, and an option pool you confirm. Existing founder issuances are not duplicated: the record's vesting terms are proposed as an update. Documents are matched to the record, read, cross-checked and filed. ${esc(PRIVACY)}</p>
      <section class="card"><h2>1. The record</h2><label>Paste the JSON, or choose the file<textarea rows="6" data-fi-json spellcheck="false" autocomplete="off" placeholder='{"application": {...}}'>${esc(S.recordText)}</textarea></label>
        <div class="row"><label class="btn small">Choose a JSON file<input type="file" accept=".json,application/json" data-fi-recfile hidden></label></div></section>
      <section class="card"><h2>2. The documents (optional)</h2><p class="muted">PDFs or images, the zip the service gave you, a zip inside a zip, or the folder it was extracted to. Subfolders are read; hidden files and other junk are ignored.</p>
        <div class="fi-drop" data-fi-drop tabindex="0" role="group" aria-label="Drop files or a folder here" style="border:2px dashed var(--line);border-radius:var(--r-md);padding:var(--s3);text-align:center">Drop files or a folder here</div>
        <div class="row"><label class="btn small">Choose files or a zip<input type="file" multiple accept="${ACCEPT}" data-fi-files hidden></label><label class="btn small">Choose a folder<input type="file" webkitdirectory directory multiple data-fi-folder hidden></label></div>
        <p class="muted" data-fi-picked>${S.picked.length ? `${S.picked.length} item${S.picked.length === 1 ? '' : 's'} chosen.` : 'Nothing chosen yet.'}</p>
        <label class="check"><input type="checkbox" data-fi-ocr ${S.ocr ? 'checked' : ''}> Also read scanned pages with text recognition (slow; the text layer of a PDF is always read)</label></section>
      <div class="row"><button type="button" class="btn primary" data-fi-go>Review</button><button type="button" class="btn" data-ui="close">Cancel</button></div><p class="error" data-fi-err role="alert"></p>`;
  };
  start();
  const addPicked = (list) => { S.picked.push(...list); const p = root.querySelector('[data-fi-picked]'); if (p) p.textContent = `${S.picked.length} item${S.picked.length === 1 ? '' : 's'} chosen.`; };

  async function go() {
    if (S.busy) return;
    S.recordText = root.querySelector('[data-fi-json]').value; S.ocr = root.querySelector('[data-fi-ocr]').checked;
    S.busy = true; err('');
    root.querySelector('[data-fi-go]').disabled = true;
    try {
      const ex = await expandPicked(S.picked);
      let recordSource = S.recordText.trim();
      if (!recordSource && ex.jsons.length === 1) recordSource = new TextDecoder().decode(ex.jsons[0].bytes);
      else if (!recordSource && ex.jsons.length > 1) throw new F.FormationError(`${ex.jsons.length} JSON files were found. Paste or choose the one that is the formation record.`);
      if (!recordSource) throw new F.FormationError('Paste the record, or choose its JSON file.');
      const { record, warnings } = F.parseFormationRecord(recordSource); record.warnings = warnings;
      const { files, duplicates } = await classifyUpload(ex, record, ctx, { ocr: S.ocr, onProgress: (i, n) => { root.querySelector('[data-fi-go]').textContent = `Reading ${i} of ${n}…`; } });
      Object.assign(S, { record, files, duplicates, skipped: ex.skipped });
      S.matches = describeFiles(record, files);
      recompute(S, ctx);
      mountReview(layer, root, S, ctx);
    } catch (e) {
      S.busy = false; start();
      err(e instanceof F.FormationError ? e.message + (e.problems?.length ? ' ' + e.problems.slice(0, 5).join(' ') : '') : 'Could not read the import: ' + (e?.message || e));
      return;
    }
    S.busy = false;
  }

  layer.addEventListener('change', async (ev) => {
    const t = ev.target;
    if (t.matches('[data-fi-recfile]')) { const f = t.files[0]; t.value = ''; if (f) { S.recordText = await f.text(); root.querySelector('[data-fi-json]').value = S.recordText; } return; }
    if (t.matches('[data-fi-files]') || t.matches('[data-fi-folder]')) { const l = fromInput(t.files); t.value = ''; addPicked(l); }
  });
  layer.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b?.matches('[data-fi-go]')) go(); });
  layer.addEventListener('dragover', (ev) => { if (ev.target.closest?.('[data-fi-drop]')) ev.preventDefault(); });
  layer.addEventListener('drop', async (ev) => {
    if (!ev.target.closest?.('[data-fi-drop]')) return;
    ev.preventDefault();
    try { addPicked(await filesFromDrop(ev.dataTransfer)); } catch (e) { err('Could not read what was dropped: ' + (e?.message || e)); }
  });
  return layer;
}

// ---------------------------------------------------------------------------------------------- a staged import
// pending: { id, payload: { record, docs: [{ docId, name, path, sha256, type, recordIndex }] }, by, via, createdAt }
export async function openFormationReview(ctx, pending) {
  if (!ctx.canWrite) { toast('Only owners and admins can review a pending import.', 'error'); return null; }
  const layer = openDrawer({ title: 'Review a staged formation import', wide: true, sticky: true, html: '<p class="muted" role="status" data-fi-root>Loading…</p>' });
  const root = layer.querySelector('[data-fi-root]');
  try {
    const record = F.recordFromPayload(pending.payload); record.warnings = [];
    const S = { record, files: [], duplicates: [], skipped: [], matches: [], overrides: {}, touched: new Map(), resolved: new Map(), busy: false, staged: true };
    for (const d of pending.payload.docs || []) {
      let rec = {}; try { rec = await ctx.store.get(d.docId); } catch { /* the file may be gone: shown as missing */ }
      S.files.push({ docId: d.docId, name: d.name || rec.filename || 'document', path: d.path || rec.formation?.path || d.name, paths: rec.formation?.paths || [d.path], sources: rec.formation?.sources || [], mime: rec.mime || '', size: rec.size || 0, sha256: d.sha256 || rec.sha256 || '', text: rec.text || '', type: d.type || rec.type || 'unknown', fields: rec.fields || {}, hasText: !!(rec.text || '').trim(), cls: { type: d.type || rec.type || 'unknown', fields: rec.fields || {}, hasText: !!(rec.text || '').trim(), nameKind: '', namePerson: '', confidence: 1 } });
    }
    S.matches = F.matchFiles(record, S.files.map((f) => ({ name: f.name, path: f.path, text: f.text, classification: f.cls })));
    (pending.payload.docs || []).forEach((d, i) => { if (Number.isInteger(d.recordIndex) && record.documents[d.recordIndex]) F.assignMatch(S.matches, i, d.recordIndex, record); });
    recompute(S, ctx);
    S.head = `<p class="muted">Staged ${pending.by ? 'by ' + esc(pending.by) : ''}${pending.via ? ' (' + esc(pending.via) + ')' : ''}. ${S.files.length ? '' : 'Only the record was staged: add the document files below, or accept it without documents.'}</p>`;
    root.removeAttribute('data-fi-root'); root.innerHTML = '<div data-fi-root></div>';
    const inner = root.querySelector('[data-fi-root]');
    mountReview(layer, inner, S, ctx, { staged: { id: pending.id, fixed: true, accept: (body) => ctx.accept(pending.id, body), discard: () => ctx.discard(pending.id) } });
  } catch (e) { root.innerHTML = `<p class="error" role="alert">${esc(e?.message || 'Could not open this import.')}</p>`; }
  return layer;
}
