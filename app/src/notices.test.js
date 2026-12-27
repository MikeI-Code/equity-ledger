// @ts-check
// node src/notices.test.js : which emails go out, to whom and never twice; announcements, statements, scheduled
// reports and events; and who may do what. Email is a fake: nothing is sent.
// Set NOTICES_TEST_DB=postgres://... to run the same checks on Postgres. That database is wiped: use an empty,
// throwaway one.
import { readdirSync, readFileSync } from 'node:fs';
import { handleAccount } from '../api/_lib/accounts.js';
import { MemoryAccountStore, PgAccountStore } from '../api/_lib/accounts/store.js';
import { loadKeys, encryptJson } from '../api/_lib/accounts/datakey.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { startSession } from '../api/_lib/portal/service.js';
import { startSession as accountSession } from '../api/_lib/accounts/service.js';
import { createNotifier } from '../api/_lib/notify.js';
import { emitEvent, onEvent } from '../api/_lib/events.js';
import { runNotices, startNotices, queueEvent } from '../api/_lib/notices/job.js';
import { noticeStore } from '../api/_lib/notices/store.js';
import { latestDue } from './schedule.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const same = (/** @type {unknown} */ a, /** @type {unknown} */ b, /** @type {string} */ m) =>
  assert(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)}`);

// ---------- dates that repeat ----------
same(latestDue({ frequency: 'daily' }, '2027-03-10'), '2027-03-10', 'daily is today');
same(latestDue({ frequency: 'weekly', weekday: 1 }, '2027-03-10'), '2027-03-08', 'weekly is the last Monday');
same(latestDue({ frequency: 'weekly', weekday: 3 }, '2027-03-10'), '2027-03-10', 'weekly counts today');
same(latestDue({ frequency: 'monthly', monthday: 31 }, '2027-03-10'), '2027-02-28', 'a short month ends sooner');
same(latestDue({ frequency: 'monthly', monthday: 31 }, '2027-03-31'), '2027-03-31', 'and the 31st counts');
same(latestDue({ frequency: 'quarterly', monthday: 1 }, '2027-03-10'), '2027-01-01', 'quarters start in January');
same(latestDue({ frequency: 'quarterly', monthday: 15 }, '2027-01-10'), '2026-10-15', 'the quarter before');
same(latestDue({ frequency: 'yearly', monthday: 1 }, '2027-03-10'), '2027-01-01', 'yearly is in January');

const env = { DATA_ENCRYPTION_KEY: 'cd'.repeat(32), APP_ORIGIN: 'https://app.test' };
const keys = loadKeys(env);
const at = (/** @type {string} */ day, hour = 12) => (
  new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`).getTime());

/** @type {{ to: string, subject: string, text: string }[]} */
let sent = [];
/** @type {{ to: string, subject: string, text: string }[]} */
const everySent = [];
let down = new Set();
const notify = createNotifier(env, /** @type {any} */ ({
  send: async (/** @type {{ to: string, subject: string, text: string }} */ m) => {
    await new Promise((r) => setImmediate(r));
    if (down.has(m.to)) throw new Error('mail is down');
    sent.push(m);
    everySent.push(m);
  },
}));
if (!notify) throw new Error('no notifier');
const take = () => sent.splice(0);
const tos = (/** @type {{ to: string }[]} */ mails) => mails.map((m) => m.to).sort();
/** @type {string[]} */
let logs = [];
const log = (/** @type {unknown[]} */ ...a) => logs.push(a.join(' '));

/** Unusual numbers, so that one that leaks into an email is found. */
const grant = (/** @type {string} */ id, /** @type {string} */ holderId, /** @type {object} */ extra = {}) => tx(
  id, 'grant', '2026-01-01', {
    label: id, holderId, poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 48917, strike: 1.3719,
    vestStart: '2026-01-01', months: 48, cliffMonths: 0, every: 1, ...extra,
  });

