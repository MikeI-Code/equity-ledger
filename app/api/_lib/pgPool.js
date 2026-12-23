// @ts-check
// Postgres connections for the stores. pg reports a lost connection as an 'error' event, and Node stops the whole
// server when nobody listens for one, so every pool and every held connection gets a listener.

/** @param {unknown} e */
const report = (e) => {
  console.error(`Equity Ledger: a database connection was lost: ${/** @type {Error} */ (e).message}`);
};

/**
 * Keeps a lost connection from stopping the server. The query that was using it still fails and is reported to its
 * caller; the pool opens a new connection for the next one.
 * @template {{ on: (event: 'error', listener: (e: unknown) => void) => unknown }} T
 * @param {T} source a pg Pool or Client
 * @returns {T}
 */
export function surviveLostConnection(source) {
  source.on('error', report);
  return source;
}

/**
 * @param {string} url
 * @param {Record<string, string | undefined>} env
 * @param {number} max how many connections at most
 */
export async function connectPool(url, env, max) {
  const pg = (await import('pg')).default;
  return surviveLostConnection(new pg.Pool({
    connectionString: url, max, ssl: env.PGSSLMODE === 'disable' ? false : undefined,
  }));
}
