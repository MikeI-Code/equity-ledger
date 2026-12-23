// @ts-check
// A small XML reader and writer for the parts of Office files. It keeps every element, attribute and piece of text,
// so that a part can be changed and written back. Document types and their entities are refused, which rules out
// external entities and entity expansion.
import { OfficeError } from './officeZip.js';

/**
 * @typedef {{ name: string, attrs: Record<string, string>, children: XmlNode[] }} XmlElement
 * @typedef {XmlElement | string} XmlNode
 */

const MAX_DEPTH = 256;
/** @type {Record<string, string>} */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** @type {(text: string) => string} */
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, entity) => {
    if (entity[0] !== '#') return NAMED[entity] ?? whole;
    const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/**
 * Text as it may stand in XML. Characters XML cannot hold at all are dropped.
 * @param {string} text
 */
export function escapeXml(text) {
  return text.replace(/[^\t\n\r -\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c)
    .replace(/\r/g, '&#13;');
}

/**
 * @param {Uint8Array} bytes
 * @param {number} [most] the largest part taken, in bytes unpacked
 * @returns {string} the part as text
 */
export function decodePart(bytes, most = Infinity) {
  if (bytes.length > most) throw new OfficeError('A part of this file is too large to read.');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new OfficeError('A part of this file is not UTF-8 text.');
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Far above any tag Word writes (a drawn shape can carry some hundred thousand characters in one attribute), and far
 * below what would hold the server up.
 */
const MAX_TAG = 1024 * 1024;
// A name is taken whole whether or not a value follows: were the value required, every place inside a long run of
// name characters would be tried again from the start, and the time would grow with the square of its length.
const ATTRIBUTE = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
const TAG_NAME = /[^\s/<>!?"']+/y;
/** Where a tag ends, or a character that decides it: a quote opens a value, another < means the tag is broken. */
const TAG_MARK = /[<>"']/g;
/** The pieces that run to a fixed ending, by how they start; only the data of CDATA is kept. */
const DELIMITED = /** @type {const} */ ([['<!--', '-->'], ['<?', '?>'], ['<![CDATA[', ']]>']]);

const damaged = () => new OfficeError('A part of this file is damaged (broken XML).');

/** @type {(source: string) => Record<string, string>} */
function attributes(source) {
  /** @type {Record<string, string>} */
  const attrs = Object.create(null);
  for (const [, name, double, single] of source.matchAll(ATTRIBUTE)) {
    const value = double ?? single;
    if (value !== undefined) attrs[name] = decodeEntities(value);
  }
  return attrs;
}

/** The place of the > that closes the tag starting at `from`. A < or > inside a quoted value does not count. */
function tagEnd(/** @type {string} */ source, /** @type {number} */ from) {
  let at = from + 1;
  for (;;) {
    TAG_MARK.lastIndex = at;
    const mark = TAG_MARK.exec(source);
    if (!mark || mark[0] === '<') throw damaged();
    if (mark.index - from > MAX_TAG) throw new OfficeError('A part of this file has a tag that is too long.');
    if (mark[0] === '>') return mark.index;
    const close = source.indexOf(mark[0], mark.index + 1);
    if (close < 0) throw damaged();
    at = close + 1;
  }
}

/**
 * @typedef {{ text: string } | { skip: true }
 *   | { name: string, rest: string, closing: boolean, empty: boolean }} Token
 */

/** The pieces of a part in order, read in one pass. */
function* tokens(/** @type {string} */ source) {
  let at = 0;
  while (at < source.length) {
    if (source[at] !== '<') {
      const next = source.indexOf('<', at);
      const to = next < 0 ? source.length : next;
      yield /** @type {Token} */ ({ text: decodeEntities(source.slice(at, to)) });
      at = to;
      continue;
    }
    const delimited = DELIMITED.find(([open]) => source.startsWith(open, at));
    if (delimited) {
      const [open, close] = delimited;
      const to = source.indexOf(close, at + open.length);
      if (to < 0) throw damaged();
      yield /** @type {Token} */ (open === '<![CDATA[' ? { text: source.slice(at + open.length, to) } : { skip: true });
      at = to + close.length;
      continue;
    }
    const to = tagEnd(source, at);
    const inside = source.slice(at + 1, to);
    const closing = inside.startsWith('/');
    TAG_NAME.lastIndex = closing ? 1 : 0;
    const name = TAG_NAME.exec(inside)?.[0];
    if (!name) throw damaged();
    const rest = inside.slice(TAG_NAME.lastIndex);
    yield /** @type {Token} */ ({ name, rest, closing, empty: inside.endsWith('/') });
    at = to + 1;
  }
}

/**
 * @param {string} source an XML part
 * @returns {XmlElement} its root element
 */
export function parseXml(source) {
  if (/<!(DOCTYPE|ENTITY)/i.test(source)) throw new OfficeError('This file declares XML entities, which are refused.');
  /** @type {XmlElement} */
  const document = { name: '', attrs: {}, children: [] };
  const open = [document];
  for (const token of tokens(source)) {
    const parent = open[open.length - 1];
    if ('text' in token) parent.children.push(token.text);
    else if ('skip' in token) continue; // a comment or processing instruction
    else if (token.closing) {
      if (open.length === 1 || parent.name !== token.name) {
        throw new OfficeError('A part of this file is damaged (XML).');
      }
      open.pop();
    } else {
      const element = { name: token.name, attrs: attributes(token.rest), children: [] };
      parent.children.push(element);
      if (!token.empty) open.push(element);
      if (open.length > MAX_DEPTH) throw new OfficeError('A part of this file is nested too deeply.');
    }
  }
  const root = document.children.find((node) => typeof node !== 'string');
  if (open.length !== 1 || !root) throw new OfficeError('A part of this file is damaged (incomplete XML).');
  return /** @type {XmlElement} */ (root);
}

/** @type {(node: XmlNode, out: string[]) => void} */
function write(node, out) {
  if (typeof node === 'string') {
    out.push(escapeXml(node));
    return;
  }
  out.push('<', node.name);
  for (const [name, value] of Object.entries(node.attrs)) out.push(' ', name, '="', escapeXml(value), '"');
  if (!node.children.length) {
    out.push('/>');
    return;
  }
  out.push('>');
  for (const child of node.children) write(child, out);
  out.push('</', node.name, '>');
}

/**
 * @param {XmlElement} root
 * @returns {string} a whole part, with its declaration
 */
export function serializeXml(root) {
  const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'];
  write(root, out);
  return out.join('');
}

/**
 * @param {XmlElement} element
 * @param {string} name
 * @returns {XmlElement | undefined} the first child with that name
 */
export function child(element, name) {
  return /** @type {XmlElement | undefined} */ (
    element.children.find((node) => typeof node !== 'string' && node.name === name));
}

/**
 * @param {XmlElement} element
 * @param {string} [name]
 * @returns {XmlElement[]} the child elements, or those with that name
 */
export function children(element, name) {
  return /** @type {XmlElement[]} */ (
    element.children.filter((node) => typeof node !== 'string' && (!name || node.name === name)));
}

/**
 * Every element below this one with the name, in document order.
 * @param {XmlElement} element
 * @param {string} name
 * @param {XmlElement[]} [found]
 */
export function descendants(element, name, found = []) {
  for (const node of children(element)) {
    if (node.name === name) found.push(node);
    descendants(node, name, found);
  }
  return found;
}

/** @type {(element: XmlElement) => string} the text inside an element */
export function textOf(element) {
  return element.children.map((node) => (typeof node === 'string' ? node : textOf(node))).join('');
}
