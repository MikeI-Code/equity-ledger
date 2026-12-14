// The "Fill from a document" drawer on the company profile forms (Company profile > Details and Registered agent,
// Settings > Company). Choose a PDF or image -> its text is read in this browser (ocr.js) -> the values that fit the
// form are listed with the text they came from -> the ticked ones are put into the form. Nothing is saved until the
// person presses the form's own Save, and the document itself is not kept (Import a document does that).
//
//   openFillFromDocument(ctx, form, kind)   ctx: { ai?: { extract(text, type) }, companyState }   kind: 'company' | 'agent'
import { openDrawer, closeOverlays, toast } from './ui.js';
import { analyzeDocument, DOC_TYPES } from './docTypes.js';
import { maskEinsInText } from './docSensitive.js';
import { MAX_FILE_BYTES } from './docStore.js';
import { mergeFields } from './aiFields.js';
import { fillRows } from './formFill.js';

const ACCEPT_ATTR = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const INPUTS = { company: ['name', 'entityType', 'state', 'fileNumber', 'incorporated', 'ein', 'phone', 'address'], agent: ['name', 'address'] };

const formValues = (form, kind) => {
  const out = {};
  for (const n of INPUTS[kind]) { const el = form.elements.namedItem(n); if (el && 'value' in el) out[n] = el.value; }
  return out;
};

