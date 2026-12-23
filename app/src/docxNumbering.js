// @ts-check
// The numbers Word puts in front of clauses are not stored in the text. They are worked out here from
// numbering.xml, so that "Section 2(b)" still points at clause (b) of section 2 in the app's copy.
import { child, children } from './officeXml.js';

/** @typedef {import('./officeXml.js').XmlElement} XmlElement */
/** @typedef {{ start: number, format: string, text: string, legal: boolean, restart: number | null }} Level */
/** @typedef {{ label: string, bullet: boolean }} Label */

const val = (/** @type {XmlElement | undefined} */ e, /** @type {string} */ name) =>
  e && child(e, name)?.attrs['w:val'];

/** @type {(element: XmlElement) => Level} */
const levelOf = (element) => ({
  start: Number(val(element, 'w:start') ?? 0),
  format: val(element, 'w:numFmt') || 'decimal',
  text: val(element, 'w:lvlText') ?? '',
  legal: !!child(element, 'w:isLgl'),
  restart: child(element, 'w:lvlRestart') ? Number(val(element, 'w:lvlRestart')) : null,
});

// A file says where its lists start, and the label grows with the number: a start of a thousand million would take all
// the memory there is, and Infinity would never end. These are far past any clause a document has.
const MAX_ROMAN = 3999;
const MAX_LETTER = 26 * 30;
const MAX_LABEL_TEXT = 100;
/** Word lists have nine levels. */
const LEVELS = 9;
const isLevel = (/** @type {number} */ n) => Number.isInteger(n) && n >= 0 && n < LEVELS;
const bounded = (/** @type {number} */ n, /** @type {number} */ most, /** @type {string} */ format) => {
  if (!(n <= most && n >= 0)) throw new Error(`${format} past ${most}`);
  return n;
};

/** @type {(n: number) => string} */
function roman(n) {
  let out = '';
  let rest = n;
  for (const [value, letters] of /** @type {[number, string][]} */ ([[1000, 'm'], [900, 'cm'], [500, 'd'],
    [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']])) {
    while (rest >= value) {
      out += letters;
      rest -= value;
    }
  }
  return out;
}
/** Word counts past z as aa, bb, cc. */
const letter = (/** @type {number} */ n) =>
  String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);

/** @type {Record<string, (n: number) => string>} */
const FORMATS = {
  decimal: String,
  decimalZero: (n) => String(n).padStart(2, '0'),
  lowerLetter: (n) => letter(bounded(n, MAX_LETTER, 'lowerLetter')),
  upperLetter: (n) => letter(bounded(n, MAX_LETTER, 'upperLetter')).toUpperCase(),
  lowerRoman: (n) => roman(bounded(n, MAX_ROMAN, 'lowerRoman')),
  upperRoman: (n) => roman(bounded(n, MAX_ROMAN, 'upperRoman')).toUpperCase(),
  none: () => '',
};

/**
 * @param {XmlElement | null} numbering the root of numbering.xml
 * @param {(styleId: string) => string | undefined} styleNumId the list a numbering style points at
 * @returns {(numId: string, level: number) => Label | null} the label of the next paragraph of a list; throws an
 *   Error naming a format that cannot be reproduced
 */
export function numberer(numbering, styleNumId) {
  const abstracts = new Map((numbering ? children(numbering, 'w:abstractNum') : [])
    .map((a) => [a.attrs['w:abstractNumId'], a]));
  const nums = new Map((numbering ? children(numbering, 'w:num') : []).map((n) => [n.attrs['w:numId'], n]));
  /** @type {Map<string, (number | undefined)[]>} */
  const counters = new Map();
  /** @type {Set<string>} */
  const restarted = new Set();

  /** @type {(numId: string, seen?: number) => { id: string, abstract: XmlElement } | null} */
  const resolve = (numId, seen = 0) => {
    const num = nums.get(numId);
    const id = num && val(num, 'w:abstractNumId');
    const abstract = id === undefined ? undefined : abstracts.get(id);
    if (!abstract || id === undefined) return null;
    const link = val(abstract, 'w:numStyleLink');
    const linked = link ? styleNumId(link) : undefined;
    return linked && seen < 3 ? resolve(linked, seen + 1) : { id, abstract };
  };
  /** @type {(numId: string, abstract: XmlElement) => Level[]} */
  const readLevels = (numId, abstract) => {
    const found = children(abstract, 'w:lvl').reduce((all, lvl) => {
      const index = Number(lvl.attrs['w:ilvl']);
      if (isLevel(index)) all[index] = levelOf(lvl);
      return all;
    }, /** @type {Level[]} */ ([]));
    for (const override of children(/** @type {XmlElement} */ (nums.get(numId)), 'w:lvlOverride')) {
      const index = Number(override.attrs['w:ilvl']);
      if (!isLevel(index)) continue;
      const own = child(override, 'w:lvl');
      if (own) found[index] = levelOf(own);
      const start = val(override, 'w:startOverride');
      if (start !== undefined && found[index]) found[index] = { ...found[index], start: Number(start) };
    }
    return found;
  };
  // worked out once for each list, not again for each of its paragraphs
  /** @type {Map<string, { all: Level[], overrides: boolean }>} */
  const known = new Map();
  const listOf = (/** @type {string} */ numId, /** @type {XmlElement} */ abstract) => {
    let found = known.get(numId);
    if (!found) {
      const overrides = children(/** @type {XmlElement} */ (nums.get(numId)), 'w:lvlOverride')
        .some((o) => child(o, 'w:startOverride'));
      found = { all: readLevels(numId, abstract), overrides };
      known.set(numId, found);
    }
    return found;
  };

  return (numId, level) => {
    const list = resolve(numId);
    if (!list) return null;
    const { all, overrides } = listOf(numId, list.abstract);
    const current = all[level];
    if (!current) return null;
    const counts = counters.get(list.id) || [];
    counters.set(list.id, counts);
    if (overrides && !restarted.has(numId)) {
      restarted.add(numId);
      counts.length = level;
    }
    counts[level] = counts[level] === undefined ? current.start : /** @type {number} */ (counts[level]) + 1;
    for (let deeper = level + 1; deeper < counts.length; deeper += 1) {
      const restart = all[deeper]?.restart;
      // by default a deeper level starts again after any higher one; lvlRestart 0 means never
      if (restart !== 0 && (restart == null || level < restart)) counts[deeper] = undefined;
    }
    if (current.format === 'bullet') return { label: '•', bullet: true };
    if (current.text.length > MAX_LABEL_TEXT) throw new Error('a very long label');
    const label = current.text.replace(/%([1-9])/g, (_, digit) => {
      const index = Number(digit) - 1;
      const of = all[index] || current;
      const format = current.legal && index < level ? 'decimal' : of.format;
      const write = FORMATS[format];
      if (!write) throw new Error(format);
      return write(counts[index] ?? of.start);
    });
    return { label, bullet: false };
  };
}
