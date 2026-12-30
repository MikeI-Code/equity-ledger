// @ts-check
// node src/pgStores.test.js : the store methods the feature work added, the same in memory and in Postgres.
// Set PG_TEST_DB=postgres://... to run them on Postgres too. Use an empty, throwaway database: the migrations are
// applied to it twice.
import { readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { asserter } from './testCompany.js';
import { MemoryStore, PgStore, TABLES } from '../api/_lib/portal/store.js';
import { MemoryAccountStore, PgAccountStore } from '../api/_lib/accounts/store.js';
import { loadKeys } from '../api/_lib/accounts/datakey.js';
import { accountOwner, holderOwner, isSealed, openSecret } from '../api/_lib/twoStepSecret.js';
import { convertSecrets } from '../server/two-step-secrets.mjs';
import { noticeStore } from '../api/_lib/notices/store.js';
import { MemorySigningStore, PgSigningStore } from '../api/_lib/signing/store.js';
import { applyEnvelope, recordCreated } from '../api/_lib/signing/service.js';

const assert = asserter();
const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => (
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
);
/** @returns {any} */
function sorted(/** @type {any} */ v) {
  if (Array.isArray(v)) return v.map(sorted);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
}
const box = () => ({ ciphertext: randomBytes(12).toString('base64'), iv: randomBytes(12).toString('base64'),
  tag: randomBytes(16).toString('base64'), keyId: 'k1' });

/** @param {any} store a portal store */
async function portalSuite(store, /** @type {string} */ on) {
  for (const table of TABLES) {
    const key = `k_${table}`;
    const value = { companyId: 'co1', holderId: 'ada', status: 'open', createdAt: 1 };
    assert(await store.putIfAbsent(table, key, value) === true
      && await store.putIfAbsent(table, key, { ...value, status: 'other' }) === false, `${on} ${table}: put once`);
    const read = await store.get(table, key);
    assert(same(read, value) && (await store.list(table, { holderId: 'ada' })).length === 1, `${on} ${table}: read`);
    const writes = await Promise.all([1, 2, 3, 4].map((n) => (
      store.replaceIf(table, key, read, { ...value, rev: 1, writer: n }))));
    assert(writes.filter(Boolean).length === 1, `${on} ${table}: of writers at once, one wins`);
    assert(await store.replaceIf(table, key, read, value) === false, `${on} ${table}: an old read cannot write`);
    await Promise.all([1, 2, 3, 4, 5].map(() => (
      store.change(table, key, (/** @type {any} */ v) => { v.n = (v.n || 0) + 1; }))));
    assert((await store.get(table, key)).n === 5, `${on} ${table}: changes made at once all count`);
    assert(await store.change(table, key, () => false) === null && (await store.get(table, key)).n === 5,
      `${on} ${table}: a declined change writes nothing`);
    await store.del(table, key);
    assert(await store.change(table, key, () => true) === null && await store.get(table, key) === null,
      `${on} ${table}: a change does not bring a row back`);
    assert(await store.get(table, key) === null && await store.replaceIf(table, key, read, value) === false,
      `${on} ${table}: gone, and not brought back`);
  }
}

/** Changes to one account, and the use of a session. @param {any} accounts an account store */
async function changeSuite(accounts, /** @type {string} */ on, /** @type {number} */ at) {
  await Promise.all([1, 2, 3, 4, 5].map(() => (
    accounts.changeUser('u1', (/** @type {any} */ u) => { u.n = (u.n || 0) + 1; }))));
  const refused = await accounts.changeUser('u1', (/** @type {any} */ u) => {
    u.n = 99;
    throw new Error('no');
  })
    .catch((/** @type {Error} */ e) => e.message);
  assert(refused === 'no' && (await accounts.getUser('u1')).n === 5
    && await accounts.changeUser('u1', () => false) === null, `${on}: account changes all count, or write nothing`);
  assert(await accounts.changeUser('nobody', () => true) === null && await accounts.getUser('nobody') === null,
    `${on}: changing an account that is not there makes none`);
  await accounts.putSession({
    key: 's1', publicId: 'pub1', userId: 'u1', createdAt: at, lastSeenAt: at, expiresAt: at + 1000,
  });
  await accounts.touchSession('s1', at + 5);
  await accounts.touchSession('s2', at + 5);
  assert((await accounts.getSession('s1')).lastSeenAt === at + 5 && await accounts.getSession('s2') === null,
    `${on}: a session is marked as used, never made`);
  await accounts.deleteSession('s1');
}

/** Share links and their files. @param {any} accounts an account store */
async function shareSuite(accounts, /** @type {string} */ on, /** @type {number} */ at) {
  const share = { id: 'shr1', companyId: 'co1', packageId: 'p1', tokenHash: 'h1', recipientName: 'Bo',
    recipientEmail: '', createdBy: 'u1', createdAt: at, expiresAt: at + 9, revokedAt: null, revokedBy: null, size: 3,
    zipSha256: 'x', zip: box(), meta: box() };
  await accounts.putShare(share);
  await accounts.putShare({ ...share, id: 'shr2', tokenHash: 'h2', zip: null });
  const found = [await accounts.getShareByTokenHash('h1'), await accounts.getShareByTokenHash('h2')];
  assert(found[0].hasZip === true && !found[0].zip && found[1].hasZip === false && same(found[0].meta, share.meta),
    `${on}: a share link says whether it has its file, without reading it`);
  assert((await accounts.listShares('co1', 'p1')).every((/** @type {any} */ s) => !s.zip)
    && (await accounts.getShare('co1', 'shr1')).zip.tag === share.zip.tag, `${on}: only a download reads the file`);
  const file = { size: 4, zipSha256: 'y', zip: box() };
  assert(await accounts.setShareFile('co1', 'shr2', file) === true
    && await accounts.setShareFile('co2', 'shr2', file) === false
    && same((await accounts.getShare('co1', 'shr2')).zip, file.zip), `${on}: a link gets its file`);
  const ended = await Promise.all([1, 2].map(() => accounts.revokeShare('co1', 'shr2', { at: at + 3, by: 'u1' })));
  assert(ended.filter(Boolean).length === 1 && await accounts.setShareFile('co1', 'shr2', file) === false,
    `${on}: revoked once, and no file after that`);
  const gone = await accounts.getShare('co1', 'shr2');
  assert(gone.revokedAt === at + 3 && gone.revokedBy === 'u1' && !gone.zip && !gone.size, `${on}: the file is deleted`);
}

/** @param {any} accounts an account store */
async function accountSuite(accounts, /** @type {string} */ on) {
  const at = Date.parse('2026-12-23T00:00:00Z');
  const user = { id: 'u1', email: 'ada@example.test', name: 'Ada Example', sso: { issuer: 'https://id.test', sub: 's' } };
  await accounts.insertUser(user);
  assert((await accounts.getUserBySso('https://id.test', 's'))?.id === 'u1'
    && await accounts.getUserBySso('https://other.test', 's') === null, `${on}: a single sign-on identity`);
  await changeSuite(accounts, on, at);
  await accounts.insertCompany(
    { id: 'co1', name: 'Acme Test Inc.', createdBy: 'u1', createdAt: at },
    { userId: 'u1', companyId: 'co1', role: 'owner', createdAt: at },
    { companyId: 'co1', version: 1, ...box(), updatedAt: at, updatedBy: 'u1' });

  const role = { id: 'r1', companyId: 'co1', createdAt: at, updatedAt: at, ...box() };
  await accounts.putRole(role);
  const next = { ...role, ...box(), updatedAt: at + 1 };
  await accounts.putRole(next);
  assert(same(await accounts.getRole('co1', 'r1'), next) && (await accounts.listRoles('co1')).length === 1,
    `${on}: a custom role is kept and replaced`);
  await accounts.putMembership({ userId: 'u1', companyId: 'co1', role: 'custom', roleId: 'r1', createdAt: at });
  assert((await accounts.getMembership('u1', 'co1')).roleId === 'r1'
    && (await accounts.listMembers('co1'))[0].roleId === 'r1', `${on}: the membership names its role`);
  await accounts.putMembership({ userId: 'u1', companyId: 'co1', role: 'owner', createdAt: at });
  assert((await accounts.getMembership('u1', 'co1')).roleId === undefined, `${on}: and drops it`);
  await accounts.deleteRole('co1', 'r1');
  assert(await accounts.getRole('co1', 'r1') === null, `${on}: a role is removed`);

  const file = { id: 'wt1', companyId: 'co1', size: 3, createdAt: at, file: box() };
  assert(await accounts.insertWordFile(file) === true && await accounts.insertWordFile(file) === false
    && await accounts.countWordFiles('co1') === 1, `${on}: a template file is written once`);
  assert((await accounts.getWordFile('co1', 'wt1')).file.tag === file.file.tag, `${on}: and read back`);

  await accounts.setCapTableLevel({ companyId: 'co1', holderId: 'ada', level: 'full', updatedAt: at, updatedBy: 'u1' });
  assert(await accounts.getCapTableLevel('co1', 'ada') === 'full'
    && (await accounts.listCapTableLevels('co1'))[0].holderId === 'ada', `${on}: a cap table level`);
  await accounts.setCapTableLevel({ companyId: 'co1', holderId: 'ada', level: null, updatedAt: at });
  assert(await accounts.getCapTableLevel('co1', 'ada') === null, `${on}: and back to the default`);
  const named = { companyId: 'co1', holderId: 'ada', entries: 2, updatedAt: at, rec: box() };
  await accounts.putBeneficiaries(named);
  await accounts.putBeneficiaries({ ...named, entries: 1 });
  assert((await accounts.getBeneficiaries('co1', 'ada')).entries === 1
    && (await accounts.listBeneficiaries('co1')).length === 1, `${on}: beneficiaries are replaced`);

  const notices = noticeStore(accounts);
  await notices.put('co1', 'settings', 'company', { on: { offer: true } });
  await notices.put('co1', 'settings', 'company', { on: { offer: false } });
  assert((await notices.get('co1', 'settings', 'company')).on.offer === false
    && (await notices.list('co1', 'settings')).length === 1, `${on}: a notice record`);

  const token = { key: 'hash1', id: 'tok1', companyId: 'co1', userId: 'u1', name: 't', createdAt: at, revokedAt: null };
  await accounts.putMcpToken(token);
  await accounts.putMcpToken({ ...token, revokedAt: at + 1 });
  await accounts.touchMcpToken('hash1', at + 2);
  await accounts.touchMcpToken('nobody', at + 2);
  const touched = await accounts.getMcpToken('hash1');
  assert(touched.revokedAt === at + 1 && touched.lastUsedAt === at + 2 && await accounts.getMcpToken('nobody') === null,
    `${on}: using a token changes only when it was last used`);

  await shareSuite(accounts, on, at);

  await accounts.deleteCompany('co1');
  assert((await accounts.listRoles('co1')).length === 0 && (await accounts.listBeneficiaries('co1')).length === 0
    && await notices.get('co1', 'settings', 'company') === null, `${on}: deleting the company deletes its records`);
}

/** Signing status, as SignuDoc's events change it. @param {any} signing a signing store */
async function signingSuite(signing, /** @type {string} */ on) {
  const at = Date.parse('2026-12-23T00:00:00Z');
  const env = (/** @type {string} */ id, /** @type {string} */ status, /** @type {string} */ signer) => ({
    id, status, title: 'Consent', createdAt: new Date(at).toISOString(),
    completedAt: status === 'completed' ? new Date(at + 5).toISOString() : null,
    signers: [{ id: 's1', name: 'Ada Example', email: 'ada@example.test', status: signer }],
  });
  const adopt = { companyId: 'co2', docRef: 'upload:d1' };
  await recordCreated(signing, env('e1', 'sent', 'pending'), { ...adopt, createdBy: 'u2', now: at });
  await applyEnvelope(signing, env('e1', 'completed', 'signed'), { now: at + 5, eventAt: at + 5, adopt });
  await applyEnvelope(signing, env('e1', 'sent', 'notified'), { now: at + 6, eventAt: at + 1, adopt });
  const done = await signing.getEnvelope('e1');
  assert(done.status === 'completed' && done.signers[0].status === 'signed' && done.completedAt === at + 5
    && done.createdBy === 'u2' && done.createdAt === at, `${on}: a signed document is recorded, and stays signed`);

  await applyEnvelope(signing, env('e2', 'sent', 'notified'), { now: at, eventAt: at, adopt });
  assert((await signing.getEnvelope('e2'))?.companyId === 'co2', `${on}: an event that comes first makes the record`);
  await recordCreated(signing, env('e2', 'sent', 'pending'), { ...adopt, createdBy: 'u2', now: at + 1 });
  assert((await signing.getEnvelope('e2'))?.createdBy === 'u2', `${on}: and who sent it is added after`);

  await Promise.all([['sent', 'notified'], ['completed', 'signed'], ['sent', 'notified']].map(([status, signer]) => (
    applyEnvelope(signing, env('e3', status, signer), { now: at, eventAt: at, adopt }))));
  assert((await signing.getEnvelope('e3'))?.status === 'completed', `${on}: events at once keep the furthest status`);
  assert(await applyEnvelope(signing, env('e4', 'sent', 'notified')) == null
    && !(await signing.getEnvelope('e4')), `${on}: an event for an unknown company makes nothing`);
}

/** The command that encrypts older two-step secrets, and its way back. */
async function secretSuite(/** @type {any} */ accounts, /** @type {any} */ portal) {
  const keys = loadKeys({ DATA_ENCRYPTION_KEY: 'ab'.repeat(32) });
  const user = { id: 'u9', email: 'cy@example.test', totpSecret: 'PLAINSECRETA', pendingSecret: null, name: 'Cy' };
  await accounts.insertUser(user);
  const holder = { email: 'cy@example.test', holderId: 'cy', totpSecret: null, pendingSecret: 'PLAINSECRETB' };
  await portal.put('accounts', holder.email, holder);
  const client = await accounts.pool.connect();
  const stored = async () => [await accounts.getUser('u9'), await portal.get('accounts', holder.email)];
  try {
    const n = await convertSecrets(client, keys);
    const [a, b] = await stored();
    assert(n.app_users === 1 && n.portal_accounts === 1 && isSealed(a.totpSecret) && isSealed(b.pendingSecret)
      && a.name === 'Cy' && a.pendingSecret === null, 'postgres: older two-step secrets are encrypted');
    assert(openSecret(keys, accountOwner(a), a.totpSecret) === 'PLAINSECRETA'
      && openSecret(keys, holderOwner(b), b.pendingSecret) === 'PLAINSECRETB', 'postgres: and can be read');
    await convertSecrets(client, keys);
    await convertSecrets(client, keys, { plain: true });
    assert(same(await stored(), [user, holder]), 'postgres: --plain puts them back as they were');
  } finally {
    client.release();
  }
}

await portalSuite(new MemoryStore(), 'memory');
await accountSuite(new MemoryAccountStore(), 'memory');
await signingSuite(new MemorySigningStore(), 'memory');

const url = process.env.PG_TEST_DB;
if (url) {
  const env = { PGSSLMODE: process.env.PGSSLMODE };
  const accounts = await PgAccountStore.connect(url, env);
  const portal = await PgStore.connect(url, env);
  const dir = new URL('../server/migrations/', import.meta.url);
  for (let run = 0; run < 2; run++) { // twice: the migrations must be safe to repeat
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      await accounts.q(readFileSync(new URL(f, dir), 'utf8'));
    }
  }
  await portalSuite(portal, 'postgres');
  await accountSuite(accounts, 'postgres');
  await secretSuite(accounts, portal);
  const at = Date.now();
  await accounts.insertUser({ id: 'u2', email: 'dee@example.test', name: 'Dee Example' });
  await accounts.insertCompany({ id: 'co2', name: 'Signing Test Inc.', createdBy: 'u2', createdAt: at },
    { userId: 'u2', companyId: 'co2', role: 'owner', createdAt: at },
    { companyId: 'co2', version: 1, ...box(), updatedAt: at, updatedBy: 'u2' });
  const signing = await PgSigningStore.connect(url, env);
  await signingSuite(signing, 'postgres');
  await signing.pool.end();
  await accounts.pool.end();
  await portal.pool.end();
} else console.log('--- postgres not run (set PG_TEST_DB)');
