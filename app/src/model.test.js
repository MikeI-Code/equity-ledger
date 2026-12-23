import { sampleCompany, deriveState, capTable, modelRound, waterfall, vestedShares, estimateFMV } from './model.js';

import { base32Encode, totp, verifyTotp } from './totp.js';
const rfcSecret = base32Encode(new TextEncoder().encode('12345678901234567890'));
const codeAt59 = await totp(rfcSecret, 59000);
if (codeAt59 !== '287082') { console.error('FAIL one-time code matches RFC 6238 test value', codeAt59); process.exit(1); } else console.log('ok one-time code matches RFC 6238 test value');
const codeNow = await totp(rfcSecret, 1111111109000);
if (codeNow !== '081804' || !(await verifyTotp(rfcSecret, codeNow, 1111111109000 + 25000)) || (await verifyTotp(rfcSecret, codeNow, 1111111109000 + 120000))) { console.error('FAIL code window'); process.exit(1); } else console.log('ok code accepted within 30 s drift, refused 2 minutes later');
const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } else console.log('ok', m); };
const d = sampleCompany();
const st = deriveState(d, '2026-12-03');
const ct = capTable(d, st);
assert(ct.outstanding === 10000000, 'outstanding = founders 8M + seed 2M');
assert(ct.fullyDiluted === 11500000, 'fully diluted adds 1.5M plan');
const g = { shares: 4800, vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 1 };
assert(vestedShares(g, '2024-12-31') === 0, 'nothing before cliff');
assert(vestedShares(g, '2025-01-01') === 1200, 'cliff releases 25%');
assert(vestedShares(g, '2028-01-01') === 4800, 'fully vested');
const r = modelRound(d, st, { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: true });
assert(Math.abs(r.newShares * r.price - 5000000) < r.price * 2, 'investor shares × price = investment');
assert(Math.abs((st.pools[0].available + r.poolAdd) / r.post - 0.1) < 0.001, 'pool hits 10% post');
assert(Math.abs(r.price * (r.post - r.newShares) - 20000000) < 50, 'pre-money matches');
const lo = waterfall(d, st, 1000000);
// $2M seed preference and the $750K SAFE cash-out share a $1M exit pro rata (the SAFE ranks with preferred).
assert(Math.abs(lo.classPay[0].amount - 1000000 * 2 / 2.75) < 1 && Math.abs(lo.safePay[0].amount - 1000000 * 0.75 / 2.75) < 1 && !lo.safePay[0].converted, 'low exit: seed preference and SAFE cash-out split pro rata');
const hi = waterfall(d, st, 500000000);
assert(hi.classPay[0].converted, 'high exit: seed converts to common');
const total = hi.holders.reduce((a, h) => a + h.total, 0);
assert(Math.abs(total - 500000000) < 1, 'payouts add up to exit value');
const { healthChecks, milestoneDates } = await import('./model.js');
const hc = healthChecks(d, st);
assert(!hc.some(i => i.level === 'error'), 'sample company has no data errors');
const bad = JSON.parse(JSON.stringify(d)); bad.classes[0].authorized = 100;
assert(healthChecks(bad, deriveState(bad, '2026-12-03')).some(i => i.level === 'error'), 'over-issued class is flagged');
assert(milestoneDates(d)[0].date === '2025-05-01' && milestoneDates(d).some(m => m.label.includes('Series Seed Preferred financing')), 'key dates list financings, newest first');
const { safeScenario } = await import('./model.js');
const founder = d.stakeholders[0].id;
const sc = safeScenario(d, st, { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: true, extraSafes: [{ id: 'h1', name: 'Test', amount: 1000000, cap: 10000000, discount: 0 }] }, founder);
const sum = Object.values(sc.parts).reduce((a, b) => a + b, 0);
assert(Math.abs(sum - 1) < 1e-9, 'SAFE scenario parts add to 100%');
assert(sc.change < 0, 'founder is diluted by the round');
assert(sc.range[0].parts.holder < sc.range[8].parts.holder, 'higher pre-money leaves the founder more');
assert(Math.abs(sc.round.postMoney - (sc.round.price * sc.round.post)) < 1, 'post-money = price × post-round shares');
const f = estimateFMV(d, st, { scenarios: [{ name: 'a', exitValue: 50000000, probability: 100, years: 0 }], discountRate: 0.2, dlom: 0 });
assert(Math.abs(f.fmv - waterfall(d, st, 50000000).commonPer) < 1e-9, 'FMV with one scenario today = common per share');
const { convertibleAmount } = await import('./model.js');
const note = { kind: 'note', amount: 100000, rate: 0.08, date: '2025-01-01' };
assert(Math.abs(convertibleAmount(note, '2026-01-01') - 108000) < 1, 'note accrues simple interest for a year');
assert(convertibleAmount({ amount: 100000, date: '2025-01-01' }, '2026-01-01') === 100000, 'a SAFE converts its amount, no interest');
const terms = { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: false, onDate: '2026-01-01' };
const withSafe = modelRound(d, st, { ...terms, extraSafes: [{ id: 'x', amount: 100000, cap: 0, discount: 0.2, date: '2025-01-01' }] });
const withNote = modelRound(d, st, { ...terms, extraSafes: [{ id: 'x', ...note, cap: 0, discount: 0.2 }] });
assert(withNote.safes[0].shares > withSafe.safes[0].shares, 'a note gets more shares than an equal SAFE because of interest');
assert(Math.abs(withNote.safes[0].price / withNote.price - 0.8) < 1e-3 && Math.abs(withSafe.safes[0].price / withSafe.price - 0.8) < 1e-3, 'note and SAFE both convert at the 20% discounted round price');
const late = JSON.parse(JSON.stringify(d)); late.ledger.push({ id: 'n1', type: 'safe', kind: 'note', date: '2023-01-01', holderId: d.stakeholders[0].id, amount: 50000, rate: 0.05, maturity: '2024-01-01', cap: 0, discount: 0, label: 'NOTE-1' });
assert(healthChecks(late, deriveState(late, '2026-12-03')).some(i => i.text.includes('maturity')), 'health check flags a note past maturity');
const { employeeEquity } = await import('./model.js');
const team = employeeEquity(d, st);
assert(team.length === 4 && !team.some(r => r.relationship === 'advisor' || r.relationship === 'investor'), 'team equity lists founders and employees only');
const jordan = team.find(r => r.name === 'Jordan Lee');
assert(jordan.vested + jordan.unvested === jordan.outstanding, 'vested + unvested = outstanding');
assert(jordan.finalVestingDate === '2028-03-01', 'final vesting date is the end of the 48-month schedule');
assert(jordan.ntm === 100000, 'next 12 months vests a quarter of a 400k four-year grant');
assert(jordan.lastYear + jordan.thisYear + jordan.nextYear <= 400000 && jordan.thisYear === 100000, 'per-year vesting adds up');
const founderRow = team.find(r => r.name === 'Alex Rivera');
assert(founderRow.vested === 4500000 && founderRow.unvested === 0, 'shares held outright count as vested');
const { checkDraftSet, draftSetEntries, draftImpact } = await import('./model.js');
const hire = d.stakeholders.find(s => s.name === 'Priya Patel').id;
const okSet = { id: 'ds1', name: 'Hires', kind: 'options', status: 'draft', rows: [{ holderId: hire, poolId: d.pools[0].id, shares: 100000, strike: 0.3, months: 48, cliffMonths: 12, every: 1, vestStart: '2026-12-01' }] };
assert(checkDraftSet(d, okSet).length === 0, 'a valid option draft set passes its checks');
const bigSet = { ...okSet, rows: [{ ...okSet.rows[0], shares: 900000 }] };
assert(checkDraftSet(d, bigSet).some(t => t.includes('available')), 'a draft set larger than the pool is refused');
const sharesSet = { id: 'ds2', name: 'Big issue', kind: 'shares', status: 'draft', rows: [{ holderId: hire, classId: d.classes[0].id, shares: 20000000, price: 0.3 }] };
assert(checkDraftSet(d, sharesSet).some(t => t.includes('authorized')), 'a share draft over the authorized count is refused');
const entries = draftSetEntries(d, okSet, '2026-12-03');
assert(entries.length === 1 && entries[0].type === 'grant' && entries[0].label === 'ES-4', 'issuing a set creates numbered ledger grants');
const imp = draftImpact(d, okSet, '2026-12-03');
const { blackScholesCall, fmvAt, isoSplit, form3921, sbcExpense, qsbsStatus } = await import('./model.js');
assert(Math.abs(blackScholesCall(100, 100, 1, 0.05, 0.2) - 10.4506) < 0.01, 'Black-Scholes matches the textbook value 10.45');
assert(fmvAt(d, '2025-01-01').value === 0.25 && fmvAt(d, '2025-01-01').valid, '409A value in force is the latest one before the date');
assert(!fmvAt(d, '2026-10-01').valid, 'a 409A value expires after 12 months');
const lowStrike = JSON.parse(JSON.stringify(d)); lowStrike.ledger.find(t => t.label === 'ES-2').strike = 0.1;
assert(healthChecks(lowStrike, deriveState(lowStrike, '2026-12-03')).some(i => i.level === 'error' && i.text.includes('below the 409A')), 'a grant priced below the 409A value is flagged');
const big = JSON.parse(JSON.stringify(d)); big.ledger.push({ id: 'g9', type: 'grant', date: '2024-08-20', label: 'ES-9', holderId: hire, poolId: d.pools[0].id, shares: 1000000, strike: 1, vestStart: '2024-08-20', months: 48, cliffMonths: 12, every: 1, optionType: 'ISO' }); big.fmvs.push({ id: 'f9', date: '2024-08-19', value: 1, source: 't' });
const sp = isoSplit(big, deriveState(big, '2026-12-03')).find(r => r.label === 'ES-9');
assert(sp.isoShares + sp.nsoShares === 1000000 && sp.nsoShares > 0, 'ISO $100K rule moves the excess to NSO');
const ex = JSON.parse(JSON.stringify(d)); const es1 = ex.ledger.find(t => t.label === 'ES-1'); ex.ledger.push({ id: 'x1', type: 'exercise', date: '2025-10-01', grantId: es1.id, shares: 10000 });
const forms = form3921(ex, 2025);
assert(forms.length === 1 && forms[0].fmvOnExercise === 0.3 && forms[0].exercisePrice === 0.12, 'Form 3921 lists the ISO exercise with the 409A value on that day');
const sb = sbcExpense(d, st, { volatility: 0.6, riskFree: 0.04 });
assert(sb.grants.every(g => g.recognised <= g.fairValue + 1e-6) && sb.byYear.length > 0, 'expense never exceeds fair value');
const term = JSON.parse(JSON.stringify(d)); term.ledger.push({ id: 't1', type: 'terminate', date: '2024-12-01', grantId: term.ledger.find(t => t.label === 'ES-2').id });
const sbT = sbcExpense(term, deriveState(term, '2026-12-03')).grants.find(g => g.label === 'ES-2');
assert(Math.abs(sbT.recognised) < 1e-6, 'leaving before the cliff reverses all expense for that grant');
const qs = qsbsStatus(d, st, { grossAssets: 1000000 });
assert(qs.find(r => r.date === '2024-01-15').pctExcluded === 0, 'pre-July-2025 shares need five years');
assert(qsbsStatus(d, deriveState(d, '2029-02-01'), { grossAssets: 1000000 }).find(r => r.date === '2024-01-15').pctExcluded === 1, 'after five years the full gain is excluded');
const { nextSteps } = await import('./model.js');
const ns = nextSteps(d, st, { twoStepOn: false });
assert(ns.tasks.some(t => t.id === '2fa') && ns.tasks.some(t => t.id === 'emails'), 'tasks ask for two-step sign-in and missing emails');
assert(ns.recommendations.some(r => r.id === 'safemodel') && ns.recommendations.some(r => r.id === 'qsbs'), 'recommendations follow the company: outstanding SAFE, QSBS');
assert(ns.recommendations.some(r => r.id === '409a'), 'an expired 409A prompts a new one when options are in use');
assert(ns.snapshot.stakeholders === d.stakeholders.length && ns.snapshot.fullyDiluted === ct.fullyDiluted, 'snapshot matches the ownership table');
const fresh = nextSteps({ ...d, ledger: [], fmvs: [] }, deriveState({ ...d, ledger: [] }, '2026-12-03'));
assert(fresh.tasks.some(t => t.id === 'plan') && fresh.recommendations.some(r => r.id === 'raise'), 'a new company is told to set up a plan and model a first raise');
assert(imp.fdAfter === imp.fdBefore && imp.holders[0].after > imp.holders[0].before, 'granting from the pool raises the holder without changing fully diluted');
const { stakeholderReview, mergeStakeholders, stakeholderRefs, accessStatus, rule701, deadlines, delawareFranchiseTax } = await import('./model.js');
const dup = JSON.parse(JSON.stringify(d)); const orig = dup.stakeholders.find(s => dup.ledger.some(t => t.holderId === s.id));
dup.stakeholders.push({ id: 'dupe', name: orig.name.toUpperCase() + '.', type: 'individual', relationship: orig.relationship, email: '', address: '9 Test Road' });
dup.ledger.push({ id: 'dx', type: 'issue', date: '2025-01-01', holderId: 'dupe', classId: d.classes[0].id, shares: 100, price: 0.01 });
const rv = stakeholderReview(dup, deriveState(dup, '2026-12-03'));
assert(rv.some(i => i.kind === 'duplicate' && i.ids.includes('dupe') && i.ids.includes(orig.id)), 'review finds the same name written differently');
const before = capTable(dup, deriveState(dup, '2026-12-03')).rows.find(r => r.holderId === orig.id).shares;
const merged = mergeStakeholders(dup, orig.id, 'dupe');
assert(!merged.stakeholders.some(s => s.id === 'dupe') && capTable(merged, deriveState(merged, '2026-12-03')).rows.find(r => r.holderId === orig.id).shares === before + 100, 'merging moves holdings to the kept record');
assert(merged.stakeholders.find(s => s.id === orig.id).address === '9 Test Road' && stakeholderRefs(merged, 'dupe') === 0, 'merging fills blank details and leaves no references');
assert(accessStatus(d, st, { id: 'nobody' }).code === 'none', 'someone with nothing to hold has no access');
const r7 = rule701(d, st, { totalAssets: 20000000 });
assert(r7.dollarLimit === 3000000 && r7.withinLimit, 'Rule 701 limit is the larger of $1M and 15% of assets');
const dft = delawareFranchiseTax({ classes: [{ authorized: 10000000, par: 0.00001 }] }, { certs: [{ shares: 8000000 }] }, { grossAssets: 1000000 });
assert(dft.byShares === 250 + 999 * 85 && dft.byPar === 800 && dft.due === 800, 'Delaware tax: assumed-par method ($800 on $1.25M assumed capital) beats authorized shares ($85,165)');
const dl = deadlines(d, st, { from: '2026-12-03', months: 12 });
assert(dl.every((x, i) => i === 0 || dl[i - 1].date <= x.date) && dl.some(x => x.title.includes('409A')), 'deadlines are in date order and include the 409A renewal');
const withTask = deadlines({ ...d, tasks: [{ id: 'k', title: 'Board meeting', date: '2027-01-10', done: false }, { id: 'k2', title: 'Done', date: '2027-01-11', done: true }] }, st, { from: '2026-12-03' });
assert(withTask.some(x => x.title === 'Board meeting') && !withTask.some(x => x.title === 'Done'), 'open reminders appear, finished ones don\'t');
const { TEMPLATES, renderTemplate } = await import('./templates.js');
for (const t of TEMPLATES) { const html = renderTemplate(d, t, { party: orig.id, date: '2026-12-03' }); if (!html.includes(d.company.name.replace(/&/g, '&amp;')) || html.includes('undefined') || html.includes('NaN')) { console.error('FAIL template', t.id); process.exit(1); } }
console.log('ok every template fills in the company and party without gaps');
const { parseCharter, setupProgress, emptyCompany: emptyCo } = await import('./model.js');
const coi = `CERTIFICATE OF INCORPORATION. FIRST: The name of this corporation is Bluefin Labs, Inc. SECOND: The address of its registered office in the State of Delaware is 1 Main Street. FOURTH: The total number of shares of all classes of stock which the Corporation is authorized to issue is 12,000,000 shares, consisting of 10,000,000 shares of Common Stock, $0.00001 par value per share, and 2,000,000 shares of Preferred Stock, $0.00001 par value per share.`;
const pc = parseCharter(coi);
assert(pc.name === 'Bluefin Labs, Inc.' && pc.state === 'Delaware', 'certificate reader finds the name and state');
assert(pc.classes.length === 2 && pc.classes[0].authorized === 10000000 && pc.classes[1].kind === 'preferred' && pc.classes[0].par === 0.00001 && pc.totalAuthorized === 12000000, 'certificate reader finds each class, its authorized shares and par value');
const fresh2 = emptyCo('Test Co'); const sp0 = setupProgress(fresh2);
assert(!sp0.ready && sp0.problems.some(p => p.step === 'admin') && sp0.problems.some(p => p.step === 'shareholders'), 'a new company is not ready until admin, signatories and shareholders are added');
fresh2.company.admin = { name: 'A', email: 'a@example.com' }; fresh2.company.signatories = [{ name: 'A', title: 'President' }];
fresh2.ledger.push({ id: 'i1', type: 'issue', date: '2026-01-01', holderId: 'h', classId: fresh2.classes[0].id, shares: 1000, price: 0.0001 }); fresh2.stakeholders.push({ id: 'h', name: 'H' });
assert(setupProgress(fresh2).ready, 'setup is ready once the required steps are done');
fresh2.company.charterAuthorized = 12000000;
assert(setupProgress(fresh2).problems.some(p => p.step === 'classes'), 'a class total that disagrees with the certificate is flagged');

