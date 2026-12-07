// Tests for the valuation workbench. Expected values are worked out independently of the module: published textbook
// figures, hand-derived breakpoints, a test-local closed-form Black-Scholes (its own normal CDF, by numerical integration),
// and reference numbers computed from the papers' formulas with a separate program (Python's math.erf).
import { emptyCompany, sampleCompany, deriveState, waterfall, fmvAt, fmvHistory, blackScholesCall, normalizeData } from './model.js';
import { toOCF } from './ocf.js';
import * as V from './valuation.js';
import { valuationReportHtml } from './valuationReport.js';
import { zipStore, crc32 } from './zipWrite.js';
import { readZipEntries } from './ocfImport.js';

let failed = 0, passed = 0;
const check = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else { passed++; console.log('ok', m); } };
const near = (a, b, tol, m) => check(Math.abs(a - b) <= tol, `${m} (got ${a}, want ${b}, tol ${tol})`);
const rel = (a, b, tol, m) => check(Math.abs(a - b) <= tol * Math.abs(b), `${m} (got ${a}, want ${b}, rel tol ${tol})`);
const throwsCode = (fn, code, m) => { try { fn(); check(false, m + ' (did not throw)'); } catch (e) { check(e.code === code, `${m} (code ${e.code})`); } };

// ---- test-local closed-form Black-Scholes. N(x) = 1/2 + integral of the normal density, by Simpson's rule.
function Ncdf(x) {
  const n = 4000, h = x / n; let s = 0;
  const f = (t) => Math.exp(-t * t / 2) / Math.sqrt(2 * Math.PI);
  for (let i = 0; i <= n; i++) s += f(i * h) * (i === 0 || i === n ? 1 : i % 2 ? 4 : 2);
  return 0.5 + s * h / 3;
}
function callRef(S, K, T, r, s) {
  if (K <= 0) return S;
  const d1 = (Math.log(S / K) + (r + s * s / 2) * T) / (s * Math.sqrt(T)), d2 = d1 - s * Math.sqrt(T);
  return S * Ncdf(d1) - K * Math.exp(-r * T) * Ncdf(d2);
}
// value of a security from hand-derived segments: sum of slope * (Call(lo) - Call(hi))
const segValue = (segs, key, E, T, r, s) => segs.reduce((a, sg) => a + sg[key] * (callRef(E, sg.lo, T, r, s) - (sg.hi === Infinity ? 0 : callRef(E, sg.hi, T, r, s))), 0);

// ---- fixture: a company with common, preferred classes and option grants
function mk({ common = 8e6, preferred = [], options = [], fmvs = [], asOf = '2026-12-03' } = {}) {
  const d = emptyCompany('Test Co');
  d.company.incorporated = '2020-01-01';
  const c = d.classes[0]; c.authorized = 1e9;
  for (const n of ['Founder', 'Investor', 'Employee']) d.stakeholders.push({ id: 'sh_' + n, name: n, relationship: 'investor', type: 'individual', email: '' });
  d.ledger.push({ id: 't0', type: 'issue', date: '2020-01-15', holderId: 'sh_Founder', classId: c.id, shares: common, price: 0.0001 });
  preferred.forEach((p, i) => {
    const cls = { id: 'cls_p' + i, name: p.name || 'Series ' + 'ABC'[i], kind: 'preferred', prefix: 'P' + i, authorized: 1e9, issuePrice: p.price, liqPref: p.liqPref || 1, participating: !!p.participating, participationCap: p.cap || 0, seniority: p.seniority ?? i + 1, conversionRatio: p.ratio || 1 };
    d.classes.push(cls);
    d.ledger.push({ id: 'tp' + i, type: 'issue', date: p.date || '2021-06-01', holderId: 'sh_Investor', classId: cls.id, shares: p.shares, price: p.price });
  });
  if (options.length) {
    d.ledger.push({ id: 'pool0', type: 'pool', date: '2020-02-01', poolId: d.pools[0].id, shares: options.reduce((a, o) => a + o.shares, 0) });
    options.forEach((o, i) => d.ledger.push({ id: 'g' + i, type: 'grant', date: o.date || '2021-01-01', label: 'ES-' + (i + 1), holderId: 'sh_Employee', poolId: d.pools[0].id, shares: o.shares, strike: o.strike, vestStart: '2021-01-01', months: 48, cliffMonths: 12, every: 1, awardType: 'ISO', optionType: 'ISO' }));
  }
  d.fmvs = fmvs;
  return { d, st: deriveState(d, asOf) };
}
const mkt = { term: 3, volatility: 0.5, riskFree: 0.03 };

// ================= dates: pure, no Date objects =================
const RealDate = Date;
const fixture0 = mk({ preferred: [{ price: 1, shares: 2e6 }] });
globalThis.Date = new Proxy(RealDate, { construct() { throw new Error('a Date object was created'); }, apply() { throw new Error('Date() was called'); } });
try {
  check(V.daysBetween('2026-03-07', '2026-03-09') === 2 && V.daysBetween('2026-10-31', '2026-11-02') === 2, 'day counts are exact across daylight-saving changes');
  check(V.daysBetween('2024-02-28', '2024-03-01') === 2 && V.daysBetween('2023-02-28', '2023-03-01') === 1, 'leap days are counted');
  check(V.yearFraction('2025-01-01', '2026-01-01') === 1 && V.yearFraction('2026-01-01', '2026-07-02') === 182 / 365, 'year fraction is actual days / 365');
  check(V.addMonthsYmd('2026-01-31', 1) === '2026-02-28' && V.addMonthsYmd('2024-01-31', 1) === '2024-02-29' && V.addMonthsYmd('2026-11-30', 3) === '2027-02-28' && V.addMonthsYmd('2026-12-15', 12) === '2027-12-15' && V.addMonthsYmd('2026-03-15', -4) === '2025-11-15', 'month arithmetic clamps to month end and crosses years');
  check(V.addDaysYmd('2026-12-31', 1) === '2027-01-01' && V.addDaysYmd('2024-03-01', -1) === '2024-02-29', 'day arithmetic');
  throwsCode(() => V.parseYmd('2026-02-30'), 'date', 'an impossible date is rejected');
  throwsCode(() => V.parseYmd('12/31/2026'), 'date', 'a non-ISO date is rejected');
  // a complete run with the Date constructor disabled proves the engine never builds a Date
  const { d, st } = fixture0;
  const inp = V.defaultInputs(d, st, '2026-12-03');
  const r1 = V.runValuation(d, st, inp);
  check(r1.finalPerShare > 0, 'a full run works with the Date constructor disabled');
} finally { globalThis.Date = RealDate; }

// ================= rounding, normal CDF =================
check(V.roundTo(1.005, 2) === 1.01 && V.roundTo(-1.005, 2) === -1.01 && V.roundTo(2.5, 0) === 3 && V.roundTo(0.00004, 4) === 0, 'rounding: halves away from zero, with a guard against binary error');
near(V.normCdf(1.96), 0.9750021048517795, 1e-13, 'N(1.96)'); near(V.normCdf(-1), 0.15865525393145707, 1e-13, 'N(-1)'); near(V.normCdf(0), 0.5, 1e-15, 'N(0)'); near(V.normCdf(-5), 2.866515718791946e-7, 1e-15, 'N(-5)');

// ================= Black-Scholes against published values =================
// Hull, Options, Futures and Other Derivatives, Example 15.6: S=42, K=40, r=10%, sigma=20%, T=0.5: call 4.76, put 0.81.
near(blackScholesCall(42, 40, 0.5, 0.10, 0.20), 4.7594, 5e-4, 'call: Hull example 15.6 (4.76)');
near(V.blackScholesPut(42, 40, 0.5, 0.10, 0.20), 0.8086, 5e-4, 'put: Hull example 15.6 (0.81)');
// S=K=100, r=5%, sigma=20%, T=1: call 10.4506, put 5.5735 (the standard worked example in Black-Scholes references)
near(blackScholesCall(100, 100, 1, 0.05, 0.20), 10.4506, 5e-4, 'call: S=K=100 (10.4506)');
near(V.blackScholesPut(100, 100, 1, 0.05, 0.20), 5.5735, 5e-4, 'put: S=K=100 (5.5735)');
near(blackScholesCall(100, 100, 1, 0.05, 0.20) - V.blackScholesPut(100, 100, 1, 0.05, 0.20), 100 - 100 * Math.exp(-0.05), 1e-6, 'put-call parity');
near(blackScholesCall(30e6, 10e6, 3, 0.03, 0.5), callRef(30e6, 10e6, 3, 0.03, 0.5), 30e6 * 1e-6, 'the model call agrees with the closed form at a larger scale');

