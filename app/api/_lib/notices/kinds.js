// @ts-check
// The kinds of email a company can switch on or off, their settings, and what each email says. No email carries a
// share count, price or value: it says that something is ready and links to the app.
import { STATEMENT_FREQUENCIES } from '../../../src/schedule.js';

/**
 * `to` is who gets it; `optional` kinds can also be switched off by each holder. Kinds that are new to holders are
 * off until an admin turns them on. The two exercise kinds that are on were already being sent.
 * @typedef {{ id: string, label: string, to: 'holders' | 'team', on: boolean, optional?: boolean }} Kind
 */

/** @type {Kind[]} */
export const KINDS = [
  { id: 'vesting', label: 'Vesting notices', to: 'holders', on: false, optional: true },
  { id: 'offer', label: 'Award offers: sent and expired', to: 'holders', on: false },
  { id: 'offer_reminder', label: 'Reminders to answer an offer', to: 'holders', on: false, optional: true },
  { id: 'window', label: 'Exercise window closing', to: 'holders', on: false, optional: true },
  { id: 'exercise', label: 'Exercise status: payment due, completed, cancelled', to: 'holders', on: false },
  { id: 'cashout', label: 'Cash-out decisions', to: 'holders', on: false },
  { id: 'statement', label: 'Equity statement on a schedule', to: 'holders', on: false, optional: true },
  { id: 'announcement', label: 'Company announcements', to: 'holders', on: false, optional: true },
  { id: 'exercise_answer', label: 'Answer to an exercise request', to: 'holders', on: true },
  { id: 'exercise_asked', label: 'A holder asked to exercise', to: 'team', on: true },
  { id: 'team', label: 'Offer answers, payments and cash-out requests', to: 'team', on: true },
  { id: 'report', label: 'Scheduled reports', to: 'team', on: true },
];
export const kindOf = (/** @type {string} */ id) => KINDS.find((k) => k.id === id);

/**
 * @typedef {object} Settings
 * @property {Record<string, boolean>} on by kind
 * @property {Record<string, string>} since by kind, the day it was last switched on: nothing earlier is sent
 * @property {number[]} offerDays days before an offer expires
 * @property {number[]} windowDays days before an exercise window closes
 * @property {{ frequency: 'monthly' | 'quarterly' | 'yearly', monthday: number }} statement
 */

/**
 * @param {unknown} value
 * @param {number[]} fallback
 * @returns {number[]} up to five different whole days from 1 to 90, most urgent first
 */
function dayList(value, fallback) {
  const given = Array.isArray(value) ? value : String(value ?? '').split(',');
  const days = [...new Set(given.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 90))];
  return days.length ? days.slice(0, 5).sort((a, b) => a - b) : fallback;
}

/**
 * Stored or submitted settings with every gap filled in.
 * @param {any} [stored]
 * @returns {Settings}
 */
export function normalizeSettings(stored) {
  const statement = stored?.statement || {};
  const monthday = Number(statement.monthday);
  return {
    on: Object.fromEntries(KINDS.map((k) => [k.id, typeof stored?.on?.[k.id] === 'boolean' ? stored.on[k.id] : k.on])),
    since: { ...stored?.since },
    offerDays: dayList(stored?.offerDays, [2, 7]),
    windowDays: dayList(stored?.windowDays, [1, 7, 30]),
    statement: {
      frequency: /** @type {Settings['statement']['frequency']} */ (
        STATEMENT_FREQUENCIES.includes(statement.frequency) ? statement.frequency : 'quarterly'),
      monthday: Number.isInteger(monthday) && monthday >= 1 && monthday <= 28 ? monthday : 1,
    },
  };
}

/**
 * The settings after an admin's change. A kind that goes from off to on starts counting from `today`.
 * @param {Settings} before
 * @param {any} change
 * @param {string} today
 * @returns {Settings}
 */
export function changedSettings(before, change, today) {
  const after = normalizeSettings({ ...before, ...change, on: { ...before.on, ...change?.on }, since: before.since });
  for (const { id } of KINDS) if (after.on[id] && !before.on[id]) after.since[id] = today;
  return after;
}

/**
 * @typedef {{ company: string, app: string, portal: string, date?: string, who?: string, report?: string,
 *   link?: string }} About
 */

/** @param {About} x */
const choose = (x) => `\n\nChoose which emails you get on your holder page: ${x.portal}`;
const by = (/** @type {string | undefined} */ date) => (date ? ` by ${date}` : '');