const COMPANY = () => company({
  stakeholders: [
    { id: 'ada', name: 'Ada Example', relationship: 'employee' },
    { id: 'bo', name: 'Bo Example', relationship: 'advisor' },
    { id: 'cy', name: 'Cy Example', relationship: 'employee' },
  ],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  fmvs: [{ id: 'f', date: '2026-01-01', value: 2.7183, classId: 'common' }],
  ledger: [
    tx('p', 'pool', '2025-01-01', { poolId: 'plan', shares: 500000 }),
    grant('g1', 'ada'),
    grant('g3', 'bo', { months: 12 }),
    tx('end', 'terminate', '2027-02-15', { grantId: 'g3' }),
  ],
});

/**
 * @param {any} accounts
 * @param {string} tag
 */
async function world(accounts, tag) {
  _resetLimiter();
  sent = [];
  logs = [];
  down = new Set();
  const portal = new MemoryStore();
  /** @type {Record<string, { id: string, email: string }>} */
  const users = {};
  const call = async (/** @type {string} */ who, /** @type {string} */ method, /** @type {string} */ path,
    /** @type {any} */ body = undefined, now = at('2027-03-01')) => {
    // a fresh session each time: the tests move the clock by months, and sessions end after 12 idle hours
    const session = users[who] && await accountSession(accounts, await accounts.getUser(users[who].id), now);
    const res = await handleAccount(new Request('https://app.test/api/account' + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        origin: 'https://app.test', 'content-type': 'application/json',
        ...(session ? { cookie: `account_session=${session.sessionId}` } : {}),
      },
    }), env, /** @type {any} */ ({ store: accounts, portalStore: portal, notify, now }));
    const out = await res.json();
    return { status: res.status, out };
  };
  for (const who of ['owner', 'admin', 'viewer', 'stranger']) {
    const email = `${who}-${tag}@example.test`;
    const account = { name: who, email, password: 'a long password' };
    let r = await call(who, 'POST', '/signup', account);
    if (r.out.needsCode) { // this server sends email, so everyone after the first shows the address is theirs
      const code = /\b\d{6}\b/.exec(take()[0].text)?.[0];
      r = await call(who, 'POST', '/signup', { ...account, code, codeTicket: r.out.ticket });
    }
    assert(r.status === 200, `${tag}: ${who} signs up`);
    users[who] = { id: r.out.user.id, email };
  }
  const now = at('2027-02-01');
  const id = (await call('owner', 'POST', '/companies', { name: 'Acme Test Inc.', data: COMPANY() }, now))
    .out.company.id;
  for (const role of ['admin', 'viewer']) {
    await accounts.putMembership({ userId: users[role].id, companyId: id, role, createdAt: now });
  }
  let version = 1;
  const addEntries = async (/** @type {any[]} */ entries, over = {}) => {
    const data = COMPANY();
    data.ledger.push(...entries);
    Object.assign(data, over);
    await accounts.casData(id, version, {
      companyId: id, version: version + 1, ...encryptJson(keys, id, data), updatedAt: 1, updatedBy: users.owner.id,
    });
    version++;
  };
  /** @type {Record<string, string>} */
  const holder = {};
  for (const who of ['ada', 'bo']) {
    holder[who] = `${who}-${tag}@holder.test`;
    await portal.put('accounts', holder[who], { holderId: who, email: holder[who], companyId: id, name: who },
      { holderId: who });
  }
  const run = async (/** @type {string} */ day, hour = 12) => {
    await runNotices({ accounts, portal, notify, env, now: at(day, hour), log, companyId: id });
    return take();
  };
  const co = `/companies/${id}/notices`;
  const settings = (/** @type {any} */ body, day = '2027-03-01') => (
    call('owner', 'PUT', co + '/settings', body, at(day)));
  const holderCall = async (/** @type {string} */ who, /** @type {string} */ path,
    /** @type {any} */ body = undefined) => {
    const session = await startSession(portal, await portal.get('accounts', holder[who]), Date.now());
    const res = await handlePortal(new Request('https://app.test/api/portal' + path, {
      method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        origin: 'https://app.test', 'content-type': 'application/json',
        cookie: `portal_session=${session.sessionId}`,
      },
    }), env, /** @type {any} */ ({ store: portal, accounts, notify: null }));
    return { status: res.status, out: await res.json() };
  };
  return { accounts, portal, users, id, co, call, run, settings, holder, addEntries, holderCall };
}