// ================= two-class OPM backsolve =================
// Common 8,000,000 and Series A 2,000,000 shares, non-participating 1x at $1.00 (preference $2M, converts when common > $1).
// Breakpoints by hand: $0 to $2M all to A; $2M to $10M all to common; above $10M common 80% and A 20%.
// So A is worth E - Call(E, 2M) + 0.2 Call(E, 10M).
{
  const { d, st } = mk({ preferred: [{ price: 1, shares: 2e6 }] });
  const S = V.buildStructure(d, st);
  check(S.commonShares === 8e6 && S.classes.length === 1 && S.classes[0].owed === 2e6 && S.classes[0].asConv === 2e6, 'structure: common and one non-participating class');
  const m = { term: 4, volatility: 0.6, riskFree: 0.04 };
  const bs = V.opmBacksolve(S, { classId: 'cls_p0', price: 1 }, m);
  // recovered value, checked with the closed form
  const aValue = bs.equityValue - callRef(bs.equityValue, 2e6, 4, 0.04, 0.6) + 0.2 * callRef(bs.equityValue, 10e6, 4, 0.04, 0.6);
  near(aValue / 2e6, 1, 1e-6, 'the backsolved equity value gives Series A exactly its $1.00 price (closed-form check)');
  // the same root found independently (bisection in the test file, then the number from a separate program)
  let lo = 1, hi = 1e12; for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; const v = (mid - callRef(mid, 2e6, 4, 0.04, 0.6) + 0.2 * callRef(mid, 10e6, 4, 0.04, 0.6)) / 2e6; if (v < 1) lo = mid; else hi = mid; }
  rel(bs.equityValue, (lo + hi) / 2, 2e-6, 'backsolved equity value equals the test\'s own bisection');
  rel(bs.equityValue, 6737018.720502596, 2e-6, 'backsolved equity value equals the reference from a separate program ($6,737,018.72)');
  check(bs.iterations < 200 && Math.abs(bs.residualPerShare) <= bs.tolerance, 'bisection stopped inside its stated tolerance');
  const a = bs.allocation;
  near(a.classes[0].value + a.common.value, a.equityValue, 1e-3, 'allocation adds up to the equity value');
  near(a.common.value, a.equityValue - aValue, 5, 'common gets the rest');
  near(a.common.perShare, (bs.equityValue - aValue) / 8e6, 1e-6, 'common value per share');
  const segs = V.breakpointSegments(S);
  check(segs.length === 3 && segs[0].lo === 0 && segs[0].hi === 2e6 && segs[1].hi === 10e6 && segs[2].hi === Infinity, 'breakpoints: $2M and $10M');
  near(segs[2].classes[0], 0.2, 1e-12, 'above $10M Series A takes 20%'); near(segs[1].common, 1, 1e-12, 'between the breakpoints common takes everything');
  // with a tiny term the allocation collapses to the exit payout in the existing waterfall
  const tiny = V.opmAllocate(S, 5e6, { term: 0.0001, volatility: 0.05, riskFree: 0.03 });
  const w = waterfall(d, st, 5e6);
  near(tiny.classes[0].value, w.classPay[0].amount, 5e6 * 0.001, 'at a near-zero term the OPM equals the exit payout (Series A)');
  near(tiny.common.perShare, w.commonPer, 0.001, 'at a near-zero term the OPM equals the exit payout (common per share)');
  throwsCode(() => V.opmBacksolve(S, { classId: 'nope', price: 1 }, m), 'class', 'backsolve needs a preferred class with shares');
  throwsCode(() => V.opmBacksolve(S, { classId: 'cls_p0', price: 0 }, m), 'price', 'backsolve needs a positive price');
  throwsCode(() => V.opmAllocate(S, 1e6, { term: 0, volatility: 0.5, riskFree: 0.03 }), 'term', 'zero term is rejected');
  throwsCode(() => V.opmAllocate(S, 1e6, { term: 3, volatility: 0, riskFree: 0.03 }), 'volatility', 'zero volatility is rejected');
}

// ================= breakpoints with options and warrants =================
// Common 8M, Series A 2M non-participating $1, options 1,000,000 at $0.50 and 500,000 at $2.00.
// V(p) = 8M p + max(2M, 2M p) + 1M max(p-0.5, 0) + 0.5M max(p-2, 0): V(0)=2M, V(0.5)=6M, V(1)=10.5M, V(2)=21.5M.
{
  const { d, st } = mk({ preferred: [{ price: 1, shares: 2e6 }], options: [{ shares: 1e6, strike: 0.5 }, { shares: 5e5, strike: 2 }] });
  const S = V.buildStructure(d, st);
  check(S.tranches.length === 2 && S.tranches[0].strike === 0.5 && S.tranches[0].n === 1e6 && S.tranches[1].strike === 2, 'structure: options grouped by strike');
  const segs = V.breakpointSegments(S);
  const los = segs.map(s => s.lo);
  check(JSON.stringify(los) === JSON.stringify([0, 2e6, 6e6, 10.5e6, 21.5e6]), 'breakpoints are $2M, $6M, $10.5M and $21.5M (exercise cash included)');
  const slope = (i, k, j = 0) => segs[i][k] instanceof Array ? segs[i][k][j] : segs[i][k];
  near(slope(1, 'common'), 1, 1e-12, 'above $2M only common shares until the options are in the money');
  near(slope(2, 'common'), 8 / 9, 1e-12, 'above $6M common takes 8/9'); near(slope(2, 'tranches', 0), 1 / 9, 1e-12, 'above $6M the $0.50 options take 1/9');
  near(slope(3, 'common'), 8 / 11, 1e-12, 'above $10.5M common takes 8/11'); near(slope(3, 'classes'), 2 / 11, 1e-12, 'above $10.5M Series A takes 2/11 as converted'); near(slope(3, 'tranches', 0), 1 / 11, 1e-12, '... and the $0.50 options 1/11');
  near(slope(4, 'common'), 8 / 11.5, 1e-12, 'above $21.5M common takes 8/11.5'); near(slope(4, 'tranches', 1), 0.5 / 11.5, 1e-12, '... and the $2.00 options 0.5/11.5');
  // allocation of $30M compared with the hand-derived segments and the closed form
  const E = 30e6, m = { term: 3, volatility: 0.5, riskFree: 0.03 };
  const a = V.opmAllocate(S, E, m);
  const hand = [{ lo: 0, hi: 2e6, c: 0, a: 1, o1: 0, o2: 0 }, { lo: 2e6, hi: 6e6, c: 1, a: 0, o1: 0, o2: 0 }, { lo: 6e6, hi: 10.5e6, c: 8 / 9, a: 0, o1: 1 / 9, o2: 0 }, { lo: 10.5e6, hi: 21.5e6, c: 8 / 11, a: 2 / 11, o1: 1 / 11, o2: 0 }, { lo: 21.5e6, hi: Infinity, c: 8 / 11.5, a: 2 / 11.5, o1: 1 / 11.5, o2: 0.5 / 11.5 }];
  rel(a.common.value, segValue(hand, 'c', E, 3, 0.03, 0.5), 1e-6, 'common value equals the hand-derived call spreads');
  rel(a.classes[0].value, segValue(hand, 'a', E, 3, 0.03, 0.5), 1e-6, 'Series A value equals the hand-derived call spreads');
  rel(a.tranches[0].value, segValue(hand, 'o1', E, 3, 0.03, 0.5), 1e-6, '$0.50 options value equals the hand-derived call spreads');
  rel(a.tranches[1].value, segValue(hand, 'o2', E, 3, 0.03, 0.5), 1e-6, '$2.00 options value equals the hand-derived call spreads');
  near(a.common.value + a.classes[0].value + a.tranches[0].value + a.tranches[1].value, E, 1e-2, 'values add up to the equity value');
  check(a.tranches[0].perOption > a.tranches[1].perOption, 'a lower strike is worth more per option');
  // near-zero term: equals the exit payout of the existing waterfall at $12M (inside the $10.5M..$21.5M segment: p = 1 + 1.5/11)
  const tiny = V.opmAllocate(S, 12e6, { term: 0.0001, volatility: 0.05, riskFree: 0.03 });
  const w = waterfall(d, st, 12e6);
  near(tiny.common.perShare, 1 + 1.5 / 11, 1e-3, 'common per share at $12M by hand');
  near(tiny.common.perShare, w.commonPer, 1e-3, 'near-zero-term OPM equals the exit payout (options and conversion together)');
  near(tiny.classes[0].value, w.classPay[0].amount, 12e6 * 1e-3, 'near-zero-term OPM equals the exit payout for the preferred class');
}

