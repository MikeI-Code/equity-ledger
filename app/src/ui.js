// Shared interface pieces for the admin app and the holder portal: theme, navigation rail, toasts, modal and
// drawer overlays, themed confirm and prompt dialogs, the command palette, the keyboard-shortcut sheet,
// popover placement and table wrapping. Browser only; nothing here knows about company data.
//
// Modals and drawers are appended INSIDE the app root, so clicks and form submits in them bubble to the same
// delegated handlers as the rest of the page ([data-act], [data-form], [data-sg], ...). A modal is dropped by
// the next render; a drawer opened with { sticky: true } is put back by afterRender(), which is what an embedded
// signing panel needs while statuses refresh behind it. Confirm, prompt, palette and help layers sit on
// document.body, above everything, and close only themselves.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
export const ICON = {
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  more: svg('<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/>', 'class="i-sun"'),
  moon: svg('<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>', 'class="i-moon"'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.3c-.8.5-1.2 1-1.2 2M12 17v.2"/>'),
  rail: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9 4.5v15"/>'),
  chev: svg('<path d="M9 6l6 6-6 6"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  // one mark per navigation group
  overview: svg('<path d="M3.5 12h17M3.5 12v-3M7.75 12V10M12 12V7M16.25 12v-2M20.5 12V9M3.5 16.5h10"/>'),
  ownership: svg('<rect x="3.5" y="8" width="17" height="8" rx="1"/><path d="M11 8v8M16 8v8"/>'),
  equity: svg('<path d="M6 3.5h9l4 4v13H6z"/><path d="M15 3.5v4h4M9 12h7M9 16h5"/>'),
  fundraising: svg('<path d="M4 19.5h16M6.5 16V11M11 16V7M15.5 16v-6M20 5l-4.5 1M20 5l-1 4.5"/>'),
  modeling: svg('<path d="M4 18c3 0 4-11 8-11s3 7 8 7"/><path d="M4 20.5h16"/>'),
  governance: svg('<path d="M12 3.5l8 4v1.5H4V7.5zM6 9v8M10 9v8M14 9v8M18 9v8M4 20.5h16M4.5 17h15"/>'),
  documents: svg('<path d="M8 3.5h8l4 4v9H8z"/><path d="M16 3.5v4h4M8 7.5H4.5v13H16v-4"/>'),
  company: svg('<path d="M4.5 20.5v-14l7-3v17M11.5 9.5l8 3v8M3 20.5h18M7.5 9v.2M7.5 13v.2M7.5 17v.2M15.5 15v.2"/>'),
};

// ---------- theme ----------
// Dark is the default; a saved choice wins (index.html applies it before the first paint).
const THEME_KEY = 'el_theme';
export function currentTheme() { return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'; }
export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* private mode: lasts for this page only */ }
  return next;
}
export const themeToggleHtml = () => `<button type="button" class="icon-btn theme-toggle" data-ui="theme" aria-label="Switch between dark and light theme" title="Dark or light theme (T)">${ICON.sun}${ICON.moon}</button>`;

// ---------- navigation rail ----------
// Slim by default (a mark per group, pages in a flyout); pinned open it lists every page. The choice is kept.
const RAIL_KEY = 'el_rail';
export function railState() { return document.documentElement.dataset.rail === 'open' ? 'open' : 'slim'; }
export function toggleRail() {
  const next = railState() === 'open' ? 'slim' : 'open';
  document.documentElement.dataset.rail = next;
  try { localStorage.setItem(RAIL_KEY, next); } catch { /* not kept */ }
  document.querySelectorAll('[data-ui="rail"]').forEach(b => b.setAttribute('aria-pressed', String(next === 'open')));
  return next;
}
try { const r = localStorage.getItem(RAIL_KEY); if (r === 'open' || r === 'slim') document.documentElement.dataset.rail = r; } catch { /* default */ }

// ---------- toasts ----------
export function toast(message, kind = 'ok', ms) {
  if (!message) return;
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  t.innerHTML = `<i aria-hidden="true"></i><span>${esc(message)}</span><button type="button" aria-label="Dismiss">${ICON.close}</button>`;
  const drop = () => { t.classList.add('out'); setTimeout(() => t.remove(), 200); };
  t.querySelector('button').addEventListener('click', drop);
  box.appendChild(t);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(drop, ms || (kind === 'error' ? 9000 : 4000));
}

// ---------- overlays ----------
let sticky = null;
const layers = () => [...document.querySelectorAll('.overlay')];
const topLayer = () => layers().pop() || null;
function closeLayer(layer) {
  if (!layer) return;
  const back = layer._opener;
  layer._dismiss?.(); layer.remove();
  if (layer === sticky) sticky = null;
  if (back?.isConnected) back.focus();
}
function mount(layer, root, focusSel) {
  layer._opener = document.activeElement;
  (root || document.body).appendChild(layer);
  // the second press of a double-click on the button that opened it is not a click outside
  layer.addEventListener('mousedown', (ev) => { if (ev.target === layer && ev.detail < 2) closeLayer(layer); });
  const first = focusSel ? layer.querySelector(focusSel) : null;
  (first || layer.firstElementChild).focus();
  return layer;
}
function overlay(kind, { title, html, root, wide = false, label }) {
  closeOverlays();
  const layer = document.createElement('div');
  layer.className = `overlay ${kind}-layer`;
  layer.innerHTML = `<div class="${kind}${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(label || title)}" tabindex="-1">
    <div class="overlay-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-ui="close" aria-label="Close" title="Close (Esc)">${ICON.close}</button></div>
    <div class="overlay-body">${html}${kind === 'modal' ? '<p class="error" data-formerr role="alert"></p>' : ''}</div></div>`;
  mount(layer, root || document.getElementById('app'), '.overlay-body :is(input, select, textarea, button, a[href]):not([type="hidden"]):not([disabled])');
  enhance(layer);
  return layer;
}
// A dialog for a short task (transfer, exercise, repurchase). Removed by the next render.
export const openModal = (o) => overlay('modal', o);
// A side panel. { sticky: true } keeps it across renders; { wide: true } suits an embedded document.
// The body is plain HTML, or leave html empty and fill the returned element's .overlay-body yourself.
export function openDrawer(o) { const d = overlay('drawer', { html: '', ...o }); if (o.sticky) sticky = d; return d; }
export function closeOverlays() {
  const all = layers(); if (!all.length) return;
  const back = all[0]._opener;
  all.forEach(l => { l._dismiss?.(); l.remove(); });
  sticky = null;
  if (back?.isConnected) back.focus();
}
export const overlayOpen = () => !!document.querySelector('.overlay');

// ---------- themed confirm and prompt ----------
// Both resolve once: true / false for confirm, the typed text or null for prompt. They stack above an open
// modal or drawer without closing it, so a form in a dialog can ask before it saves.
function ask({ title, text, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, field = null }) {
  return new Promise((resolve) => {
    const layer = document.createElement('div');
    layer.className = 'overlay modal-layer confirm-layer';
    layer.innerHTML = `<form class="modal confirm${danger ? ' danger' : ''}" role="alertdialog" aria-modal="true" aria-labelledby="ask-t" aria-describedby="ask-d" tabindex="-1" novalidate>
      <div class="confirm-body"><h2 id="ask-t">${esc(title)}</h2>${text ? `<p id="ask-d">${esc(text)}</p>` : '<span id="ask-d"></span>'}
      ${field ? `<label>${esc(field.label || '')}<input name="v" type="${esc(field.type) || 'text'}" ${field.autocomplete ? `autocomplete="${field.autocomplete}"` : 'autocomplete="off"'} ${field.placeholder ? `placeholder="${esc(field.placeholder)}"` : ''} value="${esc(field.value || '')}"></label><p class="error" role="alert"></p>` : ''}</div>
      <div class="overlay-foot"><button type="button" class="btn" data-no>${esc(cancelLabel)}</button><button type="submit" class="btn ${danger ? 'danger solid' : 'primary'}">${esc(confirmLabel)}</button></div></form>`;
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    layer._dismiss = () => finish(field ? null : false);
    layer.querySelector('[data-no]').addEventListener('click', () => closeLayer(layer));
    layer.querySelector('form').addEventListener('submit', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      if (!field) { finish(true); return closeLayer(layer); }
      const v = layer.querySelector('input').value;
      const problem = field.required && !v.trim() ? (field.requiredMessage || 'This is needed.') : field.validate ? field.validate(v) : '';
      if (problem) { layer.querySelector('.error').textContent = problem; return; }
      finish(v); closeLayer(layer);
    });
    mount(layer, document.body, field ? 'input' : danger ? '[data-no]' : 'button[type="submit"]');
  });
}
// confirmDialog('Delete this draft set?', { danger: true, confirmLabel: 'Delete' }) -> Promise<boolean>
export const confirmDialog = (title, o = {}) => ask({ title, ...o });
// promptDialog('Reason for declining', { label: 'Reason', required: false }) -> Promise<string | null>
/**
 * @param {string} title
 * @param {{
 *   label?: string, type?: string, value?: string, placeholder?: string, required?: boolean,
 *   requiredMessage?: string, validate?: (value: string) => string, autocomplete?: string,
 *   text?: string, confirmLabel?: string, danger?: boolean,
 * }} [options]
 * @returns {Promise<string | null>}
 */
