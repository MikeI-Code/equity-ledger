// Pure helpers for text that came out of OCR. No DOM, no OCR engine: these run under node tests.

// A page whose text layer has more than this many non-space characters is read as text; anything
// shorter is treated as a scanned image and sent to OCR.
export const MIN_TEXT_CHARS = 20;

// 'text' when the page's own text layer is meaningful, otherwise 'ocr'.
export function choosePageSource(layerText, min = MIN_TEXT_CHARS) {
  const n = String(layerText || '').replace(/\s+/g, '').length;
  return n > min ? 'text' : 'ocr';
}

const DIGIT_LIKE = '[0-9OolI]';
const hasRealDigit = (s) => /[0-9]/.test(s);
const fixDigits = (s) => s.replace(/[Oo]/g, '0').replace(/[lI]/g, '1');

/** More text than any document the readers know. What comes after it is not read. */
const MAX_TEXT = 1_500_000;

/**
 * Text no pattern can get stuck on. Very long runs of blanks, digits or unbroken letters are in no document people
 * sign, and the time some patterns take grows with the square of such a run, so they are cut short here, once, for
 * every reader.
 */
function calmText(input) {
  return String(input ?? '').slice(0, MAX_TEXT)
    .replace(/\s{60,}/g, (run) => (run.includes('\n') ? '\n\n' : ' '))
    .replace(/[0-9,.]{100,}/g, (run) => run.slice(0, 100))
    .replace(/\S{2000,}/g, (run) => run.slice(0, 2000));
}

// Cleans OCR output so parseCharter can read it. Conservative: it only touches digit groups, line
// breaks, hyphenation and spacing, and leaves clean text unchanged.
export function normalizeOcrText(input) {
  let t = calmText(input);
  t = t.replace(/\r\n?/g, '\n').replace(/\f/g, '\n').replace(/­/g, '').replace(/[  -​ ]/g, ' ');
  // Runs of spaces go first, and the patterns below take at most one: two open-ended runs side by side would take
  // time that grows with the square of the text.
  t = t.replace(/[ \t]+/g, ' ');
  // Hyphenation across a line break: "authori-\nzed" -> "authorized". Only when the next line continues in lower case.
  t = t.replace(/([A-Za-z])- ?\n ?([a-z])/g, '$1$2');
  // A number split across lines or spaces after a thousands comma: "10,000,\n000" -> "10,000,000".
  // The right-hand group must contain a real digit (or be all O's after a digit) so "4, Ill" is left alone.
  t = t.replace(new RegExp(`(?<![A-Za-z0-9])(${DIGIT_LIKE}{1,3}(?:,${DIGIT_LIKE}{3})*), ?\\n? ?(${DIGIT_LIKE}{3})(?![A-Za-z0-9])`, 'g'), (m, left, right) => {
    const ok = hasRealDigit(right) || (hasRealDigit(left) && /^[Oo]{3}$/.test(right));
    return ok ? `${left},${right}` : m;
  });
  // O/0 and l/1 mix-ups inside comma-grouped numbers: "1O,OOO,OOO" -> "10,000,000".
  t = t.replace(new RegExp(`(?<![A-Za-z0-9,.])${DIGIT_LIKE}{1,3}(?:,${DIGIT_LIKE}{3})+(?![A-Za-z0-9])`, 'g'), (m) => hasRealDigit(m) ? fixDigits(m) : m);
  // Dollar amounts with a decimal point: "$O.OOOO1" -> "$0.00001".
  t = t.replace(new RegExp(`(\\$\\s?)(${DIGIT_LIKE}*\\.${DIGIT_LIKE}+)(?![A-Za-z0-9])`, 'g'), (m, d, n) => hasRealDigit(n) ? d + fixDigits(n) : m);
  // Plain digit runs with at least two real digits and a stray O or l: "l0000" -> "10000".
  t = t.replace(new RegExp(`(?<![A-Za-z0-9,.])${DIGIT_LIKE}{4,}(?![A-Za-z0-9,])`, 'g'), (m) => (m.match(/[0-9]/g) || []).length >= 2 ? fixDigits(m) : m);
  // Spaces: none before punctuation, no trailing blanks; line breaks inside a
  // sentence become spaces, blank lines stay as paragraph breaks.
  t = t.replace(/ +([,.;:])/g, '$1').replace(/ ?\n ?/g, '\n');
  t = t.replace(/([^\n])\n(?!\n)/g, '$1 ').replace(/\n{3,}/g, '\n\n');
  return t.trim();
}
