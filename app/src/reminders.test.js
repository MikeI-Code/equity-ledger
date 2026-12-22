// node src/reminders.test.js : reminder emails: what is due, who gets it, never twice, and again after a failure.
// Set REMINDERS_TEST_DB=postgres://... to run the same checks on Postgres. That database is wiped: use an empty, throwaway one.
import { mkdtempSync, rmSync, writeFileSync, utimesSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReminders, startReminders } from '../api/_lib/reminders.js';
import { createNotifier } from '../api/_lib/notify.js';
import { MemoryAccountStore, JsonFileAccountStore, PgAccountStore } from '../api/_lib/accounts/store.js';
import { loadKeys, encryptJson } from '../api/_lib/accounts/datakey.js';
import { sampleCompany, promiseDraft, draftSetEntries } from './model.js';
let failed = 0;
const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? 'ok   ' : 'FAIL ') + msg + (ok ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)); if (!ok) failed++; };

const env = { DATA_ENCRYPTION_KEY: 'ab'.repeat(32), APP_ORIGIN: 'https://app.test' }, keys = loadKeys(env);
const dir = mkdtempSync(join(tmpdir(), 'reminders-test-'));
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime(); // local, like todayLocal()
let sent = [], logs = [], down = new Set();
const notify = createNotifier(env, { send: async (m) => { await new Promise((r) => setImmediate(r)); if (down.has(m.to)) throw new Error('mail is down'); sent.push(m); } });
const log = (...a) => logs.push(a.join(' '));
const take = () => sent.splice(0);

const SAMPLE = sampleCompany(); // ids are random per call, so copy one
const base = () => { const d = structuredClone(SAMPLE); d.ledger = d.ledger.filter((t) => !t.restricted && !t.vesting); d.packets = []; d.elections83b = []; d.promised = []; d.drafts = [];
  d.stakeholders.push({ id: 'adv', name: 'Ada Advisor', type: 'individual', relationship: 'advisor' }, { id: 'fay', name: 'Fay Founder', type: 'individual', relationship: 'founder' }); return d; };
const common = base().classes.find((c) => c.kind === 'common').id;
const issue = (id, date) => ({ id, type: 'issue', date, holderId: 'fay', classId: common, shares: 731942, price: 0.0137, restricted: { vestStart: date, months: 48, cliffMonths: 12, every: 1 } });
const promise = (id, agreedOn, extra = {}) => ({ id, holderId: 'adv', form: 'options', shares: 918273, agreedOn, waitMonths: 3, poolId: base().pools[0].id, months: 24, cliffMonths: 3, every: 1, ...extra });

