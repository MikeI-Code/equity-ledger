// The "Import a document" drawer (Documents page, command palette, and the setup step's certificate box):
// choose a PDF or image -> the text is read in this browser (ocr.js) -> the type is recognised and can be changed ->
// the key fields are shown with their source text for review and editing -> the proposed changes and any conflicts
// -> Apply. Applying saves the original file and the fields, then makes only the changes that were ticked.
//
//   openDocImport(ctx, { file?, fallbackType? })   ctx: { getData, user, canWrite, store, applyToData(fn) -> Promise }
//   openDocDetails(ctx, summary)                   what a stored document holds and what was applied from it
//
// The EIN is masked until "Reveal" is pressed. Nothing is logged.
// When the server has AI reading set up (ctx.ai), "Fill missing fields with AI" sends the text (tax ID numbers withheld)
// for the fields the patterns did not find; those values are tagged AI and highlighted for checking.
import { conflictsFromProposal, resolutionList } from './conflicts.js';
import { conflictViewerHtml, chooseConflict, confirmUnresolved, refocus } from './conflictsUi.js';
import { openDrawer, closeOverlays, toast, confirmDialog } from './ui.js';
import { analyzeDocument, signedElsewhere, DOC_TYPES, TYPE_IDS, LOW_CONFIDENCE, fieldLabel, fieldKind, EXPECTED_FIELDS } from './docTypes.js';
import { proposeChanges, applyChanges, defaultSelection } from './docApply.js';
import { maskValue, maskEinsInText, isSensitiveField } from './docSensitive.js';
import { sha256Hex, newDocId, MAX_FILE_BYTES, saveBlob } from './docStore.js';

const ACCEPT_ATTR = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (ms) => new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const size = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const KIND_TITLE = { stakeholder: 'New stakeholders', class: 'Share classes', pool: 'Equity plans', profile: 'Company profile', draft: 'Draft sets (reviewed before anything is issued)', promise: 'Equity in waiting (not issued)', ledger: 'Ledger entries', election: '83(b) election', task: 'Deadlines', fmv: 'Valuations', signatory: 'Signatories', director: 'Directors', check: 'To check' };
const fmtValue = (name, v) => v === true ? 'yes' : v === false ? 'no' : isSensitiveField(name) ? String(maskValue(name, v)) : String(v ?? '');

// ---------------------------------------------------------------------------------------------- shared pieces
const confTag = (c, edited, ai = false) => edited ? '<span class="tag ok">entered by you</span>' : ai ? '<span class="tag warn" title="Read by AI from the quoted text. Check it against the document.">AI · check</span>' : c < LOW_CONFIDENCE ? `<span class="tag warn">low ${Math.round(c * 100)}%</span>` : `<span class="tag ok">${Math.round(c * 100)}%</span>`;
function inputFor(name, f, revealed) {
  const kind = fieldKind(name), id = `df-${name}`;
  if (isSensitiveField(name) && !revealed.has(name)) return `<span class="docimp-masked" aria-label="Hidden value">${esc(f.value ? maskValue(name, f.value) : '')}</span> ${f.value ? `<button type="button" class="btn small ghost" data-di-reveal="${esc(name)}">Reveal</button>` : `<input id="${id}" data-di-field="${esc(name)}" value="" autocomplete="off">`}`;
  if (kind === 'bool') return `<input id="${id}" type="checkbox" data-di-field="${esc(name)}" ${f.value === true ? 'checked' : ''} aria-label="${esc(fieldLabel(name))}">`;
  if (kind === 'date') return `<input id="${id}" type="date" data-di-field="${esc(name)}" value="${esc(f.value ?? '')}">`;
  return `<input id="${id}" data-di-field="${esc(name)}" value="${esc(f.value ?? '')}" ${kind === 'number' ? 'inputmode="decimal"' : ''} autocomplete="off">`;
}
// the text a snippet shows: EIN-shaped numbers stay masked unless the person revealed the sensitive value
const snip = (name, text, revealed) => esc(revealed.has('*') || revealed.has(name) ? text : maskEinsInText(text));

