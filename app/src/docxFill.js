// @ts-check
// Finds {{fields}} in a Word document and puts values in their place. Word often splits what looks like one word
// across several runs (spelling marks, changes of formatting), so each paragraph is searched as one string and the
// value takes the formatting of the run where its field starts. A table row holding a vesting field is repeated
// once for each row of the vesting schedule.
import { writeOfficeZip, OfficeError } from './officeZip.js';
import { children, serializeXml } from './officeXml.js';

/** @typedef {import('./officeXml.js').XmlElement} XmlElement */
/** @typedef {import('./docxRead.js').Docx} Docx */
/** @typedef {Record<string, string>} Values */
/** @typedef {{ element: XmlElement | null, text: string }} Atom a w:t element, or a gap no field may cross */

const FIELD = /\{\{[\s\u00a0]*([^{}\ue002]*?)[\s\u00a0]*\}\}/g;
export const ROW_PREFIX = 'vesting.';
/** Stands for something between two pieces of text, so that no field is read across it. */
const GAP = '\ue002';
const GAPS = new Set(['w:tab', 'w:br', 'w:cr', 'w:sym', 'w:drawing', 'w:pict', 'w:object', 'w:fldChar',
  'w:footnoteReference', 'w:endnoteReference']);

/** The text pieces of one paragraph, not counting paragraphs nested inside it (text boxes). */
function atomsOf(/** @type {XmlElement} */ element, /** @type {Atom[]} */ atoms = []) {
  for (const node of children(element)) {
    if (node.name === 'w:p') continue;
    if (node.name === 'w:t') atoms.push({ element: node, text: node.children.join('') });
    else if (GAPS.has(node.name)) atoms.push({ element: null, text: GAP });
    else atomsOf(node, atoms);
  }
  return atoms;
}

/** @type {(element: XmlElement, found?: XmlElement[]) => XmlElement[]} */
function paragraphs(element, found = []) {
  if (element.name === 'w:p') found.push(element);
  for (const node of children(element)) paragraphs(node, found);
  return found;
}

const textOfParagraph = (/** @type {XmlElement} */ p) => atomsOf(p).map((atom) => atom.text).join('');
const namesIn = (/** @type {XmlElement} */ element) => paragraphs(element)
  .flatMap((p) => [...textOfParagraph(p).matchAll(FIELD)].map((m) => m[1].toLowerCase()));

/** Table rows that are repeated: those with a vesting field and no such row inside them. */
function repeatingRows(/** @type {XmlElement} */ root, /** @type {Set<XmlElement>} */ found = new Set()) {
  for (const node of children(root)) {
    repeatingRows(node, found);
    if (node.name !== 'w:tr') continue;
    const inner = [...found].some((row) => row !== node && contains(node, row));
    if (!inner && namesIn(node).some((name) => name.startsWith(ROW_PREFIX))) found.add(node);
  }
  return found;
}
/** @type {(outer: XmlElement, inner: XmlElement) => boolean} */
const contains = (outer, inner) => children(outer).some((node) => node === inner || contains(node, inner));

/**
 * What a template asks for.
 * @param {Docx} docx
 * @returns {{ fields: { name: string, count: number, outsideRow: number }[], broken: string[] }} broken holds the
 *   text around braces that do not make up a field
 */
export function scanFields(docx) {
  /** @type {Map<string, { name: string, count: number, outsideRow: number }>} */
  const fields = new Map();
  /** @type {string[]} */
  const broken = [];
  for (const root of docx.parts.values()) {
    const inRows = new Set([...repeatingRows(root)].flatMap((row) => paragraphs(row)));
    for (const p of paragraphs(root)) {
      const text = textOfParagraph(p);
      for (const match of text.matchAll(FIELD)) {
        const name = match[1].toLowerCase();
        const field = fields.get(name) || { name, count: 0, outsideRow: 0 };
        field.count += 1;
        if (!inRows.has(p)) field.outsideRow += 1;
        fields.set(name, field);
      }
      const rest = text.replace(FIELD, ' ');
      const at = rest.search(/\{\{|\}\}/);
      if (at >= 0) broken.push(rest.slice(Math.max(0, at - 20), at + 30).replaceAll(GAP, ' ').trim());
    }
  }
  return { fields: [...fields.values()], broken };
}

