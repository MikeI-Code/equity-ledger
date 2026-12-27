// The Valuation page: method picker, inputs, results with charts, and the actions (save a run, draft report, appraiser
// package, record as a fair market value). Everything it shows says these are draft estimates, never a 409A valuation.
// The page keeps its working state here; company data is only touched by saving a run, recording a value or tracking revenue.
import { deriveState, fmvAt, fmvExpiry, uid } from './model.js';
import * as V from './valuation.js';
import { valuationReportHtml } from './valuationReport.js';
import { zipStore } from './zipWrite.js';
import { sayWhenSaved } from './saveOutcome.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n, d = 0) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const ps = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const pc = (x, d = 2) => (Number(x) * 100).toFixed(d) + '%';
const num = (n) => Math.round(n).toLocaleString('en-US');
const kpi = (l, v, small = '') => `<div class="kpi"><span>${l}</span><b>${v}</b>${small ? `<small class="muted">${small}</small>` : ''}</div>`;
const pctIn = (v) => V.roundTo(+v / 100, 6);

const vs = { key: '', inputs: null, result: null, error: '', savedId: null, label: '', includeEin: false, tab: 'results' };
export function resetValuationUi() { vs.key = ''; vs.inputs = null; vs.result = null; vs.error = ''; vs.savedId = null; vs.label = ''; }

function ensure(ctx) {
  const key = ctx.data.company.name + '|' + ctx.asOf;
  if (vs.key !== key || !vs.inputs) {
    vs.key = key;
    const st = deriveState(ctx.data, ctx.asOf);
    vs.inputs = V.defaultInputs(ctx.data, st, ctx.asOf); vs.savedId = null; vs.label = '';
    compute(ctx);
  }
}
function compute(ctx) {
  vs.savedId = null;
  try { vs.result = V.runValuation(ctx.data, deriveState(ctx.data, vs.inputs.asOf), vs.inputs); vs.error = ''; }
  catch (e) { vs.result = null; vs.error = e instanceof V.ValuationError ? e.message : 'Could not complete this estimate: ' + (e?.message || e); }
}

// ------------------------------------------------------------------ the form
function readForm(f) {
  const prev = vs.inputs, inp = { ...prev };
  const el = (k) => f.elements[k];
  const nn = (x) => (x === '' || x == null ? NaN : +x);
  const val = (k, old, conv = nn) => (el(k) ? conv(el(k).value) : old);
  const pcv = (x) => pctIn(nn(x));
  inp.asOf = el('asOf') && V.isYmd(el('asOf').value) ? el('asOf').value : prev.asOf;
  inp.method = el('method') && el('method').value ? el('method').value : prev.method;
  inp.term = val('term', prev.term); inp.volatility = val('volatility', prev.volatility, pcv); inp.riskFree = val('riskFree', prev.riskFree, pcv);
  inp.dividendYield = val('dividendYield', prev.dividendYield, (x) => pctIn(nn(x) || 0));
  inp.safes = el('safes') ? (el('safes').checked ? 'include' : 'exclude') : prev.safes;
  inp.backsolve = { classId: el('bsClass') ? el('bsClass').value : prev.backsolve.classId, price: val('bsPrice', prev.backsolve.price) };
  inp.equityValue = val('equityValue', prev.equityValue);
  if (el('s0_name')) {
    const rows = [];
    for (let i = 0; el(`s${i}_name`); i++) rows.push({ name: el(`s${i}_name`).value, type: el(`s${i}_type`).value, probability: pcv(el(`s${i}_prob`).value), years: nn(el(`s${i}_years`).value), exitValue: nn(el(`s${i}_exit`).value) });
    inp.pwerm = { ...prev.pwerm, scenarios: rows };
  }
  inp.pwerm = { ...inp.pwerm, discountRate: val('discountRate', inp.pwerm.discountRate, pcv) };
  inp.hybrid = { weightPwerm: val('weightPwerm', prev.hybrid.weightPwerm, pcv) };
  inp.dlom = { method: el('dlomMethod') ? el('dlomMethod').value : prev.dlom.method, manualPct: val('dlomManual', prev.dlom.manualPct, (x) => pctIn(nn(x) || 0)) };
  if (el('esApproach')) inp.earlyStage = { approach: el('esApproach').value, netAssets: Number.isFinite(nn(el('netAssets').value)) ? nn(el('netAssets').value) : null, capitalInvested: Number.isFinite(nn(el('capitalInvested').value)) ? nn(el('capitalInvested').value) : null };
  if (el('navAssets') || el('a0_type')) {
    const rows = [];
    for (let i = 0; el(`a${i}_type`); i++) {
      const inc = el(`a${i}_inc`) ? el(`a${i}_inc`).value : 'default';
      rows.push({ type: el(`a${i}_type`).value, description: el(`a${i}_desc`).value, amount: nn(el(`a${i}_amt`).value), include: inc === 'include' ? true : inc === 'exclude' ? false : undefined,
        ...(el(`a${i}_filed`) ? { filedDate: el(`a${i}_filed`).value, nonprovisionalFiled: !!(el(`a${i}_np`) && el(`a${i}_np`).checked) } : {}) });
    }
    inp.assetApproach = { totalAssets: el('navAssets') ? (Number.isFinite(nn(el('navAssets').value)) ? nn(el('navAssets').value) : null) : prev.assetApproach.totalAssets, totalLiabilities: el('navLiab') ? (Number.isFinite(nn(el('navLiab').value)) ? nn(el('navLiab').value) : null) : prev.assetApproach.totalLiabilities, schedule: rows };
  }
  if (el('mulOn')) {
    const cc = { multiple: null, dcf: null };
    if (el('mulOn').checked) cc.multiple = { metric: el('mulMetric').value, metricValue: nn(el('mulValue').value), multiple: nn(el('mulMultiple').value), netDebt: nn(el('mulDebt').value) || 0 };
    if (el('dcfOn').checked) cc.dcf = { cashFlows: String(el('dcfFlows').value || '').split(/[,\s;]+/).filter(Boolean).map(Number), discountRate: pcv(el('dcfRate').value), terminal: el('dcfTerm').value === 'multiple' ? { type: 'multiple', multiple: nn(el('dcfMult').value) } : { type: 'growth', rate: pcv(el('dcfGrowth').value) }, netDebt: nn(el('dcfDebt').value) || 0 };
    inp.crossChecks = cc;
  }
  if (el('runLabel')) vs.label = el('runLabel').value;
  if (el('includeEin')) vs.includeEin = el('includeEin').checked;
  return inp;
}
export function onFormChange(ctx, form) {
  const before = vs.inputs.asOf;
  vs.inputs = readForm(form);
  if (vs.inputs.asOf !== before) { const st = deriveState(ctx.data, vs.inputs.asOf); const keep = { ...V.defaultInputs(ctx.data, st, vs.inputs.asOf), term: vs.inputs.term, volatility: vs.inputs.volatility, riskFree: vs.inputs.riskFree, dlom: vs.inputs.dlom, method: vs.inputs.method, assetApproach: vs.inputs.assetApproach, earlyStage: vs.inputs.earlyStage }; vs.inputs = keep; }
  compute(ctx);
}
const field = (label, input, help = '') => `<label>${label}${help ? ` <span class="muted">${help}</span>` : ''}${input}</label>`;
const numIn = (name, value, o = '') => `<input name="${name}" type="number" step="any" value="${value == null || Number.isNaN(value) ? '' : esc(value)}" ${o}>`;