const { fundingRounds, journey, capOverview, classOwnership, topInvestors, awardsSummary, safeTermsMix, projectedDilution } = await import('./model.js');
const fr = fundingRounds(d);
assert(fr[0].kind === 'common' && fr.some(r => r.kind === 'priced') && fr.some(r => r.kind === 'safe') && fr.every((r, i) => !i || fr[i - 1].date <= r.date), 'funding rounds list founding stock, priced rounds and SAFEs in date order');
const pr = fr.find(r => r.kind === 'priced');
assert(Math.abs(pr.post - pr.price * pr.fd) < 1e-6 && pr.cash > 0, 'a priced round post-money is its price times fully diluted shares at closing');
const jn = journey(d);
assert(jn.length === fr.length && jn[jn.length - 1].raised === fr.reduce((a, r) => a + r.cash, 0), 'the journey adds up money raised round by round');
const ov = capOverview(d, st);
assert(ov.fullyDiluted === ct.fullyDiluted && ov.investors === ct.rows.filter(r => r.cash > 0).length && ov.byPrice > 0, 'the overview counts paying investors and values the company at the last round price');
const co = classOwnership(d, st);
assert(Math.abs(co.reduce((a, r) => a + r.pctFD, 0) - 1) < 1e-9, 'class ownership plus options and pool adds up to 100% fully diluted');
const ti = topInvestors(d, st, 5);
assert(ti.length <= 5 && ti.every((r, i) => !i || ti[i - 1].cash >= r.cash), 'top investors are ranked by money paid in');
const aw = awardsSummary(d, st);
assert(aw.length && aw.every(p => p.granted === p.exercised + p.cancelled + p.outstanding), 'each plan: granted = exercised + cancelled + outstanding');
const mx = safeTermsMix(d, { benchmarks: { p25: 8000000, p50: 12000000, p75: 20000000 } });
assert(mx.count >= 1 && mx.mix['cap-discount'] >= 1 && mx.rows[0].position === '50th–75th percentile' && mx.band === 'Under 5', 'SAFE terms are grouped by cap and discount and placed against entered benchmarks');
assert(Math.abs(projectedDilution({ raise: 2000000, preMoney: 8000000 }) - 0.2) < 1e-9 && Math.abs(projectedDilution({ raise: 2000000, preMoney: 8000000, poolTopUpPct: 10 }) - 0.28) < 1e-9 && projectedDilution({ dilutionPct: 15 }) === 0.15, 'projected dilution from round size, pre-money and pool top-up');

const { consentTally } = await import('./model.js');
const dirs = d.stakeholders.slice(0, 3).map(s => s.id);
const bc = { body: 'board', participants: dirs, circulated: true, responses: { [dirs[0]]: { answer: 'approve' }, [dirs[1]]: { answer: 'approve' } } };
assert(consentTally(d, st, bc).status === 'circulating' && consentTally(d, st, { ...bc, responses: { ...bc.responses, [dirs[2]]: { answer: 'approve' } } }).status === 'passed' && consentTally(d, st, { ...bc, responses: { ...bc.responses, [dirs[2]]: { answer: 'reject' } } }).status === 'failed', 'a board consent needs every director unless a lower threshold is set');
assert(consentTally(d, st, { ...bc, threshold: 'majority' }).status === 'passed', 'a board majority consent passes with 2 of 3');
const sc0 = { body: 'shareholder', circulated: true, responses: {} };
const vt = consentTally(d, st, sc0);
assert(vt.total === st.certs.reduce((a, c) => a + c.shares * (d.classes.find(k => k.id === c.classId).kind === 'preferred' ? (d.classes.find(k => k.id === c.classId).conversionRatio || 1) : 1), 0) && vt.status === 'circulating', 'shareholder votes are shares held, preferred as converted');
const bigV = vt.voters[0]; const enough = vt.voters.reduce((acc, v) => acc.w * 2 > vt.total ? acc : { w: acc.w + v.weight, ids: [...acc.ids, v.holderId] }, { w: 0, ids: [] });
assert(consentTally(d, st, { ...sc0, responses: Object.fromEntries(enough.ids.map(id => [id, { answer: 'approve' }])) }).passed && !consentTally(d, st, { ...sc0, threshold: 100, responses: { [bigV.holderId]: { answer: 'approve' } } }).passed, 'holders of a majority of votes can act by written consent; a 100% threshold needs everyone');
assert(consentTally(d, st, { ...sc0, circulated: false }).status === 'draft' && consentTally(d, st, { ...sc0, withdrawn: true }).status === 'withdrawn', 'draft and withdrawn consents are reported as such');

const { equityStatement } = await import('./model.js');
const withGrant = st.grants.find(g => g.outstanding > 0);
const es = equityStatement(d, st, withGrant.holderId, { exitValues: [50000000, 200000000] });
assert(es.options.vested + es.options.unvested === es.options.outstanding && es.grants.every(g => g.costToExercise === g.vested * g.strike), 'equity statement splits options into vested and unvested and prices the exercise');
assert(es.fmv > 0 && es.value.optionsAtFmv === es.grants.reduce((a, g) => a + Math.max(0, es.fmv - g.strike) * g.outstanding, 0), 'options are valued at the 409A value less the exercise price');
assert(es.scenarios.length === 2 && es.scenarios[1].payout >= es.scenarios[0].payout, 'a higher sale price never pays the holder less');

const { REPORTS, runReport } = await import('./reports.js');
let reportsOk = true;
for (const rp of REPORTS) { const r = runReport(d, rp, { asOf: '2026-12-03' }); for (const row of r.rows) for (const [k] of r.columns) { const v = row[k]; if (typeof v === 'number' && !Number.isFinite(v)) { reportsOk = false; console.error('bad value', rp.id, k); } } }
assert(reportsOk && REPORTS.length >= 15, 'every report runs on the example company without broken numbers');
const capRep = runReport(d, REPORTS.find(x => x.id === 'captable-summary'), { asOf: '2026-12-03' });
assert(Math.abs(capRep.rows.reduce((a, r) => a + (r.pctFD || 0), 0) - 1) < 1e-9, 'the ownership report adds up to 100% fully diluted');
const poolRep = runReport(d, REPORTS.find(x => x.id === 'pool-balance'), { asOf: '2026-12-03' });
assert(poolRep.rows.reduce((a, r) => a + r.available, 0) === ct.poolAvailable, 'pool balance report matches the cap table pool');
const mv = runReport(d, REPORTS.find(x => x.id === 'vesting-monthly'), { asOf: '2026-12-03', months: 6 });
assert(mv.columns.length === 2 + 6 + 1 && (!mv.rows.length || mv.rows[mv.rows.length - 1].grant === 'Total'), 'monthly vesting has one column per month and a total row');
const pick = runReport(d, REPORTS.find(x => x.id === 'directory'), { columns: ['email', 'name'] });
assert(pick.columns.map(c => c[0]).join() === 'name,email', 'customised reports keep only the chosen columns, in report order');

const { runScenario } = await import('./model.js');
const sw = runScenario(d, { type: 'waterfall', exitValue: 60000000, debt: 10000000, date: '2026-12-03' });
const swNoDebt = runScenario(d, { type: 'waterfall', exitValue: 50000000, date: '2026-12-03' });
assert(sw.net === 50000000 && Math.abs(sw.holders.reduce((a, h) => a + h.payout, 0) - swNoDebt.holders.reduce((a, h) => a + h.payout, 0)) < 1e-6, 'a waterfall scenario repays debt first, then splits what is left exactly like a debt-free sale of that size');
const early = runScenario(d, { type: 'waterfall', exitValue: 50000000, date: '2024-01-15' });
assert(early.holders.length <= sw.holders.length, 'an earlier exit date only counts securities issued by then');
const sr = runScenario(d, { type: 'round', preMoney: 40000000, investment: 10000000, poolPct: 10, date: '2026-12-03' });
assert(Math.abs(sr.newInvestorPct - 0.2) < 1e-6 && Math.abs(sr.holders.reduce((a, h) => a + h.after, 0) + sr.newInvestorPct + sr.poolPct - 1) < 1e-6, 'a finance-round scenario gives the new investor investment / post-money and everyone adds to 100%');

