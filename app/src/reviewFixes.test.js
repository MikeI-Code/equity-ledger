// @ts-check
// node src/reviewFixes.test.js : faults found in review, each with the numbers that showed it.
import assert from 'node:assert/strict';
import { capTable, deriveState, healthChecks, modelRound, qsbsStatus } from './model.js';
import { checkSave, previewEntries } from './ledgerCheck.js';
import { ENTRY_RULES } from './ledgerRules.js';
import { toOCF } from './ocf.js';
import { ocfToLedger, draftData } from './ocfImport.js';
import { EVENT, REPORTS, runReport } from './reports.js';
import { company, tx, withEntries } from './testCompany.js';

/** @typedef {Record<string, any>} Row */

const END = '2027-12-31';
const state = (/** @type {any} */ data, date = END) => deriveState(data, date);
const table = (/** @type {any} */ data, date = END) => capTable(data, state(data, date));
const codes = (/** @type {any} */ data, /** @type {any[]} */ ...entries) => (
  previewEntries(data, entries).map((p) => p.code)
);
const base = (/** @type {Row[]} */ ledger, /** @type {Row} */ over = {}) => company({
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 100000000 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 1000000, issuePrice: 1 },
  ],
  ledger,
  ...over,
});
const issue = (/** @type {string} */ id, /** @type {string} */ holderId, /** @type {string} */ classId,
  /** @type {number} */ shares, date = '2024-01-01') => (
  tx(id, 'issue', date, { holderId, classId, shares, price: 1 })
);
const reserve = tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 20000 });
const option = (/** @type {Row} */ rest = {}) => tx('g', 'grant', '2024-01-01', {
  label: 'ES-1', holderId: 'ada', poolId: 'plan', awardType: 'ISO', optionType: 'ISO', shares: 4800, strike: 1,
  vestStart: '2024-01-01', months: 48, cliffMonths: 0, every: 1, ...rest,
});
const split = (/** @type {string} */ date, /** @type {number} */ numerator, classId = 'all', denominator = 1) => (
  tx('sp' + date, 'split', date, { classId, numerator, denominator, rounding: 'down' })
);
const leave = (/** @type {string} */ date, /** @type {Row} */ rest = {}) => (
  tx('t' + date, 'terminate', date, { holderId: 'ada', reason: 'resignation', ...rest })
);
const paid = tx('ex', 'exercise', '2024-06-01', { grantId: 'g', shares: 100, payment: { amount: 100 } });

// a split of common alone leaves every holder's share of the company as it was
{
  const before = base([issue('c', 'ada', 'common', 800000), issue('s', 'bo', 'seed', 200000)]);
  const after = withEntries(before, [split('2025-01-01', 10, 'common')]);
  assert.equal(table(after).fullyDiluted, 10000000);
  assert.deepEqual(table(after).rows.map((r) => r.pctFD), table(before).rows.map((r) => r.pctFD));
  const round = modelRound(after, state(after), { preMoney: 10000000, investment: 2000000, targetPoolPct: 0 });
  assert.equal(round.price, 1);
}

// recycling off: options left by someone who has gone do not come back when they expire
{
  const data = base([reserve, option({ expiresOn: '2026-01-01', exerciseWindow: { default: null } }),
    leave('2025-01-01')], { pools: [{ id: 'plan', name: 'Plan', classId: 'common', recycle: false }] });
  assert.equal(state(data).pools[0].available, state(data, '2025-12-31').pools[0].available);
}

// a split never takes a vested unit away
{
  const data = base([reserve, option({ shares: 10000 }), split('2025-07-01', 1, 'all', 3)]);
  assert.equal(state(data, '2025-07-01').grants[0].vested, 1250);
  assert.equal(state(data, '2027-01-01').grants[0].vested, 2500);
}

// correcting a repricing under a recorded exercise says the payment no longer matches
{
  const data = base([reserve, option(), tx('rp', 'reprice', '2024-05-01', { grantId: 'g', strike: 1, reason: 'r' }),
    paid]);
  const changed = withEntries(data, [tx('co', 'correction', '2024-07-01', {
    targetId: 'rp', action: 'replace', reason: 'typo',
    entry: { ...data.ledger[2], strike: 2 },
  })]);
  const warned = (/** @type {any} */ d) => healthChecks(d, state(d)).filter((c) => /records a payment/.test(c.text));
  assert.equal(warned(data).length, 0);
  assert.equal(warned(changed).length, 1);
}

// the OCF file of a company with a split reads back with its exercises and departures
{
  // the departure may name the holder or the award
  const ways = [{}, { holderId: undefined, grantId: 'g' }];
  const cases = ways.flatMap((who) => [{ ratio: 10, exercised: 6000, who }, { ratio: 2, exercised: 100, who }]);
  for (const { ratio, exercised, who } of cases) {
    const data = base([reserve, option(), split('2024-03-01', ratio),
      tx('ex', 'exercise', '2025-01-10', { grantId: 'g', shares: exercised }),
      leave('2025-07-15', who)]);
    const read = ocfToLedger(toOCF(data));
    const back = draftData(read.draft);
    const [a, b] = [state(data).grants[0], state(back).grants[0]];
    assert.deepEqual([b.shares, b.exercised, b.outstanding], [a.shares, a.exercised, a.outstanding], `split ${ratio}`);
    assert.equal(state(back).pools[0].available, state(data).pools[0].available, `pool after split ${ratio}`);
  }
}

