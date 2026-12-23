// @ts-check
// node src/tagPages.test.js : tags on ledger entries, and department and extra fields on people.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';
import { extraFrom } from './personPages.js';
import { effectiveLedger } from './corrections.js';

const before = adminCompany();
const { app, show, html, ledger, reset, accepted } = await bootAdmin(structuredClone(before));
const count = before.ledger.length;
const person = (/** @type {string} */ id) => app.data().stakeholders.find((/** @type {any} */ s) => s.id === id);

// ---------- tags ----------
assert.match(show('ledger?sel=g1'), /data-form="entry-tags" data-id="g1"/);
await app.submit({ form: 'entry-tags', id: 'g1' }, { tags: 'board, <2024>', why: '' });
assert.equal(ledger().length, count);
assert.match(html(), /Say why the tags/);
assert.match(html(), /value="board, &lt;2024&gt;"/, 'what was typed is kept');
await app.submit({ form: 'entry-tags', id: 'g1' }, { tags: 'x'.repeat(41), why: 'Filing' });
assert.equal(ledger().length, count);
assert.match(html(), /up to 20 short labels/);
await app.submit({ form: 'entry-tags', id: 'g1' }, { tags: 'board, <2024>', why: 'Filing' });
const made = ledger()[count];
assert.deepEqual([made.type, made.targetId, made.action, made.reason], ['correction', 'g1', 'replace', 'Filing']);
assert.deepEqual(made.entry.tags, ['board', '<2024>']);
accepted(before);
assert.match(show('ledger'), /<span class="tag">&lt;2024&gt;<\/span>/);
show('ledger?sel=g1');
await app.submit({ form: 'entry-tags', id: 'g1' }, { tags: '', why: 'Not needed' });
const tagged = /** @type {any[]} */ (effectiveLedger(app.data())).find((e) => e.id === 'g1');
assert.deepEqual(tagged.tags, []);
accepted(before);

// ---------- people ----------
reset(structuredClone(before));
show('stakeholder/ada');
assert.match(html(), /data-form="sh-edit" data-id="ada"/);
const details = {
  name: 'Ada Example', email: '', type: 'individual', relationship: 'employee', title: 'Engineer', employeeId: '',
  costCenter: '', address: '', department: 'R&D', extra: 'Shirt size: M\nDesk: 4: left',
};
await app.submit({ form: 'sh-edit', id: 'ada' }, { ...details, extra: 'no colon here' });
assert.equal(person('ada').department, undefined);
assert.match(html(), /write it as Name: value/);
assert.match(html(), />no colon here<\/textarea>/, 'what was typed is kept');
await app.submit({ form: 'sh-edit', id: 'ada' }, details);
assert.equal(person('ada').department, 'R&D');
assert.deepEqual(person('ada').extra, { 'Shirt size': 'M', Desk: '4: left' });
assert.match(show('stakeholder/ada'), /R&amp;D/);
accepted(before);
await app.submit({ form: 'sh-edit', id: 'ada' }, { ...details, department: '', extra: '' });
assert.ok(!('department' in person('ada')) && !('extra' in person('ada')));

show('stakeholders');
await app.submit({ form: 'stakeholder' }, { ...details, name: 'Cy Example' });
assert.equal(app.data().stakeholders.at(-1).name, 'Cy Example');
assert.equal(app.data().stakeholders.at(-1).department, 'R&D');
accepted(before);
assert.match(extraFrom('a: 1\na: 2').problem, /twice/);

console.log('pass  tags and people');
process.exit(0);