// ================= participating with a cap =================
// Series A 2M shares at $1 participating, capped at 3x ($6M in total), against 8M common.
// V(p) = 8M p + max(min(2M + 2M p, 6M), 2M p): V(0)=2M; cap reached at p=2 (V=22M); converts at p=3 (V=30M).
{
  const { d, st } = mk({ preferred: [{ price: 1, shares: 2e6, participating: true, cap: 3 }] });
  const S = V.buildStructure(d, st);
  check(S.classes[0].mode === 'participating-capped' && S.classes[0].capTotal === 6e6, 'structure: capped participation');
  const segs = V.breakpointSegments(S);
  check(JSON.stringify(segs.map(s => s.lo)) === JSON.stringify([0, 2e6, 22e6, 30e6]), 'breakpoints: preference, cap reached, conversion ($2M, $22M, $30M)');
  near(segs[1].classes[0], 0.2, 1e-12, 'while participating A takes 20%'); near(segs[2].classes[0], 0, 1e-12, 'at the cap A takes nothing more'); near(segs[2].common, 1, 1e-12, 'at the cap common takes everything');
  near(segs[3].classes[0], 0.2, 1e-12, 'after converting A takes 20% again');
  check(/participation cap/.test(segs[2].trigger) && /converts/.test(segs[3].trigger), 'segments are labelled by what triggers them');
  const E = 25e6, T = 3, r = 0.03, s = 0.5;
  const hand = [{ lo: 0, hi: 2e6, a: 1, c: 0 }, { lo: 2e6, hi: 22e6, a: 0.2, c: 0.8 }, { lo: 22e6, hi: 30e6, a: 0, c: 1 }, { lo: 30e6, hi: Infinity, a: 0.2, c: 0.8 }];
  const al = V.opmAllocate(S, E, { term: T, volatility: s, riskFree: r });
  rel(al.classes[0].value, segValue(hand, 'a', E, T, r, s), 1e-6, 'capped participating class value matches the hand-derived segments');
  rel(al.common.value, segValue(hand, 'c', E, T, r, s), 1e-6, 'common value matches the hand-derived segments');
  // an uncapped participating class never converts: A takes 2M, then 20% of everything
  const u = mk({ preferred: [{ price: 1, shares: 2e6, participating: true }] });
  const su = V.breakpointSegments(V.buildStructure(u.d, u.st));
  check(su.length === 2 && su[1].classes[0] === 0.2, 'uncapped participating: one more segment, 20% forever');
  // senior and junior preferences: B (senior) $3M, A $2M; common gets nothing below $5M
  const sj = mk({ preferred: [{ price: 1, shares: 2e6, seniority: 1 }, { price: 3, shares: 1e6, seniority: 2, name: 'Series B' }] });
  const ss = V.breakpointSegments(V.buildStructure(sj.d, sj.st));
  check(ss[0].hi === 3e6 && ss[0].classes[1] === 1 && ss[1].hi === 5e6 && ss[1].classes[0] === 1, 'seniority: the senior class is paid first, then the junior class');
}

// ================= IPO conversion =================
{
  const { d, st } = mk({ preferred: [{ price: 1, shares: 2e6 }], options: [{ shares: 1e6, strike: 0.5 }] });
  const S = V.buildStructure(d, st);
  // everything converts: (V + exercise cash) / (8M + 2M + 1M) when the options are in the money
  near(V.ipoCommonPerShare(S, 110e6), (110e6 + 0.5e6) / 11e6, 1e-9, 'IPO: all classes convert and options exercise, adding their cash');
  near(V.ipoCommonPerShare(S, 4e6), 0.4, 1e-9, 'IPO: out-of-the-money options stay out');
}

// ================= PWERM =================
// Common 8M + Series A 2M non-participating 1x $1. Scenarios and hand values:
//  sale at $1M, 2 yrs, 20%: A takes it all, common 0.   sale at $50M, 4 yrs, 50%: A converts, 50M/10M = $5.00.
//  IPO at $100M, 5 yrs, 20%: 100M/10M = $10.00.           dissolution at $1.5M, 1 yr, 10%: A takes it all, common 0.
// at 25% a year: 5 / 1.25^4 = 2.048 and 10 / 1.25^5 = 3.2768; weighted = 0.5 * 2.048 + 0.2 * 3.2768 = 1.67936.
{
  const { d, st } = mk({ preferred: [{ price: 1, shares: 2e6 }] });
  const S = V.buildStructure(d, st);
  const scen = [{ name: 'Small sale', probability: 0.2, years: 2, exitValue: 1e6, type: 'ma' }, { name: 'Sale', probability: 0.5, years: 4, exitValue: 50e6, type: 'ma' }, { name: 'IPO', probability: 0.2, years: 5, exitValue: 100e6, type: 'ipo' }, { name: 'Wind-down', probability: 0.1, years: 1, exitValue: 1.5e6, type: 'dissolution' }];
  const p = V.pwerm(d, st, S, { scenarios: scen, discountRate: 0.25 });
  near(p.rows[0].commonPer, 0, 1e-12, 'PWERM: a small sale pays common nothing'); near(p.rows[1].commonPer, 5, 1e-9, 'PWERM: a $50M sale pays common $5.00 (A converts)');
  near(p.rows[2].commonPer, 10, 1e-9, 'PWERM: an IPO at $100M pays common $10.00'); near(p.rows[3].commonPer, 0, 1e-12, 'PWERM: dissolution proceeds go to the preference');
  near(p.rows[1].pv, 2.048, 1e-9, 'PWERM: present value at 25% over 4 years'); near(p.rows[2].pv, 3.2768, 1e-9, 'PWERM: present value at 25% over 5 years');
  near(p.marketable, 1.67936, 1e-9, 'PWERM: probability-weighted value is $1.67936');
  const bad = (sc, m) => throwsCode(() => V.pwerm(d, st, S, { scenarios: sc, discountRate: 0.25 }), 'scenarios', m);
  bad(scen.map((s, i) => (i === 0 ? { ...s, probability: 0.1 } : s)), 'probabilities that add to 90% are refused');
  bad(scen.map((s, i) => (i === 0 ? { ...s, type: 'merger' } : s)), 'an unknown scenario type is refused');
  bad(scen.map((s, i) => (i === 0 ? { ...s, years: -1 } : s)), 'negative years are refused');
  bad([], 'no scenarios are refused');
  check(V.checkScenarios(scen).length === 0 && V.checkScenarios([{ name: 'a', probability: 0.3333, years: 1, exitValue: 1, type: 'ma' }, { name: 'b', probability: 0.3333, years: 1, exitValue: 1, type: 'ma' }, { name: 'c', probability: 0.3334, years: 1, exitValue: 1, type: 'ma' }]).length === 0, 'probabilities that add to 100% within rounding are accepted');
  // hybrid: weighted mix
  const h = V.hybrid({ pwermValue: p.marketable, opmValue: 1.2, weightPwerm: 0.25 });
  near(h.marketable, 0.25 * 1.67936 + 0.75 * 1.2, 1e-12, 'hybrid: 25% PWERM + 75% OPM');
  throwsCode(() => V.hybrid({ pwermValue: 1, opmValue: 1, weightPwerm: 1.2 }), 'weights', 'hybrid weights must be within 0..100%');
}

