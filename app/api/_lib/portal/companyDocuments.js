// @ts-check
// The company's own Word templates, filled on the server for what a holder is asked to read in the portal. The same
// filling as in the admin's app (src/wordDocs.js). A template that is in use for a purpose replaces nothing silently:
// when it cannot be filled or shown in full, the holder is told so instead of being shown other wording.
import { makeDocument, templateForPurpose } from '../../../src/wordDocs.js';
import { readWordFile } from '../accounts/wordFiles.js';

/** @typedef {{ accounts: any, keys: any, companyId: string }} Company */
/** @typedef {{ recordId: string, today: string, inputs?: import('../../../src/wordFields.js').Inputs }} Request */
/**
 * @typedef {object} CompanyDocument
 * @property {string} purpose
 * @property {string} title
 * @property {string} versionId the template file it was made from
 * @property {string} [html] the content, escaped and safe to show
 * @property {string} [problem] why there is no content
 */

export const NOT_READY = 'The company\'s document could not be prepared. Ask the company to check its template.';

/**
 * @param {Company | null | undefined} company
 * @param {Record<string, any>} data the company's records
 * @param {string} purpose
 * @param {Request} request
 * @returns {Promise<CompanyDocument | null>} null when the company marked no template for the purpose
 */
export async function companyDocument(company, data, purpose, request) {
  const found = company && templateForPurpose(/** @type {any} */ (data), purpose);
  if (!company || !found) return null;
  const base = { purpose, title: found.template.name, versionId: found.version.id };
  try {
    const bytes = await readWordFile(company.accounts, company.keys, company.companyId, found.version.id);
    const made = await makeDocument(/** @type {any} */ (data), new Uint8Array(bytes), { purpose, ...request });
    if (made.missing.length || made.blockers.length) return { ...base, problem: NOT_READY };
    return { ...base, title: made.title, html: made.body };
  } catch (e) {
    // the error can quote company data
    console.error('[portal] template not filled:', purpose, /** @type {{ code?: string }} */ (e)?.code || 'error');
    return { ...base, problem: NOT_READY };
  }
}

/**
 * @param {Company | null | undefined} company
 * @param {Record<string, any>} data
 * @param {string[]} purposes
 * @param {Request} request
 * @returns {Promise<CompanyDocument[]>} one for each purpose that has a template
 */
export async function companyDocuments(company, data, purposes, request) {
  const made = [];
  for (const purpose of purposes) {
    const doc = await companyDocument(company, data, purpose, request);
    if (doc) made.push(doc);
  }
  return made;
}
