// @ts-check
// node src/equityEventPages.test.js : split, conversion and repricing forms, from the form to the ledger.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';
import { deriveState } from './model.js';

const before = adminCompany();
const { app, show, html, ledger, reset, accepted } = await bootAdmin(structuredClone(before));
const count = before.ledger.length;
const grant = () => /** @type {any} */ (deriveState(app.data()).grants.find((g) => g.id === 'g1'));

// ---------- split ----------
assert.match(show('equity-events'), /data-form="stock-split"/);
const split = {
  classId: 'all', numerator: '10', denominator: '1', date: '2026-12-01', note: 'Consent 4', auth_common: '1000000',
  par_common: '', auth_seed: '10000', par_seed: '',
};
await app.submit({ form: 'stock-split' }, { ...split, numerator: '0' });
assert.equal(ledger().length, count);
assert.match(html(), /ratio must be a whole number above zero/);
assert.match(html(), /value="Consent 4"/, 'what was typed is kept');

await app.submit({ form: 'stock-split' }, split);
assert.equal(ledger().length, count, 'the first press only previews');
assert.match(html(), /Share classes/);
assert.match(html(), /480 → <b>4,800<\/b>/);
assert.match(html(), />Record</);
app.decline();
await app.submit({ form: 'stock-split' }, split);
assert.equal(ledger().length, count, 'answering No records nothing');
await app.submit({ form: 'stock-split' }, split);
assert.equal(ledger().length, count + 1);
const made = ledger()[count];
assert.deepEqual(
  [made.type, made.classId, made.numerator, made.denominator, made.rounding, made.date],
  ['split', 'all', 10, 1, 'down', '2026-12-01'],
);
assert.deepEqual(made.authorizedBefore, { common: 100000, seed: 1000 });
assert.deepEqual(made.authorizedAfter, { common: 1000000, seed: 10000 });
assert.equal(made.parAfter, undefined);
assert.equal(grant().outstanding, 4800);
accepted(before);

// common only: the screen explains the percentages
reset(structuredClone(before));
show('equity-events');
await app.submit({ form: 'stock-split' }, { ...split, classId: 'common', auth_seed: '', auth_common: '' });
assert.match(html(), /count preferred shares as the common they convert into/);

// ---------- conversion ----------
reset(structuredClone(before));
assert.match(show('equity-events?tab=convert'), /data-form="preferred-conversion"/);
const convert = { certId: 'pref', shares: '500', toClassId: 'common', ratio: '', date: '2026-12-01', note: '' };
await app.submit({ form: 'preferred-conversion' }, convert);
assert.equal(ledger().length, count, 'more than the certificate holds is refused');
assert.match(html(), /conversion dated 2026-12-01 needs preferred shares/);
await app.submit({ form: 'preferred-conversion' }, { ...convert, shares: '40' });
assert.match(html(), /New certificates/);
await app.submit({ form: 'preferred-conversion' }, { ...convert, shares: '40' });
assert.equal(ledger().length, count + 1);
assert.deepEqual(
  [ledger()[count].type, ledger()[count].certId, ledger()[count].shares, ledger()[count].ratio],
  ['convert_class', 'pref', 40, 1],
);
accepted(before);

// ---------- repricing ----------
reset(structuredClone(before));
assert.match(show('equity-events?tab=reprice'), /data-form="option-reprice"/);
const reprice = {
  grantId: 'g1', strike: '0.5', date: '2026-12-01', reason: 'Fell under water', approvalRef: 'Minutes 7',
  fmvOverride: '',
};
await app.submit({ form: 'option-reprice' }, reprice);
assert.equal(ledger().length, count);
assert.match(html(), /below the fair market value/);
await app.submit({ form: 'option-reprice' }, { ...reprice, strike: '4' });
assert.match(html(), /\$1\.00.*→/s);
app.decline();
await app.submit({ form: 'option-reprice' }, { ...reprice, strike: '4' });
assert.equal(ledger().length, count, 'nor here');
await app.submit({ form: 'option-reprice' }, { ...reprice, strike: '4' });
assert.equal(ledger().length, count + 1);
assert.deepEqual(
  [ledger()[count].type, ledger()[count].grantId, ledger()[count].strike, ledger()[count].approvalRef],
  ['reprice', 'g1', 4, 'Minutes 7'],
);
assert.equal(grant().strike, 4);
accepted(before);

// a price below the fair market value goes through only with a reason, which the entry keeps
reset(structuredClone(before));
const low = { ...reprice, strike: '0.5', fmvOverride: 'Board approved' };
show('equity-events?tab=reprice');
await app.submit({ form: 'option-reprice' }, low);
await app.submit({ form: 'option-reprice' }, low);
assert.equal(ledger().at(-1).fmvOverride.reason, 'Board approved');
reset(structuredClone(before));
show('equity-events?tab=reprice');
await app.submit({ form: 'option-reprice' }, { ...reprice, strike: '4' });
await app.submit({ form: 'option-reprice' }, { ...reprice, strike: '4' });

// the repricing in the history says what changed, why and on what approval
const history = show('ledger?sel=' + ledger()[count].id);
assert.match(history, /\$1\.00 to \$4\.00\. Reason: Fell under water\. Approval: Minutes 7/);

// a name from the address bar that is not a tab shows the first one
assert.match(show('equity-events?tab=toString'), /data-form="stock-split"/);

console.log('pass  split, conversion and repricing screens');
process.exit(0);
