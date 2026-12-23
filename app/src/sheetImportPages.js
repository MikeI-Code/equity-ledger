// @ts-check
// Reports > Import from a spreadsheet: download a template, check the filled file, get the rows that are wrong,
// preview what will be added, then add it all at once.
import { canWrite } from './store.js';
import { saveBlob } from './docStore.js';
import { readCsv, writeCsv } from './csv.js';
import { readXlsx, writeXlsx } from './xlsx.js';
import { checkImport, errorTable, IMPORT_KINDS } from './sheetImport.js';
import { templateSheets } from './sheetTemplate.js';
import { recordLines, importEffect } from './sheetPreview.js';
import { addAndSave, shownAs } from './sheetApply.js';
import { saveWorkbook } from './sheetExport.js';
import { OFFICE_LIMITS } from './officeZip.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./sheetImport.js').Plan} Plan */
/** @typedef {{ kind: string, fileName: string, table: string[][], plan: Plan, seen?: string }} Checked */

/** @type {Checked | null} */
let checked = null;
/** Set while a file is being added, so that a second click does nothing. */
let adding = false;

const SHOWN = 200;
const RECORD_HEAD = ['Row', 'Date', 'Entry', 'Details'];

const columnsOf = (/** @type {{ columns: import('./sheetImport.js').Column[] }} */ kind) =>
  kind.columns.map((c) => c.header + (c.required ? ' *' : '')).join(', ');

function templateCard(/** @type {PageContext} */ ctx) {
  const rows = Object.entries(IMPORT_KINDS).map(([id, kind]) => `<tr><td>${kind.label}</td><td>
  <button type="button" class="btn small" data-act="imp-template" data-kind="${id}">Excel</button>
  <button type="button" class="btn small" data-act="imp-template" data-kind="${id}" data-format="records">Excel with
  current records</button>
  <button type="button" class="btn small" data-act="imp-template" data-kind="${id}" data-format="csv">CSV</button>
  </td><td class="muted">${ctx.esc(columnsOf(kind))}</td></tr>`);
  return `<section class="card scroll"><h2>1. Download a template</h2><p class="muted">Fill one row for each record.
  Columns marked * must be filled. Dates are written YYYY-MM-DD. Add people before the records that name them.
  The Excel template lists the allowed values and offers them as dropdowns.</p>
  <table><thead><tr><th>Records</th><th>Template</th><th>Columns</th></tr></thead><tbody>${rows.join('')}</tbody>
  </table></section>`;
}

function uploadCard() {
  const options = Object.entries(IMPORT_KINDS).map(([id, k]) =>
    `<option value="${id}"${checked?.kind === id ? ' selected' : ''}>${k.label}</option>`);
  return `<section class="card"><h2>2. Check the file</h2><form class="grid-form" data-form="imp-check">
  <label>The file holds<select name="kind">${options.join('')}</select></label>
  <label>Excel or CSV file<input name="file" type="file" accept=".xlsx,.csv" required></label>
  <button class="btn primary">Check</button></form><p class="muted">Nothing is saved by checking.</p></section>`;
}

