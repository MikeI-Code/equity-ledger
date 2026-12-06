// The conflict viewer: each conflict as columns, one per source (label and date, the value in the mono face, the words
// that differ emphasised), the document's own clause underneath as the evidence, and a radio per source to say which wins.
// The chosen column carries the index line. Used by the three import reviews (through proposalHtml) and, read-only, by
// the decision detail pane. Browser only; the logic is conflicts.js.
import { confirmDialog } from './ui.js';
import { diffTokens, unresolved } from './conflicts.js';
import { maskEinsInText } from './docSensitive.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function valueHtml(c, v) {
  const others = c.values.filter((x) => x !== v);
  const text = v.value === '' ? '<span class="muted">none on record</span>' : diffTokens(maskEinsInText(v.value), maskEinsInText(others.map((o) => o.value).join(' '))).map((p) => (p.diff ? `<b class="cf-df">${esc(p.t)}</b>` : esc(p.t))).join('');
  return text;
}
export const evidenceHtml = (ev) => ev?.excerpt ? `<figure class="cf-ev"><blockquote><q>${esc(maskEinsInText(ev.excerpt))}</q></blockquote><figcaption>${esc(ev.source || 'Document')}${ev.page ? ` · page ${esc(ev.page)}` : ''}</figcaption></figure>` : '';

// choice: the source id that is chosen (or '' for undecided); readOnly shows the same columns without radios.
export function conflictHtml(c, { choice = '', readOnly = false } = {}) {
  const cols = c.values.map((v) => {
    const on = choice === v.source;
    const body = `<span class="cf-src">${esc(v.label)}${v.current ? ' <span class="cf-now">current</span>' : ''}</span><span class="cf-date fig">${esc(v.date || ' ')}</span><span class="cf-val fig">${valueHtml(c, v)}</span>`;
    return readOnly ? `<div class="cf-col${on ? ' on' : ''}"${on ? ' aria-current="true"' : ''}>${body}${on ? '<span class="cf-pick">chosen</span>' : ''}</div>`
      : `<label class="cf-col${on ? ' on' : ''}"><input type="radio" name="cf-${esc(c.id)}" value="${esc(v.source)}" data-cf-item="${esc(c.id)}" data-cf-source="${esc(v.source)}" data-cf-include="${v.current ? 0 : 1}" ${on ? 'checked' : ''}>${body}<span class="cf-pick">${v.current ? 'keep this' : 'use this'}</span></label>`;
  }).join('');
  return `<div class="conflict" data-conflict="${esc(c.id)}"><fieldset><legend class="cf-field">${esc(c.field)}${choice || readOnly ? '' : ' <span class="tag warn">undecided</span>'}</legend>
    <div class="cf-cols" style="--cf-n:${c.values.length}">${cols}</div>${evidenceHtml(c.evidence)}${c.message && !readOnly ? `<p class="muted cf-msg">${esc(maskEinsInText(c.message))}</p>` : ''}</fieldset></div>`;
}
export function conflictViewerHtml(conflicts, resolved) {
  if (!conflicts.length) return '';
  const open = unresolved(conflicts, resolved).length;
  return `<section class="conflicts" aria-label="Conflicts to resolve"><h3>Conflicts <span class="tag ${open ? 'warn' : 'ok'}">${open ? `${open} undecided` : 'all decided'}</span></h3>
    <p class="muted">The sources disagree. Choose which one wins for each; an undecided conflict keeps the current value. Nothing changes until you accept.</p>${conflicts.map((c) => conflictHtml(c, { choice: resolved?.get(c.id) || '' })).join('')}</section>`;
}
// A radio change: remember the choice and say whether the proposed change is now selected. Returns true when it was one.
export function chooseConflict(t, resolved, setInclude) {
  if (!t.matches?.('[data-cf-item]')) return false;
  resolved.set(t.dataset.cfItem, t.dataset.cfSource);
  setInclude(t.dataset.cfItem, t.dataset.cfInclude === '1');
  return true;
}
// The review redraws on every choice; call this before the redraw and the returned function after it to keep keyboard focus
// on the radio that was just used.
export function refocus(t) {
  const sel = `[data-cf-item="${CSS.escape(t.dataset.cfItem)}"][data-cf-source="${CSS.escape(t.dataset.cfSource)}"]`;
  return () => document.querySelector(sel)?.focus();
}
// Before applying: undecided conflicts keep the current value, but say so first. Resolves to true to go on.
export async function confirmUnresolved(conflicts, resolved) {
  const open = unresolved(conflicts, resolved);
  if (!open.length) return true;
  return confirmDialog(`${open.length} conflict${open.length === 1 ? ' is' : 's are'} undecided`, { text: `${open.map((c) => c.field).join('; ')}. Without a choice the current value is kept and the record notes that it was not decided. Go back to choose which source wins.`, confirmLabel: 'Keep current and continue', cancelLabel: 'Go back' });
}