const { entityProfile, nextAnniversary, annualReportsDue } = await import('./model.js');
assert(nextAnniversary('2024-09-02', '2026-12-03') === '2027-09-02' && nextAnniversary('2024-12-03', '2026-12-03') === '2026-12-03', 'the next incorporation anniversary is on or after the as-of date');
const ent0 = { ...d, company: { ...d.company, state: 'Delaware', incorporated: '2024-09-02', agent: { name: 'Agent Co', address: '1 Main St', through: '2027-09-01' }, filings: [] } };
const ep0 = entityProfile(ent0, '2026-12-03');
assert(ep0.agent.renewsOn === '2027-08-05' && ep0.agent.status === 'active', 'the registered agent plan renews 28 days before the next anniversary');
assert(annualReportsDue(ent0, '2026-12-03').map(r => r.year).join() === '2024,2025' && !ep0.goodStanding, 'a Delaware company incorporated in 2024 owes its 2024 and 2025 reports by December 2026 and is at risk until they are recorded');
const ent1 = { ...ent0, company: { ...ent0.company, filings: [{ id: 'f1', year: 2024, filedOn: '2025-02-20', amount: 450 }, { id: 'f2', year: 2025, filedOn: '2026-02-20', amount: 450 }] } };
assert(entityProfile(ent1, '2026-12-03').goodStanding, 'recording the filing restores good standing');
assert(entityProfile({ ...ent1, company: { ...ent1.company, agent: { ...ent1.company.agent, through: '2026-10-01' } } }, '2026-12-03').agent.status === 'lapsed', 'an agent plan paid through a past date is lapsed');
assert(entityProfile({ ...ent1, company: { ...ent1.company, agent: undefined } }, '2026-12-03').agent.status === 'missing', 'no agent means not set');
const dl2 = deadlines(ent1, deriveState(ent1, '2026-12-03'), { from: '2026-12-03', months: 12 });
assert(dl2.some(x => x.title === 'Registered agent plan renews' && x.date === '2027-08-05') && dl2.filter(x => x.title.startsWith('Delaware annual')).every(x => x.date === '2027-03-01'), 'deadlines include the agent renewal and skip annual reports already filed');
console.log('entity checks ok');

const { fundraiseSummary } = await import('./model.js');
const frd = { ...d, fundraise: { target: 1000000, cap: 10000000, discount: 0.2, offers: [
  { id: 'a', holderId: 'x', amount: 250000, cap: '', discount: '', status: 'funded' },
  { id: 'b', holderId: 'y', amount: 250000, cap: 5000000, discount: '', status: 'signed' },
  { id: 'c', holderId: 'z', amount: 100000, cap: '', discount: 0, status: 'sent' },
  { id: 'e', holderId: 'w', amount: 500000, cap: '', discount: '', status: 'withdrawn' } ] } };
const fs1 = fundraiseSummary(frd);
assert(fs1.raised === 250000 && fs1.committed === 500000 && fs1.offered === 600000 && fs1.remaining === 500000 && Math.abs(fs1.pctOfTarget - 0.25) < 1e-9, 'only funded SAFEs count as raised; signed ones count as committed; withdrawn offers are left out');
assert(Math.abs(fs1.stakeFunded - 0.025) < 1e-9 && Math.abs(fs1.stakeCommitted - 0.075) < 1e-9 && Math.abs(fs1.stakeIfAll - 0.085) < 1e-9, 'each post-money SAFE converts into amount / post-money cap, using its own cap when set');
assert(fs1.rows.find(r => r.id === 'a').discount === 0.2 && fs1.rows.find(r => r.id === 'c').discount === 0, 'blank terms fall back to the fundraise standard; an explicit 0 discount stays 0');
assert(fundraiseSummary({ ...d, fundraise: undefined }).raised === 0, 'no fundraise means nothing raised');
console.log('fundraise checks ok');

const { packetStatus, transactionSummaries } = await import('./model.js');
const pk = { id: 'p1', holderId: 'h', shares: 1000000, price: 0.0001, months: 48, cliff: 12, date: '2026-11-20', docs: {} };
const ps0 = packetStatus(pk, '2026-12-03');
assert(ps0.status === 'prepared' && ps0.signable === 5 && ps0.due83b === '2026-12-20' && ps0.daysLeft === 17 && ps0.election === 'due' && Math.abs(ps0.purchasePrice - 100) < 1e-9, 'a new packet has 5 documents to sign, a purchase price of shares x price and an 83(b) deadline 30 days after purchase');
const pk2 = { ...pk, docs: { rspa: { status: 'signed' }, consent: { status: 'sent' }, ciiaa: { status: 'prepared' } } };
assert(packetStatus(pk2, '2026-12-03').status === 'out for signature' && packetStatus(pk2, '2026-12-03').signed === 1, 'a partly signed packet is out for signature');
const pk3 = { ...pk, docs: { rspa: { status: 'signed' }, consent: { status: 'signed' }, ciiaa: { status: 'signed' }, escrow: { status: 'signed' }, assign: { status: 'signed' } } };
assert(packetStatus(pk3, '2026-12-03').status === 'ready' && packetStatus({ ...pk3, txId: 't' }, '2026-12-03').status === 'issued', 'the guide needs no signature: five signatures make it ready, and issuing marks it issued');
assert(packetStatus(pk, '2026-12-25').election === 'missed' && packetStatus({ ...pk, election83b: { mailedOn: '2026-12-19' } }, '2026-12-25').election === 'filed' && packetStatus({ ...pk, election83b: { mailedOn: '2026-12-21' } }, '2026-12-25').election === 'filed late', 'the 83(b) election is filed on time, late or missed against the 30-day deadline');
const tsum = transactionSummaries({ packets: [pk2] }, () => 'Pat');
assert(tsum[0].type === 'hire_cofounder' && tsum[0].document_count === 6 && tsum[0].packets.map(x => x.status).join() === 'signed,sent,prepared,prepared,prepared,prepared' && tsum[0].name.includes('Pat'), 'transaction summaries list each document packet with its status');
const dl3 = deadlines({ ...d, packets: [pk] }, deriveState(d, '2026-12-03'), { from: '2026-12-03' });
assert(dl3.some(x => x.title === '83(b) election deadline' && x.date === '2026-12-20'), 'an unfiled 83(b) election appears on the deadlines calendar');
console.log('cofounder checks ok');

const { envelopeRequest, applySignuDoc, packetSigners, docStatusFromEnvelope } = await import('./esign.js');
const esd = { ...d, company: { ...d.company, signatories: [{ name: 'Ann Officer', title: 'CEO', email: 'ann@example.com', signs: ['consents', 'certificates'] }, { name: 'Bo Director', title: 'Director', email: 'bo@example.com', signs: ['consents'] }] }, stakeholders: [...d.stakeholders, { id: 'cf1', name: 'Cy Founder', email: 'cy@example.com' }], packets: [{ id: 'p9', holderId: 'cf1', shares: 1, price: 1, date: '2026-12-01', docs: {} }] };
const er = envelopeRequest(esd, esd.packets[0], 'rspa', { title: 'SPA', send: true });
assert(er.signers.map(s => s.ref).join() === 'company,holder-cf1' && er.fields.filter(f => f.type === 'signature').length === 2 && er.fields.every(f => f.x >= 0 && f.x + f.width <= 1 && f.y >= 0 && f.y + f.height <= 1) && er.send.permittedUseConfirmed === true && er.metadata.packetId === 'p9', 'a SignuDoc envelope request names the company signer and the co-founder, gives each a signature field on the page, and links back to the packet');
assert(packetSigners(esd, esd.packets[0], 'consent').length === 2 && packetSigners(esd, esd.packets[0], 'consent').every(s => s.step === 1), 'a board consent goes to every director who signs consents, all at the same step');
assert(!envelopeRequest(esd, esd.packets[0], 'ciiaa').send, 'without send the request makes a draft');
const envDone = { object: 'envelope', id: 'env1', status: 'completed', completedAt: '2026-12-02T10:00:00.000Z', metadata: { packetId: 'p9', doc: 'rspa' }, signers: [] };
const ap = applySignuDoc(esd, { type: 'envelope.completed', data: { envelope: envDone } });
assert(ap.length === 1 && esd.packets[0].docs.rspa.status === 'signed' && esd.packets[0].docs.rspa.signedOn === '2026-12-02' && esd.packets[0].docs.rspa.envelopeId === 'env1', 'a completed-envelope webhook marks that document signed');
applySignuDoc(esd, { data: [{ object: 'envelope', id: 'env2', status: 'declined', declinedAt: '2026-12-02T11:00:00Z', metadata: { packetId: 'p9', doc: 'consent' }, signers: [{ status: 'declined', declineReason: 'Wrong number' }] }, { object: 'envelope', id: 'x', status: 'sent', metadata: { packetId: 'other', doc: 'rspa' } }] });
assert(esd.packets[0].docs.consent.status === 'declined' && esd.packets[0].docs.consent.reason === 'Wrong number', 'a declined envelope from a list response is recorded with its reason; envelopes for other packets are ignored');
assert(docStatusFromEnvelope({ object: 'envelope', status: 'sent', sentAt: '2026-12-01T00:00:00Z', signers: [{ status: 'signed' }, { status: 'notified' }] }).signedBy === 1 && docStatusFromEnvelope({ object: 'x' }) === null, 'a sent envelope reports how many have signed; non-envelopes are ignored');
console.log('esign checks ok');

const { mfnUpgrades, votingPower, lastActivity } = await import('./model.js');
const mfnD = { ...d, ledger: [...d.ledger,
  { id: 'm1', type: 'safe', kind: 'safe', date: '2026-01-10', holderId: d.stakeholders[0].id, amount: 100000, cap: 0, discount: 0, label: 'SAFE-M1', mfn: true },
  { id: 'm2', type: 'safe', kind: 'safe', date: '2026-03-10', holderId: d.stakeholders[1].id, amount: 100000, cap: 12000000, discount: 0.1, label: 'SAFE-M2' },
  { id: 'm3', type: 'safe', kind: 'safe', date: '2026-04-10', holderId: d.stakeholders[1].id, amount: 100000, cap: 10000000, discount: 0, label: 'SAFE-M3' }] };
const mu = mfnUpgrades(mfnD, deriveState(mfnD, '2026-12-03')).find(u => u.safeId === 'm1');
assert(mu && mu.offer.cap === 10000000 && mu.fromSafeId === 'm3' && mu.candidates === 2, 'an uncapped MFN SAFE can adopt the later SAFE with the lowest cap');
const amended = { ...mfnD, ledger: [...mfnD.ledger, { id: 'a1', type: 'safe_amend', date: '2026-12-01', safeId: 'm1', cap: 10000000, discount: 0, fromSafeId: 'm3' }] };
const ams = deriveState(amended, '2026-12-03').safes.find(s => s.id === 'm1');
assert(ams.cap === 10000000 && ams.amendedOn === '2026-12-01' && deriveState(amended, '2026-11-30').safes.find(s => s.id === 'm1').cap === 0 && !mfnUpgrades(amended, deriveState(amended, '2026-12-03')).some(u => u.safeId === 'm1'), 'an amendment changes the SAFE terms from its date on, keeps the history, and clears the upgrade');
const noMfn = { ...mfnD, ledger: mfnD.ledger.map(t => t.id === 'm1' ? { ...t, mfn: false } : t) };
assert(!mfnUpgrades(noMfn, deriveState(noMfn, '2026-12-03')).some(u => u.safeId === 'm1'), 'SAFEs without an MFN clause get no upgrade');
const vst = deriveState(d, '2026-12-03'), vp = votingPower(d, vst);
const expVotes = vst.certs.reduce((a, c) => { const k = d.classes.find(x => x.id === c.classId); return a + (k.voting === false ? 0 : c.shares * (k.kind === 'preferred' ? (+k.conversionRatio || 1) : 1)); }, 0);
assert(Math.abs(vp.total - expVotes) < 1e-6 && Math.abs(vp.rows.reduce((a, r) => a + r.pct, 0) - 1) < 1e-9 && vp.controlGroupSize >= 1, 'voting power counts common one-for-one and preferred as converted, and shares add to 100%');
const nvD = { ...d, classes: d.classes.map(c => c.kind === 'preferred' ? { ...c, voting: false } : c) };
assert(votingPower(nvD, vst).preferredPct === 0 && votingPower(nvD, vst).nonVotingShares > 0, 'non-voting classes carry no votes');
assert(lastActivity(d) === d.ledger.reduce((m, t) => t.date > m ? t.date : m, ''), 'last activity is the latest ledger date');
console.log('mcp-gap checks ok');

