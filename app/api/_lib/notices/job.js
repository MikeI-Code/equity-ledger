// @ts-check
// Delivery of notices: the hourly check run with the reminders (reminders.js), and the events other parts of the
// server emit. An event is written down first and sent from there, so a failed send or a restart loses nothing.
import { todayLocal, normalizeData } from '../../../src/model.js';
import { latestDue } from '../../../src/schedule.js';
import { loadKeys, decryptJson } from '../accounts/datakey.js';
import { createAccountStore } from '../accounts/store.js';
import { createStore } from '../portal/store.js';
import { reminderState } from '../reminders.js';
import { membersWith, sharedNotifier } from '../notify.js';
import { onEvent } from '../events.js';
import { keepNotices } from '../portal/outbox.js';
import { dueItems, offerNow, isFresh } from './due.js';
import { normalizeSettings, kindOf, MAILS } from './kinds.js';
import { noticeStore } from './store.js';
import { keptHolder } from '../../../src/corrections.js';
import { portalHolders, toHolder, toMembers, withAliases } from './deliver.js';
import { listAnnouncements, EMAIL_FOR_MS } from './announcements.js';
import { makeStatements } from './statements.js';
import { runSchedules } from './schedules.js';

/** An event nobody could be told about is dropped after this long. */
const EVENT_LIFE_MS = 7 * 86400000;
/** Events are gathered for a moment, so that the data they refer to is saved before it is read. */
const KICK_MS = 5000;

/**
 * Which email an event sends. Events not listed are sent elsewhere: vesting and window events are covered by the
 * daily check, report.ready and announcement.published by their own delivery, and exercise.requested, approved and
 * declined by notify.js from the portal routes.
 * @type {Record<string, string>}
 */
export const EVENT_MAILS = {
  'offer.sent': 'offerSent',
  'offer.reminder': 'offerReminder',
  'offer.expired': 'offerExpired',
  'offer.accepted': 'offerAccepted',
  'offer.declined': 'offerDeclined',
  'exercise.payment_due': 'paymentDue',
  'exercise.payment_reported': 'paymentReported',
  'exercise.completed': 'exerciseCompleted',
  'exercise.cancelled': 'exerciseCancelled',
  'cashout.requested': 'cashoutRequested',
  'cashout.decided': 'cashoutDecided',
};

/**
 * @typedef {Record<string, any>} Row
 * @typedef {{ accounts: any, portal: any, notify: any, env?: Record<string, string | undefined>, now?: number,
 *   log?: (...args: unknown[]) => void, stopped?: () => boolean, companyId?: string }} Job
 * @typedef {{ data: Row, people: Row[], today: string, now: number, keys: any }} Company
 */

const why = (/** @type {any} */ e) => e?.code || e?.name || 'error'; // never the message: it can quote company data

/**
 * The key under which an event is queued and later claimed. The daily check claims vesting, offers and windows
 * under the same subjects and stages, so an event and the check cannot both send one.
 * @param {import('../events.js').AppNotice} event
 * @param {string} today
 */
function stageOfEvent(event, today) {
  // an offer can be extended and run out again, so its expiry date is part of what was said
  if (event.kind === 'offer.sent' || event.kind === 'offer.expired') return String(event.data?.expiresOn || '');
  if (event.kind === 'offer.reminder') return `asked:${today}`;
  // a payment that did not arrive is asked for, and reported, again
  if (event.kind === 'exercise.payment_due' || event.kind === 'exercise.payment_reported') {
    return `${event.kind}:${today}`;
  }
  return event.kind;
}

/**
 * Writes an event down for delivery, if its kind is switched on.
 * @param {Pick<Job, 'accounts' | 'now'>} job
 * @param {import('../events.js').AppNotice} event
 * @returns {Promise<boolean>} whether there is now something to send
 */
export async function queueEvent({ accounts, now = Date.now() }, event) {
  const mail = EVENT_MAILS[event.kind];
  const { companyId, holderId = '', subject } = event;
  if (!mail || !companyId || !subject || !(await accounts.getCompany(companyId))) return false;
  const records = noticeStore(accounts);
  const settings = normalizeSettings(await records.get(companyId, 'settings', 'company'));
  if (!settings.on[MAILS[mail].kind]) return false;
  const today = todayLocal(new Date(now));
  const stage = stageOfEvent(event, today);
  const expiresOn = typeof event.data?.expiresOn === 'string' ? event.data.expiresOn : '';
  // an offer can be found expired long after it ran out; that is history, which is never mailed
  if (event.kind === 'offer.expired' && !isFresh(settings, 'offer', expiresOn, today)) return false;
  await records.put(companyId, 'event', `${event.kind}.${subject}`,
    { kind: event.kind, holderId, subject, stage, expiresOn, at: now });
  return true;
}

