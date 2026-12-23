// @ts-check
// The Excel ownership table: the totals are those of the table on screen, in all three layouts.
import assert from 'node:assert/strict';
import { capTableSheets } from './capTableExport.js';
import { writeXlsx, readXlsx } from './xlsx.js';
import { deriveState, capTable } from './model.js';
import { company, tx } from './testCompany.js';

const data = company({
  stakeholders: [{ id: 'ada', name: '=Ada Example', relationship: 'founder' }, { id: 'bo', name: 'Bo Example' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000 },
    { id: 'pref', name: 'Series A', kind: 'preferred', authorized: 5000, conversionRatio: 2, issuePrice: 3 }],
  pools: [{ id: 'plan', name: 'Acme Plan', classId: 'common' }],
  ledger: [
    tx('r', 'pool', '2024-01-01', { poolId: 'plan', shares: 1000 }),
    tx('i1', 'issue', '2024-01-02', { holderId: 'ada', classId: 'common', shares: 4000, price: 0.0001 }),
    tx('i2', 'issue', '2024-01-02', { holderId: 'bo', classId: 'pref', shares: 500, price: 3 }),
    tx('g', 'grant', '2024-01-03', {
      label: 'ES-1', holderId: 'bo', poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 300, strike: 1,
      vestStart: '2024-01-03', months: 0, cliffMonths: 0, every: 1,
    }),
    tx('s', 'safe', '2024-02-01', { holderId: 'ada', amount: 25000, cap: 1000000 }),
  ],
});
const date = '2026-12-23';
const screen = capTable(data, deriveState(data, date));
const read = async (/** @type {string} */ kind) => readXlsx(writeXlsx(capTableSheets(data, kind, date)));

const [summary] = await read('summary');
const total = summary.rows.at(-1) || [];
assert.deepEqual([total[0], total[2], total[4], total[6]], ['Total', screen.outstanding, screen.fullyDiluted, 26500.4]);
assert.equal(summary.rows.length, screen.rows.length + 3);
assert(summary.rows.some((r) => r[0] === '=Ada Example'), 'a name stays text');

const [matrix, classes] = await read('classes');
assert.deepEqual(matrix.rows[0].slice(0, 3), ['Stakeholder', 'Common', 'Series A']);
assert.deepEqual(matrix.rows.at(-1)?.slice(1, 5), [4000, 500, 300, screen.fullyDiluted]);
assert.deepEqual(classes.rows[2], ['Series A', 5000, 500, 4500, 1000, 3]);

const [detail] = await read('detailed');
const body = detail.rows.slice(1, -2);
assert.equal(body.length, 4);
assert.equal(body.reduce((sum, r) => sum + Number(r[5] || 0), 0) + screen.poolAvailable, screen.fullyDiluted);
assert.equal(detail.rows.at(-1)?.[7], 26500.4);

// after a split the class sheet states the terms in force on the date, not the ones first entered
const splitDay = tx('sp', 'split', '2025-01-01', { classId: 'all', numerator: 2, denominator: 1, rounding: 'down',
  authorizedBefore: { common: 10000, pref: 5000 }, authorizedAfter: { common: 20000, pref: 10000 } });
const after = { ...data, ledger: [...data.ledger, splitDay] };
const [, later] = await readXlsx(writeXlsx(capTableSheets(after, 'classes', date)));
assert.deepEqual(later.rows[2], ['Series A', 10000, 1000, 9000, 2000, 1.5]);
const [, earlier] = await readXlsx(writeXlsx(capTableSheets(after, 'classes', '2024-12-31')));
assert.deepEqual(earlier.rows[2], ['Series A', 5000, 500, 4500, 1000, 3]);
console.log('cap table export ok');
