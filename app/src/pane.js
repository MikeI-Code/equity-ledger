// Master/detail split pane for the list pages (ledger, stakeholders, documents, decisions): a row opens its record in a
// pane beside the list. The selection lives in the address (?sel=<id>), so it survives render(), back and forward.
//   splitHtml({ list, pane })   the list with the pane and its divider beside it; just the list when pane is null
//   installPane({ select, close, selected })   one-time listeners: row click and keys, divider drag and keys, close buttons
//   showPaneDrawer(pane, key, onClose)  under 768px the same content opens in the existing drawer instead
//   isNarrow()
// The divider is a WAI-ARIA window splitter: arrows resize (Shift for big steps), Home and End go to the limits, Enter or a
// double click resets. The width is kept in localStorage. Rows are marked up by the page with data-sel="<id>" tabindex="0".
import { openDrawer, closeOverlays, ICON } from './ui.js';

const KEY = 'el_pane_w', DEF = 360, MIN = 280, MAX = 720;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const paneWidth = () => { try { const n = +localStorage.getItem(KEY); return n >= MIN && n <= MAX ? n : DEF; } catch { return DEF; } };
const keepWidth = (n) => { n = Math.round(Math.max(MIN, Math.min(MAX, n))); try { if (n === DEF) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(n)); } catch { /* private mode: the width just resets next time */ } return n; };
export const isNarrow = () => window.matchMedia('(max-width: 768px)').matches;

export function splitHtml({ list, pane }) {
  if (!pane) return list;
  const w = paneWidth();
  return `<div class="split" style="--pane-w:${w}px"><div class="split-list">${list}</div>
    <div class="split-handle" role="separator" aria-orientation="vertical" aria-label="Resize detail pane" aria-controls="split-pane" aria-valuemin="${MIN}" aria-valuemax="${MAX}" aria-valuenow="${w}" aria-valuetext="${w} pixels wide" tabindex="0" title="Drag to resize. Double-click to reset."></div>
    <aside class="split-pane" id="split-pane" aria-label="${esc(pane.title)}"><div class="split-head"><h2>${esc(pane.title)}</h2><button type="button" class="icon-btn" data-pane-close aria-label="Close detail pane" title="Close (Esc)">${ICON.close}</button></div>${pane.html}</aside></div>`;
}

// Narrow screens: the pane is the drawer. key says which record it shows, so a redraw does not reopen it.
let drawerKey = '', drawerHtml = '', replacing = false;
export function showPaneDrawer(pane, key, onClose) {
  const open = document.querySelector('.drawer-layer[data-pane]');
  if (!pane) { if (open) { replacing = true; closeOverlays(); replacing = false; } drawerKey = ''; return; }
  if (open && drawerKey === key) { if (drawerHtml !== pane.html) { open.querySelector('.overlay-body').innerHTML = pane.html; drawerHtml = pane.html; } return; }
  replacing = true;
  const d = openDrawer({ title: pane.title, html: pane.html, sticky: true });
  replacing = false;
  d.dataset.pane = '1'; drawerKey = key; drawerHtml = pane.html;
  d._dismiss = () => {
    const was = drawerKey; drawerKey = '';
    if (replacing) return;
    onClose();
    // the redraw drops the drawer's opener, so put focus back on the row that was open
    setTimeout(() => [...document.querySelectorAll('.content [data-sel]')].find(r => r.dataset.sel === was.slice(was.indexOf(':') + 1))?.focus({ preventScroll: true }), 80);
  };
}

export function installPane({ select, close, selected }) {
  const SKIP = 'a, button, input, select, textarea, summary, label, details, [contenteditable]';
  document.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-pane-close]')) { close(); return; }
    const row = ev.target.closest('.content [data-sel]'); if (!row) return;
    const inner = ev.target.closest(SKIP);
    if (inner && row.contains(inner)) return;
    if (window.getSelection?.().toString()) return; // someone selecting text to copy it
    select(row.dataset.sel);
  });
  document.addEventListener('keydown', (ev) => {
    const row = ev.target.matches?.('.content [data-sel]') ? ev.target : null;
    if (row) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); select(row.dataset.sel); return; }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        const rows = [...row.parentElement.children].filter(x => x.matches('[data-sel]'));
        const next = rows[rows.indexOf(row) + (ev.key === 'ArrowDown' ? 1 : -1)];
        ev.preventDefault();
        if (!next) return;
        next.focus(); // focus first, so it survives the redraw a new selection causes
        if (selected()) select(next.dataset.sel); // with a pane open the arrows walk the records
      }
      return;
    }
    const h = ev.target.matches?.('.split-handle') ? ev.target : null; if (!h) return;
    const cur = +h.getAttribute('aria-valuenow'); const step = ev.shiftKey ? 64 : 16;
    const to = ev.key === 'ArrowLeft' ? cur + step : ev.key === 'ArrowRight' ? cur - step : ev.key === 'Home' ? MIN : ev.key === 'End' ? MAX : ev.key === 'Enter' ? DEF : null;
    if (to == null) return;
    ev.preventDefault(); setWidth(h, to);
  });
  const setWidth = (h, n) => { n = keepWidth(n); h.closest('.split').style.setProperty('--pane-w', n + 'px'); h.setAttribute('aria-valuenow', n); h.setAttribute('aria-valuetext', n + ' pixels wide'); };
  document.addEventListener('dblclick', (ev) => { const h = ev.target.closest?.('.split-handle'); if (h) setWidth(h, DEF); });
  document.addEventListener('pointerdown', (ev) => {
    const h = ev.target.closest?.('.split-handle'); if (!h || ev.button !== 0) return;
    ev.preventDefault(); h.focus(); h.setPointerCapture(ev.pointerId); h.classList.add('drag');
    const box = h.closest('.split').getBoundingClientRect();
    const move = (e) => setWidth(h, box.right - e.clientX - 12);
    const stop = () => { h.classList.remove('drag'); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', stop); h.removeEventListener('pointercancel', stop); };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', stop); h.addEventListener('pointercancel', stop);
  });
  // The narrow drawer's own close paths (Escape, the backdrop) go through its _dismiss; nothing else to listen for here.
  window.matchMedia('(max-width: 768px)').addEventListener?.('change', () => { if (selected()) window.dispatchEvent(new HashChangeEvent('hashchange')); });
}
