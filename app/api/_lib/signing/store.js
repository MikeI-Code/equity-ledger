// Storage for signing envelopes and their encrypted files. Same shape three ways:
// MemorySigningStore (tests), JsonFileSigningStore (local dev), PgSigningStore (DATABASE_URL, migration 004_signing.sql).
//
// envelope row {envelopeId, companyId, docRef, title, status, signers[], createdBy, createdAt, updatedAt, completedAt, lastEventAt, files:[kinds]}
// file record  {envelopeId, kind, companyId, ciphertext, iv, tag, keyId (base64 strings), size, contentType, createdAt}
// mutate(id, fn) is the only write path for an existing row: fn(row|null) -> row | null (null = leave alone); the
// Pg store runs it inside a transaction holding the row lock, so concurrent webhooks cannot lose each other's changes.
import { connectPool } from '../pgPool.js';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const clone = (v) => v == null ? v : JSON.parse(JSON.stringify(v));
const ms = (d) => d == null ? null : new Date(d).getTime();
const ts = (n) => n == null ? null : new Date(n);

export class MemorySigningStore {
  constructor() { this.d = { envelopes: {}, files: {} }; }
  _changed() {}
  _view(r) { return r && { ...clone(r), files: Object.keys(this.d.files).filter(k => k.startsWith(r.envelopeId + '|')).map(k => k.split('|')[1]).sort() }; }
  async getEnvelope(id) { return this._view(this.d.envelopes[id]); }
  // insert unless it exists -> true when inserted
  async insertEnvelope(row) { if (this.d.envelopes[row.envelopeId]) return false; const r = clone(row); delete r.files; this.d.envelopes[row.envelopeId] = r; this._changed(); return true; }
  async mutate(id, fn) {
    const cur = this.d.envelopes[id] ? this._view(this.d.envelopes[id]) : null;
    const next = fn(cur);
    if (!next) return this._view(this.d.envelopes[id]);
    const r = clone(next); delete r.files; this.d.envelopes[id] = r; this._changed();
    return this._view(r);
  }
  async listEnvelopes(companyId, { docRef, since, limit = 200 } = {}) {
    let rows = Object.values(this.d.envelopes).filter(r => r.companyId === companyId);
    if (docRef != null) rows = rows.filter(r => r.docRef === docRef);
    if (since != null) rows = rows.filter(r => r.updatedAt > since);
    rows.sort((a, b) => b.updatedAt - a.updatedAt || (a.envelopeId < b.envelopeId ? -1 : 1));
    return rows.slice(0, limit).map(r => this._view(r));
  }
  async putFile(rec) { this.d.files[rec.envelopeId + '|' + rec.kind] = clone(rec); this._changed(); }
  async getFile(envelopeId, kind) { return clone(this.d.files[envelopeId + '|' + kind] || null); }
}

