// @ts-check
// Opens a Word file (.docx) from a user. Anything in it that can run, fetch from elsewhere or show a reader
// something other than what is stored is refused.
import { openOfficeZip, OfficeError } from './officeZip.js';
import { decodePart, parseXml, descendants } from './officeXml.js';

/** @typedef {import('./officeXml.js').XmlElement} XmlElement */
/**
 * @typedef {object} Docx
 * @property {import('./officeZip.js').ZipFiles} files every entry, as it was
 * @property {Map<string, XmlElement>} parts the parts that hold text, by entry name; the body comes first
 */

export const BODY_PART = 'word/document.xml';
// A contract of hundreds of pages is a few megabytes of XML. A file of a few kilobytes can unpack to far more, and
// reading it holds up everyone the server serves.
const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_XML_BYTES = 16 * 1024 * 1024;
const TEXT_PART = /^word\/(header\d*|footer\d*|footnotes|endnotes)\.xml$/;
const ACTIVE = /(vbaProject|vbaData|activeX|\/embeddings\/|oleObject|\.exe$|\.js$)/i;
const TRACKED = ['w:ins', 'w:del', 'w:moveFrom', 'w:moveTo'];
const FIELD_CODE = /^\s*(DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|IMPORT|LINK|DATABASE)\b/i;
// a link a reader may click is harmless; anything Word would fetch by itself is not
const LINK_TYPE = /\/hyperlink$/;

/** @type {(files: import('./officeZip.js').ZipFiles) => void} */
function checkPackage(files) {
  let xml = 0;
  for (const [name, bytes] of files) if (/\.(xml|rels)$/i.test(name)) xml += bytes.length;
  if (xml > MAX_XML_BYTES) throw new OfficeError('The text of this document is too large to read.');
  for (const name of files.keys()) {
    if (ACTIVE.test(name)) {
      throw new OfficeError('This file holds macros or embedded objects, which are refused. Save it as a plain .docx.');
    }
  }
  const types = files.get('[Content_Types].xml');
  if (!types || !files.has(BODY_PART)) throw new OfficeError('This is not a Word document (.docx).');
  if (/macroEnabled/i.test(decodePart(types, MAX_PART_BYTES))) {
    throw new OfficeError('Macro-enabled documents are refused.');
  }
  for (const [name, bytes] of files) {
    if (!name.endsWith('.rels')) continue;
    for (const relation of descendants(parseXml(decodePart(bytes, MAX_PART_BYTES)), 'Relationship')) {
      if (relation.attrs.TargetMode === 'External' && !LINK_TYPE.test(relation.attrs.Type || '')) {
        throw new OfficeError('This file loads content from outside itself (an attached template, linked picture '
          + 'or object). Remove the link in Word and upload it again.');
      }
    }
  }
}

/** @type {(root: XmlElement) => void} */
function checkContent(root) {
  if (TRACKED.some((name) => descendants(root, name).length)) {
    throw new OfficeError('This document has tracked changes. Accept or reject all changes in Word, then upload '
      + 'it again, so that there is only one version of the wording.');
  }
  if (descendants(root, 'w:altChunk').length) throw new OfficeError('This document imports another file inside it.');
  const codes = [
    ...descendants(root, 'w:instrText').map((e) => e.children.join('')),
    ...descendants(root, 'w:fldSimple').map((e) => e.attrs['w:instr'] || ''),
  ];
  // a code may be split over several runs, so the pieces are also looked at joined
  if (codes.some((code) => FIELD_CODE.test(code)) || /DDEAUTO|INCLUDETEXT|INCLUDEPICTURE/i.test(codes.join(''))) {
    throw new OfficeError('This document holds a field that pulls in outside content. Remove it in Word.');
  }
}

/**
 * @param {Uint8Array} bytes the .docx file
 * @returns {Promise<Docx>}
 */
export async function openDocx(bytes) {
  const files = await openOfficeZip(bytes);
  checkPackage(files);
  const names = [BODY_PART, ...[...files.keys()].filter((name) => TEXT_PART.test(name)).sort()];
  /** @type {Map<string, XmlElement>} */
  const parts = new Map();
  for (const name of names) {
    const root = parseXml(
      decodePart(/** @type {Uint8Array} */ (files.get(name)), MAX_PART_BYTES));
    checkContent(root);
    parts.set(name, root);
  }
  if (parts.get(BODY_PART)?.name !== 'w:document') {
    throw new OfficeError('This Word file uses a layout that cannot be read. Open it in Word and save it again.');
  }
  return { files, parts };
}

/**
 * @param {Docx} docx
 * @param {string} name
 * @returns {XmlElement | null} a part that is read but never changed, such as the styles
 */
export function readPart(docx, name) {
  const bytes = docx.files.get(name);
  return bytes ? parseXml(decodePart(bytes, MAX_PART_BYTES)) : null;
}