const { proRataRights, modelRound: mr2, capTable: ct2 } = await import('./model.js');
const prD = { ...d, ledger: [...d.ledger, { id: 'pr1', type: 'safe', kind: 'safe', date: '2026-02-01', holderId: d.stakeholders[1].id, amount: 500000, cap: 8000000, discount: 0, label: 'SAFE-PR', proRata: true }] };
const prS = deriveState(prD, '2026-12-03');
const prR = mr2(prD, prS, { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: true });
const prx = proRataRights(prD, prS, prR);
const prRow = prx.rows.find(x => x.holderId === d.stakeholders[1].id);
const owned = (ct2(prD, prS).rows.find(x => x.holderId === d.stakeholders[1].id)?.fd || 0) + prR.safes.filter(s => s.safe.holderId === d.stakeholders[1].id).reduce((a, s) => a + s.shares, 0);
assert(prRow && Math.abs(prRow.pct - owned / (prR.post - prR.newShares)) < 1e-12 && prRow.maxShares === Math.floor(prRow.pct * prR.newShares), 'pro-rata share is ownership just before the new money, times the new shares');
assert(prx.totalShares + prx.leadShares === prR.newShares, 'pro-rata comes out of the round, so the round size stays the same');
assert(proRataRights(d, deriveState(d, '2026-12-03'), mr2(d, deriveState(d, '2026-12-03'), { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: true })).rows.every(x => x.labels.length), 'only SAFEs with a pro-rata right create allocations');
assert(proRataRights(prD, prS, mr2(prD, prS, { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: false })).rows.length === 0, 'no allocation when SAFEs do not convert in this round');
console.log('pro-rata checks ok');

{
  const pref = d.classes.find(c => c.kind === 'preferred');
  const st0 = deriveState(d, '2026-12-03');
  const holders = capTable(d, st0).rows.filter(x => (x.byClass[pref.id] || 0) > 0).sort((a, b) => b.byClass[pref.id] - a.byClass[pref.id]);
  const terms = { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: false };
  const all = { ...d, classes: d.classes.map(c => c.id === pref.id ? { ...c, proRata: true, majorInvestorMin: 0 } : c) };
  const rAll = proRataRights(all, st0, modelRound(all, st0, terms));
  assert(holders.length && holders.every(h => rAll.rows.some(x => x.holderId === h.holderId && x.labels.includes(pref.name))), 'a preferred class with a pro-rata right gives every holder of it an allocation');
  const big = holders[0].byClass[pref.id];
  const major = { ...d, classes: d.classes.map(c => c.id === pref.id ? { ...c, proRata: true, majorInvestorMin: big } : c) };
  const rMaj = proRataRights(major, st0, modelRound(major, st0, terms));
  assert(rMaj.rows.length === holders.filter(h => h.byClass[pref.id] >= big).length && rMaj.rows.every(x => x.labels.includes(pref.name)), 'with a major-investor threshold only holders at or above it get the right');
  assert(proRataRights(d, st0, modelRound(d, st0, terms)).rows.every(x => !x.labels.includes(pref.name)), 'classes without the right give no allocation');
  console.log('class pro-rata checks ok');
}

{
  const { fmvHistory } = await import('./model.js');
  const h = fmvHistory(d, '2026-12-03');
  const sorted = [...d.fmvs].sort((a, b) => a.date.localeCompare(b.date));
  assert(h.length === sorted.length && h[0].change === null && Math.abs(h[1].change - (sorted[1].value / sorted[0].value - 1)) < 1e-12, 'each value shows its change from the one before');
  assert(h.every((f, i) => !h[i + 1] || f.until <= h[i + 1].date), 'a value stops being current no later than the next value');
  assert(h.filter(f => f.current).length <= 1, 'at most one value is current');
  const grants = d.ledger.filter(t => t.type === 'grant' && t.date >= sorted[0].date);
  assert(h.reduce((a, f) => a + f.grants, 0) === grants.length, 'every grant made after the first value is tied to exactly one value');
  const withPref = h.filter(f => f.prefPrice);
  assert(withPref.every(f => Math.abs(f.ratio - f.value / f.prefPrice) < 1e-12), 'common / preferred is the 409A value over the last preferred price');
  const late = fmvHistory({ ...d, fmvs: [{ id: 'x', date: '2020-01-01', value: 0.01 }] }, '2026-12-03');
  assert(late[0].until === '2021-01-01' && late[0].endedBy === '12 months passed' && !late[0].current, 'an old value lapses after 12 months');
  console.log('409A history checks ok');
}

{
  const { majorInvestors, infoReports } = await import('./model.js');
  const pref = d.classes.find(c => c.kind === 'preferred');
  const st0 = deriveState(d, '2026-12-03');
  const holders = capTable(d, st0).rows.filter(x => (x.byClass[pref.id] || 0) > 0).sort((a, b) => b.byClass[pref.id] - a.byClass[pref.id]);
  const big = holders[0].byClass[pref.id];
  const withRights = { ...d, company: { ...d.company }, classes: d.classes.map(c => c.id === pref.id ? { ...c, infoRights: true, majorInvestorMin: big } : c) };
  const mi = majorInvestors(withRights, st0);
  assert(mi.filter(x => x.major).length === holders.filter(h => h.byClass[pref.id] >= big).length && mi.every(x => x.major === x.info && !x.proRata), 'major investors are the holders at or above the minimum; the class gives them information rights only');
  assert(mi.filter(x => !x.major).every(x => x.shortBy > 0), 'holders below the minimum show how many shares short they are');
  const first = d.ledger.filter(t => t.type === 'issue' && t.classId === pref.id).map(t => t.date).sort()[0];
  const reps = infoReports(withRights, '2026-12-03');
  assert(reps.length && reps.every(r => r.periodEnd >= first) && reps.every((r, i) => !i || reps[i - 1].due <= r.due), 'reports start with the first issue of a class with information rights and are in due order');
  const a25 = reps.find(r => r.key === 'annual-2025'), q3 = reps.find(r => r.key === 'q-2026-3');
  assert(a25 && a25.due === '2026-04-30' && q3 && q3.due === '2026-11-14' && !reps.some(r => /^q-\d+-4$/.test(r.key)), 'annual is due 120 days after year end, quarterly 45 days after Q1-Q3, and there is no Q4 quarterly');
  assert(q3.status === 'overdue', 'an unsent report past its due date is overdue');
  withRights.company.infoSent = { 'q-2026-3': '2026-11-20', 'annual-2025': '2026-04-01' };
  const reps2 = infoReports(withRights, '2026-12-03');
  assert(reps2.find(r => r.key === 'q-2026-3').status === 'sent late' && reps2.find(r => r.key === 'annual-2025').status === 'sent', 'sent reports are marked on time or late');
  const dl = deadlines(withRights, st0, { from: '2026-12-03', months: 12 });
  assert(!dl.some(x => /Q3 2026/.test(x.title)) && dl.some(x => x.link === 'rights' && /2026 annual/.test(x.title)), 'unsent reports appear on deadlines; sent ones drop off');
  assert(infoReports(d, '2026-12-03').length === 0, 'no reporting calendar without information rights');
  console.log('investor rights checks ok');
}

{
  const { boardComposition, electorate } = await import('./model.js');
  const st0 = deriveState(d, '2026-12-03');
  const common = d.classes.find(c => c.kind === 'common'), pref = d.classes.find(c => c.kind === 'preferred');
  const ec = electorate(d, st0, 'common'), ep = electorate(d, st0, pref.id), ea = electorate(d, st0, 'all');
  const sum = (kind) => st0.certs.filter(x => d.classes.find(c => c.id === x.classId).kind === kind).reduce((a, x) => a + x.shares * (kind === 'preferred' ? (+d.classes.find(c => c.id === x.classId).conversionRatio || 1) : 1), 0);
  assert(Math.abs(ec.total - sum('common')) < 1e-6 && Math.abs(ea.total - ec.total - electorate(d, st0, 'preferred').total) < 1e-6, 'each seat is elected by its group\'s votes; all stockholders is common plus preferred as converted');
  assert(!ec.controller || ec.rows[0].pct > 0.5, 'a holder controls a seat only with more than half of the group');
  const fA = d.stakeholders[0].id, fB = d.stakeholders[1].id;
  const bd = { ...d, consentSetup: { board: { participants: [fA] } }, board: { seats: [
    { id: 's1', label: 'Common 1', electedBy: 'common', directorId: fA },
    { id: 's2', label: 'Common 2', electedBy: 'common', directorId: fB },
    { id: 's3', label: 'Series', electedBy: pref.id, directorId: null }] } };
  const b = boardComposition(bd, st0);
  assert(b.size === 3 && b.filled === 2 && b.majority === 2 && b.investorSeats === 1, 'counts seats, filled seats, investor seats and the majority needed');
  assert(b.checks.some(c => /vacant/.test(c.text)) && b.checks.some(c => c.notOnConsents && c.notOnConsents.includes(fB)), 'flags vacancies and directors missing from the consent list');
  assert((b.dominant === null) === !(ec.controller && 2 >= b.majority), 'whoever controls the common vote alone fills a majority of this board');
  const even = boardComposition({ ...bd, board: { seats: bd.board.seats.slice(0, 2) } }, st0);
  assert(even.checks.some(c => /tie/.test(c.text)), 'an even-sized board is flagged for ties');
  assert(boardComposition(d, st0).size === 0, 'no seats until they are set up');
  console.log('board checks ok');
}

{
  const { protectiveProvisions, electorate } = await import('./model.js');
  const st0 = deriveState(d, '2026-12-03');
  const e = electorate(d, st0, 'preferred');
  const p = protectiveProvisions(d, st0);
  const cw = p.coalition.reduce((a, r) => a + r.votes, 0);
  assert(p.total === e.total && cw * 2 > p.total && (p.coalition.length < 2 || (cw - p.coalition.at(-1).votes) * 2 <= p.total), 'the smallest approving group takes the largest holders until they pass half');
  assert(p.vetoes.every(r => (p.total - r.votes) * 2 <= p.total) && p.rows.filter(r => !p.vetoes.includes(r)).every(r => (p.total - r.votes) * 2 > p.total), 'a holder can block alone exactly when the others can\'t reach the threshold without them');
  const two3 = protectiveProvisions({ ...d, company: { ...d.company, protective: { threshold: 66.67, actions: ['sale'] } } }, st0);
  assert(two3.vetoes.length >= p.vetoes.length && two3.applies('sale') && !two3.applies('newRound'), 'a higher threshold gives more holders a veto, and only listed actions need approval');
  const noPref = { ...d, classes: d.classes.map(c => c.kind === 'preferred' ? { ...c, voting: false } : c) };
  assert(!protectiveProvisions(noPref, st0).applies('newRound'), 'no approval is needed when no one holds voting preferred');
  console.log('protective provision checks ok');
}

