// @ts-check
// Finds {{fields}} in a Word document and puts values in their place. Word often splits what looks like one word
// across several runs (spelling marks, changes of formatting), so each paragraph is searched as one string and the
// value takes the formatting of the run where its field starts. A table row holding a vesting field is repeated
// once for each row of the vesting schedule.
import { writeOfficeZip, OfficeError, MAX_MADE, tooLargeToMake } from './officeZip.js';
import { children, serializeXml } from './officeXml.js';

/** @typedef {import('./officeXml.js').XmlElement} XmlElement */
/** @typedef {import('./docxRead.js').Docx} Docx */
/** @typedef {Record<string, string>} Values */
/** @typedef {{ element: XmlElement | null, text: string }} Atom a w:t element, or a gap no field may cross */

// Nothing in the pattern overlaps, so it takes time in step with the text. Spaces around the name are cut off in code:
// matching them in the pattern made it try every way of sharing them out, for minutes on a file of a kilobyte.
const FIELD = /\{\{([^{}\ue002]*)\}\}/g;
const nameOf = (/** @type {RegExpMatchArray} */ match) => match[1].trim().toLowerCase();
/** Far more fields than a real document has. Every one puts a value in, so their number bounds what is made. */
const MAX_FIELDS = 5000;
const MAX_BROKEN = 20;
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
  .flatMap((p) => [...textOfParagraph(p).matchAll(FIELD)].map(nameOf));

/** Table rows that are repeated: those with a vesting field and no such row inside them. */
function repeatingRows(/** @type {XmlElement} */ root) {
  /** @type {Set<XmlElement>} */
  const found = new Set();
  /** @type {(element: XmlElement) => boolean} whether a row that repeats is below the element */
  const walk = (element) => {
    let holds = false;
    for (const node of children(element)) {
      let repeats = walk(node);
      if (!repeats && node.name === 'w:tr' && namesIn(node).some((name) => name.startsWith(ROW_PREFIX))) {
        found.add(node);
        repeats = true;
      }
      holds ||= repeats;
    }
    return holds;
  };
  walk(root);
  return found;
}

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
  let total = 0;
  for (const root of docx.parts.values()) {
    const inRows = new Set([...repeatingRows(root)].flatMap((row) => paragraphs(row)));
    for (const p of paragraphs(root)) {
      const text = textOfParagraph(p);
      for (const match of text.matchAll(FIELD)) {
        total += 1;
        if (total > MAX_FIELDS) throw new OfficeError(`A template may hold at most ${MAX_FIELDS} fields.`);
        const name = nameOf(match);
        const field = fields.get(name) || { name, count: 0, outsideRow: 0 };
        field.count += 1;
        if (!inRows.has(p)) field.outsideRow += 1;
        fields.set(name, field);
      }
      const rest = text.replace(FIELD, ' ');
      const at = rest.search(/\{\{|\}\}/);
      if (at >= 0 && broken.length < MAX_BROKEN) {
        broken.push(rest.slice(Math.max(0, at - 20), at + 30).replaceAll(GAP, ' ').trim());
      }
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

/** @typedef {{ left: number }} Budget what may still be made, in characters of text */
/** @type {(budget: Budget, size: number) => void} */
const spend = (budget, size) => {
  budget.left -= size;
  if (budget.left < 0) throw tooLargeToMake();
};
/** @type {(element: XmlElement) => number} what an element costs to copy: its text, and something for itself */
const sizeOf = (element) => element.children.reduce(
  (/** @type {number} */ sum, node) => sum + (typeof node === 'string' ? node.length : sizeOf(node)), 20);

/** @typedef {{ from: number, to: number, value: string }} Place where a field stands in the paragraph's text */

/**
 * The text of one piece once the fields that touch it are filled. A value goes where its field starts.
 * @param {string} text the piece
 * @param {number} start its place in the paragraph
 * @param {Place[]} places in order
 * @param {number} first the first place that ends after the piece starts
 */
function filledText(text, start, places, first) {
  let out = '';
  let used = 0;
  for (let i = first; i < places.length && places[i].from < start + text.length; i += 1) {
    const { from, to, value } = places[i];
    out += text.slice(used, Math.max(used, from - start)) + (from >= start ? value : '');
    used = Math.min(text.length, to - start);
  }
  return out + text.slice(used);
}

function fillParagraph(/** @type {XmlElement} */ p, /** @type {Values} */ values, /** @type {Budget} */ budget) {
  const atoms = atomsOf(p);
  const whole = atoms.map((a) => a.text).join('');
  const places = [...whole.matchAll(FIELD)].map((match) => {
    const name = nameOf(match);
    if (!Object.hasOwn(values, name) || values[name] === '') throw new OfficeError(`There is no value for ${name}.`);
    spend(budget, values[name].length);
    return { from: match.index, to: match.index + match[0].length, value: values[name] };
  });
  if (!places.length) return false;
  // pieces and fields are both in order, so one pass over each is enough
  let start = 0;
  let first = 0;
  for (const atom of atoms) {
    const { length } = atom.text;
    while (first < places.length && places[first].to <= start) first += 1;
    if (atom.element && length && first < places.length && places[first].from < start + length) {
      atom.element.children = [filledText(atom.text, start, places, first)];
      atom.element.attrs['xml:space'] = 'preserve';
    }
    start += length;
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
  /** @type {Values} */ values, /** @type {Values[]} */ schedule, /** @type {Set<XmlElement>} */ done,
  /** @type {Budget} */ budget) {
  element.children = element.children.flatMap(/** @returns {import('./officeXml.js').XmlNode[]} */ (node) => {
    if (typeof node === 'string') return [node];
    if (!rows.has(node)) {
      repeatRows(node, rows, values, schedule, done, budget);
      return [node];
    }
    if (!schedule.length) throw new OfficeError('This award has no vesting schedule to put in the table.');
    return schedule.map((line) => {
      const copy = structuredClone(node);
      stripIdentifiers(copy);
      for (const p of paragraphs(copy)) {
        fillParagraph(p, { ...values, ...line }, budget);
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
  const budget = { left: MAX_MADE };
  for (const [name, root] of docx.parts) {
    /** @type {Set<XmlElement>} */
    const done = new Set();
    const rows = repeatingRows(root);
    if (rows.size) {
      // counted before anything is copied
      for (const row of rows) spend(budget, sizeOf(row) * schedule.length);
      repeatRows(root, rows, values, schedule, done, budget);
      changed.add(name);
    }
    for (const p of paragraphs(root)) {
      if (!done.has(p) && fillParagraph(p, values, budget)) changed.add(name);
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
