// @ts-check
// Compliance & tax (409A records, stock-based compensation expense, the ISO $100K rule, Form 3921 data, a
// QSBS holding-period estimate, Rule 701 and Delaware franchise tax) and the Deadlines page.
import { form3921Export } from './form3921Export.js';
import {
  addMonths,
  deadlines,
  delawareFranchiseTax,
  deriveState,
  fmvAt,
  fmvHistory,
  form3921,
  isoSplit,
  qsbsStatus,
  rule701,
  sbcExpense,
  uid,
} from './model.js';
import { FMV_TYPES, fmvDetail, fmvTypeLabel, recordFmv, valuationAlerts } from './valuation.js';
import { saveRows } from './sheetExport.js';

/**
 * @typedef {import('./pageContext.js').PageContext} PageContext
 * @typedef {import('./registry.js').Submission} Submission
 * @typedef {import('./registry.js').AppEvent} AppEvent
 * @typedef {import('./types.js').DerivedState} DerivedState
 */

const figures = () => ({
  volatility: 60,
  riskFree: 4,
  year: new Date().getFullYear() - 1,
  grossAssets: 0,
  cCorp: true,
  totalAssets: 0,
});

/** The figures typed into the compliance page. The tax year is also used by the Form 3921 statements. */
export const comp = figures();

/** @type {(text: string) => string} */
const cell = (text) => `<td class="r">${text}</td>`;
/** @type {(columns: number, text: string) => string} */
const emptyRow = (columns, text) => `<tr><td colspan="${columns}" class="muted">${text}</td></tr>`;

