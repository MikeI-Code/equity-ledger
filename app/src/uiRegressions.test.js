// @ts-check
// node src/uiRegressions.test.js : behaviour of the screens that the frozen pages do not see.
import { mergeStakeholders, emptyCompany, normalizeData } from './model.js';
import { bootApp, freezeTimeAndRandom } from './testDom.js';
import { replaceForm } from './correctionsUi.js';
import { unmerge } from './mergeUndo.js';
import { comp } from './compliancePages.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
freezeTimeAndRandom();
const { richCompany } = await import('./testFixture.js');
const data = richCompany();
const app = await bootApp(data);
const fresh = async (/** @type {string} */ page) => {
  app.load(data);
  app.show('#/' + page);
};

// ---------- the consent pickers fill the form ----------
for (const [name, dataset, value] of /** @type {[string, Record<string, string>, string][]} */ ([
  ['template', { csTpl: '', body: 'board' }, 'ctpl_1'], ['draft set', { csSet: '' }, 'draft_1'],
])) {
  await fresh('consents');
  const form = await app.change({ dataset, value });
  assert(form.querySelector('[name="resolutions"]')?.value.length, `${name}: the resolutions are filled in`);
  assert(form.querySelector('[name="title"]')?.value.length, `${name}: and the title`);
}

// ---------- the exit slider ----------
await fresh('waterfall');
const before = app.app.innerHTML;
await app.input({ name: 'exitRange', value: '77000000' });
assert(app.app.innerHTML !== before && app.app.innerHTML.includes('77000000'), 'the slider moves the exit value');

// ---------- saving says so ----------
await fresh('compliance');
await app.submit({ form: 'fmv-add' }, {
  type: 'independent', value: '0.5', date: '2026-12-01', appraiser: 'Acme Test Inc.', reportDate: '2026-12-01',
});
assert(app.toasts().some((t) => t.includes('Value recorded.')), 'a recorded value is confirmed');
await fresh('deadlines');
await app.submit({ form: 'task-add' }, { title: 'File it', date: '2027-02-01' });
assert(app.toasts().some((t) => t.includes('Reminder added.')), 'an added reminder is confirmed');

// ---------- a redraw while a consent question is open ----------
for (const act of ['cs-withdraw', 'cs-del']) {
  await fresh('consent/cons_2');
  const asked = app.click({ act, id: 'cons_2' });
  app.show('#/consent/cons_2');
  await asked;
  const consent = app.data().consents.find((/** @type {any} */ c) => c.id === 'cons_2');
  assert(act === 'cs-del' ? !consent : consent?.withdrawn, `${act} acts on the company as it is now`);
}

// ---------- a SAFE conversion is removed and corrected as one ----------
const safe = { id: 's', type: 'safe', date: '2024-01-01', holderId: 'ada', amount: 100, label: 'SAFE-1' };
const converted = company({ ledger: [
  safe,
  tx('i', 'issue', '2024-06-01', { holderId: 'ada', classId: 'seed', shares: 100, price: 1, safeId: 's' }),
  tx('c', 'safe_convert', '2024-06-01', { safeId: 's', shares: 100 }),
] });
const added = () => app.data().ledger.slice(converted.ledger.length);
app.load(converted);
app.show('#/ledger');
app.answer('entered in error');
await app.click({ corr: 'void', id: 'c' });
assert(added().map((/** @type {any} */ e) => `${e.action}:${e.targetId}`).join() === 'void:i,void:c',
  'Remove on one half voids both');
app.load(converted);
app.show('#/ledger');
await app.click({ act: 'undo' });
assert(added().length === 2, 'Undo takes both back');
app.load(converted);
app.show('#/ledger');
await app.submit({ corrForm: '', id: 'c' }, { date: '2024-07-01', shares: '90', reason: 'typo' });
assert(added().map((/** @type {any} */ e) => `${e.targetId}:${e.entry.date}:${e.entry.shares}`).join()
  === 'c:2024-07-01:90,i:2024-07-01:90', 'a corrected date or number of shares is applied to both halves');

// ---------- figures typed for one company are not kept ----------
await fresh('compliance');
comp.totalAssets = 987654321;
// the sign-in page wires its own controls, which the stand-in does not have
app.app.querySelector = () => /** @type {any} */ ({ addEventListener() {}, focus() {} });
await app.click({ act: 'signout' });
assert(comp.totalAssets === 0, 'signing out forgets the typed figures');

// ---------- a negative reserve adjustment can be corrected ----------
assert(!/name="shares"[^>]*min=/.test(replaceForm(tx('p', 'pool', '2024-01-01', { shares: -5 }))),
  'a reserve change may be negative');
assert(/name="shares"[^>]*min="0"/.test(replaceForm(tx('i', 'issue', '2024-01-01', { shares: 5 }))),
  'other share counts may not');

// ---------- undoing a merge brings the record back ----------
/** @type {any} rows and promises carry only what a merge looks at */
const acme = normalizeData(emptyCompany('Acme Test Inc.'));
acme.stakeholders = [
  { id: 'keep', name: 'Ada Example', type: 'individual', relationship: 'founder' },
  {
    id: 'drop', name: 'Ada E', type: 'entity', relationship: 'investor', email: 'ada@example.test',
    address: '1 Test St',
  },
];
acme.promised = [{ id: 'pr', holderId: 'drop' }];
acme.drafts = [{ id: 'd', name: 'D', kind: 'options', rows: [{ holderId: 'drop', shares: 1 }] }];
const merged = mergeStakeholders(acme, 'keep', 'drop', { by: 'ada@example.test' });
const record = merged.ledger.at(-1);
const back = unmerge(merged, /** @type {any} */ (record));
const [kept, dropped] = ['keep', 'drop'].map((id) => back.stakeholders.find((/** @type {any} */ s) => s.id === id));
assert(JSON.stringify(dropped) === JSON.stringify(acme.stakeholders[1]), 'the merged record returns as it was');
assert(kept && !kept.email && !kept.address, 'what was copied to the kept record is taken back');
assert(back.promised?.[0].holderId === 'drop' && back.drafts?.[0].rows[0].holderId === 'drop',
  'its promises and draft rows return');
const edited = { ...merged, stakeholders: [{ ...merged.stakeholders[0], email: 'new@example.test' }] };
assert(unmerge(edited, /** @type {any} */ (record)).stakeholders[0].email === 'new@example.test',
  'a value changed since the merge is left alone');
const old = company();
assert(unmerge(old, tx('m', 'holder_merge', '2024-01-01', { fromId: 'z', toId: 'ada', fromName: 'Zed Example' }))
  .stakeholders.at(-1)?.name === 'Zed Example', 'an older merge brings the name back');
process.exit(process.exitCode || 0);
