// @ts-check
// Reading and writing Excel workbooks (.xlsx) with typed cells. Dates are 'YYYY-MM-DD' strings in the app and real
// Excel dates in the file. Text is always written as text, never as a formula.
import { openOfficeZip, writeOfficeZip, OfficeError } from './officeZip.js';
import { decodePart, parseXml, escapeXml, child, children, descendants, textOf } from './officeXml.js';
import { MAX_ROWS, MAX_COLUMNS } from './csv.js';

/** @typedef {import('./officeXml.js').XmlElement} XmlElement */
/** @typedef {string | number | boolean} CellValue */
/** @typedef {{ name: string, rows: CellValue[][] }} Sheet */
/**
 * @typedef {object} Column
 * @property {string} header
 * @property {'text' | 'number' | 'whole' | 'money' | 'date' | 'percent'} [type] text when left out
 * @property {number} [width] in characters
 * @property {string} [list] cells a dropdown offers, such as "Lists!$A$2:$A$9"; our own reference, never user text
 */
/** @typedef {{ name: string, columns: Column[], rows: unknown[][] }} SheetToWrite */

const EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 86400000;
/** Days between the 1900 and the 1904 date systems. */
const OFFSET_1904 = 1462;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The Excel number of a day, or null when the text is not a real date Excel can hold. */
export function serialOfDay(/** @type {string} */ day) {
  const match = DAY.exec(day);
  if (!match) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(time).toISOString().slice(0, 10) !== day || day < '1900-03-01') return null;
  return (time - EPOCH) / DAY_MS;
}
/** @type {(serial: number) => string} */
export const dayOfSerial = (serial) => new Date(EPOCH + Math.floor(serial) * DAY_MS).toISOString().slice(0, 10);

const DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57]);
const isDateCode = (/** @type {string} */ code) =>
  /[dy]/i.test(code.replace(/"[^"]*"|\[[^[\]]*\]|\\./g, ''));

/** @type {(root: XmlElement | null) => boolean[]} which cell styles show a date */
function dateStyles(root) {
  if (!root) return [];
  const custom = new Map(descendants(root, 'numFmt').map((f) => [Number(f.attrs.numFmtId), f.attrs.formatCode || '']));
  const formats = child(root, 'cellXfs');
  return (formats ? children(formats, 'xf') : []).map((xf) => {
    const id = Number(xf.attrs.numFmtId || 0);
    const code = custom.get(id);
    return code === undefined ? DATE_FORMATS.has(id) : isDateCode(code);
  });
}

/** The column number of a cell reference such as BC12, starting at 0. */
function columnOf(/** @type {string} */ reference) {
  let n = 0;
  for (const c of /^[A-Z]*/.exec(reference)?.[0] || '') n = n * 26 + c.charCodeAt(0) - 64;
  return n - 1;
}

/** The text of a shared or inline string, without the phonetic guides East Asian versions add. */
const stringOf = (/** @type {XmlElement} */ item) => children(item).map((node) => {
  if (node.name === 't') return textOf(node);
  return node.name === 'r' ? children(node, 't').map(textOf).join('') : '';
}).join('');

/**
 * @typedef {{ strings: string[], dates: boolean[], shift: number }} Book
 */
/** @type {(cell: XmlElement, book: Book) => CellValue} */
function valueOf(cell, book) {
  const type = cell.attrs.t || 'n';
  const inline = child(cell, 'is');
  if (type === 'inlineStr') return inline ? stringOf(inline) : '';
  const v = child(cell, 'v');
  const raw = v ? textOf(v) : '';
  if (raw === '') return '';
  if (type === 's') return book.strings[Number(raw)] ?? '';
  if (type === 'b') return raw === '1';
  if (type === 'str' || type === 'e') return raw;
  if (type === 'd') return raw.slice(0, 10);
  const number = Number(raw);
  if (!Number.isFinite(number)) return raw;
  return book.dates[Number(cell.attrs.s || 0)] && number > 0 && number < 2958466
    ? dayOfSerial(number + book.shift) : number;
}

/** @type {(root: XmlElement, book: Book) => CellValue[][]} */
function rowsOf(root, book) {
  /** @type {CellValue[][]} */
  const rows = [];
  let at = 0;
  for (const row of descendants(root, 'row')) {
    at = row.attrs.r ? Number(row.attrs.r) - 1 : at;
    /** @type {CellValue[]} */
    const cells = [];
    let column = 0;
    for (const cell of children(row, 'c')) {
      column = cell.attrs.r ? columnOf(cell.attrs.r) : column;
      const value = valueOf(cell, book);
      // formatting often runs to the last cell of the sheet; only cells that hold something count
      if (value !== '') {
        if (column >= MAX_COLUMNS || at >= MAX_ROWS || column < 0 || at < 0) {
          throw new OfficeError(`A sheet may use at most ${MAX_ROWS} rows and ${MAX_COLUMNS} columns.`);
        }
        cells[column] = value;
      }
      column += 1;
    }
    if (cells.length) rows[at] = Array.from(cells, (value) => value ?? '');
    at += 1;
  }
  return Array.from(rows, (row) => row ?? []);
}

/**
 * @param {Uint8Array} bytes an .xlsx file
 * @returns {Promise<Sheet[]>} the sheets in workbook order; formulas give the value Excel last worked out
 */
export async function readXlsx(bytes) {
  const files = await openOfficeZip(bytes);
  if ([...files.keys()].some((name) => /vbaProject/i.test(name))) {
    throw new OfficeError('Workbooks with macros are refused. Save it as a plain .xlsx.');
  }
  const part = (/** @type {string} */ name) => {
    const found = files.get(name);
    return found ? parseXml(decodePart(found)) : null;
  };
  const workbook = part('xl/workbook.xml');
  if (!workbook) throw new OfficeError('This is not an Excel workbook (.xlsx).');
  const relations = part('xl/_rels/workbook.xml.rels');
  const targets = new Map(descendants(relations || workbook, 'Relationship').map((r) => [r.attrs.Id,
    r.attrs.Target.startsWith('/') ? r.attrs.Target.slice(1) : `xl/${r.attrs.Target}`]));
  const shared = part('xl/sharedStrings.xml');
  const book = {
    strings: shared ? children(shared, 'si').map(stringOf) : [],
    dates: dateStyles(part('xl/styles.xml')),
    shift: /^(1|true)$/.test(descendants(workbook, 'workbookPr')[0]?.attrs.date1904 || '') ? OFFSET_1904 : 0,
  };
  return descendants(workbook, 'sheet').map((sheet) => {
    const root = part(targets.get(sheet.attrs['r:id']) || '');
    if (!root) throw new OfficeError('A sheet of this workbook is missing.');
    return { name: sheet.attrs.name, rows: rowsOf(root, book) };
  });
}

// ---------- writing ----------
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
/** Cell styles, by their place in STYLES. */
const STYLE = { text: 0, header: 1, whole: 2, money: 3, date: 4, number: 5, quoted: 6, percent: 7 };
const XF = (/** @type {number} */ format, /** @type {string} */ more = '') =>
  `<xf numFmtId="${format}" fontId="0" fillId="0" borderId="0" xfId="0" ${more}/>`;
const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>`
  + '<numFmt numFmtId="165" formatCode="#,##0.00####"/></numFmts><fonts count="2"><font><sz val="11"/>'
  + '<name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2">'
  + '<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="8">'
  + XF(0) + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + XF(3, 'applyNumberFormat="1"') + XF(165, 'applyNumberFormat="1"') + XF(164, 'applyNumberFormat="1"')
  + XF(0) + XF(49, 'quotePrefix="1"') + XF(10, 'applyNumberFormat="1"')
  + '</cellXfs></styleSheet>';

/** @type {(column: number) => string} */
function letters(column) {
  return column < 26 ? String.fromCharCode(65 + column)
    : letters(Math.floor(column / 26) - 1) + letters(column % 26);
}

/** @type {(ref: string, value: unknown, type: string) => string} */
function cellXml(ref, value, type) {
  if (value === null || value === undefined || value === '') return '';
  if (type === 'date') {
    const serial = serialOfDay(String(value));
    if (serial !== null) return `<c r="${ref}" s="${STYLE.date}"><v>${serial}</v></c>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const style = STYLE[/** @type {'money' | 'whole' | 'percent'} */ (type)] ?? STYLE.number;
    return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
  }
  if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  // a cell holds at most 32,767 characters
  const text = String(value).slice(0, 32767);
  const style = type === 'header' ? STYLE.header : /^[=+\-@\t\r]/.test(text) ? STYLE.quoted : STYLE.text;
  return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

