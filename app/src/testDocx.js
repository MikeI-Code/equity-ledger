// @ts-check
// Builds small invented Word files for the tests, compressed the way Word writes them. Test support only.
import { deflateRawSync } from 'node:zlib';
import { crc32 } from './zipWrite.js';

/** A ZIP with deflated entries. @param {Record<string, string | Uint8Array>} files */
export function deflatedZip(files) {
  /** @type {Buffer[]} */
  const parts = [];
  /** @type {Buffer[]} */
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, nameBytes, packed);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const end = Buffer.alloc(22);
  const size = central.reduce((n, b) => n + b.length, 0);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, ...central, end]));
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** A run; `props` is the inside of w:rPr. */
export const run = (/** @type {string} */ text, props = '') =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
/** A paragraph from runs; `props` is the inside of w:pPr. */
export const para = (/** @type {string} */ content, props = '') =>
  `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content.startsWith('<') ? content : run(content)}</w:p>`;
export const row = (/** @type {string[]} */ cells) =>
  `<w:tr w14:paraId="1">${cells.map((c) => `<w:tc>${para(c)}</w:tc>`).join('')}</w:tr>`;
export const numbered = (/** @type {number} */ level) =>
  `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`;

const level = (/** @type {number} */ i, /** @type {string} */ format, /** @type {string} */ text) =>
  `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;
const NUMBERING = `${XML}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0">`
  + `${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '(%2)')}${level(2, 'lowerRoman', '(%3)')}`
  + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

/**
 * @param {string} body the inside of w:body
 * @param {Record<string, string>} [extra] further parts
 * @returns {Uint8Array} a .docx file
 */
export function docx(body, extra = {}) {
  return deflatedZip({
    '[Content_Types].xml': `${XML}<Types><Default Extension="xml" ContentType="application/xml"/></Types>`,
    'word/document.xml': `${XML}<w:document ${NS} xmlns:w14="http://x/w14"><w:body>${body}</w:body></w:document>`,
    'word/numbering.xml': NUMBERING,
    ...extra,
  });
}
export const headerPart = (/** @type {string} */ inside) => `${XML}<w:hdr ${NS}>${inside}</w:hdr>`;
