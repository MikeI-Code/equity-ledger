// @ts-check
// Leaving what is open (another company, signing out) while changes are not saved. The store refuses; the person is
// told why the changes are not saved and decides whether to lose them.
import { confirmDialog } from './ui.js';

/** How to leave: `discard` drops the changes that are not saved. */
/** @typedef {{ discard?: boolean }} Leave */

/**
 * Runs something that leaves the open company, asking first when that would drop changes.
 * @param {(how: Leave) => Promise<unknown>} leave
 * @returns {Promise<boolean>} false when the person chose to stay
 */
export async function unlessUnsaved(leave) {
  try {
    await leave({});
    return true;
  } catch (e) {
    const failed = /** @type {Error & { code?: string }} */ (e);
    if (failed.code !== 'unsaved') throw failed;
    const lose = await confirmDialog('Leave without saving?', {
      text: `${failed.message} If you leave now, those changes are lost.`,
      confirmLabel: 'Leave and lose them', cancelLabel: 'Stay', danger: true,
    });
    if (!lose) return false;
    await leave({ discard: true });
    return true;
  }
}
