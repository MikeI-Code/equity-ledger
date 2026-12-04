// Ownership graphics, drawn as SVG strings with no library. Pure functions (they run in Node tests too) plus
// installViz(), which wires the pointer and keyboard behaviour once per page.
//
// One scale, three line conventions, used by every graphic here and in the tables:
//   solid fill      = issued shares (grey for common, blue for preferred, deeper blue for later classes)
//   hatched fill    = granted but not yet exercised (options, RSUs, warrants)
//   dashed outline  = reserved and unissued (the free part of the option pool)
// The vermilion index line is the only accent: it marks the point being read.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Math.round(n).toLocaleString('en-US');
const pc = (x, d = 2) => (x * 100).toFixed(d) + '%';
const f = (n) => +n.toFixed(3);
// class (and, for the hatch, the pattern) of one kind of security. The pattern is set as an attribute so it resolves in this document.
const kd = (k, extra = '') => `class="${extra}vz-${k}"${k === 'opt' ? ' fill="url(#vz-hatch)"' : ''}`;

// Fill patterns, defined once per page (the shell puts this next to the content).
export const vizDefs = () => `<svg class="vz-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>
  <pattern id="vz-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="vz-hatch-bg" width="5" height="5"/><line class="vz-hatch-ln" x1="0" y1="0" x2="0" y2="5"/></pattern>
  <pattern id="vz-hatch-pref" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="vz-hatch-bg" width="5" height="5"/><line class="vz-hatch-ln pref" x1="0" y1="0" x2="0" y2="5"/></pattern></defs></svg>`;

// The key that explains the three conventions. Shown with every ownership graphic.
export const vizKey = (kinds = ['common', 'pref', 'opt', 'pool']) => {
  const L = { common: 'Common, issued', pref: 'Preferred, issued', opt: 'Granted, unexercised', pool: 'Reserved, unissued' };
  return `<ul class="vz-key" aria-label="Key">${kinds.map(k => `<li><svg width="18" height="10" aria-hidden="true"><rect ${kd(k === 'pref' ? 'pref-1' : k)} x=".5" y=".5" width="17" height="9" rx="1"/></svg>${L[k]}</li>`).join('')}</ul>`;
};

const TICKS = Array.from({ length: 41 }, (_, i) => i * 2.5);

// ---------- the gauge: 100% of fully diluted ownership on one calibrated scale ----------
// segments: [{ id, name, href?, value, parts: [{ k: 'common'|'pref-1'..'pref-4'|'opt'|'pool', v, name }], note? }]
// They are laid end to end in the order given; total is the full scale (fully diluted shares).
export function gauge({ segments, total, title = 'Fully diluted ownership', unit = 'shares', idle = null }) {
  const T = total || 1; let acc = 0;
  const top = 26, h = 46, H = top + h + 30;
  const segs = segments.filter(s => s.value > 0).map(s => { const x = acc / T; acc += s.value; return { ...s, x, w: s.value / T }; });
  const body = segs.map((s, i) => {
    let px = s.x;
    const parts = s.parts.filter(p => p.v > 0).map(p => { const r = `<rect ${kd(p.k)} x="${f(px * 100)}%" y="${top}" width="${f(p.v / T * 100)}%" height="${h}"/>`; px += p.v / T; return r; }).join('');
    const detail = s.parts.filter(p => p.v > 0).map(p => `${p.name} ${num(p.v)}`).join(' · ');
    const tag = s.href ? 'a' : 'g';
    return `<${tag} class="gauge-seg" ${s.href ? `href="${esc(s.href)}"` : 'tabindex="0" role="img"'} data-seg="${esc(s.id)}" data-i="${i}" data-x="${f(s.x)}" data-w="${f(s.w)}" data-name="${esc(s.name)}" data-val="${num(s.value)} ${unit}" data-pct="${pc(s.w)}" data-detail="${esc(s.note || detail)}" aria-label="${esc(s.name)}: ${pc(s.w)}, ${num(s.value)} ${unit}">${parts}<rect class="gauge-hit" x="${f(s.x * 100)}%" y="0" width="${f(s.w * 100)}%" height="${H}"/></${tag}>`;
  }).join('');
  // 2px surface gaps between holders, so neighbours never rely on colour to be told apart
  const gaps = segs.slice(1).map(s => `<line class="vz-gap" x1="${f(s.x * 100)}%" x2="${f(s.x * 100)}%" y1="${top - 1}" y2="${top + h + 1}"/>`).join('');
  const ticks = TICKS.map(t => `<line class="gauge-tick${t % 25 === 0 ? ' major' : t % 5 === 0 ? ' mid' : ''}" x1="${t}%" x2="${t}%" y1="${t % 25 === 0 ? top - 12 : t % 5 === 0 ? top - 7 : top - 4}" y2="${top - 2}"/>`).join('');
  const tickLabels = [0, 25, 50, 75, 100].map(t => `<text class="gauge-num" x="${t}%" y="9" text-anchor="${t === 0 ? 'start' : t === 100 ? 'end' : 'middle'}" dx="${t === 0 ? 0 : t === 100 ? 0 : 0}">${t}</text>`).join('');
  // Names sit under the segments wide enough to carry them; the rest are read with the index line.
  const labels = segs.filter(s => s.w >= 0.055).map(s => `<svg class="gauge-lab" x="${f(s.x * 100)}%" y="${top + h + 6}" width="${f(s.w * 100)}%" height="24"><text class="gauge-name" x="1" y="10">${esc(s.name)}</text><text class="gauge-pct" x="1" y="22">${pc(s.w, 1)}</text></svg>`).join('');
  const idleRead = idle || { name: title, pct: '100%', val: `${num(total)} ${unit}`, detail: `${segs.length} position${segs.length === 1 ? '' : 's'} on the scale` };
  return `<figure class="gauge" data-gauge data-idle='${esc(JSON.stringify(idleRead))}'>
  <figcaption class="gauge-read" aria-live="polite"><span class="gr-pct" data-gr="pct">${esc(idleRead.pct)}</span><span class="gr-main"><b data-gr="name">${esc(idleRead.name)}</b><span data-gr="val">${esc(idleRead.val)}</span></span><span class="gr-detail" data-gr="detail">${esc(idleRead.detail)}</span></figcaption>
  <svg class="gauge-svg" width="100%" height="${H}" role="group" aria-label="${esc(title)}: each holder's position on a scale from 0 to 100 percent">
    ${ticks}${tickLabels}<line class="gauge-base" x1="0" x2="100%" y1="${top - 1.5}" y2="${top - 1.5}"/>
    ${body}${gaps}${labels}
    <g class="gauge-index" aria-hidden="true"><line x1="0" x2="0" y1="12" y2="${top + h + 4}"/><path d="M-4 12h8l-4 5z"/><text class="gauge-at" x="0" y="-4" text-anchor="middle" data-gr="at"></text></g>
  </svg></figure>`;
}

