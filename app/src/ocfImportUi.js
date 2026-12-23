// The "Import Open Cap Table (OCF)" drawer: pick files -> preview (what maps, the reconciliation, what is skipped)
// -> "Import as draft". The ledger's draft issuance sets only hold plain share issues and option grants, so an OCF
// import (transfers, exercises, SAFEs, cancellations...) cannot be a draft set. The safest path is instead to
// build the records as a brand new company, which can be reviewed and thrown away; adding to a company that
// already has ledger entries is refused unless the person picks "add to this company" and confirms.
import { openDrawer, closeOverlays, toast, confirmDialog } from './ui.js';
import { parseOCFInput, ocfToLedger, draftData, OCFImportError } from './ocfImport.js';
import { resolvePending, companyFromDraft, StagedImportError } from './pendingImport.js';


const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (x) => Number(x).toLocaleString('en-US', { maximumFractionDigits: 2 });
const TYPE_LABEL = { STAKEHOLDER: 'Stakeholders', STOCK_CLASS: 'Stock classes', STOCK_PLAN: 'Stock plans', VESTING_TERMS: 'Vesting terms', VALUATION: 'Valuations', TX_STOCK_ISSUANCE: 'Stock issuances', TX_EQUITY_COMPENSATION_ISSUANCE: 'Option and award grants', TX_PLAN_SECURITY_ISSUANCE: 'Plan security grants', TX_WARRANT_ISSUANCE: 'Warrants', TX_CONVERTIBLE_ISSUANCE: 'SAFEs and notes', TX_EQUITY_COMPENSATION_EXERCISE: 'Option exercises', TX_PLAN_SECURITY_EXERCISE: 'Plan security exercises', TX_WARRANT_EXERCISE: 'Warrant exercises', TX_STOCK_TRANSFER: 'Share transfers', TX_STOCK_CANCELLATION: 'Share cancellations', TX_EQUITY_COMPENSATION_CANCELLATION: 'Option cancellations', TX_PLAN_SECURITY_CANCELLATION: 'Plan security cancellations', TX_WARRANT_CANCELLATION: 'Warrant cancellations', TX_STOCK_REPURCHASE: 'Repurchases', TX_CONVERTIBLE_CONVERSION: 'SAFE and note conversions', TX_STOCK_PLAN_POOL_ADJUSTMENT: 'Plan reserve changes', TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT: 'Authorized share changes', TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT: 'Conversion ratio changes', TX_VESTING_START: 'Vesting starts' };
const label = (t) => TYPE_LABEL[t] || t;

const pendingIntro = (p) => `<p class="notice" role="status">Staged by <b>${esc(p.by)}</b> through the connection <b>${esc(p.via)}</b> on ${esc(new Date(p.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}. Nothing has been changed yet: review it, then import it or discard it.</p>
  <div class="row"><button type="button" class="btn ghost" data-ocf-discard>Discard this import</button></div>
  <p class="error" data-ocf-err role="alert"></p><div data-ocf-out></div>`;
const introHtml =() => `<p class="muted">Choose an Open Cap Table Format export: a <b>.ocf.zip</b> file, or the loose <b>.json</b> files (select them together, including the manifest). Nothing is saved until you press <b>Import as draft</b>.</p>
  <div class="row"><label class="btn primary">Choose files<input type="file" multiple accept=".json,.zip,application/json,application/zip" data-ocf-files hidden></label><span class="muted" data-ocf-picked></span></div>
  <p class="error" data-ocf-err role="alert"></p><div data-ocf-out></div>`;