/** A line break in a value becomes a line break in the document. */
function breakLines(/** @type {XmlElement} */ element) {
  for (const node of children(element)) {
    if (node.name !== 'w:r') {
      breakLines(node);
      continue;
    }
    /** @type {import('./officeXml.js').XmlNode[]} */
    const items = [];
    for (const item of node.children) {
      if (typeof item === 'string' || item.name !== 'w:t' || !item.children.join('').includes('\n')) {
        items.push(item);
        continue;
      }
      item.children.join('').split('\n').forEach((line, index) => {
        if (index) items.push({ name: 'w:br', attrs: {}, children: [] });
        items.push({ name: 'w:t', attrs: { ...item.attrs }, children: [line] });
      });
    }
    node.children = items;
  }
}

function fillParagraph(/** @type {XmlElement} */ p, /** @type {Values} */ values) {
  const atoms = atomsOf(p);
  /** @type {number[]} */
  const starts = [];
  let length = 0;
  for (const atom of atoms) {
    starts.push(length);
    length += atom.text.length;
  }
  const matches = [...atoms.map((a) => a.text).join('').matchAll(FIELD)];
  if (!matches.length) return false;
  // from the last to the first, so that the places of the earlier ones stay good
  for (const match of matches.reverse()) {
    const name = match[1].toLowerCase();
    if (!Object.hasOwn(values, name) || values[name] === '') throw new OfficeError(`There is no value for ${name}.`);
    const from = match.index;
    const to = from + match[0].length;
    atoms.forEach((atom, i) => {
      const start = starts[i];
      const end = start + (atoms[i + 1] ? starts[i + 1] - start : length - start);
      if (!atom.element || end <= from || start >= to) return;
      const before = atom.text.slice(0, Math.max(0, from - start));
      const after = atom.text.slice(Math.min(atom.text.length, to - start));
      atom.text = before + (start <= from ? values[name] : '') + after;
      atom.element.children = [atom.text];
      atom.element.attrs['xml:space'] = 'preserve';
    });
  }
  return true;
}

/** A copy of a row may not repeat the identifiers Word expects to be unique. */
function stripIdentifiers(/** @type {XmlElement} */ element) {
  delete element.attrs['w14:paraId'];
  delete element.attrs['w14:textId'];
  element.children = element.children.filter((node) => typeof node === 'string'
    || !/^w:(bookmarkStart|bookmarkEnd|commentRangeStart|commentRangeEnd|commentReference)$/.test(node.name));
  for (const node of children(element)) stripIdentifiers(node);
}

function repeatRows(/** @type {XmlElement} */ element, /** @type {Set<XmlElement>} */ rows,
  /** @type {Values} */ values, /** @type {Values[]} */ schedule, /** @type {Set<XmlElement>} */ done) {
  element.children = element.children.flatMap(/** @returns {import('./officeXml.js').XmlNode[]} */ (node) => {
    if (typeof node === 'string') return [node];
    if (!rows.has(node)) {
      repeatRows(node, rows, values, schedule, done);
      return [node];
    }
    if (!schedule.length) throw new OfficeError('This award has no vesting schedule to put in the table.');
    return schedule.map((line) => {
      const copy = structuredClone(node);
      stripIdentifiers(copy);
      for (const p of paragraphs(copy)) {
        fillParagraph(p, { ...values, ...line });
        done.add(p); // an inserted value is never searched for fields again
      }
      return copy;
    });
  });
}

/**
 * Fills the text parts of an opened template in place.
 * @param {Docx} docx opened fresh; it is changed
 * @param {Values} values by field name; every field of the template must have one
 * @param {Values[]} [schedule] the vesting fields of each row of the schedule
 * @returns {Set<string>} the names of the parts that changed
 */
export function fillDocx(docx, values, schedule = []) {
  /** @type {Set<string>} */
  const changed = new Set();
  for (const [name, root] of docx.parts) {
    /** @type {Set<XmlElement>} */
    const done = new Set();
    const rows = repeatingRows(root);
    if (rows.size) {
      repeatRows(root, rows, values, schedule, done);
      changed.add(name);
    }
    for (const p of paragraphs(root)) {
      if (!done.has(p) && fillParagraph(p, values)) changed.add(name);
    }
    if (changed.has(name)) breakLines(root);
  }
  return changed;
}

/**
 * @param {Docx} docx after fillDocx
 * @param {Set<string>} changed what fillDocx returned
 * @returns {Uint8Array} the filled .docx; parts without fields are kept byte for byte
 */
export function packDocx(docx, changed) {
  const files = new Map(docx.files);
  const encoder = new TextEncoder();
  for (const name of changed) {
    files.set(name, encoder.encode(serializeXml(/** @type {XmlElement} */ (docx.parts.get(name)))));
  }
  return writeOfficeZip(files);
}