export function openFillFromDocument(ctx, form, kind = 'company') {
  if (!form) return null;
  const layer = openDrawer({ title: kind === 'agent' ? 'Fill the registered agent from a document' : 'Fill from a document', wide: true, html: '<div data-ff-root></div>' });
  const root = layer.querySelector('[data-ff-root]');
  const ctl = new AbortController();
  layer._dismiss = () => ctl.abort();
  const S = { file: null, text: '', type: 'unknown', fields: {}, rows: [], ai: null, busy: false };
  const err = (m) => { const e = root.querySelector('[data-ff-err]'); if (e) e.textContent = m || ''; };
  const what = kind === 'agent'
    ? 'a certificate of incorporation, a registered or resident agent change, or a state annual report or statement of information'
    : 'a certificate of incorporation, an IRS EIN letter (CP 575 or 147C), Form SS-4, a certificate of good standing, or a state annual report or statement of information';
  const chooseHtml = () => `<p class="muted">Choose ${what}. Its text is read in this browser. You see each value and where it was found before anything goes into the form, and nothing is saved until you press Save.</p>
    <div class="row"><label class="btn primary">Choose a file<input type="file" accept="${ACCEPT_ATTR}" data-ff-file hidden></label></div><p class="error" data-ff-err role="alert"></p>`;
  root.innerHTML = chooseHtml();

  async function read(f) {
    if (!/\.(pdf|png|jpe?g)$/i.test(f.name) && !/^(application\/pdf|image\/(png|jpeg))$/.test(f.type)) return err('Choose a PDF, PNG or JPEG file.');
    if (f.size > MAX_FILE_BYTES) return err('That file is larger than 25 MB.');
    if (!f.size) return err('That file is empty.');
    S.file = f; S.busy = true;
    root.innerHTML = `<p><b>${esc(f.name)}</b></p><div class="muted" role="status" data-ff-prog>Starting…</div><progress max="100" data-ff-bar hidden></progress><p class="error" data-ff-err role="alert"></p>`;
    const prog = root.querySelector('[data-ff-prog]'), bar = root.querySelector('[data-ff-bar]');
    try {
      const { extractText } = await import('./ocr.js');
      const out = await extractText(f, { signal: ctl.signal, onProgress: (p) => { prog.textContent = p.message + (p.pct != null ? ` ${p.pct}%` : ''); bar.hidden = p.pct == null; if (p.pct != null) bar.value = p.pct; } });
      S.text = out.text;
    } catch (e) {
      S.busy = false; root.innerHTML = chooseHtml();
      return err(e?.name === 'AbortError' ? 'Cancelled.' : 'Could not read that file: ' + (e?.message || e));
    }
    S.busy = false;
    const a = analyzeDocument(S.text);
    S.type = a.type; S.fields = a.fields;
    paint();
  }
  const rowsNow = () => (S.rows = fillRows(kind, S.type, S.fields, { current: formValues(form, kind), companyState: ctx.companyState || '' }));
  const emptyInputs = () => { const cur = formValues(form, kind), filled = new Set(S.rows.map((r) => r.input)); return Object.keys(cur).filter((n) => !filled.has(n)); };

  function paint() {
    rowsNow();
    const missing = emptyInputs().length;
    const aiBtn = ctx.ai && !S.ai && missing ? `<div class="row docimp-ai"><button type="button" class="btn small" data-ff-ai>Look for ${missing} more with AI</button> <span class="muted">Sends the document's text to the AI service this server uses. Tax ID and Social Security numbers are withheld, and the file itself is not sent.</span></div>` : '';
    const aiNote = S.ai ? `<p class="muted">Read with AI: ${S.ai.added ? `${S.ai.added} more value${S.ai.added === 1 ? '' : 's'}, tagged AI. Check each one against the document.` : 'nothing more for this form was found.'}</p>` : '';
    const table = S.rows.length ? `<div class="scroll"><table class="docimp-fields"><thead><tr><th></th><th>Field</th><th>From the document</th><th>Where it was found</th></tr></thead><tbody>${S.rows.map((r, i) => `<tr class="${r.source === 'ai' ? 'docimp-low' : ''}">
        <td><input type="checkbox" data-ff-row="${i}" ${r.on ? 'checked' : ''} ${r.same ? 'disabled' : ''} aria-label="Put ${esc(r.label)} in the form"></td>
        <td>${esc(r.label)}${r.source === 'ai' ? ' <span class="tag warn" title="Read by AI from the quoted text. Check it against the document.">AI · check</span>' : ''}${r.note ? `<div class="muted">${esc(r.note)}</div>` : ''}</td>
        <td>${esc(r.display)}</td><td class="docimp-snip">${r.snippet ? `<q>${esc(maskEinsInText(r.snippet))}</q>` : '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>`
      : `<p class="muted">Nothing for this form was found in the document.${ctx.ai && !S.ai ? ' You can look for it with AI.' : ''}</p>`;
    root.innerHTML = `<p><b>${esc(S.file.name)}</b> <span class="muted">· ${S.type === 'unknown' ? 'type not recognised' : esc(DOC_TYPES[S.type])}</span></p>
      ${aiBtn}${aiNote}${table}
      <div class="row"><button type="button" class="btn primary" data-ff-apply>Put the ticked values in the form</button><button type="button" class="btn" data-ui="close">Cancel</button></div>
      <p class="error" data-ff-err role="alert"></p>`;
    paintApply();
  }
  function paintApply() {
    const n = S.rows.filter((r) => r.on && !r.same).length, b = root.querySelector('[data-ff-apply]');
    if (b) { b.disabled = !n; b.textContent = n ? `Put ${n} value${n === 1 ? '' : 's'} in the form` : 'Put the ticked values in the form'; }
  }
  async function runAi() {
    if (S.busy || !ctx.ai) return;
    S.busy = true; err('');
    const b = root.querySelector('[data-ff-ai]'); if (b) { b.disabled = true; b.textContent = 'Reading with AI…'; }
    let r;
    try { r = await ctx.ai.extract(S.text, 'profile'); }
    catch (e) { S.busy = false; if (b) { b.disabled = false; b.textContent = 'Try AI again'; } return err(e?.message || 'The document could not be read with AI.'); }
    S.busy = false;
    const before = S.rows.length;
    S.fields = mergeFields(S.fields, r.fields);
    S.ai = { added: Math.max(0, fillRows(kind, S.type, S.fields, { current: formValues(form, kind), companyState: ctx.companyState || '' }).length - before) };
    paint();
  }
  function apply() {
    const chosen = S.rows.filter((r) => r.on && !r.same);
    if (!chosen.length) return;
    let firstEl = null;
    for (const r of chosen) {
      const el = form.elements.namedItem(r.input); if (!el) continue;
      if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === r.value)) continue; // not one of the options
      el.value = r.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.closest('label')?.classList.add('from-doc');
      el.title = `Filled from ${S.file.name}${r.source === 'ai' ? ' (read by AI)' : ''}`;
      firstEl ||= el;
    }
    S.done = true;
    closeOverlays();
    firstEl?.focus();
    toast(`Filled ${chosen.length} field${chosen.length === 1 ? '' : 's'} from ${S.file.name}. Check them, then press Save.`);
  }

  layer.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.matches('[data-ff-file]')) { const f = t.files[0]; t.value = ''; if (f) read(f); return; }
    if (t.matches('[data-ff-row]')) { const r = S.rows[+t.dataset.ffRow]; if (r) r.on = t.checked; paintApply(); }
  });
  layer.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.matches('[data-ff-ai]')) runAi();
    else if (b.matches('[data-ff-apply]')) apply();
  });
  return layer;
}