// A row-sized reading of the same scale: where one holder's stake sits between 0 and 100%.
export const positionBar = (start, width, kind = 'common') => `<svg class="pos" width="112" height="12" aria-hidden="true"><line class="pos-track" x1="0" x2="100%" y1="6" y2="6"/><line class="pos-end" x1=".5" x2=".5" y1="2" y2="10"/><line class="pos-end" x1="111.5" x2="111.5" y1="2" y2="10"/><rect ${kd(kind)} x="${f(start * 100)}%" y="2" width="${f(Math.max(width * 100, 1.2))}%" height="8"/></svg>`;

// ---------- strata: how the layers of ownership were laid down over time ----------
// points: [{ date, label, values: { layerId: shares }, total }] in date order (one per day something changed)
// layers: [{ id, name, k }] bottom first (the oldest holder is the lowest stratum)
// marks:  [{ date, label }] financings to name on the time axis
export function strata({ points, layers, marks = [], asOf, today }) {
  if (!points.length) return '';
  const day = (d) => Date.parse(d + 'T00:00:00Z') / 864e5;
  const t0 = day(points[0].date), tEnd = Math.max(day(asOf || points[points.length - 1].date), day(points[points.length - 1].date));
  const span = Math.max(1, tEnd - t0), lead = span * 0.012;       // a little room before the first layer
  const X = (d) => ((day(d) - t0 + lead) / (span + lead)) * 1000;
  const xs = points.map(p => X(p.date));
  // cumulative tops per point, as a share of that day's fully diluted total
  const stack = points.map(p => { let a = 0; const T = p.total || 1; return layers.map(l => { const lo = a; a += (p.values[l.id] || 0) / T; return [lo, a]; }); });
  const Y = (v) => f(1000 - v * 1000);
  const edge = (li, which) => { // the stepped line along a layer's top (1) or bottom (0), left to right
    const pts = [];
    points.forEach((_, i) => {
      const v = stack[i][li][which];
      if (i === 0) pts.push([xs[0], v]);
      else { const r = Math.min(7, (xs[i] - xs[i - 1]) / 2); pts.push([xs[i] - r, stack[i - 1][li][which]], [xs[i], v]); }
    });
    pts.push([1000, stack[points.length - 1][li][which]]);
    return pts;
  };
  const shapes = layers.map((l, li) => {
    const topE = edge(li, 1), botE = edge(li, 0).reverse();
    const d = 'M' + [...topE, ...botE].map(([x, v]) => `${f(x)} ${Y(v)}`).join('L') + 'Z';
    return `<path ${kd(l.k, 'strata-layer ')} data-layer="${esc(l.id)}" d="${d}"/>`;
  }).join('');
  const last = stack[stack.length - 1];
  const seen = []; // name the financings along the time axis, skipping any that would collide
  const axis = marks.filter(m => day(m.date) >= t0 && day(m.date) <= tEnd).map(m => {
    const x = X(m.date) / 10; if (seen.some(s => Math.abs(s - x) < 13)) return ''; seen.push(x);
    return `<button type="button" class="strata-mark${m.date === asOf ? ' on' : ''}" style="left:${f(x)}%" data-asof-set="${esc(m.date)}" title="Read the table as of ${esc(m.date)}"><b>${esc(m.label)}</b><span>${esc(m.date)}</span></button>`;
  }).join('');
  const lines = points.map((p, i) => `<line class="strata-step" x1="${f(xs[i])}" x2="${f(xs[i])}" y1="0" y2="1000"/>`).join('');
  const names = layers.map((l, li) => { const [lo, hi] = last[li]; const hgt = hi - lo; if (hgt < 0.045) return ''; return `<li style="top:${f((1 - (lo + hi) / 2) * 100)}%"><b>${esc(l.name)}</b><span>${pc(hgt, 1)}</span></li>`; }).join('');
  const hidden = layers.filter((l, li) => { const h2 = last[li][1] - last[li][0]; return h2 > 0 && h2 < 0.045; }).length;
  const payload = { t0: t0 - lead, span: span + lead, pts: points.map((p, i) => ({ d: p.date, l: p.label || '', x: f(xs[i] / 10), v: layers.map((l, li) => f(stack[i][li][1] - stack[i][li][0])) })), names: layers.map(l => l.name), kinds: layers.map(l => l.k) };
  const now = points[points.length - 1];
  return `<figure class="strata" data-strata='${esc(JSON.stringify(payload))}'>
  <figcaption class="strata-read" aria-live="polite"><span class="sr-date" data-st="date">${esc(asOf || now.date)}</span><span class="sr-label" data-st="label">${esc(asOf && today && asOf !== today ? 'The table as it stood on this day' : 'Move across the chart to read any day. Click to set the as-of date.')}</span><span class="sr-rows" data-st="rows"></span></figcaption>
  <div class="strata-frame">
    <ol class="strata-y" aria-hidden="true"><li>100</li><li>75</li><li>50</li><li>25</li><li>0</li></ol>
    <div class="strata-plot" data-strata-plot>
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" role="img" aria-label="Ownership over time as stacked layers, oldest holder at the bottom. ${layers.length} layers across ${points.length} dated changes.">
        ${shapes}${[250, 500, 750].map(y => `<line class="strata-grid" x1="0" x2="1000" y1="${y}" y2="${y}"/>`).join('')}${lines}
      </svg>
      <i class="strata-cross" aria-hidden="true"></i>
    </div>
    <ul class="strata-names" aria-hidden="true">${names}${hidden ? `<li class="more" style="top:100%"><span>+${hidden} thinner layer${hidden === 1 ? '' : 's'}</span></li>` : ''}</ul>
    <div class="strata-axis">${axis}</div>
  </div></figure>`;
}