/**
 * Queues the notices still on portal rows: a change was written and the server stopped before anybody was told.
 * @param {Job} job
 */
async function collectLeft({ accounts, portal, companyId, log = console.error }) {
  for (const { value: row } of await portal.list('requests')) {
    if (!row.outbox?.length || (companyId && row.companyId !== companyId)) continue;
    const left = [];
    for (const pending of row.outbox) {
      const { at, ...event } = pending;
      try {
        await queueEvent({ accounts, now: at }, event);
      } catch (e) {
        log('[notices]', row.companyId, 'left over event not queued:', why(e));
        left.push(pending);
      }
    }
    await keepNotices(portal, row, left);
  }
}

/** Sends one queued event. -> whether it is finished with */
async function sendEvent(
  /** @type {import('./deliver.js').Delivery} */ d, /** @type {Company} */ c, /** @type {Row} */ event,
) {
  const mail = EVENT_MAILS[event.kind];
  const parts = [{ subject: event.subject, stage: event.stage }];
  if (kindOf(MAILS[mail].kind)?.to === 'team') {
    const admins = c.people.filter((m) => m.role === 'owner' || m.role === 'admin');
    const asker = keptHolder(c.data, event.holderId);
    const who = c.data.stakeholders?.find((/** @type {Row} */ s) => s.id === asker)?.name || '';
    const results = await toMembers(d, /** @type {any} */ (admins), { mail, parts, about: { who } });
    return !results.some((r) => r.outcome === 'failed' || r.outcome === 'busy');
  }
  let date = event.expiresOn;
  if (mail === 'offerSent' || mail === 'offerReminder') {
    // it may have been answered or have run out since
    const offer = offerNow(c.data, c.today, event.subject);
    if (offer && offer.status !== 'offered') return true;
    date ||= offer?.expiresOn || '';
  }
  const outcome = await toHolder(d, { mail, holderId: event.holderId, parts, about: { date } });
  // someone without a portal account yet may still get one while the event is young
  return !['failed', 'busy', 'no_account'].includes(outcome);
}

/** @param {import('./deliver.js').Delivery} d @param {Company} c */
async function sendEvents(d, c) {
  for (const event of await d.records.list(d.company.id, 'event')) {
    if (c.now - event.at > EVENT_LIFE_MS || await sendEvent(d, c, event)) {
      await d.records.del(d.company.id, 'event', `${event.kind}.${event.subject}`);
    }
  }
}

/** Vesting, offers and windows: one email per person, kind and date. @param {import('./deliver.js').Delivery} d
 * @param {Company} c */
async function sendDue(d, c) {
  const groups = new Map();
  for (const item of dueItems(c.data, c.today, d.settings)) {
    const key = JSON.stringify([item.holderId, item.mail, item.date || '']);
    if (!groups.has(key)) groups.set(key, { ...item, parts: [] });
    groups.get(key).parts.push({ subject: item.subject, stage: item.stage });
  }
  for (const g of groups.values()) {
    await toHolder(d, { mail: g.mail, holderId: g.holderId, parts: g.parts, about: { date: g.date || '' } });
  }
}

/** @param {import('./deliver.js').Delivery} d @param {Company} c */
async function sendStatements(d, c) {
  const { on, since, statement } = d.settings;
  if (!on.statement) return;
  const date = latestDue(statement, c.today);
  if (date < (since.statement || c.today)) return;
  const holderIds = await makeStatements({
    records: d.records, keys: c.keys, companyId: d.company.id, data: c.data, date,
    holderIds: [...d.holders.keys()],
  });
  for (const holderId of holderIds) {
    await toHolder(d, { mail: 'statement', holderId, parts: [{ subject: 'statement', stage: date }] });
  }
}

/** @param {import('./deliver.js').Delivery} d @param {Company} c */
async function sendAnnouncements(d, c) {
  if (!d.settings.on.announcement) return;
  const where = { records: d.records, keys: c.keys, companyId: d.company.id };
  for (const a of await listAnnouncements(where)) {
    if (a.status !== 'published' || !a.email || c.now - (a.publishedAt || 0) > EMAIL_FOR_MS) continue;
    for (const holderId of a.recipients) {
      await toHolder(d, { mail: 'announcement', holderId, parts: [{ subject: a.id, stage: '' }] });
    }
  }
}

