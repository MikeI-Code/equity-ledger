// @ts-check
// Reading and writing CSV. Text that a spreadsheet would run as a formula is written with a leading apostrophe,
// which is taken off again on the way back in, so that a file survives any number of round trips unchanged.
import { OfficeError } from './officeZip.js';

export const MAX_ROWS = 20000;
export const MAX_COLUMNS = 200;

const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;
const FORMULA = /^[=+\-@\t\r]/;

/** Text a spreadsheet would run as a formula gets a leading apostrophe; numbers stay as they are. */
export function defuseFormula(/** @type {unknown} */ value) {
  const text = value === null || value === undefined ? '' : String(value);
  return typeof value === 'string' && FORMULA.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text;
}

/** @type {(value: unknown) => string} */
export function csvCell(value) {
  const text = defuseFormula(value);
  return /[",\r\n;\t]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * @param {unknown[][]} rows
 * @returns {string} with a byte order mark, so that Excel reads it as UTF-8
 */
export function writeCsv(rows) {
  return `\ufeff${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** @type {(bytes: Uint8Array) => string} */
function decode(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes); // Excel's plain "CSV" on Windows
  }
}

/** The separator the first line uses most, outside quotes. */
function separatorOf(/** @type {string} */ text) {
  const first = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  const count = (/** @type {string} */ c) => first.split(c).length;
  return [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
}

/**
 * @param {Uint8Array | string} input a file's bytes, or its text
 * @returns {string[][]} the rows, without the empty ones at the end
 */
export function readCsv(input) {
  const text = (typeof input === 'string' ? input : decode(input)).replace(/^\ufeff/, '');
  const separator = separatorOf(text);
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    row.push(cell.replace(/^'(?=[=+\-@\t\r])/, ''));
    cell = '';
    if (row.length > MAX_COLUMNS) throw new OfficeError(`A file may have at most ${MAX_COLUMNS} columns.`);
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    if (rows.length > MAX_ROWS) throw new OfficeError(`A file may have at most ${MAX_ROWS} rows.`);
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === separator) endCell();
    else if (c === '\n') endRow();
    else if (c !== '\r' || text[i + 1] !== '\n') cell += c;
  }
  if (quoted) throw new OfficeError('A quoted value in this CSV file is never closed.');
  if (cell || row.length) endRow();
  while (rows.length && rows[rows.length - 1].every((value) => !value.trim())) rows.pop();
  return rows;
}
