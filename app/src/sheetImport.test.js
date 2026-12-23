// @ts-check
// Spreadsheet import: 200 rows with 5 errors report exactly those 5 and change nothing; corrected, all are added.
import assert from 'node:assert/strict';
import { checkImport, applyImport, errorTable, IMPORT_KINDS } from './sheetImport.js';
import { company, tx } from './testCompany.js';
import { checkSave } from './ledgerCheck.js';
import { readCsv, writeCsv } from './csv.js';
import { deriveState } from './model.js';

const make = () => company({
  stakeholders: [{ id: 'ada', name: 'Ada Example', email: 'ada@example.test' }, { id: 'bo', name: 'Bo Example' }],
  pools: [{ id: 'plan', name: 'Acme Plan', classId: 'common' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 1000000 }],
  fmvs: [{ id: 'f1', date: '2023-12-01', value: 0.5, type: 'board', source: 'Board determination' }],
  ledger: [tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 100000 })],
});
const run = (/** @type {any} */ data, /** @type {string} */ kind, /** @type {string[][]} */ rows) =>
  applyImport(data, kind, [rows[0], ...rows.slice(1)], 'admin@example.test');
const same = (/** @type {any} */ data, /** @type {any} */ was) => assert.equal(JSON.stringify(data), was);

// 200 people, 5 of them wrong
const head = ['Name', 'Email', 'Type'];
const people = [head, ...Array.from({ length: 200 }, (_, i) => [`Person ${i}`, `p${i}@example.test`, 'individual'])];
const good = people.map((r) => [...r]);
people[5] = ['', 'x@example.test', ''];
people[20] = ['Ada Example', '', ''];
people[60] = ['Person 70b', 'not-an-address', ''];
people[61] = ['Person 61b', 'p1@example.test', ''];
people[199] = ['Person 198b', '', 'robot'];
const data = make();
const before = JSON.stringify(data);
const wrong = run(data, 'people', people);
assert.deepEqual(wrong.errors.map((e) => e.row), [6, 21, 61, 62, 200], JSON.stringify(wrong.errors));
assert.equal(wrong.rows, 200);
same(data, before);
const file = errorTable(people, wrong.errors);
assert.equal(file.length, 6);
assert.deepEqual(file[1].slice(0, 1), ['6']);
assert.deepEqual(readCsv(writeCsv(file))[2].slice(2), ['Ada Example', '', '']);
const fixed = run(data, 'people', good);
assert.equal(fixed.errors.length, 0);
assert.equal(data.stakeholders.length, 202);

// grants: 200 rows with 5 errors, one of them only visible against the ledger (the plan is out of shares)
const columns = ['Stakeholder', 'Award type', 'Plan', 'Quantity', 'Exercise price', 'Grant date', 'Vesting months',
  'Cliff months'];
const grant = () => ['ada@example.test', 'NSO', 'Acme Plan', '100', '1', '2024-01-01', '48', '12'];
const grants = [columns, ...Array.from({ length: 200 }, grant)];
const broken = grants.map((r) => [...r]);
broken[3][0] = 'Nobody Example';
broken[50][3] = '12.5';
broken[51][5] = '01/02/2024';
broken[100][3] = '900,000';
broken[200][1] = 'XYZ';
const book = make();
const untouched = JSON.stringify(book);
const found = run(book, 'grants', broken);
assert.deepEqual(found.errors.map((e) => e.row), [4, 51, 52, 101, 201], JSON.stringify(found.errors));
same(book, untouched);
const applied = run(book, 'grants', grants);
assert.equal(applied.errors.length, 0, JSON.stringify(applied.errors.slice(0, 3)));
assert.equal(applied.entries.length, 200);
assert.deepEqual(checkSave(make(), book), [], 'the server accepts the save');

// exercises, then a leaver; a file out of date order is taken in date order
const exercised = run(book, 'exercises', [['Grant ID', 'Exercise date', 'Shares'],
  ['es-1', '2026-02-01', '10'], ['ES-1', '2025-02-01', '25'], ['ES-2', '2024-02-01', '50'],
  ['nope', '2025-01-01', '1']]);
assert.deepEqual(exercised.errors.map((e) => e.row), [4, 5], 'nothing had vested for row 4');
const okExercise = run(book, 'exercises', [['Grant ID', 'Exercise date', 'Shares'],
  ['es-1', '2026-02-01', '10'], ['ES-1', '2025-02-01', '25']]);
