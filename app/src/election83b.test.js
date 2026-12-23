// node src/election83b.test.js : the Prepare 83(b) button fills the election from the ledger and never guesses a figure.
import { sampleCompany, promiseDraft, draftSetEntries } from './model.js';
import { TEMPLATES, renderTemplate } from './templates.js';
import { prepareElection, electionDoc, electionDiffers, electionSteps, restrictionText } from './election83b.js';
import { buildEnvelope } from './esign.js';
import { htmlToBlocks } from './pdf.js';
let failed = 0;
const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? 'ok   ' : 'FAIL ') + msg + (ok ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)); if (!ok) failed++; };
const has = (r, re) => r.notes.some(n => re.test(n));

// an advisor whose promised shares are issued after a three-month wait, through the same draft set the app uses
const make = ({ fmv = 0.02, price = 0.0001, cliff = 6, address = '1 Test Way, Springfield' } = {}) => {
  const d = sampleCompany(), common = d.classes.find(c => c.kind === 'common').id;
  d.stakeholders.push({ id: 'adv', name: 'Ada Advisor', email: 'ada@x.test', type: 'individual', relationship: 'advisor', address });
  d.fmvs = fmv ? [{ id: 'f', date: '2026-12-01', value: fmv }] : [];
  const p = { id: 'p1', holderId: 'adv', form: 'shares', shares: 48000, agreedOn: '2026-10-14', waitMonths: 3, classId: common, months: 24, cliffMonths: cliff, every: 1 };
  d.promised = [p]; const set = promiseDraft(d, p, { id: 's1', price });
  d.ledger.push(...draftSetEntries(d, set, '2027-01-14').map(e => ({ id: 'tx', ...e }))); return { d, common };
};
const { d, common } = make(), r = prepareElection(d, 'tx', '2027-01-20'), v = r.values;
eq([v.txId, v.party, v.shares, v.cls, v.date, v.year, v.fmv, v.price, v.address], ['tx', 'adv', 48000, common, '2027-01-14', '2027', 0.02, 0.0001, '1 Test Way, Springfield'], 'the advisor, shares, class, date, value, price and address come from the records');
eq(v.restrictions, 'the shares vest monthly over 24 months from 2026-10-14, with nothing vesting in the first 6 months, and the company may buy back unvested shares at the original price if service ends', 'the vesting terms are the grant\'s own, not the template\'s founder terms');
eq([v.tin, has(r, /never stored/), has(r, /taxable income/), has(r, /already vested/)], ['_____-____-_______', true, true, false], 'the taxpayer ID stays blank; a price below fair value is pointed out');

const t = TEMPLATES.find(x => x.id === 'election83b'), html = renderTemplate(d, t, v);
eq([/48,000 shares/.test(html), /4,000,000/.test(html), /48 months with a 12-month/.test(html), html.includes('$960.00'), html.includes('$4.80'), html.includes('$955.20')], [true, false, false, true, true, true], 'the document shows the grant\'s figures and none of the founder defaults');
eq(t.fields.filter(f => !(f.name in v)).map(f => f.name), [], 'every field of the template is filled or deliberately left empty');

{ const r2 = prepareElection(make({ fmv: 0, address: '' }).d, 'tx', '2027-01-20');
  eq([r2.values.fmv, has(r2, /no 409A value was in force/), has(r2, /Address: none/)], ['', true, true], 'without a valuation the value is left empty and asked for'); }
{ const { d: x } = make(); x.fmvs[0].date = '2025-01-01'; eq(prepareElection(x, 'tx', '2027-01-20').values.fmv, '', 'an expired valuation is not used'); }
{ const { d: x } = make(); x.fmvs.push({ id: 'g', date: '2027-01-18', value: 5 }); eq(prepareElection(x, 'tx', '2027-01-20').values.fmv, 0.02, 'a valuation dated after the transfer is not used'); }
{ const { d: x } = make(); const pref = x.classes.find(c => c.kind === 'preferred'); if (pref) { x.ledger.find(e => e.id === 'tx').classId = pref.id; eq(prepareElection(x, 'tx', '2027-01-20').values.fmv, '', 'the common stock value is not used for preferred'); } }
{ const { d: x } = make(); delete x.ledger.find(e => e.id === 'tx').price; const q = prepareElection(x, 'tx', '2027-01-20'); eq([q.values.price, has(q, /no price/)], ['', true], 'a missing price is asked for, not taken as zero'); }
eq(has(prepareElection(make({ cliff: 3 }).d, 'tx', '2027-01-20'), /^6,000 of the 48,000 shares had already vested/), true, 'shares already vested on the transfer date are pointed out');

