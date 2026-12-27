// @ts-check
// Reports: a library of ready-made reports by category, and a builder for custom ones. Customise picks the
// date, period and columns and previews the result; Generate downloads it as a spreadsheet (CSV); setups can
// be saved as your own reports.
import { REPORTS, REPORT_CATEGORIES, runReport } from './reports.js';
import { reportWorkbook, saveWorkbook } from './sheetExport.js';
import { applyChange, isBuilderDef, newDef, renderBuilder, runCustom, saveDef, toCSV } from './reportBuilder.js';
import { page } from './docs.js';
import { uid } from './model.js';

/**
 * @typedef {import('./pageContext.js').PageContext} PageContext
 * @typedef {import('./registry.js').Submission} Submission
 * @typedef {import('./registry.js').AppEvent} AppEvent
 * @typedef {import('./types.js').SavedReport} SavedReport
 * @typedef {typeof REPORTS[number]} Report
 * @typedef {{ asOf: string, from: string, to: string, months: number, columns: string[] }} Options
 */

const PCT_KEYS = new Set(['pctOutstanding', 'pctFD', 'used', 'discount', 'rate']);
const PRICE_KEYS = new Set(['strike', 'price', 'value', 'fmv']);
const MONEY_KEYS = new Set(['amount', 'cash', 'paid', 'spread', 'cap', 'costToExercise']);
const BUILDER_CLICKS = new Set(['col-up', 'col-down', 'f-add', 'f-del', 'csv', 'xlsx']);

/** What is being looked at, kept while the app is open: the options of each report and the builder's draft. */
function viewState() {
  return {
    /** @type {Record<string, Options>} */
    options: {},
    /** @type {Set<string>} saved reports whose options have been loaded */
    loaded: new Set(),
    /** @type {any} the definition the builder is editing (reportBuilder.js owns its shape) */
    builder: null,
    /** @type {string | null} the saved report the builder's draft came from */
    builderFor: null,
  };
}
/** @typedef {ReturnType<typeof viewState>} State */

/**
 * @param {PageContext} ctx
 * @param {State} state
 * @param {string} id
 * @returns {Options}
 */
function reportOptions(ctx, state, id) {
  return state.options[id] || (state.options[id] = { asOf: ctx.ui.asOf, from: '', to: '', months: 12, columns: [] });
}

/**
 * A figure as the printed report and the builder's preview show it.
 * @param {PageContext} ctx
 * @returns {(key: string, value: unknown) => string}
 */
function formatter(ctx) {
  return (key, value) => {
    if (value === '' || value == null) return '';
    if (typeof value !== 'number') return ctx.esc(value);
    if (PCT_KEYS.has(key)) return ctx.pct(value);
    if (PRICE_KEYS.has(key)) return ctx.price(value);
    if (MONEY_KEYS.has(key)) return ctx.money(value);
    return ctx.num(value);
  };
}

/**
 * @param {PageContext} ctx
 * @param {Report} report
 * @param {SavedReport} [saved]
 */
function reportCard(ctx, report, saved) {
  const remove = (/** @type {string} */ id) =>
    `<button class="btn ghost small" data-act="rp-del" data-id="${ctx.esc(id)}">Remove</button>`;
  return (
    `<li><b>${ctx.esc(saved ? saved.name : report.name)}</b><span class="muted">` +
    `${ctx.esc(saved ? `Based on ${report.name}` : report.blurb)}</span><span class="row">` +
    `<a class="btn small" href="#/report/${ctx.esc(report.id)}` +
    `${saved ? '?custom=' + ctx.esc(saved.id) : ''}">Customise</a>` +
    `<button class="btn small primary" data-act="rp-gen" data-id="${ctx.esc(report.id)}" ` +
    `data-custom="${saved ? ctx.esc(saved.id) : ''}">Generate</button>${saved ? remove(saved.id) : ''}</span></li>`
  );
}

/**
 * A saved setup of a report this version does not have (from a newer version, or a damaged file).
 * @param {PageContext} ctx
 * @param {SavedReport} saved
 */
function unknownReportCard(ctx, saved) {
  return (
    `<li><b>${ctx.esc(saved.name)}</b><span class="muted">This version of the app does not have the report it was ` +
    'saved from, so it cannot be shown or downloaded.</span><span class="row">' +
    `<button class="btn ghost small" data-act="rp-del" data-id="${ctx.esc(saved.id)}">Remove</button></span></li>`
  );
}

