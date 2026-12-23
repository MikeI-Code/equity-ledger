// @ts-check
// Hostile Office files: every parser a company upload reaches must take time in step with its size, and refuse what
// is far beyond anything Word writes.
import assert from 'node:assert/strict';
import { openDocx } from './docxRead.js';
import { scanFields, fillDocx } from './docxFill.js';
import { docxToHtml } from './docxHtml.js';
import { parseXml, decodePart } from './officeXml.js';
import { numberer } from './docxNumbering.js';
import { readXlsx } from './xlsx.js';
import { docx, deflatedZip, run, para, row, numbered } from './testDocx.js';

/** Runs `work`, which may refuse the input, and fails when it takes longer than the bound. */
async function within(/** @type {number} */ ms, /** @type {() => unknown} */ work, /** @type {string} */ what) {
  const start = performance.now();
  let failed = null;
  try {
    await work();
  } catch (e) {
    failed = /** @type {Error} */ (e);
  }
  const took = performance.now() - start;
  assert(took < ms, `${what}: ${Math.round(took)} ms`);
  return failed;
}

// ---------- SEC-1: tags and attributes ----------
await within(1000, () => parseXml(`<a ${'b'.repeat(60000)}></a>`), 'an attribute name with no value');
await within(1000, () => parseXml(`<${'a'.repeat(60000)}`), 'a tag that never ends');
await within(1000, () => parseXml(`<a ${'b '.repeat(60000)}/>`), 'many names with no value');
assert(await within(1000, () => parseXml(`<a b="${'x'.repeat(2 * 1024 * 1024)}"/>`), 'a huge tag'), 'is refused');
const kept = parseXml('<?xml v="1"?><!-- <x> --><a one="1>2" two = \'<b>\' bare><b/><![CDATA[<c>]]>t &amp; u</a >');
assert.deepEqual([kept.attrs.one, kept.attrs.two, Object.keys(kept.attrs).length], ['1>2', '<b>', 2]);
assert.deepEqual(kept.children.map((c) => (typeof c === 'string' ? c : c.name)), ['b', '<c>', 't & u']);
for (const broken of ['<a><', '<a b="1></a>', '<a <b>></a>', '<!x><a/>', '<a><!-- </a>', '<a></b>', '< a></a>']) {
  assert.throws(() => parseXml(broken), /damaged/, broken);
}

// ---------- SEC-1: the size of a part ----------
const bytes = deflatedZip({ '[Content_Types].xml': '<Types/>',
  'word/document.xml': `<w:document><w:body>${' '.repeat(9 * 1024 * 1024)}</w:body></w:document>` });
await assert.rejects(openDocx(bytes), /too large/, 'a Word part far over any real document');
assert.throws(() => decodePart(new Uint8Array(20), 10), /too large/);

// ---------- SEC-2: fields ----------
const spaced = await openDocx(docx(para(run(`{{${' '.repeat(4000)}`))));
await within(1000, () => scanFields(spaced), 'braces followed by spaces');
await within(1000, () => fillDocx(spaced, {}), 'the same while filling');
const trimmed = await openDocx(docx(para(run('{{\u00a0 Holder.Name \u00a0}}'))));
assert.deepEqual(scanFields(trimmed).fields.map((f) => f.name), ['holder.name']);

// many fields in many runs, and many table rows, take time in step with their number
const many = await openDocx(docx(para(run('{{a}}').repeat(4000))));
await within(1500, () => fillDocx(many, { a: 'x' }), 'many fields in one paragraph');
const rows = await openDocx(docx(`<w:tbl>${row(['{{vesting.date}}']).repeat(4000)}</w:tbl>`));
await within(1500, () => scanFields(rows), 'many vesting rows');
const flood = await openDocx(docx(para(run('{{a}}'.repeat(6000)))));
assert(await within(1500, () => scanFields(flood), 'a flood of fields'), 'is refused');

// ---------- numbering ----------
/** A numbering part with one list in the format, starting where told. */
const list = (/** @type {string} */ format, /** @type {string} */ start, text = '%1.') => parseXml(
  `<w:numbering><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="${start}"/>`
  + `<w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl></w:abstractNum>`
  + '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>');
for (const [format, start] of [['lowerRoman', '1e999'], ['upperRoman', '1e12'], ['lowerLetter', '1e12']]) {
  const label = numberer(list(format, start), () => undefined);
  assert(await within(500, () => label('1', 0), `${format} from ${start}`), 'is refused');
}
assert.equal(numberer(list('lowerRoman', '4'), () => undefined)('1', 0)?.label, 'iv.');
assert(await within(500, () => numberer(list('decimal', '1', '%1'.repeat(5000)), () => undefined)('1', 0),
  'a label of thousands of parts'), 'is refused');
const deep = numberer(list('decimal', '1'), () => undefined);
await within(500, () => [deep('1', 4e9), deep('1', 0), deep('1', 1e8), deep('1', 0)], 'a level far past the ninth');
const listed = await openDocx(docx(para('One', numbered(0)) + para('Two', numbered(0))));
await within(1000, () => docxToHtml(listed), 'a small list');

// ---------- what is made from a template is bounded too ----------
/** A text box holding the inside, anchored in a paragraph. */
const boxed = (/** @type {string} */ inside) =>
  `<w:p><w:r><w:drawing><w:txbxContent>${inside}</w:txbxContent></w:drawing></w:r></w:p>`;
let nested = para('Innermost');
for (let i = 0; i < 22; i += 1) nested = boxed(nested);
const boxes = await openDocx(docx(nested));
/** @type {string} */
let body = '';
assert.equal(await within(1000, () => { body = docxToHtml(boxes).body; }, 'text boxes inside text boxes'), null);
assert.equal(body.split('Innermost').length, 2, 'each written once');

const noted = await openDocx(docx(para(run('x') + '<w:r><w:footnoteReference w:id="1"/></w:r>'.repeat(1000)), {
  'word/footnotes.xml': `<w:footnotes><w:footnote w:id="1">${para('n'.repeat(400000))}</w:footnote></w:footnotes>` }));
assert.match(String(await within(2000, () => docxToHtml(noted), 'one long footnote referred to often')), /too large/);

const table = await openDocx(docx(`<w:tbl>${row(['{{vesting.date}}']).repeat(2000)}</w:tbl>`));
const months = Array.from({ length: 400 }, () => ({ 'vesting.date': '2027-01-01' }));
assert.match(String(await within(2000, () => fillDocx(table, {}, months), 'rows times the schedule')), /too large/);

const repeated = await openDocx(docx(para(run('{{a}}').repeat(4000))));
assert.match(String(await within(1500, () => fillDocx(repeated, { a: 'v'.repeat(100000) }), 'a long value, often')),
  /too large/);

// ---------- spreadsheet number formats ----------
const book = deflatedZip({
  'xl/workbook.xml': '<workbook><sheets/></workbook>',
  'xl/styles.xml': `<styleSheet><numFmts><numFmt numFmtId="200" formatCode="${'['.repeat(100000)}"/></numFmts>`
    + '<cellXfs><xf numFmtId="200"/></cellXfs></styleSheet>',
});
assert.equal(await within(1000, () => readXlsx(book), 'a format of open brackets'), null);

console.log('officeLimits: ok');