function fieldTable(fv, order, revealed, readOnly = false) {
  if (!order.length) return '<p class="muted">No fields were read from this document.</p>';
  return `<div class="scroll"><table class="docimp-fields"><thead><tr><th>Field</th><th>Value</th><th>Confidence</th><th>Where it was found</th></tr></thead><tbody>${order.map((name) => {
    const f = fv[name]; const missing = !f.found && !f.edited;
    const low = f.found && !f.edited && f.confidence < LOW_CONFIDENCE;
    return `<tr class="${low ? 'docimp-low' : ''}"><td><label for="df-${esc(name)}">${esc(fieldLabel(name))}</label></td>
      <td>${readOnly ? esc(fmtValue(name, f.value)) + (isSensitiveField(name) && f.value ? ` <button type="button" class="btn small ghost" data-di-reveal="${esc(name)}">${revealed.has(name) ? 'Hide' : 'Reveal'}</button>` : '') : inputFor(name, f, revealed)}</td>
      <td>${missing ? '<span class="tag">not found</span>' : confTag(f.confidence, f.edited, f.source === 'ai')}</td>
      <td class="docimp-snip">${f.snippet ? `<q>${snip(name, f.snippet, revealed)}</q>` : '<span class="muted">—</span>'}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
const orderFor = (type, fv) => { const exp = EXPECTED_FIELDS[type] || []; return [...exp, ...Object.keys(fv).filter((n) => !exp.includes(n))]; };
const toFv = (fields, type) => { const fv = {}; for (const [n, f] of Object.entries(fields)) fv[n] = { ...f, found: true }; for (const n of EXPECTED_FIELDS[type] || []) if (!fv[n]) fv[n] = { value: undefined, snippet: '', confidence: 0, found: false }; return fv; };
function parseTyped(name, raw, checked) {
  const kind = fieldKind(name);
  if (kind === 'bool') return checked ? true : undefined;
  const s = String(raw ?? '').trim(); if (!s) return undefined;
  if (kind === 'number') { const n = Number(s.replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : s; }
  return s;
}

// opts.resolved (a Map of conflict id -> chosen source) turns on the conflict viewer: the changes that disagree with what is on
// record are shown there, side by side with a choice, instead of as ticked rows. opts.ctx names the sources (conflicts.js).
export function proposalHtml(proposal, selected, extraWarnings, opts = {}) {
  const warns = [...extraWarnings, ...proposal.warnings];
  const viewer = !!opts.resolved;
  const conflicts = viewer ? conflictsFromProposal(proposal, opts.ctx || {}) : [];
  const inViewer = new Set(conflicts.map((c) => c.id));
  const groups = {};
  for (const it of proposal.items) if (!inViewer.has(it.id)) (groups[it.kind] ||= []).push(it);
  const body = Object.entries(groups).map(([k, list]) => `<h3>${esc(KIND_TITLE[k] || k)}</h3><ul class="docimp-items">${list.map((it) => {
    const off = it.blocked || it.checkOnly || it.same;
    return `<li class="${it.conflict ? 'docimp-conflict' : ''}"><label class="check"><input type="checkbox" data-di-item="${esc(it.id)}" ${selected.has(it.id) && !off ? 'checked' : ''} ${off ? 'disabled' : ''}> <b>${esc(it.label)}</b></label>
      ${it.ledger ? ' <span class="tag warn">changes the ledger</span>' : ''}${it.kind === 'draft' ? ' <span class="tag">draft only</span>' : ''}${it.same ? ' <span class="tag ok">already on record</span>' : ''}${it.conflict ? ' <span class="tag bad">conflict</span>' : ''}${it.blocked ? ' <span class="tag bad">cannot apply</span>' : ''}
      ${it.detail ? `<div class="muted">${esc(maskEinsInText(it.detail))}</div>` : ''}${it.conflict ? `<div class="docimp-why">${esc(maskEinsInText(it.conflict))}</div>` : ''}${it.blocked ? `<div class="docimp-why">${esc(it.blocked)}</div>` : ''}</li>`;
  }).join('')}</ul>`).join('');
  return `${warns.length ? `<ul class="issues">${warns.map((w) => `<li class="warning"><b>note</b> ${esc(w)}</li>`).join('')}</ul>` : ''}${conflictViewerHtml(conflicts, opts.resolved)}${body || (conflicts.length ? '' : '<p class="muted">Nothing can be applied from this document. You can still file it with its text.</p>')}`;
}

// ---------------------------------------------------------------------------------------------- the import drawer
export function openDocImport(ctx, { file = null, fallbackType = null } = {}) {
  if (!ctx.canWrite) { toast('You have view-only access to this company, so you cannot import documents.', 'error'); return null; }
  const layer = openDrawer({ title: 'Import a document', wide: true, sticky: true, html: `<div data-di-root></div>` });
  const root = layer.querySelector('[data-di-root]');
  const ctl = new AbortController();
  // Closing the review without applying it is a rejection, and so is declining the apply confirmation; each is logged once.
  layer._dismiss = () => { ctl.abort(); if (S.proposal && !S.done) rejected('Closed the review of ' + (S.file?.name || 'a document') + ' without applying it'); };
  const rejected = (summary) => { if (S.rejLogged) return; S.rejLogged = true; ctx.reject?.({ source: 'scan', summary }); };
  const S = { resolved: new Map(), conflicts: [], file: null, bytes: null, text: '', pages: [], analysis: null, type: 'unknown', fv: {}, order: [], revealed: new Set(), touched: new Map(), proposal: null, busy: false };
  const err = (m) => { const e = root.querySelector('[data-di-err]'); if (e) e.textContent = m || ''; };

  const chooseHtml = () => `<p class="muted">Choose a PDF or an image of a document: an IRS EIN notice or letter, a registered or resident agent change, a certificate of incorporation or amendment, a state annual report or statement of information, a certificate of good standing, a Delaware franchise tax notice, bylaws, a board or stockholder consent, a stock purchase agreement, an 83(b) election, a YC post-money SAFE, or a signed FAST advisor agreement (from Skala, with its SignWell page). Its text is read in this browser; you review what was found before anything is changed. The original is kept with the company, up to 25 MB.</p>
    <div class="row"><label class="btn primary">Choose a file<input type="file" accept="${ACCEPT_ATTR}" data-di-file hidden></label></div><p class="error" data-di-err role="alert"></p>`;
  root.innerHTML = chooseHtml();

  async function read(f) {
    if (!/\.(pdf|png|jpe?g)$/i.test(f.name) && !/^(application\/pdf|image\/(png|jpeg))$/.test(f.type)) return err('Choose a PDF, PNG or JPEG file.');
    if (f.size > MAX_FILE_BYTES) return err(`That file is ${size(f.size)}; the limit is 25 MB.`);
    if (!f.size) return err('That file is empty.');
    S.file = f; S.busy = true;
    root.innerHTML = `<p><b>${esc(f.name)}</b> <span class="muted">${size(f.size)}</span></p><div class="muted" role="status" data-di-prog>Starting…</div><progress max="100" data-di-bar hidden></progress><div class="row"><button type="button" class="btn small" data-di-cancel>Cancel</button></div><p class="error" data-di-err role="alert"></p>`;
    const prog = root.querySelector('[data-di-prog]'), bar = root.querySelector('[data-di-bar]');
    try {
      S.bytes = await f.arrayBuffer();
      const { extractText } = await import('./ocr.js');
      const out = await extractText(f, { signal: ctl.signal, onProgress: (p) => { prog.textContent = p.message + (p.pct != null ? ` ${p.pct}%` : ''); bar.hidden = p.pct == null; if (p.pct != null) bar.value = p.pct; } });
      S.text = out.text; S.pages = out.pages;
    } catch (e) {
      S.busy = false;
      if (e?.name === 'AbortError') { root.innerHTML = chooseHtml(); return err('Cancelled.'); }
      root.innerHTML = chooseHtml(); return err('Could not read that file: ' + (e?.message || e));
    }
    S.busy = false;
    analyse(null);
    if (S.analysis.type === 'unknown' && fallbackType) analyse(fallbackType);
    review();
  }
  function analyse(forced) {
    S.analysis = analyzeDocument(S.text, forced);
    S.type = S.analysis.type; S.forced = !!forced; S.ai = null; S.aiTyped = false; S.fv = toFv(S.analysis.fields, S.type); S.order = orderFor(S.type, S.fv); S.touched = new Map(); S.resolved = new Map();
  }
  const valuesForProposal = () => { const o = {}; for (const [n, f] of Object.entries(S.fv)) if (f.value !== undefined && f.value !== null && f.value !== '') o[n] = { value: f.value }; return o; };
  const selectedIds = () => new Set(S.proposal.items.filter((i) => (S.touched.has(i.id) ? S.touched.get(i.id) : i.defaultOn) && !i.same && !i.blocked && !i.checkOnly).map((i) => i.id));
  const cfCtx = () => ({ current: { label: 'On record' }, incoming: { label: S.file?.name || 'Document', date: new Date().toISOString().slice(0, 10) }, fields: S.fv });
  function repropose() {
    S.proposal = proposeChanges(S.type, valuesForProposal(), ctx.getData(), { filename: S.file.name });
    S.conflicts = conflictsFromProposal(S.proposal, cfCtx());
    const sel = selectedIds();
    root.querySelector('[data-di-proposal]').innerHTML = proposalHtml(S.proposal, sel, S.analysis.warnings, { resolved: S.resolved, ctx: cfCtx() });
    paintActions();
  }
  function paintActions() {
    const n = selectedIds().size, btn = root.querySelector('[data-di-apply]'); if (!btn) return;
    btn.textContent = n ? `Apply ${n} change${n === 1 ? '' : 's'} and file the document` : 'File the document';
  }
  function review() {
    const ocrPages = S.pages.filter((p) => p.source === 'ocr').length;
    root.innerHTML = `<section class="card"><div class="row between"><div><b>${esc(S.file.name)}</b> <span class="muted">${size(S.file.size)} · ${S.pages.length} page${S.pages.length === 1 ? '' : 's'}${ocrPages ? `, ${ocrPages} read by text recognition` : ''}</span></div></div>
      <label>Detected type <select data-di-type>${TYPE_IDS.map((t) => `<option value="${t}" ${t === S.type ? 'selected' : ''}>${esc(DOC_TYPES[t])}</option>`).join('')}</select></label>
      <p class="muted" data-di-conf>${typeNote()}</p></section>
      <section class="card"><h2>What was read</h2><p class="muted">Check each value against the text it came from. Values under ${Math.round(LOW_CONFIDENCE * 100)}% confidence are highlighted; fix anything that is wrong. Text recognition can misread digits.</p>${aiBar()}<div data-di-table>${fieldTable(S.fv, S.order, S.revealed)}</div>
      <details><summary>The full extracted text</summary><pre class="docimp-text" data-di-text>${esc(S.revealed.has('*') ? S.text : maskEinsInText(S.text))}</pre></details></section>
      <section class="card"><h2>What would change</h2><p class="muted">Nothing changes until you press the button below. Ledger entries are listed separately and ask for a second confirmation; stock and option grants in a consent become draft sets, not issued shares.</p><div data-di-proposal></div></section>
      <div class="row"><button type="button" class="btn primary" data-di-apply>Apply</button><button type="button" class="btn" data-ui="close">Cancel</button><button type="button" class="btn ghost" data-di-reveal="*">${S.revealed.has('*') ? 'Hide' : 'Reveal'} sensitive values</button></div><p class="error" data-di-err role="alert"></p>`;
    repropose();
  }
  const missingCount = () => S.order.filter((n) => !S.fv[n].found && !S.fv[n].edited).length;
  function aiBar() {
    if (!ctx.ai) return '';
    if (S.ai) return `<p class="muted" data-di-ai-done>Read with AI: ${S.ai.added ? `${S.ai.added} field${S.ai.added === 1 ? '' : 's'} added, tagged AI. Check each one against the document.` : 'no further fields were found.'}${S.ai.dropped ? ` ${S.ai.dropped} answer${S.ai.dropped === 1 ? ' was' : 's were'} left out because ${S.ai.dropped === 1 ? 'it' : 'they'} did not match the document's text.` : ''}</p>`;
    if (S.type !== 'unknown' && !missingCount()) return '';
    return `<div class="row docimp-ai"><button type="button" class="btn small" data-di-ai>${S.type === 'unknown' ? 'Read it with AI' : `Fill ${missingCount()} missing field${missingCount() === 1 ? '' : 's'} with AI`}</button> <span class="muted">Sends the document's text to the AI service this server uses. Tax ID and Social Security numbers are withheld, and the file itself is not sent.</span></div>`;
  }
  async function runAi() {
    if (S.busy || !ctx.ai || !S.text) return;
    S.busy = true; err('');
    const b = root.querySelector('[data-di-ai]'); if (b) { b.disabled = true; b.textContent = 'Reading with AI…'; }
    let r;
    try { r = await ctx.ai.extract(S.text, S.type); }
    catch (e) { S.busy = false; if (b) { b.disabled = false; b.textContent = 'Try AI again'; } return err(e?.message || 'The document could not be read with AI.'); }
    S.busy = false;
    if (S.type === 'unknown' && r.type && r.type !== 'unknown') { analyse(r.type); S.aiTyped = true; }
    let added = 0;
    for (const [n, f] of Object.entries(r.fields || {})) { const cur = S.fv[n]; if (cur && (cur.found || cur.edited)) continue; S.fv[n] = { ...f, found: true }; added++; }
    S.order = orderFor(S.type, S.fv);
    S.ai = { model: r.model || '', added, dropped: (r.dropped || []).length };
    review();
  }
  const typeNote = () => S.aiTyped ? 'The AI chose this type from the text. Check it, and pick another above if it is wrong.' : S.forced ? (S.type === 'unknown' ? 'No type chosen: the document is kept with its text and no fields.' : 'You chose this type.') : S.type === 'unknown' ? 'This document was not recognised. It will be kept with its text and no fields. Pick a type above if you know what it is.' : S.analysis.confidence >= 0.8 ? `Recognised with ${Math.round(S.analysis.confidence * 100)}% confidence${S.analysis.signals.length ? ' from: ' + S.analysis.signals.slice(0, 3).map((x) => '“' + x + '”').join(', ') : ''}.` : `Probably this type (${Math.round(S.analysis.confidence * 100)}% confidence). Check it before you apply anything.`;

  async function apply() {
    if (S.busy || !S.proposal) return;
    const sel = [...selectedIds()];
    const items = S.proposal.items.filter((i) => sel.includes(i.id));
    const ledger = items.filter((i) => i.ledger), conflicts = items.filter((i) => i.conflict);
    if (!(await confirmUnresolved(S.conflicts, S.resolved))) return;
    if (ledger.length) {
      const ok = await confirmDialog(`Add ${ledger.length} ledger entr${ledger.length === 1 ? 'y' : 'ies'}?`, { text: ledger.map((i) => i.label).join('; ') + '. These change the cap table now.' + (conflicts.length ? ` ${conflicts.length} selected change${conflicts.length === 1 ? ' conflicts' : 's conflict'} with what is on record and will replace it.` : ''), confirmLabel: 'Add to the ledger' });
      if (!ok) { rejected('Declined to apply ' + sel.length + ' change' + (sel.length === 1 ? '' : 's') + ' from ' + S.file.name); return; }
    } else if (conflicts.length) {
      const ok = await confirmDialog(`Replace ${conflicts.length} value${conflicts.length === 1 ? '' : 's'} on record?`, { text: conflicts.map((i) => i.label).join('; ') + '. The document disagrees with what is on record; the document wins if you continue.', confirmLabel: 'Replace' });
      if (!ok) { rejected('Declined to replace ' + conflicts.length + ' value' + (conflicts.length === 1 ? '' : 's') + ' on record from ' + S.file.name); return; }
    }
    S.busy = true; const btn = root.querySelector('[data-di-apply]'); if (btn) btn.disabled = true; err('');
    const id = newDocId();
    const fields = {}, snippets = {};
    for (const [n, f] of Object.entries(S.fv)) if (f.value !== undefined && f.value !== null && f.value !== '') { fields[n] = f.value; if (f.snippet && !f.edited) snippets[n] = f.snippet; }
    const record = { id, filename: S.file.name, mime: S.file.type || '', type: S.type, typeLabel: DOC_TYPES[S.type], uploadedAt: Date.now(), uploadedBy: ctx.user.email, sha256: await sha256Hex(S.bytes), text: S.analysis.text, fields, snippets, applied: [], status: 'filed', ...(S.ai ? { aiFields: Object.keys(S.fv).filter((n) => S.fv[n].source === 'ai' && !S.fv[n].edited && fields[n] !== undefined), aiModel: S.ai.model } : {}) };
    try {
      // 1. a dry run on a copy, so a change that cannot be applied stops here, before anything is saved
      if (sel.length || S.conflicts.length) applyChanges(JSON.parse(JSON.stringify(ctx.getData())), S.proposal, { selected: sel, confirmed: true, by: ctx.user.email, filename: S.file.name, docId: id, resolutions: resolutionList(S.conflicts, S.resolved) });
      // 2. the original and its record are stored first: if that fails, nothing is applied
      await ctx.store.put(record, S.bytes);
    } catch (e) { S.busy = false; if (btn) btn.disabled = false; return err(e?.message || 'The document could not be saved.'); }
    let result = { applied: [] };
    try {
      if (sel.length || S.conflicts.length) result = await ctx.applyToData((data) => applyChanges(data, S.proposal, { selected: sel, confirmed: true, by: ctx.user.email, filename: S.file.name, docId: id, resolutions: resolutionList(S.conflicts, S.resolved) }));
    } catch (e) { S.busy = false; if (btn) btn.disabled = false; toast('The document was filed, but the changes were not applied: ' + (e?.message || e), 'error'); return err('The document was filed, but the changes were not applied: ' + (e?.message || e)); }
    try { await ctx.store.updateRecord({ ...record, applied: result.applied, status: result.applied.length ? 'applied' : 'filed' }); } catch { toast('The changes were applied, but the list of what was applied could not be saved with the document.', 'error'); }
    S.done = true;
    closeOverlays();
    toast(result.applied.length ? `Filed ${S.file.name} and applied ${result.applied.length} change${result.applied.length === 1 ? '' : 's'}.` : `Filed ${S.file.name}.`);
    ctx.onDone?.();
  }

  layer.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.matches('[data-di-file]')) { const f = t.files[0]; t.value = ''; if (f) read(f); return; }
    if (t.matches('[data-di-type]')) { analyse(t.value); review(); return; }
    if (chooseConflict(t, S.resolved, (id, on) => S.touched.set(id, on))) { const back = refocus(t); repropose(); back(); return; }
    if (t.matches('[data-di-item]')) { S.touched.set(t.dataset.diItem, t.checked); paintActions(); return; }
  });
  layer.addEventListener('input', (ev) => {
    const t = ev.target; if (!t.matches('[data-di-field]')) return;
    const n = t.dataset.diField, f = S.fv[n]; f.value = parseTyped(n, t.value, t.checked); f.edited = true;
    const row = t.closest('tr'); row?.classList.remove('docimp-low'); const c = row?.children[2]; if (c) c.innerHTML = confTag(1, true);
    repropose();
  });
  layer.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.matches('[data-di-cancel]')) { ctl.abort(); return; }
    if (b.matches('[data-di-apply]')) { apply(); return; }
    if (b.matches('[data-di-ai]')) { runAi(); return; }
    if (b.dataset.diReveal) {
      const n = b.dataset.diReveal; if (S.revealed.has(n)) S.revealed.delete(n); else S.revealed.add(n);
      if (n === '*') review(); else { root.querySelector('[data-di-table]').innerHTML = fieldTable(S.fv, S.order, S.revealed); root.querySelector('[data-di-text]').textContent = S.revealed.has('*') ? S.text : maskEinsInText(S.text); }
    }
  });
  if (file) read(file);
  return layer;
}

