// @ts-check
// The figures of IRS Form 3921 (exercise of an incentive stock option) as a CSV file, one row per exercise, with
// what is missing named on each row. It is data for whoever prepares and files the forms: the app files nothing and
// makes no official copy. Taxpayer numbers of employees are not kept by the app and are always left to add.
import { form3921 } from './model.js';
import { toCsv } from './valuation.js';

/** @typedef {Record<string, any>} Row */

const COLUMNS = /** @type {[string, string][]} */ ([
  ['Tax year', 'year'],
  ['Transferor (company) name', 'companyName'],
  ['Transferor address', 'companyAddress'],
  ['Transferor TIN', 'companyTin'],
  ['Employee name', 'employeeName'],
  ['Employee address', 'employeeAddress'],
  ['Employee TIN', 'employeeTin'],
  ['Account number (grant)', 'grantLabel'],
  ['1 Date option granted', 'grantDate'],
  ['2 Date option exercised', 'exerciseDate'],
  ['3 Exercise price per share', 'exercisePrice'],
  ['4 Fair market value per share on exercise date', 'fmvOnExercise'],
  ['5 Number of shares transferred', 'shares'],
  ['Still missing', 'missing'],
]);

// what a row cannot be filed without, by field
const NEEDED = /** @type {[string, string][]} */ ([
  ['companyName', 'company name'], ['companyAddress', 'company address'], ['companyTin', 'company EIN'],
  ['employeeName', 'employee name'], ['employeeAddress', 'employee address'], ['employeeTin', 'employee TIN'],
  ['grantDate', 'grant date'], ['exerciseDate', 'exercise date'], ['exercisePrice', 'exercise price'],
  ['fmvOnExercise', 'fair market value on the exercise date'], ['shares', 'number of shares'],
]);

const empty = (/** @type {unknown} */ v) => v === undefined || v === null || v === '';

/**
 * @param {any} data company data
 * @param {number} year tax year
 * @returns {{rows: Row[], head: string[], cells: unknown[][], csv: string}}
 */
export function form3921Export(data, year) {
  const company = data.company || {};
  const rows = form3921(data, year).map((/** @type {Row} */ r) => {
    const person = data.stakeholders.find((/** @type {Row} */ s) => s.id === r.holderId);
    const row = /** @type {Row} */ ({
      ...r, year, companyName: company.name, companyAddress: company.address, companyTin: company.ein,
      employeeName: person?.name, employeeAddress: person?.address, employeeTin: '',
    });
    row.missing = NEEDED.filter(([field]) => empty(row[field])).map(([, label]) => label).join('; ');
    return row;
  });
  // the check column appears only when a recorded value and the 409A record differ
  const columns = rows.some((row) => row.fmvNote)
    ? [...COLUMNS, /** @type {[string, string]} */ (['Check box 4', 'fmvNote'])] : COLUMNS;
  const head = columns.map(([title]) => title);
  const cells = rows.map((row) => columns.map(([, field]) => row[field] ?? ''));
  return { rows, head, cells, csv: toCsv(head, cells) };
}
