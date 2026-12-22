// node src/promised.test.js : equity in waiting (promised, not issued) never counts until it is issued through a draft set.
import { sampleCompany, deriveState, capTable, promisedEquity, promisedSummary, promiseDraft, checkPromise, checkDraftSet, draftSetEntries, deadlines, nextSteps, stakeholderRefs, mergeStakeholders } from './model.js';
let failed = 0;
const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? 'ok   ' : 'FAIL ') + msg + (ok ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)); if (!ok) failed++; };
const d = sampleCompany(), pool = d.pools[0].id, D0 = '2026-11-30';
d.stakeholders.push({ id: 'adv', name: 'Ada Advisor', email: 'ada@x.test', type: 'individual', relationship: 'advisor' });
const before = JSON.stringify(capTable(d, deriveState(d, '2027-06-01')));
const p = { id: 'p1', holderId: 'adv', form: 'options', shares: 10000, agreedOn: D0, waitMonths: 3, poolId: pool, months: 24, cliffMonths: 3, every: 1 };
d.promised = [p];
const at = (day) => promisedEquity(d, day)[0];
eq([at('2026-12-22').status, at('2026-12-22').eligibleOn, at('2026-12-22').daysLeft], ['waiting', '2027-02-28', 68], 'waits three calendar months, also from the end of a month');
eq([at('2027-02-27').status, at('2027-02-28').status], ['waiting', 'ready'], 'ready on the day the period ends');
eq(JSON.stringify(capTable(d, deriveState(d, '2027-06-01'))), before, 'a promise changes nothing on the cap table');
eq(stakeholderRefs(d, 'adv'), 1, 'someone who was promised equity cannot be deleted by mistake');
const st = deriveState(d, '2027-03-01');
eq([deadlines(d, deriveState(d, '2026-12-22')).some(x => /Ada Advisor/.test(x.title) && x.date === '2027-02-28'), nextSteps(d, st).tasks.some(t => t.id === 'waiting-p1'), nextSteps(d, deriveState(d, '2026-12-22')).tasks.some(t => t.id === 'waiting-p1')], [true, true, false], 'the calendar shows the date, and a task appears only when it is ready');
eq(promisedSummary(d, st).short, [], 'the plan can cover it');
eq(promisedSummary({ ...d, promised: [{ ...p, shares: 99000000 }] }, st).short.length, 1, 'and it says so when a plan cannot');
eq(checkPromise(d, p), '', 'a complete promise is accepted');
for (const [k, v] of [['holderId', 'nobody'], ['shares', 0], ['shares', 1.5], ['agreedOn', ''], ['waitMonths', -1], ['months', 0], ['cliffMonths', 25], ['poolId', 'x']]) eq(!!checkPromise(d, { ...p, [k]: v }), true, `refuses ${k} = ${JSON.stringify(v)}`);
// ---- issuing
const set = promiseDraft(d, p, { id: 'ds1', price: 0.5 }); d.drafts = [set]; p.draftId = 'ds1';
eq([at('2027-03-01').status, checkDraftSet(d, set)], ['drafting', []], 'the draft set it makes passes the normal checks');
eq(at('2027-03-01').status, 'drafting', 'it is not offered twice while a draft is open');
set.rows = []; eq(at('2027-03-01').status, 'ready', 'taking it out of the draft puts it back');
d.drafts = []; eq(at('2027-03-01').status, 'ready', 'and so does deleting the draft');
const again = promiseDraft(d, p, { id: 'ds1', price: 0.5 }); d.drafts = [again];
d.ledger.push(...draftSetEntries(d, again, '2027-03-01').map((e, i) => ({ id: 'tx-' + i, ...e }))); Object.assign(again, { status: 'issued', issuedOn: '2027-03-01' });
const g = deriveState(d, '2027-03-01').grants.find(x => x.holderId === 'adv');
eq([at('2027-03-01').status, g.shares, g.vestStart, g.vested, g.strike], ['issued', 10000, D0, 1250, 0.5], 'issued once, vesting from the agreement so the three months served count');
eq(promisedSummary(d, deriveState(d, '2027-03-01')).total, 0, 'and it is no longer waiting');
// ---- restricted stock, cancelling and merging
const cls = d.classes.find(c => c.kind === 'common').id, r = { id: 'p2', holderId: 'adv', form: 'shares', shares: 2400, agreedOn: '2026-12-01', waitMonths: 3, classId: cls, months: 24, cliffMonths: 3, every: 1 };
const rs = promiseDraft(d, r, { id: 'ds2', price: 0.01 }); eq(checkDraftSet(d, rs), [], 'restricted stock passes the checks too');
d.ledger.push(...draftSetEntries(d, rs, '2027-03-01').map((e, i) => ({ id: 'ty-' + i, ...e })));
const c = deriveState(d, '2027-03-01').certs.find(x => x.holderId === 'adv'); eq([c.shares, c.vested, c.unvested], [2400, 300, 2100], 'and keeps its vesting terms on the certificate');
d.promised.push({ ...r, cancelledOn: '2027-01-01' }); eq(promisedEquity(d, '2027-03-01')[1].status, 'cancelled', 'a cancelled promise stays in the history');
d.stakeholders.push({ ...d.stakeholders.at(-1), id: 'adv2' }); eq(mergeStakeholders(d, 'adv2', 'adv').promised.map(x => x.holderId), ['adv2', 'adv2'], 'merging two records moves the promises');
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
