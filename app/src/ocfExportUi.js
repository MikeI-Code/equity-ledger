// @ts-check
// Downloading the OCF file from the app. When the company has records the file cannot hold, they are listed first.
import { downloadOCF } from './ocf.js';
import { omissions } from './ocfLimits.js';
import { confirmDialog } from './ui.js';

/**
 * @param {any} data
 * @param {{ asOf?: string }} options
 * @param {{ confirm?: typeof confirmDialog, download?: typeof downloadOCF }} [io] replaced in tests
 * @returns {Promise<boolean>} whether the file was downloaded
 */
export async function exportOcf(data, options, { confirm = confirmDialog, download = downloadOCF } = {}) {
  const left = omissions(data, options.asOf);
  const agreed = !left.length || await confirm('Some records will not be in this file', {
    text: `Open Cap Table Format cannot hold them: ${left.join(' ')} Keep your own record of them.`,
    confirmLabel: 'Download the file',
  });
  if (agreed) download(data, options);
  return !!agreed;
}
