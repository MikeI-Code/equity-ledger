// @ts-check
// Adding a checked file: all of it in one save. If the server does not take that save, it is taken back here too.
import { checkImport, applyImport } from './sheetImport.js';
import { recordLines } from './sheetPreview.js';
import { withdrawRecords } from './sheetDuplicates.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./sheetImport.js').Plan} Plan */

/** Sync states that mean the server has turned the save down and will not take it later. */
const TURNED_DOWN = new Set(['refused', 'conflict', 'readonly']);

/**
 * What a person has been shown: the records in words, with no ids or times, and the rows to look at again.
 * @param {import('./types.js').CompanyData} data
 * @param {Plan} plan
 * @returns {string}
 */
export const shownAs = (data, plan) => JSON.stringify([recordLines(data, plan), plan.warnings]);

/**
 * @param {PageContext} ctx
 * @param {string} kind
 * @param {string[][]} table
 * @param {string} seen what the preview showed, from shownAs
 * @returns {Promise<{ plan: Plan, added: boolean, saved: boolean, message: string }>} added is false when nothing was
 *   kept; saved is false when the server does not have it
 */
export async function addAndSave(ctx, kind, table, seen) {
  const now = checkImport(ctx.data, kind, table, ctx.user.email);
  const wrong = now.errors.length || now.fileProblems.length;
  if (wrong || shownAs(ctx.data, now) !== seen) {
    const message = 'The records have changed since the check. Nothing was added. Look at the preview again.';
    return { plan: now, added: false, saved: false, message };
  }
  const plan = applyImport(ctx.data, kind, table, ctx.user.email);
  ctx.save();
  await ctx.flush();
  const { state, message } = ctx.syncStatus();
  if (TURNED_DOWN.has(state)) {
    // ctx.data is read again here: it may have been reloaded while the save was on its way
    if (withdrawRecords(ctx.data, [...plan.people, ...plan.entries])) ctx.save();
    return { plan, added: false, saved: false, message: `Nothing was added. ${message}` };
  }
  if (state === 'offline' || state === 'error') {
    return { plan, added: true, saved: false, message: `Added here, but not saved yet. ${message}` };
  }
  return { plan, added: true, saved: true, message: `Added ${plan.rows} rows.` };
}