const HOLDER_KINDS = ['vesting', 'offer', 'offer_reminder', 'window', 'exercise', 'cashout', 'statement',
  'announcement'];
const all = (/** @type {boolean} */ on) => Object.fromEntries(HOLDER_KINDS.map((k) => [k, on]));
const subjects = (/** @type {{ subject: string }[]} */ mails) => mails.map((m) => m.subject).sort();

/** @param {() => Promise<any>} makeStore @param {string} label */
async function suite(makeStore, label) {
  console.log('--- ' + label);
  const tag = (/** @type {string} */ n) => `${label}-${n}-${Date.now()}`;

  // ---- off until switched on, and no history when it is
  {
    const w = await world(await makeStore(), tag('a'));
    const overview = (await w.call('owner', 'GET', w.co)).out;
    same(HOLDER_KINDS.map((k) => overview.settings.on[k]), HOLDER_KINDS.map(() => false), 'holder kinds start off');
    same((await w.run('2027-03-01')).length, 0, 'nothing is sent while off');
    same((await w.settings({ on: all(true), statement: { frequency: 'yearly' } })).status, 200, 'owner turns them on');
    const first = await w.run('2027-03-01');
    same(tos(first), [w.holder.ada], 'only what vests from the day it was switched on');
    assert(/vested/.test(first[0].subject), 'a vesting notice');
    same((await w.run('2027-03-01', 13)).length, 0, 'never twice');
    same((await w.run('2027-04-01')).length, 1, 'the next month');

    // ---- failure and retry, two checks at once
    down = new Set([w.holder.ada]);
    same((await w.run('2027-05-01')).filter((m) => m.to === w.holder.ada).length, 0, 'the send fails');
    assert(logs.some((l) => /vesting not sent: mail is down/.test(l)), 'and is logged without the address');
    assert(!logs.some((l) => l.includes('@')), 'no addresses in logs');
    down = new Set();
    same((await w.run('2027-05-01', 13)).filter((m) => m.to === w.holder.ada).length, 1, 'tried again');
    const job = { accounts: w.accounts, portal: w.portal, notify, env, log, companyId: w.id };
    await Promise.all([1, 2].map(() => runNotices({ ...job, now: at('2027-06-01') })));
    same(take().filter((m) => m.to === w.holder.ada && /vested/.test(m.subject)).length, 1, 'two checks, one email');
  }

  // ---- exercise window
  {
    const w = await world(await makeStore(), tag('w'));
    await w.settings({ on: { window: true } });
    same((await w.run('2027-04-15')).length, 0, 'more than 30 days before the window closes');
    const m = await w.run('2027-04-16');
    same([tos(m), /ends on 2027-05-16/.test(m[0]?.text)], [[w.holder.bo], true], '30 days before');
    same((await w.run('2027-04-17')).length, 0, 'once for that stage');
    same((await w.run('2027-05-09')).length, 1, '7 days before');
    same((await w.run('2027-05-15')).length, 1, '1 day before');
    same((await w.run('2027-05-17')).length, 0, 'nothing after it closed');
  }

  // ---- offers: sent, reminded, expired, and who has no portal account
  {
    const w = await world(await makeStore(), tag('o'));
    const offer = { offer: { status: 'offered', expiresOn: '2027-03-25' } };
    await w.addEntries([grant('g2', 'ada', { ...offer, date: '2027-03-05', recorded: '2027-03-05T12:00:00Z' }),
      grant('g4', 'cy', { ...offer, date: '2027-03-05', recorded: '2027-03-05T12:00:00Z' })]);
    await w.settings({ on: { offer: true, offer_reminder: true } });
    let m = await w.run('2027-03-07');
    same([tos(m), subjects(m)], [[w.holder.ada], ['Acme Test Inc. sent you an award offer']],
      'the offer is sent once, and not to someone with no portal account');
    assert(/by 2027-03-25/.test(m[0].text), 'with the date to answer by');
    same((await w.run('2027-03-08')).length, 0, 'once');
    m = await w.run('2027-03-18');
    same(subjects(m), ['Reminder: answer your award offer from Acme Test Inc.'], 'reminder 7 days before');
    same((await w.run('2027-03-23')).length, 1, 'and 2 days before');
    same((await w.run('2027-03-24')).length, 0, 'no more');
    same(subjects(await w.run('2027-03-26')), ['Your award offer from Acme Test Inc. expired'], 'expired');
    // extended, it is offered and expires afresh
    await w.addEntries([grant('g2', 'ada', {
      offer: { status: 'offered', expiresOn: '2027-04-02' }, date: '2027-03-05', recorded: '2027-03-05T12:00:00Z',
    })]);
    await w.run('2027-03-27');
    assert(subjects(await w.run('2027-04-03')).includes('Your award offer from Acme Test Inc. expired'),
      'an extended offer that runs out again is announced again');
    await w.portal.del('accounts', w.holder.ada);
    await w.addEntries([grant('g5', 'ada', {
      offer: { status: 'offered', expiresOn: '2027-04-25' }, date: '2027-04-05', recorded: '2027-04-05T12:00:00Z',
    })]);
    same((await w.run('2027-04-07')).length, 0, 'access that was removed gets nothing');
  }

  // ---- statements and holder choices
  {
    const w = await world(await makeStore(), tag('s'));
    await w.settings({ on: { statement: true, vesting: true }, statement: { frequency: 'monthly', monthday: 1 } });
    const choices = await w.holderCall('bo', '/me');
    same(choices.out.emailChoices.map((/** @type {any} */ c) => c.id), ['vesting', 'statement'], 'choices shown');
    same((await w.holderCall('bo', '/notices/choices', { off: ['statement', 'offer'] })).status, 200, 'bo opts out');
    const m = await w.run('2027-04-01');
    same(tos(m.filter((x) => /statement/.test(x.subject))), [w.holder.ada], 'a statement, except to who opted out');
    const mine = (await w.holderCall('ada', '/me')).out;
    same([mine.statements.length, mine.statements[0].asOf], [1, '2027-04-01'], 'the holder reads their statement');
    same(mine.statements[0].grants.map((/** @type {any} */ g) => g.label), ['g1'], 'and only their own grants');
    same((await w.run('2027-04-02')).filter((x) => /statement/.test(x.subject)).length, 0, 'once a period');
  }

  // ---- announcements
  {
    const w = await world(await makeStore(), tag('n'));
    const draft = { title: 'Annual meeting', body: 'We meet on the 12th. Budget 98765.', audience: { type: 'all' } };
    same((await w.call('viewer', 'POST', w.co + '/announcements', draft)).status, 403, 'a viewer cannot write one');
    same((await w.call('stranger', 'GET', w.co)).status, 404, 'a stranger cannot see the company');
    const id = (await w.call('admin', 'POST', w.co + '/announcements',
      { ...draft, audience: { type: 'relationship', values: ['employee'] } })).out.id;
    same((await w.holderCall('ada', '/me')).out.announcements.length, 0, 'a draft is not shown');
    const refused = await w.call('admin', 'POST', `${w.co}/announcements/${id}/publish`, { email: true });
    same([refused.status, refused.out.error.code], [400, 'kind_off'], 'no email while the kind is off');
    await w.settings({ on: { announcement: true } });
    same((await w.call('admin', 'POST', `${w.co}/announcements/${id}/publish`, { email: true })).out.count, 2,
      'published to the employees');
    const m = await w.run('2027-03-01', 14);
    same(tos(m), [w.holder.ada], 'emailed to the one with a portal account');
    assert(!/Annual meeting|98765/.test(m[0].subject + m[0].text), 'the email holds neither title nor text');
    same((await w.run('2027-03-01', 15)).length, 0, 'once');
    const listed = (await w.call('owner', 'GET', `${w.co}/announcements/${id}/recipients`)).out.recipients;
    same(listed.map((/** @type {any} */ r) => [r.holderId, r.status]),
      [['ada', 'sent'], ['cy', 'no portal account']], 'who it was sent to');
    same((await w.holderCall('ada', '/me')).out.announcements.map((/** @type {any} */ a) => a.title),
      ['Annual meeting'], 'on the portal');
    same((await w.holderCall('bo', '/me')).out.announcements.length, 0, 'not to someone outside the audience');
    same((await w.call('admin', 'POST', w.co + '/announcements', { ...draft, id })).status, 400,
      'a published one cannot be changed');
    await w.call('admin', 'POST', `${w.co}/announcements/${id}/withdraw`, {});
    same((await w.holderCall('ada', '/me')).out.announcements.length, 0, 'withdrawn');
  }

  // ---- preview and test
  {
    const w = await world(await makeStore(), tag('t'));
    const p = await w.call('owner', 'GET', w.co + '/preview?kind=vesting');
    assert(/vested/.test(p.out.subject), 'preview');
    same((await w.call('viewer', 'POST', w.co + '/test', { kind: 'vesting' })).status, 403, 'viewers cannot test');
    const r = await w.call('admin', 'POST', w.co + '/test', { kind: 'vesting', to: w.holder.ada });
    same([r.status, tos(take())], [200, [w.users.admin.email]], 'the test goes to the person asking only');
    same((await w.run('2027-03-01')).length, 0, 'and switches nothing on');
  }

  // ---- scheduled reports
  {
    const w = await world(await makeStore(), tag('r'));
    const body = {
      report: 'lib:captable-summary', frequency: 'weekly', weekday: 1,
      recipients: [w.users.viewer.id, w.users.admin.id],
    };
    same((await w.call('owner', 'POST', w.co + '/schedules', { ...body, recipients: [w.users.stranger.id] })).status,
      400, 'only members can be chosen');
    same((await w.call('viewer', 'POST', w.co + '/schedules', body)).status, 403, 'viewers cannot schedule');
    same((await w.call('owner', 'POST', w.co + '/schedules', body, at('2027-03-02'))).status, 200, 'scheduled');
    same((await w.run('2027-03-02')).length, 0, 'the Monday before it was made is not run');
    let m = await w.run('2027-03-08');
    same(tos(m), [w.users.admin.email, w.users.viewer.email].sort(), 'sent to both');
    assert(m[0].text.includes(`https://app.test/#/report-run?company=${w.id}&run=sch_`), 'a link, not a file');
    same((await w.run('2027-03-09')).length, 0, 'once a week');
    let overview = (await w.call('owner', 'GET', w.co, undefined, at('2027-03-09'))).out;
    const runId = overview.runs[0].id;
    same([overview.runs.length, overview.runs[0].status], [1, 'sent'], 'logged');
    const opened = await w.call('viewer', 'GET', `${w.co}/runs/${runId}`, undefined, at('2027-03-09'));
    same([opened.status, opened.out.period], [200, '2027-03-08'], 'a viewer opens the run');
    same((await w.call('stranger', 'GET', `${w.co}/runs/${runId}`)).status, 404, 'a stranger does not');

    await w.accounts.deleteMembership(w.users.viewer.id, w.id);
    m = await w.run('2027-03-15');
    same(tos(m), [w.users.admin.email, w.users.admin.email, w.users.owner.email].sort(),
      'the person who left gets nothing; owners and admins hear of it');
    assert(m.some((x) => /did not go out/.test(x.subject)), 'a failure notice');
    same((await w.run('2027-03-16')).length, 0, 'told once');

    await w.addEntries([], { customReports: [{ id: 'rep_x', base: 'captable-summary', name: 'Mine', opts: {} }] });
    await w.call('owner', 'POST', w.co + '/schedules',
      { report: 'saved:rep_x', frequency: 'daily', recipients: [w.users.admin.id] }, at('2027-03-17'));
    await w.addEntries([]);
    m = await w.run('2027-03-17');
    same(subjects(m), ['Acme Test Inc.: a scheduled report did not go out',
      'Acme Test Inc.: a scheduled report did not go out'], 'a deleted report fails and is reported');
    overview = (await w.call('owner', 'GET', w.co, undefined, at('2027-03-17'))).out;
    assert(overview.runs.some((/** @type {any} */ r) => r.error === 'The saved report no longer exists.'),
      'with the reason in the log');
  }

  // ---- events from the rest of the server
  {
    const w = await world(await makeStore(), tag('e'));
    const event = { kind: /** @type {const} */ ('exercise.payment_due'), companyId: w.id, holderId: 'ada',
      subject: 'xr_1', data: {} };
    same(await queueEvent({ accounts: w.accounts, now: at('2027-03-01') }, event), false, 'not queued while off');
    await w.settings({ on: { exercise: true, offer: true } });
    const job = startNotices(env, { notify, accounts: w.accounts, portal: w.portal, log, kickMs: 1 });
    await emitEvent({ now: at('2027-03-01') }, event);
    await emitEvent({ now: at('2027-03-01') }, event);
    await job.run({ now: at('2027-03-01') });
    same(subjects(take()), ['Acme Test Inc.: payment due for your exercise'], 'one email for one event');
    await emitEvent({ now: at('2027-03-01') }, event);
    await job.run({ now: at('2027-03-01') });
    same(take().length, 0, 'emitted again: not sent again');
    down = new Set([w.holder.ada]);
    await emitEvent({ now: at('2027-03-01') }, { ...event, subject: 'xr_2' });
    await job.run({ now: at('2027-03-01') });
    same((await noticeStore(w.accounts).list(w.id, 'event')).length, 1, 'a failed one stays queued');
    down = new Set();
    await job.run({ now: at('2027-03-02') });
    same([take().length, (await noticeStore(w.accounts).list(w.id, 'event')).length], [1, 0], 'and goes later');
    await emitEvent({ now: at('2027-03-02') }, { ...event, kind: 'exercise.payment_reported' });
    await job.run({ now: at('2027-03-02') });
    same(tos(take()), [w.users.admin.email, w.users.owner.email].sort(), 'payments reported go to the team');
    await emitEvent({ now: at('2027-03-03') }, { ...event, kind: 'exercise.payment_reported' });
    await job.run({ now: at('2027-03-03') });
    same(take().length, 2, 'reported again after being asked for again: told again');
    await job.stop();
    await emitEvent({}, { ...event, subject: 'xr_3' });
    same((await noticeStore(w.accounts).list(w.id, 'event')).length, 0, 'stopped listening');
  }
}

