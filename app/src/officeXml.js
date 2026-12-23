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
 * @returns {string} the part as text
 */
export function decodePart(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new OfficeError('A part of this file is not UTF-8 text.');
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([^\s/<>!?]+)([^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*)>|([^<]+)|(<)/g;
const ATTRIBUTE = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** @type {(source: string) => Record<string, string>} */
function attributes(source) {
  /** @type {Record<string, string>} */
  const attrs = Object.create(null);
  for (const [, name, double, single] of source.matchAll(ATTRIBUTE)) attrs[name] = decodeEntities(double ?? single);
  return attrs;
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
  for (const [token, cdata, closing, name, rest, text, stray] of source.matchAll(TOKEN)) {
    const parent = open[open.length - 1];
    if (stray) throw new OfficeError('A part of this file is damaged (broken XML).');
    if (text !== undefined) parent.children.push(decodeEntities(text));
    else if (cdata !== undefined) parent.children.push(cdata);
    else if (name === undefined) continue; // a comment or processing instruction
    else if (closing) {
      if (open.length === 1 || parent.name !== name) throw new OfficeError('A part of this file is damaged (XML).');
      open.pop();
    } else {
      const element = { name, attrs: attributes(rest), children: [] };
      parent.children.push(element);
      if (!token.endsWith('/>')) open.push(element);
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
