// @ts-check
// Brings the portal pages of the people a change concerns up to date, once the change is saved.
import { publishSnapshots } from './portalAdmin.js';
import { isInvited } from './portalHolderIds.js';
import { confirmSaved } from './saveOutcome.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */

/**
 * @param {PageContext} ctx
 * @param {string[]} holderIds
 * @returns {Promise<boolean>} false when the change is not saved, so that nothing was published
 */
export async function publishHolders(ctx, holderIds) {
  if (!await confirmSaved(ctx)) return false;
  const invited = [...new Set(holderIds)].filter((id) => isInvited(ctx.data, id));
  if (!invited.length) return true;
  try {
    await publishSnapshots(ctx.data, ctx.today(), invited);
  } catch (e) {
    ctx.toast(`Saved, but not published to the portal: ${/** @type {Error} */ (e).message}`, 'error');
  }
  return true;
}
