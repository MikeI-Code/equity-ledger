// @ts-check
// The ownership table as Excel: a summary by holder, the holders by share class, and every holding. The figures are
// those of the table on screen, at the same date.
import { deriveState, capTable, conversionOf } from './model.js';
import { classesAt } from './equityEvents.js';
import { multiplyMoney, sumMoney } from './money.js';
import { writeXlsx } from './xlsx.js';
import { saveWorkbook } from './sheetExport.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./xlsx.js').SheetToWrite} SheetToWrite */
/** @typedef {import('./types.js').DerivedState} State */
/** @typedef {{ data: CompanyData, state: State, table: ReturnType<typeof capTable>, date: string }} Read */

export const CAP_EXPORTS = [['summary', 'Summary'], ['classes', 'By class'], ['detailed', 'Detailed']];

/** @returns {import('./xlsx.js').Column} */
const col = (/** @type {string} */ header, /** @type {import('./xlsx.js').Column['type']} */ type = 'text',
  /** @type {number} */ width = 20) => ({ header, type, width });

const holderOf = (/** @type {CompanyData} */ data, /** @type {string} */ id) =>
  data.stakeholders.find((s) => s.id === id);

const share = (/** @type {number} */ part, /** @type {number} */ whole) => (whole ? part / whole : 0);

/** One line for each holder, then the unissued pool and the total. */
function summarySheet(/** @type {Read} */ { data, table }) {
  const rows = table.rows.map((r) => [holderOf(data, r.holderId)?.name || '',
    holderOf(data, r.holderId)?.relationship || '', r.shares, r.pctOutstanding, r.fd, r.pctFD, r.cash]);
  const pool = table.poolAvailable;
  rows.push(['Available in plans', '', '', '', pool, share(pool, table.fullyDiluted), '']);
  rows.push(['Total', '', table.outstanding, table.convertedOutstanding ? 1 : 0, table.fullyDiluted,
    table.fullyDiluted ? 1 : 0, sumMoney(table.rows.map((r) => r.cash))]);
  return {
    name: 'Summary',
    columns: [col('Stakeholder', 'text', 32), col('Relationship'), col('Shares', 'whole'),
      col('Outstanding ownership', 'percent'), col('Fully diluted', 'whole'), col('Fully diluted ownership', 'percent'),
      col('Amount invested', 'money')],
    rows,
  };
}

/** Holders against share classes, and the classes themselves. */
function classSheets(/** @type {Read} */ { data, state, table }) {
  const classes = classesAt(data, state); // a split restates what is authorized and the price
  const rows = table.rows.map((r) => [holderOf(data, r.holderId)?.name || '',
    ...classes.map((c) => r.byClass[c.id] || 0), r.options, r.fd, r.pctFD]);
  const pool = table.poolAvailable;
  rows.push(['Available in plans', ...classes.map(() => ''), '', pool, share(pool, table.fullyDiluted)]);
  rows.push(['Total', ...classes.map((c) => table.classTotals[c.id] || 0), table.optionsOut, table.fullyDiluted,
    table.fullyDiluted ? 1 : 0]);
  return [{
    name: 'Holders by class',
    columns: [col('Stakeholder', 'text', 32), ...classes.map((c) => col(c.name, 'whole')),
      col('Options and awards', 'whole'), col('Fully diluted', 'whole'), col('Fully diluted ownership', 'percent')],
    rows,
  }, {
    name: 'Classes',
    columns: [col('Class', 'text', 28), col('Authorized', 'whole'), col('Issued', 'whole'), col('Remaining', 'whole'),
      col('As common when converted', 'whole', 26), col('Original issue price', 'money')],
    rows: classes.map((c) => {
      const issued = table.classTotals[c.id] || 0;
      const authorized = c.authorized || 0;
      return [c.name, authorized, issued, authorized - issued, table.convertedTotals[c.id] || 0, c.issuePrice ?? ''];
    }),
  }];
}

/** Every certificate, outstanding award and outstanding SAFE or note. */
function holdings(/** @type {Read} */ { data, state }) {
  const convert = conversionOf(data, state);
  const className = (/** @type {string} */ id) => data.classes.find((c) => c.id === id)?.name || '';
  return [
    ...state.certs.map((/** @type {any} */ c) => ({
      holderId: c.holderId, label: c.label, date: c.date, kind: className(c.classId), shares: c.shares,
      fd: convert(c.classId, c.shares), cash: multiplyMoney(c.shares, c.price || 0),
    })),
    ...state.grants.filter((/** @type {any} */ g) => g.outstanding > 0).map((/** @type {any} */ g) => ({
      holderId: g.holderId, label: g.label, date: g.date, kind: `Options (${g.optionType})`, shares: '',
      fd: g.outstanding, cash: '',
    })),
    ...state.safes.filter((/** @type {any} */ s) => s.status === 'outstanding').map((/** @type {any} */ s) => ({
      holderId: s.holderId, label: s.label, date: s.date,
      kind: `${s.kind === 'note' ? 'Convertible note' : 'SAFE'} (not in fully diluted)`, shares: '', fd: '',
      cash: s.amount,
    })),
  ];
}

function detailedSheet(/** @type {Read} */ read) {
  const { data, table } = read;
  const list = holdings(read).map((h) => ({ ...h, name: holderOf(data, h.holderId)?.name || '' }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.date.localeCompare(b.date));
  const rows = list.map((h) => [h.name, h.label, h.date, h.kind, h.shares, h.fd,
    h.fd === '' ? '' : share(h.fd, table.fullyDiluted), h.cash]);
  const pool = table.poolAvailable;
  rows.push(['Available in plans', '', '', '', '', pool, share(pool, table.fullyDiluted), '']);
  rows.push(['Total', '', '', '', table.outstanding, table.fullyDiluted, table.fullyDiluted ? 1 : 0,
    sumMoney(table.rows.map((r) => r.cash))]);
  return {
    name: 'Holdings',
    columns: [col('Stakeholder', 'text', 32), col('Security'), col('Date', 'date', 14),
      col('Class or type', 'text', 30), col('Shares', 'whole'), col('Fully diluted', 'whole'),
      col('Fully diluted ownership', 'percent'),
      col('Amount invested', 'money')],
    rows,
  };
}

/**
 * @param {CompanyData} data
 * @param {string} kind summary, classes or detailed
 * @param {string} date
 * @returns {SheetToWrite[]}
 */
export function capTableSheets(data, kind, date) {
  const state = deriveState(data, date);
  const read = { data, state, table: capTable(data, state), date };
  if (kind === 'classes') return classSheets(read);
  return [kind === 'detailed' ? detailedSheet(read) : summarySheet(read)];
}

/** The three buttons, for the pages that show or list the table. */
export const capExportButtons = () => CAP_EXPORTS.map(([kind, label]) =>
  `<button type="button" class="btn small" data-act="ct-xlsx" data-kind="${kind}">${label} (Excel)</button>`).join('');

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function capTableExportFeature(ctx) {
  return {
    actions: {
      'ct-xlsx': (button) => onDownload(ctx, button),
    },
  };
}

function onDownload(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const kind = button.dataset.kind || 'summary';
  saveWorkbook(`ownership-${kind}-${ctx.ui.asOf}`, writeXlsx(capTableSheets(ctx.data, kind, ctx.ui.asOf)));
}