// ---------------------------------------------------------------------------------------------- what a stored document holds
/**
 * The signature cell for a document signed with another service.
 * @param {{ service: string, signers: { name: string, on: string }[] }} s who signed, from signedElsewhere
 * @returns {string} markup
 */
export const signedElsewhereHtml = (s) => `<span class="tag signed">Signed on ${esc(s.service)}</span><br><span class="muted">${s.signers.map((x) => `${esc(x.name)}, ${esc(x.on)}`).join('<br>')}</span>`;
export async function openDocDetails(ctx, doc) {
  const layer = openDrawer({ title: doc.filename, wide: true, html: '<p class="muted" role="status">Loading…</p>' });
  const body = layer.querySelector('.overlay-body'); const revealed = new Set();
  let rec;
  try { rec = await ctx.store.get(doc.id); } catch (e) { body.innerHTML = `<p class="error" role="alert">${esc(e?.message || 'Could not open this document.')}</p>`; return layer; }
  const fv = {}; for (const [n, v] of Object.entries(rec.fields || {})) fv[n] = { value: v, snippet: (rec.snippets || {})[n] || '', confidence: 1, found: true, edited: !(rec.snippets || {})[n] };
  const order = Object.keys(fv), signed = signedElsewhere(rec);
  const paint = () => {
    body.innerHTML = `<p class="muted">${esc(rec.typeLabel || DOC_TYPES[rec.type] || 'Document')} · uploaded ${esc(when(rec.uploadedAt))} by ${esc(rec.uploadedBy || 'unknown')} · ${size(rec.size || 0)}</p>
      <p class="muted">SHA-256 <code>${esc(rec.sha256 || '')}</code></p>
      <div class="row"><button type="button" class="btn" data-dd-download>Download the original</button>${ctx.canWrite ? '<button type="button" class="btn danger ghost" data-dd-delete>Delete</button>' : ''}</div>
      ${signed ? `<section class="card"><h2>Signatures</h2><p>${signedElsewhereHtml(signed)}</p><p class="muted">Read from ${esc(signed.service)}'s report inside the file. Equity Ledger does not check the signatures themselves.</p></section>` : ''}
      <section class="card"><h2>What was applied</h2>${(rec.applied || []).length ? `<ul class="docimp-items">${rec.applied.map((a) => `<li><b>${esc(a.label)}</b>${a.detail ? ` <span class="muted">${esc(maskEinsInText(a.detail))}</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted">Nothing was applied: the document is filed with its fields and text only.</p>'}</section>
      <section class="card"><h2>Fields and where they were found</h2>${fieldTable(fv, order, revealed, true)}</section>
      <section class="card"><details><summary>The extracted text</summary><pre class="docimp-text">${esc(revealed.has('*') ? rec.text || '' : maskEinsInText(rec.text || ''))}</pre></details></section>`;
  };
  paint();
  body.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.diReveal) { const n = b.dataset.diReveal; if (revealed.has(n)) revealed.delete(n); else revealed.add(n); paint(); }
    else if (b.matches('[data-dd-download]')) { try { const f = await ctx.store.file(doc.id); saveBlob(f.blob, f.filename || rec.filename); } catch (e) { toast(e?.message || 'Download failed.', 'error'); } }
    else if (b.matches('[data-dd-delete]')) {
      if (!(await confirmDialog('Delete this document?', { text: 'The original file and its extracted text are deleted. Changes already applied to the company are not undone.', confirmLabel: 'Delete', danger: true }))) return;
      try { await ctx.store.remove(doc.id); closeOverlays(); toast('Document deleted.'); ctx.onDone?.(); } catch (e) { toast(e?.message || 'Could not delete.', 'error'); }
    }
  });
  return layer;
}
