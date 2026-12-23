// @ts-check
// node src/form3921Export.test.js : the Form 3921 file names what is missing, keeps formulas out of the
// spreadsheet and takes only incentive stock option exercises of the year.
import { form3921Export } from './form3921Export.js';
import { company, tx, asserter } from './testCompany.js';

const check = asserter();
const grant = (/** @type {string} */ id, /** @type {string} */ awardType) => tx(id, 'grant', '2024-01-01', {
  label: id.toUpperCase(), holderId: 'ada', poolId: 'plan', awardType, optionType: awardType, shares: 100, strike: 1,
  vestStart: '2024-01-01', months: 12, cliffMonths: 0, every: 1,
});
const data = company({
  stakeholders: [{ id: 'ada', name: '=Ada Example', address: '' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000, issuePrice: 0.1 }],
  fmvs: [{ id: 'f', date: '2025-01-01', value: 3, type: 'appraisal' }],
  ledger: [
    tx('p', 'pool', '2023-06-01', { poolId: 'plan', shares: 1000 }),
    grant('g1', 'ISO'),
    grant('g2', 'NSO'),
    tx('e1', 'exercise', '2025-03-01', { grantId: 'g1', shares: 40 }),
    tx('e2', 'exercise', '2025-03-01', { grantId: 'g2', shares: 10 }),
    tx('e3', 'exercise', '2026-03-01', { grantId: 'g1', shares: 10 }),
  ],
});
data.company = { ...data.company, name: 'Acme Test Inc.', address: '1 Main Street', ein: '00-0000001' };

const { rows, csv } = form3921Export(data, 2025);
check(rows.length === 1, 'one ISO exercise in 2025');
check(rows[0].exercisePrice === 1 && rows[0].fmvOnExercise === 3 && rows[0].shares === 40, 'the figures');
check(rows[0].missing === 'employee address; employee TIN', 'what is missing: ' + rows[0].missing);
check(csv.includes('"\'=Ada Example"'), 'a name that looks like a formula is quoted');
check(csv.split('\r\n')[0].includes('5 Number of shares transferred'), 'headed by box');

const bare = form3921Export({ ...data, company: { ...data.company, ein: '' }, fmvs: [] }, 2025).rows[0];
check(/company EIN/.test(bare.missing) && /fair market value/.test(bare.missing), 'gaps are named: ' + bare.missing);
check(form3921Export(data, 2020).rows.length === 0, 'an empty year');
console.log('Form 3921 export: all checks passed');