// a listener that fails does not fail the action
{
  const off = onEvent(() => {
    throw new Error('boom');
  });
  const quiet = console.error;
  console.error = () => {};
  await emitEvent({}, { kind: 'offer.sent', companyId: 'x', subject: 'y', data: {} });
  console.error = quiet;
  off();
  assert(true, 'a failing listener is contained');
}

await suite(async () => new MemoryAccountStore(), 'memory');
if (process.env.NOTICES_TEST_DB) {
  const db = await PgAccountStore.connect(process.env.NOTICES_TEST_DB, { PGSSLMODE: process.env.PGSSLMODE });
  const dir = new URL('../server/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    for (let i = 0; i < 2; i++) await db.q(readFileSync(new URL(f, dir), 'utf8'));
  }
  const n = (await db.q('SELECT (SELECT count(*) FROM companies) + (SELECT count(*) FROM app_users) AS n')).rows[0].n;
  if (n !== '0') {
    console.error('FAIL NOTICES_TEST_DB is not empty. Use a throwaway database.');
    process.exit(1);
  }
  await suite(async () => {
    await db.q('TRUNCATE companies, app_users CASCADE');
    return db;
  }, 'postgres');
  await db.pool.end();
} else console.log('--- postgres not run (set NOTICES_TEST_DB)');

// no email ever carried a share count, a price or a value
assert(everySent.length > 20, 'emails were checked');
assert(!everySent.some((m) => /48917|48,917|1\.37|2\.71|\$/.test(m.subject + m.text)), 'no figures in any email');
process.exit(process.exitCode || 0);