function previewHtml(res, ctx, files) {
  const { draft, report } = res, rec = report.reconciliation;
  const mappedRows = Object.entries(report.mappedByType).map(([t, c]) => `<tr><td>${esc(label(t))}</td><td class="r">${c}</td></tr>`).join('');
  const recRows = rec.rows.map(r => `<tr class="${r.ok ? '' : 'mismatch'}"><td>${esc(r.label)}</td><td class="r">${r.kind === 'safe' ? '$' : ''}${n(r.expected)}</td><td class="r">${r.kind === 'safe' ? '$' : ''}${n(r.derived)}</td><td class="r">${r.ok ? '<span class="tag ok">matches</span>' : `<span class="tag warn">${r.diff > 0 ? '+' : ''}${n(r.diff)}</span>`}</td></tr>`).join('');
  const hasCommon = draft.classes.some(c => c.kind === 'common');
  const existing = ctx.data, hasEntries = !!(existing && (existing.ledger || []).length);
  const issuer = draft.company.name;
  const merge0 = ctx.pending?.target === "this_company" && !!ctx.data; // an assistant that staged records for this company suggests adding them here
  // Records added to this company's ledger can rely on its existing common class.
  const commonAvailable = hasCommon || (merge0 && (existing.classes || []).some(c => c.kind === 'common'));
  const blocked = !draft.entries.length && !draft.stakeholders.length ? 'There is nothing in these files that can be imported.' : !commonAvailable ?'These files have no common stock class, which the ledger needs. Nothing can be imported.' : '';
  return `<section class="card"><h2>Preview <span class="tag">${esc(issuer)}</span></h2>
    <p class="muted">${files.map(esc).join(', ')} · OCF as of ${esc(report.asOf || 'no date')}</p>
    <div class="kpis tight"><div class="kpi"><span>Stakeholders</span><b>${draft.stakeholders.length}</b></div><div class="kpi"><span>Share classes</span><b>${draft.classes.length}</b></div><div class="kpi"><span>Plans</span><b>${draft.plans.length}</b></div><div class="kpi"><span>Ledger entries</span><b>${draft.entries.length}</b></div><div class="kpi"><span>Skipped</span><b>${report.skipped.length}</b></div><div class="kpi"><span>Mismatches</span><b>${rec.mismatches}</b></div></div></section>
  <section class="card scroll"><h2>What was found</h2><table><thead><tr><th>OCF object</th><th class="r">Mapped</th></tr></thead><tbody>${mappedRows || '<tr><td colspan="2" class="muted">Nothing mapped.</td></tr>'}</tbody></table></section>
  <section class="card scroll"><h2>Stakeholders</h2>${draft.stakeholders.length ? `<table><thead><tr><th>Name</th><th>Type</th><th>Relationship</th></tr></thead><tbody>${draft.stakeholders.map(s => `<tr><td>${esc(s.name)}</td><td>${s.type === 'entity' ? 'Entity' : 'Person'}</td><td>${esc(s.relationship || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">None.</p>'}</section>
  <section class="card scroll"><h2>Reconciliation ${rec.ok ? '<span class="tag ok">all match</span>' : `<span class="tag warn">${rec.mismatches} to review</span>`}</h2>
    <p class="muted">The cap table the ledger derives from the converted records, set against the totals worked out from the OCF file itself (as of ${esc(rec.asOf || 'the latest date')}). A difference usually means a transaction was skipped below.</p>
    ${rec.mismatchedHolders.length ? `<p class="notice" role="status">Differences for: ${rec.mismatchedHolders.map(h => esc(h.name)).join(', ')}.</p>` : ''}
    <table><thead><tr><th>Holder and class</th><th class="r">OCF says</th><th class="r">Ledger derives</th><th class="r">Difference</th></tr></thead><tbody>${recRows}</tbody></table></section>
  <section class="card scroll"><h2>Skipped <span class="tag">${report.skipped.length}</span></h2>${report.skipped.length ? `<p class="muted">These had no clean mapping, so they were left out rather than guessed.</p><table><thead><tr><th>Object</th><th>Id</th><th>Reason</th></tr></thead><tbody>${report.skipped.map(s => `<tr><td>${esc(label(s.object_type))}</td><td>${esc(s.id ?? '')}</td><td style="white-space:normal">${esc(s.reason)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing was skipped.</p>'}</section>
  ${report.warnings.length ? `<section class="card"><h2>Warnings</h2><ul class="issues">${report.warnings.map(w => `<li class="warning"><b>note</b> ${esc(w)}</li>`).join('')}</ul></section>` : ''}
  ${blocked ? `<p class="error" role="alert">${esc(blocked)}</p>` : `<section class="card stack"><h2>Where should it go?</h2>
    <label class="check"><input type="radio" name="ocf-dest" value="new" ${merge0 ? "" : "checked"}> ${ctx.serverMode ? 'A new company (recommended)' : 'A separate company file, saved to your computer (recommended)'}</label>
    <label data-ocf-name-row ${merge0 ? "hidden" : ""}>${ctx.serverMode ? 'Company name' : 'File name'}<input data-ocf-name value="${esc(issuer)}${ctx.serverMode ? ' (OCF import)' : ''}" maxlength="120"></label>
    ${existing ? `<label class="check"><input type="radio" name="ocf-dest" value="merge" ${merge0 ? "checked" : ""}> Add to this company (${esc(existing.company?.name || 'current company')})</label>
    <div data-ocf-merge ${merge0 ? "" : "hidden"}><p class="notice">${hasEntries ? `This company already has <b>${existing.ledger.length}</b> ledger entries. The import would add <b>${draft.entries.length}</b> more, plus ${draft.stakeholders.length} stakeholders and ${draft.classes.length} share classes as new records (they are never matched to the ones you have, so you may need to merge duplicates afterwards).` : 'This company has no ledger entries yet. Stakeholders and share classes are added as new records next to the ones already here.'}</p>
      ${hasEntries ? '<label class="check"><input type="checkbox" data-ocf-ack> I understand and want to add these records to this company</label>' : ''}</div>` : ''}
    <div class="row"><button type="button" class="btn primary" data-ocf-go>Import as draft</button><button type="button" class="btn" data-ui="close">Cancel</button></div>
    <p class="muted">${ctx.serverMode ? 'A new company is created from the records and opened, so you can review it and delete it if it is wrong.' : 'A company file is downloaded; nothing in your current company changes. Open it later with Import JSON.'}</p></section>`}`;
}

// ctx: { data, canWrite, serverMode, user, newCompany(name, companyData) -> Promise, merge(draft, meta) -> Promise<boolean saved>, download(name, text) }
// pending (optional): an import an AI assistant staged: { id, kind, target, payload, via, by, createdAt, accept(), discard() }. The drawer then
// opens on its preview instead of a file picker and applies it exactly like a file import; accept() runs only after it was applied.
export function openOcfImport(ctx, pending = null) {
  ctx = pending ? { ...ctx, pending } : ctx;
  if (!ctx.canWrite) { toast('You have view-only access to this company, so you cannot import.', 'error'); return null; }
  const layer = openDrawer({ title: pending ? 'Review pending import' : 'Import Open Cap Table (OCF)', wide: true, sticky: true, html: pending ? pendingIntro(pending) : introHtml() });
  const body = layer.querySelector('.overlay-body');
  let parsed = null, names = [];
  const err = (m) => { body.querySelector('[data-ocf-err]').textContent = m || ''; };
  if (pending) {
    try {
      const res = resolvePending(pending.payload, pending.target === 'this_company' ? ctx.data : null); names = res.names;
      body._res = res; body.querySelector('[data-ocf-out]').innerHTML = previewHtml(res, ctx, names);
    } catch (e) { err(e instanceof StagedImportError || e instanceof OCFImportError ? e.message : 'This pending import could not be read: ' + (e && e.message || e)); }
  }
  body.addEventListener('change', async (ev) => {
    if (ev.target.matches('[data-ocf-files]')) {
      const files = [...ev.target.files]; if (!files.length) return;
      err(''); body.querySelector('[data-ocf-out]').innerHTML = '<p class="muted" role="status">Reading…</p>';
      try {
        parsed = await parseOCFInput(files); names = files.map(f => f.name);
        const res = ocfToLedger(parsed);
        body.querySelector('[data-ocf-out]').innerHTML = previewHtml(res, ctx, names);
        body.querySelector('[data-ocf-picked]').textContent = names.join(', ');
        body._res = res;
      } catch (e) {
        parsed = null; body._res = null; body.querySelector('[data-ocf-out]').innerHTML = '';
        err(e instanceof OCFImportError ? e.message : 'These files could not be read: ' + (e && e.message || e));
      }
    }
    if (ev.target.matches('[name="ocf-dest"]')) {
      const merge = ev.target.value === 'merge';
      body.querySelector('[data-ocf-merge]')?.toggleAttribute('hidden', !merge);
      body.querySelector('[data-ocf-name-row]')?.toggleAttribute('hidden', merge);
    }
  });
  body.addEventListener('click', async (ev) => {
    const dis = ev.target.closest('[data-ocf-discard]');
    if (dis && pending) {
      if (await confirmDialog('Discard this pending import?', { text: 'It is deleted and nothing is added to any company.', confirmLabel: 'Discard', danger: true })) { try { await pending.discard(); ctx.reject?.({ source: 'ocf', summary: `Discarded a pending import staged by ${pending.by || 'an assistant'}` }); closeOverlays(); toast('Pending import discarded.'); } catch (e) { err(e.message); } }
      return;
    }
    const go = ev.target.closest('[data-ocf-go]'); if (!go) return;
    const res = body._res; if (!res) return;
    const dest = body.querySelector('[name="ocf-dest"]:checked')?.value || 'new';
    const hasEntries = !!(ctx.data && (ctx.data.ledger || []).length);
    try {
      if (dest === 'merge') {
        if (hasEntries && !body.querySelector('[data-ocf-ack]')?.checked) return err('Tick the box to confirm you want to add these records to this company.');
        const ok = await confirmDialog(`Add ${res.draft.entries.length} entries to ${ctx.data.company?.name || 'this company'}?`, { text: res.report.reconciliation.ok ? 'The records are added to the ledger now.' : `${res.report.reconciliation.mismatches} reconciliation differences were found; review the skipped list first.`, confirmLabel: 'Add to this company' });
        if (!ok) return;
        const merged = pending ? resolvePending(pending.payload, ctx.data) : ocfToLedger(parsed, { existing: ctx.data });
        const saved = await ctx.merge(merged.draft, { files: names, report: merged.report, format: pending ? 'assistant' : 'ocf' });
        if (saved === false) {
          closeOverlays();
          return toast(`Added here, but not saved yet.${pending ? ' The import is still pending; reload to see what is stored.' : ''}`, 'error');
        }
        if (pending) await pending.accept();
        closeOverlays(); toast(`Added ${merged.draft.entries.length} ledger entries${pending ? '' : ' from the OCF file'}.`);
        return;
      }
      const name = (body.querySelector('[data-ocf-name]')?.value || '').trim() || res.draft.company.name;
      const co = companyFromDraft(res.draft, ctx.serverMode ? name : res.draft.company.name, { by: ctx.user?.email || '', files: names, report: res.report, format: pending ? 'assistant' : 'ocf' });
      if (ctx.serverMode) { go.disabled = true; await ctx.newCompany(name, co); if (pending) await pending.accept(); closeOverlays(); toast(`Created "${name}"${pending ? '' : ' from the OCF file'}. Review it, then delete it if it is wrong.`); }
      else { ctx.download((name.replace(/[^\w-]+/g, '-').toLowerCase() || 'company') + '.json', JSON.stringify(co, null, 2)); closeOverlays(); toast('Saved as a company file. Your current company is unchanged.'); }
    } catch (e) { go.disabled = false; err(e && e.message ? e.message : String(e)); }
  });
  return layer;
}
export { draftData, companyFromDraft };