// ================= DLOM: Finnerty (2012) and Chaffe (1993) =================
// Reference values from the papers' formulas, computed with a separate program (Python math.erf; the smallest-volatility case from 60-digit arithmetic, where a double-precision cancellation would not be reliable):
//   Finnerty: D = e^(-qT) [N(v sqrt(T)/2) - N(-v sqrt(T)/2)], v^2 T = s^2 T + ln(2 (e^(s^2 T) - s^2 T - 1)) - 2 ln(e^(s^2 T) - 1)
//   Chaffe:   at-the-money European put / stock price
for (const [vol, T, r, q, fin, chaffe] of [[0.5, 1, 0.04, 0, 0.1123810508909941, 0.17454315606649956], [0.6, 3, 0.04, 0, 0.2149497454038618, 0.31997334602393546], [0.8, 5, 0.03, 0, 0.29872650001922985, 0.5170198605334828], [0.4, 2, 0.04, 0.02, 0.12131846977892909, 0.1914491060093702], [0.05, 0.25, 0.04, 0, 0.005757885936277012, 0.005732023287579935]]) {
  near(V.finnertyDlom({ volatility: vol, term: T, dividendYield: q }), fin, 1e-9, `Finnerty DLOM at vol ${vol}, ${T} years, yield ${q}`);
  near(V.chaffeDlom({ volatility: vol, term: T, riskFree: r, dividendYield: q }), chaffe, 1e-9, `Chaffe DLOM at vol ${vol}, ${T} years, yield ${q}`);
}
{
  const a = V.dlom({ method: 'average', volatility: 0.5, term: 1, riskFree: 0.04 });
  near(a.average, (0.1123810508909941 + 0.17454315606649956) / 2, 1e-9, 'average of the two'); check(a.selected === a.average && V.dlom({ method: 'finnerty', volatility: 0.5, term: 1, riskFree: 0.04 }).selected === a.finnerty && V.dlom({ method: 'chaffe', volatility: 0.5, term: 1, riskFree: 0.04 }).selected === a.chaffe, 'pick Finnerty, Chaffe or the average');
  check(V.dlom({ method: 'manual', manualPct: 0.25 }).selected === 0.25, 'a manual percentage is used as entered');
  throwsCode(() => V.dlom({ method: 'manual', manualPct: 1 }), 'dlom', 'a 100% discount is refused');
  check(V.finnertyDlom({ volatility: 0.6, term: 5 }) > V.finnertyDlom({ volatility: 0.6, term: 2 }) && V.finnertyDlom({ volatility: 0.9, term: 3 }) > V.finnertyDlom({ volatility: 0.4, term: 3 }), 'the discount grows with term and volatility');
}

// ================= cross-checks: multiples and DCF =================
{
  const m = V.multipleCheck({ metric: 'revenue', metricValue: 4e6, multiple: 6, netDebt: -1e6 });
  check(m.enterpriseValue === 24e6 && m.equityValue === 25e6, 'revenue multiple: EV 4M x 6 = 24M, plus 1M net cash = 25M equity');
  check(V.multipleCheck({ metric: 'ebitda', metricValue: -1, multiple: 10 }).warnings.length === 1, 'a negative EBITDA multiple is flagged');
  // cash flows 100, 110, 121 at 10%: PV = 90.909 + 90.909 + 90.909 = 272.727
  const g = V.dcfCheck({ cashFlows: [100, 110, 121], discountRate: 0.10, terminal: { type: 'growth', rate: 0.02 }, netDebt: 50 });
  near(g.pvSum, 272.7272727, 1e-6, 'DCF: present value of the cash flows');
  near(g.terminalValue, 121 * 1.02 / 0.08, 1e-9, 'DCF: Gordon terminal value 1,542.75'); near(g.pvTerminal, 1542.75 / 1.331, 1e-9, 'DCF: terminal value discounted three years');
  near(g.enterpriseValue, 272.7272727 + 1159.0909091, 1e-5, 'DCF: enterprise value'); near(g.equityValue, 1431.8181818 - 50, 1e-5, 'DCF: equity value after net debt');
  const mu = V.dcfCheck({ cashFlows: [100, 110, 121], discountRate: 0.10, terminal: { type: 'multiple', multiple: 8 } });
  near(mu.terminalValue, 968, 1e-9, 'DCF: terminal multiple of the final cash flow'); near(mu.enterpriseValue, 1000, 1e-6, 'DCF: enterprise value with a terminal multiple is 1,000');
  throwsCode(() => V.dcfCheck({ cashFlows: [1], discountRate: 0.05, terminal: { type: 'growth', rate: 0.05 } }), 'dcf', 'terminal growth must be below the discount rate');
  throwsCode(() => V.dcfCheck({ cashFlows: [], discountRate: 0.1, terminal: { type: 'growth', rate: 0.02 } }), 'dcf', 'cash flows are required');
}

// ================= early stage: common only, no priced round =================
{
  const { d, st } = mk({ common: 10e6 });
  check(!V.hasPricedRound(d, '2026-12-03') && V.latestPricedRound(d, '2026-12-03') === null, 'no priced round in a common-only company');
  const av = V.availableMethods(d, st, '2026-12-03');
  check(!av.find(x => x.id === 'opm-backsolve').ok && /priced preferred round/.test(av.find(x => x.id === 'opm-backsolve').why) && av.find(x => x.id === 'early-stage').ok && !av.find(x => x.id === 'hybrid').ok, 'method picker: backsolve is off, early stage is on');
  const es = V.earlyStage(d, st, { asOf: '2026-12-03', netAssets: 500000 });
  check(es.applicable && /no priced preferred round/.test(es.reasons[0]) && es.needed.length >= 4, 'early stage explains why a backsolve is impossible and what is needed');
  near(es.approaches[0].perShare, 0.05, 1e-12, 'asset approach: $500,000 / 10,000,000 shares'); near(es.approaches[1].equityValue, 1000, 1e-9, 'cost approach: capital invested is 10,000,000 x $0.0001');
  const inp = { ...V.defaultInputs(d, st, '2026-12-03'), earlyStage: { approach: 'net-assets', netAssets: 500000 } };
  check(inp.method === 'early-stage', 'the default method for a common-only company is the early-stage path');
  const r = V.runValuation(d, st, inp);
  check(r.finalPerShare === 0.05 && r.earlyStage.applicable && r.dlom.selected === 0 && !r.opm && /NOT A 409A/.test(r.banner), 'early-stage run: $0.05 per share, no model-based discount, labelled as a draft');
  throwsCode(() => V.runValuation(d, st, { ...inp, earlyStage: { approach: 'net-assets', netAssets: null } }), 'early', 'the asset approach needs net assets');
  throwsCode(() => V.runValuation(d, st, { ...inp, method: 'opm-backsolve' }), 'class', 'a backsolve on a company with no priced round is refused');
}

// ================= a full run on the example company =================
let sampleRun, hybridRun, sample = sampleCompany(), sampleSt = deriveState(sample, '2026-12-03');
{
  const inp = V.defaultInputs(sample, sampleSt, '2026-12-03');
  const rd = V.latestPricedRound(sample, '2026-12-03');
  check(rd && rd.className === 'Series Seed Preferred' && rd.price === 1 && inp.method === 'opm-backsolve', 'the example company\'s latest priced round is the $1.00 seed; backsolve is the default');
  inp.crossChecks = { multiple: { metric: 'revenue', metricValue: 1e6, multiple: 8, netDebt: 0 }, dcf: { cashFlows: [-1e6, 0, 2e6, 5e6], discountRate: 0.3, terminal: { type: 'multiple', multiple: 4 } } };
  const r = V.runValuation(sample, sampleSt, inp);
  sampleRun = V.makeRun(inp, r, { id: 'run_1', createdAt: '2026-12-03T10:00:00Z', by: 'me@example.com', label: 'Test' });
  const seed = r.opm.allocation.classes.find(c => c.name === 'Series Seed Preferred');
  near(seed.perShare, 1, 1e-4, 'sample: the backsolve gives the seed class its $1.00 price');
  near(r.opm.allocation.common.value + r.opm.allocation.classes.reduce((a, c) => a + c.value, 0) + r.opm.allocation.tranches.reduce((a, t) => a + t.value, 0), r.opm.equityValue, 5, 'sample: allocation adds up to the equity value (to the dollar, after rounding)');
  check(r.structure.classes.some(c => c.kind === 'safe') && r.warnings.some(w => /SAFE/.test(w)), 'sample: the outstanding SAFE is included and disclosed');
  check(r.marketablePerShare > 0 && r.finalPerShare < r.marketablePerShare && Math.abs(r.finalPerShare - r.marketablePerShare * (1 - r.dlom.selected)) < 6e-5, 'sample: final value is the marketable value less the discount');
  check(r.sensitivity.vols.length === 5 && r.sensitivity.terms.length === 5 && r.sensitivity.values.every(row => row.length === 5 && row.every(x => x > 0)), 'sample: the sensitivity grid is 5 x 5');
  const ci = r.sensitivity.vols.indexOf(0.6), cj = r.sensitivity.terms.indexOf(3);
  check(Math.abs(r.sensitivity.values[ci][cj] - r.finalPerShare) < 1e-9, 'sample: the centre of the grid is the run\'s own value');
  check(r.crossChecks.multiple.equityValue === 8e6 && r.crossChecks.dcf.years === 4 && r.crossChecks.multiple.vsModel > 0, 'sample: cross-checks are shown beside the model');
  check(r.opm.breakpoints.every((b, i, a) => i === 0 || b.from >= a[i - 1].from) && r.opm.breakpoints[r.opm.breakpoints.length - 1].to === null, 'sample: breakpoints ascend and the last is open-ended');
  check(JSON.parse(JSON.stringify(sampleRun)).results.opm.breakpoints.length === r.opm.breakpoints.length && !JSON.stringify(r).includes('Infinity'), 'a run is JSON-safe');
  // hybrid and pwerm methods on the same company
  const hy = V.runValuation(sample, sampleSt, { ...inp, method: 'hybrid', hybrid: { weightPwerm: 0.4 } });
  hybridRun = V.makeRun(inp, hy, { id: 'run_h', createdAt: '2026-12-03T11:00:00Z', by: 'me@example.com' });
  near(hy.hybrid.marketable, 0.4 * hy.hybrid.pwermValue + 0.6 * hy.hybrid.opmValue, 2e-4, 'sample hybrid: 40% PWERM + 60% OPM');
  const pw = V.runValuation(sample, sampleSt, { ...inp, method: 'pwerm' });
  check(pw.pwerm.rows.length === 3 && !pw.opm && pw.marketablePerShare === pw.pwerm.marketable, 'sample PWERM run');
  const fw = V.runValuation(sample, sampleSt, { ...inp, method: 'opm-forward', equityValue: 20e6 });
  check(fw.opm.equityValue === 20e6 && fw.opm.backsolve === null && fw.opm.allocation.common.value > 0, 'sample forward OPM at a $20M equity value');
  // determinism: the same inputs give the same numbers (and the same numbers in every time zone, since run-tests repeats this file in four)
  const again = V.runValuation(sample, sampleSt, V.defaultInputs(sample, sampleSt, '2026-12-03'));
  check(JSON.stringify(again.opm.allocation) === JSON.stringify(V.runValuation(sample, sampleSt, V.defaultInputs(sample, sampleSt, '2026-12-03')).opm.allocation), 'determinism: repeated runs give identical allocations');
  console.log('# sample backsolve equity value', r.opm.equityValue, 'final per share', r.finalPerShare);
}

