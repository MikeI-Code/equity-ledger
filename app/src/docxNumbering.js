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
  lowerLetter: letter,
  upperLetter: (n) => letter(n).toUpperCase(),
  lowerRoman: roman,
  upperRoman: (n) => roman(n).toUpperCase(),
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
  const levels = (numId, abstract) => {
    const found = children(abstract, 'w:lvl').reduce((all, lvl) => {
      all[Number(lvl.attrs['w:ilvl'])] = levelOf(lvl);
      return all;
    }, /** @type {Level[]} */ ([]));
    for (const override of children(/** @type {XmlElement} */ (nums.get(numId)), 'w:lvlOverride')) {
      const index = Number(override.attrs['w:ilvl']);
      const own = child(override, 'w:lvl');
      if (own) found[index] = levelOf(own);
      const start = val(override, 'w:startOverride');
      if (start !== undefined && found[index]) found[index] = { ...found[index], start: Number(start) };
    }
    return found;
  };

  return (numId, level) => {
    const list = resolve(numId);
    if (!list) return null;
    const all = levels(numId, list.abstract);
    const current = all[level];
    if (!current) return null;
    const counts = counters.get(list.id) || [];
    counters.set(list.id, counts);
    const overrides = children(/** @type {XmlElement} */ (nums.get(numId)), 'w:lvlOverride')
      .some((o) => child(o, 'w:startOverride'));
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
