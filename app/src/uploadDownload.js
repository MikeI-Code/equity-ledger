// @ts-check
// Downloading several uploaded documents as one zip: the signed PDF of each document everyone has signed, the original
// of any other. All or nothing: a zip that silently lacks a document could be passed on as the full set.
import { safeTitle } from './packages.js';
import { zipStore } from './zipWrite.js';

/** How many files are fetched at once. */
const AT_ONCE = 4;
/** Longest file name kept, without its ending. Legal titles are long, and most systems allow 255 bytes. */
const NAME_LENGTH = 160;

/** @typedef {{ id: string, filename: string }} UploadedDocument */
/** @typedef {{ id: string, status: string }} Envelope newest first in a list */
/**
 * @typedef {object} PlannedFile
 * @property {'original' | 'signed' | 'certificate'} kind
 * @property {string} documentId
 * @property {string} envelopeId empty for an original
 * @property {string} name
 */
/**
 * @typedef {object} Loaders
 * @property {(documentId: string) => Promise<Uint8Array>} original
 * @property {(envelopeId: string, kind: 'signed' | 'certificate') => Promise<Uint8Array>} signed
 */

/**
 * The files a choice of documents gives, each with a name of its own.
 * @param {UploadedDocument[]} documents
 * @param {(documentId: string) => Envelope[]} envelopesOf
 * @param {{ certificates?: boolean }} [options]
 * @returns {PlannedFile[]}
 */
export function downloadPlan(documents, envelopesOf, { certificates = false } = {}) {
  const used = new Set();
  const nameFor = (/** @type {string} */ title, /** @type {string} */ ending) => {
    let name = title + ending;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${title} (${n})${ending}`;
    used.add(name.toLowerCase());
    return name;
  };
  /** @type {PlannedFile[]} */
  const plan = [];
  for (const document of documents) {
    const found = /^(.*)\.([a-z0-9]{1,5})$/i.exec(document.filename);
    const title = safeTitle(found ? found[1] : document.filename, 'Document', NAME_LENGTH);
    const done = envelopesOf(document.id).find((envelope) => envelope.status === 'completed');
    if (!done) {
      const ending = found ? `.${found[2].toLowerCase()}` : '';
      plan.push({ kind: 'original', documentId: document.id, envelopeId: '', name: nameFor(title, ending) });
      continue;
    }
    const signed = { documentId: document.id, envelopeId: done.id };
    plan.push({ kind: 'signed', ...signed, name: nameFor(title, ' - signed.pdf') });
    if (certificates) plan.push({ kind: 'certificate', ...signed, name: nameFor(title, ' - certificate.pdf') });
  }
  return plan;
}

/**
 * Fetches every planned file and packs them. Throws, naming the files, when any of them cannot be fetched.
 * @param {PlannedFile[]} plan
 * @param {Loaders} load
 * @param {string} date YYYY-MM-DD, stamped on the files
 * @returns {Promise<Uint8Array>}
 */
export async function buildUploadsZip(plan, load, date) {
  if (!plan.length) throw new Error('Choose at least one document.');
  /** @type {(Uint8Array | null)[]} */
  const contents = plan.map(() => null);
  let next = 0;
  const work = async () => {
    while (next < plan.length) {
      const at = next;
      next += 1;
      const file = plan[at];
      try {
        contents[at] = file.kind === 'original'
          ? await load.original(file.documentId) : await load.signed(file.envelopeId, file.kind);
      } catch {
        // reported below, with every other file that failed
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, plan.length) }, work));
  const failed = plan.filter((_, i) => !contents[i]?.length).map((file) => file.name);
  if (failed.length) {
    const which = failed.length === 1 ? 'this file' : 'these files';
    throw new Error(`Nothing was downloaded, because ${which} could not be fetched: ${failed.join(', ')}. Try again.`);
  }
  const files = Object.fromEntries(plan.map((file, i) => [file.name, contents[i] || new Uint8Array()]));
  return zipStore(files, date);
}

/** @param {number} chosen */
export const downloadLabel = (chosen) => (chosen ? `Download selected (${chosen})` : 'Download selected');

/**
 * The controls above the table of uploaded documents.
 * @param {{ chosen: number, certificates: boolean, loading: boolean }} state loading: signature statuses not known yet
 */
export function downloadBar({ chosen, certificates, loading }) {
  const off = loading || !chosen ? ' disabled' : '';
  const ticked = certificates ? ' checked' : '';
  return `<div class="row">
    <button type="button" class="btn small" data-docimp="zip"${off}>${downloadLabel(chosen)}</button>
    <label class="check"><input type="checkbox" data-upcert${ticked}> Include signing certificates</label>
    <span class="muted">One zip: the signed PDF where everyone has signed, otherwise the original.</span></div>`;
}
