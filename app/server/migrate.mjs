// Apply the SQL files in server/migrations to DATABASE_URL (idempotent: every statement is IF NOT EXISTS),
// then give pre-account holder-portal rows a company: PORTAL_DEFAULT_COMPANY_ID, else the oldest company.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL.'); process.exit(1); }
const dir = fileURLToPath(new URL('./migrations/', import.meta.url));
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSLMODE === 'disable' ? false : undefined });
await client.connect();
for (const f of readdirSync(dir).filter(x => x.endsWith('.sql')).sort()) { await client.query(readFileSync(dir + f, 'utf8')); console.log('applied', f); }
const def = process.env.PORTAL_DEFAULT_COMPANY_ID || (await client.query('SELECT id FROM companies ORDER BY created_at LIMIT 1')).rows[0]?.id;
if (def) {
  let n = 0;
  for (const t of ['snapshots', 'invites', 'accounts', 'sessions', 'requests']) n += (await client.query(`UPDATE portal_${t} SET company_id=$1, data = data || jsonb_build_object('companyId', $1::text) WHERE company_id IS NULL`, [def])).rowCount;
  if (n) console.log(`assigned ${n} holder-portal rows to company ${def}`);
}
await client.end();
