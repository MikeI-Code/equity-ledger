// @ts-check
// The import page, driven through the app: templates, a file with a wrong row, then the corrected file added.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { company } from './testCompany.js';
import { writeCsv } from './csv.js';
import { readXlsx } from './xlsx.js';

const app = await bootApp(company({ stakeholders: [] }));
const html = () => app.app.innerHTML;
const until = async (/** @type {() => unknown} */ done) => {
  for (let turn = 0; turn < 500 && !done(); turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert(done(), html().slice(-2000));
};
const upload = (/** @type {string[][]} */ rows) => {
  const bytes = new TextEncoder().encode(writeCsv(rows));
  const file = { name: 'people.csv', size: bytes.length, arrayBuffer: async () => bytes.slice().buffer };
  return app.submit({ form: 'imp-check' }, { kind: 'people', file: /** @type {any} */ (file) });
};

app.show('#/import-sheet');
app.record.downloads.length = 0;
await app.click({ act: 'imp-template', kind: 'people' });
assert.deepEqual(app.record.downloads, ['import-people.xlsx']);
const sheets = await readXlsx(new Uint8Array(await app.record.blobs[app.record.blobs.length - 1].arrayBuffer()));
assert.deepEqual([sheets[0].name, sheets[0].rows[0][0], sheets[1].name], ['Import', 'Name', 'Help']);

await upload([['Name', 'Email'], ['Ada Example', 'ada@example.test'], ['<b>Bo</b>', 'nope']]);
await until(() => html().includes('rows are wrong'));
assert(html().includes('1 of 2 rows are wrong') && !html().includes('data-act="imp-apply"'));
assert.equal(app.data().stakeholders.length, 0);
app.record.downloads.length = 0;
await app.click({ act: 'imp-errors' });
assert.deepEqual(app.record.downloads, ['wrong-rows-people.xlsx']);

await upload([['Name', 'Email'], ['Ada Example', 'ada@example.test'], ['<b>Bo</b>', 'bo@example.test']]);
await until(() => html().includes('This will be added'));
assert(html().includes('Add &lt;b&gt;Bo&lt;/b&gt;') && app.data().stakeholders.length === 0, 'preview only');
await app.click({ act: 'imp-apply' });
assert.equal(app.data().stakeholders.length, 2);
console.log('sheet import pages ok');
