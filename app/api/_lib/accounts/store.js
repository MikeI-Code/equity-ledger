// Storage for server-side accounts and companies. One async interface, three implementations:
// MemoryAccountStore (tests), JsonFileAccountStore (dev: one JSON file, mode 0600), PgAccountStore
// (production: DATABASE_URL, schema in server/migrations/002_accounts.sql).
//
// Records (secrets are never stored in clear: session/ticket/invite keys are SHA-256 hashes, passwords scrypt,
// company data AES-256-GCM ciphertext; see datakey.js):
//   user       {id, email, name, passwordHash, totpSecret, pendingSecret, recovery[], lastCode, failed, lockedUntil, createdAt, lastLogin}
//   session    {key, publicId, userId, createdAt, lastSeenAt, expiresAt, ua, ip}
//   ticket     {key, userId, kind, expiresAt}                   (second sign-in step)
//   company    {id, name, createdAt, createdBy}
//   membership {userId, companyId, role: owner|admin|viewer|custom, roleId (custom only), createdAt}
//   role       {id, companyId, createdAt, updatedAt, ciphertext, iv, tag, keyId}   (a custom role's definition)
//   data       {companyId, version, ciphertext, iv, tag, keyId, updatedAt, updatedBy}  (+ last 20 in versions)
//   invite     {key, id, companyId, email, role, invitedBy, createdAt, expiresAt, usedAt, usedBy}
//   audit      {companyId, userId, action, detail, at}           (never contains company data)
import { connectPool } from '../pgPool.js';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KEEP_VERSIONS = 20;
const clone = (v) => v == null ? v : JSON.parse(JSON.stringify(v));
const mkey = (userId, companyId) => userId + '|' + companyId;
export class ConflictError extends Error { constructor(m) { super(m); this.conflict = true; } }
export class SignedDuplicateError extends Error { constructor(existingId) { super('This signed envelope is already imported.'); this.duplicate = true; this.existingId = existingId; } }