eq([prepareElection(d, 'tx', '2027-02-13') !== null, prepareElection(d, 'tx', '2027-02-14'), prepareElection(d, 'nope', '2027-01-20')], [true, null, null], 'offered through day 30, not after it, and not for an unknown entry');
{ const { d: x } = make(); x.elections83b = [{ id: 'e', txId: 'tx', filedOn: '2027-01-16' }]; eq(prepareElection(x, 'tx', '2027-01-20'), null, 'not offered once the mailing is recorded'); }

{ // a restricted stock award from a plan
  const { d: x } = make(); x.ledger.push({ id: 'rsa', type: 'grant', date: '2027-01-14', label: 'RSA-1', holderId: 'adv', poolId: x.pools[0].id, awardType: 'RSA', shares: 1000, strike: 0.02, vestStart: '2027-01-14', months: 12, cliffMonths: 0, every: 3 });
  const q = prepareElection(x, 'rsa', '2027-01-20').values; eq([q.shares, q.price, /vest quarterly over 12 months from 2027-01-14, and/.test(q.restrictions)], [1000, 0.02, true], 'restricted stock awards work too'); }
{ // corrected vesting terms win, and a hand-tracked issuance without vesting asks for the restrictions
  const { d: x } = make(); x.ledger.push({ id: 'am', type: 'vesting_amend', date: '2027-01-14', certId: 'tx', restricted: { vestStart: '2026-10-14', months: 36, cliffMonths: 6, every: 1 } });
  eq(/over 36 months/.test(prepareElection(x, 'tx', '2027-01-20').values.restrictions), true, 'corrected vesting terms are used');
  const e = x.ledger.find(z => z.id === 'tx'); delete e.restricted; x.ledger.pop(); x.elections83b = [{ id: 'e', txId: 'tx' }]; const q = prepareElection(x, 'tx', '2027-01-20');
  eq([q.values.restrictions, has(q, /no vesting terms/)], ['', true], 'no vesting terms: left empty and asked for'); }
eq(restrictionText(null), '', 'no terms, no text');

// the saved document is tied to its issuance; form values come back as text
d.documents = [{ id: 'other', templateId: 'election83b', values: { party: 'adv' } }, { id: 'doc', templateId: 'election83b', values: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) }];
eq([electionDoc(d, 'tx')?.id, electionDoc(d, 'x'), electionDiffers(d, d.documents[1], '2027-01-20')], ['doc', null, []], 'the saved election is found by its issuance and matches the ledger');
d.ledger.find(e => e.id === 'tx').shares = 50000;
eq(electionDiffers(d, d.documents[1], '2027-01-20'), ['shares'], 'a ledger entry changed afterwards is pointed out');

{ // the PDF sent for signature: signed on the election itself, which is one page the holder can mail
  const e = await buildEnvelope(d, { docId: 'election83b', kind: 'template', recordId: 'doc', title: 'Election', html, parties: { party: 'adv' } });
  eq([e.pageCount, e.request.signers.map(s => s.email), e.request.fields.map(f => `${f.page} ${f.type}`)], [4, ['ada@x.test'], ['1 signature', '1 date', '2 signature', '2 date', '3 signature', '3 date']], 'the election, letter and statement are a page each and signed in place, with instructions last');
  eq(e.request.fields.every(f => f.signer === e.request.signers[0].ref && f.x >= 0 && f.y >= 0 && f.x + f.width <= 1 && f.y + f.height <= 1), true, 'every field belongs to the holder and is on the page');
  eq(htmlToBlocks('<ol><li>Name:<br>TIN: 1 <b>x</b></li></ol>')[0].runs.map(r => r.t).join(''), 'Name:\nTIN: 1 x', 'line breaks are kept, so the ID and address have their own lines');
  eq(/Inc\.\./.test(html), false, 'no doubled full stop after the company name');
  eq(htmlToBlocks('<p>a</p><div style="page-break-before:always"></div><div class="sig"><div>A</div><div>B</div></div>').map(b => [b.type, b.sign]), [['p', null], ['break', null], ['sig', null]].map(([t]) => [t, undefined]), 'other documents keep their Signatures page');
}
const doc = { updated: '2027-01-21T10:00:00Z' }, at = Date.parse('2027-01-20T10:00:00Z'), step = (env, x = {}) => { const s = electionSteps(x, env); return [s.send, s.edit]; };
eq([step(null), step({ status: 'sent' }), step({ status: 'viewed' }), step({ status: 'completed', completedAt: at })], [[true, true], [false, false], [false, false], [false, true]], 'sent once; not edited while it is out');
eq(['declined', 'voided', 'expired'].map(status => step({ status })), [[true, true], [true, true], [true, true]], 'a declined, voided or expired copy can be sent again');
eq(step({ status: 'completed', completedAt: at }, doc), [true, true], 'changed after signing: it has to be signed again');
process.exitCode = failed ? 1 : 0;
