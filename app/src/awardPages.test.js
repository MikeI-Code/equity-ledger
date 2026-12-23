// @ts-check
// node src/awardPages.test.js : net and early exercise, cash-out and performance results from an award's page.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin, grantOf } from './testAdmin.js';
import { deriveState } from './model.js';

const before = adminCompany();
before.ledger.push(grantOf('g2', 'ada', 100, {
  allowEarlyExercise: true, conditions: undefined,
}), grantOf('g3', 'ada', 100, { conditions: [{ id: 'c1', name: 'Launch', kind: 'event', units: 40 }] }));
const { app, show, html, ledger, reset, accepted } = await bootAdmin(structuredClone(before));
const count = before.ledger.length;
const state = () => deriveState(app.data());
const exercise = { shares: '40', date: '2026-12-01', method: 'cash', fmv: '' };

// ---------- cash exercise, as before ----------
const page = show('grant/g1');
assert.match(page, /data-form="exercise" data-id="g1"/);
assert.match(page, /data-form="cash-out"/);
assert.doesNotMatch(page, /name="early"/);
await app.submit({ form: 'exercise', id: 'g1' }, { ...exercise, shares: '100000' });
assert.equal(ledger().length, count);
assert.match(html(), /can be exercised on 2026-12-01/);
assert.match(html(), /value="100000"/, 'what was typed is kept');
await app.submit({ form: 'exercise', id: 'g1' }, exercise);
assert.equal(ledger().length, count + 1);
assert.deepEqual([ledger()[count].type, ledger()[count].shares, ledger()[count].method], ['exercise', 40, undefined]);
accepted(before);

// ---------- net exercise ----------
reset(structuredClone(before));
show('grant/g1');
const net = { ...exercise, method: 'net', withheldToPool: 'on' };
await app.submit({ form: 'exercise', id: 'g1' }, { ...net, fmv: '0.5' });
assert.match(html(), /above the exercise price/);
await app.submit({ form: 'exercise', id: 'g1' }, net);
assert.equal(ledger().length, count, 'a net exercise is shown first');
assert.match(html(), /<b>10<\/b> shares are withheld/);
await app.submit({ form: 'exercise', id: 'g1' }, net);
const made = ledger()[count];
assert.deepEqual([made.method, made.fmv, made.withheldShares, made.withheldToPool], ['net', 4, 10, true]);
accepted(before);

// ---------- early exercise ----------
reset(structuredClone(before));
assert.match(show('grant/g2'), /name="early"/);
const early = { ...exercise, shares: '100', early: 'on' };
await app.submit({ form: 'exercise', id: 'g2' }, early);
assert.match(html(), /83\(b\)/);
await app.submit({ form: 'exercise', id: 'g2' }, early);
assert.deepEqual([ledger()[count].early, ledger()[count].shares], [true, 100]);
assert.ok(state().certs.find((c) => c.earlyFrom === 'g2')?.restricted);
accepted(before);

// ---------- cash-out ----------
reset(structuredClone(before));
show('grant/g1');
const payout = { units: '1000', pricePerUnit: '2.5', date: '2026-12-01' };
await app.submit({ form: 'cash-out', id: 'g1' }, payout);
assert.equal(ledger().length, count);
assert.match(html(), /role="alert" data-formerr>[^<]+</);
await app.submit({ form: 'cash-out', id: 'g1' }, { ...payout, units: '10' });
assert.match(html(), /\$25\.00/);
await app.submit({ form: 'cash-out', id: 'g1' }, { ...payout, units: '10' });
assert.deepEqual(
  [ledger()[count].type, ledger()[count].units, ledger()[count].pricePerUnit, ledger()[count].amount],
  ['cash_out', 10, 2.5, 25],
);
accepted(before);

// ---------- performance ----------
reset(structuredClone(before));
assert.match(show('grant/g3'), /Launch/);
const outcome = { conditionId: 'c1', pct: '50', date: '2026-12-01' };
await app.submit({ form: 'performance', id: 'g3' }, { ...outcome, pct: '' });
assert.match(html(), /0 if it was not met/);
await app.submit({ form: 'performance', id: 'g3' }, outcome);
assert.match(html(), /<b>20<\/b> units vest and <b>20<\/b> are cancelled/);
await app.submit({ form: 'performance', id: 'g3' }, outcome);
assert.deepEqual(
  [ledger()[count].type, ledger()[count].grantId, ledger()[count].conditionId, ledger()[count].pct],
  ['performance', 'g3', 'c1', 50],
);
assert.match(html(), /20 units earned/);
accepted(before);

console.log('pass  award screens');
process.exit(0);
