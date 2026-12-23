// @ts-check
// What a signed-in holder sees of the notices: announcements addressed to them, their statements and their email
// choices. Everything is looked up by the holder of the session, never by anything the browser sends.
import { AccountError } from '../accounts/service.js';
import { KINDS, normalizeSettings } from './kinds.js';
import { noticeStore } from './store.js';
import { listAnnouncements } from './announcements.js';
import { statementsOf } from './statements.js';

/**
 * @typedef {{ accounts: any, keys: any, companyId: string, holderId: string, holderIds?: string[] }} Holder
 * holderIds: every record that is this person today
 */

/**
 * @param {any} accounts
 * @param {string} companyId
 * @returns {Promise<import('./kinds.js').Settings>}
 */
export const companySettings = async (accounts, companyId) => (
  normalizeSettings(await noticeStore(accounts).get(companyId, 'settings', 'company')));

/**
 * The added fields of the holder's page.
 * @param {Holder} holder
 */
export async function holderNotices({ accounts, keys, companyId, holderId, holderIds = [holderId] }) {
  const records = noticeStore(accounts);
  const settings = await companySettings(accounts, companyId);
  const off = (await records.get(companyId, 'prefs', holderId))?.off || [];
  const announcements = (await listAnnouncements({ records, keys, companyId }))
    .filter((a) => a.status === 'published' && holderIds.some((id) => a.recipients.includes(id)))
    .slice(0, 50)
    .map(({ id, title, body, publishedAt }) => ({ id, title, body, publishedAt }));
  return {
    announcements,
    statements: await statementsOf({ records, keys, companyId, holderIds }),
    emailChoices: KINDS.filter((k) => k.optional && settings.on[k.id])
      .map((k) => ({ id: k.id, label: k.label, on: !off.includes(k.id) })),
  };
}

/**
 * @param {Holder} holder
 * @param {unknown} off the kinds the holder does not want
 */
export async function saveHolderChoices({ accounts, companyId, holderId }, off) {
  if (!Array.isArray(off)) throw new AccountError(400, 'invalid_request', 'Send the choices.');
  const optional = new Set(KINDS.filter((k) => k.optional).map((k) => k.id));
  const kinds = [...new Set(off.map(String))].filter((k) => optional.has(k));
  await noticeStore(accounts).put(companyId, 'prefs', holderId, { holderId, off: kinds });
  return { ok: true };
}
