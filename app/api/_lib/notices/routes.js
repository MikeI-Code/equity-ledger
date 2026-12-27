// @ts-check
// The account API's /companies/:id/notices routes. Settings, announcements and schedules are for owners and admins;
// opening a report that was sent is for anyone who may view it. A test email only ever goes to the person asking.
import { todayLocal, normalizeData } from '../../../src/model.js';
import { decryptJson } from '../accounts/datakey.js';
import { AccountError, audit, requireRole } from '../accounts/service.js';
import { emitEvent } from '../events.js';
import { limited } from '../portal.js';
import { reminderState } from '../reminders.js';
import { KINDS, MAILS, compose, normalizeSettings, changedSettings } from './kinds.js';
import { noticeStore } from './store.js';
import { portalHolders, withAliases } from './deliver.js';
import {
  listAnnouncements, getAnnouncement, saveDraft, publish, withdraw, removeDraft, recipientList, audienceIds,
} from './announcements.js';
import { mayViewReport, newSchedule } from './schedules.js';

/**
 * @typedef {Record<string, any>} Row
 * @typedef {{ method: string, path: string, body: Row, query: URLSearchParams, auth: Row, companyId: string,
 *   accounts: any, keys: any, portal: () => Promise<any>, env: Record<string, string | undefined>, now: number,
 *   notify: any }} Call
 * @typedef {Call & { records: import('./store.js').NoticeStore, today: string,
 *   where: import('./announcements.js').Where }} Request
 */

const WRITE = ['owner', 'admin'];
const bad = (/** @type {string} */ message, code = 'invalid_request') => new AccountError(400, code, message);

/** @returns {Promise<Row>} */
async function companyData(/** @type {Request} */ r) {
  const record = await r.accounts.getData(r.companyId);
  const data = (record && decryptJson(r.keys, r.companyId, record)) || {};
  data.stakeholders ||= [];
  data.ledger ||= [];
  return normalizeData(data) || data;
}

const settingsOf = async (/** @type {Request} */ r) => (
  normalizeSettings(await r.records.get(r.companyId, 'settings', 'company')));

const logged = (/** @type {Request} */ r, /** @type {string} */ action, /** @type {Row} */ detail = {}) => (
  audit(r.accounts, { companyId: r.companyId, userId: r.auth.user.id, action, detail }, r.now));

/** Everything the admin page shows. */
async function overview(/** @type {Request} */ r) {
  const data = await companyData(r);
  const members = (await r.accounts.listMembers(r.companyId))
    .filter((/** @type {{ role: string }} */ m) => mayViewReport(m));
  const announcements = await listAnnouncements(r.where);
  const runs = await r.records.list(r.companyId, 'run');
  return {
    emailOn: !!r.notify,
    kinds: KINDS,
    settings: await settingsOf(r),
    members: members.map((/** @type {Row} */ m) => ({ userId: m.userId, name: m.name || m.email, role: m.role })),
    announcements: announcements.map(({ recipients, ...a }) => ({ ...a, count: recipients.length })),
    schedules: await r.records.list(r.companyId, 'schedule'),
    runs: runs.sort((a, b) => b.at - a.at).slice(0, 50),
    stakeholders: data.stakeholders.length,
  };
}

/** The email of a kind as it would read, with a made-up date. */
async function preview(/** @type {Request} */ r, /** @type {string} */ kind, /** @type {string} */ companyName) {
  const mail = Object.keys(MAILS).find((key) => MAILS[key].kind === kind);
  // the two exercise emails that notify.js writes itself have no preview here
  if (!mail) throw bad('There is no preview for that email.');
  const links = r.notify?.links || { app: 'https://your-app', portal: 'https://your-app/portal.html' };
  return compose(mail, {
    ...links, company: companyName, date: r.today, who: 'Ada Example', report: 'Ownership summary',
    link: `${links.app}/#/report-run`,
  });
}

/** @param {Request} r */
async function sendTest(r) {
  if (!r.notify) throw bad('Email is not set up on this server.', 'email_off');
  if (limited('notice-test:' + r.auth.user.id, 10, 600000, r.now)) {
    throw new AccountError(429, 'rate_limited', 'Too many test emails. Wait a few minutes.');
  }
  const { subject, text } = await preview(r, String(r.body.kind), 'Your company');
  try {
    await r.notify.send(r.auth.user.email, `Test: ${subject}`, text);
  } catch (e) {
    throw new AccountError(502, 'not_sent', 'The test email could not be sent. Check the email settings.');
  }
  return { ok: true, to: r.auth.user.email };
}

/** @param {Request} r */
async function saveSettings(r) {
  const settings = changedSettings(await settingsOf(r), r.body, r.today);
  await r.records.put(r.companyId, 'settings', 'company', settings);
  const on = Object.keys(settings.on).filter((k) => settings.on[k]);
  await logged(r, 'notices.settings', { on });
  return { settings };
}

