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
// the whole file comes back with the messages beside the wrong rows, and can be checked again as it is
const file = errorTable(people, wrong.errors);
assert.equal(file.length, 201);
assert.deepEqual(file.flatMap((r, i) => (i && r[3] ? [i + 1] : [])), [6, 21, 61, 62, 200]);
assert.deepEqual(file[20].slice(0, 3), ['Ada Example', '', '']);
const returned = readCsv(writeCsv(file));
assert.deepEqual(checkImport(data, 'people', returned, 'a').errors.map((e) => e.row), [6, 21, 61, 62, 200]);
for (const [i, row] of returned.entries()) if (i && row[3]) row.splice(0, 3, ...good[i]);
assert.deepEqual(checkImport(data, 'people', returned, 'a').errors, []);
assert.equal(errorTable(returned, []).at(0)?.length, 4, 'one message column, however often it goes round');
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

// once only: the same rows are refused, in any order; an import taken back can be added again
const issueHead = ['Stakeholder', 'Share class', 'Shares', 'Issue date', 'Price per share'];
const issueRows = Array.from({ length: 200 }, (_, i) => ['Bo Example', 'Common', String(100 + i), '2024-03-01', '1']);
const issueBook = make();
const bad = [issueHead, ...issueRows.map((r) => [...r])];
bad[2][0] = 'Nobody';
bad[40][1] = 'Gold';
bad[41][2] = '0';
bad[90][3] = '2024-13-01';
bad[200][2] = '2,000,000';
const issueWas = JSON.stringify(issueBook);
const issueWrong = run(issueBook, 'issues', bad);
assert.deepEqual(issueWrong.errors.map((e) => e.row), [3, 41, 42, 91, 201], JSON.stringify(issueWrong.errors));
assert.equal(issueWrong.unchecked.length, 0);
same(issueBook, issueWas);
const issueTable = [issueHead, ...issueRows];
assert.equal(run(issueBook, 'issues', issueTable).errors.length, 0);
const added = JSON.stringify(issueBook);
const again = run(issueBook, 'issues', [issueHead, ...[...issueRows].reverse()]);
assert.match(again.fileProblems[0], /already added on 2026|already added on \d{4}/);
same(issueBook, added);
for (const [i, entry] of issueBook.ledger.filter((/** @type {{ type: string }} */ e) => e.type === 'issue').entries()) {
  issueBook.ledger.push(/** @type {any} */ (tx(`void${i}`, 'correction', '2024-04-01',
    { targetId: entry.id, action: 'void', reason: 'wrong file' })));
}
assert.deepEqual(checkImport(issueBook, 'issues', issueTable, 'a').fileProblems, []);

// a row like one on record or higher up is pointed out, and is not an error
const likeBook = make();
run(likeBook, 'issues', [issueHead, issueRows[0]]);
const like = checkImport(likeBook, 'issues', [issueHead, issueRows[0], issueRows[1], issueRows[1]], 'a');
assert.deepEqual([like.errors, like.warnings.map((w) => w.row)], [[], [2, 4]]);

// 200 exercises with 5 wrong
const optionBook = make();
run(optionBook, 'grants', [columns, ...Array.from({ length: 200 }, grant)]);
const exerciseHead = ['Grant ID', 'Exercise date', 'Shares'];
const exerciseList = [exerciseHead, ...Array.from({ length: 200 }, (_, i) => [`ES-${i + 1}`, '2026-01-05', '10'])];
for (const [at, column, text] of /** @type {[number, number, string][]} */ ([
  [1, 0, 'ES-999'], [50, 1, 'today'], [51, 2, '-3'], [120, 2, '500'], [200, 1, '2024-02-01']])) {
  exerciseList[at][column] = text;
}
const optionWas = JSON.stringify(optionBook);
const exerciseWrong = run(optionBook, 'exercises', exerciseList);
assert.deepEqual(exerciseWrong.errors.map((e) => e.row), [2, 51, 52, 121, 201], JSON.stringify(exerciseWrong.errors));
same(optionBook, optionWas);