async function suite(label, makeStore, freshKind) {
  console.log('--- ' + label);
  let n = 0;
  const setup = async () => {
    const store = await makeStore(), tag = `${label}-${Date.now()}-${++n}`;
    sent = []; logs = []; down = new Set();
    const person = async (who) => { const u = { id: `u-${who}-${tag}`, email: `${who}@x.test`.replace('@', `+${tag}@`), name: who }; await store.insertUser(u); return u; };
    const owner = await person('owner'), admin = await person('admin'), viewer = await person('viewer');
    const company = async (suffix, data, createdAt = 1000) => {
      const id = `co-${suffix}-${tag}`;
      await store.insertCompany({ id, name: 'Test Co', createdAt, createdBy: owner.id }, { userId: owner.id, companyId: id, role: 'owner', createdAt }, { companyId: id, version: 1, ...encryptJson(keys, id, data), updatedAt: createdAt, updatedBy: owner.id });
      await store.putMembership({ userId: admin.id, companyId: id, role: 'admin', createdAt });
      await store.putMembership({ userId: viewer.id, companyId: id, role: 'viewer', createdAt });
      return id;
    };
    let version = 1;
    const save = async (id, data) => { await store.casData(id, version, { companyId: id, version: version + 1, ...encryptJson(keys, id, data), updatedAt: 2000, updatedBy: owner.id }); version++; };
    const run = async (now, extra = {}) => { await runReminders({ store, notify, env: { ...env, ...extra }, now, log }); return take(); };
    return { store, owner, admin, company, save, run };
  };
  const subjects = (m) => [...new Set(m.map((x) => x.subject))].sort();

  // ---- ready to issue
  {
    const t = await setup(), d = base(), id = await t.company('a', d);
    await t.run(at(2027, 1, 1));
    d.promised = [promise('p1', '2026-11-30')]; await t.save(id, d);
    eq((await t.run(at(2027, 2, 27))).length, 0, 'nothing while the wait runs');
    let m = await t.run(at(2027, 2, 28));
    eq([m.map((x) => x.to).sort(), subjects(m)], [[t.admin.email, t.owner.email].sort(), ['Ready to issue: equity for Ada Advisor']], 'owners and admins, not viewers, on the day it ends');
    eq([/2027-02-28/.test(m[0].text), m[0].text.includes('https://app.test/#/waiting'), /918|273|ES-|\$/.test(JSON.stringify(m.map((x) => [x.subject, x.text])))], [true, true, false], 'name, date and link, no numbers');
    eq((await t.run(at(2027, 2, 28))).length + (await t.run(at(2027, 3, 1))).length, 0, 'never twice');
    eq((await t.store.getData(id)).version, 2, 'company data is not written');
  }
  // ---- issued, drafting and cancelled entries
  {
    const t = await setup(), d = base(), id = await t.company('b', d);
    await t.run(at(2027, 1, 1));
    d.promised = [promise('p-issued', '2026-11-30'), promise('p-draft', '2026-11-30'), promise('p-cancelled', '2026-11-30', { cancelledOn: '2027-01-02' })];
    const done = promiseDraft(d, d.promised[0], { id: 'ds1', price: 1 }); d.ledger.push(...draftSetEntries(d, done, '2027-03-01').map((e, i) => ({ id: 'tx' + i, ...e }))); Object.assign(done, { status: 'issued', issuedOn: '2027-03-01' });
    d.drafts = [done, promiseDraft(d, d.promised[1], { id: 'ds2', price: 1 })]; d.promised[0].draftId = 'ds1'; d.promised[1].draftId = 'ds2';
    await t.save(id, d);
    eq((await t.run(at(2027, 3, 2))).length, 0, 'issued, being drafted and cancelled: nothing');
  }
  // ---- 83(b)
  {
    const t = await setup(), d = base(), id = await t.company('c', d);
    await t.run(at(2027, 3, 1));
    d.ledger.push(issue('tx-r', '2027-03-01')); await t.save(id, d); // deadline 2027-03-31
    let m = await t.run(at(2027, 3, 2));
    eq([m.length, m[0].subject], [2, '83(b) election for Fay Founder: mail by 2027-03-31'], 'told when the issue is first seen');
    eq([/must mail it to the IRS by 2027-03-31\. That date can't be extended/.test(m[0].text), /731|942|0\.0137|CS-/.test(m[0].subject + m[0].text)], [true, false], 'it says to mail it, by when, with no numbers');
    eq((await t.run(at(2027, 3, 16))).length, 0, '15 days left: nothing more');
    eq((await t.run(at(2027, 3, 17))).length, 2, '14 days before');
    eq((await t.run(at(2027, 3, 27))).length, 0, 'not again');
    eq((await t.run(at(2027, 3, 28))).length, 2, '3 days before');
    eq((await t.run(at(2027, 3, 31))).length + (await t.run(at(2027, 4, 1))).length, 0, 'and nothing after');
  }
  {
    const t = await setup(), d = base(), id = await t.company('d', d);
    await t.run(at(2027, 3, 1));
    d.ledger.push(issue('tx-late', '2027-03-01')); await t.save(id, d);
    eq([(await t.run(at(2027, 3, 29))).length, (await t.run(at(2027, 3, 30))).length], [2, 0], 'several stages due at once: one email each, no earlier stage after it');
  }
  {
    const t = await setup(), d = base(), id = await t.company('e', d);
    await t.run(at(2027, 3, 1));
    d.ledger.push(issue('tx-cancel', '2027-03-01'), { id: 'x1', type: 'cancel_cert', date: '2027-03-02', certId: 'tx-cancel' },
      issue('tx-all', '2027-03-01'), { id: 'x2', type: 'repurchase', date: '2027-03-02', certId: 'tx-all' },
      issue('tx-filed', '2027-03-01'), issue('tx-no', '2027-03-01'), issue('tx-old', '2027-01-01'));
    d.elections83b = [{ id: 'e1', txId: 'tx-filed', filedOn: '2027-03-03' }, { id: 'e2', txId: 'tx-no', notNeeded: true }];
    await t.save(id, d);
    eq((await t.run(at(2027, 3, 5))).length, 0, 'cancelled, bought back, filed, not needed and past deadline: nothing');
    d.ledger.push(issue('tx-part', '2027-03-01'), { id: 'x3', type: 'repurchase', date: '2027-03-02', certId: 'tx-part', shares: 100 }); await t.save(id, d);
    eq((await t.run(at(2027, 3, 5))).length, 2, 'after a partial buy-back the rest still needs the election');
  }
  // ---- first check: what is still open is sent, what is over is not
  {
    const t = await setup(), d = base();
    d.promised = [promise('p-old', '2026-01-01')]; d.ledger.push(issue('tx-past', '2026-01-01'), issue('tx-near', '2027-03-01'));
    await t.company('f', d);
    const m = await t.run(at(2027, 3, 29));
    eq([m.length, subjects(m)], [4, ['83(b) election for Fay Founder: mail by 2027-03-31', 'Ready to issue: equity for Ada Advisor']], 'an open promise and a deadline 2 days off are sent at the first check, a past deadline is not');
    eq(m.some((x) => /can be issued from 2026-04-01/.test(x.text)), true, 'an old date reads right');
    eq((await t.run(at(2027, 3, 30))).length, 0, 'once');
  }
  {
    const t = await setup(), d = base(); d.ledger.push({ ...issue('tx-broken', '2027-01-01'), classId: 'no-such-class' });
    const id = await t.company('broken', d);
    await t.run(at(2027, 1, 2));
    d.promised = [promise('p1', '2026-11-30')]; await t.save(id, d);
    eq(subjects(await t.run(at(2027, 3, 1))), ['Ready to issue: equity for Ada Advisor'], 'a ledger that cannot be worked out does not silence the other reminders');
    eq(logs.some((l) => l.includes(id) && /83b could not be checked/.test(l)), true, 'and it is logged');
  }
  // ---- failure, retry, concurrency
  {
    const t = await setup(), d = base(), id = await t.company('h', d);
    await t.run(at(2027, 1, 1));
    d.promised = [promise('p1', '2026-11-30')]; await t.save(id, d);
    down = new Set([t.admin.email]);
    eq((await t.run(at(2027, 3, 1))).map((m) => m.to), [t.owner.email], 'one address fails');
    eq([logs.length, /mail is down/.test(logs[0]), /@|Ada/.test(logs[0])], [1, true, false], 'logged without names or addresses');
    down = new Set();
    eq((await t.run(at(2027, 3, 1, 13))).map((m) => m.to), [t.admin.email], 'retried for that person only');
    eq((await t.run(at(2027, 3, 1, 14))).length, 0, 'then done');
    d.promised.push(promise('p2', '2026-11-30')); await t.save(id, d);
    down = new Set([t.admin.email, t.owner.email]); eq((await t.run(at(2027, 3, 2))).length, 0, 'all fail'); down = new Set();
    await Promise.all([1, 2].map(() => runReminders({ store: t.store, notify, env, now: at(2027, 3, 2, 13), log })));
    eq(take().length, 2, 'two checks at once: each person gets one');
  }
  // ---- a process killed between claim and send, and a database that fails around a send
  {
    const t = await setup(), d = base(), id = await t.company('k', d);
    d.promised = [promise('p1', '2026-11-30')]; await t.save(id, d);
    let claimed; const hung = new Promise((r) => { claimed = r; });
    runReminders({ store: t.store, notify: { remind: () => { claimed(); return new Promise(() => {}); } }, env, now: at(2027, 3, 1), log }); // never finishes
    await hung;
    eq((await t.run(at(2027, 3, 1, 12) + 5 * 60000)).map((m) => m.to), [t.admin.email], 'killed mid-send: the person not reached yet gets it at once');
    eq((await t.run(at(2027, 3, 1, 13))).map((m) => m.to), [t.owner.email], 'and the unsent claim is taken again after it lapses');
    eq((await t.run(at(2027, 3, 1, 14))).length, 0, 'then done');
  }
  for (const [what, broken] of [['release', /^DELETE/], ['mark sent', /sent_at=EXCLUDED/]]) {
    const t = await setup(), d = base(), id = await t.company(what[0], d);
    d.promised = [promise('p1', '2026-11-30')]; await t.save(id, d);
    let fail = true; // the database fails once, at this step
    const store = Object.create(t.store);
    if (t.store.q) store.q = async (sql, p) => { const hit = what === 'release' ? broken.test(sql) : broken.test(sql) && p[4] !== ''; if (fail && hit) { fail = false; throw new Error('db down'); } return t.store.q(sql, p); };
    else { let writes = 0; store._changed = () => { if (fail && ++writes === 2) { fail = false; throw new Error('db down'); } t.store._changed(); }; }
    if (what === 'release') down = new Set([t.owner.email]);
    await runReminders({ store, notify, env, now: at(2027, 3, 1), log }); down = new Set();
    const first = take().map((m) => m.to);
    const later = (await t.run(at(2027, 3, 1, 13))).map((m) => m.to);
    if (t.store.q || what === 'release') eq(later.includes(t.owner.email), true, `${what} fails: the owner is tried again`);
    eq([first.length + later.length > 0, (await t.run(at(2027, 3, 1, 15))).length], [true, 0], `${what} fails: it settles`);
  }
  // ---- co-founder purchases not yet in the ledger
  {
    const t = await setup(), d = base(); d.ledger = [];
    const packet = (pid, date, extra = {}) => ({ id: pid, holderId: 'fay', shares: 731942, price: 0.0137, months: 48, cliff: 12, date, docs: {}, ...extra });
    d.packets = [packet('pk', '2027-03-01'), packet('pk-void', '2027-03-01', { voided: true }), packet('pk-mailed', '2027-03-01', { election83b: { mailedOn: '2027-03-02' } }), packet('pk-future', '2027-04-01'), packet('pk-old', '2027-01-01')];
    const id = await t.company('p', d);
    let m = await t.run(at(2027, 3, 5));
    eq([m.length, m[0]?.subject, m[0]?.text.includes('https://app.test/#/cofounder/pk'), /not recorded as issued/.test(m[0]?.text), /731|942|0\.0137/.test(m[0]?.text)], [2, '83(b) election for Fay Founder: mail by 2027-03-31', true, true, false], 'a packet with an empty ledger is reminded; voided, mailed, future and past ones are not');
    d.packets[0].txId = 'tx-pk'; d.ledger = [{ ...issue('tx-pk', '2027-03-01'), restricted: undefined, vesting: { months: 48, cliff: 12 } }]; await t.save(id, d);
    eq((await t.run(at(2027, 3, 6))).length, 0, 'issuing it does not send the same stage again');
    eq((await t.run(at(2027, 3, 17))).length, 2, 'the next stage still comes');
  }
  // ---- emails that would read the same
  {
    const t = await setup(), d = base(); d.ledger.push(issue('tx-1', '2027-03-01'), issue('tx-2', '2027-03-01'));
    d.promised = [promise('p1', '2026-11-30'), promise('p2', '2026-11-30')];
    await t.company('same', d);
    await Promise.all([1, 2].map(() => runReminders({ store: t.store, notify, env, now: at(2027, 3, 2), log })));
    eq(take().length, 4, 'two issues and two promises alike: one email of each per person, also with two checks at once');
    eq((await t.run(at(2027, 3, 3))).length, 0, 'and done');
  }
  // ---- an election tracked by hand on shares that are not restricted
  {
    const t = await setup(), d = base(); d.ledger.push({ ...issue('tx-plain', '2027-03-01'), restricted: undefined }); d.elections83b = [{ id: 'e1', txId: 'tx-plain' }];
    await t.company('m', d);
    const m = await t.run(at(2027, 3, 2));
    eq([m.length, /is tracking an 83\(b\) election for Fay Founder/.test(m[0]?.text), /restricted/.test(m[0]?.text)], [2, true, false], 'it does not claim restricted shares were issued');
  }
  // ---- backups (their own database on Postgres: they go to the first company)
  {
    await freshKind?.();
    const t = await setup(); await t.company('first', base(), 1);
    const marker = join(dir, `marker-${label}`), x = { BACKUP_MARKER_FILE: marker };
    const touch = (when) => { writeFileSync(marker, ''); utimesSync(marker, when / 1000, when / 1000); };
    touch(at(2027, 5, 1, 2));
    eq((await t.run(at(2027, 5, 2, 7), x)).length, 0, '29 hours old: fine, and no "running again" email');
    let m = await t.run(at(2027, 5, 2, 9), x);
    eq([m.map((y) => y.to), m[0]?.subject, /2027-05-01/.test(m[0]?.text), m[0]?.text.includes(dir)], [[t.owner.email], 'Equity Ledger backups are late', true, false], 'late: the owner only, without the path');
    eq((await t.run(at(2027, 5, 2, 23), x)).length, 0, 'once a day');
    eq((await t.run(at(2027, 5, 3, 9), x)).length, 1, 'again the next day');
    touch(at(2027, 5, 3, 10));
    down = new Set([t.owner.email]); eq((await t.run(at(2027, 5, 3, 11), x)).length, 0, 'recovery email fails'); down = new Set();
    eq((await t.run(at(2027, 5, 3, 12), x)).map((y) => y.subject), ['Equity Ledger backups are running again'], 'and is retried');
    eq((await t.run(at(2027, 5, 3, 13), x)).length, 0, 'once');
    rmSync(marker);
    m = await t.run(at(2027, 5, 6), x);
    eq([m.length, /No record/.test(m[0]?.text)], [1, true], 'a missing marker is late');
    touch(at(2027, 5, 6, 13)); eq((await t.run(at(2027, 5, 6, 14), x)).length, 1, 'a second recovery is reported too');
    eq((await t.run(at(2027, 5, 9))).length, 0, 'no marker file set: no backup emails');
  }
}

await suite('memory', async () => new MemoryAccountStore());
let files = 0;
await suite('file', async () => new JsonFileAccountStore(join(dir, `store-${++files}.json`)));
if (process.env.REMINDERS_TEST_DB) {
  const DB = process.env.REMINDERS_TEST_DB, pgEnv = { PGSSLMODE: process.env.PGSSLMODE };
  const one = await PgAccountStore.connect(DB, pgEnv), two = await PgAccountStore.connect(DB, pgEnv);
  const sql = fileURLToPathDir('../server/migrations/');
  for (const f of readdirSync(sql).filter((x) => x.endsWith('.sql')).sort()) for (let i = 0; i < 2; i++) await one.q(readFileSync(join(sql, f), 'utf8'));
  // this run wipes the database, so it refuses one that holds anything
  if ((await one.q('SELECT (SELECT count(*) FROM companies) + (SELECT count(*) FROM app_users) AS n')).rows[0].n !== '0') { console.error('FAIL REMINDERS_TEST_DB is not empty. Use a throwaway database.'); process.exit(1); }
  const clear = () => one.q('TRUNCATE companies, app_users CASCADE');
  await suite('postgres', async () => { await clear(); return one; }, clear);
  // two processes: separate pools on one database
  await clear(); sent = []; down = new Set();
  const owner = { id: 'u1', email: 'owner@x.test', name: 'o' }; await one.insertUser(owner);
  const d = base(); d.promised = [promise('p1', '2026-11-30')];
  await one.insertCompany({ id: 'c1', name: 'Test Co', createdAt: 1, createdBy: 'u1' }, { userId: 'u1', companyId: 'c1', role: 'owner', createdAt: 1 }, { companyId: 'c1', version: 1, ...encryptJson(keys, 'c1', d), updatedAt: 1, updatedBy: 'u1' });
  await Promise.all([one, two].map((store) => runReminders({ store, notify, env, now: at(2027, 3, 1), log })));
  eq(take().length, 1, 'two pools at once: one email');
  await one.q("UPDATE reminders_sent SET sent_at=NULL, claimed_at=$1 WHERE recipient<>''", [new Date(at(2027, 2, 1))]);
  await one.q("DELETE FROM reminders_sent WHERE recipient=''");
  await Promise.all([one, two].map((store) => runReminders({ store, notify, env, now: at(2027, 3, 1), log })));
  eq(take().length, 1, 'two pools after one stale claim: one of them takes it');
  await one.pool.end(); await two.pool.end();
} else console.log('--- postgres not run (set REMINDERS_TEST_DB)');

// ---- the timers
{
  const store = new MemoryAccountStore();
  let checks = 0; const counting = { ...store, d: store.d, _changed() {}, firstCompanyId: async () => { checks++; throw new Error('boom'); } };
  logs = [];
  const job = startReminders({ ...env, BACKUP_MARKER_FILE: join(dir, 'none') }, { notify, store: counting, firstMs: 1, everyMs: 5, log });
  await new Promise((r) => setTimeout(r, 40)); await job.stop(); const after = checks;
  await new Promise((r) => setTimeout(r, 20));
  eq([after > 1, checks === after, logs.length > 0], [true, true, true], 'it runs on start and again, survives a failure, and stops');
  await startReminders({}, { firstMs: 1, everyMs: 1 }).stop(); await runReminders({ store: null, notify: null });
  eq(createNotifier({}), null, 'email off: no job and nothing read');
}
rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);

function fileURLToPathDir(rel) { return decodeURIComponent(new URL(rel, import.meta.url).pathname); }
