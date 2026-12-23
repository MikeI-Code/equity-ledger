// @ts-check
// The CSV and Excel library: typed cells and dates both ways, several sheets, and text that must never become a
// formula.
import assert from 'node:assert/strict';
import { readCsv, writeCsv } from './csv.js';
import { readXlsx, writeXlsx, serialOfDay, dayOfSerial } from './xlsx.js';
import { openOfficeZip, zipName } from './officeZip.js';
import { deflatedZip } from './testDocx.js';

const rows = [['name', 'amount', 'note'], ['=1+1', -5, 'say "hi", ok'], ['@cmd', '-12.5', 'two\nlines']];
const csv = writeCsv(rows);
assert(csv.includes("'=1+1") && csv.includes("'@cmd") && csv.includes(',-5,') && csv.includes(',-12.5,'), csv);
assert.deepEqual(readCsv(csv), rows.map((r) => r.map(String)), 'round trip leaves no apostrophes behind');
assert.equal(writeCsv(readCsv(csv)), writeCsv(rows.map((r) => r.map(String))), 'and stays the same');
assert.deepEqual(readCsv('a;b\r\n1;2\r\n;\r\n'), [['a', 'b'], ['1', '2']], 'semicolons and empty last lines');
assert.deepEqual(readCsv(new Uint8Array([0x61, 0x2c, 0xe9])), [['a', 'é']], 'a Windows file');
assert.throws(() => readCsv('a,"b'), /never closed/);

assert.equal(serialOfDay('2026-12-23'), 46379);
assert.equal(dayOfSerial(46379), '2026-12-23');
assert.equal(serialOfDay('2026-02-30'), null);

const columns = [{ header: 'Who' }, { header: 'When', type: /** @type {const} */ ('date'), width: 14 },
  { header: 'Shares', type: /** @type {const} */ ('whole') }, { header: 'Paid', type: /** @type {const} */ ('money') }];
const file = writeXlsx([
  { name: 'Grants', columns, rows: [['=HYPERLINK("x")', '2024-02-29', 1200, 0.0125], ['Ada <Example>', '', 0, -1]] },
  { name: 'Grants', columns: [{ header: 'A' }], rows: [['  spaced  ']] },
]);
const sheets = await readXlsx(file);
assert.deepEqual(sheets.map((s) => s.name), ['Grants', 'Grants 2']);
assert.deepEqual(sheets[0].rows, [['Who', 'When', 'Shares', 'Paid'], ['=HYPERLINK("x")', '2024-02-29', 1200, 0.0125],
  ['Ada <Example>', '', 0, -1]]);
assert.deepEqual(sheets[1].rows[1], ['  spaced  ']);
const xml = new TextDecoder().decode((await openOfficeZip(file)).get('xl/worksheets/sheet1.xml'));
assert(!xml.includes('<f>') && xml.includes('s="6"') && xml.includes('state="frozen"') && xml.includes('width="14"'));

// what Excel itself writes: shared and rich strings, its own date styles, the 1904 system, a far formatted cell
const excel = (/** @type {string} */ sheet, pr = '') => deflatedZip({
  'xl/workbook.xml': `<workbook xmlns:r="r">${pr}<sheets><sheet name="S" sheetId="1" r:id="rId7"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId7" Target="worksheets/a.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>plain</t></si><si><r><t>ri</t></r><r><t>ch</t></r></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="d\\ mmm\\ yy"/></numFmts><cellXfs>'
    + '<xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs></styleSheet>',
  'xl/worksheets/a.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
});
const read = await readXlsx(excel('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
  + '<row r="3"><c r="A3" s="1"><v>46379</v></c><c r="B3" s="2"><v>46379.75</v></c><c r="C3" t="str"><f>x</f>'
  + '<v>made</v></c></row><row r="1048576"><c r="XFD1048576" s="1"/></row>'));
assert.deepEqual(read[0].rows, [['plain', '', 'rich'], [], ['2026-12-23', '2026-12-23', 'made']]);
const old = await readXlsx(excel('<row r="1"><c r="A1" s="1"><v>1</v></c></row>', '<workbookPr date1904="1"/>'));
assert.equal(old[0].rows[0][0], '1904-01-02');
await assert.rejects(() => readXlsx(excel('<row r="90000"><c r="A90000"><v>1</v></c></row>')), /at most/);
await assert.rejects(() => readXlsx(deflatedZip({ 'a.txt': 'x' })), /not an Excel/);

assert.equal(zipName(1, '../../etc/Ada: Example', 'pdf'), '001 - etc Ada Example.pdf');
assert.equal(zipName(2, '..', 'docx'), '002 - document.docx');
console.log('spreadsheet ok');
