// @ts-check
// node src/holderValue.test.js : the holder's value view gives the figures of the equity statement at the same price,
// splits vested from unvested without losing a cent, and is published only when an administrator has set a range.
import { deriveState, equityStatement } from './model.js';
import { holderSnapshot } from './portal.js';
import { inBatches } from './holderPublish.js';
import { awardAtPrice, holdingAtPrice, valueRange } from './holderValue.js';
import { sumMoney } from './money.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const AS_OF = '2025-06-15';
/** @type {(id: string, rest: object) => object} */
const grant = (id, rest) => tx(id, 'grant', '2024-01-01', {
  label: id.toUpperCase(), holderId: 'ada', poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 1000,
  strike: 0.3333, vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 1, ...rest,
});
const data = company({
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 100000 },
    { id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 100000, issuePrice: 4, conversionRatio: 2 },
  ],
  fmvs: [{ id: 'f', date: '2025-01-01', value: 1.2345, type: 'appraisal' }],
  ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 10000 }),
    tx('c', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 777, price: 0.0015 }),
    tx('p', 'issue', '2024-06-01', { holderId: 'ada', classId: 'seed', shares: 101, price: 4 }),
    tx('r', 'issue', '2024-06-01', {
      holderId: 'ada', classId: 'common', shares: 480, price: 0.01, vesting: { months: 48, cliff: 12 },
    }),
    grant('g1', {}),
    grant('g2', { shares: 333, strike: 99 }),
    grant('u1', { awardType: 'RSU', optionType: 'RSU', shares: 217, strike: 0 }),
    grant('ph', { awardType: 'PHANTOM', optionType: 'PHANTOM', shares: 50, strike: 0.5 }),
    tx('s', 'safe', '2024-03-01', { holderId: 'ada', amount: 5000.5, cap: 1000000 }),
    tx('b', 'issue', '2024-01-01', { holderId: 'bo', classId: 'common', shares: 5000, price: 0.001 }),
  ],
});
data.holderValueView = { min: 0.5, max: 20 };

const snapshot = /** @type {any} */ (holderSnapshot(data, 'ada', AS_OF));
const view = snapshot.valueView;
const statement = equityStatement(data, deriveState(data, AS_OF), 'ada');
assert(view && view.min === 0.5 && view.max === 20 && view.start === 1.2345, 'the range and a starting price');

for (const [name, price, sharesWorth, optionsWorth] of /** @type {const} */ ([
  ['the 409A value', statement.fmv, statement.value.sharesAtFmv, statement.value.optionsAtFmv],
  ['the last round price', statement.roundPrice, statement.value.sharesAtRound, statement.value.optionsAtRound],
])) {
  const at = holdingAtPrice(view, price);
  assert(at.shares.total.value === sharesWorth, `${name}: shares ${at.shares.total.value} = ${sharesWorth}`);
  const options = sumMoney(at.awards.map((a) => a.total.gain));
  assert(options === optionsWorth, `${name}: awards ${options} = ${optionsWorth}`);
  assert(at.net.total === sumMoney([sharesWorth, optionsWorth]), `${name}: value after exercise cost`);
  assert(at.total.total.gain === optionsWorth && at.shares.total.gain === 0, `${name}: owned shares are not a gain`);
  assert(sumMoney([at.net.vested, at.net.unvested]) === at.net.total, `${name}: the parts add up`);
  assert(at.total.vested.cost === statement.options.costToExercise, `${name}: cost to exercise what is vested`);
  for (const part of [at.shares, at.total, ...at.awards]) {
    const together = sumMoney([part.vested.gain, part.unvested.gain]);
    assert(together === part.total.gain, `${name}: vested and unvested add up (${together})`);
    assert(part.vested.units + part.unvested.units === part.total.units, `${name}: units add up`);
  }
}
assert(statement.roundPrice === 2 && statement.options.outstanding === 1000 + 333 + 217, 'the case under test');
assert(view.shares.vested + view.shares.unvested === 777 + 480 + 202, 'preferred shares count as common');
const partly = view.awards.some((/** @type {any} */ a) => a.unvested > 0 && a.vested > 0);
assert(view.shares.unvested > 0 && partly, 'both parts present');
const under = holdingAtPrice(view, 1).awards.find((a) => a.award.id === 'g2');
assert(under?.total.gain === 0 && under.total.cost > under.total.value, 'below the exercise price there is no gain');
const mixed = view.awards.some((/** @type {any} */ a) => a.id === 'ph');
assert(view.phantoms.length === 1 && !mixed, 'phantom units stay apart');

// a half cent in each part: the parts still add to the figure rounded once, as the statement rounds it
const odd = awardAtPrice({ id: 'x', label: 'X', type: 'NSO', strike: 0, vested: 1, unvested: 1 }, 0.005);
assert(odd.total.gain === 0.01 && sumMoney([odd.vested.gain, odd.unvested.gain]) === 0.01, 'no cent is lost');

assert(snapshot.invested.onSafes === 5000.5, 'the SAFE is counted');
assert(snapshot.invested.total === sumMoney([1.17, 404, 4.8, 5000.5]), 'paid in: ' + snapshot.invested.total);
assert(snapshot.downloads.certificates.length === 3 && snapshot.downloads.omitted === 0, 'own certificates');
assert(snapshot.downloads.statement.includes('Ada Example'), 'own statement');
assert(!JSON.stringify(snapshot).includes('Bo Example'), "nobody else's name");

// restricted stock that is offered has no certificate to download until it is accepted
const offered = company({
  ledger: [tx('o', 'grant', '2025-01-01', {
    label: 'R1', holderId: 'ada', poolId: 'plan', awardType: 'RSA', optionType: 'RSA', shares: 100, strike: 0,
    vestStart: '2025-01-01', months: 48, cliffMonths: 0, every: 1,
    offer: { status: 'offered', expiresOn: '2025-12-31' },
  })],
});
offered.ledger.unshift(tx('pool', 'pool', '2024-01-01', { poolId: 'plan', shares: 500 }));
const certificatesOf = () => /** @type {any} */ (holderSnapshot(offered, 'ada', AS_OF)).downloads.certificates;
assert(deriveState(offered, AS_OF).certs.length === 1 && certificatesOf().length === 0, 'offered: no certificate');
const [made] = offered.ledger.filter((/** @type {any} */ e) => e.id === 'o');
/** @type {any} */ (made).offer = { status: 'accepted' };
assert(certificatesOf().length === 1, 'accepted: it can be downloaded');

// a large publish is split, in order, with nothing lost
const entries = ['aaaa', 'bbbb', 'cccccccccccccccccccc', 'dddd'];
const inTurn = JSON.stringify([['aaaa', 'bbbb'], [entries[2]], ['dddd']]);
assert(JSON.stringify(inBatches(entries, 14)) === inTurn, 'batches');
assert(inBatches([]).length === 0, 'nothing to publish makes no request');

delete data.holderValueView;
assert(!('valueView' in holderSnapshot(data, 'ada', AS_OF)), 'off unless an administrator sets a range');
for (const bad of [null, {}, { min: 2, max: 2 }, { min: -1, max: 5 }, { min: '1', max: 5 }]) {
  assert(valueRange(bad) === null, 'not a range: ' + JSON.stringify(bad));
}
