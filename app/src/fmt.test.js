import assert from 'node:assert/strict';
import { sharePrice } from './fmt.js';
assert.equal(sharePrice(0.00001), '$0.00001');
assert.equal(sharePrice(0.0001), '$0.0001');
assert.equal(sharePrice(0.000123), '$0.00012');
assert.equal(sharePrice(1.5), '$1.50');
assert.equal(sharePrice(1.23456), '$1.2346');
assert.equal(sharePrice(0), '$0.00');
console.log('fmt tests passed');