/** Rows below the headings that get a dropdown. */
const LIST_ROWS = 2001;

/** Dropdowns for the columns that name a list of allowed values. */
function validations(/** @type {Column[]} */ columns) {
  const found = columns.flatMap((column, i) => {
    if (!column.list) return [];
    const cells = `${letters(i)}2:${letters(i)}${LIST_ROWS}`;
    return [`<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${cells}">`
      + `<formula1>${escapeXml(column.list)}</formula1></dataValidation>`];
  });
  return found.length ? `<dataValidations count="${found.length}">${found.join('')}</dataValidations>` : '';
}

/** @type {(sheet: SheetToWrite) => string} */
function sheetXml(sheet) {
  const widths = sheet.columns.map((column, i) => {
    const width = column.width || Math.min(48, Math.max(12, column.header.length + 2));
    return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
  });
  const line = (/** @type {unknown[]} */ values, /** @type {number} */ r, /** @type {boolean} */ header) =>
    `<row r="${r}">${sheet.columns.map((column, i) =>
      cellXml(`${letters(i)}${r}`, values[i], header ? 'header' : column.type || 'text')).join('')}</row>`;
  const rows = [line(sheet.columns.map((c) => c.header), 1, true), ...sheet.rows.map((v, i) => line(v, i + 2, false))];
  return `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" `
    + 'topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `<cols>${widths.join('')}</cols><sheetData>${rows.join('')}</sheetData>${validations(sheet.columns)}</worksheet>`;
}

/** Sheet names Excel accepts: 31 characters, a few characters excluded, no two alike. */
function sheetNames(/** @type {SheetToWrite[]} */ sheets) {
  /** @type {Set<string>} */
  const used = new Set();
  return sheets.map((sheet, i) => {
    const base = sheet.name.replace(/[[\]:*?/\\]+/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${base.slice(0, 27)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/**
 * @param {SheetToWrite[]} sheets
 * @returns {Uint8Array} an .xlsx file with a frozen heading row on each sheet
 */
export function writeXlsx(sheets) {
  const names = sheetNames(sheets);
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const numbers = sheets.map((_, i) => i + 1);
  /** @type {Record<string, string>} */
  const files = {
    '[Content_Types].xml': `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" `
      + 'ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" '
      + `ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>`
      + `<Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>`
      + numbers.map((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${type}.worksheet+xml"/>`)
        .join('') + '</Types>',
    '_rels/.rels': `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" `
      + `Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>${names.map((name, i) =>
      `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${numbers.map((n) =>
      `<Relationship Id="rId${n}" Type="${RELS}/worksheet" Target="worksheets/sheet${n}.xml"/>`).join('')}`
      + `<Relationship Id="rId${sheets.length + 1}" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(sheet);
  });
  return writeOfficeZip(files);
}