/** @param {PageContext} ctx */
function complianceView(ctx) {
  const { asOfBar, data, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  return (
    `<div class="head"><h1>Compliance &amp; tax</h1>${asOfBar()}</div>\n  ` +
    [
      fairValueCard(ctx),
      expenseCard(ctx, st),
      isoCard(ctx, st),
      form3921Card(ctx),
      qsbsCard(ctx, st),
      limitCards(ctx, st),
    ].join('\n  ')
  );
}

/** @param {PageContext} ctx */
function fairValueCard(ctx) {
  const { data, kpi, price, ui } = ctx;
  const fmvs = [...(data.fmvs || [])].sort((a, b) => b.date.localeCompare(a.date));
  const cur = fmvAt(data, ui.asOf);
  const expiry = () => (cur?.roundAfter ? 'Out of date: priced round on ' + cur.roundAfter : 'Expired ' + cur?.expires);
  const status = !cur
    ? '<span class="tag warn">No 409A on record</span>'
    : cur.valid
      ? `<span class="tag issued">Current until ${ctx.esc(cur.expires)}</span>`
      : `<span class="tag bad">${expiry()}</span>`;
  const kpis =
    kpi('Current value per common share', cur ? price(cur.value) : '—') +
    kpi('Valuation date', cur ? cur.date : '—') +
    kpi('What it is', cur ? fmvTypeLabel(cur) : '—');
  return (
    '<section class="card"><h2>Common stock fair market value</h2>\n    ' +
    `<div class="kpis">${kpis}</div><p>${status}</p>\n    <p class="muted">Options must be granted at or above the ` +
    'fair market value in effect on the grant date, and the grant form blocks a lower price unless a reason is ' +
    'typed. A value is treated as current for 12 months (from the report date for an independent appraisal), or ' +
    'until a priced round closes. Only a value recorded as an independent appraisal is a 409A valuation; the ' +
    '<a href="#/valuation">Valuation workbench</a> prepares draft estimates, not 409A valuations.</p>\n    ' +
    `${fmvForm(ctx)}\n    ${fmvs.length ? history(ctx) : ''}\n    <p class="muted">Need a fresh estimate? Use the ` +
    '<a href="#/valuation">Valuation workbench</a> to prepare a draft estimate and a data package for an ' +
    'independent appraiser.</p></section>'
  );
}

/** @param {PageContext} ctx */
function fmvForm(ctx) {
  const types = Object.entries(FMV_TYPES).map(([k, l]) => `<option value="${k}">${ctx.esc(l)}</option>`);
  const appraisal = (/** @type {string} */ label, /** @type {string} */ input) =>
    `<label>${label} <span class="muted">(independent appraisal)</span><input ${input}></label>`;
  return (
    '<form class="grid-form" data-form="fmv-add"><label>Valuation date<input name="date" type="date" ' +
    `value="${ctx.today()}" required></label><label>Value per common share<input name="value" type="number" ` +
    'min="0" step="0.0001" required></label><label>What kind of value is this?<select name="type" required>' +
    `<option value="">Choose…</option>${types.join('')}</select></label>` +
    `${appraisal('Appraiser', 'name="appraiser"')}${appraisal('Report date', 'name="reportDate" type="date"')}` +
    '<label>Note<input name="source" placeholder="e.g. board resolution of 2026-12-10"></label>' +
    '<button class="btn primary">Record value</button></form><p class="error" id="formerr"></p>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {ReturnType<typeof fmvHistory>[number]} f
 */
function historyRow(ctx, f) {
  const { esc, num, pct, price } = ctx;
  const sign = () => (f.change >= 0 ? '+' : '');
  const change =
    f.change == null ? '—' : `<span class="${f.change < 0 ? 'neg' : 'pos'}">${sign()}${pct(f.change, 1)}</span>`;
  const note = () => `<br><small class="muted">${esc(f.source || '')}</small>`;
  const kind =
    f.type === 'independent'
      ? '<span class="tag issued">409A independent appraisal</span><br><small class="muted">' +
        `${esc(fmvDetail(f).replace(/; current for.*/, ''))}</small>`
      : esc(fmvTypeLabel(f));
  const below = f.below ? ` <span class="tag bad">${f.below} below value</span>` : '';
  const stale = f.staleGrants ? ` <span class="tag warn">${f.staleGrants} while out of date</span>` : '';
  const grants = f.grants ? `${f.grants} (${num(f.grantShares)} options)${below}${stale}` : '—';
  return (
    `<tr><td>${esc(f.date)}${f.current ? ' <span class="tag issued">current</span>' : ''}</td>${cell(price(f.value))}` +
    `${cell(change)}${cell(f.prefPrice ? price(f.prefPrice) : '—')}${cell(f.ratio == null ? '—' : pct(f.ratio, 1))}` +
    `<td>${kind}${f.type ? '' : note()}</td><td>${esc(f.until)}` +
    `${f.endedBy ? ` <small class="muted">(${esc(f.endedBy)})</small>` : ''}</td>${cell(grants)}` +
    `<td><button class="btn ghost small" data-act="fmv-del" data-id="${esc(f.id)}">Remove</button></td></tr>`
  );
}

/** @param {PageContext} ctx */
function history(ctx) {
  const rows = fmvHistory(ctx.data, ctx.ui.asOf)
    .reverse()
    .map((f) => historyRow(ctx, f));
  return (
    '<h2>Valuation history</h2><div class="scroll"><table><thead><tr><th>Date</th><th class="r">Value</th>' +
    '<th class="r">Change</th><th class="r">Last preferred price</th><th class="r">Common / preferred</th>' +
    '<th>What it is</th><th>Current until</th><th class="r">Grants priced on it</th><th></th></tr></thead>' +
    `<tbody>${rows.join('')}</tbody></table></div>\n    <p class="muted">Common / preferred compares the 409A ` +
    'value with the price investors last paid for preferred shares. Common is usually worth less because ' +
    'preferred has a liquidation preference and other rights; the ratio typically rises toward 100% as a ' +
    'company nears an exit.</p>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function expenseCard(ctx, st) {
  const { data, esc, holderName, money, price } = ctx;
  const sbc = sbcExpense(data, st, { volatility: comp.volatility / 100, riskFree: comp.riskFree / 100 });
  const years = sbc.byYear.map((r) => `<tr><td>${esc(r.year)}</td>${cell(money(r.amount, 0))}</tr>`);
  const noPrice = ' <span class="muted">· no 409A, used exercise price</span>';
  const why = {
    no_value: ['Missing value', ' <span class="tag bad">no 409A value at grant: left out of the total</span>'],
    cash_settled: ['Not estimated', ' <span class="muted">· paid in cash: left out of the total</span>'],
  };
  const grants = sbc.grants.map((g) => {
    const name = `${esc(g.label)} (${holderName(g.holderId)})`;
    if (g.missing) {
      const [mark, note] = why[g.missing];
      return `<tr><td>${name}${note}</td>${cell(mark)}${cell(mark)}${cell('—')}${cell('—')}</tr>`;
    }
    return (
      `<tr><td>${name}${g.fmvMissing ? noPrice : ''}</td>` +
      `${cell(price(Number(g.perOption)))}${cell(money(Number(g.fairValue), 0))}${cell(money(g.recognised, 0))}` +
      `${cell(money(Number(g.remaining), 0))}</tr>`
    );
  });
  const warning = sbc.missing
    ? `<p class="note">${sbc.missing} award${sbc.missing === 1 ? ' has' : 's have'} no 409A value on the grant ` +
      'date and are not in these totals.</p>'
    : '';
  return (
    '<section class="card"><h2>Stock-based compensation expense</h2>\n    <form class="grid-form" ' +
    'data-form="comp-input"><label>Expected volatility %<input name="volatility" type="number" min="1" ' +
    `max="200" value="${esc(comp.volatility)}"></label><label>Risk-free rate %<input name="riskFree" type="number" ` +
    `min="0" max="20" step="0.1" value="${esc(comp.riskFree)}"></label></form>\n    <p class="muted">Each grant is ` +
    'valued at grant with Black-Scholes (stock price = 409A value at grant, expected term = (vesting years + ' +
    '10) / 2), then expensed evenly over its vesting months. Expense stops at termination and unvested expense ' +
    `is reversed. An estimate: confirm with your accountant.</p>\n    ${warning}` +
    '<div class="grid2"><div class="scroll"><table><thead><tr><th>Year</th>' +
    `<th class="r">Expense</th></tr></thead><tbody>${years.join('') || emptyRow(2, 'No grants.')}</tbody></table>` +
    '</div>\n    <div class="scroll"><table><thead><tr><th>Grant</th><th class="r">Fair value / option</th>' +
    '<th class="r">Total fair value</th><th class="r">Expensed so far</th><th class="r">Still to expense</th>' +
    `</tr></thead><tbody>${grants.join('')}</tbody></table></div></div></section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function isoCard(ctx, st) {
  const { data, esc, holderName, num, price } = ctx;
  const rows = isoSplit(data, st).map(
    (r) =>
      `<tr><td>${esc(r.label)} (${holderName(r.holderId)})</td>${cell(price(r.valuePerShare))}` +
      `${cell(num(r.isoShares))}${cell(num(r.nsoShares))}</tr>`,
  );
  return (
    '<section class="card scroll"><h2>ISO $100K rule</h2><p class="muted">Incentive stock options that first ' +
    'become exercisable for one person in one calendar year count as ISOs only up to $100,000 of value at ' +
    'grant, oldest grants first. The rest are treated as non-qualified options.</p>\n    <table><thead><tr>' +
    '<th>Grant</th><th class="r">Value per share at grant</th><th class="r">ISO shares</th>' +
    `<th class="r">Treated as NSO</th></tr></thead><tbody>${rows.join('') || emptyRow(4, 'No ISO grants.')}` +
    '</tbody></table></section>'
  );
}

/** @param {PageContext} ctx */
function form3921Card(ctx) {
  const { data, esc, holderName, num, price } = ctx;
  const rows = form3921(data, comp.year).map(
    (r) =>
      `<tr><td>${holderName(r.holderId)}</td><td>${esc(r.grantLabel)}</td><td>${esc(r.grantDate)}</td>` +
      `<td>${esc(r.exerciseDate)}</td>${cell(price(r.exercisePrice))}` +
      `${cell((r.fmvOnExercise == null ? 'Missing' : price(r.fmvOnExercise))
        + (r.fmvNote ? `<div class="muted">${esc(r.fmvNote)}</div>` : ''))}${cell(num(r.shares))}</tr>`,
  );
  return (
    '<section class="card scroll"><h2>Form 3921 data</h2>\n    <form class="row" data-form="comp-input">' +
    '<label class="asof">Tax year <input name="year" type="number" min="2000" max="2100" ' +
    `value="${esc(comp.year)}"></label></form>\n    <p class="muted">One record per ISO exercise in the year, with ` +
    'what the form asks for. Employees must receive theirs by January 31.</p>\n    <table><thead><tr>' +
    '<th>Employee</th><th>Grant</th><th>Grant date</th><th>Exercise date</th><th class="r">Exercise price</th>' +
    `<th class="r">${rows.length && form3921(data, comp.year).some((r) => r.fmvNote) ? 'Value used' : '409A value'} `
    + 'on exercise</th><th class="r">Shares</th></tr></thead>' +
    `<tbody>${rows.join('') || emptyRow(7, `No ISO exercises in ${esc(comp.year)}.`)}</tbody></table>` +
    `${form3921Gaps(ctx)}</section>`
  );
}

/** The file to hand to whoever files the forms, and what it still lacks. */
function form3921Gaps(/** @type {PageContext} */ ctx) {
  const { rows } = form3921Export(ctx.data, comp.year);
  if (!rows.length) return '';
  const gaps = rows.map((r) => `<li>${ctx.holderName(r.holderId)}, ${ctx.esc(r.exerciseDate)}: ` +
    `${ctx.esc(r.missing)}</li>`).join('');
  return '<p><button type="button" class="btn small" data-act="f3921-csv">Download CSV</button></p>' +
    '<p class="muted">The app does not file Form 3921 or make the official copies. It keeps no employee taxpayer ' +
    `numbers: add them in your filing tool.</p><p>Still missing:</p><ul>${gaps}</ul>`;
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function qsbsCard(ctx, st) {
  const { data, esc, holderName, money, pct } = ctx;
  const rows = qsbsStatus(data, st, { grossAssets: comp.grossAssets, cCorp: comp.cCorp }).map(
    (r) =>
      `<tr><td>${esc(r.label)}</td><td>${holderName(r.holderId)}</td><td>${esc(r.date)}</td>` +
      `${cell(r.years.toFixed(1))}${cell(r.companyOk ? pct(r.pctExcluded, 0) : 'Not eligible')}` +
      `<td>${r.fullDate}</td>${cell(money(r.cap, 0))}</tr>`,
  );
  return (
    '<section class="card scroll"><h2>QSBS tax break (estimate)</h2>\n    <form class="grid-form" ' +
    'data-form="comp-input"><label>Company gross assets when shares were issued<input name="grossAssets" ' +
    `type="number" min="0" value="${esc(comp.grossAssets)}"></label><label class="check"><input type="checkbox" ` +
    `name="cCorp" ${comp.cCorp ? 'checked' : ''}> Company is a US C corporation</label></form>\n    ` +
    '<p class="muted">Shares bought directly from the company can exclude gains from tax after a holding ' +
    'period: for shares issued after July 4, 2025, 50% after 3 years, 75% after 4 and 100% after 5 (up to $15M ' +
    "or 10× cost); earlier shares need 5 years (up to $10M or 10× cost). The active-business test isn't " +
    'checked here. This is an estimate, not tax advice.</p>\n    <table><thead><tr><th>Certificate</th>' +
    '<th>Holder</th><th>Issued</th><th class="r">Years held</th><th class="r">Gain excluded now</th>' +
    '<th>Full exclusion from</th><th class="r">Exclusion cap</th></tr></thead>' +
    `<tbody>${rows.join('') || emptyRow(7, 'No certificates.')}</tbody></table></section>`
  );
}

/**
 * The balance-sheet figure, the Rule 701 limit and the Delaware franchise tax estimate.
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function limitCards(ctx, st) {
  return (
    '<section class="card"><h2>Company figures for the checks below</h2><form class="grid-form" ' +
    'data-form="comp-input"><label>Total gross assets (latest balance sheet)<input name="totalAssets" ' +
    `type="number" min="0" value="${ctx.esc(comp.totalAssets)}"></label></form></section>\n    ` +
    `${rule701Card(ctx, st)}\n    ${franchiseCard(ctx, st)}`
  );
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function rule701Card(ctx, st) {
  const { data, kpi, money, num } = ctx;
  const r = rule701(data, st, { totalAssets: comp.totalAssets });
  const kpis =
    kpi(`Granted since ${r.since}`, money(r.sold)) +
    kpi('Dollar limit', money(r.dollarLimit)) +
    kpi('Shares granted', num(r.shares)) +
    kpi('15% of outstanding common', num(r.shareLimit));
  const verdict = r.withinLimit ? 'Within the Rule 701 limit' : 'Over the Rule 701 limit: talk to counsel';
  const disclosure = r.disclosureNeeded ? '<span class="tag warn">Extra disclosure required (over $10M)</span>' : '';
  return (
    '<section class="card"><h2>Rule 701 limit on employee equity</h2>\n    <p class="muted">Private companies ' +
    'can offer equity to employees, advisors and consultants without registering under Rule 701 if what is sold ' +
    'in any 12 months stays under the largest of $1 million, 15% of total assets, or 15% of the outstanding ' +
    'shares of the class. Options count at their total exercise price on the grant date. Above $10 million in ' +
    `12 months, recipients must get financial statements and risk disclosures.</p>\n    <div class="kpis">${kpis}` +
    `</div>\n    <p><span class="tag ${r.withinLimit ? 'issued' : 'bad'}">${verdict}</span> ${disclosure}</p>` +
    '</section>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function franchiseCard(ctx, st) {
  const { data, kpi, money, num, price } = ctx;
  const tax = delawareFranchiseTax(data, st, { grossAssets: comp.totalAssets });
  const elsewhere = /delaware/i.test(data.company.state || '')
    ? ''
    : 'Your company is not marked as a Delaware corporation in settings.';
  const kpis =
    kpi('Authorized shares', num(tax.authorized)) +
    kpi('Issued shares', num(tax.issued)) +
    kpi('Authorized-shares method', money(tax.byShares)) +
    kpi('Assumed-par-value method', tax.byPar == null ? 'Enter gross assets' : money(tax.byPar)) +
    kpi('Lower amount due', money(tax.due));
  const assumed = () =>
    `<p class="muted">Assumed par = gross assets ÷ issued shares = ${price(Number(tax.assumedPar))}; assumed par ` +
    `value capital ${money(Number(tax.capital))} → $400 per $1 million or part.</p>`;
  return (
    '<section class="card"><h2>Delaware franchise tax (estimate)</h2>\n    <p class="muted">Delaware\'s bill uses ' +
    'the authorized-shares method by default, which grows with every authorized share. Filing with the ' +
    'assumed-par-value method uses gross assets and issued shares instead and is usually far lower. Both are ' +
    `capped at $200,000; the annual report fee is $${tax.reportFee}. ${elsewhere}</p>\n    ` +
    `<div class="kpis">${kpis}</div>\n    ${tax.assumedPar != null ? assumed() : ''}\n    <p class="muted">Due ` +
    'March 1 each year with the annual report. See <a href="#/deadlines">Deadlines</a>.</p></section>'
  );
}

/** @type {Record<string, string>} */
const DEADLINE_KINDS = {
  filing: 'Filing',
  tax: 'Tax',
  finance: 'Financing',
  people: 'People',
  investor: 'Investors',
  task: 'Your task',
};

/**
 * Deadlines from the records, with material events since the last recorded value, oldest first.
 * @param {PageContext} ctx
 */
function dueList(ctx) {
  const { data, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  const events = valuationAlerts(data, st, { asOf: ui.asOf })
    .filter((a) => a.kind.startsWith('material') && a.date)
    .map((a) => ({
      date: String(a.date),
      title: 'Material event since the last recorded value',
      detail: a.text,
      link: 'valuation',
      kind: 'tax',
      overdue: String(a.date) < ui.asOf,
    }));
  return [...deadlines(data, st, { from: ui.asOf, months: 12 }), ...events].sort((x, y) =>
    x.date.localeCompare(y.date),
  );
}

/** @param {PageContext} ctx */
function deadlinesView(ctx) {
  const { asOfBar, data, esc, kpi, ui } = ctx;
  const list = dueList(ctx);
  const soon = addMonths(ui.asOf, 1);
  const ahead = list.filter((d) => !d.overdue);
  const kpis =
    kpi('Overdue', list.filter((d) => d.overdue).length) +
    kpi('Next 30 days', ahead.filter((d) => d.date <= soon).length) +
    kpi('Next 12 months', ahead.length);
  const rows = list.map(
    (d) =>
      `<tr class=""><td>${esc(d.date)}${d.overdue ? ' <span class="tag overdue">Overdue</span>' : ''}</td>` +
      `<td>${DEADLINE_KINDS[d.kind] || esc(d.kind)}</td><td><b>${esc(d.title)}</b><br>` +
      `<span class="muted">${esc(d.detail)}</span></td><td><a href="#/${esc(d.link)}">Open</a></td></tr>`,
  );
  const mine = [...(data.tasks || [])].sort((a, b) => a.date.localeCompare(b.date));
  return (
    `<div class="head"><h1>Deadlines</h1>${asOfBar()}</div>\n  <p class="muted">Worked out from your records for ` +
    'the 12 months after the "as of" date (and the 60 days before it): state annual reports and franchise tax, ' +
    'SEC Form D after each first sale, Form 3921 for ISO exercises, 409A renewals, note maturities, cliffs, ' +
    `exercise windows after someone leaves, and option expirations.</p>\n  <div class="kpis">${kpis}</div>\n  ` +
    '<section class="card scroll"><table><thead><tr><th>Due</th><th>Type</th><th>What</th><th></th></tr></thead>' +
    `<tbody>\n  ${rows.join('') || emptyRow(4, 'Nothing due in this window.')}\n  </tbody></table></section>\n  ` +
    reminders(ctx, mine)
  );
}

/**
 * @param {PageContext} ctx
 * @param {import('./types.js').Task[]} mine
 */
function reminders(ctx, mine) {
  const { esc } = ctx;
  const items = mine.map(
    (t) =>
      `<li>${esc(t.date)} · ${t.done ? `<s>${esc(t.title)}</s>` : esc(t.title)} <button class="btn small" ` +
      `data-act="task-done" data-id="${esc(t.id)}">${t.done ? 'Reopen' : 'Done'}</button> ` +
      `<button class="btn ghost small" data-act="task-del" data-id="${esc(t.id)}">Remove</button></li>`,
  );
  return (
    '<section class="card"><h2>Your reminders</h2><form class="grid-form" data-form="task-add"><label>What' +
    '<input name="title" required placeholder="e.g. Annual stockholder meeting"></label><label>Due' +
    `<input name="date" type="date" value="${ctx.today()}" required></label>` +
    '<button class="btn primary">Add reminder</button></form>\n  ' +
    `${mine.length ? `<ul class="issues">${items.join('')}</ul>` : ''}</section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
async function onValueDelete(ctx, button) {
  if (!(await ctx.sure('Remove this 409A value?'))) return;
  ctx.data.fmvs = (ctx.data.fmvs || []).filter((f) => f.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

/** @param {PageContext} ctx */
function onForm3921Csv(ctx) {
  ctx.download(`form3921-${comp.year}.csv`, form3921Export(ctx.data, comp.year).csv, 'text/csv');
}

/** The same columns as the CSV, as a workbook. */
function onForm3921Xlsx(/** @type {PageContext} */ ctx) {
  const { head, cells } = form3921Export(ctx.data, comp.year);
  saveRows(`form3921-${comp.year}.csv`, head, cells);
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
function onTaskDone(ctx, button) {
  const task = (ctx.data.tasks || []).find((x) => x.id === button.dataset.id);
  if (!task) return;
  task.done = !task.done;
  ctx.save();
  ctx.render();
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
function onTaskDelete(ctx, button) {
  ctx.data.tasks = (ctx.data.tasks || []).filter((x) => x.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveValue(ctx, { fields, error }) {
  const { type, value, date, appraiser, reportDate, source } = fields;
  const recordedAt = new Date().toISOString();
  try {
    const entry = { type, value, date, appraiser, reportDate, note: source, id: uid('fmv'), by: ctx.user.email };
    recordFmv(ctx.data, { ...entry, recordedAt });
  } catch (e) {
    error(/** @type {Error} */ (e).message);
    return false;
  }
  ctx.save();
  return true;
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveTask(ctx, { fields }) {
  const task = { id: uid('task'), title: fields.title.trim(), date: fields.date, done: false };
  (ctx.data.tasks || (ctx.data.tasks = [])).push(task);
  ctx.save();
}

// The figures take effect as they are typed: submitting them does nothing more.
const submitIgnored = () => false;

/**
 * @param {PageContext} ctx
 * @param {AppEvent} event a change event of the app
 */
function onFigureChange(ctx, event) {
  if (event.target.closest('form')?.dataset.form !== 'comp-input') return;
  const input = event.target;
  const figures = /** @type {Record<string, unknown>} */ (comp);
  if (input.name === 'cCorp') comp.cCorp = input.checked;
  else if (input.name in comp) figures[input.name] = Number(input.value);
  ctx.keepFocus(ctx.render);
}

/**
 * Compliance & tax, and Deadlines.
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function complianceFeature(ctx) {
  return {
    reset: () => {
      Object.assign(comp, figures());
    },
    pages: { compliance: () => complianceView(ctx), deadlines: () => deadlinesView(ctx) },
    nav: [
      { group: 'Governance', page: 'compliance', label: 'Compliance & tax', after: null },
      { group: 'Governance', page: 'deadlines', label: 'Deadlines', after: 'compliance' },
    ],
    actions: {
      'fmv-del': (button) => onValueDelete(ctx, button),
      'f3921-csv': () => onForm3921Csv(ctx),
      'f3921-xlsx': () => onForm3921Xlsx(ctx),
      'task-done': (button) => onTaskDone(ctx, button),
      'task-del': (button) => onTaskDelete(ctx, button),
    },
    forms: {
      'fmv-add': (submission) => saveValue(ctx, submission),
      'task-add': (submission) => saveTask(ctx, submission),
      'comp-input': submitIgnored,
    },
    saved: { 'fmv-add': 'Value recorded.', 'task-add': 'Reminder added.' },
    listeners: { change: (event) => onFigureChange(ctx, event) },
  };
}
