// @ts-check
// Encrypts the two-step sign-in secrets that versions before 1.0.1 stored plain, for company accounts and holders.
//   npm run two-step-secrets              encrypt every one that is still plain, or was encrypted with an older key
//   npm run two-step-secrets -- --plain   store them plain again; only for going back to a version before 1.0.1,
//                                         which cannot read encrypted ones. Stop the server first.
// Needs DATABASE_URL and DATA_ENCRYPTION_KEY. Safe to run again. Prints counts only.
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { loadKeys } from '../api/_lib/accounts/datakey.js';
import { accountOwner, holderOwner, openSecret, sealSecret } from '../api/_lib/twoStepSecret.js';

const TABLES = [
  { table: 'app_users', key: 'id', owner: accountOwner },
  { table: 'portal_accounts', key: 'key', owner: holderOwner },
];
const FIELDS = ['totpSecret', 'pendingSecret'];

/**
 * @param {pg.Client} client
 * @param {object} keys from loadKeys
 * @param {{ plain?: boolean }} [options]
 * @returns {Promise<Record<string, number>>} accounts changed, by table
 */
export async function convertSecrets(client, keys, { plain = false } = {}) {
  /** @type {Record<string, number>} */
  const changed = {};
  for (const { table, key, owner } of TABLES) {
    changed[table] = 0;
    const { rows } = await client.query(`SELECT ${key} AS id FROM ${table}`);
    for (const { id } of rows) {
      await client.query('BEGIN');
      try {
        const found = await client.query(`SELECT data FROM ${table} WHERE ${key}=$1 FOR UPDATE`, [id]);
        const data = found.rows[0]?.data;
        /** @type {Record<string, string>} */
        const next = {};
        for (const field of FIELDS) {
          if (!data?.[field]) continue;
          const secret = openSecret(keys, owner(data), data[field]);
          next[field] = plain ? secret : sealSecret(keys, owner(data), secret);
        }
        if (Object.keys(next).length) {
          const update = `UPDATE ${table} SET data = data || $2::jsonb WHERE ${key}=$1`;
          await client.query(update, [id, JSON.stringify(next)]);
          changed[table] += 1;
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
  }
  return changed;
}

async function main() {
  const { DATABASE_URL, DATA_ENCRYPTION_KEY, PGSSLMODE } = process.env;
  if (!DATABASE_URL || !DATA_ENCRYPTION_KEY) throw new Error('Set DATABASE_URL and DATA_ENCRYPTION_KEY.');
  const plain = process.argv.includes('--plain');
  const ssl = PGSSLMODE === 'disable' ? false : undefined;
  const client = new pg.Client({ connectionString: DATABASE_URL, ssl });
  await client.connect();
  try {
    const n = await convertSecrets(client, loadKeys(process.env), { plain });
    const what = plain ? 'stored plain' : 'encrypted';
    console.log(`${what}: ${n.app_users} company accounts, ${n.portal_accounts} holders`);
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