// ================= recording a run as an FMV =================
{
  const d = JSON.parse(JSON.stringify(sample));
  const run = () => ({ id: 'run_x', asOf: '2026-12-03', results: { finalPerShare: 0.55 }, fmvId: null });
  throwsCode(() => V.recordRunAsFmv(d, run(), { id: 'f1' }), 'type_required', 'there is no default type: a type must be chosen');
  throwsCode(() => V.recordRunAsFmv(d, run(), { id: 'f1', type: 'bogus' }), 'type_required', 'an unknown type is refused');
  throwsCode(() => V.recordRunAsFmv(d, run(), { id: 'f1', type: 'independent', reportDate: '2026-12-15' }), 'appraiser_required', 'an independent appraisal needs the appraiser');
  throwsCode(() => V.recordRunAsFmv(d, run(), { id: 'f1', type: 'independent', appraiser: 'Acme Valuation LLC' }), 'report_date_invalid', 'an independent appraisal needs a report date');
  throwsCode(() => V.recordRunAsFmv(d, run(), { id: 'f1', type: 'independent', appraiser: 'Acme', reportDate: '15/12/2026' }), 'report_date_invalid', 'the report date must be a real YYYY-MM-DD date');
  check(d.fmvs.length === 3, 'nothing is recorded when a rule fails');
  const r1 = run(); const ind = V.recordRunAsFmv(d, r1, { id: 'f_ind', type: 'independent', appraiser: ' Acme Valuation LLC ', reportDate: '2026-12-15', date: '2026-11-30', value: 0.62, by: 'me', recordedAt: '2026-12-04T00:00:00Z' });
  check(ind.type === 'independent' && ind.appraiser === 'Acme Valuation LLC' && ind.reportDate === '2026-12-15' && ind.expiresOn === '2027-12-15' && ind.value === 0.62 && ind.runValue === 0.55 && ind.runId === 'run_x' && r1.fmvId === 'f_ind', 'independent: appraiser, report date, 12-month expiry and the appraised value are stored; the run keeps its own value');
  check(V.fmvTypeLabel(ind) === '409A independent appraisal' && /Report dated 2026-12-15 by Acme Valuation LLC; current for 12 months, until 2027-12-15/.test(V.fmvDetail(ind)), 'only an independent appraisal is labelled 409A, with its report date and expiry');
  check(fmvAt(d, '2027-12-15').expires === '2027-12-15' && fmvAt(d, '2027-12-15').valid && !fmvAt(d, '2027-12-16').valid && fmvAt(d, '2026-12-01').value === 0.62, 'expiry counts from the report date, not the valuation date');
  throwsCode(() => V.recordRunAsFmv(d, r1, { id: 'f_ind2', type: 'internal' }), 'already_recorded', 'a run cannot be recorded twice');
  const b = V.recordRunAsFmv(d, run(), { id: 'f_b', type: 'board', date: '2026-12-03' });
  const i = V.recordRunAsFmv(d, run(), { id: 'f_i', type: 'internal', value: '' });
  check(b.value === 0.55 && i.value === 0.55 && b.source === 'Board determination' && i.source === 'Internal estimate' && !b.appraiser && !i.reportDate, 'board and internal records take the run value and need nothing more');
  check(V.fmvTypeLabel(b) === 'Board determination (not a 409A valuation)' && V.fmvTypeLabel(i) === 'Internal estimate (not a 409A valuation)' && !V.isIndependent(b) && !V.isIndependent(i) && V.isIndependent(ind), 'board and internal records are never labelled as a 409A');
  check(V.fmvTypeLabel(d.fmvs[0]) === 'Recorded before types were tracked' && fmvAt(d, '2025-09-02').value === 0.3, 'older records without a type still work');
  check(fmvHistory(d, '2026-12-03').length === 6 && V.FMV_TYPES.independent === 'Independent appraisal (enter appraiser and report date)' && V.FMV_TYPES.board === 'Board determination' && V.FMV_TYPES.internal === 'Internal estimate', 'the three types carry the required names; the history still works');
  throwsCode(() => V.recordRunAsFmv(d, { id: 'z', asOf: '2026-12-03', results: { finalPerShare: 0 }, fmvId: null }, { id: 'q', type: 'internal' }), 'no_value', 'a run with no value cannot be recorded');
  const o = toOCF(d, {}); check(o['Valuations.ocf.json'].items.every(x => x.valuation_type === '409A') && !o['Valuations.ocf.json'].items.some(x => x.id === 'f_b' || x.id === 'f_i'), 'only independent and older records go out as 409A valuations in the OCF export');
}

// ================= the grant strike check =================
{
  const d = sample;
  const ck = (date, strike, over, type = 'ISO') => V.checkGrantStrike(d, { date, strike, awardType: type, overrideReason: over });
  check(ck('2025-10-01', 0.3).ok && !ck('2025-10-01', 0.3).needsOverride, 'at the value in force: allowed');
  check(ck('2025-10-01', 0.5).ok, 'above the value in force: allowed');
  const below = ck('2025-10-01', 0.29);
  check(!below.ok && below.needsOverride && below.status === 'below_fmv' && /below the fair market value/.test(below.message), 'a strike below the value in force is blocked');
  check(!ck('2025-10-01', 0.29, 'ok').ok && !ck('2025-10-01', 0.29, '   ').ok, 'a blank or token reason does not unlock it');
  const ov = ck('2025-10-01', 0.29, '  Board approved this price on 2025-09-28  ');
  check(ov.ok && ov.override.reason === 'Board approved this price on 2025-09-28' && ov.override.status === 'below_fmv' && ov.override.fmvValue === 0.3 && ov.override.strike === 0.29, 'a typed reason unlocks it and is recorded with the value it overrode');
  const none = ck('2024-01-01', 0.5); check(!none.ok && none.status === 'no_fmv' && ck('2024-01-01', 0.5, 'Founders agreed, no valuation yet').ok, 'no value in effect: blocked until a reason is typed');
  const stale = ck('2026-12-01', 5); check(!stale.ok && stale.status === 'stale_fmv' && /expired on 2026-09-01/.test(stale.message), 'an expired value is not "in effect": blocked');
  const afterRound = ck('2024-07-01', 0.5); check(!afterRound.ok && /priced round closed on 2024-06-01/.test(afterRound.message), 'a value made out of date by a priced round is blocked');
  check(ck('2026-12-01', 0, '', 'RSU').ok && ck('2026-12-01', 0, '', 'WARRANT').ok && !ck('2026-12-01', 0, '', 'RSU').applies, 'RSUs and warrants are not priced against the value');
  check(!ck('2026-12-01', 0.1, '', 'NSO').ok && !ck('2026-12-01', 0.1, '', 'SAR').ok, 'NSOs and SARs are checked too');
  const e = emptyCompany('E'); check(!V.checkGrantStrike(e, { date: '2026-01-01', strike: 1, awardType: 'ISO' }).ok, 'a company with no recorded value cannot grant options without a reason');
}