function methodCards(ctx) {
  const st = deriveState(ctx.data, vs.inputs.asOf);
  const av = V.availableMethods(ctx.data, st, vs.inputs.asOf);
  const blurb = {
    'opm-backsolve': 'Finds the total equity value implied by the latest preferred round price, then splits it across classes. The usual choice when a priced round exists.',
    'opm-forward': 'You enter the total equity value; the model splits it across classes and options with the same breakpoints.',
    pwerm: 'Value in a few exit scenarios (sale, IPO, wind-down), discounted back and weighted by how likely you think each is.',
    hybrid: 'A weighted mix of PWERM and the OPM backsolve, common when an exit is likely but not certain.',
    'asset-approach': 'For companies with no revenue yet: total assets less total liabilities is the equity value, which is then split across the securities (or divided by the fully diluted common shares if there is only common stock).',
    'early-stage': 'For companies with only common stock and no priced round. Shows a cost or asset indication and what is needed to do more.',
  };
  return `<div class="val-methods" role="radiogroup" aria-label="Method">${av.map(m => `<label class="val-method${vs.inputs.method === m.id ? ' on' : ''}${m.ok ? '' : ' off'}"><input type="radio" name="method" value="${esc(m.id)}" ${vs.inputs.method === m.id ? 'checked' : ''} ${m.ok ? '' : 'disabled'}><b>${esc(m.name)}</b><span>${esc(m.ok ? blurb[m.id] : m.why)}</span></label>`).join('')}</div>`;
}
function scenarioRows(inp) {
  const rows = inp.pwerm.scenarios;
  const total = rows.reduce((a, s) => a + (Number.isFinite(s.probability) ? s.probability : 0), 0);
  return `<div class="scroll"><table class="val-scn"><thead><tr><th>Scenario</th><th>Type</th><th class="r">Probability %</th><th class="r">Years away</th><th class="r">Exit value ($)</th><th></th></tr></thead><tbody>
  ${rows.map((s, i) => `<tr><td><input name="s${i}_name" value="${esc(s.name)}" aria-label="Scenario ${i + 1} name"></td><td><select name="s${i}_type" aria-label="Scenario ${i + 1} type">${Object.entries(V.SCENARIO_TYPES).map(([k, l]) => `<option value="${k}" ${s.type === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>
  <td class="r"><input name="s${i}_prob" type="number" step="any" value="${V.roundTo(s.probability * 100, 4)}" aria-label="Scenario ${i + 1} probability"></td><td class="r"><input name="s${i}_years" type="number" step="any" value="${s.years}" aria-label="Scenario ${i + 1} years"></td><td class="r"><input name="s${i}_exit" type="number" step="any" value="${esc(s.exitValue)}" aria-label="Scenario ${i + 1} exit value"></td>
  <td><button type="button" class="btn ghost small" data-act="val-scn-del" data-i="${i}" ${rows.length < 2 ? 'disabled' : ''}>Remove</button></td></tr>`).join('')}
  </tbody><tfoot><tr><td colspan="2"><button type="button" class="btn small" data-act="val-scn-add">Add a scenario</button></td><td class="r ${Math.abs(total - 1) > 1e-6 ? 'neg' : ''}">${V.roundTo(total * 100, 4)}% ${Math.abs(total - 1) > 1e-6 ? '(must be 100%)' : ''}</td><td colspan="3"></td></tr></tfoot></table></div>`;
}
function assetInputsHtml(ctx, inp) {
  const a = inp.assetApproach, sched = a.schedule || [];
  const R = (() => { try { return V.resolveAssetSchedule(sched, inp.asOf); } catch { return null; } })();
  const typeOpts = (cur) => Object.entries(V.ASSET_LINE_TYPES).map(([k, t]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${esc(t.label)}</option>`).join('');
  const rows = sched.map((l, i) => {
    const t = V.ASSET_LINE_TYPES[l.type] || V.ASSET_LINE_TYPES['other-asset'], r = R && R.rows[i];
    const inc = l.include === true ? 'include' : l.include === false ? 'exclude' : 'default';
    const def = r ? (r.defaultIncluded ? 'included' : 'excluded') : (t.include ? 'included' : 'excluded');
    return `<tr><td><select name="a${i}_type" aria-label="Line ${i + 1} type">${typeOpts(l.type)}</select></td>
    <td><input name="a${i}_desc" value="${esc(l.description || '')}" aria-label="Line ${i + 1} description">${l.type === 'provisional-patent' ? `<br><small class="muted">Filed</small> <input name="a${i}_filed" type="date" value="${esc(l.filedDate || '')}" aria-label="Line ${i + 1} filing date"> <label class="check"><input type="checkbox" name="a${i}_np" ${l.nonprovisionalFiled ? 'checked' : ''}> nonprovisional filed</label>` : ''}<br><small class="muted">${esc(r ? r.note : t.note)}</small></td>
    <td class="r"><input name="a${i}_amt" type="number" step="any" min="0" value="${l.amount == null || Number.isNaN(l.amount) ? '' : esc(l.amount)}" aria-label="Line ${i + 1} amount" title="${esc(t.amountHelp)}"></td>
    <td><select name="a${i}_inc" aria-label="Line ${i + 1} treatment"><option value="default" ${inc === 'default' ? 'selected' : ''}>Default (${def})</option><option value="include" ${inc === 'include' ? 'selected' : ''}>Include</option><option value="exclude" ${inc === 'exclude' ? 'selected' : ''}>Exclude</option></select></td>
    <td><button type="button" class="btn ghost small" data-act="val-asset-del" data-i="${i}">Remove</button></td></tr>`;
  }).join('');
  return `<h3>Asset approach: net asset value</h3><div class="notice">Equity value is total assets minus total liabilities, at fair value from your books. ${sched.length ? 'The schedule below replaces the two totals.' : 'Enter two totals, or list line items in the schedule.'}</div>
  <div class="grid-form">${sched.length ? '' : field('Total assets ($)', numIn('navAssets', a.totalAssets), 'at fair value') + field('Total liabilities ($)', numIn('navLiab', a.totalLiabilities), 'everything the company owes')}</div>
  <details class="val-cc" ${sched.length ? 'open' : ''}><summary>Asset schedule (optional): list assets and liabilities line by line</summary>
  <p class="muted">${esc(V.ASSET_SCHEDULE_NOTE)}</p>
  ${sched.length ? `<div class="scroll"><table class="val-scn"><thead><tr><th>Type</th><th>Description and note</th><th class="r">Amount ($)</th><th>Treatment</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>${R ? `<p>Included assets ${money(R.totalAssets)} less included liabilities ${money(R.totalLiabilities)} = <b>${money(R.totalAssets - R.totalLiabilities)}</b></p>${R.warnings.map(w => `<p class="notice" role="alert">${esc(w)}</p>`).join('')}` : ''}` : ''}
  <div class="row">${Object.entries(V.ASSET_LINE_TYPES).map(([k, t]) => `<button type="button" class="btn small" data-act="val-asset-add" data-type="${k}">Add: ${esc(t.label)}</button>`).join(' ')}</div></details>`;
}
function inputsHtml(ctx) {
  const inp = vs.inputs, m = inp.method, st = deriveState(ctx.data, inp.asOf);
  const prefs = ctx.data.classes.filter(c => c.kind === 'preferred');
  const opmish = m === 'opm-backsolve' || m === 'opm-forward' || m === 'hybrid';
  const parts = [];
  parts.push(`<div class="grid-form">${field('Valuation date', `<input name="asOf" type="date" value="${esc(inp.asOf)}" required>`, 'the cap table is read as of this day')}</div>`);
  if (m !== 'early-stage') parts.push(`<h3>Market assumptions</h3><div class="grid-form">
    ${field('Years to exit (term)', numIn('term', inp.term, 'min="0.25" max="30"'), 'typically 2 to 5')}
    ${field('Volatility % a year', numIn('volatility', V.roundTo(inp.volatility * 100, 4), 'min="1"'), 'of the equity, from public companies in the same line of business; early-stage ones often run 50 to 90')}
    ${field('Risk-free rate % a year', numIn('riskFree', V.roundTo(inp.riskFree * 100, 4)), 'a Treasury yield matching the term')}
    ${field('Dividend yield %', numIn('dividendYield', V.roundTo((inp.dividendYield || 0) * 100, 4), 'min="0"'), 'used only in the marketability discount; usually 0')}
    </div>`);
  if (m === 'opm-backsolve' || m === 'hybrid') {
    const r = V.latestPricedRound(ctx.data, inp.asOf);
    parts.push(`<h3>Round to back-solve from</h3><div class="grid-form">
    ${field('Preferred class', `<select name="bsClass">${prefs.map(c => `<option value="${esc(c.id)}" ${inp.backsolve.classId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`, r ? `latest round: ${esc(r.className)}, ${esc(r.date)}` : '')}
    ${field('Price per share ($)', numIn('bsPrice', inp.backsolve.price, 'min="0"'), 'what investors paid; the model finds the equity value at which this class is worth exactly this')}
    </div>`);
  }
  if (m === 'opm-forward') parts.push(`<h3>Total equity value</h3><div class="grid-form">${field('Equity value ($)', numIn('equityValue', inp.equityValue, 'min="1"'), 'what you believe the whole company is worth today, before splitting among holders')}</div>`);
  if (m === 'pwerm' || m === 'hybrid') parts.push(`<h3>Exit scenarios</h3><p class="muted">Probabilities must add up to 100%. A sale or wind-down is paid out by the preferences in your charter (the same engine as the Exit payout page); an IPO assumes every preferred class converts. Exit values are what stockholders receive, after debt and costs.</p><div class="grid-form">${field('Discount rate % a year', numIn('discountRate', V.roundTo(inp.pwerm.discountRate * 100, 4)), 'a venture-style rate for the risk of getting to each exit; often 20 to 40 for early stages')}</div>${scenarioRows(inp)}`);
  if (m === 'hybrid') parts.push(`<div class="grid-form">${field('Weight on PWERM %', numIn('weightPwerm', V.roundTo(inp.hybrid.weightPwerm * 100, 4), 'min="0" max="100"'), `the rest (${V.roundTo((1 - inp.hybrid.weightPwerm) * 100, 4)}%) goes to the OPM backsolve`)}</div>`);
  if (m === 'early-stage') {
    const es = V.earlyStage(ctx.data, st, { asOf: inp.asOf, ...inp.earlyStage });
    parts.push(`<h3>Early-stage path (no priced round)</h3><div class="notice"><b>Why not a backsolve?</b> ${esc(es.reasons[0] || 'This company has a priced round, so a market-based method is usually better.')}</div>
    <div class="grid-form">${field('Approach', `<select name="esApproach"><option value="net-assets" ${inp.earlyStage.approach === 'net-assets' ? 'selected' : ''}>Asset approach: net assets</option><option value="capital-invested" ${inp.earlyStage.approach === 'capital-invested' ? 'selected' : ''}>Cost approach: capital invested</option></select>`)}
    ${field('Net assets ($)', numIn('netAssets', inp.earlyStage.netAssets), 'assets less liabilities at fair value, from your books')}
    ${field('Capital invested ($)', numIn('capitalInvested', inp.earlyStage.capitalInvested), `leave blank to use what the records show (${money(es.approaches[1].equityValue)})`)}</div>
    <p><b>What is needed to do more than this:</b></p><ul>${es.needed.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`);
  }
  if (m === 'asset-approach') parts.push(assetInputsHtml(ctx, inp));
  parts.push(`<h3>Marketability discount</h3><div class="grid-form">
    ${field('Model', `<select name="dlomMethod">${Object.entries(V.DLOM_METHODS).map(([k, l]) => `<option value="${k}" ${inp.dlom.method === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, m === 'early-stage' ? 'optional here; the asset and cost approaches are usually not discounted' : 'both models are shown in the results')}
    ${inp.dlom.method === 'manual' || m === 'early-stage' ? field('Discount % (when you enter one)', numIn('dlomManual', V.roundTo((inp.dlom.manualPct || 0) * 100, 4), 'min="0" max="99"')) : ''}</div>`);
  if (opmish) parts.push(`<label class="check"><input type="checkbox" name="safes" ${inp.safes === 'include' ? 'checked' : ''}> Include outstanding SAFEs and notes <span class="muted">(as a claim for the purchase amount that converts at its cap when that pays more)</span></label>`);
  const cc = inp.crossChecks;
  parts.push(`<details class="val-cc" ${cc.multiple || cc.dcf ? 'open' : ''}><summary>Cross-checks (optional): a market multiple and a simple discounted cash flow</summary>
    <p class="muted">These are indications of total equity value that you supply. They are shown next to the result, never mixed into it.</p>
    <label class="check"><input type="checkbox" name="mulOn" ${cc.multiple ? 'checked' : ''}> Revenue or EBITDA multiple</label>
    <div class="grid-form">${field('Metric', `<select name="mulMetric"><option value="revenue" ${cc.multiple?.metric !== 'ebitda' ? 'selected' : ''}>Revenue</option><option value="ebitda" ${cc.multiple?.metric === 'ebitda' ? 'selected' : ''}>EBITDA</option></select>`)}${field('Metric value, last 12 months or forward ($)', numIn('mulValue', cc.multiple?.metricValue ?? ''))}${field('Multiple (×)', numIn('mulMultiple', cc.multiple?.multiple ?? ''), 'from comparable companies you have chosen')}${field('Net debt ($)', numIn('mulDebt', cc.multiple?.netDebt ?? 0), 'negative if the company has net cash')}</div>
    <label class="check"><input type="checkbox" name="dcfOn" ${cc.dcf ? 'checked' : ''}> Discounted cash flow</label>
    <div class="grid-form">${field('Cash flows by year ($)', `<input name="dcfFlows" value="${esc((cc.dcf?.cashFlows || []).join(', '))}" placeholder="-500000, 0, 1500000, 4000000">`, 'comma separated, end of years 1, 2, 3 …')}${field('Discount rate %', numIn('dcfRate', cc.dcf ? V.roundTo(cc.dcf.discountRate * 100, 4) : 30))}
    ${field('Terminal value by', `<select name="dcfTerm"><option value="growth" ${cc.dcf?.terminal?.type !== 'multiple' ? 'selected' : ''}>Growth rate</option><option value="multiple" ${cc.dcf?.terminal?.type === 'multiple' ? 'selected' : ''}>Multiple of the last cash flow</option></select>`)}
    ${field('Terminal growth %', numIn('dcfGrowth', cc.dcf?.terminal?.type === 'growth' ? V.roundTo(cc.dcf.terminal.rate * 100, 4) : 3))}${field('Terminal multiple (×)', numIn('dcfMult', cc.dcf?.terminal?.type === 'multiple' ? cc.dcf.terminal.multiple : 5))}${field('Net debt ($)', numIn('dcfDebt', cc.dcf?.netDebt ?? 0))}</div></details>`);
  return parts.join('');
}

// ------------------------------------------------------------------ charts
const KIND = (res) => { let p = 0; return (c) => (c.kind === 'preferred' ? `pref-${(p++ % 4) + 1}` : c.kind === 'safe' ? 'pref-3' : 'common'); };
function allocationBar(r) {
  const a = r.opm.allocation, E = a.equityValue;
  const kind = KIND(r);
  const items = [{ name: 'Common stock', v: a.common.value, k: 'common' }, ...a.classes.map(c => ({ name: c.name, v: c.value, k: kind(c) })), ...(a.tranches.length ? [{ name: 'Options and warrants', v: a.tranches.reduce((s, t) => s + t.value, 0), k: 'opt' }] : [])].filter(x => x.v > 0);
  let x = 0;
  const rects = items.map(it => { const w = it.v / E * 100; const s = `<rect class="vz-${it.k}" ${it.k === 'opt' ? 'fill="url(#vz-hatch)"' : ''} x="${x.toFixed(3)}%" y="0" width="${w.toFixed(3)}%" height="34"><title>${esc(it.name)}: ${money(it.v)} (${pc(it.v / E, 1)})</title></rect>`; x += w; return s; }).join('');
  return `<figure class="val-fig"><figcaption>Where the ${money(E)} of equity value goes</figcaption><svg width="100%" height="34" role="img" aria-label="Allocation of equity value: ${items.map(i => `${esc(i.name)} ${pc(i.v / E, 1)}`).join(', ')}">${rects}</svg>
  <ul class="vz-key">${items.map(it => `<li><i class="vz-chip vz-${it.k}"></i>${esc(it.name)} <b>${pc(it.v / E, 1)}</b> · ${money(it.v)}</li>`).join('')}</ul></figure>`;
}
// Payout by security against equity value, from the breakpoint table: piecewise linear, one line per security.
function payoffChart(r) {
  const bps = r.opm.breakpoints, E = r.opm.equityValue;
  const lastFinite = Math.max(...bps.filter(b => b.to != null).map(b => b.to), E);
  const xmax = Math.max(E * 1.6, lastFinite * 1.2);
  const names = [...new Set(bps.flatMap(b => b.shares.map(s => s.name)))];
  const series = names.map(n => { const pts = [[0, 0]]; let acc = 0; for (const b of bps) { const hi = b.to == null ? xmax : Math.min(b.to, xmax); const pct = b.shares.find(s => s.name === n)?.pct || 0; if (b.from >= xmax) break; acc += pct * (hi - b.from); pts.push([hi, acc]); } return { name: n, pts }; });
  const ymax = Math.max(...series.flatMap(s => s.pts.map(p => p[1])), 1);
  const W = 640, H = 260, L = 58, B = 26, T = 10, Rr = 14;
  const X = (v) => L + v / xmax * (W - L - Rr), Y = (v) => H - B - v / ymax * (H - B - T);
  let pi = 0;
  const colors = series.map(s => (s.name === 'Common' ? 'var(--vz-common-2)' : /^Options/.test(s.name) ? 'var(--text-2)' : ['var(--vz-pref-1)', 'var(--vz-pref-2)', 'var(--vz-pref-3)', 'var(--vz-pref-4)'][pi++ % 4]));
  const tick = (v) => (v >= 1e9 ? '$' + (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(v / 1e6 >= 10 ? 0 : 1) + 'M' : '$' + Math.round(v / 1e3) + 'K');
  const grid = [0, .25, .5, .75, 1].map(f => `<line class="val-grid" x1="${L}" x2="${W - Rr}" y1="${Y(ymax * f)}" y2="${Y(ymax * f)}"/><text class="val-axis" x="${L - 6}" y="${Y(ymax * f) + 3}" text-anchor="end">${tick(ymax * f)}</text><text class="val-axis" x="${X(xmax * f)}" y="${H - 8}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}">${tick(xmax * f)}</text>`).join('');
  const marks = bps.filter(b => b.from > 0 && b.from < xmax).map(b => `<line class="val-bp" x1="${X(b.from)}" x2="${X(b.from)}" y1="${T}" y2="${H - B}"><title>Breakpoint at ${money(b.from)}: ${esc(b.trigger)}</title></line>`).join('');
  const lines = series.map((s, i) => `<polyline class="val-line${/^Options/.test(s.name) ? ' dash' : ''}" stroke="${colors[i]}" points="${s.pts.map(p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ')}"><title>${esc(s.name)}</title></polyline>`).join('');
  return `<figure class="val-fig"><figcaption>What each security receives at an exit, by exit equity value (faint lines mark breakpoints; the orange line is this run's equity value)</figcaption>
  <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Payout to each security by exit equity value, with ${bps.length} breakpoints">${grid}${marks}${lines}<line class="val-at" x1="${X(E)}" x2="${X(E)}" y1="${T}" y2="${H - B}"/></svg>
  <ul class="vz-key">${series.map((s, i) => `<li><i class="val-swatch${/^Options/.test(s.name) ? ' dash' : ''}" style="background:${colors[i]}"></i>${esc(s.name)}</li>`).join('')}</ul></figure>`;
}
function dlomBars(d) {
  const rows = [['Finnerty (2012) average-strike put', d.finnerty], ['Chaffe (1993) protective put', d.chaffe], ['Average of the two', d.average], [`Selected: ${V.DLOM_METHODS[d.method]}`, d.selected]].filter(x => x[1] != null);
  const max = Math.max(...rows.map(x => x[1]), 0.01);
  return `<figure class="val-fig"><figcaption>Marketability discount by model</figcaption>${rows.map(([n, v], i) => `<div class="val-bar${i === rows.length - 1 ? ' sel' : ''}"><span>${esc(n)}</span><i style="width:${(v / max * 100).toFixed(1)}%"></i><b>${pc(v)}</b></div>`).join('')}</figure>`;
}
function pwermBars(p) {
  const max = Math.max(...p.rows.map(r => r.weighted), 0.0001);
  return `<figure class="val-fig"><figcaption>What each scenario adds to the weighted value per share</figcaption>${p.rows.map(r => `<div class="val-bar"><span>${esc(r.name)} · ${pc(r.probability, 0)}</span><i style="width:${(r.weighted / max * 100).toFixed(1)}%"></i><b>${ps(r.weighted)}</b></div>`).join('')}</figure>`;
}
function heat(s) {
  const all = s.values.flat().filter(x => x != null), lo = Math.min(...all), hi = Math.max(...all);
  return `<div class="scroll"><table class="val-heat"><caption class="muted">Value per common share after the discount. Volatility down, years to exit across.</caption><thead><tr><th>Volatility \\ Years</th>${s.terms.map(t => `<th class="r">${esc(t)}</th>`).join('')}</tr></thead><tbody>${s.vols.map((v, i) => `<tr><th>${pc(v, 0)}</th>${s.values[i].map((x, j) => `<td class="r${v === s.base.volatility && s.terms[j] === s.base.term ? ' base' : ''}" style="--h:${hi > lo && x != null ? ((x - lo) / (hi - lo) * 38 + 4).toFixed(0) : 0}%">${x == null ? '—' : ps(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function resultsHtml(ctx) {
  if (vs.error) return `<div class="notice" role="alert"><b>This estimate can't be worked out yet.</b> ${esc(vs.error)}</div>`;
  const r = vs.result; if (!r) return '';
  const out = [];
  out.push(`<div class="kpis">${kpi('Draft estimate per common share', ps(r.finalPerShare), 'not a 409A valuation')}${kpi('Before marketability discount', ps(r.marketablePerShare))}${kpi('Marketability discount', pc(r.dlom.selected, 1), esc(V.DLOM_METHODS[r.dlom.method]))}${r.equityValue != null ? kpi(r.method === 'early-stage' ? 'Equity value (indication)' : 'Total equity value', money(r.equityValue), r.opm?.backsolve ? `backsolved in ${esc(r.opm.backsolve.iterations)} steps` : '') : ''}</div>`);
  if (r.warnings.length) out.push(`<ul class="issues">${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`);
  if (r.opm) {
    out.push(allocationBar(r));
    out.push(`<h3>OPM allocation</h3><div class="scroll"><table><thead><tr><th>Security</th><th class="r">Shares</th><th class="r">Value</th><th class="r">Per share</th><th class="r">% of equity</th></tr></thead><tbody>
    <tr><td>Common stock</td><td class="r">${num(r.structure.commonShares)}</td><td class="r">${money(r.opm.allocation.common.value)}</td><td class="r">${ps(r.opm.allocation.common.perShare)}</td><td class="r">${pc(r.opm.allocation.commonPct)}</td></tr>
    ${r.opm.allocation.classes.map(c => `<tr><td>${esc(c.name)}</td><td class="r">${c.shares ? num(c.shares) : '—'}</td><td class="r">${money(c.value)}</td><td class="r">${c.perShare == null ? '—' : ps(c.perShare)}</td><td class="r">${pc(c.pct)}</td></tr>`).join('')}
    ${r.opm.allocation.tranches.map(t => `<tr><td>Options and warrants at ${ps(t.strike)}</td><td class="r">${num(t.n)}</td><td class="r">${money(t.value)}</td><td class="r">${ps(t.perOption)} per option</td><td class="r">${pc(t.value / r.opm.allocation.equityValue)}</td></tr>`).join('')}</tbody></table></div>`);
    out.push(payoffChart(r));
    out.push(`<h3>Breakpoints</h3><div class="scroll"><table><thead><tr><th>#</th><th class="r">From</th><th class="r">To</th><th>Starts when</th><th>Who shares the next dollar</th></tr></thead><tbody>${r.opm.breakpoints.map(b => `<tr><td>${esc(b.n)}</td><td class="r">${money(b.from)}</td><td class="r">${b.to == null ? 'and above' : money(b.to)}</td><td>${esc(b.trigger)}</td><td>${b.shares.map(s => `${esc(s.name)} ${pc(s.pct, 1)}`).join(' · ')}</td></tr>`).join('')}</tbody></table></div>`);
  }
  if (r.pwerm) {
    out.push(`<h3>PWERM</h3>${pwermBars(r.pwerm)}<div class="scroll"><table><thead><tr><th>Scenario</th><th class="r">Probability</th><th class="r">Years</th><th class="r">Exit value</th><th class="r">Common / share at exit</th><th class="r">Present value</th><th class="r">Weighted</th></tr></thead><tbody>${r.pwerm.rows.map(x => `<tr><td>${esc(x.name)}</td><td class="r">${pc(x.probability, 1)}</td><td class="r">${esc(x.years)}</td><td class="r">${money(x.exitValue)}</td><td class="r">${ps(x.commonPer)}</td><td class="r">${ps(x.pv)}</td><td class="r">${ps(x.weighted)}</td></tr>`).join('')}<tr><th colspan="6">Probability-weighted value per common share</th><td class="r"><b>${ps(r.pwerm.marketable)}</b></td></tr></tbody></table></div>`);
    if (r.hybrid) out.push(`<p>Hybrid: ${pc(r.hybrid.weightPwerm, 0)} × ${ps(r.hybrid.pwermValue)} (PWERM) + ${pc(r.hybrid.weightOpm, 0)} × ${ps(r.hybrid.opmValue)} (OPM) = <b>${ps(r.hybrid.marketable)}</b> before the discount.</p>`);
  }
  if (r.assetApproach) { const n = r.assetApproach; out.push(`<h3>Asset approach: net asset value</h3><div class="scroll"><table><tbody><tr><td>Total assets${n.schedule ? ' (included lines)' : ''}</td><td class="r">${money(n.totalAssets)}</td></tr><tr><td>Total liabilities${n.schedule ? ' (included lines)' : ''}</td><td class="r">${money(n.totalLiabilities)}</td></tr><tr><th>Equity value (net asset value)</th><td class="r"><b>${money(n.equityValue)}</b></td></tr>${n.allocation === 'common-only' ? `<tr><td>Common shares fully diluted</td><td class="r">${num(n.fullyDilutedCommon)}</td></tr><tr><th>Value per common share before discount</th><td class="r"><b>${ps(n.commonPerShare)}</b></td></tr>` : ''}</tbody></table></div>${n.schedule ? `<div class="scroll"><table><thead><tr><th>Type</th><th>Description</th><th class="r">Amount</th><th>Treatment</th><th>Note</th></tr></thead><tbody>${n.schedule.map(l => `<tr><td>${esc(l.typeLabel)}</td><td>${esc(l.description)}</td><td class="r">${money(l.amount)}</td><td>${l.included ? 'Included' : 'Excluded'}${l.overridden ? ' (changed from the default)' : ''}</td><td>${esc(l.note)}</td></tr>`).join('')}</tbody></table></div><p class="muted">${esc(V.ASSET_SCHEDULE_NOTE)}</p>` : ''}`); }
  if (r.earlyStage) out.push(`<h3>Early-stage indications</h3><div class="scroll"><table><thead><tr><th>Approach</th><th class="r">Equity value</th><th class="r">Per share</th><th>Note</th></tr></thead><tbody>${r.earlyStage.approaches.map(a => `<tr><td>${esc(a.name)}${a.id === r.earlyStage.approach ? ' <span class="tag issued">used</span>' : ''}</td><td class="r">${a.equityValue == null ? '—' : money(a.equityValue)}</td><td class="r">${a.perShare == null ? '—' : ps(a.perShare)}</td><td>${esc(a.note)}</td></tr>`).join('')}</tbody></table></div>`);
  out.push(`<h3>Marketability discount</h3>${dlomBars(r.dlom)}`);
  if (r.crossChecks) out.push(`<h3>Cross-checks</h3><div class="scroll"><table><thead><tr><th>Check</th><th class="r">Enterprise value</th><th class="r">Equity value</th><th class="r">vs. this run</th></tr></thead><tbody>${r.crossChecks.multiple ? `<tr><td>${r.crossChecks.multiple.metric === 'ebitda' ? 'EBITDA' : 'Revenue'} multiple: ${money(r.crossChecks.multiple.metricValue)} × ${esc(r.crossChecks.multiple.multiple)}</td><td class="r">${money(r.crossChecks.multiple.enterpriseValue)}</td><td class="r">${money(r.crossChecks.multiple.equityValue)}</td><td class="r">${r.crossChecks.multiple.vsModel == null ? '—' : esc(r.crossChecks.multiple.vsModel) + '×'}</td></tr>` : ''}${r.crossChecks.dcf ? `<tr><td>Discounted cash flow, ${esc(r.crossChecks.dcf.years)} years (${pc(r.crossChecks.dcf.terminalShare, 0)} of its value is terminal)</td><td class="r">${money(r.crossChecks.dcf.enterpriseValue)}</td><td class="r">${money(r.crossChecks.dcf.equityValue)}</td><td class="r">${r.crossChecks.dcf.vsModel == null ? '—' : esc(r.crossChecks.dcf.vsModel) + '×'}</td></tr>` : ''}</tbody></table></div>`);
  if (r.sensitivity) out.push(`<h3>Sensitivity: volatility × years to exit</h3>${heat(r.sensitivity)}`);
  return out.join('');
}

function runsHtml(ctx) {
  const runs = V.runsList(ctx.data);
  if (!runs.length) return '<p class="muted">No saved runs yet. Save a run to keep its inputs and results, hand it to an appraiser, or record it as a value.</p>';
  return `<div class="scroll"><table><thead><tr><th>Saved</th><th>Name</th><th>Method</th><th>As of</th><th class="r">Estimate per share</th><th>Status</th><th></th></tr></thead><tbody>${runs.map(r => {
    const f = r.fmvId && (ctx.data.fmvs || []).find(x => x.id === r.fmvId);
    return `<tr><td>${esc((r.createdAt || '').slice(0, 10))}<br><small class="muted">${esc(r.by)}</small></td><td>${esc(r.label || '—')}</td><td>${esc(V.METHODS[r.method] || r.method)}</td><td>${esc(r.asOf)}</td><td class="r">${ps(r.results.finalPerShare)}</td><td>${f ? `<span class="tag issued">Recorded as: ${esc(V.fmvTypeLabel(f))}</span>` : '<span class="muted">Draft only</span>'}</td>
    <td><button class="btn small" data-act="val-open" data-id="${esc(r.id)}">Open</button> <button class="btn small" data-act="val-run-report" data-id="${esc(r.id)}">Report</button> <button class="btn small" data-act="val-run-package" data-id="${esc(r.id)}">Package</button> ${f ? '' : `<button class="btn small" data-act="val-record" data-id="${esc(r.id)}">Record as FMV…</button>`} <button class="btn ghost small" data-act="val-del" data-id="${esc(r.id)}">Delete</button></td></tr>`; }).join('')}</tbody></table></div>`;
}
export function fmvTable(data, asOf, { removable = true, holderless = true } = {}) {
  const hist = [...(data.fmvs || [])].sort((a, b) => b.date.localeCompare(a.date));
  if (!hist.length) return '<p class="muted">No values are recorded yet.</p>';
  const cur = fmvAt(data, asOf);
  return `<div class="scroll"><table><thead><tr><th>Valuation date</th><th class="r">Value per common share</th><th>What it is</th><th>Detail</th><th>Current until</th>${removable ? '<th></th>' : ''}</tr></thead><tbody>${hist.map(f => `<tr><td>${esc(f.date)}${cur && cur.id === f.id && cur.valid ? ' <span class="tag issued">in effect</span>' : ''}</td><td class="r">${ps(f.value)}</td><td>${f.type === 'independent' ? '<span class="tag issued">409A independent appraisal</span>' : esc(V.fmvTypeLabel(f))}</td><td>${esc(V.fmvDetail(f, data).replace(/; current for \d+ months?, until .*/, '') || '')}${f.source && !f.type ? esc(f.source) : ''}${f.note ? `<br><small class="muted">${esc(f.note)}</small>` : ''}</td><td>${esc(fmvExpiry(f, data))}</td>${removable ? `<td><button class="btn ghost small" data-act="fmv-del" data-id="${esc(f.id)}">Remove</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

const GUIDANCE = [
  'Common stock is not worth a fixed percentage of the preferred price. Common has fewer rights than preferred, so it is usually worth less, but how much less depends on the company: its stage, its preferences, its outlook and how soon an exit is expected.',
  'Aiming for the lowest possible value does not remove risk, it moves it. If the value is later found to be too low, the tax cost lands on the employees who hold the options, not on the company.',
  'A strike price above the value in effect is fine. A strike price below the value in effect is the problem.',
  'Use the forecast the board actually uses to run the business. A forecast made only for the valuation, or one that differs from the board\'s, can undermine the result.',
];
function guidanceHtml() {
  return `<details class="card val-guide"><summary><b>Plain-English guidance</b></summary><ul>${GUIDANCE.map(g => `<li>${esc(g)}</li>`).join('')}</ul></details>`;
}
function ipoCard(ctx) {
  const s = ctx.data.valuationSettings || {}, on = !!s.ipoApproaching, mo = V.valuationRefreshMonths(ctx.data);
  return `<section class="card"><h2>Approaching an IPO or sale</h2><p class="muted">If you are approaching an IPO or sale, values should be refreshed more often. Board and internal values then stop being current after the interval you choose. An independent appraisal stays current for 12 months, but the alerts recommend a refresh at the shorter interval.</p>
  <form class="grid-form" data-form="val-ipo"><label class="check"><input type="checkbox" name="approaching" ${on ? 'checked' : ''}> The company is approaching an IPO or sale</label>
  <label>Refresh a value every <select name="months">${V.REFRESH_INTERVALS.map(n => `<option value="${n}" ${(s.refreshMonths || 12) === n ? 'selected' : ''}>${n === 12 ? '12 months (default)' : n + ' month' + (n === 1 ? '' : 's')}</option>`).join('')}</select></label><button class="btn">Save</button></form>
  ${on ? `<p>Currently refreshing every <b>${esc(mo)} month${mo === 1 ? '' : 's'}</b>.</p>` : ''}</section>`;
}
function eventsCard(ctx) {
  const ev = [...(ctx.data.valuationEvents || [])].sort((a, b) => b.date.localeCompare(a.date));
  return `<section class="card"><h2>Events that can make a value out of date</h2><p class="muted">A priced round, a large SAFE or a big revenue change are picked up automatically. Record other events here. One dated after the value in effect raises an alert.</p>
  <form class="grid-form" data-form="val-event"><label>Event<select name="type">${Object.entries(V.EVENT_TYPES).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label><label>Date<input name="date" type="date" value="${ctx.today()}" required></label><label>Short note<input name="note" required placeholder="What happened"></label><button class="btn">Record event</button></form>
  ${ev.length ? `<ul class="issues">${ev.map(e => `<li>${esc(e.date)} · ${esc(V.eventLabel(e))}: ${esc(e.note)} <button class="btn ghost small" data-act="val-event-del" data-id="${esc(e.id)}">Remove</button></li>`).join('')}</ul>` : ''}</section>`;
}
function packageCard(ctx) {
  const k = ctx.data.valuationSettings?.package || {}, ans = typeof k.forecastConfirmed === 'boolean' ? (k.forecastConfirmed ? 'yes' : 'no') : '';
  const events = k.significantEvents == null ? V.defaultSignificantEvents(ctx.data, ctx.asOf) : k.significantEvents;
  return `<section class="card"><h2>Appraiser package questions</h2><p class="muted">The forecast question must be answered before a package can be prepared. The rest are optional. They are saved with the company and appear in the package and the draft report.</p>
  <form class="stack" data-form="val-package-info"><fieldset class="val-types"><legend>${esc(V.FORECAST_STATEMENT)}</legend>
  <label class="check"><input type="radio" name="forecast" value="yes" ${ans === 'yes' ? 'checked' : ''}> Yes</label><label class="check"><input type="radio" name="forecast" value="no" ${ans === 'no' ? 'checked' : ''}> No</label></fieldset>
  ${ans === 'no' ? `<p class="notice" role="alert"><b>Warning.</b> ${esc(V.FORECAST_WARNING)}</p>` : ''}
  <label>Options expected to be granted in the next 12 months <span class="muted">(number, optional)</span><input name="options12" type="number" min="0" step="1" value="${esc(k.optionsNext12Months ?? '')}"></label>
  <label>Comparable public companies <span class="muted">(names or tickers, separated by commas or new lines; ${esc(V.COMPARABLES_NOTE)})</span><textarea name="comparables" rows="2">${esc(V.splitList(k.comparables).join(', '))}</textarea></label>
  <label>Expected timing of a sale or IPO <span class="muted">(optional, for example "2028 to 2029")</span><input name="timing" value="${esc(k.saleOrIpoTiming || '')}"></label>
  <label>Significant events since the last valuation <span class="muted">(filled in from the events above; edit if needed)</span><textarea name="events" rows="3">${esc(events)}</textarea></label>
  <div class="row"><button class="btn primary">Save answers</button></div></form></section>`;
}

export function valuationPage(ctx) {
  ensure(ctx);
  const alerts = V.valuationAlerts(ctx.data, deriveState(ctx.data, ctx.asOf), { asOf: ctx.asOf });
  const rev = [...(ctx.data.valuationSettings?.revenue || [])].sort((a, b) => b.date.localeCompare(a.date));
  const saved = vs.savedId && V.runsList(ctx.data).some(r => r.id === vs.savedId);
  return `<div class="head"><h1>Valuation</h1>${ctx.asOfBar()}</div>
  <p class="notice val-banner"><b>${V.DRAFT_BANNER}.</b> This workbench prepares planning estimates of common stock value and a data package for an independent appraiser. Nothing here is a 409A valuation or a safe-harbor determination. <a href="#/compliance">Recorded values</a> · <a href="#/grants">Grants</a></p>
  ${alerts.length ? `<ul class="issues">${alerts.filter(a => a.level !== 'info' || a.kind.startsWith('fmv') || a.kind.startsWith('material')).map(a => `<li class="${a.level}">${esc(a.text)}</li>`).join('')}</ul>` : ''}
  ${guidanceHtml()}
  <form data-form="val-inputs" autocomplete="off">
  <section class="card"><h2>1. Choose a method</h2>${methodCards(ctx)}</section>
  <section class="card"><h2>2. Inputs</h2>${inputsHtml(ctx)}</section>
  <section class="card" id="val-results"><h2>3. Results</h2>${resultsHtml(ctx)}
    ${vs.result ? `<div class="row val-actions"><label class="grow">Run name <span class="muted">(optional)</span><input name="runLabel" value="${esc(vs.label)}" placeholder="e.g. Q4 board review"></label>
      <button type="button" class="btn primary" data-act="val-save">${saved ? 'Saved' : 'Save run'}</button>
      <button type="button" class="btn" data-act="val-report">Draft report</button>
      <button type="button" class="btn" data-act="val-package">Appraiser package</button>
      <button type="button" class="btn" data-act="val-record">Record as FMV…</button></div>
      <label class="check"><input type="checkbox" name="includeEin" ${vs.includeEin ? 'checked' : ''}> Include the company tax ID (EIN) in the appraiser package <span class="muted">(left out unless you tick this)</span></label>` : ''}
  </section></form>
  <section class="card"><h2>Saved runs</h2>${runsHtml(ctx)}</section>
  <section class="card"><h2>Recorded fair market values</h2><p class="muted">Only a value recorded as an <b>independent appraisal</b> is shown as a 409A, with the appraiser's report date and a 12-month expiry from that date. Board determinations and internal estimates are recorded as exactly that and are never called a 409A valuation. Grants are checked against the value in effect on their grant date.</p>${fmvTable(ctx.data, ctx.asOf)}</section>
  ${ipoCard(ctx)}
  ${eventsCard(ctx)}
  ${packageCard(ctx)}
  <section class="card"><h2>Track revenue <span class="muted">(optional)</span></h2><p class="muted">Dated revenue figures let the workbench flag a large change since the last recorded value, which can make a value stale.</p>
    <form class="grid-form" data-form="val-revenue"><label>As of<input name="date" type="date" value="${ctx.today()}" required></label><label>Annual revenue ($)<input name="amount" type="number" step="any" min="0" required></label><button class="btn">Add figure</button></form>
    ${rev.length ? `<ul class="issues">${rev.map((x, i) => `<li>${esc(x.date)} · ${money(x.amount)} <button class="btn ghost small" data-act="val-rev-del" data-i="${ctx.data.valuationSettings.revenue.indexOf(x)}">Remove</button></li>`).join('')}</ul>` : ''}</section>`;
}

// ------------------------------------------------------------------ actions
const slug = (s) => String(s || 'company').replace(/[^\w-]+/g, '-').toLowerCase();
function currentRun(ctx, forSave = false) {
  const r = vs.result; if (!r) return null;
  return V.makeRun(vs.inputs, r, { id: forSave ? uid('vrun') : 'draft', createdAt: new Date().toISOString(), by: ctx.user.email, label: vs.label.trim() || `${V.METHODS[r.method]} · ${r.asOf}` });
}
function saveCurrent(ctx) {
  if (!vs.result) return null;
  if (vs.savedId) return V.runsList(ctx.data).find(r => r.id === vs.savedId) || null;
  const run = V.saveRun(ctx.data, currentRun(ctx, true)); vs.savedId = run.id; ctx.save(); return run;
}
function downloadPackage(ctx, run) {
  const st = deriveState(ctx.data, run.asOf);
  try { V.packageQuestions(ctx.data, run.asOf, ctx.data.valuationSettings?.package || {}); } catch (e) { ctx.toast(e.message, 'error'); return; }
  const files = V.appraiserPackage(ctx.data, st, run, { includeEin: vs.includeEin, generatedOn: ctx.today() });
  ctx.downloadBytes(`appraiser-package-${slug(ctx.data.company.name)}-${run.asOf}.zip`, zipStore(files, ctx.today()), 'application/zip');
}
function recordDialog(ctx, run) {
  const r = run.results;
  ctx.openModal({ title: 'Record as a fair market value', html: `<form class="stack" data-form="val-record" data-run="${esc(run.id)}">
    <p class="muted">A run is a draft until you choose what kind of value it becomes. This choice is required and is saved with the record. Only an independent appraisal is called a 409A.</p>
    <fieldset class="val-types"><legend>What kind of value is this?</legend>${Object.entries(V.FMV_TYPES).map(([k, l]) => `<label class="check"><input type="radio" name="type" value="${k}"> ${esc(l)}</label>`).join('')}</fieldset>
    <label>Value per common share ($) <span class="muted">(the draft estimate is ${ps(r.finalPerShare)}; change it if the appraiser or board concluded a different value)</span><input name="value" type="number" step="0.0001" min="0" value="${esc(r.finalPerShare)}" required></label>
    <label>Valuation date<input name="date" type="date" value="${esc(run.asOf)}" required></label>
    <label>Appraiser <span class="muted">(independent appraisal only)</span><input name="appraiser" placeholder="Name of the appraisal firm"></label>
    <label>Report date <span class="muted">(independent appraisal only; the 12-month expiry counts from here)</span><input name="reportDate" type="date"></label>
    <label>Note <span class="muted">(optional)</span><input name="note" placeholder="e.g. board resolution of 2026-12-10"></label>
    <div class="overlay-foot"><button type="button" class="btn" data-ui="close">Cancel</button><button class="btn primary">Record value</button></div></form>` });
}
// Returns true when the click was handled.
export async function handleValuationAct(act, el, ctx) {
  const find = (id) => (ctx.data.valuationRuns || []).find(r => r.id === id);
  if (act === 'val-scn-add') { vs.inputs.pwerm.scenarios.push({ name: 'New scenario', probability: 0, years: 3, exitValue: 50000000, type: 'ma' }); compute(ctx); ctx.render(); }
  else if (act === 'val-scn-del') { vs.inputs.pwerm.scenarios.splice(+el.dataset.i, 1); compute(ctx); ctx.render(); }
  else if (act === 'val-save') { if (!vs.result) return true; const had = !!vs.savedId; saveCurrent(ctx); await sayWhenSaved(ctx, had ? 'This run is already saved.' : 'Run saved.', { kind: 'info' }); ctx.render(); }
  else if (act === 'val-report') { const run = currentRun(ctx); if (run) ctx.showHtml(valuationReportHtml(ctx.data, run, { preparedOn: ctx.today() }), 'valuation-draft-report'); }
  else if (act === 'val-package') { const run = currentRun(ctx); if (run) downloadPackage(ctx, run); }
  else if (act === 'val-record') {
    if (el.dataset.id) { const run = find(el.dataset.id); if (run) recordDialog(ctx, run); }
    else { const run = saveCurrent(ctx); if (run) { ctx.render(); recordDialog(ctx, run); } } // saving redraws the page, so open the dialog after
  }
  else if (act === 'val-open') { const run = find(el.dataset.id); if (run) { vs.inputs = JSON.parse(JSON.stringify(run.inputs)); vs.label = run.label || ''; compute(ctx); vs.savedId = run.id; vs.key = ctx.data.company.name + '|' + ctx.asOf; ctx.render(); ctx.toast('Opened with the saved inputs.', 'info'); } }
  else if (act === 'val-run-report') { const run = find(el.dataset.id); if (run) ctx.showHtml(valuationReportHtml(ctx.data, run, { preparedOn: ctx.today() }), 'valuation-draft-report'); }
  else if (act === 'val-run-package') { const run = find(el.dataset.id); if (run) downloadPackage(ctx, run); }
  else if (act === 'val-del') { const run = find(el.dataset.id); if (run && await ctx.sure('Delete this saved run? Any value already recorded from it stays on record.')) { ctx.data.valuationRuns = ctx.data.valuationRuns.filter(r => r.id !== run.id); if (vs.savedId === run.id) vs.savedId = null; ctx.save(); ctx.render(); } }
  else if (act === 'val-asset-add') { const sc = vs.inputs.assetApproach.schedule || (vs.inputs.assetApproach.schedule = []); const t = el.dataset.type; sc.push({ type: t, description: '', amount: 0, ...(t === 'provisional-patent' ? { filedDate: ctx.today(), nonprovisionalFiled: false } : {}) }); compute(ctx); ctx.render(); }
  else if (act === 'val-asset-del') { vs.inputs.assetApproach.schedule.splice(+el.dataset.i, 1); compute(ctx); ctx.render(); }
  else if (act === 'val-event-del') { V.removeValuationEvent(ctx.data, el.dataset.id); ctx.save(); ctx.render(); }
  else if (act === 'val-rev-del') { ctx.data.valuationSettings.revenue.splice(+el.dataset.i, 1); ctx.save(); ctx.render(); }
  else return false;
  return true;
}
// Forms: returns true if handled. err(message) shows a problem in the dialog.
export function handleValuationForm(kind, d, f, ctx, err) {
  if (kind === 'val-record') {
    const run = (ctx.data.valuationRuns || []).find(r => r.id === f.dataset.run); if (!run) return err('That run is no longer saved.'), true;
    try { V.recordRunAsFmv(ctx.data, run, { type: d.type, value: d.value, date: d.date, appraiser: d.appraiser, reportDate: d.reportDate, note: d.note, id: uid('fmv'), by: ctx.user.email, recordedAt: new Date().toISOString() }); }
    catch (e) { err(e instanceof V.ValuationError ? e.message : 'Could not record the value.'); return true; }
    ctx.save(); ctx.closeOverlays(); void sayWhenSaved(ctx, `Recorded as: ${V.fmvTypeLabel(ctx.data.fmvs[ctx.data.fmvs.length - 1])}.`, { kind: 'info' }); ctx.render(); return true;
  }
  if (kind === 'val-event') {
    try { V.recordValuationEvent(ctx.data, { type: d.type, date: d.date, note: d.note, id: uid('vev'), by: ctx.user.email, recordedAt: new Date().toISOString() }); }
    catch (e) { ctx.toast(e instanceof V.ValuationError ? e.message : 'Could not record the event.', 'error'); return true; }
    ctx.save(); void sayWhenSaved(ctx, 'Event recorded.', { kind: 'info' }); ctx.render(); return true;
  }
  if (kind === 'val-ipo') {
    try { V.setIpoSetting(ctx.data, { approaching: d.approaching === 'on', months: +d.months }); } catch (e) { ctx.toast(e.message, 'error'); return true; }
    ctx.save(); void sayWhenSaved(ctx, 'Saved.', { kind: 'info' }); ctx.render(); return true;
  }
  if (kind === 'val-package-info') {
    const s = ctx.data.valuationSettings || (ctx.data.valuationSettings = {});
    s.package = { forecastConfirmed: d.forecast === 'yes' ? true : d.forecast === 'no' ? false : null, optionsNext12Months: d.options12 === '' || d.options12 == null ? null : +d.options12, comparables: V.splitList(d.comparables), saleOrIpoTiming: String(d.timing || '').trim(), significantEvents: String(d.events || '').trim() === V.defaultSignificantEvents(ctx.data, ctx.asOf).trim() ? null : String(d.events || '') };
    ctx.save(); void sayWhenSaved(ctx, s.package.forecastConfirmed === null ? 'Saved. Answer the forecast question before preparing a package.' : 'Answers saved.', { kind: 'info' }); ctx.render(); return true;
  }
  if (kind === 'val-revenue') {
    const s = ctx.data.valuationSettings || (ctx.data.valuationSettings = {}); (s.revenue || (s.revenue = [])).push({ date: d.date, amount: +d.amount }); s.revenue.sort((a, b) => a.date.localeCompare(b.date)); ctx.save(); ctx.render(); return true;
  }
  return false;
}