/**
 * The saved reports, built ones first.
 * @param {PageContext} ctx
 * @param {(text: string) => boolean} match
 */
function savedReports(ctx, match) {
  const all = ctx.data.customReports || [];
  const built = all.filter(isBuilderDef);
  const builtItems = built
    .filter((c) => match(c.name))
    .map(
      (/** @type {SavedReport} */ c) =>
        `<li><b>${ctx.esc(c.name)}</b><span class="muted">Custom report</span><span class="row">` +
        `<a class="btn small" href="#/report-builder?custom=${ctx.esc(c.id)}">Edit</a>` +
        `<button class="btn small primary" data-act="bld-csv-saved" ` +
        `data-id="${ctx.esc(c.id)}">Download (CSV)</button>` +
        `<button class="btn small" data-act="bld-xlsx-saved" data-id="${ctx.esc(c.id)}">Excel</button>` +
        `<button class="btn ghost small" data-act="rp-del" data-id="${ctx.esc(c.id)}">Remove</button></span></li>`,
    );
  const basedItems = all
    .filter((c) => !isBuilderDef(c) && match(c.name))
    .map((c) => {
      const report = REPORTS.find((r) => r.id === c.base);
      return report ? reportCard(ctx, report, c) : unknownReportCard(ctx, c);
    });
  const empty = built.length
    ? ''
    : '<li class="muted">No saved reports yet. Open a report with Customise and save the setup.</li>';
  return (
    `<section class="card"><ul class="steps">${builtItems.join('')}` + `${basedItems.join('') || empty}</ul></section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {(text: string) => boolean} match
 */
function readyMade(ctx, match) {
  return REPORT_CATEGORIES.map((category) => {
    const list = REPORTS.filter((r) => r.category === category && (match(r.name) || match(r.blurb)));
    const cards = list.map((r) => reportCard(ctx, r)).join('');
    return list.length ? `<section class="card"><h2>${category}</h2><ul class="steps">${cards}</ul></section>` : '';
  }).join('');
}

/** @param {PageContext} ctx */
function reportsView(ctx) {
  const { asOfBar, data, esc, query } = ctx;
  const custom = query().get('tab') === 'custom';
  const search = (query().get('search') || '').toLowerCase();
  const match = (/** @type {string} */ text) => !search || text.toLowerCase().includes(search);
  return (
    `<div class="head"><h1>Reports</h1>${asOfBar()}</div>\n  <p class="muted">Ready-made reports worked out from ` +
    'your ledger as of the date above. Generate downloads a spreadsheet; Customise lets you pick the date, period ' +
    'and columns, preview, print, or save the setup as your own report.</p>\n  <nav class="tabs" ' +
    `aria-label="Report lists"><a href="#/reports" class="${custom ? '' : 'on'}">Ready-made (${REPORTS.length})</a>` +
    `<a href="#/reports?tab=custom" class="${custom ? 'on' : ''}">Your reports ` +
    `(${(data.customReports || []).length})</a></nav>\n  <div class="row">` +
    '<a class="btn primary" href="#/report-builder">New custom report</a><button class="btn" data-act="ocf-export">' +
    'Export Open Cap Table (OCF)</button><button class="btn" data-act="ocf-import">Import Open Cap Table (OCF)' +
    '</button></div>\n  <form class="row" data-form="rp-search">' +
    `<input name="search" value="${esc(search)}" placeholder="Search reports" aria-label="Search reports">` +
    '<button class="btn small">Search</button></form>\n  ' +
    (custom ? savedReports(ctx, match) : readyMade(ctx, match))
  );
}

/**
 * @param {PageContext} ctx
 * @param {State} state
 */
function builderView(ctx, state) {
  const id = ctx.query().get('custom') || '';
  if (state.builderFor !== id || !state.builder) {
    const saved = (ctx.data.customReports || []).find((c) => c.id === id && isBuilderDef(c));
    state.builder = saved ? structuredClone(saved) : newDef();
    state.builderFor = id;
  }
  return (
    '<div class="head"><h1>Report builder</h1></div><p class="muted"><a href="#/reports?tab=custom">‹ Your ' +
    'reports</a> · Pick a source, columns and filters; the preview updates as you go.</p>' +
    renderBuilder(ctx.data, state.builder, formatter(ctx))
  );
}

/**
 * The options form of one report, with the column picker and the save form.
 * @param {PageContext} ctx
 * @param {{ report: Report, options: Options, result: ReturnType<typeof runReport>, saved?: SavedReport }} view
 */
function optionsCard(ctx, { report, options, result, saved }) {
  const { esc } = ctx;
  const id = report.id;
  const chosen = new Set(result.columns.map((/** @type {string[]} */ c) => c[0]));
  const date = (/** @type {string} */ label, /** @type {string} */ name, /** @type {string} */ value) =>
    `<label>${label}<input name="${name}" type="date" value="${esc(value)}"></label>`;
  const period = report.period ? date('From', 'from', options.from) + date('To', 'to', options.to) : '';
  const months = report.months
    ? `<label>Months ahead<input name="months" type="number" min="1" max="36" value="${esc(options.months)}"></label>`
    : '';
  const columns = result.allColumns.map(
    (/** @type {string[]} */ [key, label]) =>
      `<label class="check"><input type="checkbox" data-rpcol="${esc(key)}" data-id="${id}" ` +
      `${chosen.has(key) ? 'checked' : ''}> ${esc(label)}</label>`,
  );
  return (
    `<section class="card"><form class="grid-form" data-form="rp-opts" data-id="${id}">\n    ` +
    `${date('As of', 'asOf', options.asOf)}\n    ${period}\n    ${months}</form>\n    ` +
    `<details class="pop"><summary class="btn small">Columns (${result.columns.length} of ` +
    `${result.allColumns.length})</summary><div class="pop-body">${columns.join('')}</div></details>\n    ` +
    `<div class="row"><button class="btn primary" data-act="rp-gen" data-id="${id}">Download (CSV)</button>` +
    `<button class="btn" data-act="rp-xlsx" data-id="${id}">Download (Excel)</button>` +
    `<button class="btn" data-act="rp-print" data-id="${id}">Print</button></div>\n    ` +
    `<form class="row" data-form="rp-save" data-id="${id}"><input name="name" required ` +
    'placeholder="Name for your report" aria-label="Report name" ' +
    `value="${esc(saved ? saved.name : '')}"><button class="btn small">` +
    `${saved ? 'Save as new' : 'Save as my report'}</button></form></section>`
  );
}

/**
 * The preview of a report's rows.
 * @param {PageContext} ctx
 * @param {ReturnType<typeof runReport>} result
 */
function preview(ctx, { columns, rows }) {
  const format = formatter(ctx);
  const align = (/** @type {unknown} */ value) => (typeof value === 'number' ? 'r' : '');
  const table = () => {
    const heads = columns.map(
      (/** @type {string[]} */ [key, label]) => `<th class="${align(rows[0][key])}">${ctx.esc(label)}</th>`,
    );
    const lines = rows
      .slice(0, 200)
      .map(
        (/** @type {Record<string, unknown>} */ row) =>
          `<tr>${columns
            .map((/** @type {string[]} */ [key]) => `<td class="${align(row[key])}">${format(key, row[key])}</td>`)
            .join('')}</tr>`,
      );
    return `<table><thead><tr>${heads.join('')}</tr></thead><tbody>${lines.join('')}</tbody></table>`;
  };
  return (
    `<section class="card scroll"><h2>${ctx.num(rows.length)} row${rows.length === 1 ? '' : 's'}` +
    `${rows.length > 200 ? ' (first 200 shown)' : ''}</h2>` +
    `${rows.length ? table() : '<p class="muted">Nothing to report for these settings.</p>'}</section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {State} state
 * @param {string} id
 */
function reportView(ctx, state, id) {
  const report = REPORTS.find((r) => r.id === id);
  if (!report) return '<p>Report not found. <a href="#/reports">All reports</a></p>';
  const customId = ctx.query().get('custom');
  const saved = (ctx.data.customReports || []).find((c) => c.id === customId);
  if (saved && !state.loaded.has(saved.id)) {
    state.options[id] = { ...reportOptions(ctx, state, id), ...saved.opts };
    state.loaded.add(saved.id);
  }
  const options = reportOptions(ctx, state, id);
  const result = runReport(ctx.data, report, options);
  return (
    `<div class="head"><h1>${ctx.esc(saved ? saved.name : report.name)}</h1>` +
    `<span class="tag">${report.category}</span></div>\n  <p class="muted"><a href="#/reports">‹ All reports</a> · ` +
    `${ctx.esc(report.blurb)}</p>\n  ${optionsCard(ctx, { report, options, result, saved })}\n  ` +
    preview(ctx, result)
  );
}

/**
 * @param {PageContext} ctx
 * @param {State} state
 * @param {HTMLElement} button
 */
function onGenerate(ctx, state, button) {
  const chosen = chosenReport(ctx, state, button);
  if (!chosen) return;
  const { result, name } = chosen;
  ctx.downloadRows(
    `${name}.csv`,
    result.columns.map((/** @type {string[]} */ x) => x[1]),
    result.rows.map((/** @type {Record<string, unknown>} */ row) =>
      result.columns.map((/** @type {string[]} */ [key]) => row[key] ?? ''),
    ),
  );
}

/** The same report as an Excel workbook. */
function onExcel(
  /** @type {PageContext} */ ctx, /** @type {State} */ state, /** @type {HTMLElement} */ button,
) {
  const chosen = chosenReport(ctx, state, button);
  if (chosen) saveWorkbook(chosen.name, reportWorkbook(chosen.title, chosen.result, PCT_KEYS));
}

/**
 * The report a download button stands for, run with its options, and the name to save it under.
 * @param {PageContext} ctx
 * @param {State} state
 * @param {HTMLElement} button
 */
function chosenReport(ctx, state, button) {
  const report = REPORTS.find((r) => r.id === button.dataset.id);
  if (!report) return null;
  const saved = (ctx.data.customReports || []).find((x) => x.id === button.dataset.custom);
  const options = /** @type {Options} */ (
    saved ? { asOf: ctx.ui.asOf, ...saved.opts } : reportOptions(ctx, state, report.id)
  );
  const result = runReport(ctx.data, report, options);
  const title = saved ? saved.name : report.name;
  const name = `${title.replace(/[^\w-]+/g, '-').toLowerCase()}-${result.options.asOf}`;
  return { result, name, title };
}

/**
 * @param {PageContext} ctx
 * @param {State} state
 * @param {HTMLElement} button
 */
function onPrint(ctx, state, button) {
  const { data, esc } = ctx;
  const report = /** @type {Report} */ (REPORTS.find((r) => r.id === button.dataset.id));
  const options = reportOptions(ctx, state, report.id);
  const { columns, rows } = runReport(data, report, options);
  const format = formatter(ctx);
  const span = `${options.from || 'start'} to ${options.to || options.asOf}`;
  const period = options.from || options.to ? ` · period ${ctx.esc(span)}` : '';
  const heads = columns.map((/** @type {string[]} */ [, label]) => `<th>${esc(label)}</th>`);
  const lines = rows.map(
    (/** @type {Record<string, unknown>} */ row) =>
      `<tr>${columns.map((/** @type {string[]} */ [key]) => `<td>${format(key, row[key])}</td>`).join('')}</tr>`,
  );
  const body =
    `<h1>${esc(report.name)}</h1><p class="sub">${esc(data.company.name)} · ` +
    `as of ${ctx.esc(options.asOf)}${period}</p>\n` +
    `    <table><tr>${heads.join('')}</tr>${lines.join('')}</table>`;
  ctx.showHtml(page(report.name, body), report.name);
}

/**
 * @param {PageContext} ctx
 * @param {{ name?: string }} definition
 */
function downloadCustom(ctx, definition) {
  const result = runCustom(ctx.data, definition);
  ctx.download((definition.name || 'report') + '.csv', toCSV(result.columns, result.rows), 'text/csv');
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
function onDownloadSaved(ctx, button) {
  const saved = (ctx.data.customReports || []).find((x) => x.id === button.dataset.id);
  if (saved) downloadCustom(ctx, saved);
}

/** A report made in the builder, as an Excel workbook. */
function excelCustom(/** @type {PageContext} */ ctx, /** @type {{ name?: string }} */ definition) {
  const title = definition.name || 'report';
  saveWorkbook(title.replace(/[^\w-]+/g, '-'), reportWorkbook(title, runCustom(ctx.data, definition), PCT_KEYS));
}
function onDownloadExcel(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const saved = (ctx.data.customReports || []).find((x) => x.id === button.dataset.id);
  if (saved) excelCustom(ctx, saved);
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
function onDelete(ctx, button) {
  ctx.data.customReports = (ctx.data.customReports || []).filter((x) => x.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

/**
 * The builder's [data-bld] controls change the working definition, then the page redraws.
 * @param {PageContext} ctx
 * @param {State} state
 * @param {AppEvent} event
 * @param {boolean} isClick a click on a button, rather than a change of a field
 */
function onBuilderControl(ctx, state, event, isClick) {
  const control = event.target.closest('[data-bld]');
  if (!control || !state.builder) return;
  const kind = control.dataset.bld;
  if (BUILDER_CLICKS.has(kind) !== isClick) return;
  if (isClick) event.preventDefault();
  if (kind === 'csv') return downloadCustom(ctx, state.builder);
  if (kind === 'xlsx') return excelCustom(ctx, state.builder);
  let change;
  if (isClick) change = kind === 'f-del' ? { i: +control.dataset.i } : { key: control.dataset.key };
  else if (kind === 'col') change = { key: control.dataset.key, checked: control.checked };
  else change = { value: control.value, i: +control.dataset.i };
  state.builder = applyChange(state.builder, kind, change);
  ctx.render();
}

/**
 * @param {PageContext} ctx
 * @param {State} state
 * @param {Submission} submission
 */
function saveBuilder(ctx, state, { form }) {
  if (!state.builder) return false;
  const name = (new FormData(form).get('name') || '').toString().trim() || 'Custom report';
  state.builder = saveDef(ctx.data, state.builder, name);
  state.builderFor = state.builder.id;
  ctx.save();
  ctx.go('reports?tab=custom');
  return false;
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveSearch(ctx, { fields }) {
  location.hash = ctx.withQuery('reports', { search: fields.search.trim() });
  return false;
}

/**
 * @param {PageContext} ctx
 * @param {State} state
 * @param {Submission} submission
 */
function saveReportSetup(ctx, state, { form, fields }) {
  const base = form.dataset.id || '';
  const { from, to, months, columns } = reportOptions(ctx, state, base);
  const opts = { from, to, months, columns: [...columns] };
  const saved = { id: uid('rep'), base, name: fields.name.trim(), opts };
  (ctx.data.customReports || (ctx.data.customReports = [])).push(saved);
  ctx.save();
  ctx.go('reports?tab=custom');
  return false;
}

// The options take effect as they are changed: submitting them does nothing more.
const submitIgnored = () => false;

/**
 * @param {PageContext} ctx
 * @param {State} state
 * @param {AppEvent} event a change event of the app
 */
function onOptionsChange(ctx, state, event) {
  const { app, keepFocus, render, today } = ctx;
  if (event.target.matches('[data-rpcol]')) {
    const options = reportOptions(ctx, state, event.target.dataset.id);
    const boxes = /** @type {HTMLInputElement[]} */ ([...app.querySelectorAll('[data-rpcol]')]);
    options.columns = boxes.filter((x) => x.checked).map((x) => x.dataset.rpcol || '');
    render();
    app.querySelector('details.pop')?.setAttribute('open', '');
  }
  const form = event.target.closest('form');
  if (form?.dataset.form === 'rp-opts') {
    const d = Object.fromEntries(new FormData(form));
    Object.assign(reportOptions(ctx, state, form.dataset.id), {
      asOf: d.asOf || today(),
      from: d.from || '',
      to: d.to || '',
      months: Number(d.months) || 12,
    });
    keepFocus(render);
  }
}

/**
 * The report library and the report builder.
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function reportFeature(ctx) {
  const state = viewState();
  return {
    reset: () => {
      Object.assign(state, viewState());
    },
    pages: {
      reports: () => reportsView(ctx),
      report: (id) => reportView(ctx, state, id),
      'report-builder': () => builderView(ctx, state),
    },
    parents: { report: 'reports', 'report-builder': 'reports' },
    nav: [{ group: 'Documents', page: 'reports', label: 'Reports', after: 'templates' }],
    actions: {
      'rp-gen': (button) => onGenerate(ctx, state, button),
      'rp-xlsx': (button) => onExcel(ctx, state, button),
      'rp-print': (button) => onPrint(ctx, state, button),
      'rp-del': (button) => onDelete(ctx, button),
      'bld-csv-saved': (button) => onDownloadSaved(ctx, button),
      'bld-xlsx-saved': (button) => onDownloadExcel(ctx, button),
    },
    forms: {
      'bld-save': (submission) => saveBuilder(ctx, state, submission),
      'rp-search': (submission) => saveSearch(ctx, submission),
      'rp-save': (submission) => saveReportSetup(ctx, state, submission),
      'rp-opts': submitIgnored,
    },
    listeners: {
      click: (event) => onBuilderControl(ctx, state, event, true),
      change: (event) => {
        onBuilderControl(ctx, state, event, false);
        onOptionsChange(ctx, state, event);
      },
    },
  };
}