// a transfer that hangs on a wrong row is not counted as wrong itself
const chainBook = make();
run(chainBook, 'issues', [issueHead, ['Bo Example', 'Common', '100', '2024-03-01', '1']]);
const [held] = deriveState(chainBook, '2026-12-23').certs;
const chain = checkImport(chainBook, 'transfers', [['Certificate', 'To', 'Shares', 'Transfer date'],
  [held.label, 'Nobody', '50', '2024-04-01'], ['CS-3', 'Bo Example', '10', '2024-05-01']], 'a');
const rowsIn = (/** @type {{ row: number }[]} */ list) => list.map((e) => e.row);
assert.deepEqual([rowsIn(chain.errors), rowsIn(chain.unchecked)], [[2], [3]]);

// blank lines and a quoted value over two lines keep the row numbers a spreadsheet shows
const spaced = readCsv('Name,Email,Address\r\nAda B,,"1 Road\nTown"\r\n\r\nCy B,wrong,\r\n');
assert.deepEqual(checkImport(make(), 'people', spaced, 'a').errors.map((e) => e.row), [4]);
console.log('sheet import once only and dependencies ok');

// 200 transfers with 5 independent errors, among them a mistyped certificate and an unreadable cell
const manyBook = make();
run(manyBook, 'issues', [issueHead, ...Array.from({ length: 200 },
  (_, i) => ['Bo Example', 'Common', '100', '2024-03-01', String(i + 1)])]);
const transferHead = ['Certificate', 'To', 'Shares', 'Transfer date'];
const transfers = [transferHead, ...Array.from({ length: 200 },
  (_, i) => [`CS-${i + 1}`, 'Ada Example', '100', '2024-04-01'])];
transfers[3][1] = 'Nobody';
transfers[10][0] = 'CS-9999';
transfers[60][3] = 'soon';
transfers[100][2] = '500';
transfers[150][0] = 'XX-1';
const manyWas = JSON.stringify(manyBook);
const manyWrong = run(manyBook, 'transfers', transfers);
assert.deepEqual(manyWrong.errors.map((e) => e.row), [4, 11, 61, 101, 151], JSON.stringify(manyWrong.errors));
assert.deepEqual(manyWrong.unchecked, []);
same(manyBook, manyWas);

// 200 leavers with 5 errors
const staff = make();
const names = Array.from({ length: 200 }, (_, i) => `Staff ${i}`);
run(staff, 'people', [['Name'], ...names.map((n) => [n])]);
run(staff, 'grants', [columns, ...names.map((n) => [n, 'NSO', 'Acme Plan', '100', '1', '2024-01-01', '48', '12'])]);
const leaving = [['Stakeholder', 'Service ends', 'Reason'], ...names.map((n) => [n, '2026-06-30', 'resignation'])];
leaving[1][0] = 'Nobody';
leaving[2][1] = 'June';
leaving[50][2] = 'bored';
leaving[100][0] = 'Bo Example';
leaving[200][0] = 'Staff 10';
const staffWas = JSON.stringify(staff);
const staffWrong = run(staff, 'leavers', leaving);
assert.deepEqual(staffWrong.errors.map((e) => e.row), [2, 3, 51, 101, 201], JSON.stringify(staffWrong.errors));
same(staff, staffWas);

// a corrected entry still counts as imported; an entry without optionType or price still matches
const fixedBook = make();
const oneIssue = [issueHead, ['Bo Example', 'Common', '10', '2024-03-01', '']];
const [made] = run(fixedBook, 'issues', oneIssue).entries;
const { importKey: dropped, ...replacement } = made;
assert(dropped);
fixedBook.ledger.push(/** @type {any} */ (tx('fix', 'correction', '2024-04-01',
  { targetId: made.id, action: 'replace', reason: 'note', entry: { ...replacement, note: 'x' } })));
assert.match(checkImport(fixedBook, 'issues', oneIssue, 'a').fileProblems[0], /already added/);
console.log('sheet import 200-row transfers and leavers ok');