// ================= alerts =================
{
  const d = JSON.parse(JSON.stringify(sample));
  const kinds = (date, data = d) => V.valuationAlerts(data, deriveState(data, date), { asOf: date }).map(a => a.kind);
  check(kinds('2026-12-03').includes('fmv-expired') && !kinds('2026-12-03').includes('fmv-expiring'), 'alert: an expired value');
  check(kinds('2026-08-15').includes('fmv-expiring') && !kinds('2026-08-15').includes('fmv-expired'), 'alert: a value about to expire (within 60 days)');
  check(!kinds('2025-12-03').some(k => k.startsWith('fmv-')), 'no alert while the value is comfortably current');
  const x = JSON.parse(JSON.stringify(d)); x.fmvs.push({ id: 'ind', date: '2026-10-01', value: 0.4, type: 'independent', reportDate: '2026-12-01', appraiser: 'A', source: 's' });
  check(!kinds('2026-12-03', x).includes('fmv-expired'), 'an independent appraisal is current for 12 months from its report date');
  check(kinds('2025-08-01').includes('material-safe') && !kinds('2026-12-03').includes('material-safe'), 'alert: a large SAFE after the last value');
  const y = JSON.parse(JSON.stringify(d)); y.ledger.push({ id: 'nr', type: 'issue', date: '2026-02-01', holderId: y.stakeholders[5].id, classId: y.classes[1].id, shares: 100, price: 2 });
  check(kinds('2026-03-01', y).includes('material-round'), 'alert: a priced round after the last value');
  const z = JSON.parse(JSON.stringify(d)); z.valuationSettings = { revenue: [{ date: '2025-01-01', amount: 100000 }, { date: '2026-06-01', amount: 400000 }] };
  check(kinds('2026-12-03', z).includes('material-revenue'), 'alert: tracked revenue changed by 50% or more since the last value');
  z.valuationSettings.revenue[1].amount = 120000; check(!kinds('2026-12-03', z).includes('material-revenue'), '... and not for a small change');
  check(V.valuationAlerts(d, sampleSt).filter(a => a.kind === 'grant-below-fmv').every(a => a.level === 'info'), 'grants made at an earlier, lower value are a quiet note');
  const w = JSON.parse(JSON.stringify(d)); w.ledger.push({ id: 'gx', type: 'grant', date: '2025-10-01', label: 'ES-9', holderId: w.stakeholders[2].id, poolId: w.pools[0].id, shares: 1000, strike: 0.2, vestStart: '2025-10-01', months: 48, cliffMonths: 12, every: 1, awardType: 'ISO', optionType: 'ISO', fmvOverride: { reason: 'Test reason', status: 'below_fmv' } });
  const wa = V.valuationAlerts(w, deriveState(w, '2026-12-03'));
  check(wa.some(a => a.kind === 'grant-below-fmv' && a.level === 'warning' && /ES-9/.test(a.text) && /Test reason/.test(a.text)) && wa.some(a => a.kind === 'grant-override'), 'alert: a grant priced below the value in effect when it was made, and the recorded override');
  check(!kinds('2026-12-03', mk({}).d).includes('fmv-missing'), 'no value alert when options are not in use');
  const nm = mk({ options: [{ shares: 100, strike: 0.1 }] }); check(kinds('2026-12-03', nm.d).includes('fmv-missing'), 'alert: options in use and no value recorded');
}

