// @ts-check
// Every report in the library as a workbook, with typed columns; and no formula from user text in any CSV.
import assert from 'node:assert/strict';
import { reportWorkbook } from './sheetExport.js';
import { readXlsx } from './xlsx.js';
import { toCSV } from './reportBuilder.js';
import { runReport, REPORTS } from './reports.js';
import { richCompany } from './testFixture.js';
import { openOfficeZip } from './officeZip.js';

const report = {
  columns: [['holder', 'Holder'], ['date', 'Date'], ['shares', 'Shares'], ['amount', 'Amount'], ['pct', 'Share']],
  rows: [{ holder: '=Ada', date: '2026-12-23', shares: 10, amount: 2.5, pct: 0.25 },
    { holder: 'Bo', date: '', shares: 0, amount: '', pct: 0.75 }],
};
const bytes = reportWorkbook('Test', report, new Set(['pct']));
const [sheet] = await readXlsx(bytes);
assert.deepEqual(sheet.rows[1], ['=Ada', '2026-12-23', 10, 2.5, 0.25]);
const xml = new TextDecoder().decode((await openOfficeZip(bytes)).get('xl/worksheets/sheet1.xml'));
assert(xml.includes('<c r="B2" s="4">') && xml.includes('<c r="E2" s="7">') && !xml.includes('<f>'), xml);

const data = richCompany();
for (const each of REPORTS) {
  const result = runReport(data, each, { asOf: '2026-12-23' });
  const [made] = await readXlsx(reportWorkbook(each.name, result));
  assert.equal(made.rows.length, result.rows.length + 1, each.id);
}
assert.equal(toCSV([['a', 'Name']], [{ a: '=1+1' }, { a: -5 }]), '"Name"\n"\'=1+1"\n"-5"');
console.log('sheet export ok');
