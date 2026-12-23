// @ts-check
// Scheduled reports: any ready-made or saved report, daily, weekly or monthly, to named company members. The email
// holds a link, never the figures; every run is logged, and owners and admins are told when one does not go out.
import { findReport } from '../../../src/reportRef.js';
import { latestDue, REPORT_FREQUENCIES } from '../../../src/schedule.js';
import { AccountError } from '../accounts/service.js';
import { emitEvent } from '../events.js';
import { newId } from '../portal/crypto.js';
import { toMembers } from './deliver.js';

/** Runs kept in the log of each company. */
const KEEP_RUNS = 200;

/**
 * @typedef {Record<string, any>} Row
 * @typedef {{ id: string, name: string, report: string, frequency: 'daily' | 'weekly' | 'monthly', weekday: number,
 *   monthday: number, recipients: string[], createdAt: number, createdOn: string }} Schedule
 * @typedef {{ id: string, scheduleId: string, name: string, report: string, period: string, at: number,
 *   status: 'sent' | 'partial' | 'failed', final: boolean, error: string,
 *   results: { userId: string, status: string }[] }} Run
 */

/**
 * Who may be sent a report: decided again at the moment of sending. Restricted roles added later are refused here
 * until they are listed on purpose.
 * @param {{ role: string }} member
 */
export const mayViewReport = (member) => ['owner', 'admin', 'viewer'].includes(member.role);

const bad = (/** @type {string} */ message) => new AccountError(400, 'invalid_request', message);

/**
 * @param {any} input what the admin sent
 * @param {{ data: Row, members: Row[], today: string, now: number }} context
 * @returns {Schedule}
 */
export function newSchedule(input, { data, members, today, now }) {
  const report = findReport(data, input?.report);
  if (!report) throw bad('Choose a report.');
  const frequency = input.frequency;
  if (!REPORT_FREQUENCIES.includes(frequency)) throw bad('Choose daily, weekly or monthly.');
  const allowed = new Set(members.filter((m) => mayViewReport(/** @type {any} */ (m))).map((m) => m.userId));
  const recipients = [...new Set((input.recipients || []).map(String))];
  if (!recipients.length) throw bad('Choose at least one person to send it to.');
  if (!recipients.every((id) => allowed.has(id))) throw bad('A report can only go to members of this company.');
  const within = (/** @type {unknown} */ v, /** @type {number} */ low, /** @type {number} */ high) => {
    const n = Number(v ?? 1);
    if (!Number.isInteger(n) || n < low || n > high) throw bad('Choose a valid day.');
    return n;
  };
  return {
    id: newId('sch'), name: report.name, report: String(input.report), frequency,
    weekday: within(input.weekday, 0, 6), monthday: within(input.monthday, 1, 31),
    recipients: /** @type {string[]} */ (recipients), createdAt: now, createdOn: today,
  };
}

/** Drops the oldest runs. */
async function trim(/** @type {import('./deliver.js').Delivery} */ d) {
  const runs = await d.records.list(d.company.id, 'run');
  const old = runs.sort((a, b) => b.at - a.at).slice(KEEP_RUNS);
  for (const r of old) await d.records.del(d.company.id, 'run', r.id);
}

/** Why the report could not be produced, or '' when it can be. */
function problemOf(/** @type {Row} */ data, /** @type {Schedule} */ s, /** @type {string} */ period) {
  const report = findReport(data, s.report);
  if (!report) return 'The saved report no longer exists.';
  try {
    report.run(period);
    return '';
  } catch (e) {
    return 'The report could not be worked out from the company records.';
  }
}

/**
 * Sends one run to whoever is allowed to have it and has not had it yet.
 * @param {import('./deliver.js').Delivery} d
 * @param {Row[]} people the company's members now
 * @param {Schedule} s
 * @param {{ period: string, runId: string }} run
 */
async function send(d, people, s, { period, runId }) {
  const members = people.filter((m) => s.recipients.includes(m.userId) && mayViewReport(/** @type {any} */ (m)));
  const link = `${d.notify.links.app}/#/report-run?company=${encodeURIComponent(d.company.id)}&run=${runId}`;
  const sent = await toMembers(d, /** @type {any} */ (members), {
    mail: 'report', parts: [{ subject: s.id, stage: period }], about: { report: s.name, link },
  });
  const results = s.recipients.map((userId) => {
    const outcome = sent.find((r) => r.userId === userId)?.outcome;
    const status = !outcome ? 'no access' : outcome === 'done' ? 'sent' : outcome;
    return { userId, status };
  });
  return { results, final: !results.some((r) => r.status === 'failed' || r.status === 'busy') };
}

/** Tells owners and admins, once for each run. */
async function reportFailure(
  /** @type {import('./deliver.js').Delivery} */ d, /** @type {Row[]} */ people, /** @type {Run} */ run,
) {
  const admins = people.filter((m) => m.role === 'owner' || m.role === 'admin');
  await toMembers(d, /** @type {any} */ (admins), {
    mail: 'reportFailed', parts: [{ subject: run.scheduleId, stage: run.period }],
    about: { report: run.name, date: run.period },
  });
}

/**
 * Runs what has fallen due. A period missed while the server was off is run once, not once for each day missed.
 * @param {import('./deliver.js').Delivery} d
 * @param {{ data: Row, people: Row[], today: string }} company
 */
export async function runSchedules(d, { data, people, today }) {
  if (!d.settings.on.report) return;
  for (const s of /** @type {Schedule[]} */ (await d.records.list(d.company.id, 'schedule'))) {
    const period = latestDue(s, today);
    const since = d.settings.since.report || '';
    if (period < s.createdOn || period < since) continue;
    const runId = `${s.id}.${period}`;
    if ((await d.records.get(d.company.id, 'run', runId))?.final) continue;
    const error = problemOf(data, s, period);
    const { results, final } = error ? { results: [], final: true } : await send(d, people, s, { period, runId });
    if (results.some((r) => r.status === 'busy')) continue; // another check is doing this run
    const ok = results.filter((r) => r.status === 'sent').length;
    /** @type {Run['status']} */
    const status = ok && ok === results.length ? 'sent' : ok ? 'partial' : 'failed';
    const run = {
      id: runId, scheduleId: s.id, name: s.name, report: s.report, period, at: d.clock(), status, final, error,
      results,
    };
    await d.records.put(d.company.id, 'run', runId, run);
    if (status !== 'sent') await reportFailure(d, people, run);
    if (ok) await emitEvent({}, { kind: 'report.ready', companyId: d.company.id, subject: runId, data: {} });
    await trim(d);
  }
}