/** Whether anything could be due, so that companies using none of this are never decrypted. */
async function quiet(/** @type {import('./deliver.js').Delivery} */ d) {
  const scans = ['vesting', 'offer', 'offer_reminder', 'window', 'statement', 'announcement'];
  if (scans.some((k) => d.settings.on[k])) return false;
  const waiting = await Promise.all(['event', 'schedule'].map((type) => d.records.list(d.company.id, type)));
  return waiting.every((list) => !list.length);
}

/**
 * Everything one company needs, each part on its own so that one that fails does not hold back the others.
 * @param {Job & { state: Row, records: import('./store.js').NoticeStore, fallback: string, clock: () => number }} job
 * @param {{ id: string, name: string }} company
 */
async function runCompany(job, company) {
  const { accounts, records, env = process.env, now = Date.now(), log = console.error } = job;
  const settings = normalizeSettings(await records.get(company.id, 'settings', 'company'));
  const prefs = await records.list(company.id, 'prefs');
  const d = {
    company, state: job.state, records, settings, notify: job.notify, holders: new Map(),
    optedOut: new Map(prefs.map((p) => [p.holderId, p.off])), clock: job.clock, log,
  };
  if (await quiet(d)) return;
  const record = await accounts.getData(company.id);
  if (!record) return;
  const keys = loadKeys(env);
  d.holders = await portalHolders(job.portal, company.id, job.fallback);
  const data = decryptJson(keys, company.id, record) || {};
  data.stakeholders ||= [];
  data.ledger ||= [];
  Object.assign(d, withAliases(data, d.holders, d.optedOut));
  const c = {
    keys, now, today: todayLocal(new Date(now)), data: normalizeData(data) || data,
    people: await membersWith(accounts, company.id, ['owner', 'admin', 'viewer']),
  };
  const parts = [sendEvents, sendDue, sendStatements, sendAnnouncements, runSchedules];
  for (const part of parts) {
    if (job.stopped?.()) return;
    try {
      await part(d, c);
    } catch (e) {
      log('[notices]', company.id, part.name, 'could not be checked:', why(e));
    }
  }
}

/**
 * One check: every company, or the one named.
 * @param {Job} job
 */
export async function runNotices(job) {
  const { accounts, notify, env = process.env, now = Date.now(), log = console.error } = job;
  if (!notify) return;
  const started = Date.now();
  const state = /** @type {Row} */ (reminderState(accounts));
  const fallback = env.PORTAL_DEFAULT_COMPANY_ID || (await accounts.firstCompanyId()) || '';
  const full = {
    ...job, state, records: noticeStore(accounts), fallback,
    clock: () => now + (Date.now() - started), // claim times move on during a long check
  };
  await collectLeft(job).catch((e) => log('[notices] rows not looked through:', why(e)));
  for (const company of await state.companies()) {
    if (job.stopped?.()) return;
    if (job.companyId && company.id !== job.companyId) continue;
    await runCompany(full, company).catch((e) => log('[notices]', company.id, 'skipped:', why(e)));
  }
}

/**
 * Subscribes to events and returns the check for the reminder timer to run. Does nothing while email is off.
 * @param {Record<string, string | undefined>} [env]
 * @param {{ notify?: any, accounts?: any, portal?: any, log?: (...args: unknown[]) => void, kickMs?: number }} [deps]
 */
export function startNotices(env = process.env, deps = {}) {
  const { notify = sharedNotifier(env), log = console.error, kickMs = KICK_MS } = deps;
  const stores = async () => ({
    accounts: deps.accounts || await createAccountStore(env), portal: deps.portal || await createStore(env),
  });
  let chain = Promise.resolve();
  let stopping = false;
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const run = (/** @type {{ now?: number }} */ options = {}) => {
    chain = chain.then(async () => {
      if (!stopping) await runNotices({ ...await stores(), notify, env, log, stopped: () => stopping, ...options });
    }).catch((e) => log('[notices] check failed:', why(e)));
    return chain;
  };
  const unsubscribe = notify ? onEvent(async (ctx, event) => {
    const { accounts } = await stores();
    // false says nothing will be sent (the kind is off), for the event list to tell the caller
    if (!(await queueEvent({ accounts, now: ctx?.now }, event))) return false;
    clearTimeout(timer);
    timer = setTimeout(() => run(), kickMs);
    timer.unref?.();
    return true;
  }) : () => {};
  return {
    run,
    stop: async () => {
      stopping = true;
      unsubscribe();
      clearTimeout(timer);
      await chain;
    },
  };
}