assert.equal(okExercise.errors.length, 0, JSON.stringify(okExercise.errors));

const issued = run(book, 'issues', [['Stakeholder', 'Share class', 'Shares', 'Issue date', 'Price per share'],
  ['Bo Example', book.classes[0].name, '900', '2024-03-01', '$0.01']]);
assert.equal(issued.errors.length, 0, JSON.stringify(issued.errors));
const cert = deriveState(book, '2026-12-23').certs.find((c) => c.holderId === 'bo');
assert(cert);
const moved = run(book, 'transfers', [['Certificate', 'To', 'Shares', 'Transfer date'],
  [cert.label, 'Ada Example', '400', '2024-04-01'], [cert.label, 'Ada Example', '5000', '2024-05-01']]);
assert.deepEqual(moved.errors.map((e) => e.row), [3]);

const left = run(book, 'leavers', [['Stakeholder', 'Service ends', 'Reason'],
  ['ada@example.test', '2026-06-30', 'Resignation'], ['Bo Example', '2026-06-30', 'resignation']]);
assert.deepEqual(left.errors.map((e) => e.row), [3], 'Bo holds nothing that ends');
const gone = run(book, 'leavers', [['Stakeholder', 'Service ends', 'Reason'],
  ['ada@example.test', '2026-06-30', 'resignation']]);
assert.equal(gone.errors.length, 0, JSON.stringify(gone.errors));
assert(gone.entries.every((e) => e.type === 'terminate' && e.by === 'admin@example.test'));

// a file that does not fit the template is refused whole
assert.match(checkImport(book, 'people', [['Name', 'Salary'], ['X', '1']], 'a').fileProblems[0], /not a column/);
assert.match(checkImport(book, 'issues', [['Stakeholder'], ['X']], 'a').fileProblems[0], /is missing/);
assert.match(checkImport(book, 'people', [['Name']], 'a').fileProblems[0], /no rows/);
assert.deepEqual(Object.keys(IMPORT_KINDS), ['people', 'issues', 'grants', 'exercises', 'transfers', 'leavers']);
console.log('sheet import ok');

// corrections count: a voided grant is gone, a renamed one goes by its new ID; blank IDs take free numbers
const granted = (/** @type {string} */ id, /** @type {string} */ label) => tx(id, 'grant', '2024-01-01', {
  label, holderId: 'ada', poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 100, strike: 1,
  vestStart: '2024-01-01', months: 48, cliffMonths: 0, every: 1,
});
const corrected = make();
corrected.ledger.push(/** @type {any} */ (granted('g_void', 'ES-1')), /** @type {any} */ (granted('g_old', 'ES-9')),
  /** @type {any} */ (tx('c1', 'correction', '2024-02-01', { targetId: 'g_void', action: 'void', reason: 'wrong' })),
  /** @type {any} */ (tx('c2', 'correction', '2024-02-01', {
    targetId: 'g_old', action: 'replace', reason: 'renamed', entry: { ...granted('g_old', 'ES-2') },
  })));
const exerciseRows = (/** @type {string} */ id) => [['Grant ID', 'Exercise date', 'Shares'], [id, '2025-01-01', '1']];
assert.match(checkImport(corrected, 'exercises', exerciseRows('ES-1'), 'a').errors[0].message, /no grant/);
assert.equal(checkImport(corrected, 'exercises', exerciseRows('ES-2'), 'a').errors.length, 0);
const mixed = checkImport(corrected, 'grants', [['Grant ID', ...columns], ['', ...grant()], ['ES-1', ...grant()],
  ['', ...grant()], ['ES-4', ...grant()]], 'a');
assert.deepEqual(mixed.errors, []);
assert.deepEqual(mixed.entries.map((e) => e.label), ['ES-3', 'ES-1', 'ES-5', 'ES-4']);
const twins = checkImport(make(), 'people', [['Name', 'Email', 'Relationship'],
  ['Cy Example', 'cy@example.test', 'Employee'], ['Cy Example', 'cy2@example.test', ''], ['Cy Example', '', ''],
  ['Di Example', '', 'staff']], 'a');
assert.deepEqual(twins.errors.map((e) => e.row), [4, 5]);
assert.equal(twins.people[0].relationship, 'employee');
console.log('sheet import with corrections ok');
