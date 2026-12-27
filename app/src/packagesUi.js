// The Packages page: choose documents from every source, build a zip for someone (an attorney, an investor, an
// auditor), keep a record of what went to whom, and in server mode make a share link. Logic is in packages.js and
// packageSources.js; this file is the page and its handlers. The page keeps its working state here; company data is only
// touched when a package is saved, downloaded or shared. Only owners and admins can prepare packages.
import { DATA_ROOM_PRESET } from './model.js';
import * as P from './packages.js';
import { buildCatalog, resolveItems } from './packageSources.js';
import { ICON } from './ui.js';
import { sayWhenSaved } from './saveOutcome.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = (v) => (v ? esc(String(v).slice(0, 10)) : '');
const sz = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : Number(b) + ' bytes';

const blankForm = (preset = 'blank') => ({ name: '', recipientName: '', recipientEmail: '', recipientNote: '', purpose: P.presetById(preset)?.purpose || '', includeEin: false, preset });
const pk = { arrival: null, form: blankForm(), sel: new Set(), editing: null, filters: {}, shares: {}, sharesFor: null, key: '' };
export function resetPackagesUi() { pk.arrival = null; pk.form = blankForm(); pk.sel = new Set(); pk.editing = null; pk.filters = {}; pk.shares = {}; pk.sharesFor = null; }

const actorOf = (ctx) => ({ role: ctx.role, email: ctx.user.email });
const canManage = (ctx) => P.canManagePackages(ctx.role);

// Reads the details form from the page into pk.form (the page redraws on filter changes, so values are kept here).
function readForm(ctx) {
  const f = ctx.root.querySelector('form[data-form="pkg"]'); if (!f) return pk.form;
  const d = new FormData(f);
  pk.form = { ...pk.form, name: String(d.get('name') ?? ''), recipientName: String(d.get('recipientName') ?? ''), recipientEmail: String(d.get('recipientEmail') ?? ''), recipientNote: String(d.get('recipientNote') ?? ''), purpose: String(d.get('purpose') ?? ''), includeEin: d.has('includeEin') };
  return pk.form;
}
function loadRecord(p) {
  pk.editing = p.id; pk.sel = new Set((p.items || []).map(i => i.ref));
  pk.form = { name: p.name, recipientName: p.recipient?.name || '', recipientEmail: p.recipient?.email || '', recipientNote: p.recipient?.note || '', purpose: p.purpose || '', includeEin: !!p.includeEin, preset: p.preset || 'blank' };
}

