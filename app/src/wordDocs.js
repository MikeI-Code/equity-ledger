// @ts-check
// A company's own Word templates: checking one before it is used, and making a document from it for one record.
// `makeDocument` is the one way a document is made, for the screens here and for anything else that needs one
// (offers, exercise agreements).
import { openDocx } from './docxRead.js';
import { scanFields, fillDocx, packDocx, ROW_PREFIX } from './docxFill.js';
import { docxToHtml, documentPage } from './docxHtml.js';
import { fieldsFor, resolveFields, PURPOSES } from './wordFields.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').WordTemplate} WordTemplate */
/** @typedef {import('./types.js').WordTemplateVersion} WordTemplateVersion */
/**
 * @typedef {object} Inspection
 * @property {string[]} fields the known fields the template uses
 * @property {string[]} problems why it cannot be used; empty when it can
 * @property {string[]} warnings what the app's copy for signing would lose
 * @property {string[]} blockers why it cannot be signed in the app (the Word file can still be downloaded)
 */
/**
 * @typedef {object} Made
 * @property {string[]} missing fields the template uses for which the record has no value; nothing is made then
 * @property {Uint8Array | null} docx the filled Word file
 * @property {string} html the app's document, for preview, PDF and signing
 * @property {string} [body] the content of that document alone, for showing inside a page
 * @property {string[]} warnings
 * @property {string[]} blockers when not empty, the app's document must not be sent for signature
 * @property {string} title
 * @property {string} holderId
 * @property {Record<string, string>} values the values used
 * @property {Record<string, string>[]} schedule
 */

/**
 * @param {Uint8Array} bytes a .docx a company uploads
 * @param {string} purpose
 * @returns {Promise<Inspection>}
 */
export async function inspectTemplate(bytes, purpose) {
  const docx = await openDocx(bytes);
  const { fields, broken } = scanFields(docx);
  const known = new Set(fieldsFor(purpose).map((f) => f.name));
  const problems = [
    ...broken.map((around) => `A field is not written as {{name}}: "${around}"`),
    ...fields.filter((f) => !known.has(f.name))
      .map((f) => `{{${f.name}}} is not a field for this kind of document.`),
    ...fields.filter((f) => f.name.startsWith(ROW_PREFIX) && f.outsideRow)
      .map((f) => `{{${f.name}}} must be in a table row; that row repeats once for each vesting date.`),
  ];
  const { warnings, blockers } = docxToHtml(docx);
  return { fields: fields.map((f) => f.name), problems, warnings, blockers };
}

/**
 * Fills a template for one record.
 * @param {CompanyData} data
 * @param {Uint8Array} bytes the template file
 * @param {{ purpose: string, recordId: string, today: string, inputs?: import('./wordFields.js').Inputs,
 *   frozen?: Pick<Made, 'values' | 'schedule' | 'title' | 'holderId'> }} request `frozen` makes a document again
 *   from the values it was first made with, whatever the records say now
 * @returns {Promise<Made>}
 */
export async function makeDocument(data, bytes, request) {
  const { purpose } = request;
  const inspection = await inspectTemplate(bytes, purpose);
  if (inspection.problems.length) throw new Error(inspection.problems.join(' '));
  const resolved = request.frozen || resolveFields(data, request);
  if (!resolved) throw new Error('The record this document is for no longer exists.');
  const { values, schedule, holderId } = resolved;
  const title = request.frozen ? resolved.title : `${PURPOSES[purpose].label} ${resolved.title}`;
  const rows = inspection.fields.some((name) => name.startsWith(ROW_PREFIX));
  const missing = inspection.fields.filter((name) => !name.startsWith(ROW_PREFIX) && !values[name]);
  if (rows && !schedule.length) missing.push('vesting schedule');
  const base = { missing, title, holderId, values, schedule, warnings: inspection.warnings };
  if (missing.length) return { ...base, docx: null, html: '', blockers: inspection.blockers };
  const docx = await openDocx(bytes);
  const changed = fillDocx(docx, values, schedule);
  const { body, warnings, blockers } = docxToHtml(docx);
  // the signature marks are for the app's own copy; the Word file gets a line to sign on
  const word = await openDocx(bytes);
  const lines = Object.fromEntries(Object.entries(values)
    .map(([name, value]) => [name, name.startsWith('signature.') ? '______________________' : value]));
  const filled = packDocx(word, fillDocx(word, lines, schedule));
  return { ...base, docx: changed.size ? filled : bytes, html: documentPage(title, body), body, warnings, blockers };
}

/**
 * @param {CompanyData} data
 * @param {string} purpose
 * @returns {{ template: WordTemplate, version: WordTemplateVersion } | null} the newest version of the newest
 *   template in use for the purpose
 */
export function templateForPurpose(data, purpose) {
  return templateAt(data, purpose, '9999');
}

/**
 * What templateForPurpose gave at a time, going by when the versions were uploaded.
 * @param {CompanyData} data
 * @param {string} purpose
 * @param {string} when an ISO time
 * @returns {{ template: WordTemplate, version: WordTemplateVersion } | null}
 */
export function templateAt(data, purpose, when) {
  const found = (data.wordTemplates || []).filter((t) => t.purpose === purpose && !t.retired);
  const newest = found.flatMap((template) => {
    const version = template.versions.filter((v) => v.at <= when).pop();
    return version ? [{ template, version }] : [];
  }).sort((a, b) => b.version.at.localeCompare(a.version.at));
  return newest[0] || null;
}

/**
 * The versions an award offered now is sent with, to be kept on the offer.
 * @param {CompanyData} data
 * @returns {Record<string, string>} version id by purpose
 */
export const templatesInUse = (data) => Object.fromEntries(['grant_notice', 'option_agreement'].flatMap((purpose) => {
  const found = templateForPurpose(data, purpose);
  return found ? [[purpose, found.version.id]] : [];
}));