/** @type {Record<string, { kind: string, text: (x: About) => [string, string] }>} */
export const MAILS = {
  vesting: { kind: 'vesting', text: (x) => [`${x.company}: some of your equity has vested`,
    `Some of your equity in ${x.company} has vested. Sign in to see it: ${x.portal}${choose(x)}`] },
  offerSent: { kind: 'offer', text: (x) => [`${x.company} sent you an award offer`,
    `${x.company} sent you an award offer. Sign in to read it and answer${by(x.date)}: ${x.portal}`] },
  offerExpired: { kind: 'offer', text: (x) => [`Your award offer from ${x.company} expired`,
    `An award offer from ${x.company} was not answered in time and has expired.\n\nSign in to see it: ${x.portal}`] },
  offerReminder: { kind: 'offer_reminder', text: (x) => [`Reminder: answer your award offer from ${x.company}`,
    `An award offer from ${x.company} is waiting for your answer${by(x.date)}.\n\n` +
    `Sign in to read and answer it: ${x.portal}${choose(x)}`] },
  window: { kind: 'window', text: (x) => [`${x.company}: your exercise window is closing`,
    `The time to exercise vested options in ${x.company} ends${x.date ? ` on ${x.date}` : ' soon'}. ` +
    `After that they lapse.\n\nSign in to see them: ${x.portal}${choose(x)}`] },
  statement: { kind: 'statement', text: (x) => [`Your equity statement from ${x.company} is ready`,
    `Your equity statement from ${x.company} is ready. Sign in to read it: ${x.portal}${choose(x)}`] },
  announcement: { kind: 'announcement', text: (x) => [`${x.company} posted an announcement`,
    `${x.company} posted an announcement. Sign in to read it: ${x.portal}${choose(x)}`] },
  paymentDue: { kind: 'exercise', text: (x) => [`${x.company}: payment due for your exercise`,
    `A payment is due for your exercise request at ${x.company}.\n\nSign in for the details: ${x.portal}`] },
  exerciseCompleted: { kind: 'exercise', text: (x) => [`${x.company}: your exercise is complete`,
    `Your exercise at ${x.company} is complete.\n\nSign in to see it: ${x.portal}`] },
  exerciseCancelled: { kind: 'exercise', text: (x) => [`${x.company}: your exercise request was cancelled`,
    `An exercise request of yours at ${x.company} was cancelled.\n\nSign in for the details: ${x.portal}`] },
  cashoutDecided: { kind: 'cashout', text: (x) => [`${x.company} answered your cash-out request`,
    `${x.company} decided on your cash-out request.\n\nSign in for the details: ${x.portal}`] },
  offerAccepted: { kind: 'team', text: (x) => [`${x.who} accepted an award offer`,
    `${x.who} accepted an award offer from ${x.company}.\n\nReview: ${x.app}/#/grants`] },
  offerDeclined: { kind: 'team', text: (x) => [`${x.who} declined an award offer`,
    `${x.who} declined an award offer from ${x.company}.\n\nReview: ${x.app}/#/grants`] },
  paymentReported: { kind: 'team', text: (x) => [`${x.who} reported a payment`,
    `${x.who} reported a payment for an exercise in ${x.company}.\n\nReview: ${x.app}/#/portal`] },
  cashoutRequested: { kind: 'team', text: (x) => [`${x.who} asked for a cash-out`,
    `${x.who} sent a cash-out request to ${x.company}.\n\nReview: ${x.app}/#/portal`] },
  report: { kind: 'report', text: (x) => [`${x.company}: your scheduled report is ready`,
    `The report "${x.report}" for ${x.company} is ready. Sign in to read it: ${x.link}`] },
  reportFailed: { kind: 'report', text: (x) => [`${x.company}: a scheduled report did not go out`,
    `The report "${x.report}" for ${x.company} could not be delivered to everyone on ${x.date}.\n\n` +
    `See the run log: ${x.app}/#/notices?tab=reports`] },
};

const oneLine = (/** @type {unknown} */ s, fallback = '') =>
  String(s ?? '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, 100) || fallback;

/**
 * @param {string} mail a key of MAILS
 * @param {About} about
 * @returns {{ subject: string, text: string }}
 */
export function compose(mail, about) {
  const [subject, text] = MAILS[mail].text({
    ...about, company: oneLine(about.company, 'the company'), who: oneLine(about.who, 'Someone'),
    report: oneLine(about.report, 'report'),
  });
  return { subject, text };
}
