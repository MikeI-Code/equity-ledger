// @ts-check
// node src/pgPool.test.js : a lost database connection fails the query that used it, not the whole server.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { surviveLostConnection } from '../api/_lib/pgPool.js';
import { withCompanyLock } from '../api/_lib/companyLock.js';

const told = console.error;
/** @type {string[]} */
const said = [];
console.error = (/** @type {unknown} */ line) => { said.push(String(line)); };
const lost = new Error('Connection terminated unexpectedly');

// without a listener an 'error' event throws, which is what stops Node
assert.throws(() => new EventEmitter().emit('error', lost));
surviveLostConnection(new EventEmitter()).emit('error', lost);
assert.match(said.join(), /connection was lost: Connection terminated/);

/** A connection that drops while it holds a company's lock. */
class Client extends EventEmitter {
  gone = false;

  async query(/** @type {string} */ sql) {
    if (this.gone && sql === 'ROLLBACK') throw lost;
  }

  /** @type {unknown[]} */
  released = [];

  release(/** @type {unknown} */ destroy) { this.released.push(destroy); }
}
const client = new Client();
class Pool extends EventEmitter {
  options = {};

  async connect() { return client; }
}
const store = { pool: new Pool() };
await withCompanyLock(store, 'acme', async () => 'fine');
assert.deepEqual(client.released, [false], 'a good connection goes back to the pool');
const answer = await withCompanyLock(store, 'acme', async () => {
  client.gone = true;
  client.emit('error', lost);
  return 'done';
});
assert.equal(answer, 'done');
assert.deepEqual(client.released, [false, true], 'a lost one is thrown away');
assert.equal(client.listenerCount('error'), 0, 'no listener is left behind');

console.error = told;
console.log('pass  database connections');