export const promptDialog = (title, { label = '', type = 'text', value = '', placeholder = '', required = false, requiredMessage, validate, autocomplete, ...o } = {}) => ask({ title, confirmLabel: 'Continue', ...o, field: { label, type, value, placeholder, required, requiredMessage, validate, autocomplete } });

// ---------- command palette ----------
// openPalette({ items }) where items is a function returning
//   [{ title, group, hint?, keys?, keywords?, run() }]
// Typing filters; every word typed must appear somewhere in the title, group, hint or keywords.
function score(item, words) {
  const t = item.title.toLowerCase(), hay = `${t} ${(item.keywords || '').toLowerCase()} ${(item.hint || '').toLowerCase()} ${item.group.toLowerCase()}`;
  let s = 0;
  for (const w of words) {
    const i = hay.indexOf(w); if (i < 0) return -1;
    const ti = t.indexOf(w);
    s += ti === 0 ? 100 : ti > 0 && /[\s(&·-]/.test(t[ti - 1]) ? 60 : ti > 0 ? 30 : 8;
  }
  return s - t.length / 100 + (item.boost || 0);
}
export function openPalette({ items, placeholder = 'Search pages, people and actions…' }) {
  closeOverlays();
  const all = items();
  const layer = document.createElement('div');
  layer.className = 'overlay palette-layer';
  layer.innerHTML = `<div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
    <div class="palette-in">${ICON.search}<input type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
    <div class="palette-list" id="pal-list" role="listbox" aria-label="Results"></div>
    <div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span class="palette-count" role="status"></span></div></div>`;
  const input = layer.querySelector('input'), list = layer.querySelector('.palette-list'), count = layer.querySelector('.palette-count');
  let shown = [], active = 0;
  const paint = () => {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    shown = words.length
      ? all.map(it => [score(it, words), it]).filter(x => x[0] >= 0).sort((a, b) => b[0] - a[0]).slice(0, 40).map(x => x[1])
      : all.filter(it => it.idle);
    active = 0;
    // group headings follow the order results first appear in
    const groups = []; for (const it of shown) { let g = groups.find(x => x[0] === it.group); if (!g) groups.push(g = [it.group, []]); g[1].push(it); }
    shown = groups.flatMap(g => g[1]);
    let n = 0;
    list.innerHTML = groups.map(([g, its]) => `<div class="palette-group" role="group" aria-label="${esc(g)}"><p>${esc(g)}</p>${its.map(it => { const i = n++; return `<button type="button" class="palette-item" role="option" id="pal-${i}" data-i="${i}" aria-selected="${i === 0}"><span class="pi-t">${esc(it.title)}</span>${it.hint ? `<span class="pi-h">${esc(it.hint)}</span>` : ''}${it.keys ? `<span class="pi-k">${it.keys.split(' ').map(k => `<kbd>${esc(k)}</kbd>`).join('')}</span>` : ''}</button>`; }).join('')}</div>`).join('')
      || `<p class="palette-none">Nothing matches “${esc(input.value.trim())}”. Try a page name, a person, or a verb like “issue”.</p>`;
    count.textContent = shown.length ? `${shown.length} result${shown.length === 1 ? '' : 's'}` : '';
    input.setAttribute('aria-activedescendant', shown.length ? 'pal-0' : '');
  };
  const mark = (i, scroll = true) => {
    if (!shown.length) return; active = (i + shown.length) % shown.length;
    list.querySelectorAll('.palette-item').forEach((b, n) => b.setAttribute('aria-selected', String(n === active)));
    input.setAttribute('aria-activedescendant', 'pal-' + active);
    if (scroll) list.querySelector('#pal-' + active)?.scrollIntoView({ block: 'nearest' });
  };
  const run = (i) => { const it = shown[i]; if (!it) return; layer._opener = null; closeLayer(layer); it.run(); };
  input.addEventListener('input', paint);
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); mark(active + 1); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); mark(active - 1); }
    else if (ev.key === 'Enter') { ev.preventDefault(); run(active); }
    else if (ev.key === 'Home' && !input.value) { ev.preventDefault(); mark(0); }
    else if (ev.key === 'End' && !input.value) { ev.preventDefault(); mark(shown.length - 1); }
  });
  list.addEventListener('mousemove', (ev) => { const b = ev.target.closest('.palette-item'); if (b && +b.dataset.i !== active) mark(+b.dataset.i, false); });
  list.addEventListener('click', (ev) => { const b = ev.target.closest('.palette-item'); if (b) run(+b.dataset.i); });
  paint();
  mount(layer, document.body, 'input');
  return layer;
}

