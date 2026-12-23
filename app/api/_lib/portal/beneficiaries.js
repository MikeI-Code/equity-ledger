// @ts-check
// Beneficiaries a holder names: optional, entered only by the holder, encrypted at rest with the holder in the
// AAD (so one person's record cannot be moved under another), and every read leaves an audit line with ids and
// counts only. The company and the person always come from the session.

import { decryptBytes, encryptBytes } from '../accounts/datakey.js';
import { keptHolder, sameHolder } from '../../../src/corrections.js';
import { PortalError } from './service.js';

export const MAX_BENEFICIARIES = 20;
const SSN = /\b\d{3}[- ]\d{2}[- ]\d{4}\b/;

/** @typedef {Record<string, any>} Store an account store (accounts/store.js) */
/** @typedef {{ name: string, relationship: string, contact: string, percent: number }} Beneficiary */
/**
 * @typedef {{ accounts: Store, keys: any, companyId: string, data?: Record<string, any> | null }} Context
 * data: the company's record, for who is one person
 */

const scope = (/** @type {string} */ holderId) => 'beneficiaries:' + holderId;
const refuse = (/** @type {string} */ message) => new PortalError(400, 'invalid_request', message);

/**
 * @param {unknown} value
 * @param {number} limit
 */
function line(value, limit) {
  // control and text-direction characters can disguise what a line says
  return String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, limit);
}

/**
 * @param {unknown} input the list as sent
 * @returns {Beneficiary[]} the list cleaned; refused unless the shares are above zero and add up to 100 percent
 */
export function checkBeneficiaries(input) {
  if (!Array.isArray(input)) throw refuse('Send a list of beneficiaries.');
  if (input.length > MAX_BENEFICIARIES) throw refuse(`Name at most ${MAX_BENEFICIARIES} beneficiaries.`);
  let hundredths = 0;
  const list = input.map((entry) => {
    const name = line(entry?.name, 200);
    if (!name) throw refuse('Each beneficiary needs a name.');
    const percent = Number(entry?.percent);
    const whole = Math.round(percent * 100);
    if (!(whole > 0 && whole <= 10000) || Math.abs(percent * 100 - whole) > 1e-6) {
      throw refuse(`Give ${name} a share above 0 and at most 100, with no more than two decimals.`);
    }
    hundredths += whole;
    const out = { name, relationship: line(entry.relationship, 100), contact: line(entry.contact, 300),
      percent: whole / 100 };
    if (SSN.test(Object.values(out).join(' '))) throw refuse('Leave out Social Security and tax numbers.');
    return out;
  });
  if (list.length && hundredths !== 10000) {
    throw refuse(`The shares must add up to 100 percent. They add up to ${hundredths / 100}.`);
  }
  return list;
}

/**
 * @param {Context} context
 * @param {{ holderId: string, rec: any }} row
 * @returns {{ holderName: string, beneficiaries: Beneficiary[] }}
 */
function open({ keys, companyId }, row) {
  return JSON.parse(decryptBytes(keys, companyId, row.rec, scope(row.holderId)).toString('utf8'));
}

const newest = (/** @type {any[]} */ rows) => [...rows].sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;

/** One row a person: the latest saved under any of their records. */
function onePerPerson(/** @type {Context} */ context, /** @type {any[]} */ rows) {
  const people = new Map();
  for (const row of rows) {
    const kept = keptHolder(context.data || {}, row.holderId);
    people.set(kept, newest([row, people.get(kept)].filter(Boolean)));
  }
  return [...people.values()];
}

/**
 * @param {Context} context
 * @param {{ holderId: string }} session
 * @param {number} now
 */
export async function readOwn(context, session, now) {
  const { accounts, companyId } = context;
  // one person has one list: the latest one saved under any of their records. Each stays where it was written.
  const ids = [...sameHolder(context.data || {}, session.holderId)];
  const rows = await Promise.all(ids.map((id) => accounts.getBeneficiaries(companyId, id)));
  const row = newest(rows.filter(Boolean));
  const beneficiaries = row ? open(context, /** @type {any} */ (row)).beneficiaries : [];
  await accounts.addAudit({ companyId, userId: null, action: 'portal.beneficiaries_read',
    detail: { personId: session.holderId, by: 'holder', entries: beneficiaries.length }, at: now });
  return { beneficiaries, updatedAt: row?.updatedAt || null };
}

/**
 * @param {Context} context
 * @param {{ holderId: string, name?: string, email: string }} session
 * @param {unknown} input
 * @param {number} now
 */
export async function saveOwn(context, session, input, now) {
  const { accounts, keys, companyId } = context;
  const beneficiaries = checkBeneficiaries(input);
  const record = { holderName: session.name || session.email, beneficiaries };
  const rec = encryptBytes(keys, companyId, Buffer.from(JSON.stringify(record), 'utf8'), scope(session.holderId));
  await accounts.putBeneficiaries({ companyId, holderId: session.holderId, entries: beneficiaries.length,
    updatedAt: now, rec });
  await accounts.addAudit({ companyId, userId: null, action: 'portal.beneficiaries_saved',
    detail: { personId: session.holderId, entries: beneficiaries.length }, at: now });
  return { beneficiaries, updatedAt: now };
}

// A spreadsheet runs a cell that starts with one of these as a formula; a leading quote makes it text.
const cell = (/** @type {unknown} */ value) => {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

/**
 * Every holder's beneficiaries as CSV. The audit line is written before anything is returned.
 * @param {Context} context
 * @param {string} userId the administrator
 * @param {number} now
 */
export async function exportAll(context, userId, now) {
  const { accounts, companyId } = context;
  const rows = onePerPerson(context, await accounts.listBeneficiaries(companyId))
    .filter((/** @type {any} */ r) => r.entries > 0);
  const lines = [['Holder', 'Holder ID', 'Beneficiary', 'Relationship', 'Share %', 'Contact', 'Updated']];
  for (const row of rows) {
    const record = open(context, row);
    const updated = new Date(row.updatedAt).toISOString().slice(0, 10);
    for (const b of record.beneficiaries) {
      lines.push([record.holderName, row.holderId, b.name, b.relationship, String(b.percent), b.contact, updated]);
    }
  }
  await accounts.addAudit({ companyId, userId, action: 'portal.beneficiaries_exported',
    detail: { people: rows.map((/** @type {any} */ r) => r.holderId), entries: lines.length - 1 }, at: now });
  return lines.map((values) => values.map(cell).join(',')).join('\r\n') + '\r\n';
}