export class MemoryAccountStore {
  constructor() { this.d = { users: {}, sessions: {}, tickets: {}, companies: {}, memberships: {}, data: {}, versions: {}, invites: {}, audit: [], mcpTokens: {}, pending: {}, documents: {}, roles: {} }; }
  _changed() {}
  // users
  async getUser(id) { return clone(this.d.users[id] || null); }
  async getUserByEmail(email) { return clone(Object.values(this.d.users).find(u => u.email === email) || null); }
  // single sign-on: the account already linked to a provider's id (sso.js)
  async getUserBySso(issuer, sub) { return clone(Object.values(this.d.users).find(u => u.sso?.issuer === issuer && u.sso?.sub === sub) || null); }
  async insertUser(u) { if (Object.values(this.d.users).some(x => x.email === u.email)) throw new ConflictError('email exists'); this.d.users[u.id] = clone(u); this._changed(); }
  // The one way to change an account: fn changes the record as it is now, with nothing able to come in between, and
  // must not wait for anything. When fn answers false nothing is written. -> the record written, or null
  async changeUser(id, fn) {
    const u = clone(this.d.users[id] || null);
    if (!u || fn(u) === false) return null;
    this.d.users[id] = clone(u); this._changed();
    return u;
  }
  async countUsers() { return Object.keys(this.d.users).length; }
  // sessions and tickets
  async putSession(s) { this.d.sessions[s.key] = clone(s); this._changed(); }
  async getSession(key) { return clone(this.d.sessions[key] || null); }
  // only a session that is still there: one that was ended stays ended
  async touchSession(key, at) { const s = this.d.sessions[key]; if (s) { s.lastSeenAt = at; this._changed(); } }
  async deleteSession(key) { delete this.d.sessions[key]; this._changed(); }
  async listSessions(userId) { return Object.values(this.d.sessions).filter(s => s.userId === userId).map(clone); }
  async deleteSessions(userId, { exceptKey } = {}) { for (const [k, s] of Object.entries(this.d.sessions)) if (s.userId === userId && k !== exceptKey) delete this.d.sessions[k]; this._changed(); }
  async putTicket(t) { this.d.tickets[t.key] = clone(t); this._changed(); }
  async getTicket(key) { return clone(this.d.tickets[key] || null); }
  async deleteTicket(key) { delete this.d.tickets[key]; this._changed(); }
  // companies and memberships
  async insertCompany(c, m, dataRec) {
    this.d.companies[c.id] = clone(c); this.d.memberships[mkey(m.userId, c.id)] = clone(m);
    this.d.data[c.id] = clone(dataRec); this.d.versions[c.id] = []; this._changed();
  }
  async getCompany(id) { return clone(this.d.companies[id] || null); }
  async updateCompany(c) { if (this.d.companies[c.id]) { this.d.companies[c.id] = clone(c); this._changed(); } }
  async deleteCompany(id) {
    delete this.d.companies[id]; delete this.d.data[id]; delete this.d.versions[id];
    for (const [k, m] of Object.entries(this.d.memberships)) if (m.companyId === id) delete this.d.memberships[k];
    for (const [k, i] of Object.entries(this.d.invites)) if (i.companyId === id) delete this.d.invites[k];
    for (const [k, t] of Object.entries(this.d.mcpTokens)) if (t.companyId === id) delete this.d.mcpTokens[k];
    for (const [k, p] of Object.entries(this.d.pending)) if (p.companyId === id) delete this.d.pending[k];
    for (const [k, d] of Object.entries(this.d.documents || {})) if (d.companyId === id) delete this.d.documents[k];
    for (const [k, f] of Object.entries(this.d.wordFiles || {})) if (f.companyId === id) delete this.d.wordFiles[k];
    for (const [k, s] of Object.entries(this.d.packageShares || {})) if (s.companyId === id) delete this.d.packageShares[k];
    for (const [k, s] of Object.entries(this.d.signedImports || {})) if (s.companyId === id) delete this.d.signedImports[k];
    this.d.packageAccess = (this.d.packageAccess || []).filter(a => a.companyId !== id);
    for (const [k, r] of Object.entries(this.d.roles)) if (r.companyId === id) delete this.d.roles[k];
    for (const t of [this.d.holderSettings, this.d.beneficiaries]) {
      for (const [k, r] of Object.entries(t || {})) if (r.companyId === id) delete t[k];
    }
    delete this.d.notices?.[id]; // notices/store.js
    this._changed();
  }
  async firstCompanyId() { return Object.values(this.d.companies).sort((a, b) => a.createdAt - b.createdAt)[0]?.id || null; }
  async getMembership(userId, companyId) { return clone(this.d.memberships[mkey(userId, companyId)] || null); }
  async listUserCompanies(userId) {
    return Object.values(this.d.memberships).filter(m => m.userId === userId && this.d.companies[m.companyId])
      .map(m => ({ ...clone(this.d.companies[m.companyId]), role: m.role })).sort((a, b) => a.createdAt - b.createdAt);
  }
  async listMembers(companyId) {
    return Object.values(this.d.memberships).filter(m => m.companyId === companyId)
      .map(m => { const u = this.d.users[m.userId]; return { userId: m.userId, email: u?.email || '', name: u?.name || '', role: m.role, createdAt: m.createdAt, ...(m.roleId ? { roleId: m.roleId } : {}) }; });
  }
  async putMembership(m) { this.d.memberships[mkey(m.userId, m.companyId)] = clone(m); this._changed(); }
  async deleteMembership(userId, companyId) { delete this.d.memberships[mkey(userId, companyId)]; this._changed(); }
  // custom role definitions, one encrypted body each (schema in server/migrations/017_custom_roles.sql)
  async putRole(r) { this.d.roles[r.companyId + '|' + r.id] = clone(r); this._changed(); }
  async getRole(companyId, id) { return clone(this.d.roles[companyId + '|' + id] || null); }
  async listRoles(companyId) { return Object.values(this.d.roles).filter(r => r.companyId === companyId).sort((a, b) => a.createdAt - b.createdAt).map(clone); }
  async deleteRole(companyId, id) { delete this.d.roles[companyId + '|' + id]; this._changed(); }
  // data (compare-and-set on version) and versions
  async getData(companyId) { return clone(this.d.data[companyId] || null); }
  async casData(companyId, expectedVersion, rec) {
    const cur = this.d.data[companyId];
    if (!cur || cur.version !== expectedVersion) return false;
    this.d.data[companyId] = clone(rec);
    const v = (this.d.versions[companyId] ||= []);
    v.push(clone(rec));
    while (v.length > KEEP_VERSIONS) v.shift();
    this._changed();
    return true;
  }
  async listVersions(companyId) { return (this.d.versions[companyId] || []).map(({ version, updatedAt, updatedBy }) => ({ version, updatedAt, updatedBy })).reverse(); }
  async getVersion(companyId, version) { return clone((this.d.versions[companyId] || []).find(v => v.version === version) || null); }
  // invites
  async putInvite(i) { this.d.invites[i.key] = clone(i); this._changed(); }
  async getInvite(key) { return clone(this.d.invites[key] || null); }
  async listInvites(companyId) { return Object.values(this.d.invites).filter(i => i.companyId === companyId).map(clone); }
  async deleteInviteById(companyId, id) { for (const [k, i] of Object.entries(this.d.invites)) if (i.companyId === companyId && i.id === id) delete this.d.invites[k]; this._changed(); }
  // MCP tokens (key = sha256 of the token) and pending imports (metadata + encrypted payload)
  async putMcpToken(t) { this.d.mcpTokens[t.key] = clone(t); this._changed(); }
  async getMcpToken(key) { return clone(this.d.mcpTokens[key] || null); }
  async touchMcpToken(key, at) { const t = this.d.mcpTokens[key]; if (t) { t.lastUsedAt = at; this._changed(); } }
  async listMcpTokens(companyId) { return Object.values(this.d.mcpTokens).filter(t => t.companyId === companyId).sort((a, b) => a.createdAt - b.createdAt).map(clone); }
  async putPending(p) { this.d.pending[p.id] = clone(p); this._changed(); }
  async getPending(companyId, id) { const p = this.d.pending[id]; return p && p.companyId === companyId ? clone(p) : null; }
  async listPending(companyId) { return Object.values(this.d.pending).filter(p => p.companyId === companyId).sort((a, b) => a.createdAt - b.createdAt).map(clone); }
  async deletePending(companyId, id) { const p = this.d.pending[id]; if (p && p.companyId === companyId) { delete this.d.pending[id]; this._changed(); return true; } return false; }
  // uploaded documents: one row per file with two ciphertexts, the file and its record (schema in server/migrations/006_documents.sql)
  async putDocument(d) { (this.d.documents || (this.d.documents = {}))[d.id] = clone(d); this._changed(); }
  async getDocument(companyId, id) { const d = (this.d.documents || {})[id]; return d && d.companyId === companyId ? clone(d) : null; }
  async listDocuments(companyId) { return Object.values(this.d.documents || {}).filter(d => d.companyId === companyId).sort((a, b) => a.createdAt - b.createdAt).map(d => clone({ ...d, file: null, hasFile: !!d.file })); }
  async deleteDocument(companyId, id) { const d = (this.d.documents || {})[id]; if (d && d.companyId === companyId) { delete this.d.documents[id]; this._changed(); return true; } return false; }
  // Word template files, one row per version, never changed (schema in server/migrations/014_word_templates.sql)
  async insertWordFile(f) {
    const all = (this.d.wordFiles || (this.d.wordFiles = {})), key = f.companyId + '/' + f.id;
    if (all[key]) return false;
    all[key] = clone(f); this._changed(); return true;
  }
  async getWordFile(companyId, id) { return clone((this.d.wordFiles || {})[companyId + '/' + id] || null); }
  async countWordFiles(companyId) { return Object.values(this.d.wordFiles || {}).filter(f => f.companyId === companyId).length; }
  // signed envelopes imported from another SignuDoc instance (schema in server/migrations/008_signed_imports.sql). The two unique
  // keys (company + source key, company + signed file hash) are what make a re-import a skip; they are checked here, in the same
  // synchronous step as the write, so two imports at once cannot both win.
  async putSignedImport(r) {
    const all = (this.d.signedImports || (this.d.signedImports = {}));
    for (const o of Object.values(all)) if (o.companyId === r.companyId && o.id !== r.id && ((r.sourceKey && o.sourceKey === r.sourceKey) || (r.sha256 && o.sha256 === r.sha256))) throw new SignedDuplicateError(o.id);
    all[r.id] = clone(r); this._changed();
  }
  async getSignedImport(companyId, id) { const d = (this.d.signedImports || {})[id]; return d && d.companyId === companyId ? clone(d) : null; }
  async listSignedImports(companyId) { return Object.values(this.d.signedImports || {}).filter(d => d.companyId === companyId).sort((a, b) => a.createdAt - b.createdAt).map(clone); }
  async findSignedImport(companyId, { sourceKey, sha256 }) { const o = Object.values(this.d.signedImports || {}).find(d => d.companyId === companyId && ((sourceKey && d.sourceKey === sourceKey) || (sha256 && d.sha256 === sha256))); return clone(o || null); }
  async deleteSignedImport(companyId, id, { status } = {}) { const d = (this.d.signedImports || {})[id]; if (d && d.companyId === companyId && (!status || d.status === status)) { delete this.d.signedImports[id]; this._changed(); return true; } return false; }
  async purgeSignedUploads(companyId, before) { for (const [k, d] of Object.entries(this.d.signedImports || {})) if (d.companyId === companyId && d.status === 'uploading' && d.createdAt < before) delete this.d.signedImports[k]; }
  // package share links (schema in server/migrations/007_package_shares.sql): only the token's hash is kept
  // files sent in through the holder portal; lists carry everything except the file itself
  // deal rooms: rooms, their files, members and history (schema in server/migrations/010_deal_rooms.sql)
  async insertRoomItem(x) {
    const all = (this.d.roomItems || (this.d.roomItems = {}));
    if (x.kind === 'member' && Object.values(all).some(y => y.kind === 'member' && y.status === 'active' && y.companyId === x.companyId && y.roomId === x.roomId && y.personId === x.personId)) return;
    all[x.id] = clone(x); this._changed();
  }
  async getRoomItem(companyId, id) { const x = (this.d.roomItems || {})[id]; return x && x.companyId === companyId ? clone(x) : null; }
  async listRoomItems(companyId, { roomId, kind, personId } = {}) { return Object.values(this.d.roomItems || {}).filter(x => x.companyId === companyId && (roomId == null || x.roomId === roomId) && (kind == null || x.kind === kind) && (personId == null || x.personId === personId)).sort((a, b) => a.createdAt - b.createdAt).map(x => clone({ ...x, file: null })); }
  async updateRoomItem(x, { dropFile = false } = {}) { const cur = (this.d.roomItems || {})[x.id]; if (!cur || cur.companyId !== x.companyId) return false; Object.assign(cur, { status: x.status, endedAt: x.endedAt, rec: clone(x.rec) }, dropFile ? { file: null } : {}); this._changed(); return true; }
  async insertUpload(u) { (this.d.uploads || (this.d.uploads = {}))[u.id] = clone(u); this._changed(); }
  async getUpload(companyId, id) { const u = (this.d.uploads || {})[id]; return u && u.companyId === companyId ? clone(u) : null; }
  async listUploads(companyId, { personId } = {}) { return Object.values(this.d.uploads || {}).filter(u => u.companyId === companyId && (personId == null || u.personId === personId)).map(u => clone({ ...u, file: null })); }
  async settleUpload(u) { const cur = (this.d.uploads || {})[u.id]; if (!cur || cur.companyId !== u.companyId || cur.status !== 'pending') return false; this.d.uploads[u.id] = clone({ ...u, file: null }); this._changed(); return true; }
  async putShare(s) { (this.d.packageShares || (this.d.packageShares = {}))[s.id] = clone(s); this._changed(); }
  // both are one step on the row as it is: a link that was revoked never gets a file again. -> whether it was done
  async setShareFile(companyId, id, { size, zipSha256, zip }) { const s = (this.d.packageShares || {})[id]; if (!s || s.companyId !== companyId || s.revokedAt) return false; Object.assign(s, { size, zipSha256, zip: clone(zip) }); this._changed(); return true; }
  async revokeShare(companyId, id, { at, by }) { const s = (this.d.packageShares || {})[id]; if (!s || s.companyId !== companyId || s.revokedAt) return false; Object.assign(s, { revokedAt: at, revokedBy: by, zip: null, size: null }); this._changed(); return true; }
  async getShare(companyId, id) { const s = (this.d.packageShares || {})[id]; return s && s.companyId === companyId ? clone(s) : null; }
  // `hasZip` instead of the zip itself, as in every list: only a download reads the file
  async getShareByTokenHash(hash) { const s = Object.values(this.d.packageShares || {}).find(x => x.tokenHash === hash); return s ? clone({ ...s, zip: null, hasZip: !!s.zip }) : null; }
  async listShares(companyId, packageId) { return Object.values(this.d.packageShares || {}).filter(s => s.companyId === companyId && (!packageId || s.packageId === packageId)).sort((a, b) => b.createdAt - a.createdAt).map(s => clone({ ...s, zip: null, hasZip: !!s.zip })); }
  async addShareAccess(a) { (this.d.packageAccess || (this.d.packageAccess = [])).push(clone(a)); this._changed(); }
  async listShareAccess(companyId, shareId, limit = 200) { return (this.d.packageAccess || []).filter(a => a.companyId === companyId && a.shareId === shareId).slice(-limit).reverse().map(clone); }
  // holder views (server/migrations/020_holder_views.sql): cap table level per person, and beneficiaries
  async getCapTableLevel(companyId, holderId) { return this.d.holderSettings?.[companyId + '|' + holderId]?.level || null; }
  async listCapTableLevels(companyId) {
    return Object.values(this.d.holderSettings || {}).filter((r) => r.companyId === companyId).map(clone);
  }
  async setCapTableLevel(r) { // a null level removes the row
    const key = r.companyId + '|' + r.holderId;
    this.d.holderSettings ||= {};
    if (r.level) this.d.holderSettings[key] = clone(r);
    else delete this.d.holderSettings[key];
    this._changed();
  }
  async getBeneficiaries(companyId, holderId) {
    return clone(this.d.beneficiaries?.[companyId + '|' + holderId] || null);
  }
  async listBeneficiaries(companyId) {
    return Object.values(this.d.beneficiaries || {}).filter((r) => r.companyId === companyId).map(clone);
  }
  async putBeneficiaries(r) {
    (this.d.beneficiaries ||= {})[r.companyId + '|' + r.holderId] = clone(r);
    this._changed();
  }
  // audit
  async addAudit(a) { this.d.audit.push(clone(a)); if (this.d.audit.length > 50000) this.d.audit.splice(0, 10000); this._changed(); }
  async listAudit(companyId, limit = 100) { return this.d.audit.filter(a => a.companyId === companyId).slice(-limit).reverse().map(clone); }
  async sweep(now = Date.now()) {
    for (const t of ['sessions', 'tickets']) for (const [k, r] of Object.entries(this.d[t])) if (r.expiresAt < now) delete this.d[t][k];
    this._changed();
  }
}