const table = (/** @type {PageContext} */ ctx, /** @type {string[]} */ head, /** @type {string[][]} */ rows) =>
  `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, SHOWN)
    .map((r) => `<tr>${r.map((v) => `<td>${ctx.esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  + (rows.length > SHOWN ? `<p class="muted">The first ${SHOWN} of ${rows.length} are shown.</p>` : '');

const rowsTable = (/** @type {PageContext} */ ctx, /** @type {{ row: number, message: string }[]} */ list,
  /** @type {string} */ head) => table(ctx, ['Row', head], list.map((e) => [String(e.row), e.message]));

/** What is wrong, and what could not be checked because of it. */
function wrongPart(/** @type {PageContext} */ ctx, /** @type {Plan} */ plan) {
  const unchecked = plan.unchecked.length ? `<p>${plan.unchecked.length} more rows could not be checked until those
    are put right.</p>${rowsTable(ctx, plan.unchecked, 'Why')}` : '';
  return `<p class="error" role="alert">${plan.errors.length} of ${plan.rows} rows are wrong. Nothing has been added.
  Download your file with the problems marked, correct it and check it again.</p><p class="row">
  <button type="button" class="btn primary" data-act="imp-errors">Download the file with problems marked</button></p>
  ${rowsTable(ctx, plan.errors, 'What is wrong')}${unchecked}`;
}

/** The records a good file adds, what it changes, and the rows worth a second look. */
function previewPart(/** @type {PageContext} */ ctx, /** @type {Plan} */ plan) {
  const effect = importEffect(ctx.data, plan, ctx.today());
  const changes = (/** @type {{ label: string, before: number, after: number }[]} */ list) =>
    list.map((c) => [c.label, ctx.num(c.before), ctx.num(c.after)]);
  const similar = plan.warnings.length ? `<div class="notice" role="alert"><p>${plan.warnings.length} rows look like
    something already there. Check that they are not recorded twice.</p>${rowsTable(ctx, plan.warnings, 'Why')}</div>`
    : '';
  return `<p>All ${plan.rows} rows are fine. Nothing is saved yet.</p>${similar}
  <h3>Effect as of ${ctx.esc(effect.date)}</h3>${table(ctx, ['', 'Before', 'After'], changes(effect.totals))}
  ${effect.holders.length ? table(ctx, ['Fully diluted shares of', 'Before', 'After'], changes(effect.holders)) : ''}
  <h3>Records that will be added</h3><p><button type="button" class="btn small" data-act="imp-records">Download all of
  them (Excel)</button></p>${table(ctx, RECORD_HEAD, recordLines(ctx.data, plan))}
  <p class="row"><button type="button" class="btn primary" data-act="imp-apply">Add all ${plan.rows} rows</button>
  <button type="button" class="btn" data-act="imp-clear">Cancel</button></p>`;
}

function resultCard(/** @type {PageContext} */ ctx) {
  if (!checked) return '';
  const { plan, fileName } = checked;
  const head = `<section class="card scroll"><h2>3. ${ctx.esc(fileName)}</h2>`;
  if (plan.fileProblems.length) {
    return `${head}<div role="alert"><p class="error">The file cannot be imported:</p><ul>${plan.fileProblems
      .map((p) => `<li>${ctx.esc(p)}</li>`).join('')}</ul></div></section>`;
  }
  return `${head}${plan.errors.length ? wrongPart(ctx, plan) : previewPart(ctx, plan)}</section>`;
}

function view(/** @type {PageContext} */ ctx) {
  const head = '<div class="head"><h1>Import from a spreadsheet</h1><a class="btn" href="#/reports">Reports</a></div>';
  if (!canWrite()) return `${head}<p>You have view-only access to this company, so you cannot import.</p>`;
  return `${head}${templateCard(ctx)}${uploadCard()}${resultCard(ctx)}`;
}

function onTemplate(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const spec = IMPORT_KINDS[button.dataset.kind || ''];
  if (!spec) return;
  const name = `import-${button.dataset.kind}`;
  if (button.dataset.format === 'csv') {
    return saveBlob(new Blob([writeCsv([spec.columns.map((c) => c.header)])], { type: 'text/csv' }), `${name}.csv`);
  }
  const withRecords = button.dataset.format === 'records' && canWrite();
  const sheets = templateSheets(ctx.data, String(button.dataset.kind), { today: ctx.today(), withRecords });
  saveWorkbook(name, writeXlsx(sheets));
}

/** The first sheet of a workbook, or the rows of a CSV file. */
async function rowsOf(/** @type {File} */ file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.xlsx$/i.test(file.name)) {
    const sheets = await readXlsx(bytes);
    return (sheets[0]?.rows || []).map((row) => row.map((v) => String(v ?? '')));
  }
  return readCsv(bytes);
}

async function check(/** @type {PageContext} */ ctx, /** @type {Submission} */ { form, fields, error }) {
  const file = /** @type {File | string | null} */ (new FormData(form).get('file'));
  if (!canWrite()) return error('You have view-only access to this company.');
  if (!file || typeof file === 'string' || !file.size) return error('Choose an Excel or CSV file.');
  if (file.size > OFFICE_LIMITS.maxFileBytes) return error('The file is larger than 5 MB.');
  checked = null;
  const empty = {
    errors: [], rows: 0, people: [], entries: [], summary: [], lines: [], personLines: [], warnings: [],
    unchecked: [], key: '',
  };
  try {
    const rows = await rowsOf(file);
    const plan = checkImport(ctx.data, fields.kind, rows, ctx.user.email);
    checked = { kind: fields.kind, fileName: file.name, table: rows, plan, seen: shownAs(ctx.data, plan) };
  } catch (e) {
    const problem = e instanceof Error ? e.message : String(e);
    checked = { kind: fields.kind, fileName: file.name, table: [], plan: { ...empty, fileProblems: [problem] } };
  }
  ctx.render();
}

function onErrors() {
  if (!checked) return;
  const rows = errorTable(checked.table, [...checked.plan.errors, ...checked.plan.unchecked]);
  const columns = rows[0].map((header, i) => ({ header, width: i === rows[0].length - 1 ? 70 : 20 }));
  saveWorkbook(`import-problems-${checked.kind}`, writeXlsx([{ name: 'Import', columns, rows: rows.slice(1) }]));
}

/** Every record of the preview, however many there are. */
function onRecords(/** @type {PageContext} */ ctx) {
  if (!checked) return;
  const columns = RECORD_HEAD.map((header, i) => ({ header, width: i === 3 ? 100 : 16 }));
  const rows = recordLines(ctx.data, checked.plan);
  saveWorkbook(`import-records-${checked.kind}`, writeXlsx([{ name: 'Records', columns, rows }]));
}

/** Asks before writing, as the other imports do. */
function confirmAdd(/** @type {PageContext} */ ctx, /** @type {Plan} */ plan) {
  const what = [
    plan.people.length ? `${plan.people.length} stakeholders` : '',
    plan.entries.length ? `${plan.entries.length} ledger entries` : '',
  ].filter(Boolean).join(' and ');
  const similar = plan.warnings.length
    ? ` ${plan.warnings.length} rows look like something already there.` : '';
  return ctx.sure(`Add ${what} to ${ctx.data.company.name}?${similar}`, { confirmLabel: 'Add to this company' });
}

async function onApply(/** @type {PageContext} */ ctx) {
  const file = checked;
  if (!file || adding || !canWrite()) return;
  adding = true;
  try {
    if (!(await confirmAdd(ctx, file.plan)) || checked !== file) return;
    const result = await addAndSave(ctx, file.kind, file.table, file.seen || '');
    if (result.added) checked = null;
    else Object.assign(file, { plan: result.plan, seen: shownAs(ctx.data, result.plan) });
    ctx.render();
    ctx.toast(result.message, result.saved ? undefined : 'error');
  } finally {
    adding = false;
  }
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function sheetImportFeature(ctx) {
  return {
    reset: () => {
      checked = null;
      adding = false;
    },
    pages: { 'import-sheet': () => view(ctx) },
    parents: { 'import-sheet': 'reports' },
    nav: [{ group: 'Documents', page: 'import-sheet', label: 'Import', after: 'reports' }],
    actions: {
      'imp-template': (button) => onTemplate(ctx, button),
      'imp-errors': () => onErrors(),
      'imp-records': () => onRecords(ctx),
      'imp-apply': () => onApply(ctx),
      'imp-clear': () => onClear(ctx),
    },
    forms: {
      'imp-check': (submission) => saveCheck(ctx, submission),
    },
  };
}

function onClear(/** @type {PageContext} */ ctx) {
  checked = null;
  ctx.render();
}

async function saveCheck(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  await check(ctx, submission);
  return false; // the page is redrawn by check itself
}