export class JsonFileSigningStore extends MemorySigningStore {
  constructor(file) {
    super(); this.file = file;
    try { this.d = { envelopes: {}, files: {}, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* new file */ }
  }
  _changed() { mkdirSync(dirname(this.file), { recursive: true }); const tmp = this.file + '.tmp'; writeFileSync(tmp, JSON.stringify(this.d), { mode: 0o600 }); renameSync(tmp, this.file); }
}

const row = (r) => r && {
  envelopeId: r.envelope_id, companyId: r.company_id, docRef: r.doc_ref, title: r.title, status: r.status, signers: r.signers || [],
  createdBy: r.created_by, createdAt: ms(r.created_at), updatedAt: ms(r.updated_at), completedAt: ms(r.completed_at), lastEventAt: ms(r.last_event_at), files: r.files || [],
};
const COLS = `e.envelope_id, e.company_id, e.doc_ref, e.title, e.status, e.signers, e.created_by, e.created_at, e.updated_at, e.completed_at, e.last_event_at,
  ARRAY(SELECT kind FROM sign_files f WHERE f.envelope_id = e.envelope_id ORDER BY kind) AS files`;
const params = (r) => [r.envelopeId, r.companyId, r.docRef ?? null, r.title ?? null, r.status, JSON.stringify(r.signers || []), r.createdBy ?? null, ts(r.createdAt), ts(r.updatedAt), ts(r.completedAt), ts(r.lastEventAt)];
const INSERT = `INSERT INTO sign_envelopes (envelope_id, company_id, doc_ref, title, status, signers, created_by, created_at, updated_at, completed_at, last_event_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (envelope_id) DO NOTHING`;
// Postgres refuses a value the statement never uses, so this one has its own list. created_at never changes.
const UPDATE = `UPDATE sign_envelopes SET doc_ref=$3, title=$4, status=$5, signers=$6, created_by=$7, updated_at=$8, completed_at=$9, last_event_at=$10
  WHERE envelope_id=$1 AND company_id=$2`;
const updateParams = (r) => { const p = params(r); p.splice(7, 1); return p; };

export class PgSigningStore {
  constructor(pool) { this.pool = pool; }
  static async connect(url, env = process.env) {
    return new PgSigningStore(await connectPool(url, env, 4));
  }
  q(sql, args) { return this.pool.query(sql, args); }
  async getEnvelope(id) { return row((await this.q(`SELECT ${COLS} FROM sign_envelopes e WHERE e.envelope_id=$1`, [id])).rows[0]); }
  async insertEnvelope(r) {
    return (await this.q(INSERT, params(r))).rowCount === 1;
  }
  async mutate(id, fn) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const read = async () => row((await c.query(`SELECT ${COLS} FROM sign_envelopes e WHERE e.envelope_id=$1 FOR UPDATE OF e`, [id])).rows[0]);
      let cur = await read(), next = fn(cur);
      // No row to lock yet: if another request adds it first, start again from that one.
      if (next && !cur && !(await c.query(INSERT, params(next))).rowCount) { cur = await read(); next = fn(cur); }
      if (next && cur) await c.query(UPDATE, updateParams(next));
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    return this.getEnvelope(id);
  }
  async listEnvelopes(companyId, { docRef, since, limit = 200 } = {}) {
    const args = [companyId]; let w = 'e.company_id=$1';
    if (docRef != null) { args.push(docRef); w += ` AND e.doc_ref=$${args.length}`; }
    if (since != null) { args.push(ts(since)); w += ` AND e.updated_at > $${args.length}`; }
    args.push(Math.min(Math.max(+limit || 200, 1), 500));
    return (await this.q(`SELECT ${COLS} FROM sign_envelopes e WHERE ${w} ORDER BY e.updated_at DESC, e.envelope_id LIMIT $${args.length}`, args)).rows.map(row);
  }
  async putFile(f) {
    await this.q(`INSERT INTO sign_files (envelope_id, kind, company_id, ciphertext, iv, tag, key_id, size, content_type, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT (envelope_id, kind) DO UPDATE SET company_id=EXCLUDED.company_id, ciphertext=EXCLUDED.ciphertext, iv=EXCLUDED.iv, tag=EXCLUDED.tag, key_id=EXCLUDED.key_id, size=EXCLUDED.size, content_type=EXCLUDED.content_type`,
      [f.envelopeId, f.kind, f.companyId, Buffer.from(f.ciphertext, 'base64'), Buffer.from(f.iv, 'base64'), Buffer.from(f.tag, 'base64'), f.keyId, f.size, f.contentType || 'application/pdf', ts(f.createdAt || Date.now())]);
  }
  async getFile(envelopeId, kind) {
    const x = (await this.q('SELECT * FROM sign_files WHERE envelope_id=$1 AND kind=$2', [envelopeId, kind])).rows[0];
    return x && { envelopeId, kind, companyId: x.company_id, ciphertext: x.ciphertext.toString('base64'), iv: x.iv.toString('base64'), tag: x.tag.toString('base64'), keyId: x.key_id, size: x.size, contentType: x.content_type, createdAt: ms(x.created_at) };
  }
}

// Server mode for signing = the same accounts backend exists: an injected store, DATABASE_URL, or an
// ACCOUNT_DATA_FILE (local dev). SIGNING_AUTH=on forces it (JSON-file dev store), SIGNING_AUTH=off forces the old
// Origin-only behaviour. With none of these (browser-only app, or production with no database) nothing changes.
export function signingServerMode(env = process.env, injected = false) {
  const f = String(env.SIGNING_AUTH || '').toLowerCase();
  if (f === 'off') return false;
  return !!(injected || f === 'on' || env.DATABASE_URL || env.ACCOUNT_DATA_FILE);
}

let cached;
export async function createSigningStore(env = process.env) {
  if (cached) return cached;
  if (env.DATABASE_URL) return (cached = await PgSigningStore.connect(env.DATABASE_URL, env));
  if ((env.VERCEL || env.NODE_ENV === 'production') && env.PORTAL_ALLOW_FILE_STORE !== '1')
    throw Object.assign(new Error('Set DATABASE_URL for signing storage.'), { status: 503, code: 'not_configured' });
  return (cached = new JsonFileSigningStore(env.SIGNING_DATA_FILE || fileURLToPath(new URL('../../../server/.signing-data.json', import.meta.url))));
}
export const _resetSigningStoreCache = () => { cached = undefined; };