// One JSON file, mode 0600. Single process only; use Postgres in production.
export class JsonFileAccountStore extends MemoryAccountStore {
  constructor(file) {
    super(); this.file = file;
    try { this.d = { ...this.d, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* new file */ }
  }
  _changed() { mkdirSync(dirname(this.file), { recursive: true }); const tmp = this.file + '.tmp'; writeFileSync(tmp, JSON.stringify(this.d), { mode: 0o600 }); renameSync(tmp, this.file); }
}

const ms = (d) => d == null ? null : new Date(d).getTime();
const ts = (n) => n == null ? null : new Date(n);
const b64 = (buf) => buf == null ? null : Buffer.from(buf).toString('base64');
const buf = (s) => s == null ? null : Buffer.from(s, 'base64');
const dataRow = (r) => r && { companyId: r.company_id, version: r.version, ciphertext: b64(r.ciphertext), iv: b64(r.iv), tag: b64(r.tag), keyId: r.key_id, updatedAt: ms(r.updated_at), updatedBy: r.updated_by };

// a share link without its zip, which can be 150 MB
const SHARE_LIST = `id, company_id, package_id, token_hash, recipient_name, recipient_email, created_by, created_at, expires_at,
  revoked_at, revoked_by, size, zip_sha256, zip_ciphertext IS NOT NULL AS has_zip, meta_ciphertext, meta_iv, meta_tag, meta_key_id`;

export class PgAccountStore {
  constructor(pool) { this.pool = pool; }
  static async connect(url, env = process.env) {
    return new PgAccountStore(await connectPool(url, env, 5));
  }
  q(sql, args) { return this.pool.query(sql, args); }
  async tx(fn) {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
  // users
  async getUser(id) { const r = await this.q('SELECT data FROM app_users WHERE id=$1', [id]); return r.rows[0]?.data ?? null; }
  async getUserByEmail(email) { const r = await this.q('SELECT data FROM app_users WHERE email=$1', [email]); return r.rows[0]?.data ?? null; }
  async getUserBySso(issuer, sub) { const r = await this.q("SELECT data FROM app_users WHERE data->'sso'->>'issuer'=$1 AND data->'sso'->>'sub'=$2", [issuer, sub]); return r.rows[0]?.data ?? null; }
  async insertUser(u) {
    try { await this.q('INSERT INTO app_users (id, email, data) VALUES ($1,$2,$3)', [u.id, u.email, JSON.stringify(u)]); }
    catch (e) { if (e.code === '23505') throw new ConflictError('email exists'); throw e; }
  }
  async changeUser(id, fn) {
    return this.tx(async (x) => {
      const u = (await x.query('SELECT data FROM app_users WHERE id=$1 FOR UPDATE', [id])).rows[0]?.data;
      if (!u || fn(u) === false) return null;
      await x.query('UPDATE app_users SET data=$2, updated_at=now() WHERE id=$1', [id, JSON.stringify(u)]);
      return u;
    });
  }
  async countUsers() { const r = await this.q('SELECT count(*)::int AS n FROM app_users'); return r.rows[0].n; }
  // sessions and tickets
  async putSession(s) {
    await this.q(`INSERT INTO app_sessions (key, public_id, user_id, data, expires_at) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (key) DO UPDATE SET data=EXCLUDED.data, expires_at=EXCLUDED.expires_at`, [s.key, s.publicId, s.userId, JSON.stringify(s), ts(s.expiresAt)]);
  }
  async getSession(key) { const r = await this.q('SELECT data FROM app_sessions WHERE key=$1', [key]); return r.rows[0]?.data ?? null; }
  async touchSession(key, at) { await this.q("UPDATE app_sessions SET data=jsonb_set(data,'{lastSeenAt}',to_jsonb($2::bigint)) WHERE key=$1", [key, at]); }
  async deleteSession(key) { await this.q('DELETE FROM app_sessions WHERE key=$1', [key]); }
  async listSessions(userId) { const r = await this.q('SELECT data FROM app_sessions WHERE user_id=$1', [userId]); return r.rows.map(x => x.data); }
  async deleteSessions(userId, { exceptKey } = {}) { await this.q('DELETE FROM app_sessions WHERE user_id=$1 AND key<>$2', [userId, exceptKey || '']); }
  async putTicket(t) { await this.q('INSERT INTO app_tickets (key, user_id, data, expires_at) VALUES ($1,$2,$3,$4) ON CONFLICT (key) DO UPDATE SET data=EXCLUDED.data', [t.key, t.userId, JSON.stringify(t), ts(t.expiresAt)]); }
  async getTicket(key) { const r = await this.q('SELECT data FROM app_tickets WHERE key=$1', [key]); return r.rows[0]?.data ?? null; }
  async deleteTicket(key) { await this.q('DELETE FROM app_tickets WHERE key=$1', [key]); }
  // companies and memberships
  async insertCompany(c, m, d) {
    await this.tx(async (x) => {
      await x.query('INSERT INTO companies (id, name, created_by, created_at) VALUES ($1,$2,$3,$4)', [c.id, c.name, c.createdBy, ts(c.createdAt)]);
      await x.query('INSERT INTO memberships (user_id, company_id, role, created_at) VALUES ($1,$2,$3,$4)', [m.userId, c.id, m.role, ts(m.createdAt)]);
      await x.query('INSERT INTO company_data (company_id, version, ciphertext, iv, tag, key_id, updated_at, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [c.id, d.version, buf(d.ciphertext), buf(d.iv), buf(d.tag), d.keyId, ts(d.updatedAt), d.updatedBy]);
    });
  }
  async getCompany(id) { const r = await this.q('SELECT id, name, created_by, created_at FROM companies WHERE id=$1', [id]); const x = r.rows[0]; return x ? { id: x.id, name: x.name, createdBy: x.created_by, createdAt: ms(x.created_at) } : null; }
  async updateCompany(c) { await this.q('UPDATE companies SET name=$2, updated_at=now() WHERE id=$1', [c.id, c.name]); }
  async deleteCompany(id) { await this.q('DELETE FROM companies WHERE id=$1', [id]); } // memberships, data, versions, invites cascade
  async firstCompanyId() { const r = await this.q('SELECT id FROM companies ORDER BY created_at LIMIT 1'); return r.rows[0]?.id || null; }
  async getMembership(userId, companyId) { const r = await this.q('SELECT role, role_id, created_at FROM memberships WHERE user_id=$1 AND company_id=$2', [userId, companyId]); const x = r.rows[0]; return x ? { userId, companyId, role: x.role, createdAt: ms(x.created_at), ...(x.role_id ? { roleId: x.role_id } : {}) } : null; }
  async listUserCompanies(userId) {
    const r = await this.q('SELECT c.id, c.name, c.created_by, c.created_at, m.role FROM memberships m JOIN companies c ON c.id=m.company_id WHERE m.user_id=$1 ORDER BY c.created_at', [userId]);
    return r.rows.map(x => ({ id: x.id, name: x.name, createdBy: x.created_by, createdAt: ms(x.created_at), role: x.role }));
  }
  async listMembers(companyId) {
    const r = await this.q('SELECT m.user_id, u.email, u.data->>\'name\' AS name, m.role, m.role_id, m.created_at FROM memberships m JOIN app_users u ON u.id=m.user_id WHERE m.company_id=$1 ORDER BY m.created_at', [companyId]);
    return r.rows.map(x => ({ userId: x.user_id, email: x.email, name: x.name || '', role: x.role, createdAt: ms(x.created_at), ...(x.role_id ? { roleId: x.role_id } : {}) }));
  }
  async putMembership(m) { await this.q('INSERT INTO memberships (user_id, company_id, role, created_at, role_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id, company_id) DO UPDATE SET role=EXCLUDED.role, role_id=EXCLUDED.role_id', [m.userId, m.companyId, m.role, ts(m.createdAt || Date.now()), m.roleId || null]); }
  async deleteMembership(userId, companyId) { await this.q('DELETE FROM memberships WHERE user_id=$1 AND company_id=$2', [userId, companyId]); }
  // custom roles (schema in server/migrations/017_custom_roles.sql)
  _role(x) { return x && { id: x.id, companyId: x.company_id, createdAt: ms(x.created_at), updatedAt: ms(x.updated_at), ciphertext: b64(x.ciphertext), iv: b64(x.iv), tag: b64(x.tag), keyId: x.key_id }; }
  async putRole(r) {
    await this.q(`INSERT INTO company_roles (id, company_id, ciphertext, iv, tag, key_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (company_id, id) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, iv=EXCLUDED.iv, tag=EXCLUDED.tag, key_id=EXCLUDED.key_id, updated_at=EXCLUDED.updated_at`,
      [r.id, r.companyId, buf(r.ciphertext), buf(r.iv), buf(r.tag), r.keyId, ts(r.createdAt), ts(r.updatedAt)]);
  }
  async getRole(companyId, id) { const r = await this.q('SELECT * FROM company_roles WHERE company_id=$1 AND id=$2', [companyId, id]); return this._role(r.rows[0]) || null; }
  async listRoles(companyId) { const r = await this.q('SELECT * FROM company_roles WHERE company_id=$1 ORDER BY created_at', [companyId]); return r.rows.map(x => this._role(x)); }
  async deleteRole(companyId, id) { await this.q('DELETE FROM company_roles WHERE company_id=$1 AND id=$2', [companyId, id]); }
  // data
  async getData(companyId) { const r = await this.q('SELECT * FROM company_data WHERE company_id=$1', [companyId]); return dataRow(r.rows[0]) || null; }
  async casData(companyId, expectedVersion, d) {
    return this.tx(async (x) => {
      const r = await x.query('UPDATE company_data SET version=$3, ciphertext=$4, iv=$5, tag=$6, key_id=$7, updated_at=$8, updated_by=$9 WHERE company_id=$1 AND version=$2',
        [companyId, expectedVersion, d.version, buf(d.ciphertext), buf(d.iv), buf(d.tag), d.keyId, ts(d.updatedAt), d.updatedBy]);
      if (r.rowCount !== 1) return false;
      await x.query('INSERT INTO company_data_versions (company_id, version, ciphertext, iv, tag, key_id, updated_at, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [companyId, d.version, buf(d.ciphertext), buf(d.iv), buf(d.tag), d.keyId, ts(d.updatedAt), d.updatedBy]);
      await x.query('DELETE FROM company_data_versions WHERE company_id=$1 AND version <= $2', [companyId, d.version - KEEP_VERSIONS]);
      return true;
    });
  }
  async listVersions(companyId) { const r = await this.q('SELECT version, updated_at, updated_by FROM company_data_versions WHERE company_id=$1 ORDER BY version DESC', [companyId]); return r.rows.map(x => ({ version: x.version, updatedAt: ms(x.updated_at), updatedBy: x.updated_by })); }
  async getVersion(companyId, version) { const r = await this.q('SELECT * FROM company_data_versions WHERE company_id=$1 AND version=$2', [companyId, version]); return dataRow(r.rows[0]) || null; }
  // invites
  async putInvite(i) {
    await this.q(`INSERT INTO company_invites (key, id, company_id, email, role, data, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (key) DO UPDATE SET data=EXCLUDED.data, role=EXCLUDED.role`, [i.key, i.id, i.companyId, i.email, i.role, JSON.stringify(i), ts(i.expiresAt)]);
  }
  async getInvite(key) { const r = await this.q('SELECT data FROM company_invites WHERE key=$1', [key]); return r.rows[0]?.data ?? null; }
  async listInvites(companyId) { const r = await this.q('SELECT data FROM company_invites WHERE company_id=$1 ORDER BY created_at', [companyId]); return r.rows.map(x => x.data); }
  async deleteInviteById(companyId, id) { await this.q('DELETE FROM company_invites WHERE company_id=$1 AND id=$2', [companyId, id]); }
  // MCP tokens and pending imports (schema in server/migrations/005_mcp_tokens.sql)
  async putMcpToken(t) {
    await this.q(`INSERT INTO mcp_tokens (key, id, company_id, user_id, data, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (key) DO UPDATE SET data=EXCLUDED.data`, [t.key, t.id, t.companyId, t.userId, JSON.stringify(t), ts(t.expiresAt), ts(t.createdAt)]);
  }
  async getMcpToken(key) { const r = await this.q('SELECT data FROM mcp_tokens WHERE key=$1', [key]); return r.rows[0]?.data ?? null; }
  async touchMcpToken(key, at) { await this.q(`UPDATE mcp_tokens SET data=jsonb_set(data,'{lastUsedAt}',to_jsonb($2::bigint)) WHERE key=$1`, [key, at]); }
  async listMcpTokens(companyId) { const r = await this.q('SELECT data FROM mcp_tokens WHERE company_id=$1 ORDER BY created_at', [companyId]); return r.rows.map(x => x.data); }
  _pending(x) { return x && { id: x.id, companyId: x.company_id, meta: x.data, ciphertext: b64(x.ciphertext), iv: b64(x.iv), tag: b64(x.tag), keyId: x.key_id, createdAt: ms(x.created_at) }; }
  async putPending(p) {
    await this.q('INSERT INTO mcp_pending_imports (id, company_id, data, ciphertext, iv, tag, key_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [p.id, p.companyId, JSON.stringify(p.meta), buf(p.ciphertext), buf(p.iv), buf(p.tag), p.keyId, ts(p.createdAt)]);
  }
  async getPending(companyId, id) { const r = await this.q('SELECT * FROM mcp_pending_imports WHERE company_id=$1 AND id=$2', [companyId, id]); return this._pending(r.rows[0]) || null; }
  async listPending(companyId) { const r = await this.q('SELECT * FROM mcp_pending_imports WHERE company_id=$1 ORDER BY created_at', [companyId]); return r.rows.map(x => this._pending(x)); }
  async deletePending(companyId, id) { const r = await this.q('DELETE FROM mcp_pending_imports WHERE company_id=$1 AND id=$2', [companyId, id]); return r.rowCount === 1; }
  // uploaded documents (schema in server/migrations/006_documents.sql). One row per file: the file and its record are separate ciphertexts.
  _doc(x) {
    if (!x) return null;
    const blob = (p) => x[p + '_ciphertext'] == null ? null : { ciphertext: b64(x[p + '_ciphertext']), iv: b64(x[p + '_iv']), tag: b64(x[p + '_tag']), keyId: x[p + '_key_id'] };
    return { id: x.id, companyId: x.company_id, size: x.size, mime: x.mime, createdAt: ms(x.created_at), updatedAt: ms(x.updated_at), file: blob('file'), rec: blob('rec') };
  }
  async putDocument(d) {
    const f = d.file || {}, r = d.rec || {};
    await this.q(`INSERT INTO company_documents (id, company_id, size, mime, created_at, updated_at, file_ciphertext, file_iv, file_tag, file_key_id, rec_ciphertext, rec_iv, rec_tag, rec_key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (id) DO UPDATE SET size=EXCLUDED.size, mime=EXCLUDED.mime, updated_at=EXCLUDED.updated_at,
        file_ciphertext=EXCLUDED.file_ciphertext, file_iv=EXCLUDED.file_iv, file_tag=EXCLUDED.file_tag, file_key_id=EXCLUDED.file_key_id,
        rec_ciphertext=EXCLUDED.rec_ciphertext, rec_iv=EXCLUDED.rec_iv, rec_tag=EXCLUDED.rec_tag, rec_key_id=EXCLUDED.rec_key_id
      WHERE company_documents.company_id = EXCLUDED.company_id`,
      [d.id, d.companyId, d.size, d.mime, ts(d.createdAt), ts(d.updatedAt), buf(f.ciphertext), buf(f.iv), buf(f.tag), f.keyId ?? null, buf(r.ciphertext), buf(r.iv), buf(r.tag), r.keyId ?? null]);
  }
  async getDocument(companyId, id) { const r = await this.q('SELECT * FROM company_documents WHERE company_id=$1 AND id=$2', [companyId, id]); return this._doc(r.rows[0]); }
  // every document without its file (`hasFile` says there is one): a list must not read hundreds of megabytes
  async listDocuments(companyId) {
    const r = await this.q('SELECT id, company_id, size, mime, created_at, updated_at, file_ciphertext IS NOT NULL AS has_file, rec_ciphertext, rec_iv, rec_tag, rec_key_id FROM company_documents WHERE company_id=$1 ORDER BY created_at', [companyId]);
    return r.rows.map(x => ({ ...this._doc(x), hasFile: x.has_file }));
  }
  async deleteDocument(companyId, id) { const r = await this.q('DELETE FROM company_documents WHERE company_id=$1 AND id=$2', [companyId, id]); return r.rowCount === 1; }
  // Word template files (schema in server/migrations/014_word_templates.sql); the company's deletion cascades to them
  async insertWordFile(f) {
    const r = await this.q(`INSERT INTO company_word_files (company_id, id, size, created_at, file_ciphertext, file_iv, file_tag, file_key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id, id) DO NOTHING`,
      [f.companyId, f.id, f.size, ts(f.createdAt), buf(f.file.ciphertext), buf(f.file.iv), buf(f.file.tag), f.file.keyId]);
    return r.rowCount === 1;
  }
  async getWordFile(companyId, id) {
    const x = (await this.q('SELECT * FROM company_word_files WHERE company_id=$1 AND id=$2', [companyId, id])).rows[0];
    if (!x) return null;
    const file = { ciphertext: b64(x.file_ciphertext), iv: b64(x.file_iv), tag: b64(x.file_tag), keyId: x.file_key_id };
    return { id: x.id, companyId: x.company_id, size: x.size, createdAt: ms(x.created_at), file };
  }
  async countWordFiles(companyId) { return (await this.q('SELECT count(*)::int AS n FROM company_word_files WHERE company_id=$1', [companyId])).rows[0].n; }
  // files sent in through the holder portal (schema in server/migrations/009_portal_uploads.sql)
  _upload(x) {
    if (!x) return null;
    const blob = (p) => x[p + '_ciphertext'] == null ? null : { ciphertext: b64(x[p + '_ciphertext']), iv: b64(x[p + '_iv']), tag: b64(x[p + '_tag']), keyId: x[p + '_key_id'] };
    return { id: x.id, companyId: x.company_id, personId: x.person_id, status: x.status, size: x.size, mime: x.mime, createdAt: ms(x.created_at), decidedAt: ms(x.decided_at), file: blob('file'), rec: blob('rec') };
  }
  async insertUpload(u) {
    const f = u.file, r = u.rec;
    await this.q(`INSERT INTO portal_uploads (id, company_id, person_id, status, size, mime, created_at, file_ciphertext, file_iv, file_tag, file_key_id, rec_ciphertext, rec_iv, rec_tag, rec_key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [u.id, u.companyId, u.personId, u.status, u.size, u.mime, ts(u.createdAt), buf(f.ciphertext), buf(f.iv), buf(f.tag), f.keyId, buf(r.ciphertext), buf(r.iv), buf(r.tag), r.keyId]);
  }
  async getUpload(companyId, id) { const r = await this.q('SELECT * FROM portal_uploads WHERE company_id=$1 AND id=$2', [companyId, id]); return this._upload(r.rows[0]); }
  async listUploads(companyId, { personId } = {}) {
    const r = await this.q('SELECT id, company_id, person_id, status, size, mime, created_at, decided_at, rec_ciphertext, rec_iv, rec_tag, rec_key_id FROM portal_uploads WHERE company_id=$1 AND ($2::text IS NULL OR person_id=$2) ORDER BY created_at', [companyId, personId ?? null]);
    return r.rows.map(x => this._upload(x));
  }
  // decides a waiting upload and drops its file; false when it was no longer waiting
  async settleUpload(u) {
    const r = await this.q(`UPDATE portal_uploads SET status=$3, decided_at=$4, rec_ciphertext=$5, rec_iv=$6, rec_tag=$7, rec_key_id=$8,
      file_ciphertext=NULL, file_iv=NULL, file_tag=NULL, file_key_id=NULL WHERE company_id=$1 AND id=$2 AND status='pending'`,
      [u.companyId, u.id, u.status, ts(u.decidedAt), buf(u.rec.ciphertext), buf(u.rec.iv), buf(u.rec.tag), u.rec.keyId]);
    return r.rowCount === 1;
  }
  // deal rooms (schema in server/migrations/010_deal_rooms.sql). Lists never read file bytes.
  _room(x) { return x ? { ...this._upload(x), decidedAt: undefined, roomId: x.room_id, kind: x.kind, endedAt: ms(x.ended_at) } : null; }
  async insertRoomItem(x) {
    const f = x.file || {}, r = x.rec;
    await this.q(`INSERT INTO deal_room_items (id, company_id, room_id, kind, person_id, status, size, mime, created_at, file_ciphertext, file_iv, file_tag, file_key_id, rec_ciphertext, rec_iv, rec_tag, rec_key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (company_id, room_id, person_id) WHERE kind = 'member' AND status = 'active' DO NOTHING`,
      [x.id, x.companyId, x.roomId, x.kind, x.personId, x.status, x.size, x.mime, ts(x.createdAt), buf(f.ciphertext), buf(f.iv), buf(f.tag), f.keyId ?? null, buf(r.ciphertext), buf(r.iv), buf(r.tag), r.keyId]);
  }
  async getRoomItem(companyId, id) { const r = await this.q('SELECT * FROM deal_room_items WHERE company_id=$1 AND id=$2', [companyId, id]); return this._room(r.rows[0]); }
  async listRoomItems(companyId, { roomId, kind, personId } = {}) {
    const r = await this.q('SELECT id, company_id, room_id, kind, person_id, status, size, mime, created_at, ended_at, rec_ciphertext, rec_iv, rec_tag, rec_key_id FROM deal_room_items WHERE company_id=$1 AND ($2::text IS NULL OR room_id=$2) AND ($3::text IS NULL OR kind=$3) AND ($4::text IS NULL OR person_id=$4) ORDER BY created_at', [companyId, roomId ?? null, kind ?? null, personId ?? null]);
    return r.rows.map(x => this._room(x));
  }
  async updateRoomItem(x, { dropFile = false } = {}) {
    const r = await this.q(`UPDATE deal_room_items SET status=$3, ended_at=$4, rec_ciphertext=$5, rec_iv=$6, rec_tag=$7, rec_key_id=$8${dropFile ? ', file_ciphertext=NULL, file_iv=NULL, file_tag=NULL, file_key_id=NULL' : ''} WHERE company_id=$1 AND id=$2`,
      [x.companyId, x.id, x.status, ts(x.endedAt), buf(x.rec.ciphertext), buf(x.rec.iv), buf(x.rec.tag), x.rec.keyId]);
    return r.rowCount === 1;
  }
  // signed envelopes imported from another SignuDoc instance (schema in server/migrations/008_signed_imports.sql)
  _signed(x) {
    if (!x) return null;
    const blob = (p) => x[p + '_ciphertext'] == null ? null : { ciphertext: b64(x[p + '_ciphertext']), iv: b64(x[p + '_iv']), tag: b64(x[p + '_tag']), keyId: x[p + '_key_id'] };
    return { id: x.id, companyId: x.company_id, status: x.status, sourceKey: x.source_key, sha256: x.sha256, size: x.size, createdAt: ms(x.created_at), updatedAt: ms(x.updated_at), filedAt: ms(x.filed_at), signed: blob('signed'), cert: blob('cert'), rec: blob('rec') };
  }
  async putSignedImport(r) {
    const s = r.signed || {}, c = r.cert || {}, e = r.rec || {};
    try {
      await this.q(`INSERT INTO signed_imports (id, company_id, status, source_key, sha256, size, created_at, updated_at, filed_at, signed_ciphertext, signed_iv, signed_tag, signed_key_id,
          cert_ciphertext, cert_iv, cert_tag, cert_key_id, rec_ciphertext, rec_iv, rec_tag, rec_key_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
        ON CONFLICT (id) DO UPDATE SET status=EXCLUDED.status, source_key=EXCLUDED.source_key, sha256=EXCLUDED.sha256, size=EXCLUDED.size, updated_at=EXCLUDED.updated_at, filed_at=EXCLUDED.filed_at,
          signed_ciphertext=EXCLUDED.signed_ciphertext, signed_iv=EXCLUDED.signed_iv, signed_tag=EXCLUDED.signed_tag, signed_key_id=EXCLUDED.signed_key_id,
          cert_ciphertext=EXCLUDED.cert_ciphertext, cert_iv=EXCLUDED.cert_iv, cert_tag=EXCLUDED.cert_tag, cert_key_id=EXCLUDED.cert_key_id,
          rec_ciphertext=EXCLUDED.rec_ciphertext, rec_iv=EXCLUDED.rec_iv, rec_tag=EXCLUDED.rec_tag, rec_key_id=EXCLUDED.rec_key_id
        WHERE signed_imports.company_id = EXCLUDED.company_id`,
        [r.id, r.companyId, r.status, r.sourceKey ?? null, r.sha256 ?? null, r.size ?? null, ts(r.createdAt), ts(r.updatedAt), ts(r.filedAt), buf(s.ciphertext), buf(s.iv), buf(s.tag), s.keyId ?? null, buf(c.ciphertext), buf(c.iv), buf(c.tag), c.keyId ?? null, buf(e.ciphertext), buf(e.iv), buf(e.tag), e.keyId ?? null]);
    } catch (err) {
      if (err && err.code === '23505') { const o = await this.findSignedImport(r.companyId, { sourceKey: r.sourceKey, sha256: r.sha256 }); throw new SignedDuplicateError(o?.id || ''); }
      throw err;
    }
  }
  async getSignedImport(companyId, id) { const r = await this.q('SELECT * FROM signed_imports WHERE company_id=$1 AND id=$2', [companyId, id]); return this._signed(r.rows[0]); }
  async listSignedImports(companyId) { const r = await this.q('SELECT * FROM signed_imports WHERE company_id=$1 ORDER BY created_at', [companyId]); return r.rows.map(x => this._signed(x)); }
  async findSignedImport(companyId, { sourceKey, sha256 }) { const r = await this.q('SELECT * FROM signed_imports WHERE company_id=$1 AND (($2::text IS NOT NULL AND source_key=$2) OR ($3::text IS NOT NULL AND sha256=$3)) LIMIT 1', [companyId, sourceKey || null, sha256 || null]); return this._signed(r.rows[0]); }
  async deleteSignedImport(companyId, id, { status } = {}) { const r = await this.q('DELETE FROM signed_imports WHERE company_id=$1 AND id=$2 AND ($3::text IS NULL OR status=$3)', [companyId, id, status || null]); return r.rowCount === 1; }
  async purgeSignedUploads(companyId, before) { await this.q("DELETE FROM signed_imports WHERE company_id=$1 AND status='uploading' AND created_at < $2", [companyId, ts(before)]); }
  // package share links (schema in server/migrations/007_package_shares.sql)
  _share(x) {
    if (!x) return null;
    const blob = (p) => x[p + '_ciphertext'] == null ? null : { ciphertext: b64(x[p + '_ciphertext']), iv: b64(x[p + '_iv']), tag: b64(x[p + '_tag']), keyId: x[p + '_key_id'] };
    return { id: x.id, companyId: x.company_id, packageId: x.package_id, tokenHash: x.token_hash, recipientName: x.recipient_name, recipientEmail: x.recipient_email, createdBy: x.created_by, createdAt: ms(x.created_at),
      expiresAt: ms(x.expires_at), revokedAt: ms(x.revoked_at), revokedBy: x.revoked_by, size: x.size, zipSha256: x.zip_sha256, zip: blob('zip'), ...(x.has_zip === undefined ? {} : { hasZip: x.has_zip }), meta: blob('meta') };
  }
  async putShare(s) {
    const z = s.zip || {}, m = s.meta || {};
    await this.q(`INSERT INTO package_shares (id, company_id, package_id, token_hash, recipient_name, recipient_email, created_by, created_at, expires_at, revoked_at, revoked_by, size, zip_sha256,
        zip_ciphertext, zip_iv, zip_tag, zip_key_id, meta_ciphertext, meta_iv, meta_tag, meta_key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
      ON CONFLICT (id) DO UPDATE SET revoked_at=EXCLUDED.revoked_at, revoked_by=EXCLUDED.revoked_by, size=EXCLUDED.size, zip_sha256=EXCLUDED.zip_sha256,
        zip_ciphertext=EXCLUDED.zip_ciphertext, zip_iv=EXCLUDED.zip_iv, zip_tag=EXCLUDED.zip_tag, zip_key_id=EXCLUDED.zip_key_id,
        meta_ciphertext=EXCLUDED.meta_ciphertext, meta_iv=EXCLUDED.meta_iv, meta_tag=EXCLUDED.meta_tag, meta_key_id=EXCLUDED.meta_key_id
      WHERE package_shares.company_id = EXCLUDED.company_id`,
      [s.id, s.companyId, s.packageId, s.tokenHash, s.recipientName || '', s.recipientEmail || '', s.createdBy || null, ts(s.createdAt), ts(s.expiresAt), ts(s.revokedAt), s.revokedBy || null, s.size ?? null, s.zipSha256 ?? null,
        buf(z.ciphertext), buf(z.iv), buf(z.tag), z.keyId ?? null, buf(m.ciphertext), buf(m.iv), buf(m.tag), m.keyId ?? null]);
  }
  async setShareFile(companyId, id, { size, zipSha256, zip }) {
    const r = await this.q(`UPDATE package_shares SET size=$3, zip_sha256=$4, zip_ciphertext=$5, zip_iv=$6, zip_tag=$7, zip_key_id=$8
      WHERE company_id=$1 AND id=$2 AND revoked_at IS NULL`, [companyId, id, size, zipSha256, buf(zip.ciphertext), buf(zip.iv), buf(zip.tag), zip.keyId]);
    return r.rowCount === 1;
  }
  async revokeShare(companyId, id, { at, by }) {
    const r = await this.q(`UPDATE package_shares SET revoked_at=$3, revoked_by=$4, size=NULL, zip_ciphertext=NULL, zip_iv=NULL, zip_tag=NULL, zip_key_id=NULL
      WHERE company_id=$1 AND id=$2 AND revoked_at IS NULL`, [companyId, id, ts(at), by]);
    return r.rowCount === 1;
  }
  async getShare(companyId, id) { const r = await this.q('SELECT * FROM package_shares WHERE company_id=$1 AND id=$2', [companyId, id]); return this._share(r.rows[0]); }
  async getShareByTokenHash(hash) { const r = await this.q(`SELECT ${SHARE_LIST} FROM package_shares WHERE token_hash=$1`, [hash]); return this._share(r.rows[0]); }
  async listShares(companyId, packageId) {
    const r = packageId ? await this.q(`SELECT ${SHARE_LIST} FROM package_shares WHERE company_id=$1 AND package_id=$2 ORDER BY created_at DESC`, [companyId, packageId]) : await this.q(`SELECT ${SHARE_LIST} FROM package_shares WHERE company_id=$1 ORDER BY created_at DESC`, [companyId]);
    return r.rows.map(x => this._share(x));
  }
  async addShareAccess(a) { await this.q('INSERT INTO package_share_access (share_id, company_id, at, action, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6)', [a.shareId, a.companyId, ts(a.at), a.action, a.ip || '', a.userAgent || '']); }
  async listShareAccess(companyId, shareId, limit = 200) {
    const r = await this.q('SELECT share_id, company_id, at, action, ip, user_agent FROM package_share_access WHERE company_id=$1 AND share_id=$2 ORDER BY id DESC LIMIT $3', [companyId, shareId, limit]);
    return r.rows.map(x => ({ shareId: x.share_id, companyId: x.company_id, at: ms(x.at), action: x.action, ip: x.ip, userAgent: x.user_agent }));
  }
  // holder views (server/migrations/020_holder_views.sql)
  async getCapTableLevel(companyId, holderId) {
    const r = await this.q('SELECT cap_table_level FROM portal_holder_settings WHERE company_id=$1 AND holder_id=$2',
      [companyId, holderId]);
    return r.rows[0]?.cap_table_level || null;
  }
  async listCapTableLevels(companyId) {
    const r = await this.q('SELECT * FROM portal_holder_settings WHERE company_id=$1', [companyId]);
    return r.rows.map((x) => ({ companyId: x.company_id, holderId: x.holder_id, level: x.cap_table_level,
      updatedAt: ms(x.updated_at), updatedBy: x.updated_by }));
  }
  async setCapTableLevel(r) { // a null level removes the row
    if (!r.level) {
      await this.q('DELETE FROM portal_holder_settings WHERE company_id=$1 AND holder_id=$2', [r.companyId, r.holderId]);
      return;
    }
    await this.q(`INSERT INTO portal_holder_settings (company_id, holder_id, cap_table_level, updated_at, updated_by)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (company_id, holder_id) DO UPDATE SET
      cap_table_level=EXCLUDED.cap_table_level, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
    [r.companyId, r.holderId, r.level, ts(r.updatedAt), r.updatedBy || null]);
  }
  _beneficiaries(x) {
    return x && { companyId: x.company_id, holderId: x.holder_id, entries: x.entries, updatedAt: ms(x.updated_at),
      rec: { ciphertext: b64(x.rec_ciphertext), iv: b64(x.rec_iv), tag: b64(x.rec_tag), keyId: x.rec_key_id } };
  }
  async getBeneficiaries(companyId, holderId) {
    const r = await this.q('SELECT * FROM portal_beneficiaries WHERE company_id=$1 AND holder_id=$2',
      [companyId, holderId]);
    return this._beneficiaries(r.rows[0]) || null;
  }
  async listBeneficiaries(companyId) {
    const r = await this.q('SELECT * FROM portal_beneficiaries WHERE company_id=$1 ORDER BY holder_id', [companyId]);
    return r.rows.map((x) => this._beneficiaries(x));
  }
  async putBeneficiaries(r) {
    await this.q(`INSERT INTO portal_beneficiaries
      (company_id, holder_id, entries, updated_at, rec_ciphertext, rec_iv, rec_tag, rec_key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id, holder_id) DO UPDATE SET entries=EXCLUDED.entries,
      updated_at=EXCLUDED.updated_at, rec_ciphertext=EXCLUDED.rec_ciphertext, rec_iv=EXCLUDED.rec_iv,
      rec_tag=EXCLUDED.rec_tag, rec_key_id=EXCLUDED.rec_key_id`,
    [r.companyId, r.holderId, r.entries, ts(r.updatedAt), buf(r.rec.ciphertext), buf(r.rec.iv), buf(r.rec.tag),
      r.rec.keyId]);
  }
  // audit
  async addAudit(a) { await this.q('INSERT INTO audit_log (company_id, user_id, action, detail, at) VALUES ($1,$2,$3,$4,$5)', [a.companyId || null, a.userId || null, a.action, JSON.stringify(a.detail || {}), ts(a.at)]); }
  async listAudit(companyId, limit = 100) { const r = await this.q('SELECT company_id, user_id, action, detail, at FROM audit_log WHERE company_id=$1 ORDER BY id DESC LIMIT $2', [companyId, limit]); return r.rows.map(x => ({ companyId: x.company_id, userId: x.user_id, action: x.action, detail: x.detail, at: ms(x.at) })); }
  async sweep(now = Date.now()) { for (const t of ['app_sessions', 'app_tickets']) await this.q(`DELETE FROM ${t} WHERE expires_at < $1`, [ts(now)]); }
}

let cached;
export async function createAccountStore(env = process.env) {
  if (cached) return cached;
  if (env.DATABASE_URL) return (cached = await PgAccountStore.connect(env.DATABASE_URL, env));
  if ((env.VERCEL || env.NODE_ENV === 'production') && env.PORTAL_ALLOW_FILE_STORE !== '1')
    throw Object.assign(new Error('Set DATABASE_URL for accounts (the JSON file store is for local development only).'), { status: 503, code: 'not_configured' });
  return (cached = new JsonFileAccountStore(env.ACCOUNT_DATA_FILE || fileURLToPath(new URL('../../../server/.account-data.json', import.meta.url))));
}
export const _resetAccountStoreCache = () => { cached = undefined; };