// ------------------------------------------------------------------------------------------------ page
export function packagesPage(ctx, arrivalPreset = '') {
  const can = canManage(ctx);
  if (pk.arrival !== arrivalPreset) { // arriving from the Data room link starts a new package from that preset
    pk.arrival = arrivalPreset; pk.editing = null; pk.filters = {};
    pk.form = blankForm(arrivalPreset || 'blank'); pk.sel = new Set(); pk.presetPending = arrivalPreset || '';
  }
  ctx.ensureUploads?.();
  const { entries, rounds } = buildCatalog(ctx.catalogCtx(true));
  if (pk.presetPending) { const pr = P.presetById(pk.presetPending); if (pr) { pk.sel = new Set(pr.pick(entries)); if (!pk.form.name) pk.form.name = pr.name; } pk.presetPending = ''; }
  const shown = P.filterEntries(entries, pk.filters);
  const f = pk.filters, form = pk.form;
  const holders = [...ctx.data.stakeholders].sort((a, b) => a.name.localeCompare(b.name));
  const groups = [...new Set(shown.map(e => e.group))];
  const history = P.disclosureHistory(ctx.data);
  const editingRec = pk.editing && (ctx.data.packages || []).find(p => p.id === pk.editing);
  const einSelected = entries.filter(e => pk.sel.has(e.ref) && e.sensitive === 'ein');
  const loadingUploads = ctx.uploadsLoading?.();

  const builder = !can ? `<section class="card"><h2>Prepare a package</h2><p class="muted">Only an owner or admin can prepare, download or share packages. You can read the disclosure history below.</p></section>` : `
  <section class="card"><h2>${editingRec ? 'Edit package' : 'New package'}</h2>
    <p class="muted">${editingRec ? 'Change the details or the documents, then save or download again.' : 'Start from a preset or choose documents yourself, then download one zip with an index, a manifest of SHA-256 hashes and the files.'}</p>
    <div class="row">${P.PRESETS.map(p => `<button type="button" class="btn small${form.preset === p.id ? ' primary' : ''}" data-act="pkg-preset" data-id="${esc(p.id)}" title="${esc(p.blurb)}">${esc(p.name)}</button>`).join('')}</div>
    <form class="stack" data-form="pkg">
      <div class="grid-form">
        <label>Name<input name="name" required maxlength="120" value="${esc(form.name)}" placeholder="e.g. Series A diligence"></label>
        <label>Prepared for<input name="recipientName" maxlength="120" value="${esc(form.recipientName)}" placeholder="Name or firm"></label>
        <label>Their email <span class="muted">(optional)</span><input name="recipientEmail" type="email" maxlength="200" value="${esc(form.recipientEmail)}"></label>
        <label>Purpose<input name="purpose" maxlength="300" value="${esc(form.purpose)}" placeholder="e.g. Attorney review"></label>
      </div>
      <label>Note <span class="muted">(shown on the index; optional)</span><textarea name="recipientNote" rows="2" maxlength="1000">${esc(form.recipientNote)}</textarea></label>
      <label class="check"><input type="checkbox" name="includeEin" ${form.includeEin ? 'checked' : ''}> Include the company tax ID (EIN) <span class="muted">(left out unless ticked: it is removed from generated documents and the IRS EIN letters are not added; originals are never edited)</span></label>
    </form></section>`;

  const catalog = !can ? '' : `<section class="card scroll"><h2>Choose documents <span class="tag" data-pkgcount>${pk.sel.size} chosen</span></h2>
    <form class="grid-form" data-form="pkg-filter">
      <label>Stakeholder<select name="holderId"><option value="">Anyone</option>${holders.map(h => `<option value="${esc(h.id)}" ${f.holderId === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select></label>
      <label>Round or financing<select name="roundKey"><option value="">Any</option>${rounds.map(r => `<option value="${esc(r.key)}" ${f.roundKey === r.key ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></label>
      <label>Source<select name="source"><option value="">All</option>${Object.entries(P.SOURCES).map(([k, l]) => `<option value="${k}" ${f.source === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Search<input name="q" value="${esc(f.q || '')}" placeholder="Title contains"></label>
      <label class="check"><input type="checkbox" name="formation" ${f.formation ? 'checked' : ''}> Corporate formation</label>
      <label class="check"><input type="checkbox" name="signed" ${f.signed ? 'checked' : ''}> All signed documents</label>
    </form>
    <div class="row"><button type="button" class="btn small" data-act="pkg-select-shown">Choose all ${shown.length} shown</button><button type="button" class="btn small" data-act="pkg-clear">Clear choices</button>
      ${Object.keys(f).some(k => f[k]) ? '<button type="button" class="btn small" data-act="pkg-filter-clear">Clear filters</button>' : ''}</div>
    ${loadingUploads ? '<p class="muted">Loading uploaded documents…</p>' : ''}
    ${shown.length ? `<table><thead><tr><th><span class="sr">Include</span></th><th>Document</th><th>Source</th><th>Date</th></tr></thead><tbody>
      ${groups.map(g => `<tr><th colspan="4">${esc(g)}</th></tr>${shown.filter(e => e.group === g).map(e => `<tr><td><input type="checkbox" data-pkgsel="${esc(e.ref)}" aria-label="Include ${esc(e.title)}" ${pk.sel.has(e.ref) ? 'checked' : ''}></td><td>${esc(e.title)}${e.sensitive === 'ein' ? ' <span class="tag" title="Left out unless the EIN box is ticked">EIN</span>' : ''}</td><td>${esc(P.SOURCES[e.source])}</td><td>${esc(e.date)}</td></tr>`).join('')}`).join('')}</tbody></table>`
      : '<p class="muted">Nothing matches these filters.</p>'}
    ${einSelected.length && !form.includeEin ? `<p class="notice" data-pkgein>${einSelected.length} chosen document${einSelected.length === 1 ? ' is' : 's are'} about the EIN and will be left out unless you tick the EIN box above.</p>` : ''}
    <div class="row"><button type="button" class="btn primary" data-act="pkg-download">Download zip</button><button type="button" class="btn" data-act="pkg-save">Save without downloading</button>${editingRec ? '<button type="button" class="btn" data-act="pkg-cancel">Cancel editing</button>' : ''}</div>
    <p class="muted">Uploaded originals and signed PDFs go in exactly as filed. Generated documents are HTML pages you can print or save as PDF; they are drafts made from your records today.</p>
  </section>`;

  const menu = (p) => `<details class="pop row-menu"><summary class="btn ghost small" aria-label="More actions for ${esc(p.name)}" title="More actions">${ICON.more}</summary><div class="pop-body" role="menu">
    <button type="button" class="menu-item" role="menuitem" data-act="pkg-open" data-id="${esc(p.id)}">Details and hashes</button>
    ${can ? `<button type="button" class="menu-item" role="menuitem" data-act="pkg-redownload" data-id="${esc(p.id)}">Download again</button>
    <button type="button" class="menu-item" role="menuitem" data-act="pkg-edit" data-id="${esc(p.id)}">Edit</button>
    <button type="button" class="menu-item" role="menuitem" data-act="pkg-page" data-id="${esc(p.id)}">Open as one printable page</button>
    ${ctx.serverMode ? `<button type="button" class="menu-item" role="menuitem" data-act="pkg-share" data-id="${esc(p.id)}">Create a share link…</button>` : ''}
    <div class="menu-sep"></div><button type="button" class="menu-item" role="menuitem" data-act="pkg-del" data-id="${esc(p.id)}">Delete</button>` : ''}</div></details>`;
  const hist = `<section class="card scroll"><h2>Disclosure history</h2>
    <p class="muted">Every package prepared for someone: what went in, who it was for, and each time it was downloaded or shared. Deleting a package removes this record, so keep it unless you must not.</p>
    ${history.length ? `<table><thead><tr><th>Package</th><th>Prepared for</th><th>Purpose</th><th>Created</th><th class="r">Documents</th><th class="r">Downloads</th>${ctx.serverMode ? '<th>Share links</th>' : ''}<th><span class="sr">Actions</span></th></tr></thead><tbody>
      ${history.map(h => `<tr><td>${esc(h.name)}${h.preset === DATA_ROOM_PRESET ? ' <span class="tag">Investor data room</span>' : ''}${h.built ? '' : ' <span class="tag">Not built yet</span>'}</td><td>${esc(h.recipient.name || '')}${h.recipient.email ? `<br><small class="muted">${esc(h.recipient.email)}</small>` : ''}</td><td>${esc(h.purpose)}</td><td>${esc(day(h.createdAt))}<br><small class="muted">${esc(h.createdBy)}</small></td><td class="r">${esc(h.items)}</td><td class="r">${esc(h.downloads)}${h.lastDownload ? `<br><small class="muted">${esc(day(h.lastDownload))}</small>` : ''}</td>${ctx.serverMode ? `<td>${h.shares.length ? h.shares.map(s => `<span class="tag ${s.status === 'active' ? 'active' : s.status === 'revoked' ? 'declined' : 'expired'}">${esc(s.status)}</span>`).join(' ') : '<span class="muted">None</span>'}</td>` : ''}<td>${menu(h)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty"><h2>No packages yet</h2><p>When you prepare a package for an attorney, investor or auditor it is listed here with its documents and their hashes.</p></div>'}</section>`;
  return `<div class="head"><h1>${arrivalPreset === DATA_ROOM_PRESET ? 'Investor data room' : 'Packages'}</h1>${ctx.asOfBar ? ctx.asOfBar() : ''}</div>
  <p class="muted">${arrivalPreset === DATA_ROOM_PRESET ? 'The data room is now a preset of Packages: it starts from what investors usually ask for, and each one you build is kept in the disclosure history. Your earlier data rooms are listed below.' : 'Send a set of company documents to someone as one zip: generated documents, uploaded originals, signed documents, reports, the OCF export and valuation reports.'}</p>
  ${builder}${catalog}${hist}`;
}

// ------------------------------------------------------------------------------------------------ build
async function buildFor(ctx, p) {
  const { entries } = buildCatalog(ctx.catalogCtx(!!p.includeEin));
  const { found, missing } = resolveItems(p, entries);
  if (!found.length) throw new P.PackageError('None of the documents in this package exist any more.');
  const built = await P.buildPackage({ pkg: p, entries: found, company: ctx.data.company, preparedBy: ctx.user.email, now: Date.now(), includeEin: !!p.includeEin });
  return { built, missing };
}
function notes(built, missing) {
  const left = built.excluded.length + missing.length;
  return left ? ` ${left} left out (${[...built.excluded.map(x => x.title), ...missing.map(m => m.title || m.ref)].slice(0, 3).join(', ')}${left > 3 ? ', …' : ''}); see the index.` : '';
}
// Saves the details form and chosen documents as a package record (new or edited).
function saveFromForm(ctx) {
  const f = readForm(ctx);
  const refs = [...pk.sel];
  if (!refs.length) throw new P.PackageError('Choose at least one document.');
  const input = { name: f.name, recipientName: f.recipientName, recipientEmail: f.recipientEmail, recipientNote: f.recipientNote, purpose: f.purpose, includeEin: f.includeEin, refs, preset: f.preset };
  const rec = pk.editing && (ctx.data.packages || []).find(p => p.id === pk.editing);
  if (rec) { P.updatePackage(ctx.data, rec.id, input, actorOf(ctx)); rec.preset = f.preset; return rec; }
  return P.createPackage(ctx.data, input, actorOf(ctx));
}
async function download(ctx, p, el) {
  if (el) el.disabled = true;
  try {
    const { built, missing } = await buildFor(ctx, p);
    P.recordBuild(ctx.data, p.id, built, actorOf(ctx));
    ctx.save();
    ctx.downloadBytes(built.fileName, built.zip, 'application/zip');
    const n = notes(built, missing); if (n) ctx.toast(n.trim(), 'info');
    pk.editing = null; pk.form = blankForm(); pk.sel = new Set(); ctx.render();
  } catch (e) { ctx.toast(e?.message || 'Could not build the package.', 'error'); if (el) el.disabled = false; }
}

// ------------------------------------------------------------------------------------------------ details drawer
function detailsHtml(ctx, p, shares) {
  const rec = p.recipient || {};
  return `<table class="kv"><tr><th>Prepared for</th><td>${esc(rec.name || '—')}${rec.email ? ` &lt;${esc(rec.email)}&gt;` : ''}</td></tr><tr><th>Purpose</th><td>${esc(p.purpose || '—')}</td></tr>
    <tr><th>Created</th><td>${esc(day(p.createdAt))} by ${esc(p.createdBy || '—')}</td></tr><tr><th>EIN</th><td>${p.includeEin ? 'Included' : 'Left out'}</td></tr>${rec.note ? `<tr><th>Note</th><td>${esc(rec.note)}</td></tr>` : ''}${p.zipSha256 ? `<tr><th>Last zip SHA-256</th><td><code class="break">${esc(p.zipSha256)}</code></td></tr>` : ''}</table>
    <h3>Documents</h3>${(p.items || []).length ? `<table><thead><tr><th>File</th><th class="r">Size</th><th>SHA-256</th></tr></thead><tbody>${p.items.map(i => `<tr><td>${esc(i.file || i.title || i.ref)}</td><td class="r">${i.size != null ? esc(sz(i.size)) : '—'}</td><td>${i.sha256 ? `<code class="break">${esc(i.sha256)}</code>` : '<span class="muted">Not built yet</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No documents.</p>'}
    ${(p.excluded || []).length ? `<h3>Left out of the last build</h3><ul class="issues">${p.excluded.map(x => `<li>${esc(x.title)}: ${esc(x.reason)}</li>`).join('')}</ul>` : ''}
    <h3>Log</h3>${(p.log || []).length ? `<table><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead><tbody>${[...p.log].reverse().map(l => `<tr><td>${esc(l.at.replace('T', ' ').slice(0, 16))}</td><td>${esc(l.by)}</td><td>${l.action === 'download' ? `Downloaded (${esc(l.files)} files)` : l.action === 'share' ? `Share link created${l.recipient ? ' for ' + esc(l.recipient) : ''}, expires ${esc(day(l.expiresAt))}` : l.action === 'share_revoked' ? 'Share link revoked' : esc(l.action)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Not downloaded or shared yet.</p>'}
    ${ctx.serverMode && canManage(ctx) ? `<h3>Share links</h3>${shares === undefined ? '<p class="muted">Loading…</p>' : shares.error ? `<p class="error">${esc(shares.error)}</p>` : shares.length ? `<table><thead><tr><th>For</th><th>Expires</th><th>Status</th><th class="r">Views</th><th class="r">Downloads</th><th></th></tr></thead><tbody>${shares.map(s => `<tr><td>${esc(s.recipientName || '—')}</td><td>${esc(day(new Date(s.expiresAt).toISOString()))}</td><td><span class="tag ${s.status === 'active' ? 'active' : s.status === 'revoked' ? 'declined' : 'expired'}">${esc(s.status)}</span></td><td class="r">${esc(s.views)}</td><td class="r">${esc(s.downloads)}</td><td>${s.status === 'active' || s.status === 'pending' ? `<button type="button" class="btn small danger" data-act="pkg-revoke" data-id="${esc(p.id)}" data-share="${esc(s.id)}">Revoke</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No share links.</p>'}` : ''}`;
}
async function openDetails(ctx, p) {
  const show = (shares) => { const d = ctx.openDrawer({ title: p.name, html: detailsHtml(ctx, p, shares), wide: true }); return d; };
  show(ctx.serverMode && canManage(ctx) ? undefined : []);
  if (ctx.serverMode && canManage(ctx)) {
    let shares; try { shares = (await ctx.api.list(p.id)).shares; } catch (e) { shares = { error: e.message }; }
    pk.shares[p.id] = shares; show(shares);
  }
}

// ------------------------------------------------------------------------------------------------ share dialog
function shareDialog(ctx, p) {
  ctx.openModal({ title: 'Create a share link', html: `<form class="stack" data-form="pkg-share" data-id="${esc(p.id)}">
    <p class="muted">The package is built now and stored encrypted on this server. Anyone who has the link can view and download it until it expires or you revoke it. Each view and download is logged. The link is shown once.</p>
    <p class="notice">This server is normally reachable only on your private network, so the link works only for people on it unless the operator publishes <code>/p/</code> (see PACKAGES.md).</p>
    <label>For<input name="recipientName" required maxlength="120" value="${esc(p.recipient?.name || '')}" placeholder="Name or firm"></label>
    <label>Their email <span class="muted">(optional, for your records)</span><input name="recipientEmail" type="email" maxlength="200" value="${esc(p.recipient?.email || '')}"></label>
    <label>Expires after (days)<input name="days" type="number" min="1" max="90" value="14" required></label>
    <div class="overlay-foot"><button type="button" class="btn" data-ui="close">Cancel</button><button class="btn primary">Create link</button></div></form>` });
}
async function makeShare(ctx, p, d, f, err) {
  const btn = f.querySelector('button:not([type])'); if (btn) btn.disabled = true;
  let share;
  try {
    const { built } = await buildFor(ctx, p);
    const days = Math.floor(+d.days);
    const meta = { packageName: p.name, companyName: ctx.data.company.name, note: p.recipient?.note || '', preparedAt: built.manifest.preparedAt, zipName: built.fileName, files: built.manifest.files.map(x => ({ name: x.path, size: x.size, sha256: x.sha256 })) };
    const r = await ctx.api.create({ packageId: p.id, recipientName: d.recipientName, recipientEmail: d.recipientEmail || '', days, meta });
    share = r;
    try { await ctx.api.file(r.share.id, built.zip); } catch (e) { await ctx.api.revoke(r.share.id).catch(() => {}); throw e; }
    P.recordBuild(ctx.data, p.id, built, actorOf(ctx), { action: 'share' });
    const entry = p.log[p.log.length - 1];
    Object.assign(entry, { shareId: r.share.id, recipient: d.recipientName, expiresAt: new Date(r.share.expiresAt).toISOString() });
    (p.shares || (p.shares = [])).push({ id: r.share.id, recipientName: d.recipientName, recipientEmail: d.recipientEmail || '', createdAt: new Date(r.share.createdAt).toISOString(), expiresAt: new Date(r.share.expiresAt).toISOString(), zipSha256: built.zipSha256 });
    ctx.save();
    ctx.closeOverlays();
    ctx.openModal({ title: 'Share link ready', html: `<p>Copy this link now. It is not shown again, and only a hash of it is kept on the server.</p>
      <p><input readonly value="${esc(r.url)}" aria-label="Share link" data-pkglink style="width:100%"></p>
      <p class="muted">Expires ${esc(day(new Date(r.share.expiresAt).toISOString()))}. You can revoke it from the package details.</p>
      <div class="overlay-foot"><button type="button" class="btn" data-act="pkg-copy" data-link="${esc(r.url)}">Copy link</button><button type="button" class="btn primary" data-ui="close">Done</button></div>` });
    ctx.render();
  } catch (e) { err(e?.message || 'Could not create the link.'); if (btn) btn.disabled = false; share = null; }
}

// ------------------------------------------------------------------------------------------------ events
const NEEDS_MANAGER = new Set(['pkg-preset', 'pkg-select-shown', 'pkg-clear', 'pkg-save', 'pkg-download', 'pkg-edit', 'pkg-cancel', 'pkg-redownload', 'pkg-page', 'pkg-del', 'pkg-share', 'pkg-revoke']);
// Returns true when the click was handled.
export async function handlePackagesAct(act, el, ctx) {
  if (!act.startsWith('pkg-')) return false;
  if (NEEDS_MANAGER.has(act) && !canManage(ctx)) { ctx.toast('Only an owner or admin can prepare packages.', 'error'); return true; }
  const find = (id) => (ctx.data.packages || []).find(p => p.id === id);
  try {
    if (act === 'pkg-preset') {
      readForm(ctx);
      const pr = P.presetById(el.dataset.id); const { entries } = buildCatalog(ctx.catalogCtx(true));
      pk.form.preset = pr.id; pk.sel = new Set(pr.pick(entries)); if (!pk.form.purpose || P.PRESETS.some(x => x.purpose === pk.form.purpose)) pk.form.purpose = pr.purpose; if (!pk.form.name.trim() && pr.id !== 'blank') pk.form.name = pr.name;
      ctx.render();
    }
    else if (act === 'pkg-select-shown') { readForm(ctx); for (const e of P.filterEntries(buildCatalog(ctx.catalogCtx(true)).entries, pk.filters)) pk.sel.add(e.ref); ctx.render(); }
    else if (act === 'pkg-clear') { readForm(ctx); pk.sel = new Set(); ctx.render(); }
    else if (act === 'pkg-filter-clear') { readForm(ctx); pk.filters = {}; ctx.render(); }
    else if (act === 'pkg-save') { const p = saveFromForm(ctx); ctx.save(); pk.editing = null; pk.form = blankForm(); pk.sel = new Set(); ctx.render(); await sayWhenSaved(ctx, `Saved "${p.name}".`, { kind: 'ok' }); }
    else if (act === 'pkg-download') { const p = saveFromForm(ctx); await download(ctx, p, el); }
    else if (act === 'pkg-redownload') { const p = find(el.dataset.id); if (p) await download(ctx, p, el); }
    else if (act === 'pkg-edit') { const p = find(el.dataset.id); if (p) { loadRecord(p); ctx.render(); ctx.root.querySelector('[data-form="pkg"]')?.scrollIntoView({ block: 'center' }); } }
    else if (act === 'pkg-cancel') { pk.editing = null; pk.form = blankForm(); pk.sel = new Set(); ctx.render(); }
    else if (act === 'pkg-open') { const p = find(el.dataset.id); if (p) await openDetails(ctx, p); }
    else if (act === 'pkg-page') { const p = find(el.dataset.id); if (p) ctx.printPage(p); }
    else if (act === 'pkg-del') {
      const p = find(el.dataset.id);
      if (p && await ctx.sure(`Delete "${p.name}"? This also removes its disclosure record (${(p.log || []).length} download or share entries). Share links already made stay valid until you revoke them.`)) { P.deletePackage(ctx.data, p.id, actorOf(ctx)); ctx.save(); ctx.render(); }
    }
    else if (act === 'pkg-share') { const p = find(el.dataset.id); if (p) shareDialog(ctx, p); }
    else if (act === 'pkg-revoke') {
      const p = find(el.dataset.id); if (!p) return true;
      if (!await ctx.sure('Revoke this link? It stops working at once and the stored copy is deleted.')) return true;
      await ctx.api.revoke(el.dataset.share);
      const s = (p.shares || []).find(x => x.id === el.dataset.share); if (s) s.revokedAt = new Date().toISOString();
      P.logEvent(ctx.data, p.id, actorOf(ctx), 'share_revoked', { shareId: el.dataset.share });
      ctx.save(); await sayWhenSaved(ctx, 'Link revoked.', { kind: 'ok', already: 'The link no longer works.' }); ctx.closeOverlays(); ctx.render(); await openDetails(ctx, p);
    }
    else if (act === 'pkg-copy') { try { await navigator.clipboard.writeText(el.dataset.link); ctx.toast('Link copied.', 'ok'); } catch { ctx.root.querySelector('[data-pkglink]')?.select(); ctx.toast('Select the link and copy it.', 'info'); } }
    else return false;
  } catch (e) { ctx.toast(e?.message || 'That did not work.', 'error'); }
  return true;
}
export function handlePackagesForm(kind, d, f, ctx, err) {
  if (kind === 'pkg') { handlePackagesAct('pkg-save', f, ctx); return true; }
  if (kind === 'pkg-filter') { if (onPackagesChange(ctx, f.querySelector('input, select')) === 'render') ctx.render(); return true; }
  if (kind === 'pkg-share') {
    if (!canManage(ctx)) { err('Only an owner or admin can create share links.'); return true; }
    const p = (ctx.data.packages || []).find(x => x.id === f.dataset.id); if (!p) { err('That package no longer exists.'); return true; }
    makeShare(ctx, p, d, f, err); return true;
  }
  return false;
}
// A change in the filter form or a document tick box. Returns true when handled.
export function onPackagesChange(ctx, target) {
  if (target.matches('[data-pkgsel]')) {
    if (target.checked) pk.sel.add(target.dataset.pkgsel); else pk.sel.delete(target.dataset.pkgsel);
    const c = ctx.root.querySelector('[data-pkgcount]'); if (c) c.textContent = `${pk.sel.size} chosen`;
    return true;
  }
  const f = target.closest('form[data-form="pkg-filter"]');
  if (f) { const d = new FormData(f); readForm(ctx); pk.filters = { holderId: d.get('holderId') || '', roundKey: d.get('roundKey') || '', source: d.get('source') || '', q: String(d.get('q') || ''), formation: d.has('formation'), signed: d.has('signed') }; return 'render'; }
  if (target.name === 'includeEin' && target.closest('form[data-form="pkg"]')) { readForm(ctx); return 'render'; }
  return false;
}
