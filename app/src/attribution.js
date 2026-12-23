// @ts-check
// Who and when on new ledger entries. The browser writes both, so the server only accepts its own user's name and a
// time close to its clock. It refuses rather than rewrites: a rewritten entry would no longer match the browser's
// copy, and every later save from that tab would be refused.

/** @typedef {import('./types.js').RawData} Data */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */

// Changes made offline are sent when the connection returns, so "just now" reaches some days back.
const PAST_MS = 7 * 86400000;
const AHEAD_MS = 3600000;

/**
 * Entries the app made itself (the sample company), recorded in the name of the person loading them.
 * @template {Data} D
 * @param {D} data
 * @param {string} email
 * @param {string} at
 * @returns {D}
 */
export const signed = (data, email, at) => (
  { ...data, ledger: (data.ledger || []).map((/** @type {object} */ e) => ({ by: email, recorded: at, ...e })) }
);

/**
 * New entries that are not attributed to the person saving them, or not timed around now. Bringing in a history with
 * its own names and times is a separate, audited request (ledgerWrites.js).
 * @param {Data|null|undefined} previous what is stored
 * @param {Data|null|undefined} next what is being saved
 * @param {string} email of the signed-in user
 * @param {number} now
 * @returns {Problem[]}
 */
export function attributionProblems(previous, next, email, now) {
  const saved = previous?.ledger?.length || 0;
  const mine = email.toLowerCase();
  /** @type {Problem[]} */
  const out = [];
  for (const entry of (next?.ledger || []).slice(saved)) {
    const at = Date.parse(entry.recorded);
    if (String(entry.by || '').toLowerCase() !== mine) {
      out.push({ code: 'wrong_author', entryId: String(entry.id), message:
        'A new ledger entry is not in your name. Entries are recorded under the account that saves them.' });
    } else if (!(at >= now - PAST_MS && at <= now + AHEAD_MS)) {
      out.push({ code: 'wrong_time', entryId: String(entry.id), message:
        'A new ledger entry was not recorded in the last seven days. Check your computer\'s clock, reload and enter it '
        + 'again.' });
    }
  }
  return out.slice(0, 20);
}