// ---------- behaviour ----------
let installed = false;
export function installViz() {
  if (installed || typeof document === 'undefined') return; installed = true;
  const set = (root, key, text) => { const el = root.querySelector(`[data-gr="${key}"]`); if (el && el.textContent !== text) el.textContent = text; };
  const rowsFor = (id) => document.querySelectorAll(`tr[data-holder="${CSS.escape(id)}"]`);
  function readGauge(g, seg, at) {
    g.querySelectorAll('.gauge-seg.on').forEach(x => x.classList.remove('on'));
    document.querySelectorAll('tr.vz-on').forEach(x => x.classList.remove('vz-on'));
    const idx = g.querySelector('.gauge-index');
    if (!seg) {
      g.classList.remove('reading');
      const idle = JSON.parse(g.dataset.idle || '{}');
      set(g, 'pct', idle.pct || ''); set(g, 'name', idle.name || ''); set(g, 'val', idle.val || ''); set(g, 'detail', idle.detail || '');
      return;
    }
    g.classList.add('reading'); seg.classList.add('on');
    set(g, 'pct', seg.dataset.pct); set(g, 'name', seg.dataset.name); set(g, 'val', seg.dataset.val); set(g, 'detail', seg.dataset.detail);
    const w = g.querySelector('.gauge-svg').getBoundingClientRect().width;
    const p = at == null ? (+seg.dataset.x + +seg.dataset.w / 2) : at;
    idx.style.transform = `translateX(${(p * w).toFixed(1)}px)`;
    const label = idx.querySelector('text'); label.textContent = (p * 100).toFixed(1);
    label.setAttribute('text-anchor', p > 0.97 ? 'end' : p < 0.03 ? 'start' : 'middle');
    rowsFor(seg.dataset.seg).forEach(r => r.classList.add('vz-on'));
  }
  document.addEventListener('pointermove', (ev) => {
    const g = ev.target.closest?.('[data-gauge]');
    if (g) {
      const svg = g.querySelector('.gauge-svg'); const r = svg.getBoundingClientRect();
      if (ev.clientY < r.top || ev.clientY > r.bottom) return;
      const p = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      const seg = [...g.querySelectorAll('.gauge-seg')].find(s => p >= +s.dataset.x && p <= +s.dataset.x + +s.dataset.w);
      readGauge(g, seg || null, p);
      return;
    }
    const plot = ev.target.closest?.('[data-strata-plot]');
    if (plot) readStrata(plot, ev.clientX);
  });
  document.addEventListener('pointerout', (ev) => {
    const g = ev.target.closest?.('[data-gauge]');
    if (g && !g.contains(ev.relatedTarget)) readGauge(g, null);
    const plot = ev.target.closest?.('[data-strata-plot]');
    if (plot && !plot.contains(ev.relatedTarget)) plot.closest('.strata').classList.remove('reading');
  });
  document.addEventListener('focusin', (ev) => { const s = ev.target.closest?.('.gauge-seg'); if (s) readGauge(s.closest('[data-gauge]'), s); });
  document.addEventListener('focusout', (ev) => { const s = ev.target.closest?.('.gauge-seg'); if (s && !ev.relatedTarget?.closest?.('.gauge-seg')) readGauge(s.closest('[data-gauge]'), null); });
  // arrow keys walk the scale
  document.addEventListener('keydown', (ev) => {
    const s = ev.target.closest?.('.gauge-seg'); if (!s || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
    const all = [...s.closest('[data-gauge]').querySelectorAll('.gauge-seg')]; const i = all.indexOf(s);
    const next = ev.key === 'Home' ? all[0] : ev.key === 'End' ? all[all.length - 1] : all[i + (ev.key === 'ArrowRight' ? 1 : -1)];
    if (next) { ev.preventDefault(); next.focus(); }
  });
  // a table row lights its place on the scale, and the other way round
  document.addEventListener('mouseover', (ev) => {
    const tr = ev.target.closest?.('tr[data-holder]'); if (!tr) return;
    const g = document.querySelector('[data-gauge]'); if (!g) return;
    const seg = g.querySelector(`.gauge-seg[data-seg="${CSS.escape(tr.dataset.holder)}"]`);
    if (seg && !seg.classList.contains('on')) readGauge(g, seg);
  });
  document.addEventListener('mouseout', (ev) => {
    const tr = ev.target.closest?.('tr[data-holder]'); if (!tr || tr.contains(ev.relatedTarget)) return;
    const g = document.querySelector('[data-gauge]'); if (g && !ev.relatedTarget?.closest?.('tr[data-holder]')) readGauge(g, null);
  });

  function readStrata(plot, clientX) {
    const fig = plot.closest('.strata'); const d = fig._d || (fig._d = JSON.parse(fig.dataset.strata));
    const r = plot.getBoundingClientRect(); const xp = Math.min(100, Math.max(0, (clientX - r.left) / r.width * 100));
    let i = -1; d.pts.forEach((p, n) => { if (p.x <= xp + 0.01) i = n; });
    const q = (k) => fig.querySelector(`[data-st="${k}"]`);
    plot.style.setProperty('--cx', xp + '%');
    if (i < 0) { fig.classList.remove('reading'); return null; }
    fig.classList.add('reading');
    const date = new Date((d.t0 + xp / 100 * d.span) * 864e5).toISOString().slice(0, 10);
    const p = d.pts[i]; fig._date = date < p.d ? p.d : date;
    q('date').textContent = fig._date; q('label').textContent = p.l ? `Since ${p.d}: ${p.l}` : `Unchanged since ${p.d}`;
    const top = p.v.map((v, n) => [v, n]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 5);
    q('rows').innerHTML = top.map(([v, n]) => `<span><i class="vz-chip vz-${esc(d.kinds[n])}"></i>${esc(d.names[n])} <b>${(v * 100).toFixed(1)}%</b></span>`).join('');
    return fig._date;
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-asof-set]');
    const plot = !b && ev.target.closest?.('[data-strata-plot]');
    const date = b ? b.dataset.asofSet : plot ? readStrata(plot, ev.clientX) : null;
    if (date) (b || plot).dispatchEvent(new CustomEvent('asof', { bubbles: true, detail: date }));
  });
}