// ---------- Awards: RSU, RSA, SAR, warrants, forfeit, vesting templates, 83(b), securities table ----------
{
  const M = await import('./model.js');
  const mk = () => {
    const c = { id: 'c1', name: 'Common', kind: 'common', prefix: 'CS', authorized: 10000000, issuePrice: 0.0001 };
    return { company: { name: 'T', state: 'Delaware', incorporated: '2024-01-01' }, stakeholders: [{ id: 'h1', name: 'Ann' }, { id: 'h2', name: 'Bob' }], classes: [c], pools: [{ id: 'p1', name: 'Plan', classId: 'c1' }], ledger: [{ id: 't0', type: 'pool', date: '2024-01-02', poolId: 'p1', shares: 100000 }], fmvs: [{ id: 'f1', date: '2024-06-01', value: 2, source: 'test' }] };
  };
  const at = (d, date) => M.deriveState(d, date);

  // older data: optionType only
  const old = mk(); old.ledger.push({ id: 'g0', type: 'grant', date: '2024-02-01', label: 'ES-1', holderId: 'h1', poolId: 'p1', optionType: 'NSO', shares: 100, strike: 1, vestStart: '2024-02-01', months: 12, cliffMonths: 0, every: 1 });
  assert(at(old, '2025-03-01').grants[0].awardType === 'NSO' && M.awardTypeOf({}) === 'ISO', 'awardType defaults from optionType, then ISO');
  const norm = M.normalizeData({ ...mk() });
  assert(norm.vestingTemplates.length === 3 && Array.isArray(norm.elections83b) && norm.securityColumns.length > 0, 'older data gets default templates, 83(b) list and columns');

  // RSU: settle vested units into shares with no price
  const rsu = mk(); rsu.ledger.push({ id: 'r1', type: 'grant', date: '2024-02-01', label: 'RSU-1', holderId: 'h1', poolId: 'p1', awardType: 'RSU', shares: 1200, strike: 0, vestStart: '2024-02-01', months: 12, cliffMonths: 0, every: 1 });
  rsu.ledger.push({ id: 's1', type: 'settle', date: '2024-08-01', grantId: 'r1', shares: 400 });
  rsu.ledger.push({ id: 's2', type: 'settle', date: '2024-08-02', grantId: 'r1', shares: 9999 });
  const sr = at(rsu, '2024-09-01');
  assert(sr.certs.length === 2 && sr.certs[0].shares === 400 && sr.certs[0].price === 0 && sr.certs[0].source.startsWith('settlement'), 'RSU settle issues shares at no price');
  assert(sr.certs[1].shares === 200, 'settling more than vested only settles what has vested');
  assert(sr.grants[0].settled === 600 && sr.grants[0].outstanding === 600 && sr.grants[0].exercisable === 100, 'RSU settled units leave the outstanding balance');
  rsu.ledger.push({ id: 's3', type: 'settle', date: '2024-08-03', grantId: 'r1', shares: 50 });
  assert(at(rsu, '2024-09-01').certs.length === 2, 'nothing left to settle is ignored');

  // RSA: shares at grant, unvested can be repurchased at the original price
  const rsa = mk(); rsa.ledger.push({ id: 'a1', type: 'grant', date: '2024-02-01', label: 'RSA-1', holderId: 'h1', poolId: 'p1', awardType: 'RSA', shares: 1200, strike: 0.5, vestStart: '2024-02-01', months: 12, cliffMonths: 0, every: 1 });
  const sa = at(rsa, '2024-08-01');
  assert(sa.certs.length === 1 && sa.certs[0].shares === 1200 && sa.certs[0].vested === 600 && sa.certs[0].unvested === 600 && sa.grants.length === 0, 'RSA issues a certificate at grant with vesting');
  assert(sa.pools[0].granted === 1200 && sa.pools[0].available === 98800, 'RSA shares come out of the plan');
  rsa.ledger.push({ id: 'rp1', type: 'repurchase', date: '2024-08-01', certId: 'a1', shares: 5000, terminated: true });
  const sp = at(rsa, '2024-12-01');
  assert(sp.repurchases.length === 1 && sp.repurchases[0].shares === 600 && sp.repurchases[0].amount === 300, 'repurchase buys only unvested shares at the original price');
  assert(sp.certs.length === 1 && sp.certs[0].shares === 600 && sp.certs[0].unvested === 0 && sp.pools[0].available === 99400, 'balance stays, repurchased shares return to the plan, vesting stops');
  const rsa2 = mk(); rsa2.ledger.push({ id: 'a1', type: 'grant', date: '2024-02-01', label: 'RSA-1', holderId: 'h1', poolId: 'p1', awardType: 'RSA', shares: 1200, strike: 0.5, vestStart: '2024-02-01', months: 12 }, { id: 'rp1', type: 'repurchase', date: '2024-08-01', certId: 'a1', shares: 100, price: 0.1 });
  const sp2 = at(rsa2, '2024-08-02');
  assert(sp2.repurchases[0].amount === 10 && sp2.certs[0].shares === 1100, 'repurchase can be partial and at a different price');
  const rsa3 = mk(); rsa3.ledger.push({ id: 'a1', type: 'grant', date: '2024-02-01', label: 'RSA-1', holderId: 'h1', poolId: 'p1', awardType: 'RSA', shares: 1200, strike: 0.5, vestStart: '2024-02-01', months: 12 }, { id: 'tr', type: 'transfer', date: '2024-03-01', certId: 'a1', toHolderId: 'h2', shares: 600 });
  const s3 = at(rsa3, '2024-08-01');
  assert(s3.certs.length === 2 && s3.certs.every(c => c.vested === 300 && c.unvested === 300), 'transferred restricted shares keep their vesting');
  const fd = mk(); fd.ledger.push({ id: 'i1', type: 'issue', date: '2024-02-01', holderId: 'h1', classId: 'c1', shares: 1000, price: 0.0001, vesting: { months: 48, cliff: 12 } });
  assert(at(fd, '2025-02-01').certs[0].vested === 250, 'founder stock issued with vesting is restricted too');

  // SAR: spread over base price, cash or net shares
  const sar = mk(); sar.ledger.push({ id: 'sa1', type: 'grant', date: '2024-02-01', label: 'SAR-1', holderId: 'h1', poolId: 'p1', awardType: 'SAR', shares: 1000, strike: 1, vestStart: '2024-02-01', months: 10, cliffMonths: 0, every: 1 });
  sar.ledger.push({ id: 'se1', type: 'exercise', date: '2025-01-01', grantId: 'sa1', shares: 400, settleIn: 'cash' });
  sar.ledger.push({ id: 'se2', type: 'exercise', date: '2025-01-02', grantId: 'sa1', shares: 400, settleIn: 'shares' });
  const ss = at(sar, '2025-02-01');
  assert(ss.payouts.length === 2 && ss.payouts[0].fmv === 2 && ss.payouts[0].cash === 400, 'cash SAR pays units x (value - base) using the 409A value');
  assert(ss.payouts[1].shares === 200 && ss.certs.length === 1 && ss.certs[0].shares === 200 && ss.certs[0].price === 0, 'share SAR issues floor(units x spread / value) shares');
  assert(ss.grants[0].exercised === 800 && ss.grants[0].cashPaid === 400 && ss.grants[0].sharesIssued === 200, 'SAR totals tracked on the grant');
  assert(ss.pools[0].granted === 1000 && ss.pools[0].available === 100000 - 1000 + 400 + 200, 'SAR units not paid in shares go back to the plan');
  sar.ledger.push({ id: 'se3', type: 'exercise', date: '2025-01-03', grantId: 'sa1', shares: 50, fmv: 3 });
  assert(at(sar, '2025-02-01').payouts[2].cash === 100, 'an explicit value overrides the 409A lookup');
  const sar2 = mk(); sar2.fmvs = []; sar2.ledger.push({ id: 'sa1', type: 'grant', date: '2024-02-01', label: 'SAR-1', holderId: 'h1', poolId: 'p1', awardType: 'SAR', shares: 100, strike: 1, vestStart: '2024-02-01', months: 1 }, { id: 'se1', type: 'exercise', date: '2025-01-01', grantId: 'sa1', shares: 10 });
  assert(at(sar2, '2025-02-01').payouts.length === 0, 'a SAR can\'t be paid out without a value');

  // warrants: any holder, no plan, optional expiry, full or part exercise, vesting optional
  const w = mk(); w.ledger.push({ id: 'w1', type: 'grant', date: '2024-03-01', label: 'W-1', holderId: 'h2', poolId: '', classId: 'c1', awardType: 'WARRANT', shares: 1000, strike: 0.5, expiresOn: '2026-03-01' });
  w.ledger.push({ id: 'we1', type: 'exercise', date: '2024-04-01', grantId: 'w1', shares: 300 });
  w.ledger.push({ id: 'we2', type: 'exercise', date: '2027-01-01', grantId: 'w1', shares: 300 });
  const sw = at(w, '2024-05-01');
  assert(sw.grants[0].vested === 1000 && sw.certs.length === 1 && sw.certs[0].shares === 300 && sw.certs[0].price === 0.5 && sw.pools[0].granted === 0, 'warrant is fully vested, part-exercisable and does not use the plan');
  const sw2 = at(w, '2027-06-01');
  assert(sw2.certs.length === 1 && sw2.grants[0].expired && sw2.grants[0].outstanding === 0 && sw2.grants[0].lapsed === 700, 'a warrant can\'t be exercised after it expires and its balance lapses');
  assert(M.capTable(w, at(w, '2024-05-01')).optionsOut === 700, 'outstanding warrants count as fully diluted');
  assert(M.deadlines(w, at(w, '2025-06-01'), { from: '2025-06-01', months: 12 }).some(x => /warrant expires/.test(x.title) && x.date === '2026-03-01'), 'a warrant expiry shows on the deadlines calendar');

  // forfeit: units go back to the plan, unvested first
  const ff = mk(); ff.ledger.push({ id: 'o1', type: 'grant', date: '2024-02-01', label: 'ES-1', holderId: 'h1', poolId: 'p1', awardType: 'ISO', shares: 1200, strike: 1, vestStart: '2024-02-01', months: 12, cliffMonths: 0, every: 1 });
  ff.ledger.push({ id: 'f1', type: 'forfeit', date: '2024-08-01', grantId: 'o1', shares: 800, reason: 'role change' });
  const sf = at(ff, '2025-03-01');
  assert(sf.forfeits.length === 1 && sf.forfeits[0].shares === 800 && sf.forfeits[0].reason === 'role change', 'forfeit is recorded with its reason');
  assert(sf.grants[0].cancelled === 800 && sf.grants[0].outstanding === 400 && sf.pools[0].available === 100000 - 1200 + 800, 'forfeited units return to the plan');
  assert(sf.grants[0].vested === 400 && at(ff, '2024-08-01').grants[0].vested === 400, 'unvested units are given up first, so vesting stops at what remains');
  ff.ledger.push({ id: 'f2', type: 'forfeit', date: '2025-04-01', grantId: 'o1', shares: 100 });
  const sf2 = at(ff, '2025-05-01');
  assert(sf2.grants[0].outstanding === 300 && sf2.grants[0].exercisable === 300 && sf2.grants[0].vested === 300, 'giving up vested units lowers what can be exercised');
  ff.ledger.push({ id: 'f3', type: 'forfeit', date: '2025-05-02', grantId: 'o1' });
  assert(at(ff, '2025-06-01').grants[0].outstanding === 0, 'forfeit with no quantity gives up everything left');
  const tt = mk(); tt.ledger.push({ id: 'o1', type: 'grant', date: '2024-02-01', label: 'ES-1', holderId: 'h1', poolId: 'p1', shares: 1200, strike: 1, vestStart: '2024-02-01', months: 12, cliffMonths: 0, every: 1 }, { id: 'f1', type: 'forfeit', date: '2024-03-01', grantId: 'o1', shares: 200 }, { id: 'tm', type: 'terminate', date: '2024-08-01', grantId: 'o1' });
  assert(at(tt, '2024-10-01').grants[0].outstanding === 600, 'termination after a forfeit still cancels only the unvested balance');

  // vesting templates
  const tpl = M.vestingTemplates({});
  assert(tpl.length === 3 && tpl[0].months === 48 && tpl[0].cliffMonths === 12 && tpl[1].cliffMonths === 0 && tpl[2].every === 3, 'seeded templates: 4 years with cliff, 2 years no cliff, quarterly');
  const ap = M.applyVestingTemplate({ months: 36, cliffMonths: 6, every: 3, acceleration: 'double' });
  assert(ap.months === 36 && ap.cliffMonths === 6 && ap.every === 3 && ap.acceleration === 'double', 'a template fills the grant vesting fields');
  assert(M.checkVestingTemplate({ name: 'x', months: 12, cliffMonths: 3, every: 1, acceleration: 'none' }) === '' && M.checkVestingTemplate({ name: 'x', months: 12, cliffMonths: 24, every: 1 }) !== '' && M.checkVestingTemplate({ name: '', months: 12, cliffMonths: 0, every: 1 }) !== '' && M.checkVestingTemplate({ name: 'x', months: 12, cliffMonths: 0, every: 1, acceleration: 'bad' }) !== '', 'template checks catch a long cliff, missing name and unknown acceleration');

  // 83(b) tracker
  const e = mk(); e.ledger.push({ id: 'a1', type: 'grant', date: '2024-02-01', label: 'RSA-1', holderId: 'h1', poolId: 'p1', awardType: 'RSA', shares: 1200, strike: 0.5, vestStart: '2024-02-01', months: 12 });
  e.ledger.push({ id: 'i2', type: 'issue', date: '2024-02-10', holderId: 'h2', classId: 'c1', shares: 500, price: 0.0001 });
  const el = M.elections83b(e, at(e, '2024-02-15'), '2024-02-15');
  assert(el.length === 1 && el[0].due === '2024-03-02' && el[0].status === 'due' && el[0].daysLeft === 16, 'RSAs need an 83(b) due 30 days after the grant; unrestricted stock does not');
  assert(M.elections83b(e, at(e, '2024-03-10'), '2024-03-10')[0].status === 'missed', 'a missed 83(b) is flagged');
  assert(M.deadlines(e, at(e, '2024-02-15'), { from: '2024-02-15' }).some(x => x.date === '2024-03-02' && /83\(b\)/.test(x.title)), 'due 83(b)s show in deadlines');
  e.elections83b = [{ id: 'r', txId: 'a1', filedOn: '2024-02-20', tracking: '9400 1', proofSaved: false }];
  const el2 = M.elections83b(e, at(e, '2024-02-25'), '2024-02-25')[0];
  assert(el2.status === 'filed' && el2.tracking === '9400 1' && el2.needsProof && !M.deadlines(e, at(e, '2024-02-25'), { from: '2024-02-25' }).some(x => /83\(b\)/.test(x.title)), 'a filed 83(b) leaves deadlines and asks for proof until it is saved');
  e.elections83b[0].proofSaved = true; e.elections83b[0].filedOn = '2024-03-05';
  const el3 = M.elections83b(e, at(e, '2024-03-10'), '2024-03-10')[0];
  assert(el3.status === 'filed late' && !el3.needsProof, 'filing after the 30 days is marked late');
  e.elections83b.push({ id: 'm', txId: 'i2', notNeeded: false });
  assert(M.elections83b(e, at(e, '2024-02-25'), '2024-02-25').length === 2, 'a hand-added record tracks any issuance');
  const pk = mk(); pk.ledger.push({ id: 'i9', type: 'issue', date: '2024-02-01', holderId: 'h1', classId: 'c1', shares: 1000, price: 0.0001, vesting: { months: 48, cliff: 12 } }); pk.packets = [{ id: 'pk1', txId: 'i9', election83b: { mailedOn: '2024-02-10', tracking: 'TRK', proofSaved: true } }];
  const el4 = M.elections83b(pk, at(pk, '2024-03-01'), '2024-03-01')[0];
  assert(el4.packetId === 'pk1' && el4.status === 'filed' && el4.tracking === 'TRK' && el4.proofSaved, 'founder packets feed the same tracker');

  // securities table
  const all = mk();
  all.ledger.push({ id: 'i1', type: 'issue', date: '2024-02-01', holderId: 'h1', classId: 'c1', shares: 1000, price: 0.0001 });
  all.ledger.push({ id: 'o1', type: 'grant', date: '2024-02-01', label: 'ES-1', holderId: 'h1', poolId: 'p1', awardType: 'ISO', shares: 1200, strike: 1, vestStart: '2024-02-01', months: 12 });
  all.ledger.push({ id: 'r1', type: 'grant', date: '2024-02-01', label: 'RSU-1', holderId: 'h2', poolId: 'p1', awardType: 'RSU', shares: 1200, strike: 0, vestStart: '2024-02-01', months: 12 });
  all.ledger.push({ id: 'a1', type: 'grant', date: '2024-02-01', label: 'RSA-1', holderId: 'h2', poolId: 'p1', awardType: 'RSA', shares: 100, strike: 0.5, vestStart: '2024-02-01', months: 12 });
  all.ledger.push({ id: 'sf', type: 'safe', date: '2024-03-01', holderId: 'h2', amount: 5000, cap: 1000000, discount: 0, label: 'SAFE-1' });
  const rows = M.securityRows(all, at(all, '2024-08-01'));
  const keys = (id) => rows.find(r => r.id === id).actions.map(a => a.key);
  assert(rows.length === 5 && ['shares', 'ISO', 'RSU', 'RSA', 'convertibles'].every(t => M.filterSecurities(rows, { tab: t }).length >= 1), 'every security type has a tab');
  assert(M.filterSecurities(rows, { tab: 'RSA' }).length === 1 && M.filterSecurities(rows, { tab: 'shares' }).length === 2, 'RSAs show on both the Shares and RSA tabs');
  assert(M.filterSecurities(rows, { q: 'bob' }).length === 3 && M.filterSecurities(rows, { tab: 'ISO', q: 'bob' }).length === 0, 'the text filter matches holder names within a tab');
  assert(keys('i1').join() === 'transfer,cancelcert' && keys('a1').join() === 'transfer,repurchase,cancelcert', 'certificates offer transfer and cancel; restricted ones also repurchase');
  assert(keys('o1').join() === 'exercise,forfeit' && keys('r1').join() === 'settle,forfeit' && keys('sf').length === 0, 'options exercise, RSUs settle, both can be given up');
  assert(M.SEC_COLUMNS.length >= M.DEFAULT_SEC_COLUMNS.length && M.DEFAULT_SEC_COLUMNS.every(k => M.SEC_COLUMNS.some(c => c[0] === k)), 'default columns are all real columns');
  all.ledger.push({ id: 'f1', type: 'forfeit', date: '2024-09-01', grantId: 'o1', shares: 100 }, { id: 'rp', type: 'repurchase', date: '2024-09-01', certId: 'a1', shares: 10 });
  const gu = M.givenUpList(at(all, '2024-10-01'));
  assert(gu.length === 2 && gu.some(x => x.kind === 'forfeit' && x.shares === 100) && gu.some(x => x.kind === 'repurchase' && x.amount === 5), 'the given-up list shows forfeits and repurchases');
  assert(M.form3921({ ...all, ledger: [...all.ledger, { id: 'x1', type: 'exercise', date: '2024-09-05', grantId: 'o1', shares: 10 }] }, 2024).length === 1, 'Form 3921 still finds exercises of grants that only carry awardType');
  console.log('awards checks ok');
}

