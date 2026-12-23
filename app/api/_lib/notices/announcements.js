// @ts-check
// Announcements: written and previewed by an admin, then published to the holder portal and, if chosen, by email.
// Title, text and audience are encrypted; who it goes to is fixed at the moment of publishing.
import { encryptJson, decryptJson } from '../accounts/datakey.js';
import { AccountError } from '../accounts/service.js';
import { newId } from '../portal/crypto.js';
import { claimKey } from './deliver.js';

const MAX_TITLE = 200;
const MAX_BODY = 10000;
/** An announcement that could not be emailed is tried again for this long. */
export const EMAIL_FOR_MS = 14 * 86400000;

/**
 * @typedef {Record<string, any>} Row
 * @typedef {{ type: 'all' | 'relationship' | 'people', values: string[] }} Audience
 * @typedef {{ records: import('./store.js').NoticeStore, keys: any, companyId: string }} Where
 * @typedef {{ id: string, title: string, body: string, audience: Audience, status: 'draft' | 'published' |
 *   'withdrawn', email: boolean, createdAt: number, publishedAt: number | null, recipients: string[] }} Announcement
 */

const bad = (/** @type {string} */ message) => new AccountError(400, 'invalid_request', message);

/** @returns {Audience} */
function cleanAudience(/** @type {any} */ audience) {
  const type = audience?.type;
  if (type === 'all') return { type, values: [] };
  if (type !== 'relationship' && type !== 'people') throw bad('Choose who the announcement is for.');
  const values = [...new Set((audience.values || []).map(String))].slice(0, 5000);
  if (!values.length) throw bad('Choose who the announcement is for.');
  return { type, values: /** @type {string[]} */ (values) };
}

/**
 * @param {Row} data the company
 * @param {Audience} audience
 * @returns {string[]} stakeholder ids
 */
export function audienceIds(data, audience) {
  const chosen = new Set(audience.values.map((v) => v.toLowerCase()));
  return (data.stakeholders || []).filter((/** @type {Row} */ s) => {
    if (audience.type === 'all') return true;
    const value = audience.type === 'people' ? s.id : s.relationship || '';
    return chosen.has(String(value).toLowerCase());
  }).map((/** @type {Row} */ s) => s.id);
}

/** @returns {Announcement} */
function open(/** @type {Where} */ { keys, companyId }, /** @type {Row} */ row) {
  const { rec, ...rest } = row;
  return /** @type {Announcement} */ ({ ...rest, ...decryptJson(keys, companyId, rec) });
}

/** @returns {Promise<void>} */
function store(/** @type {Where} */ { records, keys, companyId }, /** @type {Announcement} */ a) {
  const { title, body, audience, ...rest } = a;
  const rec = encryptJson(keys, companyId, { title, body, audience });
  return records.put(companyId, 'announcement', a.id, { ...rest, rec });
}

/**
 * @param {Where} where
 * @returns {Promise<Announcement[]>} newest first
 */
export async function listAnnouncements(where) {
  const rows = await where.records.list(where.companyId, 'announcement');
  return rows.map((r) => open(where, r))
    .sort((a, b) => (b.publishedAt || b.createdAt) - (a.publishedAt || a.createdAt));
}

/** @returns {Promise<Announcement>} */
export async function getAnnouncement(/** @type {Where} */ where, /** @type {string} */ id) {
  const row = await where.records.get(where.companyId, 'announcement', id);
  if (!row) throw new AccountError(404, 'not_found', 'Announcement not found.');
  return open(where, row);
}

/**
 * Creates a draft or changes one. A published announcement cannot be changed: people may have read it.
 * @param {Where} where
 * @param {{ id?: string, title?: string, body?: string, audience?: unknown }} input
 * @param {number} now
 * @returns {Promise<Announcement>}
 */
export async function saveDraft(where, input, now) {
  const title = String(input.title ?? '').replace(/\p{Cc}+/gu, ' ').trim();
  const body = String(input.body ?? '').replace(/\r\n?/g, '\n').trim();
  if (!title || !body) throw bad('Give the announcement a title and some text.');
  if (title.length > MAX_TITLE || body.length > MAX_BODY) throw bad('That title or text is too long.');
  const before = input.id ? await getAnnouncement(where, String(input.id)) : null;
  if (before && before.status !== 'draft') throw bad('A published announcement cannot be changed.');
  /** @type {Announcement} */
  const draft = {
    id: before?.id || newId('an'), title, body, audience: cleanAudience(input.audience), status: 'draft',
    email: false, createdAt: before?.createdAt || now, publishedAt: null, recipients: [],
  };
  await store(where, draft);
  return draft;
}

/**
 * @param {Where} where
 * @param {string} id
 * @param {{ data: Row, email: boolean, now: number }} options
 * @returns {Promise<Announcement>}
 */
export async function publish(where, id, { data, email, now }) {
  const draft = await getAnnouncement(where, id);
  if (draft.status !== 'draft') throw bad('This announcement was already published.');
  const recipients = audienceIds(data, draft.audience);
  if (!recipients.length) throw bad('Nobody matches that audience.');
  const published = { ...draft, status: /** @type {const} */ ('published'), email, publishedAt: now, recipients };
  await store(where, published);
  return published;
}

/** Takes a published announcement off the portal. Email that has gone cannot be taken back. */
export async function withdraw(/** @type {Where} */ where, /** @type {string} */ id) {
  const a = await getAnnouncement(where, id);
  if (a.status !== 'published') throw bad('Only a published announcement can be withdrawn.');
  await store(where, { ...a, status: 'withdrawn' });
}

/** Deletes a draft. Published ones are kept, with their list of recipients. */
export async function removeDraft(/** @type {Where} */ where, /** @type {string} */ id) {
  const a = await getAnnouncement(where, id);
  if (a.status !== 'draft') throw bad('Only a draft can be deleted.');
  await where.records.del(where.companyId, 'announcement', id);
}

/**
 * Who an announcement went to and what happened to each email.
 * @param {{ where: Where, a: Announcement, data: Row, holders: Map<string, string>,
 *   optedOut: Map<string, string[]>, state: Row }} job `state` is reminderState of the account store
 * @returns {Promise<{ holderId: string, name: string, email: string, status: string }[]>}
 */
export async function recipientList({ where, a, data, holders, optedOut, state }) {
  const names = new Map((data.stakeholders || []).map((/** @type {Row} */ s) => [s.id, s.name]));
  const log = await where.records.list(where.companyId, 'log');
  const list = [];
  for (const holderId of a.recipients) {
    const email = holders.get(holderId) || '';
    const key = claimKey(where.companyId, 'announcement', { subject: a.id, stage: '' }, holderId);
    let status = 'pending';
    if (await state.isSent(key)) status = 'sent';
    else if (!a.email) status = 'portal only';
    else if (!email) status = 'no portal account';
    else if (optedOut.get(holderId)?.includes('announcement')) status = 'opted out';
    else if (log.some((e) => e.mail === 'announcement' && e.recipient === holderId && e.status === 'failed')) {
      status = 'failed, will retry';
    }
    list.push({ holderId, name: String(names.get(holderId) || 'Removed stakeholder'), email, status });
  }
  return list;
}