// ================= the appraiser package =================
{
  const d = JSON.parse(JSON.stringify(sample)); d.company.ein = '12-3456789'; d.stakeholders[0].name = '=HYPERLINK("http://x")';
  const st = deriveState(d, '2026-12-03');
  const f = V.appraiserPackage(d, st, sampleRun, { generatedOn: '2026-12-04', info: { forecastConfirmed: true } });
  const names = Object.keys(f);
  for (const n of ['package.json', 'README.txt', 'cap_table.csv', 'share_classes.csv', 'financing_history.csv', 'options_warrants.csv', 'safes_notes.csv', 'prior_fair_market_values.csv', 'draft_estimate_summary.csv', 'draft_opm_allocation.csv', 'draft_breakpoints.csv']) check(names.includes(n), `package contains ${n}`);
  const j = JSON.parse(f['package.json']);
  check(j.status === 'DRAFT ESTIMATE, NOT A 409A VALUATION' && j.asOf === '2026-12-03' && j.shareClasses.length === 2 && j.optionsAndWarrants.length === 3 && j.convertibles.length === 1 && j.priorFairMarketValues.length === 3 && j.financingHistory.length === 2 && j.valuationRun.inputs.term === 3 && j.valuationRun.results.finalPerShare === sampleRun.results.finalPerShare, 'package.json: classes, options, SAFEs, prior values, financings and the run');
  check(!Object.values(f).some(t => t.includes('12-3456789')) && j.taxIdIncluded === false && j.company.ein === undefined, 'the tax ID is left out by default');
  const f2 = V.appraiserPackage(d, st, sampleRun, { includeEin: true, info: { forecastConfirmed: true } }); check(JSON.parse(f2['package.json']).company.ein === '12-3456789' && JSON.parse(f2['package.json']).taxIdIncluded === true, '... and included only when asked');
  check(/(^|,)"'=HYPERLINK/.test(f['cap_table.csv'].split('\r\n').find(l => /HYPERLINK/.test(l))), 'a name that looks like a spreadsheet formula is defused');
  check(f['cap_table.csv'].split('\r\n')[0].startsWith('"Stakeholder","Common","Series Seed Preferred"') && f['safes_notes.csv'].includes('750000'), 'CSV tables are readable');
  check(V.csvCell('say "hi", ok') === '"say ""hi"", ok"' && V.csvCell(-5) === '"-5"' && V.csvCell('-5') === '"-5"' && V.csvCell('-x') === '"\'-x"', 'CSV quoting');
  // zip round trip through the existing reader
  check(crc32(new TextEncoder().encode('123456789')) === 0xCBF43926, 'CRC-32 check value');
  const zip = zipStore(f, '2026-12-04');
  const back = await readZipEntries(zip);
  check(back.length === names.length && back.every(e => new TextDecoder().decode(e.bytes) === f[e.name]), 'the zip reads back with every file intact (checksums verified by the reader)');
  throwsZip();
  function throwsZip() { try { zipStore({ '../evil.txt': 'x' }); check(false, 'unsafe zip names are refused'); } catch { check(true, 'unsafe zip names are refused'); } }
}

// ================= the draft report =================
{
  const html = valuationReportHtml(sample, hybridRun, { preparedOn: '2026-12-04' });
  check((html.match(/DRAFT ESTIMATE, NOT A 409A VALUATION/g) || []).length >= 3 && /class="vr-bar"/.test(html) && /position: fixed; top: 0/.test(html), 'the draft banner is a fixed header (repeats on every printed page) and appears in the footer and title');
  for (const s of ['Methodology', 'Inputs', 'Breakpoints', 'OPM allocation', 'PWERM', 'Marketability discount', 'Cross-checks', 'Sensitivity', 'Limitations']) check(html.includes(s), `report has a ${s} section`);
  check(html.includes('Treas. Reg. §1.409A-1(b)(5)(iv)(B)(2)') && html.includes('independent appraisal') && html.includes('This draft is not one of those valuations'), 'limitations explain the three presumptions neutrally and say this draft is not one of them');
  check(!/is a 409A|safe[- ]harbor (valuation|protection) (applies|is met)|qualifies for/i.test(html), 'the report never claims safe-harbor status');
  check(html.includes('Finnerty') && html.includes('Chaffe') && html.includes('Series Seed Preferred') && html.includes('Volatility'), 'report shows both discount models, the classes and the grid');
  const esc = valuationReportHtml(sample, { ...sampleRun, label: '<script>alert(1)</script>' }); check(!esc.includes('<script>alert(1)'), 'report text is escaped');
  const early = mk({ common: 10e6 }); const einp = { ...V.defaultInputs(early.d, early.st, '2026-12-03'), earlyStage: { netAssets: 250000 } };
  const eh = valuationReportHtml(early.d, V.makeRun(einp, V.runValuation(early.d, early.st, einp), { id: 'e', createdAt: 'now', by: 'me' }));
  check(eh.includes('Early-stage path') && eh.includes('What is needed to do more') && eh.includes('DRAFT ESTIMATE'), 'the early-stage report carries the path and its needs');
}

// ================= asset approach (net asset value) =================
{
  const run = (m, extra = {}) => { const inp = { ...V.defaultInputs(m.d, m.st, '2026-12-03'), method: 'asset-approach', dlom: { method: 'manual', manualPct: 0.2 }, ...extra }; return V.runValuation(m.d, m.st, inp); };
  const c = mk({ common: 10e6 });
  const r = run(c, { assetApproach: { totalAssets: 500000, totalLiabilities: 100000 } });
  check(r.equityValue === 400000 && r.marketablePerShare === 0.04 && r.finalPerShare === 0.032 && r.assetApproach.allocation === 'common-only' && r.methodName === V.METHODS['asset-approach'], 'NAV: (500,000 - 100,000) / 10,000,000 common shares = $0.04, less a 20% discount = $0.032');
  const co = mk({ common: 10e6, options: [{ shares: 1e6, strike: 0.1 }] });
  const ro = run(co, { assetApproach: { totalAssets: 500000, totalLiabilities: 100000 } });
  check(ro.assetApproach.fullyDilutedCommon === 11e6 && ro.marketablePerShare === 0.0364, 'NAV: common-only divides by common shares fully diluted (common plus options outstanding)');
  const pf = mk({ common: 8e6, preferred: [{ price: 1, shares: 2e6 }] });
  const rp = run(pf, { assetApproach: { totalAssets: 1000000, totalLiabilities: 0 } });
  const a = rp.opm.allocation;
  near(a.common.value + a.classes.reduce((x, k) => x + k.value, 0) + a.tranches.reduce((x, t) => x + t.value, 0), 1000000, 1, 'NAV with preferred stock: the existing allocation splits the net asset value across the securities');
  check(rp.assetApproach.allocation === 'opm' && rp.marketablePerShare === a.common.perShare, '... and the common per-share value comes from that allocation');
  throwsCode(() => run(c, { assetApproach: { totalAssets: 100, totalLiabilities: 500 } }), 'nav_equity', 'NAV: liabilities above assets are refused');
  throwsCode(() => run(c, { assetApproach: { totalAssets: null, totalLiabilities: 0 } }), 'nav_assets', 'NAV: total assets are required');
  throwsCode(() => run(c, { assetApproach: { totalAssets: 10, totalLiabilities: -1 } }), 'nav_liabilities', 'NAV: liabilities cannot be negative');
  check(V.availableMethods(c.d, c.st, '2026-12-03').some(m => m.id === 'asset-approach' && m.ok), 'the asset approach is offered as a method');

  // asset schedule
  const sched = [
    { type: 'other-asset', description: 'Cash', amount: 300000 },
    { type: 'provisional-patent', description: 'Core method', amount: 20000, filedDate: '2026-06-01' },
    { type: 'cloud-credits', description: 'Credits', amount: 100000 },
    { type: 'free-software', description: 'Startup program', amount: 50000 },
    { type: 'liability', description: 'Payables', amount: 50000 }];
  const rs = run(c, { assetApproach: { totalAssets: 1, totalLiabilities: 1, schedule: sched } });
  const by = (k) => rs.assetApproach.schedule.find(l => l.type === k);
  check(rs.assetApproach.totalAssets === 320000 && rs.assetApproach.totalLiabilities === 50000 && rs.equityValue === 270000, 'schedule: totals feed the net asset value (the totals typed in are replaced)');
  check(!by('cloud-credits').included && !by('free-software').included && by('provisional-patent').included && by('other-asset').included && by('liability').included, 'schedule: cloud credits and free subscriptions are excluded by default; patent, other assets and liabilities are included');
  check(/cannot be sold and lapse if unused/.test(by('cloud-credits').note) && /not an owned asset/.test(by('free-software').note) && by('provisional-patent').lapseDate === '2027-06-01', 'schedule: notes explain the treatment and the 12-month lapse date is shown');
  const lapsed = run(c, { assetApproach: { schedule: [sched[0], { type: 'provisional-patent', description: 'Old', amount: 20000, filedDate: '2025-06-01' }] } });
  const lp = lapsed.assetApproach.schedule[1];
  check(lp.lapsed && !lp.included && lp.lapseDate === '2026-06-01' && lapsed.equityValue === 300000 && lapsed.warnings.some(w => /lapsed on 2026-06-01/.test(w)), 'schedule: a lapsed provisional patent with no nonprovisional is excluded by default, with a warning');
  const np = run(c, { assetApproach: { schedule: [sched[0], { type: 'provisional-patent', description: 'Old', amount: 20000, filedDate: '2025-06-01', nonprovisionalFiled: true }] } });
  check(np.assetApproach.schedule[1].included && np.equityValue === 320000, 'schedule: a nonprovisional filing keeps the patent included');
  const ov = run(c, { assetApproach: { schedule: [sched[0], { ...sched[2], include: true }, { type: 'provisional-patent', description: 'Old', amount: 20000, filedDate: '2025-06-01', include: true }] } });
  check(ov.assetApproach.schedule[1].included && ov.assetApproach.schedule[1].overridden && ov.assetApproach.schedule[2].included && ov.assetApproach.schedule[2].overridden && ov.equityValue === 420000, 'schedule: an override of the default is honored and flagged');
  throwsCode(() => V.resolveAssetSchedule([{ type: 'provisional-patent', amount: 5 }], '2026-12-03'), 'nav_line_filed', 'schedule: a provisional patent needs a filing date');
  throwsCode(() => V.resolveAssetSchedule([{ type: 'bogus', amount: 5 }], '2026-12-03'), 'nav_line_type', 'schedule: the type must be one of the known types');
  const navRun = V.makeRun(V.resolveInputs(c.d, c.st, { asOf: '2026-12-03', method: 'asset-approach', assetApproach: { schedule: sched } }), rs, { id: 'n', createdAt: 'now', by: 'me' });
  const htmlNav = valuationReportHtml(c.d, navRun);
  check(htmlNav.includes('Asset approach: net asset value') && htmlNav.includes('Asset schedule') && htmlNav.includes('cannot be sold and lapse if unused') && htmlNav.includes('for the appraiser and the company') && htmlNav.includes('DRAFT ESTIMATE, NOT A 409A VALUATION'), 'report: NAV methodology, every schedule line with treatment and note, and the draft disclaimer');
  c.d.valuationSettings = { package: { forecastConfirmed: true } };
  const pk = V.appraiserPackage(c.d, c.st, navRun, { generatedOn: '2026-12-04' });
  check(/Cloud credits/.test(pk['draft_asset_schedule.csv']) && /excluded/.test(pk['draft_asset_schedule.csv']) && JSON.parse(pk['package.json']).assetSchedule.lines.length === 5, 'package: lists every schedule line with its treatment');
}

// ================= recorded material events =================
{
  const m = mk({ options: [{ shares: 100, strike: 0.5 }], fmvs: [{ id: 'b1', date: '2026-06-01', value: 0.4, type: 'board', source: 'Board determination' }] });
  const d = m.d;
  check(Array.isArray(normalizeData({ company: {}, classes: [], ledger: [] }).valuationEvents) && normalizeData({ valuationEvents: [{ id: 'x' }] }).valuationEvents.length === 1, 'normalizeData defaults valuationEvents to an empty list and keeps existing ones');
  const al = (date) => V.valuationAlerts(d, deriveState(d, date), { asOf: date });
  check(!al('2026-09-01').some(a => a.kind === 'material-event'), 'no event, no event alert');
  for (const [type, label] of Object.entries(V.EVENT_TYPES)) {
    d.valuationEvents = [];
    V.recordValuationEvent(d, { type, date: '2026-07-15', note: 'Details here', id: 'e_' + type });
    const hit = al('2026-09-01').find(a => a.kind === 'material-event');
    check(hit && hit.level === 'warning' && hit.text.includes(label) && hit.text.includes('Details here') && hit.date === '2026-07-15', `an event of type "${label}" after the value in effect raises the material event alert, naming it`);
  }
  d.valuationEvents = []; V.recordValuationEvent(d, { type: 'secondary-sale', date: '2026-05-01', note: 'Before the value', id: 'e_old' });
  check(!al('2026-09-01').some(a => a.kind === 'material-event'), 'an event dated before the value in effect does not raise it');
  V.recordValuationEvent(d, { type: 'acquisition-offer', date: '2026-10-01', note: 'Future one', id: 'e_fut' });
  check(!al('2026-09-01').some(a => a.kind === 'material-event') && al('2026-10-02').some(a => a.kind === 'material-event'), '... and one dated after the as-of date is not raised yet');
  throwsCode(() => V.recordValuationEvent(d, { type: 'nope', date: '2026-07-15', note: 'x y z', id: 'q' }), 'event_type', 'an event needs a known type');
  throwsCode(() => V.recordValuationEvent(d, { type: 'secondary-sale', date: '15/07/2026', note: 'x y z', id: 'q' }), 'event_date', 'an event needs a real date');
  throwsCode(() => V.recordValuationEvent(d, { type: 'secondary-sale', date: '2026-07-15', note: ' ', id: 'q' }), 'event_note', 'an event needs a short note');
  V.removeValuationEvent(d, 'e_fut'); check(!d.valuationEvents.some(e => e.id === 'e_fut'), 'an event can be removed');
}

// ================= approaching an IPO or sale: refresh interval =================
{
  const mkd = (fmv) => mk({ options: [{ shares: 100, strike: 0.5 }], fmvs: [fmv] }).d;
  const board = { id: 'b1', date: '2026-06-01', value: 0.4, type: 'board', source: 'Board determination' };
  const d = mkd(board);
  check(fmvAt(d, '2026-12-01').valid && fmvAt(d, '2026-12-01').expires === '2027-06-01' && V.valuationRefreshMonths(d) === 12, 'default: a board value is current for 12 months');
  V.setIpoSetting(d, { approaching: true, months: 12 }); check(fmvAt(d, '2026-12-01').expires === '2027-06-01', 'approaching with the default interval keeps 12 months');
  V.setIpoSetting(d, { approaching: true, months: 3 });
  check(fmvAt(d, '2026-09-01').valid && fmvAt(d, '2026-09-01').expires === '2026-09-01' && !fmvAt(d, '2026-09-02').valid, 'approaching a sale with a 3-month interval: a board value expires after 3 months');
  const kinds = (date) => V.valuationAlerts(d, deriveState(d, date), { asOf: date }).map(a => a.kind);
  check(kinds('2026-09-10').includes('fmv-expired') && !kinds('2026-08-01').includes('fmv-expired') && !kinds('2026-06-20').some(k => k.startsWith('fmv-')), 'the expiry alert uses the chosen interval');
  V.setIpoSetting(d, { approaching: true, months: 1 }); check(fmvAt(d, '2026-07-01').valid && !fmvAt(d, '2026-07-02').valid, '1-month interval');
  V.setIpoSetting(d, { approaching: true, months: 6 }); check(fmvAt(d, '2026-12-01').valid && !fmvAt(d, '2026-12-02').valid, '6-month interval');
  V.setIpoSetting(d, { approaching: false, months: 3 }); check(V.valuationRefreshMonths(d) === 12 && fmvAt(d, '2026-12-02').valid, 'switched off: back to 12 months');
  throwsCode(() => V.setIpoSetting(d, { approaching: true, months: 5 }), 'interval', 'only 12, 6, 3 or 1 month intervals are allowed');
  const ind = mkd({ id: 'i1', date: '2026-01-05', value: 0.4, type: 'independent', reportDate: '2026-01-10', appraiser: 'A', source: 's' });
  V.setIpoSetting(ind, { approaching: true, months: 3 });
  const ik = (date) => V.valuationAlerts(ind, deriveState(ind, date), { asOf: date });
  check(fmvAt(ind, '2026-12-01').valid && fmvAt(ind, '2026-12-01').expires === '2027-01-10', 'an independent appraisal keeps its 12-month current period');
  const rec = ik('2026-06-01').find(a => a.kind === 'fmv-refresh-recommended');
  check(rec && rec.level === 'warning' && /3 months/.test(rec.text) && rec.date === '2026-04-10' && !ik('2026-06-01').some(a => a.kind === 'fmv-expired'), '... but an alert recommends a refresh at the shorter interval');
  check(!ik('2026-03-01').some(a => a.kind === 'fmv-refresh-recommended'), 'no refresh alert before the shorter interval has passed');
  V.setIpoSetting(ind, { approaching: false, months: 12 }); check(!ik('2026-06-01').some(a => a.kind === 'fmv-refresh-recommended'), 'no refresh alert when not approaching an IPO or sale');
  V.setIpoSetting(d, { approaching: true, months: 3 });
  check(/current for 3 months/.test(V.fmvDetail(board, d)) && /current for 12 months, until 2027-06-01/.test(V.fmvDetail(board)), 'the detail text states the interval');
}

// ================= forecast confirmation and package questions =================
{
  const m = mk({ options: [{ shares: 100, strike: 0.5 }], fmvs: [{ id: 'b1', date: '2026-06-01', value: 0.4, type: 'board', source: 'Board determination' }] });
  const d = m.d, st = m.st;
  V.recordValuationEvent(d, { type: 'acquisition-offer', date: '2026-08-01', note: 'Unsolicited offer', id: 'ev1' });
  V.recordValuationEvent(d, { type: 'secondary-sale', date: '2026-03-01', note: 'Older than the value', id: 'ev0' });
  throwsCode(() => V.appraiserPackage(d, st, sampleRun, {}), 'forecast_confirmation', 'the forecast confirmation must be answered before a package is made');
  throwsCode(() => V.appraiserPackage(d, st, sampleRun, { info: { forecastConfirmed: null } }), 'forecast_confirmation', '... an empty answer does not count');
  const yes = V.appraiserPackage(d, st, sampleRun, { info: { forecastConfirmed: true, optionsNext12Months: 250000, comparables: 'AAA, BBB\nCCC', saleOrIpoTiming: '2028 to 2029' } });
  const jy = JSON.parse(yes['package.json']).dataPackageQuestions;
  check(jy.forecastConfirmedByBoard === true && jy.forecastWarning === null && /^Confirmed/.test(jy.forecastConfirmation) && jy.forecastStatement === 'The forecast in this package is the one the board uses to run the business', 'package: forecast confirmed is stated, with no warning');
  check(jy.optionsExpectedNext12Months === 250000 && jy.comparablePublicCompanies.join('|') === 'AAA|BBB|CCC' && jy.comparablesCount === 3 && /Five or more/.test(jy.comparablesNote) && jy.expectedSaleOrIpoTiming === '2028 to 2029', 'package: optional fields (options next 12 months, comparables with the 5+ note, timing)');
  check(jy.significantEventsSinceLastValuation.includes('Unsolicited offer') && !jy.significantEventsSinceLastValuation.includes('Older than the value'), 'package: significant events are filled in from the recorded events since the last value');
  check(/Forecast confirmation: Confirmed/.test(yes['README.txt']) && !/WARNING/.test(yes['README.txt']) && yes['data_package_questions.csv'].includes('"Yes"'), 'README and the questions file state the confirmation');
  const edited = JSON.parse(V.appraiserPackage(d, st, sampleRun, { info: { forecastConfirmed: true, significantEvents: 'Our own wording' } })['package.json']).dataPackageQuestions;
  check(edited.significantEventsSinceLastValuation === 'Our own wording', 'package: the events text can be edited');
  const no = V.appraiserPackage(d, st, sampleRun, { info: { forecastConfirmed: false } });
  const jn = JSON.parse(no['package.json']).dataPackageQuestions;
  check(jn.forecastConfirmedByBoard === false && /^Not confirmed/.test(jn.forecastConfirmation) && /undermine the valuation/.test(jn.forecastWarning) && /WARNING: /.test(no['README.txt']), 'package: not confirmed shows the warning');
  throwsCode(() => V.appraiserPackage(d, st, sampleRun, { info: { forecastConfirmed: true, optionsNext12Months: -5 } }), 'options_next_12', 'options expected cannot be negative');
  d.valuationSettings = { package: { forecastConfirmed: false } };
  const rn = valuationReportHtml(d, sampleRun, { preparedOn: '2026-12-04' });
  check(rn.includes('not confirmed (no)') && rn.includes('undermine the valuation'), 'draft report: states the confirmation and the warning when not confirmed');
  d.valuationSettings = { package: { forecastConfirmed: true } };
  check(valuationReportHtml(d, sampleRun).includes('confirmed (yes)') && !valuationReportHtml(d, sampleRun).includes('undermine the valuation'), 'draft report: confirmed, no warning');
  delete d.valuationSettings; check(valuationReportHtml(d, sampleRun).includes('not yet answered'), 'draft report: unanswered is said plainly');
}

console.log(`\nvaluation: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
