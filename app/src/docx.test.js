// @ts-check
// Word templates: fields split over runs, the repeating vesting row, numbering, what is refused, and the app's
// own document and PDF made from the result.
import assert from 'node:assert/strict';
import { openDocx } from './docxRead.js';
import { scanFields, fillDocx, packDocx } from './docxFill.js';
import { docxToHtml, documentPage, SIGNATURE_MARKS } from './docxHtml.js';
import { openOfficeZip } from './officeZip.js';
import { parseXml } from './officeXml.js';
import { htmlToBlocks, renderPdf } from './pdf.js';
import { docx, deflatedZip, run, para, row, numbered, headerPart } from './testDocx.js';

const template = docx([
  para(run('Option Agreement'), '<w:outlineLvl w:val="0"/>'),
  para(`${run('Granted to ')}${run('{', '<w:b/>')}<w:proofErr w:type="spellStart"/>${run('{hol')}${run('der.na')}`
    + `${run('me}}, price {{ award.price }}.')}`),
  para('Definitions', numbered(0)),
  para('The Plan', numbered(1)),
  para('The Board', numbered(1)),
  para('Exercise', numbered(0)),
  para('As in Section 1(b).', numbered(1)),
  `<w:tbl>${row(['Date', 'Shares'])}${row(['{{vesting.date}}', '{{vesting.shares}}'])}</w:tbl>`,
  para('{{signature.company}}'),
  para('{{signature.holder}}'),
].join(''), { 'word/header1.xml': headerPart(para('{{company.name}} confidential')) });

const opened = await openDocx(template);
const scan = scanFields(opened);
assert.deepEqual(scan.fields.map((f) => f.name).sort(), ['award.price', 'company.name', 'holder.name',
  'signature.company', 'signature.holder', 'vesting.date', 'vesting.shares'], 'fields split over runs are found');
assert.deepEqual(scan.broken, []);
assert.equal(scan.fields.find((f) => f.name === 'vesting.date')?.outsideRow, 0, 'vesting fields sit in a row');

const values = {
  'holder.name': 'Ada $& {{company.name}} <Example>', 'award.price': '$1.00', 'company.name': 'Acme Test Inc.',
  'signature.holder': SIGNATURE_MARKS.holder, 'signature.company': SIGNATURE_MARKS.company,
};
const changed = fillDocx(opened, values, [
  { 'vesting.date': '2027-01-01', 'vesting.shares': '250' },
  { 'vesting.date': '2028-01-01', 'vesting.shares': '750' },
]);
const { body, warnings, blockers } = docxToHtml(opened);
assert.deepEqual(blockers, []);
assert(warnings.some((w) => w.startsWith('Headers')), 'the layout that is lost is said');
assert(body.includes('<h1>Option Agreement</h1>'), body);
assert(body.includes('Ada $&amp; {{company.name}} &lt;Example&gt;'), 'values go in literally and are not rescanned');
assert(body.includes('price $1.00.'), 'a dollar sign survives');
assert(body.includes('<b>Ada'), 'the value takes the formatting of the run where the field starts');
for (const clause of ['1. Definitions', '(a) The Plan', '(b) The Board', '2. Exercise', '(a) As in Section 1(b).']) {
  assert(body.includes(clause), `numbering: ${clause} in ${body}`);
}
assert(body.includes('<tr><td>2027-01-01</td><td>250</td></tr><tr><td>2028-01-01</td><td>750</td></tr>'), body);
assert(body.includes('<div class="sig"><div>Company</div></div>') && body.includes('<div>Holder</div>'), body);
assert(body.startsWith('<p>Acme Test Inc. confidential</p>'), 'header text is carried over');

const page = documentPage('Option Agreement', body);
assert(!/Prepared from|Review with counsel/.test(page), 'nothing is added to the template\'s wording');
assert(htmlToBlocks(page).some((b) => b.type === 'sig'));
const signers = /** @type {any} */ ([{ ref: 'company', name: 'Bo Example' }]);
const pdf = await renderPdf(page, { signers });
assert(pdf.bytes.length > 1000 && pdf.fields.length === 3, 'the existing PDF path takes it');

const filled = packDocx(opened, changed);
const again = await openDocx(filled);
assert.deepEqual(scanFields(again).fields.map((f) => f.name), ['company.name'], 'only the inserted text is left');
const xml = new TextDecoder().decode((await openOfficeZip(filled)).get('word/document.xml'));
assert.equal(xml.split('w14:paraId').length - 1, 1, 'only the heading row keeps its identifier; copies carry none');
assert.equal(parseXml(xml).name, 'w:document', 'the filled part is well formed');

assert.throws(() => fillDocx(again, {}), /no value for company.name/);
const noRows = await openDocx(template);
assert.throws(() => fillDocx(noRows, values, []), /no vesting schedule/);

const refused = [
  [docx(para(`<w:ins w:id="1">${run('new words')}</w:ins>`)), /tracked changes/],
  [docx(para('x'), { 'word/vbaProject.bin': 'x' }), /macros/],
  [docx(para('x'), { 'word/_rels/settings.xml.rels':
    '<Relationships><Relationship Type="http://x/attachedTemplate" Target="http://x" TargetMode="External"/>'
    + '</Relationships>' }), /outside itself/],
  [docx(para('<w:r><w:instrText>INCLUDETEXT "c:/secret"</w:instrText></w:r>')), /outside content/],
  [docx(para('x'), { 'word/header1.xml': '<!DOCTYPE a [<!ENTITY b "c">]><w:hdr/>' }), /entities/],
  [deflatedZip({ 'a.txt': 'x' }), /not a Word document/],
  [new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), /old Office file/],
  [deflatedZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': new Uint8Array(21 * 1048576) }),
    /could not be opened/],
];
for (const [bytes, message] of /** @type {[Uint8Array, RegExp][]} */ (refused)) {
  await assert.rejects(() => openDocx(bytes), message);
}

const dropped = docxToHtml(await openDocx(docx(para(run('☐ tick'), '') + para(run('gone', '<w:strike/>'))
  + '<w:p><m:oMath><m:r><m:t>x=1</m:t></m:r></m:oMath></w:p>')));
assert.equal(dropped.blockers.length, 3, dropped.blockers.join(' | '));
assert.equal(scanFields(await openDocx(docx(para('an {{unclosed field')))).broken.length, 1);
console.log('docx ok');
