// @ts-check
// Reports > Import from a spreadsheet: download a template, check the filled file, get the rows that are wrong,
// preview what will be added, then add it all at once.
import { canWrite } from './store.js';
import { saveBlob } from './docStore.js';
import { readCsv, writeCsv } from './csv.js';
import { readXlsx, writeXlsx } from './xlsx.js';
import { checkImport, applyImport, errorTable, IMPORT_KINDS } from './sheetImport.js';
import { saveWorkbook } from './sheetExport.js';
import { OFFICE_LIMITS } from './officeZip.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./sheetImport.js').Plan} Plan */
/** @typedef {{ kind: string, fileName: string, table: string[][], plan: Plan }} Checked */

/** @type {Checked | null} */
let checked = null;

const SHOWN = 200;

const columnsOf = (/** @type {{ columns: import('./sheetImport.js').Column[] }} */ kind) =>
  kind.columns.map((c) => c.header + (c.required ? ' *' : '')).join(', ');

function templateCard(/** @type {PageContext} */ ctx) {
  const rows = Object.entries(IMPORT_KINDS).map(([id, kind]) => `<tr><td>${kind.label}</td><td>
  <button type="button" class="btn small" data-act="imp-template" data-kind="${id}">Excel</button>
  <button type="button" class="btn small" data-act="imp-template" data-kind="${id}" data-format="csv">CSV</button>
  </td><td class="muted">${ctx.esc(columnsOf(kind))}</td></tr>`);
  return `<section class="card scroll"><h2>1. Download a template</h2><p class="muted">Fill one row for each record.
  Columns marked * must be filled. Dates are written YYYY-MM-DD. Add people before the records that name them.</p>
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

function resultCard(/** @type {PageContext} */ ctx) {
  if (!checked) return '';
  const { plan, fileName } = checked;
  const head = `<section class="card scroll"><h2>3. ${ctx.esc(fileName)}</h2>`;
  if (plan.fileProblems.length) {
    return `${head}<div role="alert"><p class="error">The file cannot be read:</p><ul>${plan.fileProblems
      .map((p) => `<li>${ctx.esc(p)}</li>`).join('')}</ul></div></section>`;
  }
  if (plan.errors.length) {
    const rows = plan.errors.map((e) => [String(e.row), e.message]);
    return `${head}<p class="error" role="alert">${plan.errors.length} of ${plan.rows} rows are wrong. Nothing has been
    added. Correct them in your file and check it again.</p><p class="row">
    <button type="button" class="btn primary" data-act="imp-errors">Download the wrong rows</button></p>
    ${table(ctx, ['Row', 'What is wrong'], rows)}</section>`;
  }
  return `${head}<p>All ${plan.rows} rows are fine. This will be added:</p>
  ${table(ctx, ['Row', 'Change'], plan.summary)}
  <p class="row"><button type="button" class="btn primary" data-act="imp-apply">Add all ${plan.rows} rows</button>
  <button type="button" class="btn" data-act="imp-clear">Cancel</button></p></section>`;
}

function view(/** @type {PageContext} */ ctx) {
  const head = '<div class="head"><h1>Import from a spreadsheet</h1><a class="btn" href="#/reports">Reports</a></div>';
  if (!canWrite()) return `${head}<p>You have view-only access to this company, so you cannot import.</p>`;
  return `${head}${templateCard(ctx)}${uploadCard()}${resultCard(ctx)}`;
}

function onTemplate(/** @type {HTMLElement} */ button) {
  const spec = IMPORT_KINDS[button.dataset.kind || ''];
  if (!spec) return;
  const name = `import-${button.dataset.kind}`;
  const headers = spec.columns.map((c) => c.header);
  if (button.dataset.format === 'csv') {
    return saveBlob(new Blob([writeCsv([headers])], { type: 'text/csv' }), `${name}.csv`);
  }
  saveWorkbook(name, writeXlsx([
    { name: 'Import', columns: spec.columns.map((c) => ({ header: c.header, type: c.type, width: 22 })), rows: [] },
    {
      name: 'Help', columns: [{ header: 'Column', width: 26 }, { header: 'Needed', width: 10 },
        { header: 'What to write', width: 60 }],
      rows: spec.columns.map((c) => [c.header, c.required ? 'yes' : '', c.help]),
    },
  ]));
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
  const empty = { errors: [], rows: 0, people: [], entries: [], summary: [] };
  try {
    const rows = await rowsOf(file);
    checked = {
      kind: fields.kind, fileName: file.name, table: rows,
      plan: checkImport(ctx.data, fields.kind, rows, ctx.user.email),
    };
  } catch (e) {
    const problem = e instanceof Error ? e.message : String(e);
    checked = { kind: fields.kind, fileName: file.name, table: [], plan: { ...empty, fileProblems: [problem] } };
  }
  ctx.render();
}

function onErrors() {
  if (!checked) return;
  const rows = errorTable(checked.table, checked.plan.errors);
  const columns = rows[0].map((header, i) => ({ header, width: i === 1 ? 70 : 20 }));
  saveWorkbook(`wrong-rows-${checked.kind}`, writeXlsx([{ name: 'Wrong rows', columns, rows: rows.slice(1) }]));
}

function onApply(/** @type {PageContext} */ ctx) {
  if (!checked || !canWrite()) return;
  const plan = applyImport(ctx.data, checked.kind, checked.table, ctx.user.email);
  if (plan.errors.length || plan.fileProblems.length) {
    checked.plan = plan; // the records changed since the check
    ctx.toast('The records have changed since the check. Nothing was added.', 'error');
    return ctx.render();
  }
  checked = null;
  ctx.save();
  ctx.render();
  ctx.toast(`Added ${plan.rows} rows.`);
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function sheetImportFeature(ctx) {
  return {
    reset: () => {
      checked = null;
    },
    pages: { 'import-sheet': () => view(ctx) },
    parents: { 'import-sheet': 'reports' },
    nav: [{ group: 'Documents', page: 'import-sheet', label: 'Import', after: 'reports' }],
    actions: {
      'imp-template': (button) => onTemplate(button),
      'imp-errors': () => onErrors(),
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
