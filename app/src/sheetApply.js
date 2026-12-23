// @ts-check
// Adding a checked file: all of it in one save. If the server does not take that save, it is taken back here too.
import { applyImport } from './sheetImport.js';
import { withdrawImport } from './sheetDuplicates.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./sheetImport.js').Plan} Plan */

/** Sync states that mean the server has turned the save down and will not take it later. */
const TURNED_DOWN = new Set(['refused', 'conflict', 'readonly']);

/**
 * @param {PageContext} ctx
 * @param {string} kind
 * @param {string[][]} table
 * @returns {Promise<{ plan: Plan, added: boolean, message: string }>} added is false when nothing was kept
 */
export async function addAndSave(ctx, kind, table) {
  const plan = applyImport(ctx.data, kind, table, ctx.user.email);
  if (plan.errors.length || plan.fileProblems.length) {
    return { plan, added: false, message: 'The records have changed since the check. Nothing was added.' };
  }
  ctx.save();
  await ctx.flush();
  const { state, message } = ctx.syncStatus();
  if (TURNED_DOWN.has(state)) {
    // ctx.data is read again here: it may have been reloaded while the save was on its way
    if (withdrawImport(ctx.data, plan.key)) ctx.save();
    return { plan, added: false, message: `Nothing was added. ${message}` };
  }
  if (state === 'offline' || state === 'error') {
    return { plan, added: true, message: `Added here, but not saved yet. ${message}` };
  }
  return { plan, added: true, message: `Added ${plan.rows} rows.` };
}