// ---------- Acceleration: single / double trigger, change of control ----------
{
  const M = await import('./model.js');
  const base = () => {
    const c = { id: 'c1', name: 'Common', kind: 'common', prefix: 'CS', authorized: 10000000, issuePrice: 0.0001 };
    return { company: { name: 'T', state: 'Delaware', incorporated: '2024-01-15' }, stakeholders: [{ id: 'h1', name: 'Ann' }, { id: 'h2', name: 'Bob' }], classes: [c], pools: [{ id: 'p1', name: 'Plan', classId: 'c1' }], ledger: [{ id: 't0', type: 'pool', date: '2024-01-02', poolId: 'p1', shares: 100000 }], fmvs: [{ id: 'f1', date: '2024-06-15', value: 2, source: 'test' }] };
  };
  // 4800 options, 100 a month from 2024-02-01 over 48 months, no cliff
  const withGrant = (terms = {}, extra = []) => {
    const d = base();
    d.ledger.push({ id: 'g1', type: 'grant', date: '2024-02-15', label: 'ISO-1', holderId: 'h1', poolId: 'p1', awardType: 'ISO', shares: 4800, strike: 1, vestStart: '2024-02-15', months: 48, cliffMonths: 0, every: 1, ...terms }, ...extra);
    return d;
  };
  const coc = (date = '2025-02-15', more = {}) => ({ id: 'coc1', type: 'change_of_control', date, note: 'Acquired', ...more });
  const term = (date, reason, id = 'tm1') => ({ id, type: 'terminate', date, grantId: 'g1', ...(reason ? { reason } : {}) });
  const G = (d, date) => M.deriveState(d, date).grants[0];

  // no acceleration
  let g = G(withGrant({ acceleration: 'none' }, [coc()]), '2025-03-15');
  assert(g.vested === 1300 && g.accelerated === 0 && g.accelReason === '', 'acceleration none: a change of control does not change vesting');

  // single trigger
  const sg = withGrant({ acceleration: 'single' }, [coc()]);
  assert(G(sg, '2025-02-14').vested === 1100 && G(sg, '2025-02-14').accelerated === 0, 'single trigger: nothing accelerates before the change of control');
  g = G(sg, '2025-02-15');
  assert(g.vested === 4800 && g.accelerated === 3600 && g.accelReason === 'single_trigger' && g.exercisable === 4800, 'single trigger: everything unvested vests at the change of control');
  assert(M.deriveState(sg, '2025-02-15').changesOfControl.length === 1, 'state exposes changesOfControl');
  const sched = M.vestingSchedule({ ...sg.ledger[1] }, M.deriveState(sg, '2025-02-15').changesOfControl);
  assert(sched[sched.length - 1].accelerated === true && sched[sched.length - 1].cumulative === 4800 && sched.filter(r => r.accelerated).length === 1, 'the vesting schedule shows one accelerated row and stops after it');
  // a holder who left before the change of control does not get single-trigger acceleration
  g = G(withGrant({ acceleration: 'single' }, [term('2024-09-15', 'without_cause'), coc()]), '2025-03-15');
  assert(g.vested === 700 && g.accelerated === 0 && g.cancelled === 4100, 'single trigger: a holder who already left gets nothing');

  // double trigger: termination inside the window
  const dbl = (reason, tdate, terms = {}) => withGrant({ acceleration: 'double', ...terms }, [coc(), term(tdate, reason)]);
  assert(G(withGrant({ acceleration: 'double' }, [coc()]), '2025-06-15').vested === 1600 && G(withGrant({ acceleration: 'double' }, [coc()]), '2025-06-15').accelerated === 0, 'double trigger: a change of control alone does not accelerate');
  g = G(dbl('without_cause', '2025-08-15'), '2025-09-15');
  assert(g.vested === 4800 && g.accelerated === 3000 && g.accelReason === 'double_trigger' && g.cancelled === 0 && g.exercisable === 4800, 'double trigger: qualifying termination inside the window vests the rest');
  assert(G(dbl('good_reason', '2026-02-15'), '2026-03-15').vested === 4800, 'double trigger: good reason counts, up to the window end');
  assert(G(dbl('without_cause', '2025-08-15'), '2025-07-15').vested === 1700, 'double trigger: nothing accelerates before the termination');
  // outside the window
  g = G(dbl('without_cause', '2026-03-15'), '2026-04-15');
  assert(g.vested === 2500 && g.accelerated === 0 && g.cancelled === 2300, 'double trigger: termination after the window does not accelerate');
  // resignation and for cause do not accelerate
  for (const r of ['resignation', 'for_cause', 'other', undefined]) {
    g = G(dbl(r, '2025-08-15'), '2025-09-15');
    assert(g.vested === 1800 && g.accelerated === 0 && g.cancelled === 3000, `double trigger: ${r || 'no reason'} does not accelerate`);
  }
  // termination before the change of control (limbo period)
  const pre = (tdate, cocDate) => withGrant({ acceleration: 'double' }, [term(tdate, 'without_cause'), ...(cocDate ? [coc(cocDate)] : [])]);
  g = G(pre('2025-01-15'), '2025-01-20');
  assert(g.outstanding === 4800 && g.vested === 1100 && g.cancelled === 0 && g.pendingUntil === '2025-04-15', 'double trigger: unvested units are held while the pre-sale period is open');
  g = G(pre('2025-01-15', '2025-02-15'), '2025-03-15');
  assert(g.vested === 4800 && g.outstanding === 4800 && g.accelerated === 3700 && g.cancelled === 0, 'double trigger: a change of control inside the pre-sale period accelerates');
  g = G(pre('2025-01-15'), '2025-06-15');
  assert(g.outstanding === 0 && g.lapsed === 1100 && g.cancelled === 3700 && g.pendingUntil === null, 'double trigger: with no sale the held units are cancelled when the period ends');
  g = G(pre('2024-10-15', '2025-02-15'), '2025-03-15');
  assert(g.vested === 800 && g.lapsed === 800 && g.accelerated === 0, 'double trigger: termination more than the pre-window before the change of control does not accelerate');
  // exercises replay against the right vesting
  g = G(withGrant({ acceleration: 'single' }, [coc(), { id: 'x1', type: 'exercise', date: '2025-03-15', grantId: 'g1', shares: 4000 }]), '2025-04-15');
  assert(g.exercised === 4000 && g.exercisable === 800, 'accelerated units can be exercised');

  // partial accelPct
  g = G(withGrant({ acceleration: 'single', accelPct: 50 }, [coc()]), '2025-02-15');
  assert(g.vested === 3000 && g.accelerated === 1800, 'accelPct 50 vests half of what was unvested');
  assert(G(withGrant({ acceleration: 'single', accelPct: 50 }, [coc()]), '2025-03-15').vested === 3100, 'the rest keeps vesting on schedule');
  g = G(withGrant({ acceleration: 'double', accelPct: 25 }, [coc(), term('2025-08-15', 'without_cause')]), '2025-09-15');
  assert(g.accelerated === 750 && g.vested === 2550 && g.cancelled === 2250, 'double trigger partial: accelPct of the unvested at termination, the rest is cancelled');
  // custom window
  g = G(dbl('without_cause', '2025-08-15', { doubleTriggerWindowMonths: 3 }), '2025-09-15');
  assert(g.accelerated === 0, 'a shorter double-trigger window excludes a later termination');

  // acquirer does not assume
  g = G(withGrant({ acceleration: 'none', accelIfNotAssumed: true }, [coc('2025-02-15', { acquirerAssumes: false })]), '2025-02-15');
  assert(g.vested === 4800 && g.accelReason === 'not_assumed', 'unassumed awards fully accelerate when accelIfNotAssumed');
  assert(G(withGrant({ acceleration: 'none', accelIfNotAssumed: true }, [coc('2025-02-15', { acquirerAssumes: true })]), '2025-02-15').vested === 1200, 'assumed awards do not');
  assert(G(withGrant({ acceleration: 'none' }, [coc('2025-02-15', { acquirerAssumes: false })]), '2025-02-15').vested === 1200, 'without the flag the not-assumed rule does not apply');
  assert(G(withGrant({ acceleration: 'double', accelPct: 10, accelIfNotAssumed: true }, [coc('2025-02-15', { acquirerAssumes: false })]), '2025-02-15').vested === 4800, 'not-assumed ignores accelPct');

  // RSUs accelerate too
  g = G(withGrant({ awardType: 'RSU', optionType: 'RSU', acceleration: 'single' }, [coc()]), '2025-02-15');
  assert(g.vested === 4800, 'RSUs accelerate');

  // restricted stock: repurchase right lapses on accelerated shares
  const rsa = (terms, extra = []) => {
    const d = base();
    d.ledger.push({ id: 'a1', type: 'grant', date: '2024-02-15', label: 'RSA-1', holderId: 'h1', poolId: 'p1', awardType: 'RSA', shares: 1200, strike: 0.5, vestStart: '2024-02-15', months: 12, ...terms }, ...extra);
    return d;
  };
  let s = M.deriveState(rsa({ acceleration: 'single' }, [coc('2024-05-15'), { id: 'rp', type: 'repurchase', date: '2024-06-15', certId: 'a1' }]), '2024-07-15');
  assert(s.certs[0].vested === 1200 && s.certs[0].unvested === 0 && s.certs[0].accelerated === 900 && s.certs[0].accelReason === 'single_trigger', 'restricted stock vests on a change of control');
  assert(s.repurchases.length === 0 && s.certs[0].shares === 1200, 'no repurchase is possible after acceleration');
  s = M.deriveState(rsa({ acceleration: 'single', accelPct: 50 }, [coc('2024-05-15'), { id: 'rp', type: 'repurchase', date: '2024-05-16', certId: 'a1' }]), '2024-07-15');
  assert(s.repurchases.length === 1 && s.repurchases[0].shares === 450 && s.certs[0].shares === 750, 'partial acceleration limits the repurchase to what is still unvested');
  s = M.deriveState(rsa({ acceleration: 'none' }, [coc('2024-05-15'), { id: 'rp', type: 'repurchase', date: '2024-06-15', certId: 'a1' }]), '2024-07-15');
  assert(s.repurchases[0].shares === 800, 'without acceleration the repurchase is unchanged');
  // double trigger on restricted stock via a recorded termination
  s = M.deriveState(rsa({ acceleration: 'double' }, [coc('2024-05-15'), { id: 'tm', type: 'terminate', date: '2024-06-15', certId: 'a1', reason: 'without_cause' }, { id: 'rp', type: 'repurchase', date: '2024-06-16', certId: 'a1' }]), '2024-07-15');
  assert(s.certs[0].vested === 1200 && s.repurchases.length === 0, 'restricted stock: a qualifying termination after a sale vests it all');
  s = M.deriveState(rsa({ acceleration: 'double' }, [{ id: 'rp', type: 'repurchase', date: '2024-06-15', certId: 'a1', terminated: true, terminationReason: 'without_cause' }]), '2024-06-20');
  assert(s.repurchases.length === 0 && s.certs[0].pendingUntil === '2024-09-15', 'restricted stock: a qualifying departure before any sale holds the repurchase');
  s = M.deriveState(rsa({ acceleration: 'double' }, [{ id: 'tm', type: 'terminate', date: '2024-06-15', certId: 'a1', reason: 'without_cause' }, { id: 'rp', type: 'repurchase', date: '2024-10-15', certId: 'a1' }]), '2024-11-15');
  assert(s.repurchases.length === 1, 'restricted stock: repurchase is allowed once the pre-sale period has passed');
  s = M.deriveState(rsa({ acceleration: 'double' }, [{ id: 'rp', type: 'repurchase', date: '2024-06-15', certId: 'a1', terminated: true, terminationReason: 'resignation' }]), '2024-06-15');
  assert(s.repurchases.length === 1 && s.repurchases[0].shares === 800, 'restricted stock: a resignation can be repurchased right away');
  // packet / founder stock with accel
  const fd = base(); fd.ledger.push({ id: 'i1', type: 'issue', date: '2024-02-15', holderId: 'h1', classId: 'c1', shares: 4800, price: 0.0001, vesting: { months: 48, cliff: 12, accel: 'single' } }, coc('2025-02-15'));
  s = M.deriveState(fd, '2025-03-15');
  assert(s.certs[0].vested === 4800 && s.certs[0].accelerated === 3600, 'founder stock with single-trigger accel vests on a sale');
  const fd2 = base(); fd2.ledger.push({ id: 'i1', type: 'issue', date: '2024-02-15', holderId: 'h1', classId: 'c1', shares: 4800, price: 0.0001, vesting: { months: 48, cliff: 12, accel: 'none' } }, coc('2025-02-15'));
  assert(M.deriveState(fd2, '2025-03-15').certs[0].vested === 1300, 'founder stock with no accel is unchanged');

  // old data behaves as before
  const old = withGrant({}, [{ id: 'tm0', type: 'terminate', date: '2025-08-15', grantId: 'g1' }]);
  g = G(old, '2025-09-15');
  assert(g.vested === 1800 && g.cancelled === 3000 && g.terminatedOn === '2025-08-15' && g.accelerated === 0 && g.pendingUntil === undefined, 'an old terminate entry with no reason cancels unvested at once');
  assert(M.vestedShares({ shares: 4800, vestStart: '2024-01-15', months: 48, cliffMonths: 12, every: 1 }, '2025-01-15') === 1200, 'vestedShares works without change-of-control data');
  g = G(withGrant({ acceleration: 'double' }, [term('2025-08-15', 'without_cause')]), '2025-12-15');
  assert(g.outstanding === 0 && g.cancelled === 3000 && g.lapsed === 1800, 'double trigger with no change of control: held, then cancelled after the pre-window');

  // holder-level termination
  const hh = withGrant({ acceleration: 'double' }, [coc(), { id: 'th', type: 'terminate', date: '2025-08-15', holderId: 'h1', reason: 'good_reason' }]);
  assert(G(hh, '2025-09-15').vested === 4800, 'a termination recorded against the holder applies to their grants');

  // what-if preview
  const pvd = withGrant({ acceleration: 'double' });
  const pv = M.accelerationPreview(pvd, M.deriveState(pvd, '2025-01-15'), { cocDate: '2025-02-15', terminations: [{ holderId: 'h1', date: '2025-06-15', reason: 'without_cause' }] });
  assert(pv.rows.length === 1 && pv.rows[0].vestedBefore === 1600 && pv.rows[0].vestedAfter === 4800 && pv.rows[0].accelerated === 3200 && pv.totalAccelerated === 3200, 'the preview compares vesting with and without the sale');
  const pv2 = M.accelerationPreview(pvd, M.deriveState(pvd, '2025-01-15'), { cocDate: '2025-02-15', terminations: [{ grantId: 'g1', date: '2025-06-15', reason: 'resignation' }] });
  assert(pv2.rows[0].vestedAfter === 1600 && pv2.rows[0].accelerated === 0, 'the preview shows no acceleration for a resignation');

  // deadlines
  const dl = (d, date) => { const st = M.deriveState(d, date); return M.deadlines(d, st, { from: date }); };
  assert(dl(withGrant({ acceleration: 'double' }, [coc()]), '2025-03-15').some(x => x.date === '2026-02-15' && /double-trigger window/.test(x.title)), 'deadlines show the end of the double-trigger window');
  assert(dl(pre('2025-01-15'), '2025-01-20').some(x => x.date === '2025-04-15' && /pre-sale/.test(x.title)), 'deadlines show the end of the pre-sale protection period');
  console.log('acceleration checks ok');
}
// ---------- Founder restricted stock: acceleration terms on an issue, and set or changed by vesting_amend ----------
{
  const M = await import('./model.js');
  const c = { id: 'c1', name: 'Common', kind: 'common', prefix: 'CS', authorized: 10000000, issuePrice: 0.0001 };
  const base = () => ({ company: { name: 'T', state: 'Delaware', incorporated: '2024-01-15' }, stakeholders: [{ id: 'h1', name: 'Ann' }], classes: [c], pools: [], ledger: [], fmvs: [] });
  // 4,800 founder shares bought 2024-02-15, vesting 100 a month over 48 months from the purchase date, no cliff
  const ACC = { acceleration: 'double', accelPct: 100, doubleTriggerWindowMonths: 12, preWindowMonths: 1 };
  const fnd = (vesting, extra = []) => { const d = base(); d.ledger.push({ id: 'i1', type: 'issue', date: '2024-02-15', holderId: 'h1', classId: 'c1', shares: 4800, price: 0.0001, vesting: { months: 48, cliff: 0, ...vesting } }, ...extra); return d; };
  const coc = (date = '2025-02-15') => ({ id: 'coc1', type: 'change_of_control', date, note: 'Acquired' });
  const tm = (date, reason, id = 'tm1') => ({ id, type: 'terminate', date, certId: 'i1', ...(reason ? { reason } : {}) });
  const rp = (date, more = {}) => ({ id: 'rp1', type: 'repurchase', date, certId: 'i1', ...more });
  const C = (d, date) => M.deriveState(d, date).certs[0];

  // no acceleration terms: a sale changes nothing
  assert(C(fnd({}, [coc()]), '2025-03-15').vested === 1300 && C(fnd({}, [coc()]), '2025-03-15').accelerated === 0, 'founder stock without terms is not accelerated by a sale');
  // single trigger (the issue's vesting block names the terms, with the same field names as a grant)
  let s = C(fnd({ acceleration: 'single' }, [coc()]), '2025-03-15');
  assert(s.vested === 4800 && s.accelerated === 3600 && s.accelReason === 'single_trigger' && s.accelDate === '2025-02-15', 'single trigger 100%: the 3,600 unvested shares at the sale (1,200 had vested) vest at once');
  s = C(fnd({ acceleration: 'single' }, [coc()]), '2025-02-14');
  assert(s.vested === 1100 && s.accelerated === 0, 'single trigger: nothing before the sale');
  // partial percent: half of the 3,600 unvested at the sale; the rest keeps vesting monthly
  s = C(fnd({ acceleration: 'single', accelPct: 50 }, [coc()]), '2025-02-15');
  assert(s.vested === 3000 && s.accelerated === 1800 && s.unvested === 1800, 'single trigger 50%: 1,200 + 1,800 vested on the sale date');
  assert(C(fnd({ acceleration: 'single', accelPct: 50 }, [coc()]), '2025-03-15').vested === 3100, 'single trigger 50%: the rest keeps vesting on schedule');
  // a holder who left before the sale gets no single-trigger acceleration
  s = C(fnd({ acceleration: 'single' }, [tm('2024-09-15', 'without_cause'), coc()]), '2025-03-15');
  assert(s.vested === 700 && s.accelerated === 0, 'single trigger: someone who already left is not accelerated');

  // double trigger, 100%, 12 months after / 1 month before: the founder agreement example
  s = C(fnd(ACC, [coc(), tm('2025-08-15', 'without_cause')]), '2025-09-15');
  assert(s.vested === 4800 && s.unvested === 0 && s.accelerated === 3000 && s.accelReason === 'double_trigger' && s.accelDate === '2025-08-15', 'double trigger: termination without cause inside the window vests the 3,000 still unvested (1,800 vested at termination)');
  s = C(fnd(ACC, [coc(), tm('2025-08-15', 'good_reason')]), '2025-09-15');
  assert(s.vested === 4800 && s.accelerated === 3000, 'double trigger: good reason qualifies too');
  assert(C(fnd(ACC, [coc(), tm('2025-08-15', 'without_cause')]), '2025-07-15').vested === 1700, 'double trigger: nothing accelerates before the termination');
  assert(C(fnd(ACC, [coc()]), '2025-06-15').vested === 1600 && C(fnd(ACC, [coc()]), '2025-06-15').accelerated === 0, 'double trigger: a sale alone does not accelerate');
  s = C(fnd(ACC, [coc(), tm('2026-02-15', 'without_cause')]), '2026-03-15');
  assert(s.vested === 4800 && s.accelerated === 2400, 'double trigger: the last day of the 12-month window still counts (2,400 vested by then)');
  s = C(fnd(ACC, [coc(), tm('2026-03-15', 'without_cause')]), '2026-04-15');
  assert(s.vested === 2500 && s.unvested === 2300 && s.accelerated === 0, 'double trigger: termination after the window does not accelerate');
  // a termination before the sale, inside the 1-month pre-window
  s = C(fnd(ACC, [tm('2025-01-20', 'without_cause'), coc()]), '2025-03-15');
  assert(s.vested === 4800 && s.accelerated === 3700 && s.accelDate === '2025-02-15', 'termination 26 days before the sale: the 3,700 unvested (1,100 vested at termination) vest on the sale date');
  s = C(fnd(ACC, [tm('2025-01-20', 'without_cause'), coc()]), '2025-02-01');
  assert(s.vested === 1100 && s.shares === 4800 && s.pendingUntil === '2025-02-20', 'before any sale the unvested shares are held until the pre-window ends');
  s = C(fnd(ACC, [tm('2025-01-15', 'without_cause'), coc()]), '2025-03-15');
  assert(s.vested === 4800 && s.accelerated === 3700, 'termination exactly one month before the sale still counts');
  s = C(fnd(ACC, [tm('2025-01-10', 'without_cause'), coc()]), '2025-03-15');
  assert(s.vested === 1000 && s.accelerated === 0, 'termination more than a month before the sale does not accelerate');
  // for cause or resignation never accelerates
  for (const r of ['for_cause', 'resignation', 'other']) {
    s = C(fnd(ACC, [coc(), tm('2025-08-15', r)]), '2025-09-15');
    assert(s.vested === 1800 && s.unvested === 3000 && s.accelerated === 0, `double trigger: ${r} does not accelerate`);
  }
  // partial percent on a double trigger: 25% of the 3,000 unvested at termination
  s = C(fnd({ ...ACC, accelPct: 25 }, [coc(), tm('2025-08-15', 'without_cause')]), '2025-09-15');
  assert(s.vested === 2550 && s.accelerated === 750 && s.unvested === 2250, 'double trigger 25%: 1,800 + 750 vested');
  // a shorter window excludes a later termination (6 months after the sale: the window ends 2025-08-15)
  assert(C(fnd({ ...ACC, doubleTriggerWindowMonths: 6 }, [coc(), tm('2025-08-16', 'without_cause')]), '2025-09-15').accelerated === 0 && C(fnd({ ...ACC, doubleTriggerWindowMonths: 6 }, [coc(), tm('2025-08-15', 'without_cause')]), '2025-09-15').accelerated === 3000, 'the window length comes from the terms');

  // repurchase of unvested shares respects the accelerated vesting
  s = M.deriveState(fnd(ACC, [coc(), tm('2025-08-15', 'without_cause'), rp('2025-08-16')]), '2025-09-15');
  assert(s.repurchases.length === 0 && s.certs[0].shares === 4800, 'nothing is left to repurchase after a double trigger');
  s = M.deriveState(fnd(ACC, [tm('2025-01-20', 'without_cause'), coc(), rp('2025-03-01')]), '2025-04-15');
  assert(s.repurchases.length === 0 && s.certs[0].shares === 4800, 'nothing is left to repurchase after a termination in the pre-window followed by the sale');
  s = M.deriveState(fnd(ACC, [tm('2025-01-20', 'without_cause'), rp('2025-02-01'), coc()]), '2025-03-15');
  assert(s.repurchases.length === 0 && s.certs[0].vested === 4800, 'a repurchase attempted while the pre-window is open is held, and the later sale vests everything');
  s = M.deriveState(fnd(ACC, [tm('2025-01-20', 'without_cause'), rp('2025-03-01')]), '2025-04-15');
  assert(s.repurchases.length === 1 && s.repurchases[0].shares === 3700 && s.certs[0].shares === 1100, 'with no sale in the pre-window the 3,700 unvested shares can be repurchased');
  s = M.deriveState(fnd({ ...ACC, accelPct: 25 }, [coc(), tm('2025-08-15', 'without_cause'), rp('2025-09-01')]), '2025-10-15');
  assert(s.repurchases.length === 1 && s.repurchases[0].shares === 2250 && s.certs[0].shares === 2550, 'partial acceleration: only the 2,250 shares still unvested are repurchased');
  s = M.deriveState(fnd(ACC, [coc(), tm('2025-08-15', 'for_cause'), rp('2025-09-01')]), '2025-10-15');
  assert(s.repurchases.length === 1 && s.repurchases[0].shares === 3000 && Math.abs(s.repurchases[0].amount - 0.3) < 1e-9 && s.certs[0].shares === 1800, 'for cause: the 3,000 unvested shares are repurchased at the price paid');
  s = M.deriveState(fnd(ACC, [coc(), rp('2025-08-15', { terminated: true, terminationReason: 'good_reason' })]), '2025-09-15');
  assert(s.repurchases.length === 0 && s.certs[0].vested === 4800, 'a termination recorded with the repurchase counts for acceleration');

  // vesting_amend sets acceleration on an issue that had none (flat fields, as the MCP tool stages them)
  const am = (more, date = '2024-03-01', id = 'va1') => ({ id, type: 'vesting_amend', date, certId: 'i1', ...more });
  s = C(fnd({}, [am(ACC), coc(), tm('2025-08-15', 'without_cause')]), '2025-09-15');
  assert(s.vested === 4800 && s.accelerated === 3000 && s.restricted.months === 48 && s.restricted.preWindowMonths === 1, 'vesting_amend with only acceleration keeps the issue schedule and adds the terms');
  assert(C(fnd({}, [am(ACC, '2025-06-01'), coc()]), '2025-03-15').vested === 1300, 'an amendment dated after the as-of date has not taken effect');
  // a vesting block inside the amendment, and a full restricted block (the formation import shape)
  s = C(fnd({}, [am({ vesting: { months: 24, cliff: 0, acceleration: 'single' } }), coc()]), '2025-02-15');
  assert(s.vested === 4800 && s.restricted.months === 24, 'vesting_amend with a vesting block replaces the schedule and can carry the terms');
  s = C(fnd({}, [am({ restricted: { vestStart: '2024-02-15', months: 48, cliffMonths: 12, every: 1, ...ACC } }), coc(), tm('2025-08-15', 'without_cause')]), '2025-09-15');
  assert(s.vested === 4800 && s.restricted.cliffMonths === 12 && s.accelerated === 3000, 'vesting_amend with a restricted block carries acceleration terms too');
  // a vesting-only amendment leaves the issue acceleration alone; a later amendment changes it; "none" clears it
  s = C(fnd({ acceleration: 'single' }, [am({ vesting: { months: 24, cliff: 0 } }), coc()]), '2025-02-15');
  assert(s.vested === 4800 && s.restricted.months === 24 && s.restricted.acceleration === 'single', 'an amendment that names only the schedule keeps the issue acceleration');
  s = C(fnd({ acceleration: 'single' }, [am({ acceleration: 'double', preWindowMonths: 1 }), am({ acceleration: 'single', accelPct: 50 }, '2024-04-01', 'va2'), coc()]), '2025-02-15');
  assert(s.vested === 3000 && s.restricted.accelPct === 50 && s.restricted.acceleration === 'single', 'the latest amendment carrying acceleration wins');
  s = C(fnd({ acceleration: 'single' }, [am({ acceleration: 'none' }), coc()]), '2025-03-15');
  assert(s.vested === 1300 && s.accelerated === 0 && s.restricted.acceleration === 'none', 'an amendment can remove acceleration');
  // the original entry is never rewritten
  const dAm = fnd({}, [am(ACC)]);
  M.deriveState(dAm, '2025-01-01');
  assert(!('acceleration' in dAm.ledger[0].vesting), 'deriving state leaves the ledger entries untouched');
  // a transfer carries the terms along
  const dT = fnd(ACC, [{ id: 'tr1', type: 'transfer', date: '2024-06-01', certId: 'i1', toHolderId: 'h1', shares: 2400 }, coc()]);
  assert(M.deriveState(dT, '2025-03-15').certs.every(x => x.restricted && x.restricted.acceleration === 'double' && x.restricted.preWindowMonths === 1), 'a transferred certificate keeps the acceleration terms');

  // plain-English summary
  assert(M.describeAcceleration(ACC) === 'Double trigger: 100% of the unvested shares vest if the holder is let go without cause or leaves for good reason from 1 month before to 12 months after a sale of the company', 'describeAcceleration: double trigger');
  assert(M.describeAcceleration({ acceleration: 'single', accelPct: 50 }) === 'Single trigger: 50% of the unvested shares vest on a sale of the company' && M.describeAcceleration({}) === 'No acceleration' && M.describeAcceleration({ accel: 'single' }).startsWith('Single trigger: 100%'), 'describeAcceleration: single, none and the packet field name');
  assert(M.describeAcceleration({ acceleration: 'double', preWindowMonths: 0, doubleTriggerWindowMonths: 6, accelIfNotAssumed: true }).endsWith('within 6 months after a sale of the company; everything unvested vests if the buyer does not take over the award'), 'describeAcceleration: no pre-window, not assumed');
  console.log('founder acceleration checks ok');
}
// ---------- Calendar dates don't depend on the computer's time zone (run under several by run-tests.js) ----------
{
  const { monthsBetween, addMonths, addDays, todayLocal } = await import('./model.js');
  assert(monthsBetween('2024-01-01', '2024-03-01') === 2 && monthsBetween('2024-01-31', '2024-02-29') === 1 && monthsBetween('2024-01-31', '2024-02-28') === 0 && monthsBetween('2024-01-31', '2024-03-31') === 2, 'months between calendar dates');
  assert(addMonths('2024-01-31', 1) === '2024-02-29' && addMonths('2023-01-31', 1) === '2023-02-28' && addMonths('2024-03-01', 12) === '2025-03-01' && addMonths('2024-03-01', -24) === '2022-03-01' && addMonths('2024-11-15', 3) === '2025-02-15', 'adding months keeps the day, clamped to month end');
  assert(addDays('2024-03-09', 1) === '2024-03-10' && addDays('2024-11-02', 30) === '2024-12-02' && addDays('2025-01-01', -1) === '2024-12-31', 'adding days across daylight-saving changes');
  assert(todayLocal(new Date(2026, 11, 3, 23, 30)) === '2026-12-03', "today is the local calendar date, even late in the evening");
  const g1 = { shares: 400000, vestStart: '2024-03-01', months: 48, cliffMonths: 12, every: 1 };
  assert(vestedShares(g1, '2025-02-28') === 0 && vestedShares(g1, '2025-03-01') === 100000 && vestedShares(g1, '2025-05-01') === 116666, 'cliff vests on its anniversary date');
  const { vestingSchedule } = await import('./model.js');
  assert(vestingSchedule(g1)[0].date === '2025-03-01' && vestingSchedule(g1)[1].date === '2025-04-01', 'vesting schedule dates fall on the vesting day');
  console.log('calendar date checks ok (TZ ' + (process.env.TZ || 'system') + ')');
}