// converting some preferred leaves the holding period where it was, for both parts
{
  const data = base([issue('s', 'bo', 'seed', 1000, '2020-01-01'),
    tx('cv', 'convert_class', '2025-01-01', { certId: 's', shares: 400, toClassId: 'common', ratio: 1 })]);
  assert.deepEqual(qsbsStatus(data, state(data)).map((r) => r.date), ['2020-01-01', '2020-01-01']);
}

// a correction that moves a fault to another award is a new fault
{
  const two = [reserve, option(), option({ label: 'ES-2' })];
  two[2] = { ...two[2], id: 'h' };
  const late = tx('ex', 'exercise', '2025-06-01', { grantId: 'g', shares: 100 });
  // saved as it is: the exercise is after the window of the award it names
  const data = base([...two, leave('2025-01-01'), late]);
  const moved = tx('co', 'correction', '2025-07-01', {
    targetId: 'ex', action: 'replace', reason: 'r', entry: { ...late, grantId: 'h' },
  });
  assert.ok(codes(data, moved).includes('exercise_window'));
}

// reports: numbers as issued, and every kind of entry in words
{
  const data = base([issue('c', 'ada', 'common', 1000), split('2025-01-01', 10)]);
  const report = (/** @type {string} */ id) => runReport(data, /** @type {any} */ (REPORTS.find((r) => r.id === id)),
    { asOf: END, from: '2020-01-01', to: END }).rows;
  const [issued] = report('share-issuance');
  assert.deepEqual([issued.shares, issued.price, issued.amount], [1000, 1, 1000]);
  const changed = report('captable-ledger').find((/** @type {Row} */ r) => r.event === 'Stock split');
  assert.deepEqual([changed?.security, changed?.note], ['Every share class', '10 for 1']);
}

// a reserve added after a split reads back as the same pool
for (const [numerator, denominator] of [[10, 1], [1, 3]]) {
  const data = base([reserve, option(), split('2024-03-01', numerator, 'all', denominator),
    tx('more', 'pool', '2024-05-01', { poolId: 'plan', shares: 5000 })]);
  const read = ocfToLedger(toOCF(data));
  const back = draftData(read.draft);
  const free = (/** @type {any} */ d) => state(d).pools[0].available;
  if (denominator === 1) assert.deepEqual(read.report.reconciliation.mismatches, 0);
  assert.ok(Math.abs(free(back) - free(data)) <= (denominator === 1 ? 0 : 1), `pool ${numerator}:${denominator}`);
}

// the day totals see a lapse even when the award, with its offer, was looked at while the window was open
{
  const data = base([reserve, option({ offer: { status: 'accepted', offeredOn: '2024-01-01' } }),
    leave('2025-01-01'), issue('a', 'bo', 'common', 1, '2025-02-01'), issue('b', 'bo', 'common', 1, '2025-06-01')]);
  /** @type {Record<string, number>} */
  const returned = {};
  deriveState(data, END, { onDay: (date, _certs, pools) => {
    returned[date] = pools[0].returned;
  } });
  assert.equal(returned['2025-06-01'], state(data, '2025-06-01').pools[0].returned);
  assert.ok(returned['2025-06-01'] > returned['2025-02-01'], 'the vested options came back');
}

// once options have expired after a departure, whether the plan takes them back cannot change
{
  const data = base([reserve, option({ expiresOn: '2025-06-01', exerciseWindow: { default: null } }),
    leave('2025-01-01')]);
  const off = { ...data, pools: [{ ...data.pools[0], recycle: false }] };
  assert.ok(checkSave(data, off).some((p) => p.code === 'history_rewritten'));
}

// restricted stock keeps its vested shares through two splits
{
  const data = base([reserve, option({ id: 'r', awardType: 'RSA', optionType: 'RSA', shares: 10000, strike: 0 }),
    split('2025-07-01', 1, 'all', 3), split('2025-07-02', 2)]);
  const vested = (/** @type {string} */ date) => state(data, date).certs.find((c) => c.holderId === 'ada')?.vested;
  assert.equal(vested('2025-06-30'), 3541);
  assert.equal(vested('2025-07-01'), 1250);
  assert.equal(vested('2025-07-02'), 2500);
  assert.equal(vested('2027-01-01'), 5000);
}

// every kind of entry has a name in the ledger report, with the security it concerns
{
  const unnamed = Object.keys(ENTRY_RULES)
    .filter((type) => type !== 'correction' && !(/** @type {Row} */ (EVENT)[type]));
  assert.deepEqual(unnamed, []);
  const data = base([reserve, option(), issue('s', 'bo', 'seed', 100),
    tx('cv', 'convert_class', '2025-01-01', { certId: 's', shares: 100, toClassId: 'common', ratio: 1 }),
    tx('rp', 'reprice', '2025-01-02', { grantId: 'g', strike: 0.5, reason: 'r' })]);
  const rows = runReport(data, /** @type {any} */ (REPORTS.find((r) => r.id === 'captable-ledger')),
    { asOf: END, from: '2020-01-01', to: END }).rows;
  const security = (/** @type {string} */ event) => rows.find((/** @type {Row} */ r) => r.event === event)?.security;
  assert.ok(security('Preferred shares converted'));
  assert.equal(security('Exercise price changed'), 'ES-1');
}

console.log('pass  review fixes');