/** @param {Request} r */
async function publishAnnouncement(r, /** @type {string} */ id) {
  const email = r.body.email === true;
  if (email && !r.notify) throw bad('Email is not set up on this server.', 'email_off');
  if (email && !(await settingsOf(r)).on.announcement) {
    throw bad('Announcement emails are switched off. Turn them on under Emails first.', 'kind_off');
  }
  const a = await publish(r.where, id, { data: await companyData(r), email, now: r.now });
  await logged(r, 'notices.announcement_published', { id, recipients: a.recipients.length, email });
  await emitEvent({ now: r.now }, { kind: 'announcement.published', companyId: r.companyId, subject: id, data: {} });
  return { id, count: a.recipients.length };
}

/** @param {Request} r */
async function announcementRecipients(r, /** @type {string} */ id) {
  const a = await getAnnouncement(r.where, id);
  const data = await companyData(r);
  const fallback = r.env.PORTAL_DEFAULT_COMPANY_ID || (await r.accounts.firstCompanyId()) || '';
  const prefs = await r.records.list(r.companyId, 'prefs');
  const listed = a.status === 'draft' ? { ...a, recipients: audienceIds(data, a.audience), email: true } : a;
  return {
    recipients: await recipientList({
      where: r.where, a: listed, data, state: reminderState(r.accounts),
      ...withAliases(data, await portalHolders(await r.portal(), r.companyId, fallback),
        new Map(prefs.map((p) => [p.holderId, p.off]))),
    }),
  };
}

/** @param {Request} r */
async function createSchedule(r) {
  if ((await r.records.list(r.companyId, 'schedule')).length >= 50) throw bad('There are too many schedules.');
  const schedule = newSchedule(r.body, {
    data: await companyData(r), members: await r.accounts.listMembers(r.companyId), today: r.today, now: r.now,
  });
  await r.records.put(r.companyId, 'schedule', schedule.id, schedule);
  await logged(r, 'notices.schedule_created', { id: schedule.id, recipients: schedule.recipients.length });
  return { schedule };
}

/** One run, for the page its email links to. @param {Request} r */
async function openRun(r, /** @type {string} */ id) {
  const run = await r.records.get(r.companyId, 'run', id);
  if (!run) throw new AccountError(404, 'not_found', 'That report run was not found.');
  const company = await r.accounts.getCompany(r.companyId);
  return { company: company.name, name: run.name, report: run.report, period: run.period };
}

/** @type {[string, RegExp, string[], (r: Request, id: string) => Promise<unknown>][]} */
const ROUTES = [
  ['GET', /^$/, WRITE, overview],
  ['GET', /^\/preview$/, WRITE, async (r) => preview(r, r.query.get('kind') || '', (await r.accounts.getCompany(r.companyId)).name)],
  ['POST', /^\/test$/, WRITE, sendTest],
  ['PUT', /^\/settings$/, WRITE, saveSettings],
  ['POST', /^\/announcements$/, WRITE, async (r) => ({ id: (await saveDraft(r.where, r.body, r.now)).id })],
  ['POST', /^\/announcements\/([\w-]+)\/publish$/, WRITE, publishAnnouncement],
  ['POST', /^\/announcements\/([\w-]+)\/withdraw$/, WRITE, async (r, id) => {
    await withdraw(r.where, id);
    await logged(r, 'notices.announcement_withdrawn', { id });
    return { ok: true };
  }],
  ['DELETE', /^\/announcements\/([\w-]+)$/, WRITE, async (r, id) => {
    await removeDraft(r.where, id);
    return { ok: true };
  }],
  ['GET', /^\/announcements\/([\w-]+)\/recipients$/, WRITE, announcementRecipients],
  ['POST', /^\/schedules$/, WRITE, createSchedule],
  ['DELETE', /^\/schedules\/([\w-]+)$/, WRITE, async (r, id) => {
    await r.records.del(r.companyId, 'schedule', id);
    await logged(r, 'notices.schedule_removed', { id });
    return { ok: true };
  }],
  ['GET', /^\/runs\/([\w.-]+)$/, ['owner', 'admin', 'viewer'], openRun],
];

/**
 * @param {Call} call `path` is what follows /notices
 * @returns {Promise<unknown>} the answer, or null when there is no such route
 */
export async function handleNotices(call) {
  for (const [method, pattern, roles, handler] of ROUTES) {
    const match = method === call.method ? pattern.exec(call.path) : null;
    if (!match) continue;
    await requireRole(call.accounts, call.auth.user.id, call.companyId, roles);
    const records = noticeStore(call.accounts);
    const where = { records, keys: call.keys, companyId: call.companyId };
    return handler({ ...call, records, where, today: todayLocal(new Date(call.now)) }, match[1]);
  }
  return null;
}
