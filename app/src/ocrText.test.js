// Tests for OCR text clean-up and the text-vs-OCR page decision. The OCR engine itself needs a browser, so only
// the pure parts are tested here. Expected values are worked out by hand in the comments.
import { normalizeOcrText as norm, choosePageSource, MIN_TEXT_CHARS } from './ocrText.js';
import { parseCharter } from './model.js';

const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } else console.log('ok', m); };
const eq = (a, b, m) => assert(a === b, `${m}${a === b ? '' : ` (got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)})`}`);

// ---------- normalizeOcrText ----------
eq(norm('1O,OOO,OOO shares'), '10,000,000 shares', 'O read as zero inside a comma-grouped number');
eq(norm('l5,OOO,OOO'), '15,000,000', 'l read as one and O as zero in the same number');
eq(norm('5,oOO,OOO'), '5,000,000', 'lower-case o is read as zero too');
eq(norm('par value $O.OOOO1 per share'), 'par value $0.00001 per share', 'O/0 confusion in a dollar amount');
eq(norm('10,\n000,000'), '10,000,000', 'a number broken across lines after a comma is rejoined');
eq(norm('5, 000,000'), '5,000,000', 'a space after a thousands comma is closed');
eq(norm('1O,\nOOO,OOO'), '10,000,000', 'broken across lines and O/0 confused');
eq(norm('l0000 shares'), '10000 shares', 'a stray l inside a plain digit run');
eq(norm('authori-\nzed to issue'), 'authorized to issue', 'hyphenation across a line break is removed');
eq(norm('Series A-\n1 Preferred'), 'Series A-\n1 Preferred'.replace('\n', ' '), 'a hyphen before a digit or capital is a real hyphen, kept');
eq(norm('the   Corporation\tis  authorized  ,  to issue'), 'the Corporation is authorized, to issue', 'extra spaces and spaces before punctuation');
eq(norm('The name of the\ncorporation is\nAcme, Inc.'), 'The name of the corporation is Acme, Inc.', 'a line break inside a sentence becomes a space');
eq(norm('First paragraph.\n\n\n\nSecond.'), 'First paragraph.\n\nSecond.', 'paragraph breaks are kept, runs of blank lines shrink');
eq(norm('Section 4, Ill Stock and Olive Oil'), 'Section 4, Ill Stock and Olive Oil', 'words made of O, l and I are not turned into numbers');
eq(norm('No. 12 and Class A'), 'No. 12 and Class A', 'ordinary text is untouched');
const clean = 'The total number of shares is 12,000,000 shares, consisting of 10,000,000 shares of Common Stock, $0.00001 par value per share.';
eq(norm(clean), clean, 'clean text passes through unchanged');
eq(norm(norm('1O,OOO,OOO sha-\nres')), norm('1O,OOO,OOO sha-\nres'), 'normalising twice changes nothing more');
eq(norm(null), '', 'null gives an empty string');

// ---------- choosePageSource ----------
eq(MIN_TEXT_CHARS, 20, 'the default threshold is 20 non-space characters');
eq(choosePageSource(''), 'ocr', 'an empty text layer goes to OCR');
eq(choosePageSource('   \n  \t '), 'ocr', 'whitespace only goes to OCR');
eq(choosePageSource('Page 1 of 5'), 'ocr', 'a footer-only text layer (8 characters) goes to OCR');
eq(choosePageSource('a'.repeat(20)), 'ocr', 'exactly 20 characters is not more than 20');
eq(choosePageSource('a '.repeat(21)), 'text', '21 non-space characters (spaces ignored) use the text layer');
eq(choosePageSource('The name of this corporation is Acme, Inc.'), 'text', 'a real sentence uses the text layer');
eq(choosePageSource('abcdefghij klmno', 10), 'text', 'the threshold can be changed');

// ---------- parseCharter on an OCR-noisy Delaware charter ----------
// What a scan of a one-page charter might come back as: hyphenated line ends, O for 0, l for 1, a number split
// over two lines and ragged spacing. Expected, worked out by hand from the original wording:
//   name    Meridian Robotics, Inc.      state Delaware
//   total   15,000,000 shares            Common 10,000,000 at $0.00001      Preferred 5,000,000 at $0.00001
const noisy = `CERTIFICATE OF INCORPORA-
TION OF MERIDIAN ROBOTICS, INC.

FIRST:  The name of the corpora-
tion is Meridian  Robotics, Inc.

SECOND: The address of the registered office of the Corpora-
tion in the State of Delaware is 251 Little Falls Drive, Wilmington.

THIRD: The purpose of the Corpora-
tion is to engage in any lawful act or activity for which corporations may be organized under the General
Corporation Law of the State of Delaware.

FOURTH: The total number of shares of all classes of stock which the Corporation
is authorized to issue is l5,OOO,OOO shares, consisting of 1O,OOO,OOO shares of
Common Stock, $O.OOOO1 par value per share, and 5,
000,000 shares of Preferred Stock, $O.OOOO1 par value per share .`;
const pn = parseCharter(noisy);
eq(pn.name, 'Meridian Robotics, Inc.', 'noisy charter: company name');
eq(pn.state, 'Delaware', 'noisy charter: state');
eq(pn.totalAuthorized, 15000000, 'noisy charter: total authorized (l5,OOO,OOO is 15,000,000)');
assert(pn.classes.length === 2, 'noisy charter: two classes found');
assert(pn.classes[0].name === 'Common' && pn.classes[0].kind === 'common' && pn.classes[0].authorized === 10000000 && pn.classes[0].par === 0.00001, 'noisy charter: Common is 10,000,000 at $0.00001');
assert(pn.classes[1].name === 'Preferred' && pn.classes[1].kind === 'preferred' && pn.classes[1].authorized === 5000000 && pn.classes[1].par === 0.00001, 'noisy charter: Preferred is 5,000,000 at $0.00001 (number was split across a line break)');
eq(pn.par, 0.00001, 'noisy charter: par value');
assert(pn.classes.reduce((a, k) => a + k.authorized, 0) === pn.totalAuthorized, 'noisy charter: classes add up to the stated total');

console.log('ocrText tests passed');
