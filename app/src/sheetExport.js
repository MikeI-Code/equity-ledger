// @ts-check
// A report as an Excel workbook: numbers and dates stay numbers and dates, so that they can be summed and sorted.
import { writeXlsx, serialOfDay } from './xlsx.js';

// by name: "total" alone is a count of shares in the vesting report
const MONEY = /^(cash|amount|strike|price|paid|fmv|spread|value|costToExercise)$|(Amount|Value|Price|Cost|Expense)$/;

/**
 * The type of a column, from what is in it. Anything mixed stays text.
 * @param {string} key
 * @param {unknown[]} values
 * @param {Set<string>} percentKeys columns holding fractions of one
 * @returns {NonNullable<import('./xlsx.js').Column['type']>}
 */
function typeOf(key, values, percentKeys) {
  const filled = values.filter((v) => v !== '' && v !== null && v !== undefined);
  if (!filled.length) return 'text';
  if (filled.every((v) => typeof v === 'number')) {
    if (percentKeys.has(key)) return 'percent';
    if (MONEY.test(key)) return 'money';
    return filled.every(Number.isInteger) ? 'whole' : 'number';
  }
  return filled.every((v) => typeof v === 'string' && serialOfDay(v) !== null) ? 'date' : 'text';
}

/**
 * @param {string} name the sheet's name
 * @param {{ columns: string[][], rows: Record<string, unknown>[] }} report columns as [key, label]
 * @param {Set<string>} [percentKeys]
 * @returns {Uint8Array} an .xlsx file
 */
export function reportWorkbook(name, { columns, rows }, percentKeys = new Set()) {
  const typed = columns.map(([key, label]) => {
    const values = rows.map((row) => row[key]);
    const longest = Math.max(label.length, ...values.map((v) => String(v ?? '').length));
    return { header: label, type: typeOf(key, values, percentKeys), width: Math.min(60, Math.max(10, longest + 2)) };
  });
  return writeXlsx([{ name, columns: typed, rows: rows.map((row) => columns.map(([key]) => row[key])) }]);
}

/**
 * A table given as headings and rows, saved as a workbook. Takes what the CSV download takes.
 * @param {string} name the CSV file's name
 * @param {string[]} head
 * @param {unknown[][]} rows
 */
export function saveRows(name, head, rows) {
  const sheet = name.replace(/\.csv$/, '');
  const columns = head.map((label) => [label, label]);
  const named = rows.map((row) => Object.fromEntries(head.map((label, i) => [label, row[i] ?? ''])));
  saveWorkbook(sheet, reportWorkbook(sheet, { columns, rows: named }));
}

/**
 * Saves a workbook as a download.
 * @param {string} name without the extension
 * @param {Uint8Array} bytes
 */
export function saveWorkbook(name, bytes) {
  const link = document.createElement('a');
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  link.href = URL.createObjectURL(new Blob([bytes.slice()], { type }));
  link.download = `${name}.xlsx`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}
