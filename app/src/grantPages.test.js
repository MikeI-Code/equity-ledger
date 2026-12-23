// @ts-check
// node src/grantPages.test.js : the plan editor and the grant form that starts from a plan.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';
import { tx } from './testCompany.js';

const before = adminCompany();
const { app, show, html, ledger, reset, accepted } = await bootAdmin(structuredClone(before));
const count = before.ledger.length;
const plan = () => app.data().pools.find((/** @type {any} */ p) => p.id === 'plan');
const template = app.data().vestingTemplates[0];

// ---------- plan editor ----------
assert.match(show('settings'), /href="#\/plan\/plan"/);
assert.match(show('plan/plan'), /data-form="plan-save" data-id="plan"/);
const terms = {
  name: 'Stock Plan', classId: 'common', adoptedOn: '2023-05-01', boardApprovedOn: '2023-05-01',
  stockholderApprovedOn: '', expiresOn: '2033-05-01', awardTypes: ['ISO', 'RSU'], vestingTemplateId: template.id,
  documentId: '', window_default: '180', window_for_cause: '0', window_without_cause: '', window_good_reason: '',
  window_resignation: '', window_other: '', allowEarlyExercise: 'on', recycle: 'on',
};
await app.submit({ form: 'plan-save', id: 'plan' }, { ...terms, window_default: 'soon' });
assert.equal(plan().name, 'Plan', 'a refused plan is not saved');
assert.match(html(), /whole number of days/);
assert.match(html(), /value="Stock Plan"/, 'what was typed is kept');
await app.submit({ form: 'plan-save', id: 'plan' }, terms);
assert.deepEqual(plan(), {
  id: 'plan', name: 'Stock Plan', classId: 'common', adoptedOn: '2023-05-01', boardApprovedOn: '2023-05-01',
  expiresOn: '2033-05-01', awardTypes: ['ISO', 'RSU'], vestingTemplateId: template.id,
  exerciseWindow: { default: 180, for_cause: 0 }, allowEarlyExercise: true,
});
accepted(before);

show('plan/new');
await app.submit({ form: 'plan-save', id: 'new' }, {
  name: 'Second Plan', classId: 'common', shares: '500', reservedOn: '2026-01-02', recycle: '',
});
const added = app.data().pools[1];
assert.deepEqual([added.name, added.recycle], ['Second Plan', false]);
assert.deepEqual([ledger()[count].type, ledger()[count].poolId, ledger()[count].shares], ['pool', added.id, 500]);
accepted(before);

// ---------- grant form ----------
const withPlan = app.data();
// the plan's template brings its acceleration to the form as it is first drawn, not only after picking the plan again
const doubled = structuredClone(withPlan);
doubled.vestingTemplates.find((/** @type {any} */ t) => t.id === template.id).acceleration = 'double';
app.load(doubled);
assert.match(show('grants'), /<option value="double" selected>/);
app.load(withPlan);
let page = show('grants');
assert.match(page, /name="window_default" type="text" value="180"/, 'the form starts from the plan');
assert.match(page, new RegExp(`name="months" type="number" value="${template.months}"`));
assert.match(page, /value="NSO" disabled>/);
const fields = {
  label: 'ES-9', holderId: 'ada', poolId: 'plan', awardType: 'ISO', classId: 'common', shares: '100', strike: '4',
  date: '2026-12-01', vestingTemplateId: template.id, vestStart: '2026-12-01', months: '24', cliffMonths: '6',
  every: '1', acceleration: 'none', accelPct: '100', doubleTriggerWindowMonths: '12', preWindowMonths: '3',
  expiresOn: '', settleIn: 'cash', allowEarlyExercise: 'on', window_default: '180', window_for_cause: '0',
  fmvOverride: '',
};
const grants = ledger().length;
await app.submit({ form: 'grant' }, { ...fields, awardType: 'NSO' });
assert.equal(ledger().length, grants);
assert.match(html(), /does not allow NSO awards/);
assert.match(html(), /value="ES-9"/, 'what was typed is kept');
await app.submit({ form: 'grant' }, { ...fields, c0_name: 'Launch', c0_units: '10' });
assert.match(html(), /cannot be exercised early/);
await app.submit({ form: 'grant' }, { ...fields, shares: '100000' });
assert.match(html(), /are available in Stock Plan/);
await app.submit({ form: 'grant' }, fields);
assert.equal(ledger().length, grants + 1);
const made = ledger()[grants];
assert.deepEqual(
  [made.type, made.label, made.holderId, made.shares, made.strike, made.months, made.cliffMonths],
  ['grant', 'ES-9', 'ada', 100, 4, 24, 6],
);
assert.deepEqual(made.exerciseWindow, { default: 180, for_cause: 0 });
assert.equal(made.allowEarlyExercise, true);
accepted(withPlan);

