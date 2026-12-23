// @ts-check
// Templates: the sheet to fill in comes first, dropdowns point at the allowed values, current records on request.
import assert from 'node:assert/strict';
import { templateSheets } from './sheetTemplate.js';
import { writeXlsx, readXlsx } from './xlsx.js';
import { openOfficeZip } from './officeZip.js';
import { decodePart } from './officeXml.js';
import { company, tx } from './testCompany.js';

const data = company({
  stakeholders: [{ id: 'ada', name: 'Ada Example', email: 'ada@example.test' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000 }],
  pools: [{ id: 'plan', name: 'Acme Plan', classId: 'common' }],
  ledger: [tx('i', 'issue', '2024-01-02', { holderId: 'ada', classId: 'common', shares: 10, price: 1 })],
});
const today = '2026-12-23';

const bytes = writeXlsx(templateSheets(data, 'grants', { today }));
const sheets = await readXlsx(bytes);
assert.deepEqual(sheets.map((s) => s.name), ['Import', 'Help', 'Lists']);
assert.equal(sheets[0].rows.length, 1, 'only the headings, so that nothing is imported by mistake');
assert.deepEqual(sheets[2].rows[0], ['Award type', 'Plan', 'Share class']);
assert.equal(sheets[2].rows[1][1], 'Acme Plan');
const first = decodePart(/** @type {Uint8Array} */ ((await openOfficeZip(bytes)).get('xl/worksheets/sheet1.xml')));
assert.equal(first.match(/<dataValidation /g)?.length, 3);
assert(first.includes('<formula1>Lists!$A$2:$A$6</formula1>'), first);

const withRecords = await readXlsx(writeXlsx(templateSheets(data, 'transfers', { today, withRecords: true })));
assert.deepEqual(withRecords.map((s) => s.name),
  ['Import', 'Help', 'People on record', 'Grants on record', 'Certificates on record']);
assert.deepEqual(withRecords[4].rows[1], ['CS-1', 'Ada Example', 'Common', 10]);
console.log('sheet template ok');
