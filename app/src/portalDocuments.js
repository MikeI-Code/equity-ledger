// @ts-check
// The company's own documents, as the holder's page shows them. The content is made and escaped by the server
// (api/_lib/portal/companyDocuments.js).

/** @typedef {Record<string, any>} Row */

const esc = (/** @type {unknown} */ s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
));

/**
 * @param {Row[] | undefined} documents
 * @returns {string}
 */
export const companyDocumentsHtml = (documents) => (documents || []).map((d) => (d.problem
  ? `<p class="note">${esc(d.title)}: ${esc(d.problem)}</p>`
  : `<details class="company-doc"><summary>Read: ${esc(d.title)}</summary><div>${d.html}</div></details>`)).join('');
