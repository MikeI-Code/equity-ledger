// @ts-check
// One change at a time for each company. A save of the company's records and every change to its portal rows take
// this lock, so that neither can happen between the other's look and its write: a cancellation cannot slip in between
// the save check and the save, and two requests cannot both take the last units.
//
// Always taken in this order, and never twice by the same call: first the queue of this process, then, on Postgres,
// an advisory lock that every other server process on the database waits for. Nothing that holds it may wait for
// another service.

import { surviveLostConnection } from './pgPool.js';

/** How long to wait for another server process before giving up. */
const WAIT = '20s';
const LOCK_CONNECTIONS = 5;

/** @type {Map<string, Promise<unknown>>} the last change queued for each company */
const queued = new Map();
/** @type {WeakMap<object, any>} the pool that holds locks, for each pool of a store */
const lockPools = new WeakMap();

/**
 * @template T
 * @param {string} companyId
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function inTurn(companyId, fn) {
  const before = queued.get(companyId) || Promise.resolve();
  const run = before.then(fn, fn);
  const done = run.catch(() => {});
  queued.set(companyId, done);
  try {
    return await run;
  } finally {
    if (queued.get(companyId) === done) queued.delete(companyId);
  }
}

/**
 * Connections of their own: a waiter that held one of the store's would leave the holder of the lock none to work
 * with.
 * @param {any} pool a pg Pool
 */
function lockPoolFor(pool) {
  let locks = lockPools.get(pool);
  if (!locks) {
    const { password } = pool.options;
    locks = new pool.constructor({
      ...pool.options, ...(password ? { password } : {}), max: LOCK_CONNECTIONS, allowExitOnIdle: true,
    });
    surviveLostConnection(locks);
    lockPools.set(pool, locks);
  }
  return locks;
}

const busy = () => Object.assign(new Error('Another change to this company is being saved. Try again in a moment.'),
  { status: 503, code: 'busy' });

/**
 * @template T
 * @param {any} pool
 * @param {string} companyId
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function inDatabaseTurn(pool, companyId, fn) {
  const client = await lockPoolFor(pool).connect();
  // the pool listens only to its idle connections; this one is in use
  let lost = false;
  const onLost = () => { lost = true; };
  client.on('error', onLost);
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '${WAIT}'`);
    try {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['equity-ledger:' + companyId]);
    } catch (e) {
      throw /** @type {{ code?: string }} */ (e).code === '55P03' ? busy() : e;
    }
    return await fn();
  } finally {
    // the transaction holds only the lock, which ending it releases
    await client.query('ROLLBACK').catch(() => { lost = true; });
    client.off('error', onLost);
    client.release(lost);
  }
}

/**
 * Runs `fn` while no other change to the company is under way. Read what the change depends on inside `fn`.
 * @template T
 * @param {object | null | undefined} store the portal store or the account store: a Postgres one has a pool
 * @param {string | undefined} companyId nothing to lock without one
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withCompanyLock(store, companyId, fn) {
  if (!companyId) return fn();
  const { pool } = /** @type {{ pool?: any }} */ (store || {});
  return inTurn(companyId, () => (pool ? inDatabaseTurn(pool, companyId, fn) : fn()));
}
