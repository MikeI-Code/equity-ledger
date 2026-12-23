// @ts-check
// node src/departurePages.test.js : the "Person leaves" page, from the form to the ledger and back.
import assert from 'node:assert/strict';
import { adminCompany, bootAdmin } from './testAdmin.js';
import { deriveState } from './model.js';

const before = adminCompany();
const { app, show, html, ledger, reset, accepted } = await bootAdmin(structuredClone(before));
const outstanding = () => deriveState(app.data()).grants.find((g) => g.id === 'g1')?.outstanding;

assert.match(show('departure'), /Person leaves/);
const page = show('departure?holder=ada');
assert.match(page, /data-form="departure" data-id="ada"/);
assert.match(page, />Preview</);

const count = ledger().length;
const fields = { date: '2026-06-30', reason: 'resignation', exercisableUntil: '2026-01-01' };
await app.submit({ form: 'departure', id: 'ada' }, fields);
assert.equal(ledger().length, count, 'a refused departure records nothing');
assert.match(html(), /before the departure/);
assert.match(html(), /value="2026-06-30"/, 'what was typed is kept');

const good = { date: '2026-06-30', reason: 'resignation', exercisableUntil: '' };
await app.submit({ form: 'departure', id: 'ada' }, good);
assert.equal(ledger().length, count, 'the first press only previews');
assert.match(html(), /Record departure/);
assert.match(html(), /G1/);

await app.submit({ form: 'departure', id: 'ada' }, { ...good, date: '2026-07-01' });
assert.equal(ledger().length, count, 'a changed form previews again');

// a change to the ledger makes the preview on screen stale: the next press previews again
const changedSince = structuredClone(app.data());
changedSince.ledger.push({ ...changedSince.ledger[0], id: 'reserve2', shares: 1 });
app.load(changedSince);
show('departure?holder=ada');
await app.submit({ form: 'departure', id: 'ada' }, { ...good, date: '2026-07-01' });
assert.equal(ledger().length, count + 1, 'previewed again, not recorded');
assert.equal(ledger().some((/** @type {any} */ e) => e.type === 'terminate'), false);
app.load({ ...changedSince, ledger: changedSince.ledger.slice(0, -1) });
show('departure?holder=ada');
await app.submit({ form: 'departure', id: 'ada' }, { ...good, date: '2026-07-01' });

// answering No records nothing
app.decline();
await app.submit({ form: 'departure', id: 'ada' }, { ...good, date: '2026-07-01' });
assert.equal(ledger().length, count, 'declined');

const kept = outstanding();
await app.submit({ form: 'departure', id: 'ada' }, { ...good, date: '2026-07-01' });
assert.equal(ledger().length, count + 1);
const entry = ledger()[count];
assert.equal(entry.type, 'terminate');
assert.equal(entry.grantId, 'g1');
assert.equal(entry.reason, 'resignation');
assert.equal(entry.date, '2026-07-01');
assert.equal(entry.by, 'ada@example.test');
assert.ok(entry.departureId);
accepted(before);
assert.notEqual(outstanding(), kept);

assert.match(show('departure'), /Reverse departure/);
await app.submit({ form: 'departure-reverse', id: entry.departureId }, { why: '' });
assert.equal(ledger().length, count + 1);
assert.match(html(), /Say why/);
app.decline();
await app.submit({ form: 'departure-reverse', id: entry.departureId }, { why: 'Recorded by mistake' });
assert.equal(ledger().length, count + 1, 'a declined reversal records nothing');
await app.submit({ form: 'departure-reverse', id: entry.departureId }, { why: 'Recorded by mistake' });
assert.equal(ledger().length, count + 2);
assert.equal(ledger()[count + 1].action, 'void');
assert.equal(outstanding(), kept, 'the award is back as it was');
accepted(before);

// options with an expiry date are still listed, and Manage equity leads to the forms of an award
const dated = adminCompany();
dated.ledger = dated.ledger.filter((/** @type {any} */ e) => e.id !== 'r1' && e.id !== 'pref');
Object.assign(dated.ledger[1], { expiresOn: '2034-01-01' });
reset(dated);
assert.match(show('departure?holder=ada'), /data-form="departure"/);
assert.match(show('manage'), /href="#\/grant\/g1">Net exercise<\/a>.*href="#\/grant\/g1">Cash out/s);

// ticking the box records the buy-back of unvested restricted shares
const restricted = adminCompany();
reset(restricted);
const buyBack = { date: '2025-06-30', reason: 'resignation', exercisableUntil: '', repurchase: 'on' };
show('departure?holder=bo');
await app.submit({ form: 'departure', id: 'bo' }, buyBack);
await app.submit({ form: 'departure', id: 'bo' }, buyBack);
assert.ok(ledger().some((/** @type {any} */ e) => e.type === 'repurchase' && e.date === '2025-06-30'));
accepted(restricted);

// award names are shown as text on the preview
const named = adminCompany();
Object.assign(named.ledger.find((/** @type {any} */ e) => e.id === 'g1'), { label: '<i>G1</i>' });
reset(named);
show('departure?holder=ada');
await app.submit({ form: 'departure', id: 'ada' }, good);
assert.match(html(), /<td>&lt;i&gt;G1&lt;\/i&gt;<\/td>/);
assert.doesNotMatch(html(), /<i>G1<\/i>/);

console.log('pass  person leaves screen');
process.exit(0);
