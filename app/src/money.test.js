// @ts-check
// The money rules: the classic half cents, negatives, exact multiplication and splits that add up, then the
// same properties over many generated values (a fixed seed, so a failure can be repeated).
import assert from 'node:assert/strict';
import { allocate, multiplyMoney, roundCents, roundPrice, roundTo, sumMoney } from './money.js';

assert.equal(roundCents(1.005), 1.01);
assert.equal(roundCents(2.675), 2.68);
assert.equal(roundCents(-1.005), -1.01);
assert.equal(roundCents(-2.675), -2.68);
assert.equal(roundCents(0.004999), 0);
assert.equal(roundCents(0.005), 0.01);
assert.equal(roundCents(0.1 * 3), 0.3);
assert.equal(roundCents(1e-7), 0);
assert.equal(roundCents(1234567.895), 1234567.9);
assert.equal(roundCents(123456789012.345), 123456789012.35);
assert.ok(Object.is(roundCents(-0.001), 0), 'no negative zero');
assert.ok(Number.isNaN(roundCents(Number.NaN)));
assert.equal(roundCents(Infinity), Infinity);
assert.equal(roundTo(2.5, 0), 3);
assert.equal(roundTo(-2.5, 0), -3);
assert.equal(roundPrice(1.23456749), 1.234567);
assert.equal(roundPrice(0.0000125), 0.000013);
assert.equal(roundPrice(1.00005, 4), 1.0001);

assert.equal(multiplyMoney(201, 0.005), 1.01);
assert.equal(multiplyMoney(1005, 0.335), 336.68);
assert.equal(multiplyMoney(107, 0.075), 8.03);
assert.equal(multiplyMoney(3, 0.1), 0.3);
assert.equal(multiplyMoney(4500001, 0.00001), 45);
assert.equal(multiplyMoney(20000000, 0.000000125), 2.5);
assert.equal(multiplyMoney(1000000000, 1.234567), 1234567000);
assert.equal(multiplyMoney(3, 1e-7), 0);
assert.equal(multiplyMoney(2.5, 0.01), 0.03);
assert.equal(multiplyMoney(-3, 0.335), -1.01);
assert.ok(Number.isNaN(multiplyMoney(3, Number.NaN)));

assert.equal(sumMoney([0.1, 0.2]), 0.3);
assert.equal(sumMoney([1.005, 1.005]), 2.02);
assert.equal(sumMoney([]), 0);
assert.equal(sumMoney([-1.005, 1.005]), 0);
assert.ok(Number.isNaN(sumMoney([1, Number.NaN])));

assert.deepEqual(allocate(100, [1, 1, 1]), [33.34, 33.33, 33.33]);
assert.deepEqual(allocate(-100, [1, 1, 1]), [-33.34, -33.33, -33.33]);
assert.deepEqual(allocate(0.05, [3, 7]), [0.02, 0.03]);
assert.deepEqual(allocate(10, [0, 0]), [5, 5]);
assert.deepEqual(allocate(10, [0, 1]), [0, 10]);
assert.deepEqual(allocate(10, []), []);
assert.ok(allocate(10, [1, -1]).every(Number.isNaN));

let seed = 12345;
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
/** A whole number from zero up to, not including, the limit. */
const whole = (/** @type {number} */ limit) => Math.floor(random() * limit);

for (let run = 0; run < 3000; run += 1) {
  const quantity = whole(10000000);
  const micros = whole(100000000); // a price of up to 100 with six decimals
  const exact = Number((BigInt(quantity) * BigInt(micros) + 5000n) / 10000n) / 100;
  assert.equal(multiplyMoney(quantity, micros / 1e6), exact, `${quantity} x ${micros / 1e6}`);

  const thousandths = whole(1000000000) - 500000000;
  const halfUp = (Math.sign(thousandths) * Math.floor((Math.abs(thousandths) + 5) / 10)) / 100;
  assert.equal(roundCents(thousandths / 1000), halfUp || 0, String(thousandths / 1000));
  assert.equal(roundCents(-thousandths / 1000), -halfUp || 0);
  assert.equal(roundCents(roundCents(thousandths / 1000)), roundCents(thousandths / 1000));

  const total = (whole(2000000001) - 1000000000) / 100;
  const weights = Array.from({ length: 1 + whole(12) }, () => whole(1000000) / 100);
  const parts = allocate(total, weights);
  assert.equal(sumMoney(parts), total, `${total} over ${weights}`);
  const weight = weights.reduce((sum, value) => sum + value, 0) || weights.length;
  parts.forEach((part, index) => {
    const share = (total * (weights.every((value) => value === 0) ? 1 : weights[index])) / weight;
    assert.ok(Math.abs(part - share) < 0.0100001, `part ${part} of ${share}`);
  });
}
console.log('money: ok');