// conditions
show('grants');
await app.submit({ form: 'grant' }, {
  ...fields, label: 'ES-10', allowEarlyExercise: '', c0_name: 'Launch', c0_kind: 'event', c0_units: '10',
  c0_due: '2027-12-31', c1_name: 'Revenue', c1_kind: 'target', c1_pct: '20', c1_min: '50', c1_max: '100',
});
const conditioned = ledger()[grants + 1];
assert.equal(conditioned.allowEarlyExercise, false, 'said outright where the plan allows it');
assert.deepEqual(conditioned.conditions.map((/** @type {any} */ c) => ({ ...c, id: '' })), [
  { id: '', name: 'Launch', kind: 'event', units: 10, due: '2027-12-31' },
  { id: '', name: 'Revenue', kind: 'target', pct: 20, minPct: 50, maxPct: 100 },
]);
accepted(withPlan);

// picking another plan brings in its terms and keeps the rest
reset(structuredClone(withPlan));
show('grants');
await app.change({
  name: 'poolId', value: added.id, form: { dataset: { form: 'grant' }, fields: { ...fields, shares: '77' } },
});
page = html();
assert.match(page, /name="shares" type="number" value="77"/);
assert.match(page, /name="window_default" type="text" value=""/);
assert.match(page, /name="months" type="number" value="48"/);
assert.doesNotMatch(page, /name="allowEarlyExercise" value="on" checked/);

// whether lapsed options return to the plan cannot change once some have lapsed
const lapsed = adminCompany();
lapsed.ledger.push(tx('gone', 'terminate', '2025-06-01', { grantId: 'g1', reason: 'resignation' }));
reset(lapsed);
show('plan/plan');
await app.submit({ form: 'plan-save', id: 'plan' }, { name: 'Plan', classId: 'common', recycle: '' });
assert.equal(plan().recycle, undefined);
assert.match(html(), /already lapsed/);

// what the form says is what the record holds
const fresh = adminCompany();
fresh.documents = [{ id: 'doc1', name: 'Plan.pdf' }];
reset(fresh);
const saved = ledger().length;
const sar = {
  ...fields, label: 'ES-20', awardType: 'SAR', vestingTemplateId: '', settleIn: 'shares', acceleration: 'double',
  accelIfNotAssumed: 'on', allowEarlyExercise: '', window_default: '', window_for_cause: '', strike: '3',
  fmvOverride: 'Board approved a lower price',
};
await app.submit({ form: 'grant' }, sar);
const granted = ledger()[saved];
assert.deepEqual([granted.awardType, granted.settleIn, granted.accelIfNotAssumed], ['SAR', 'shares', true]);
assert.equal(granted.fmvOverride.reason, 'Board approved a lower price');
show('plan/plan');
const editor = { ...terms, awardTypes: ['ISO', 'RSU', 'SAR'], vestingTemplateId: '', documentId: 'doc1' };
await app.submit({ form: 'plan-save', id: 'plan' }, editor);
assert.equal(plan().documentId, 'doc1');
accepted(fresh);

console.log('pass  plan editor and grant form');
process.exit(0);
