// @ts-check
// Many documents at once, as one ZIP: the app's own option grant notices and share certificates as PDFs.
import { deriveState, vestingSchedule } from './model.js';
import { certificateDoc, grantNoticeDoc } from './docs.js';
import { writeOfficeZip, zipName } from './officeZip.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */

/**
 * @param {CompanyData} data
 * @param {'grants' | 'certificates'} kind
 * @param {string} today
 * @returns {{ title: string, html: string }[]} one document for each option grant, or each certificate held
 */
export function bulkDocuments(data, kind, today) {
  const state = deriveState(data, today);
  const holder = (/** @type {string} */ id) => data.stakeholders.find((s) => s.id === id)?.name || 'Unknown';
  if (kind === 'certificates') {
    return state.certs.map((cert) => ({
      title: `${cert.label} ${holder(cert.holderId)}`,
      html: certificateDoc(data, cert, data.classes.find((c) => c.id === cert.classId)),
    }));
  }
  // the built-in notice is worded for options only
  return state.grants.filter((g) => ['ISO', 'NSO'].includes(g.awardType)).map((g) => ({
    title: `${g.label} ${holder(g.holderId)}`,
    html: grantNoticeDoc(data, g, vestingSchedule(g, state.changesOfControl),
      data.pools.find((p) => p.id === g.poolId)?.name),
  }));
}

/**
 * @param {{ title: string, html: string }[]} documents
 * @returns {Promise<Uint8Array>} a ZIP with a numbered PDF for each
 */
export async function zipOfPdfs(documents) {
  const { renderPdf } = await import('./pdf.js');
  /** @type {Record<string, Uint8Array>} */
  const files = {};
  for (const [index, document] of documents.entries()) {
    const pdf = await renderPdf(document.html, { title: document.title, signaturePage: false });
    files[zipName(index + 1, document.title, 'pdf')] = pdf.bytes;
  }
  return writeOfficeZip(files);
}
