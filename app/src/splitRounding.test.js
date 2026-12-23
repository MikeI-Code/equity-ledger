// @ts-check
// node src/splitRounding.test.js : a split followed by a transfer, or a split of an award with a performance
// condition, rounds once and never takes a vested unit away.
import { addMonths, deriveState, vestingSchedule } from './model.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const split = (/** @type {string} */ id, /** @type {string} */ date, /** @type {number} */ numerator,
  /** @type {number} */ denominator) => (
  tx(id, 'split', date, { classId: 'all', numerator, denominator, rounding: 'down' })
);
const transfer = (/** @type {string} */ id, /** @type {string} */ certId, /** @type {number} */ shares) => (
  tx(id, 'transfer', '2025-02-01', { certId, shares, toHolderId: 'bo' })
);
const restricted = tx('r', 'issue', '2024-01-01', {
  holderId: 'ada', classId: 'common', shares: 1000, price: 0.01,
  restricted: { vestStart: '2024-01-01', months: 48, cliffMonths: 0, every: 1 },
});
const certs = (/** @type {object[]} */ ledger, asOf = '2025-02-01') => (
  deriveState(company({ ledger }), asOf).certs
);
const vestedOf = (/** @type {any[]} */ list, /** @type {string} */ id) => list.find((c) => c.id === id)?.vested;

// ---------- transfer of part of a restricted certificate after a split ----------
// 13 of 48 months: 270 of 1000 vested, 810 of 3000 after the split
const moved = certs([restricted, split('s', '2025-01-01', 3, 1), transfer('t', 'r', 10)]);
assert(vestedOf(moved, 't') === 2, `the transferred 10 keep their part of what vested (${vestedOf(moved, 't')})`);
assert(vestedOf(moved, 't_r') === 808, `and the balance keeps the rest (${vestedOf(moved, 't_r')})`);
const later = certs([restricted, split('s', '2025-01-01', 3, 1), transfer('t', 'r', 10)], '2028-02-01');
assert(vestedOf(later, 't') === 10 && vestedOf(later, 't_r') === 2990, 'both pieces vest in full');
const again = certs([restricted, split('s', '2025-01-01', 3, 2), transfer('t', 'r', 500),
  split('s2', '2025-02-01', 1, 3)]);
assert(vestedOf(again, 't') === 45 && vestedOf(again, 't_r') === 90,
  `a later reverse split still applies (${vestedOf(again, 't')}, ${vestedOf(again, 't_r')})`);

// ---------- units bought early, then split and transferred ----------
const early = { ...restricted, restricted: { ...Object(restricted).restricted, before: 101 } };
const whole = certs([early, split('s', '2025-01-01', 3, 2)]);
const pieces = certs([early, split('s', '2025-01-01', 3, 2), transfer('t', 'r', 7)]);
const [a, b] = [vestedOf(pieces, 't'), vestedOf(pieces, 't_r')];
assert(Number.isInteger(a) && Number.isInteger(b) && a + b === vestedOf(whole, 'r'),
  `vested stays whole and adds up (${a} + ${b} of ${vestedOf(whole, 'r')})`);

// ---------- an award with a performance condition ----------
// one month of three: 25 vested with time and 25 earned on the condition
const grant = tx('g', 'grant', '2024-01-01', {
  holderId: 'ada', poolId: 'plan', label: 'G-1', awardType: 'NSO', shares: 100, strike: 1,
  vestStart: '2024-01-01', months: 3, cliffMonths: 0, every: 1,
  conditions: [{ id: 'c', name: 'Launch', kind: 'event', due: '2024-06-01', units: 25 }],
});
const met = tx('p', 'performance', '2024-02-02', { grantId: 'g', conditionId: 'c', pct: 100 });
const used = (/** @type {number} */ shares) => tx('x', 'exercise', '2024-02-05', { grantId: 'g', shares });
const pool = tx('pl', 'pool', '2023-06-01', { poolId: 'plan', shares: 500 });
const award = (/** @type {object[]} */ ledger, asOf = '2024-02-20') => (
  deriveState(company({ ledger: [pool, ...ledger] }), asOf).grants[0]
);
const half = award([grant, met, used(50), split('s', '2024-02-10', 1, 2)]);
assert(half.exercised === 25 && half.vested === 25, `exercised ${half.exercised} of ${half.vested} vested`);
const rows = vestingSchedule(half);
assert(rows.filter((r) => r.date <= '2024-02-20').at(-1)?.cumulative === half.vested,
  'the schedule agrees with the vested figure');
assert(rows.at(-1)?.cumulative === half.shares && half.shares === 50, 'and ends on the whole award');
const twice = award([grant, met, used(50), split('s', '2024-02-10', 1, 2), split('s2', '2024-02-11', 3, 2)]);
assert(twice.vested === 37 && twice.exercised === 37, `two splits: ${twice.exercised} of ${twice.vested}`);
// every date of the schedule, with a sale that accelerates, after a reverse split
const sold = tx('coc', 'change_of_control', '2024-02-15', {});
const fast = deriveState(company({ ledger: [pool,
  { ...grant, months: 12, shares: 100, acceleration: 'single', accelPct: 50 }, met, sold,
  split('s', '2024-02-20', 1, 3)] }), '2025-06-01');
const fastRows = vestingSchedule(fast.grants[0], fast.changesOfControl);
const off = [];
for (let month = 2; month <= 14; month += 1) {
  const date = addMonths('2024-01-01', month);
  const then = deriveState(company({ ledger: [pool,
    { ...grant, months: 12, shares: 100, acceleration: 'single', accelPct: 50 }, met, sold,
    split('s', '2024-02-20', 1, 3)] }), date).grants[0];
  const listed = fastRows.filter((r) => r.date <= date).at(-1)?.cumulative || 0;
  if (listed !== then.vested) off.push(`${date}: ${listed} for ${then.vested}`);
}
assert(!off.length, `the schedule agrees with what has vested on each date (${off.join('; ')})`);
assert(fastRows.some((r) => r.accelerated && r.date === '2024-02-15'), 'and still marks the accelerated row');

// an outcome recorded between two splits is in the shares of that day: (25 / 3 -> 8, plus 8) then halved
const between = award([grant, split('s', '2024-01-15', 1, 3), met, used(16), split('s2', '2024-02-10', 1, 2)]);
assert(between.vested === 8 && between.exercised === 8,
  `an outcome between splits: ${between.exercised} of ${between.vested}`);
