// @ts-check
// node src/departure.test.js : one person leaving, previewed, saved and reversed as a whole.
import { deriveState } from './model.js';
import { checkSave, previewEntries } from './ledgerCheck.js';
import { planDeparture, reverseDeparture, departurePartners } from './departure.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
const award = (/** @type {string} */ id, /** @type {string} */ awardType, extra = {}) => tx(id, 'grant', '2024-01-01', {
  label: id, holderId: 'ada', poolId: 'plan', awardType, shares: 480, strike: 1, vestStart: '2024-01-01',
  months: 48, cliffMonths: 0, every: 1, ...extra,
});
const base = company({ ledger: [
  tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 5000 }), award('iso', 'ISO'), award('rsu', 'RSU'),
  tx('cert', 'issue', '2024-01-01', {
    holderId: 'ada', classId: 'common', shares: 480, price: 0.01, vesting: { months: 48, cliff: 12 },
  }),
] });
const leaving = { holderId: 'ada', date: '2025-01-01', reason: 'resignation', repurchase: true };

const plan = planDeparture(base, leaving);
assert(plan.problems.length === 0, `no problems: ${plan.problems.map((p) => p.message)}`);
assert(plan.entries.map((e) => e.type).join() === 'terminate,terminate,terminate,repurchase', 'one per holding');
assert(plan.entries.every((e) => e.departureId === plan.departureId), 'tied together');
const [iso, rsu, shares] = plan.effects;
assert(iso.returned === 360 && iso.exercisable === 120 && iso.lastDay === '2025-04-01', 'option: kept and returned');
assert(rsu.returned === 360 && rsu.vested === 120 && rsu.lastDay === '', 'RSU: vested units do not lapse');
assert(shares.returned === 360 && shares.vested === 120, 'unvested shares are bought back');
assert(base.ledger.length === 4, 'previewing changes nothing');

const saved = withEntries(base, /** @type {any} */ (plan.entries));
assert(checkSave(base, saved).length === 0, 'the server accepts it');
const after = deriveState(saved, '2025-01-01');
assert(after.certs.map((c) => c.shares).join() === '120', 'bought back');
assert(departurePartners(saved, plan.entries[1].id).length === 4, 'undoing one takes all');
assert(departurePartners(saved, 'iso').join() === 'iso', 'other entries stand alone');
assert(planDeparture(saved, leaving).problems[0].code === 'nothing_to_end', 'nobody leaves twice');

const undo = reverseDeparture(saved, plan.departureId, { user: 'ada', reason: 'stayed', today: '2025-02-01' });
assert(undo.problems.length === 0 && undo.entries.length === 4, 'reversible as one action');
const back = deriveState(withEntries(saved, /** @type {any} */ (undo.entries)), '2026-01-01');
assert(back.grants.every((g) => g.outstanding === 480 && !g.terminatedOn), 'awards are as before');
assert(back.certs[0].shares === 480 && back.pools[0].available === 5000 - 960, 'and the shares and the plan');

const late = withEntries(saved, [tx('x', 'exercise', '2025-02-01', { grantId: 'iso', shares: 10 })]);
assert(previewEntries(saved, [tx('x', 'exercise', '2025-02-01', { grantId: 'iso', shares: 10 })]).length === 0,
  'vested options can be exercised in the window');
const again = reverseDeparture(late, plan.departureId, { user: 'ada', reason: 'r', today: '2025-03-01' });
assert(again.problems.length === 0,
  'and it can still be reversed');
assert(planDeparture(base, { ...leaving, exercisableUntil: '2026-01-01' }).effects[0].lastDay === '2026-01-01',
  'a later last day');
assert(planDeparture(base, { ...leaving, date: '2023-01-01' }).problems[0].code === 'nothing_to_end', 'not yet held');
