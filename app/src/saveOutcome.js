// @ts-check
// Whether a change has reached the server, and what to say about it. Nothing is confirmed, published or sent to
// anyone on the strength of a change that is only in this tab. In a browser-only account a save is done at once.
import { flush, syncStatus } from './store.js';

/**
 * @typedef {object} Saving
 * @property {() => Promise<unknown>} flush sends the unsaved changes now
 * @property {() => { state: string, message: string }} syncStatus
 */

/** Save states in which the server does not have the change. */
const NOT_SAVED = ['offline', 'conflict', 'refused', 'readonly', 'error'];
/** Save states in which something is still on its way. */
const ON_ITS_WAY = ['pending', 'saving'];

/**
 * Sends what is waiting and says whether the server now has it.
 * @param {Saving} saving
 * @returns {Promise<boolean>}
 */
export async function confirmSaved(saving) {
  // a change made while an earlier one was being sent needs a second go
  for (let tries = 0; tries < 3; tries += 1) {
    await saving.flush();
    if (!ON_ITS_WAY.includes(saving.syncStatus().state)) break;
  }
  const { state } = saving.syncStatus();
  return !NOT_SAVED.includes(state) && !ON_ITS_WAY.includes(state);
}

/**
 * What to say after a change: what was done, or why it is not saved.
 * @param {Pick<Saving, 'syncStatus'>} saving
 * @param {string} done what to say when it is saved
 * @returns {string}
 */
export function savedWords(saving, done) {
  const { state, message } = saving.syncStatus();
  if (state === 'offline') return 'Not saved yet. The change is kept in this tab and will be retried.';
  if (state === 'conflict') return `Not saved yet. ${message}`;
  if (state === 'refused') return message;
  if (state === 'readonly' || state === 'error') return `Not saved. ${message.replace(/^Not saved: /, '')}`;
  return done;
}

/**
 * Says that something was done once the server has it, and says why not when it does not.
 * @param {Saving & { toast: (message: string, kind?: string) => void }} ctx
 * @param {string} done
 * @param {{ kind?: string, already?: string }} [how] already: what has happened whatever became of the save, such as
 *   a message that was sent
 * @returns {Promise<boolean>} whether it was saved
 */
export async function sayWhenSaved(ctx, done, { kind, already = '' } = {}) {
  const saved = await confirmSaved(ctx);
  if (saved) ctx.toast(done, kind);
  else ctx.toast([already, savedWords(ctx, done)].filter(Boolean).join(' '), 'error');
  return saved;
}

/**
 * Stops anything that would show or send the company's records while they are not saved.
 * @param {string} refusal what did not happen
 */
export async function requireSaved(refusal) {
  if (!await confirmSaved({ flush, syncStatus })) {
    throw new Error(`${refusal}: your changes are not saved yet. Try again once they are.`);
  }
}