// ---------- keyboard shortcuts ----------
// setHotkeys({ keys: { 't': fn, '?': fn }, chords: { g: { o: fn } }, palette: fn }) — single keys, two-key
// chords (g then o) and the palette on ⌘K / Ctrl+K. Ignored while typing, except the palette key.
let hot = null, chord = null, chordTimer = 0;
export function setHotkeys(map) { hot = map; }
export function openHelp(sections) {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl';
  const layer = overlay('modal', { title: 'Keyboard shortcuts', root: document.body, html: `<div class="keys">${sections.map(([name, rows]) => `<section><h3>${esc(name)}</h3><dl>${rows.map(([k, l]) => `<div><dt>${k.replace('Mod', mod).split(' ').map(x => x === 'then' ? '<i>then</i>' : `<kbd>${esc(x)}</kbd>`).join('')}</dt><dd>${esc(l)}</dd></div>`).join('')}</dl></section>`).join('')}</div>` });
  layer.querySelector('.modal').classList.add('wide');
  return layer;
}
function typing(el) { return !!el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'); }

// ---------- tables ----------
// Every table gets a wrapper that scrolls sideways when it is wide and keeps the header in view when it is long.
export function enhance(root) {
  for (const t of root.querySelectorAll('table')) {
    if (t.parentElement.classList.contains('table-wrap')) continue;
    const w = document.createElement('div');
    w.className = 'table-wrap' + (t.classList.contains('kv') || t.closest('.doc-preview') ? ' plain' : '');
    t.before(w); w.appendChild(t);
  }
  for (const w of root.querySelectorAll('.table-wrap')) {
    if (w.scrollWidth > w.clientWidth + 1 || w.scrollHeight > w.clientHeight + 1) { w.tabIndex = 0; w.setAttribute('role', 'region'); w.setAttribute('aria-label', 'Table, scrollable'); }
  }
}

// ---------- render bookkeeping ----------
// The views are rebuilt from HTML strings, so anything the person had scrolled is captured before a
// render and put back after it when they are still on the same page.
const pagePath = () => location.hash.split('?')[0];
export function beforeRender(root) {
  return { path: pagePath(), focus: document.activeElement, row: document.activeElement?.closest?.('.content [data-sel]')?.dataset.sel || '', side: root.querySelector('.rail-scroll')?.scrollTop || 0, wraps: [...root.querySelectorAll('.content .table-wrap')].map(w => [w.scrollTop, w.scrollLeft]) };
}
export function afterRender(root, was) {
  enhance(root);
  const side = root.querySelector('.rail-scroll'); if (side && was) side.scrollTop = was.side;
  const same = was && was.path === pagePath();
  if (same) root.querySelectorAll('.content .table-wrap').forEach((w, i) => { const p = was.wraps[i]; if (p) { w.scrollTop = p[0]; w.scrollLeft = p[1]; } });
  else { if (was) window.scrollTo(0, 0); root.querySelector('.content')?.classList.add('enter'); } // the entrance plays on arrival only, never on a redraw
  // a list row with focus (the one just selected, or walked to with the arrows) keeps it through the redraw
  if (same && was.row && (!document.activeElement || document.activeElement === document.body)) [...root.querySelectorAll('.content [data-sel]')].find(r => r.dataset.sel === was.row)?.focus({ preventScroll: true });
  if (sticky) { if (same && root.querySelector('.content')) { root.appendChild(sticky); if (sticky.contains(was.focus)) was.focus.focus(); } else sticky = null; }
}

// ---------- popovers ----------
function placePop(d) {
  const body = d.querySelector(':scope > .pop-body'), sum = d.querySelector(':scope > summary'); if (!body || !sum) return;
  const r = sum.getBoundingClientRect();
  body.style.position = 'fixed'; body.style.left = '0px'; body.style.top = '0px';
  const w = body.offsetWidth, h = body.offsetHeight;
  const want = d.classList.contains('end') ? r.right - w : r.left;
  const left = Math.max(8, Math.min(want, window.innerWidth - w - 8));
  const below = r.bottom + 4, top = below + h > window.innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : below;
  body.style.left = left + 'px'; body.style.top = top + 'px';
}
const closePops = (except) => document.querySelectorAll('details.pop[open]').forEach(d => { if (d !== except) d.removeAttribute('open'); });

// ---------- one-time document listeners ----------
let installed = false;
// Every build gives its files new names. A page opened before an update can ask for a file that is gone; the browser's own
// message ("Failed to fetch dynamically imported module") says nothing useful, so it is replaced wherever it is shown.
// The page is not reloaded for the person: they may have unsaved work open.
export const STALE_PAGE = 'Part of Equity Ledger could not load, most likely because it was updated after you opened this page. Reload the page, then try again.';
export function onStalePage(ev) {
  const e = ev.payload;
  try { if (e) e.message = STALE_PAGE; } catch { /* a read-only message keeps its text; the notice below still shows */ }
  toast(STALE_PAGE, 'error', 20000);
}

export function installUi() {
  window.addEventListener('vite:preloadError', onStalePage);
  if (installed) return; installed = true;
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-ui]');
    if (b) {
      const k = b.dataset.ui;
      if (k === 'theme') toggleTheme();
      else if (k === 'rail') toggleRail();
      else if (k === 'close') closeLayer(b.closest('.overlay'));
      else if (k === 'palette') hot?.palette?.();
      else if (k === 'help') hot?.keys?.['?']?.();
      else if (k === 'skip') { const m = document.querySelector('.content'); if (m) { m.focus(); m.scrollIntoView(); } }
    }
    if (!ev.target.closest('details.pop')) closePops();
    else if (ev.target.closest('.menu-item')) closePops();
  });
  document.addEventListener('toggle', (ev) => {
    const d = ev.target; if (!d.matches?.('details.pop')) return;
    if (d.open) { closePops(d); placePop(d); }
  }, true);
  window.addEventListener('resize', () => closePops());
  document.addEventListener('scroll', (ev) => { if (!ev.target.closest?.('.pop-body')) document.querySelectorAll('details.pop[open]').forEach(placePop); }, true);
  document.addEventListener('keydown', (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && ev.key.toLowerCase() === 'k' && hot?.palette) { ev.preventDefault(); hot.palette(); return; }
    if (ev.key === 'Escape') {
      const pop = document.querySelector('details.pop[open]');
      if (pop) { pop.removeAttribute('open'); pop.querySelector('summary')?.focus(); return; }
      if (overlayOpen()) { closeLayer(topLayer()); return; }
      const side = document.querySelector('.side.open'); if (side) { side.classList.remove('open'); document.querySelector('[data-act="menu"]')?.focus(); return; }
      if (document.querySelector('.split-pane') && !typing(ev.target)) hot?.closePane?.(); // the detail pane beside a list
      return;
    }
    // Keep Tab inside the topmost dialog.
    if (ev.key === 'Tab') {
      const dlg = topLayer()?.querySelector('[role="dialog"], [role="alertdialog"]'); if (!dlg) return;
      const items = [...dlg.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex="0"]')].filter(x => !x.disabled && x.type !== 'hidden' && x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (!dlg.contains(document.activeElement)) { ev.preventDefault(); first.focus(); }
      else if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
      return;
    }
    // Rail: arrow keys move between pages, Home and End jump to the ends.
    const link = ev.target.closest?.('.rail a');
    if (link && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) {
      const links = [...link.closest('.rail').querySelectorAll('a')].filter(a => a.offsetParent !== null);
      const i = links.indexOf(link);
      const next = ev.key === 'Home' ? links[0] : ev.key === 'End' ? links[links.length - 1] : links[Math.max(0, Math.min(links.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
      if (next) { ev.preventDefault(); next.focus(); }
      return;
    }
    // Single keys and chords: never while typing, never with a modifier, never under an open dialog.
    if (!hot || ev.metaKey || ev.ctrlKey || ev.altKey || typing(ev.target) || overlayOpen()) return;
    const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (chord) { const fn = hot.chords?.[chord]?.[k]; chord = null; clearTimeout(chordTimer); document.documentElement.removeAttribute('data-chord'); if (fn) { ev.preventDefault(); fn(); } return; }
    if (hot.chords?.[k]) { chord = k; document.documentElement.dataset.chord = k; chordTimer = setTimeout(() => { chord = null; document.documentElement.removeAttribute('data-chord'); }, 1200); return; }
    const fn = hot.keys?.[ev.key] || hot.keys?.[k];
    if (fn) { ev.preventDefault(); fn(); }
  });
}
