// @ts-check
// The rules for money in one place.
//
//  - Amounts are held to the cent and rounded half away from zero, so a payment and its reversal round alike.
//  - Rounding reads the number's decimal digits, not its binary value: 1.005 becomes 1.01 and 2.675 becomes
//    2.68, where Math.round(x * 100) / 100 gives 1.00 and 2.67.
//  - Shares times a price is worked out with whole-number (BigInt) arithmetic, so no half cent is lost.
//  - Splitting an amount gives parts that add up to the total.
//
// Use these where a figure is shown, stored or summed. Pricing models keep full precision and round their
// results only. A value that is not a finite number is returned as it is, so that a missing figure stays
// visible instead of turning into zero.

/** Cents have two places; per-share prices are stored with up to six (see priceAtRound in the round model). */
const CENT_PLACES = 2;
const PRICE_PLACES = 6;

/**
 * A decimal number held exactly: units / 10^places.
 * @typedef {{ units: bigint, places: number }} Exact
 */

/**
 * @param {string} text a number as JavaScript prints it, which may use an exponent
 * @returns {Exact}
 */
function parseDecimal(text) {
  const [mantissa, exponent = '0'] = text.split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const places = fraction.length - Number(exponent);
  const units = BigInt(whole + fraction);
  return places >= 0 ? { units, places } : { units: units * 10n ** BigInt(-places), places: 0 };
}

/**
 * Rounds half away from zero.
 * @param {Exact} value
 * @param {number} places
 * @returns {bigint} the value in units of 10^-places
 */
function unitsAt({ units, places: from }, places) {
  if (from <= places) return units * 10n ** BigInt(places - from);
  const step = 10n ** BigInt(from - places);
  const size = units < 0n ? -units : units;
  const rounded = (size + step / 2n) / step;
  return units < 0n ? -rounded : rounded;
}

/**
 * @param {bigint} units
 * @param {number} places
 * @returns {number}
 */
function toNumber(units, places) {
  return Number(`${units}e-${places}`);
}

/**
 * A computed number read to 15 significant digits, which drops the noise of binary arithmetic
 * (0.1 * 3 is 0.30000000000000004) without touching any digit a money figure can carry.
 * @param {number} value
 * @returns {Exact}
 */
const computed = (value) => parseDecimal(value.toPrecision(15));

/**
 * @param {number} value
 * @param {number} places
 * @returns {number} the value rounded half away from zero to that many decimal places
 */
export function roundTo(value, places) {
  if (!Number.isFinite(value)) return value;
  return toNumber(unitsAt(computed(value), places), places);
}

/**
 * @param {number} amount
 * @returns {number} the amount to the cent
 */
export function roundCents(amount) {
  return roundTo(amount, CENT_PLACES);
}

/**
 * @param {number} price a price per share
 * @param {number} [places] the precision the price is stored with
 * @returns {number}
 */
export function roundPrice(price, places = PRICE_PLACES) {
  return roundTo(price, places);
}

/**
 * Shares times a price per share, exact to the last digit of both, then rounded to the cent.
 * @param {number} quantity
 * @param {number} price
 * @returns {number}
 */
export function multiplyMoney(quantity, price) {
  if (!Number.isFinite(quantity) || !Number.isFinite(price)) return quantity * price;
  const a = parseDecimal(String(quantity));
  const b = parseDecimal(String(price));
  const product = { units: a.units * b.units, places: a.places + b.places };
  return toNumber(unitsAt(product, CENT_PLACES), CENT_PLACES);
}

/**
 * Adds amounts as they are recorded: each to the cent, then in whole cents, so the total always equals
 * the sum of the lines shown. A missing amount (null) counts as nothing and one typed as text is read as a
 * number; anything unreadable makes the total unreadable, never just that one amount.
 * @param {Iterable<number>} amounts
 * @returns {number}
 */
export function sumMoney(amounts) {
  let cents = 0n;
  for (const value of amounts) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return amount;
    cents += unitsAt(computed(amount), CENT_PLACES);
  }
  return toNumber(cents, CENT_PLACES);
}

/**
 * Splits a total in proportion to the weights. Every part is a whole number of cents, the parts add up to
 * the total rounded to the cent, and the cents left over go to the largest remainders (earlier parts first).
 * Weights that are all zero split the total evenly.
 * @param {number} total
 * @param {number[]} weights zero or more, none negative
 * @returns {number[]}
 */
export function allocate(total, weights) {
  if (!weights.length) return [];
  if (!Number.isFinite(total) || weights.some((weight) => !Number.isFinite(weight) || weight < 0)) {
    return weights.map(() => Number.NaN);
  }
  const cents = unitsAt(computed(total), CENT_PLACES);
  const size = cents < 0n ? -cents : cents;
  const exact = weights.map((weight) => computed(weight));
  const places = Math.max(...exact.map((weight) => weight.places));
  let scaled = exact.map((weight) => weight.units * 10n ** BigInt(places - weight.places));
  if (scaled.every((weight) => weight === 0n)) scaled = scaled.map(() => 1n);
  const whole = scaled.reduce((sum, weight) => sum + weight, 0n);
  const parts = scaled.map((weight, index) => ({
    index,
    cents: (size * weight) / whole,
    remainder: (size * weight) % whole,
  }));
  let left = size - parts.reduce((sum, part) => sum + part.cents, 0n);
  const byRemainder = [...parts].sort((a, b) => Number(b.remainder - a.remainder) || a.index - b.index);
  for (const part of byRemainder) {
    if (left === 0n) break;
    part.cents += 1n;
    left -= 1n;
  }
  return parts.map((part) => toNumber(cents < 0n ? -part.cents : part.cents, CENT_PLACES));
}
