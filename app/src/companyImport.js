// @ts-check
// Loading a company file over the open company. On the server the ledger is append-only, so a file that would change
// or drop recorded entries cannot replace it; it can become a new company instead.
import { checkSave } from './ledgerCheck.js';
import { markedFields } from './plainValues.js';
import { attributionProblems } from './attribution.js';
import { normalizeData } from './model.js';
import { serverMode, createCompany, currentCompany, flush, syncStatus } from './store.js';
import { confirmDialog, toast } from './ui.js';

/**
 * Handle the parsed contents of a company file.
 * @param {import('./types.js').RawData} parsed
 * @param {{
 *   data: () => import('./types.js').RawData,
 *   user: () => string,
 *   replace: (data: import('./types.js').CompanyData, save: { historyImport: boolean }) => void,
 *   reopen: () => void,
 * }} ctx
 * @returns {Promise<void>}
 */
export async function importCompanyFile(parsed, ctx) {
  if (!Array.isArray(parsed?.ledger) || !Array.isArray(parsed?.classes)) return toast('Not a company file.', 'error');
  if (markedFields(ctx.data(), parsed).length) {
    return toast('This file has ids, dates or amounts that are not readable, so it was not loaded.', 'error');
  }
  const file = normalizeData(parsed);
  // a file loaded over an empty ledger is a history import: it keeps the names and times it has
  const historyImport = !ctx.data()?.ledger?.length;
  const fits = () => !checkSave(ctx.data(), file).length
    && (historyImport || !attributionProblems(ctx.data(), file, ctx.user(), Date.now()).length);
  if (!serverMode() || !currentCompany() || fits()) return ctx.replace(file, { historyImport });
  const ok = await confirmDialog('Create a new company from this file?', {
    text: 'This file would change or drop entries already recorded here, so it cannot replace this company. '
      + 'It can be loaded as a separate company.',
    confirmLabel: 'Create new company',
  });
  if (!ok) return undefined;
  // what is waiting to be saved here goes first; opening the new company would otherwise drop it
  await flush();
  if (syncStatus().state !== 'saved') return toast(syncStatus().message, 'error');
  await createCompany(file.company?.name || 'Imported company', file);
  return ctx.reopen();
}