// ---------- SAFEs: conversion at a round and payout at an exit ----------
{
  const c = sampleCompany(); const s0 = deriveState(c, '2026-12-03');
  // At a $40M pre-money the cap wins. Worked by hand: F = 11.5M fully diluted, and post-money SAFE
  // shares x satisfy x = 750,000 / (15,000,000 / (11.5M + x)), so x = 0.05 × 11.5M / 0.95 = 605,263.
  // The pool top-up for the round is not in that base (YC post-money SAFE, "Company Capitalization").
  const r0 = modelRound(c, s0, { preMoney: 40000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: true });
  assert(r0.poolAdd > 0 && Math.abs(r0.safes[0].shares - 605263) <= 1, 'post-money SAFE converts at its cap on capitalisation without the new pool top-up');
  assert(Math.abs(r0.safes[0].shares / (11500000 + r0.safes[0].shares) - 0.05) < 1e-6, 'a $750K SAFE at a $15M post-money cap owns 5% before new money');
  // At $20M the 20% discount on the round price ($1.5479 × 0.8 = $1.2383) beats the cap price ($1.2391).
  const r1 = modelRound(c, s0, { preMoney: 20000000, investment: 5000000, targetPoolPct: 0.1, includeSafes: true });
  assert(Math.abs(r1.safes[0].price - r1.price * 0.8) < 1e-4 && Math.abs(r1.safes[0].shares - 605660) <= 1, 'SAFE takes the discount when it gives the lower price');

  const hiW = waterfall(c, s0, 500000000);
  const L = 11500000 - 1500000 + 700000; // outstanding shares 10M + options 700K, then the SAFE's own shares
  const safeShares = 0.05 * L / 0.95;
  assert(hiW.safePay[0].converted && Math.abs(hiW.safePay[0].shares - safeShares) < 1, 'high exit: the SAFE converts at its cap on the liquidity capitalisation');
  assert(Math.abs(hiW.safePay[0].amount - safeShares * hiW.commonPer) < 1, 'converted SAFE is paid like common');
  assert(Math.abs(hiW.holders.reduce((a, h) => a + h.total, 0) - 500000000) < 1, 'payouts with a SAFE add up to the exit value');

  const n = JSON.parse(JSON.stringify(c));
  n.ledger.push({ id: 'note1', type: 'safe', kind: 'note', date: '2026-01-01', holderId: n.stakeholders[5].id, amount: 500000, rate: 0.08, cap: 0, label: 'NOTE-1' });
  const nw = waterfall(n, deriveState(n, '2026-12-03'), 1000000);
  const owed = 500000 * (1 + 0.08 * 336 / 365);
  const note = nw.safePay.find(x => x.safe.kind === 'note');
  assert(Math.abs(note.amount - owed) < 1, 'a convertible note is repaid principal plus interest before any stock');
  assert(Math.abs(nw.classPay[0].amount - (1000000 - owed) * 2 / 2.75) < 1, 'what is left after the note is shared by preferred and the SAFE');
  console.log('SAFE checks ok');
}
