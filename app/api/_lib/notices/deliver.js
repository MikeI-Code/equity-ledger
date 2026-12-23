// @ts-check
// Sending once. Every email is claimed in reminders_sent (the table and rules of reminders.js) before it goes and
// marked once it has; a failed send releases the claim, so the next check tries again.
import { sameHolder } from '../../../src/corrections.js';
import { compose, kindOf, MAILS } from './kinds.js';

/**
 * @typedef {Record<string, any>} Row
 * @typedef {'sent' | 'done' | 'busy' | 'failed' | 'off' | 'opted_out' | 'no_account'} Outcome
 * done: sent earlier. busy: another check is sending it. failed: will be tried again.
 *
 * @typedef {object} Delivery one company, one check
 * @property {{ id: string, name: string }} company
 * @property {Row} state reminderState(store) from reminders.js
 * @property {import('./store.js').NoticeStore} records
 * @property {import('./kinds.js').Settings} settings
 * @property {{ send: (to: string, subject: string, text: string) => Promise<void>, links: { app: string,
 *   portal: string } }} notify
 * @property {Map<string, string>} holders holder id to the email of their portal account
 * @property {Map<string, string[]>} optedOut holder id to the kinds they switched off
 * @property {() => number} clock
 * @property {(...args: unknown[]) => void} log
 */

/**
 * The claim of one email.
 * @param {string} companyId
 * @param {string} mail
 * @param {{ subject: string, stage: string }} about
 * @param {string} recipient holder id or user id
 */
export const claimKey = (companyId, mail, { subject, stage }, recipient) =>
  [companyId, 'notice:' + mail, subject, stage, recipient];

/**
 * One email that covers every part not yet sent to this person.
 * @param {Delivery} d
 * @param {{ mail: string, parts: { subject: string, stage: string }[], recipient: string, email: string,
 *   about?: Record<string, string> }} message
 * @returns {Promise<Outcome>}
 */
export async function sendOnce(d, { mail, parts, recipient, email, about = {} }) {
  const mine = [];
  let busy = false;
  for (const part of parts) {
    const key = claimKey(d.company.id, mail, part, recipient);
    const got = await d.state.claim(key, d.clock());
    if (got === 'taken') mine.push(key);
    busy ||= got === 'busy';
  }
  if (!mine.length) return busy ? 'busy' : 'done';
  const { subject, text } = compose(mail, { ...d.notify.links, company: d.company.name, ...about });
  /** @type {Outcome} */
  let outcome = 'sent';
  try {
    await d.notify.send(email, subject, text);
  } catch (e) {
    outcome = 'failed';
    d.log('[notices]', d.company.id, mail, 'not sent:', /** @type {Error} */ (e).message);
  }
  if (outcome === 'sent') for (const key of mine) await d.state.sent(key, d.clock());
  else for (const key of mine) await d.state.release(key);
  const entry = { mail, recipient, status: outcome, at: d.clock() };
  await d.records.put(d.company.id, 'log', `${mail}.${recipient}.${parts[0].subject}.${parts[0].stage}`, entry);
  return outcome;
}

/**
 * To one holder, if the kind is on, they have a portal account and they have not switched it off.
 * @param {Delivery} d
 * @param {{ mail: string, holderId: string, parts: { subject: string, stage: string }[],
 *   about?: Record<string, string> }} message
 * @returns {Promise<Outcome>}
 */
export async function toHolder(d, { mail, holderId, parts, about }) {
  const kind = /** @type {import('./kinds.js').Kind} */ (kindOf(MAILS[mail].kind));
  if (!d.settings.on[kind.id]) return 'off';
  if (kind.optional && d.optedOut.get(holderId)?.includes(kind.id)) return 'opted_out';
  const email = d.holders.get(holderId);
  if (!email) return 'no_account';
  return sendOnce(d, { mail, parts, recipient: holderId, email, about });
}

/**
 * To each of some company members.
 * @param {Delivery} d
 * @param {{ userId: string, email: string }[]} members
 * @param {{ mail: string, parts: { subject: string, stage: string }[], about?: Record<string, string> }} message
 * @returns {Promise<{ userId: string, outcome: Outcome }[]>}
 */
export async function toMembers(d, members, { mail, parts, about }) {
  if (!d.settings.on[MAILS[mail].kind]) return members.map((m) => ({ userId: m.userId, outcome: 'off' }));
  const results = [];
  for (const m of members) {
    const outcome = await sendOnce(d, { mail, parts, recipient: m.userId, email: m.email, about });
    results.push({ userId: m.userId, outcome });
  }
  return results;
}

/**
 * The portal accounts of a company's stakeholders: the only addresses holder email goes to. Contributors, who hold
 * nothing, are left out.
 * @param {any} portal the portal store
 * @param {string} companyId
 * @param {string} defaultCompanyId the company of accounts made before accounts carried one
 * @returns {Promise<Map<string, string>>}
 */
export async function portalHolders(portal, companyId, defaultCompanyId) {
  const rows = await portal.list('accounts');
  return new Map(rows.map((/** @type {Row} */ r) => r.value)
    .filter((/** @type {Row} */ a) => !a.guest && (a.companyId || defaultCompanyId) === companyId && a.email)
    .map((/** @type {Row} */ a) => [a.holderId, a.email]));
}

/**
 * Lets mail for any record of a person reach their account, with that account's choices. An account of the record
 * itself comes first. An opt-out on either counts.
 * @param {Row} data the company
 * @param {Map<string, string>} holders from portalHolders
 * @param {Map<string, string[]>} optedOut
 * @returns {{ holders: Map<string, string>, optedOut: Map<string, string[]> }}
 */
export function withAliases(data, holders, optedOut) {
  const reach = new Map(holders);
  const off = new Map(optedOut);
  for (const [accountId, email] of holders) {
    for (const id of sameHolder(data, accountId)) {
      if (!reach.has(id)) reach.set(id, email);
      off.set(id, [...new Set([...(off.get(id) || []), ...(optedOut.get(accountId) || [])])]);
    }
  }
  return { holders: reach, optedOut: off };
}
