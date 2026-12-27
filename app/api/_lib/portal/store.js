// Pluggable storage for the portal. One tiny async interface over six tables:
//   get(table, key) -> value|null     put(table, key, value, {holderId, expiresAt})
//   del(table, key)                   list(table, {holderId}) -> [{key, value}]
//   change(table, key, fn)            changes a row in one step
// Tables: snapshots, invites, accounts, sessions, requests, elections (tender offers). Values may carry companyId (migration 003 column). Implementations: MemoryStore (tests),
// JsonFileStore (dev: one JSON file), PgStore (production: DATABASE_URL, see server/migrations).
import { connectPool } from '../pgPool.js';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TABLES = ['snapshots', 'invites', 'accounts', 'sessions', 'requests', 'elections'];
const check = (t) => { if (!TABLES.includes(t)) throw new Error('Unknown table ' + t); return t; };
const clone = (v) => JSON.parse(JSON.stringify(v));

export class MemoryStore {
  constructor() { this.t = Object.fromEntries(TABLES.map(x => [x, {}])); }
  async get(t, key) { const r = this.t[check(t)][key]; return r ? clone(r.value) : null; }
  async put(t, key, value, { holderId = '', expiresAt = null } = {}) { this.t[check(t)][key] = { value: clone(value), holderId: String(holderId || value?.holderId || ''), expiresAt }; this._changed(); }
  async del(t, key) { delete this.t[check(t)][key]; this._changed(); }
  // -> true when the row was written; false when there was one already. Nothing can come between the look and the write.
  async putIfAbsent(t, key, value, options = {}) {
    if (this.t[check(t)][key]) return false;
    await this.put(t, key, value, options);
    return true;
  }
  // Writes over a row only if it is still the one that was read (same status, createdAt and rev). -> true when written.
  async replaceIf(t, key, was, value, options = {}) {
    const now = this.t[check(t)][key]?.value;
    if (!now || now.status !== was.status || now.createdAt !== was.createdAt || now.rev !== was.rev) return false;
    await this.put(t, key, value, options);
    return true;
  }
  // fn changes the row as it is now, with nothing able to come in between, and must not wait for anything. When fn
  // answers false nothing is written, and a row that is gone is never written again. -> the value written, or null
  async change(t, key, fn) {
    const r = this.t[check(t)][key];
    if (!r) return null;
    const value = clone(r.value);
    if (fn(value) === false) return null;
    this.t[t][key] = { ...r, value: clone(value) }; this._changed();
    return value;
  }
  async list(t, { holderId } = {}) { return Object.entries(this.t[check(t)]).filter(([, r]) => holderId == null || r.holderId === String(holderId)).map(([key, r]) => ({ key, value: clone(r.value) })); }
  async sweep(now = Date.now()) { for (const t of TABLES) for (const [k, r] of Object.entries(this.t[t])) if (r.expiresAt && r.expiresAt < now) delete this.t[t][k]; this._changed(); }
  _changed() {}
}

// One JSON file, mode 0600. Not safe for several server processes at once; use Postgres in production.
export class JsonFileStore extends MemoryStore {
  constructor(file) {
    super(); this.file = file;
    try { this.t = { ...this.t, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* new file */ }
  }
  _changed() { mkdirSync(dirname(this.file), { recursive: true }); const tmp = this.file + '.tmp'; writeFileSync(tmp, JSON.stringify(this.t), { mode: 0o600 }); renameSync(tmp, this.file); }
}

export class PgStore {
  constructor(pool) { this.pool = pool; }
  static async connect(url, env = process.env) {
    return new PgStore(await connectPool(url, env, 5));
  }
  async get(t, key) { const r = await this.pool.query(`SELECT data FROM portal_${check(t)} WHERE key=$1`, [key]); return r.rows[0]?.data ?? null; }
  async put(t, key, value, { holderId = '', expiresAt = null } = {}) {
    await this.pool.query(`INSERT INTO portal_${check(t)} (key, holder_id, data, expires_at, company_id) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (key) DO UPDATE SET holder_id=EXCLUDED.holder_id, data=EXCLUDED.data, expires_at=EXCLUDED.expires_at, company_id=EXCLUDED.company_id, updated_at=now()`,
      [key, String(holderId || value?.holderId || ''), JSON.stringify(value), expiresAt ? new Date(expiresAt) : null, value?.companyId || null]);
  }
  async putIfAbsent(t, key, value, { holderId = '' } = {}) {
    const r = await this.pool.query(`INSERT INTO portal_${check(t)} (key, holder_id, data, company_id)
      VALUES ($1,$2,$3,$4) ON CONFLICT (key) DO NOTHING`,
    [key, String(holderId || value?.holderId || ''), JSON.stringify(value), value?.companyId || null]);
    return r.rowCount === 1;
  }
  async replaceIf(t, key, was, value, { holderId = '' } = {}) {
    const r = await this.pool.query(`UPDATE portal_${check(t)} SET holder_id=$2, data=$3, company_id=$4, updated_at=now()
      WHERE key=$1 AND data->>'status'=$5 AND data->>'createdAt'=$6 AND data->>'rev' IS NOT DISTINCT FROM $7`,
    [key, String(holderId || value?.holderId || ''), JSON.stringify(value), value?.companyId || null,
      String(was.status), String(was.createdAt), was.rev === undefined ? null : String(was.rev)]);
    return r.rowCount === 1;
  }
  async change(t, key, fn) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const value = (await c.query(`SELECT data FROM portal_${check(t)} WHERE key=$1 FOR UPDATE`, [key])).rows[0]?.data;
      const written = value && fn(value) !== false;
      if (written) await c.query(`UPDATE portal_${t} SET data=$2, updated_at=now() WHERE key=$1`, [key, JSON.stringify(value)]);
      await c.query('COMMIT');
      return written ? value : null;
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
  async del(t, key) { await this.pool.query(`DELETE FROM portal_${check(t)} WHERE key=$1`, [key]); }
  async list(t, { holderId } = {}) {
    const r = holderId == null ? await this.pool.query(`SELECT key, data FROM portal_${check(t)}`) : await this.pool.query(`SELECT key, data FROM portal_${check(t)} WHERE holder_id=$1`, [String(holderId)]);
    return r.rows.map(x => ({ key: x.key, value: x.data }));
  }
  async sweep(now = Date.now()) { for (const t of ['invites', 'sessions']) await this.pool.query(`DELETE FROM portal_${t} WHERE expires_at < $1`, [new Date(now)]); }
}

let cached;
export async function createStore(env = process.env) {
  if (cached) return cached;
  if (env.DATABASE_URL) return (cached = await PgStore.connect(env.DATABASE_URL, env));
  if ((env.VERCEL || env.NODE_ENV === 'production') && env.PORTAL_ALLOW_FILE_STORE !== '1')
    throw Object.assign(new Error('Set DATABASE_URL for the portal (the JSON file store is for local development only).'), { status: 503, code: 'not_configured' });
  return (cached = new JsonFileStore(env.PORTAL_DATA_FILE || fileURLToPath(new URL('../../../server/.portal-data.json', import.meta.url))));
}
export const _resetStoreCache = () => { cached = undefined; };
