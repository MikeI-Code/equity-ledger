// @ts-check
// Reading and writing the ZIP container of Office files. Files from users are untrusted: the number of entries and
// what they unpack to are limited, and a name from inside a ZIP is only ever a lookup key, never a file path.
import { readZipEntries } from './ocfImport.js';
import { zipStore } from './zipWrite.js';

/** A file the user gave could not be accepted; the message says why in plain words. */
export class OfficeError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'OfficeError';
  }
}

export const OFFICE_LIMITS = {
  maxFileBytes: 5 * 1024 * 1024,
  maxEntries: 1000,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
};

/**
 * The most that filling a template may make, counted as characters of text: a value or a footnote that is used many
 * times, or a table row repeated for a long schedule, multiplies what a small file holds.
 */
export const MAX_MADE = 8 * 1024 * 1024;
export const tooLargeToMake = () => new OfficeError('The document made from this template would be too large.');

/** @typedef {Map<string, Uint8Array>} ZipFiles entry name to bytes, in the order the file has them */

/**
 * @param {Uint8Array} bytes the whole file
 * @param {Partial<typeof OFFICE_LIMITS>} [limits]
 * @returns {Promise<ZipFiles>}
 */
export async function openOfficeZip(bytes, limits = {}) {
  const max = { ...OFFICE_LIMITS, ...limits };
  if (bytes.length > max.maxFileBytes) {
    throw new OfficeError(`The file is larger than ${Math.round(max.maxFileBytes / 1048576)} MB.`);
  }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    throw new OfficeError('This is an old Office file or a password-protected one. Save it without a password as '
      + '.docx or .xlsx and try again.');
  }
  let entries;
  try {
    entries = await readZipEntries(bytes, max);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new OfficeError(`This file could not be opened. ${why.split(' Re-create the .ocf.zip')[0]}`);
  }
  /** @type {ZipFiles} */
  const files = new Map();
  for (const entry of entries) {
    if (files.has(entry.name)) throw new OfficeError(`The file holds two parts called ${entry.name}.`);
    files.set(entry.name, entry.bytes);
  }
  return files;
}

/**
 * @param {ZipFiles | Record<string, string | Uint8Array>} files
 * @returns {Uint8Array} a ZIP with stored entries
 */
export function writeOfficeZip(files) {
  return zipStore(files instanceof Map ? Object.fromEntries(files) : files);
}

/**
 * Names for files put together in one ZIP: numbered, so that two people with the same name cannot overwrite
 * each other, and free of anything that could read as a path.
 * @param {number} index
 * @param {string} title
 * @param {string} extension
 */
export function zipName(index, title, extension) {
  const safe = title.normalize('NFC').replace(/[\p{Cc}\\/:*?"<>|]+/gu, ' ').replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ').trim().slice(0, 80).replace(/^[.\s]+|[.\s]+$/g, '');
  return `${String(index).padStart(3, '0')} - ${safe || 'document'}.${extension}`;
}
