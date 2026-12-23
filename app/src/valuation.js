// Valuation workbench: pure functions (no DOM, no Date objects) that prepare common-stock value ESTIMATES and an
// appraiser data package. Nothing here is a 409A valuation and nothing here makes a safe-harbor claim: the output is a
// draft for planning and for handing to an independent appraiser. See VALUATION.md for the methods and assumptions.
//
// Units and rules
//   * Dates are plain 'YYYY-MM-DD' strings. Day arithmetic uses a civil-calendar day count (no Date objects), so
//     results never change with the machine's time zone. Year fractions are actual days / 365.
//   * Money is in US dollars, per-share values in dollars per share. Rates, volatilities and probabilities are
//     fractions (0.60 = 60%). Discounting is annual compounding: PV = X / (1 + rate)^years.
//   * Rounding happens once, when results are finalised: dollars to cents, per-share values to 4 decimals, rates and
//     fractions to 6 decimals, years to 4 decimals; halves round away from zero (with a 1e-9 guard against binary
//     representation error). Intermediate maths is never rounded.
import { splitFactor, classesAt } from './equityEvents.js';
import { blackScholesCall, normCdf, waterfall, fmvAt, fmvExpiry, valuationRefreshMonths, REFRESH_INTERVALS, addMonths, conversionOf } from './model.js';
import { effectiveLedger } from './corrections.js';
export { REFRESH_INTERVALS, valuationRefreshMonths };

export const DRAFT_BANNER = 'DRAFT ESTIMATE, NOT A 409A VALUATION';
export const ENGINE_VERSION = 1;
export class ValuationError extends Error { constructor(message, code = 'invalid') { super(message); this.name = 'ValuationError'; this.code = code; } }

// ---------------------------------------------------------------------------------------------- dates (pure)
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const fl = Math.floor;
function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = fl(y / 400), yoe = y - era * 400;
  const doy = fl((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + fl(yoe / 4) - fl(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function civilFromDays(z) {
  z += 719468;
  const era = fl(z / 146097), doe = z - era * 146097;
  const yoe = fl((doe - fl(doe / 1460) + fl(doe / 36524) - fl(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + fl(yoe / 4) - fl(yoe / 100));
  const mp = fl((5 * doy + 2) / 153);
  const d = doy - fl((153 * mp + 2) / 5) + 1, m = mp + (mp < 10 ? 3 : -9);
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}
const pad = (n, w = 2) => String(n).padStart(w, '0');
const fmtYmd = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
export function parseYmd(s) {
  const m = YMD.exec(String(s ?? ''));
  if (!m) throw new ValuationError(`"${s}" is not a date in YYYY-MM-DD form.`, 'date');
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const back = civilFromDays(daysFromCivil(y, mo, d));
  if (back[0] !== y || back[1] !== mo || back[2] !== d) throw new ValuationError(`"${s}" is not a real calendar date.`, 'date');
  return [y, mo, d];
}
export const isYmd = (s) => { try { parseYmd(s); return true; } catch { return false; } };
export const dayNumber = (s) => daysFromCivil(...parseYmd(s));
export const daysBetween = (a, b) => dayNumber(b) - dayNumber(a);
export const yearFraction = (a, b) => daysBetween(a, b) / 365;
export function addDaysYmd(s, n) { const [y, m, d] = civilFromDays(dayNumber(s) + n); return fmtYmd(y, m, d); }
export function addMonthsYmd(s, n) {
  const [y, m, d] = parseYmd(s);
  const t = y * 12 + (m - 1) + n, ny = fl(t / 12), nm = t - ny * 12 + 1;
  const last = civilFromDays(daysFromCivil(nm === 12 ? ny + 1 : ny, nm === 12 ? 1 : nm + 1, 1) - 1)[2];
  return fmtYmd(ny, nm, Math.min(d, last));
}

// ---------------------------------------------------------------------------------------------- rounding and maths
export function roundTo(x, dp) {
  if (!Number.isFinite(x)) return x;
  const f = 10 ** dp, s = x < 0 ? -1 : 1;
  return s * Math.round(Math.abs(x) * f + 1e-9) / f || 0;
}
export const roundUsd = (x) => roundTo(x, 2);
export const roundPs = (x) => roundTo(x, 4);
export const roundFrac = (x) => roundTo(x, 6);
export const roundYears = (x) => roundTo(x, 4);

// Black-Scholes European put (continuous dividend yield q, default none).
export function blackScholesPut(S, K, T, r, sigma, q = 0) {
  if (T <= 0 || sigma <= 0) return Math.max(0, K * Math.exp(-r * T) - S * Math.exp(-q * T));
  const sq = sigma * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r - q + sigma * sigma / 2) * T) / sq, d2 = d1 - sq;
  return K * Math.exp(-r * T) * normCdf(-d2) - S * Math.exp(-q * T) * normCdf(-d1);
}
export { blackScholesCall, normCdf };

const need = (cond, msg, code) => { if (!cond) throw new ValuationError(msg, code); };
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

// ---------------------------------------------------------------------------------------------- capital structure
// What the option-pricing model needs from the cap table at a date, in one plain object (JSON-safe except Infinity,
// which snapshot() converts to null).
//   commonShares   outstanding common stock
//   classes[]      preferred classes and (optionally) SAFEs and notes: owed (preference), asConv (as-converted shares),
//                  mode 'non-participating' | 'participating' | 'participating-capped', capTotal, seniority
//   tranches[]     options and warrants outstanding, grouped by strike: { strike, n, labels }
const NOTE_SENIORITY = 1e9;
export function buildStructure(data, state, { safes = 'include' } = {}) {
  const warnings = [];
  const byClass = {};
  for (const c of state.certs) byClass[c.classId] = (byClass[c.classId] || 0) + c.shares;
  const commonShares = classesAt(data, state).filter(c => c.kind === 'common').reduce((a, c) => a + (byClass[c.id] || 0), 0);
  const grants = state.grants.filter(g => g.outstanding > 0);
  const classes = [];
  for (const p of classesAt(data, state).filter(c => c.kind === 'preferred')) {
    const n = byClass[p.id] || 0; if (!(n > 0)) continue;
    const ratio = p.conversionRatio || 1;
    const owed = n * (p.issuePrice || 0) * (p.liqPref || 1); // same rule as the exit payout: a missing multiple means 1x
    const participating = !!p.participating, capped = participating && p.participationCap > 0;
    classes.push({ id: p.id, name: p.name, kind: 'preferred', shares: n, issuePrice: p.issuePrice || 0, owed, asConv: n * ratio, seniority: p.seniority || 0,
      mode: !participating ? 'non-participating' : capped ? 'participating-capped' : 'participating',
      capTotal: capped ? Math.max(owed, n * (p.issuePrice || 0) * p.participationCap) : Infinity });
  }
  const live = state.safes.filter(s => s.status === 'outstanding');
  if (live.length && safes === 'include') {
    const asConvAll = classesAt(data, state).reduce((a, c) => a + (byClass[c.id] || 0) * (c.kind === 'preferred' ? (c.conversionRatio || 1) : 1), 0);
    const base = asConvAll + grants.reduce((a, g) => a + g.outstanding, 0);
    const amounts = live.map(s => noteAmount(s, state.asOf));
    const fraction = live.reduce((a, s, i) => a + (s.cap ? amounts[i] / s.cap : 0), 0);
    const L = fraction < 1 ? base / (1 - fraction) : Infinity;
    const junior = classes.filter(c => c.kind === 'preferred').length ? Math.min(...classes.filter(c => c.kind === 'preferred').map(c => c.seniority)) : 0;
    live.forEach((s, i) => classes.push({ id: 'safe:' + s.id, name: s.label || (s.kind === 'note' ? 'Note' : 'SAFE'), kind: 'safe', shares: 0, issuePrice: 0, owed: amounts[i],
      asConv: s.cap && isFinite(L) ? amounts[i] * L / s.cap : 0, seniority: s.kind === 'note' ? NOTE_SENIORITY : junior, mode: 'non-participating', capTotal: Infinity }));
    warnings.push(`${live.length} outstanding SAFE${live.length === 1 ? '' : 's'} or note${live.length === 1 ? '' : 's'} treated as a non-participating claim for the purchase amount that converts at its cap when that pays more.`);
  } else if (live.length) warnings.push(`${live.length} outstanding SAFE${live.length === 1 ? '' : 's'} or note${live.length === 1 ? '' : 's'} left out of the allocation (excluded by your choice).`);
  const tr = {};
  for (const g of grants) { const k = (+g.strike || 0).toFixed(6); (tr[k] || (tr[k] = { strike: +k, n: 0, labels: [] })); tr[k].n += g.outstanding; tr[k].labels.push(g.label); }
  const tranches = Object.values(tr).sort((a, b) => a.strike - b.strike);
  if (!(commonShares > 0)) warnings.push('No common stock is outstanding at this date.');
  return { commonShares, classes, tranches, optionShares: tranches.reduce((a, t) => a + t.n, 0), warnings };
}
function noteAmount(s, onDate) {
  if (s.kind !== 'note' || !s.rate) return s.amount;
  return s.amount * (1 + s.rate * Math.max(0, daysBetween(s.date, onDate)) / 365);
}
const inf2null = (x) => (x === Infinity ? null : x);
export function snapshot(S) {
  return { commonShares: S.commonShares, optionShares: S.optionShares,
    classes: S.classes.map(c => ({ id: c.id, name: c.name, kind: c.kind, shares: c.shares, issuePrice: c.issuePrice, owed: roundUsd(c.owed), asConv: c.asConv, seniority: c.seniority >= NOTE_SENIORITY ? 'note' : c.seniority, mode: c.mode, capTotal: inf2null(c.capTotal) === null ? null : roundUsd(c.capTotal) })),
    tranches: S.tranches.map(t => ({ strike: t.strike, n: t.n, labels: t.labels })) };
}

// Latest priced preferred round on or before asOf: { date, classId, className, price, shares }, or null.
export function latestPricedRound(data, asOf) {
  const pref = new Map(data.classes.filter(c => c.kind === 'preferred').map(c => [c.id, c]));
  let best = null;
  for (const t of effectiveLedger(data)) {
    if (t.type !== 'issue' || !pref.has(t.classId) || t.source === 'SAFE conversion' || t.date > asOf) continue;
    if (!best || t.date >= best.date) best = t;
  }
  if (!best) return null;
  const cls = pref.get(best.classId);
  const price = (+best.price > 0 ? +best.price : +cls.issuePrice || 0) / splitFactor(data, best.date, asOf, best.classId);
  return { date: best.date, classId: cls.id, className: cls.name, price };
}
export const hasPricedRound = (data, asOf) => !!latestPricedRound(data, asOf);

// ---------------------------------------------------------------------------------------------- payoff and breakpoints
// Value of one preferred class (or SAFE) at common value per share p, once every preference is covered.
function payClass(c, p) {
  const conv = c.asConv * p;
  if (c.mode === 'non-participating') return Math.max(c.owed, conv);
  if (c.mode === 'participating') return c.owed + conv;
  return Math.max(Math.min(c.owed + conv, c.capTotal), conv);
}
function payoffAt(S, p) {
  const classes = S.classes.map(c => payClass(c, p));
  const tranches = S.tranches.map(t => t.n * Math.max(0, p - t.strike));
  const common = S.commonShares * p;
  return { common, classes, tranches, V: common + classes.reduce((a, b) => a + b, 0) + tranches.reduce((a, b) => a + b, 0) };
}
// The breakpoints. V(p), the equity value at which common is worth p per share, is increasing and piecewise linear in
// p, and the securities' payoffs are piecewise linear in V. Below the total liquidation preference the preferences are
// paid by seniority; above it the value of each security changes only at: an option or warrant strike, a preferred class
// converting (p = preference per as-converted share), or a participation cap being reached (and later converted past).
// Each segment [lo, hi) records the share of every extra dollar each security takes (its slope). Exercise cash is built in:
// V is equity value net of what option holders pay in, so a tranche joins at its strike with no jump.
export function breakpointSegments(S) {
  const segs = [];
  const zerosC = () => S.classes.map(() => 0), zerosT = () => S.tranches.map(() => 0);
  const owing = S.classes.filter(c => c.owed > 0);
  let cum = 0;
  for (const g of [...new Set(owing.map(c => c.seniority))].sort((a, b) => b - a)) {
    const members = owing.filter(c => c.seniority === g), tot = members.reduce((a, c) => a + c.owed, 0);
    segs.push({ lo: cum, hi: cum + tot, trigger: `${members.map(c => c.name).join(' and ')} liquidation preference${members.length > 1 ? ' (equal rank)' : ''}`, common: 0, classes: S.classes.map(c => (members.includes(c) ? c.owed / tot : 0)), tranches: zerosT() });
    cum += tot;
  }
  const ev = [];
  const add = (p, label) => { if (p > 0 && Number.isFinite(p)) ev.push({ p, label }); };
  for (const t of S.tranches) add(t.strike, `Options and warrants with a $${t.strike.toFixed(4)} exercise price are exercised`);
  for (const c of S.classes) {
    if (c.asConv <= 0) continue;
    if (c.mode === 'non-participating') add(c.owed / c.asConv, `${c.name} converts to common`);
    else if (c.mode === 'participating-capped') { add((c.capTotal - c.owed) / c.asConv, `${c.name} reaches its participation cap`); add(c.capTotal / c.asConv, `${c.name} converts to common`); }
  }
  ev.sort((a, b) => a.p - b.p);
  const pts = [{ p: 0, label: segs.length ? 'All preferences paid: common and participating preferred share' : 'Common stock' }];
  for (const e of ev) { const last = pts[pts.length - 1]; if (Math.abs(e.p - last.p) <= 1e-12 * Math.max(1, e.p)) last.label += '; ' + e.label; else pts.push({ ...e }); }
  for (let k = 0; k < pts.length; k++) {
    const last = k === pts.length - 1;
    const a = payoffAt(S, pts[k].p), b = payoffAt(S, last ? pts[k].p * 2 + 1 : pts[k + 1].p);
    const dV = b.V - a.V;
    if (!(dV > 1e-9)) { if (last) throw new ValuationError('No security shares in value above the preferences, so the option-pricing allocation is undefined.', 'structure'); continue; }
    segs.push({ lo: a.V, hi: last ? Infinity : b.V, trigger: pts[k].label, p: pts[k].p, common: (b.common - a.common) / dV, classes: b.classes.map((x, i) => (x - a.classes[i]) / dV), tranches: b.tranches.map((x, i) => (x - a.tranches[i]) / dV) });
  }
  return segs;
}

// ---------------------------------------------------------------------------------------------- OPM
export function checkMarketInputs({ term, volatility, riskFree }) {
  need(isNum(term) && term > 0 && term <= 30, 'Term (years to exit) must be more than 0 and at most 30.', 'term');
  need(isNum(volatility) && volatility > 0 && volatility <= 3, 'Volatility must be more than 0% and at most 300%.', 'volatility');
  need(isNum(riskFree) && riskFree >= -0.05 && riskFree <= 0.25, 'Risk-free rate must be between -5% and 25%.', 'riskFree');
}
// Allocate a total equity value across the securities: each segment is a call spread, so
//   value of security i = sum over segments of slope_i * ( Call(E, lo) - Call(E, hi) )
// where Call(E, K) is the Black-Scholes call on the equity (price E, strike K, term T, risk-free r, volatility sigma).
export function opmAllocate(S, equityValue, { term, volatility, riskFree }, segs = breakpointSegments(S)) {
  checkMarketInputs({ term, volatility, riskFree });
  need(isNum(equityValue) && equityValue > 0, 'Total equity value must be more than zero.', 'equity');
  const E = equityValue;
  const call = (K) => (K <= 0 ? E : K === Infinity ? 0 : blackScholesCall(E, K, term, riskFree, volatility));
  let common = 0; const classes = S.classes.map(() => 0), tranches = S.tranches.map(() => 0);
  const rows = segs.map(sg => {
    const w = Math.max(0, call(sg.lo) - call(sg.hi));
    common += sg.common * w; sg.classes.forEach((s, i) => { classes[i] += s * w; }); sg.tranches.forEach((s, i) => { tranches[i] += s * w; });
    return { ...sg, weight: w };
  });
  return { equityValue: E, segments: rows, common: { value: common, perShare: S.commonShares > 0 ? common / S.commonShares : 0 },
    classes: S.classes.map((c, i) => ({ id: c.id, name: c.name, kind: c.kind, shares: c.shares, value: classes[i], perShare: c.shares > 0 ? classes[i] / c.shares : null })),
    tranches: S.tranches.map((t, i) => ({ strike: t.strike, n: t.n, value: tranches[i], perOption: t.n > 0 ? tranches[i] / t.n : 0 })) };
}
// Solve for the total equity value at which the chosen preferred class is worth exactly `price` per share, by bisection on
// equity value: the class's per-share value rises with equity value, from 0 to infinity, so exactly one root exists.
// Stops when |value per share - price| <= tolerance * price (default 1e-9) or the bracket is narrower than 1e-13 relative.
export function opmBacksolve(S, { classId, price }, market, { tolerance = 1e-9, maxIter = 300 } = {}) {
  checkMarketInputs(market);
  const cls = S.classes.find(c => c.id === classId && c.kind === 'preferred');
  need(cls && cls.shares > 0, 'Choose a preferred class that has shares outstanding.', 'class');
  need(isNum(price) && price > 0, 'The round price per share must be more than zero.', 'price');
  const segs = breakpointSegments(S);
  const idx = S.classes.indexOf(cls);
  const f = (E) => opmAllocate(S, E, market, segs).classes[idx].perShare - price;
  let lo = 0, hi = Math.max(1, price * (S.commonShares + S.classes.reduce((a, c) => a + c.shares, 0)));
  let grow = 0;
  while (f(hi) < 0) { lo = hi; hi *= 2; need(++grow < 200, 'Could not bracket a solution for the equity value.', 'solve'); }
  let iterations = 0, mid = hi, resid = f(hi);
  for (; iterations < maxIter; iterations++) {
    mid = (lo + hi) / 2; resid = f(mid);
    if (Math.abs(resid) <= tolerance * price) { iterations++; break; }
    if (resid < 0) lo = mid; else hi = mid;
    if (hi - lo <= 1e-13 * hi) { iterations++; break; }
  }
  const alloc = opmAllocate(S, mid, market, segs);
  return { equityValue: mid, allocation: alloc, className: cls.name, classId, price, iterations, residualPerShare: resid, tolerance, converged: Math.abs(resid) <= tolerance * price * 10 };
}

// ---------------------------------------------------------------------------------------------- PWERM
export const SCENARIO_TYPES = { ipo: 'IPO (every preferred class converts)', ma: 'Sale of the company (exit payout by the charter)', dissolution: 'Dissolution (net proceeds paid by the charter)' };
// Common value per share if everything converts at an IPO: all preferred (and SAFEs with a cap) become common; claims that
// cannot convert (notes with no cap, uncapped SAFEs) are repaid first; options and warrants exercise when in the money.
export function ipoCommonPerShare(S, exitValue) {
  let R = exitValue, shares = S.commonShares;
  for (const c of S.classes) { if (c.asConv > 0) shares += c.asConv; else R -= c.owed; }
  if (!(R > 0) || !(shares > 0)) return 0;
  let cash = 0, extra = 0;
  for (let k = 0; ; k++) {
    const p = (R + cash) / (shares + extra);
    if (k === S.tranches.length || p <= S.tranches[k].strike) return p;
    cash += S.tranches[k].n * S.tranches[k].strike; extra += S.tranches[k].n;
  }
}
export function checkScenarios(scenarios) {
  const errors = [];
  if (!Array.isArray(scenarios) || !scenarios.length) return ['Add at least one scenario.'];
  let total = 0;
  scenarios.forEach((s, i) => {
    const n = `Scenario ${i + 1}${s && s.name ? ` (${s.name})` : ''}`;
    if (!s || !String(s.name || '').trim()) errors.push(`${n}: give it a name.`);
    if (!isNum(s?.probability) || s.probability < 0 || s.probability > 1) errors.push(`${n}: probability must be between 0% and 100%.`);
    if (!isNum(s?.years) || s.years < 0) errors.push(`${n}: years to the event must be zero or more.`);
    if (!isNum(s?.exitValue) || s.exitValue < 0) errors.push(`${n}: exit value must be zero or more.`);
    if (!SCENARIO_TYPES[s?.type]) errors.push(`${n}: choose a type (IPO, sale or dissolution).`);
    if (isNum(s?.probability)) total += s.probability;
  });
  if (!errors.length && Math.abs(total - 1) > 1e-6) errors.push(`Probabilities add up to ${roundTo(total * 100, 4)}%; they must add up to exactly 100%.`);
  return errors;
}
export function pwerm(data, state, S, { scenarios, discountRate }) {
  const errors = checkScenarios(scenarios);
  need(!errors.length, errors.join(' '), 'scenarios');
  need(isNum(discountRate) && discountRate > -0.5 && discountRate <= 2, 'The discount rate must be between -50% and 200%.', 'discountRate');
  const rows = scenarios.map(s => {
    const commonPer = s.type === 'ipo' ? ipoCommonPerShare(S, s.exitValue) : waterfall(data, state, s.exitValue).commonPer;
    const pv = commonPer / Math.pow(1 + discountRate, s.years);
    return { name: s.name, type: s.type, probability: s.probability, years: s.years, exitValue: s.exitValue, commonPer, pv, weighted: pv * s.probability };
  });
  return { discountRate, rows, marketable: rows.reduce((a, r) => a + r.weighted, 0) };
}
export function hybrid({ pwermValue, opmValue, weightPwerm }) {
  need(isNum(weightPwerm) && weightPwerm >= 0 && weightPwerm <= 1, 'The PWERM weight must be between 0% and 100%.', 'weights');
  return { weightPwerm, weightOpm: 1 - weightPwerm, pwermValue, opmValue, marketable: weightPwerm * pwermValue + (1 - weightPwerm) * opmValue };
}

// ---------------------------------------------------------------------------------------------- DLOM
// Finnerty (2012), average-strike put: DLOM = e^(-qT) * [ N(v*sqrt(T)/2) - N(-v*sqrt(T)/2) ],
//   v^2 T = sigma^2 T + ln[ 2 (e^(sigma^2 T) - sigma^2 T - 1) ] - 2 ln[ e^(sigma^2 T) - 1 ].
export function finnertyDlom({ volatility, term, dividendYield = 0 }) {
  need(isNum(volatility) && volatility > 0 && isNum(term) && term > 0, 'Volatility and term must be more than zero.', 'dlom');
  const x = volatility * volatility * term;
  const em1 = x < 1e-3 ? x + x * x / 2 + x ** 3 / 6 + x ** 4 / 24 : Math.expm1(x);          // e^x - 1
  const emx = x < 1e-3 ? x * x / 2 + x ** 3 / 6 + x ** 4 / 24 + x ** 5 / 120 : em1 - x;        // e^x - x - 1
  const vsT = Math.sqrt(x + Math.log(2 * emx) - 2 * Math.log(em1));
  return Math.exp(-dividendYield * term) * (normCdf(vsT / 2) - normCdf(-vsT / 2));
}
// Chaffe (1993) protective put: a European at-the-money put on the stock (strike = stock price), as a share of the stock price.
export function chaffeDlom({ volatility, term, riskFree, dividendYield = 0 }) {
  need(isNum(volatility) && volatility > 0 && isNum(term) && term > 0, 'Volatility and term must be more than zero.', 'dlom');
  return blackScholesPut(1, 1, term, riskFree, volatility, dividendYield);
}
export const DLOM_METHODS = { average: 'Average of Finnerty and Chaffe', finnerty: 'Finnerty (2012) average-strike put', chaffe: 'Chaffe (1993) protective put', manual: 'A percentage you enter' };
export function dlom({ method = 'average', manualPct = 0, volatility, term, riskFree, dividendYield = 0 }) {
  need(DLOM_METHODS[method], 'Choose a discount method.', 'dlom');
  if (method === 'manual') { need(isNum(manualPct) && manualPct >= 0 && manualPct < 1, 'The discount must be at least 0% and below 100%.', 'dlom'); return { method, finnerty: null, chaffe: null, average: null, selected: manualPct }; }
  const finnerty = finnertyDlom({ volatility, term, dividendYield }), chaffe = chaffeDlom({ volatility, term, riskFree, dividendYield });
  const average = (finnerty + chaffe) / 2;
  return { method, finnerty, chaffe, average, selected: method === 'finnerty' ? finnerty : method === 'chaffe' ? chaffe : average };
}

// ---------------------------------------------------------------------------------------------- cross-checks
export function multipleCheck({ metric = 'revenue', metricValue, multiple, netDebt = 0 }) {
  need(metric === 'revenue' || metric === 'ebitda', 'Choose revenue or EBITDA.', 'multiple');
  need(isNum(metricValue) && isNum(multiple) && multiple > 0 && isNum(netDebt), 'Enter the metric, a multiple above zero and net debt (negative if the company holds net cash).', 'multiple');
  const warnings = metric === 'ebitda' && metricValue <= 0 ? ['EBITDA is zero or negative, so an EBITDA multiple is not meaningful; use revenue or another method.'] : [];
  const enterpriseValue = metricValue * multiple;
  return { metric, metricValue, multiple, netDebt, enterpriseValue, equityValue: enterpriseValue - netDebt, warnings };
}
// Simple discounted cash flow: cash flows at the end of years 1..N, plus a terminal value at year N from either a growth
// rate (Gordon: CF_N (1+g) / (r - g)) or a multiple of a metric (default the final-year cash flow).
export function dcfCheck({ cashFlows, discountRate, terminal, netDebt = 0 }) {
  need(Array.isArray(cashFlows) && cashFlows.length >= 1 && cashFlows.every(isNum), 'Enter at least one yearly cash flow.', 'dcf');
  need(isNum(discountRate) && discountRate > 0 && discountRate <= 2, 'The discount rate must be between 0% and 200%.', 'dcf');
  need(isNum(netDebt), 'Net debt must be a number.', 'dcf');
  const N = cashFlows.length, last = cashFlows[N - 1];
  const pvFlows = cashFlows.map((cf, i) => cf / Math.pow(1 + discountRate, i + 1));
  let tv = 0;
  if (terminal && terminal.type === 'growth') {
    need(isNum(terminal.rate) && terminal.rate < discountRate && terminal.rate > -0.5, 'The terminal growth rate must be below the discount rate.', 'dcf');
    tv = last * (1 + terminal.rate) / (discountRate - terminal.rate);
  } else if (terminal && terminal.type === 'multiple') {
    need(isNum(terminal.multiple) && terminal.multiple > 0, 'Enter a terminal multiple above zero.', 'dcf');
    tv = (isNum(terminal.metric) ? terminal.metric : last) * terminal.multiple;
  } else throw new ValuationError('Choose a terminal growth rate or a terminal multiple.', 'dcf');
  const pvTerminal = tv / Math.pow(1 + discountRate, N);
  const pvSum = pvFlows.reduce((a, b) => a + b, 0), ev = pvSum + pvTerminal;
  return { discountRate, terminal, years: N, pvFlows, pvSum, terminalValue: tv, pvTerminal, enterpriseValue: ev, netDebt, equityValue: ev - netDebt, terminalShare: ev ? pvTerminal / ev : 0 };
}

// ---------------------------------------------------------------------------------------------- early stage (no priced round)
export const EARLY_STAGE_NEEDS = [
  'A priced preferred round (or another arm\'s-length sale of equity) to calibrate against; the option-pricing backsolve works from that price.',
  'The rights of any investors (liquidation preference, conversion, participation) so the value can be allocated across classes.',
  'Financial projections or current results (revenue, EBITDA, cash runway) if you want income or market cross-checks.',
  'Comparable public companies or transactions, chosen with the reasoning written down, for a market approach.',
  'An independent appraiser if the value will support option grants and you want the protections a qualified, documented valuation can give.',
];
export function earlyStage(data, state, { asOf, netAssets, capitalInvested, approach = 'net-assets' } = {}) {
  const outstanding = state.certs.reduce((a, c) => a + c.shares, 0);
  const common = state.certs.filter(c => classesAt(data, state).find(k => k.id === c.classId)?.kind === 'common').reduce((a, c) => a + c.shares, 0);
  const paidIn = state.certs.reduce((a, c) => a + c.shares * (c.price || 0), 0);
  const convertibles = state.safes.filter(s => s.status === 'outstanding').reduce((a, s) => a + s.amount, 0);
  const cost = isNum(capitalInvested) ? capitalInvested : paidIn + convertibles;
  const denom = outstanding;
  const per = (x) => (isNum(x) && denom > 0 ? x / denom : null);
  const priced = hasPricedRound(data, asOf);
  const chosen = approach === 'capital-invested' ? cost : netAssets;
  return {
    applicable: !priced, pricedRound: priced, approach,
    reasons: priced ? [] : ['This company has no priced preferred round on or before the as-of date, so there is no transaction price to back-solve from. The option-pricing backsolve needs a round price and the rights of the class that paid it.'],
    shares: outstanding, commonShares: common,
    approaches: [
      { id: 'net-assets', name: 'Asset approach: net assets', equityValue: isNum(netAssets) ? netAssets : null, perShare: per(netAssets), note: 'Total assets less liabilities at fair value, from your books. It ignores earning power, so it is usually a floor for a company with a product.' },
      { id: 'capital-invested', name: 'Cost approach: capital invested', equityValue: cost, perShare: per(cost), note: `Cash paid for shares ($${Math.round(paidIn).toLocaleString('en-US')}) plus outstanding SAFE and note amounts ($${Math.round(convertibles).toLocaleString('en-US')}), unless you override it. It measures what went in, not what the company is worth.` },
    ],
    equityValue: isNum(chosen) ? chosen : null, perShare: per(chosen),
    needed: EARLY_STAGE_NEEDS,
  };
}

// ---------------------------------------------------------------------------------------------- the run
export const METHODS = {
  'opm-backsolve': 'OPM backsolve from the latest priced round',
  'opm-forward': 'OPM with an equity value you enter',
  pwerm: 'Probability-weighted expected return (PWERM)',
  hybrid: 'Hybrid: PWERM and OPM weighted',
  'early-stage': 'Early stage, no priced round (asset or cost approach)',
  'asset-approach': 'Asset approach: net asset value (pre-revenue companies)',
};
export function availableMethods(data, state, asOf) {
  const round = latestPricedRound(data, asOf);
  return Object.entries(METHODS).map(([id, name]) => {
    let ok = true, why = '';
    if ((id === 'opm-backsolve' || id === 'hybrid') && !round) { ok = false; why = 'Needs a priced preferred round on or before the as-of date.'; }
    if (id === 'early-stage' && round) { ok = false; why = 'Only for companies with no priced round; this one has one, so use a market-based method.'; }
    return { id, name, ok, why };
  });
}
// Asset approach (net asset value): equity value = total assets - total liabilities, both at fair value from the books.
// Common-only company: the equity value is divided by common shares fully diluted (common outstanding plus options and
// warrants outstanding). With preferred stock or SAFEs the same allocation as the option-pricing method is used.
// Optional asset schedule: line items instead of one total. Each line has a type, a description, an amount and an include flag
// whose default depends on the type. These are draft treatments for the appraiser and the company's accountant to confirm.
export const ASSET_LINE_TYPES = {
  'provisional-patent': { label: 'Provisional patent application', side: 'asset', include: true, amountHelp: 'cost to file: drafting, filing fees and inventor time', note: 'Carried at the cost to file. A provisional application lapses 12 months after filing unless a nonprovisional application is filed.' },
  'cloud-credits': { label: 'Cloud credits', side: 'asset', include: false, amountHelp: 'face value of the credits', note: 'Credits lower future spending (runway); they cannot be sold and lapse if unused, so they are usually left out of asset value.' },
  'free-software': { label: 'Free software licenses or startup program subscriptions', side: 'asset', include: false, amountHelp: 'retail value of the subscriptions', note: 'Usually a service that lowers spending, not an owned asset.' },
  'other-asset': { label: 'Other asset (cash, receivables, equipment)', side: 'asset', include: true, amountHelp: 'fair value', note: 'Included at fair value.' },
  liability: { label: 'Liability', side: 'liability', include: true, amountHelp: 'amount owed', note: 'Included at the amount owed.' },
};
export const ASSET_SCHEDULE_NOTE = 'These treatments are drafts for the appraiser and the company\'s accountant to confirm.';
export function resolveAssetSchedule(lines, asOf) {
  const warnings = [];
  const rows = (lines || []).map((l, i) => {
    const t = ASSET_LINE_TYPES[l && l.type];
    need(t, `Asset line ${i + 1}: choose a type.`, 'nav_line_type');
    need(isNum(l.amount) && l.amount >= 0, `Asset line ${i + 1} (${t.label}): enter an amount of zero or more.`, 'nav_line_amount');
    let defaultIncluded = t.include, note = t.note, lapseDate = null, lapsed = false;
    if (l.type === 'provisional-patent') {
      need(isYmd(l.filedDate), `Asset line ${i + 1} (${t.label}): enter the filing date (YYYY-MM-DD).`, 'nav_line_filed');
      lapseDate = addMonthsYmd(l.filedDate, 12);
      lapsed = asOf > lapseDate && !l.nonprovisionalFiled;
      if (lapsed) { defaultIncluded = false; note = `Filed ${l.filedDate}; lapsed on ${lapseDate} with no nonprovisional application filed, so it is excluded by default.`; warnings.push(`The provisional patent application "${l.description || 'unnamed'}" lapsed on ${lapseDate} with no nonprovisional filed, so it is excluded from asset value unless you include it.`); }
      else note = `Filed ${l.filedDate}; ${l.nonprovisionalFiled ? 'a nonprovisional application has been filed' : `lapses on ${lapseDate} unless a nonprovisional application is filed`}. Carried at the cost to file.`;
    }
    const overridden = typeof l.include === 'boolean' && l.include !== defaultIncluded;
    const included = typeof l.include === 'boolean' ? l.include : defaultIncluded;
    return { type: l.type, typeLabel: t.label, side: t.side, description: String(l.description || '').trim(), amount: l.amount, included, defaultIncluded, overridden, note, lapseDate, lapsed, filedDate: l.filedDate || null, nonprovisionalFiled: !!l.nonprovisionalFiled };
  });
  const sum = (side) => rows.filter(r => r.side === side && r.included).reduce((a, r) => a + r.amount, 0);
  return { rows, totalAssets: sum('asset'), totalLiabilities: sum('liability'), warnings };
}
export function assetApproach(S, { totalAssets, totalLiabilities, schedule } = {}, asOf = '') {
  let sched = null;
  if (Array.isArray(schedule) && schedule.length) { sched = resolveAssetSchedule(schedule, asOf); totalAssets = sched.totalAssets; totalLiabilities = sched.totalLiabilities; }
  need(isNum(totalAssets) && totalAssets >= 0, 'Enter total assets (zero or more) to use the asset approach.', 'nav_assets');
  need(isNum(totalLiabilities) && totalLiabilities >= 0, 'Enter total liabilities (zero or more) to use the asset approach.', 'nav_liabilities');
  const equityValue = totalAssets - totalLiabilities;
  need(equityValue > 0, 'Total assets must be more than total liabilities: the asset approach needs a positive net asset value.', 'nav_equity');
  need(S.commonShares > 0, 'No common stock is outstanding, so there is nothing to divide the net asset value by.', 'nav_shares');
  const commonOnly = !S.classes.length;
  const fullyDilutedCommon = S.commonShares + S.optionShares;
  return { totalAssets, totalLiabilities, equityValue, schedule: sched ? sched.rows : null, scheduleWarnings: sched ? sched.warnings : [], allocation: commonOnly ? 'common-only' : 'opm', fullyDilutedCommon, commonPerShare: commonOnly ? equityValue / fullyDilutedCommon : null };
}
export function defaultInputs(data, state, asOf) {
  const round = latestPricedRound(data, asOf);
  const common = state.certs.filter(c => classesAt(data, state).find(k => k.id === c.classId)?.kind === 'common').reduce((a, c) => a + c.shares, 0);
  return {
    asOf, method: round ? 'opm-backsolve' : 'early-stage', term: 3, volatility: 0.6, riskFree: 0.04, dividendYield: 0, safes: 'include',
    backsolve: { classId: round ? round.classId : '', price: round ? round.price : 0 },
    equityValue: round ? Math.round(round.price * common * 2) : 0,
    pwerm: { discountRate: 0.25, scenarios: [
      { name: 'Downside: asset sale', probability: 0.3, years: 2, exitValue: 8000000, type: 'ma' },
      { name: 'Base: acquisition', probability: 0.5, years: 4, exitValue: 60000000, type: 'ma' },
      { name: 'Upside: IPO', probability: 0.2, years: 6, exitValue: 250000000, type: 'ipo' }] },
    hybrid: { weightPwerm: 0.5 },
    dlom: { method: 'average', manualPct: 0 },
    earlyStage: { approach: 'net-assets', netAssets: null, capitalInvested: null },
    assetApproach: { totalAssets: null, totalLiabilities: null, schedule: [] },
    crossChecks: { multiple: null, dcf: null },
  };
}

function marketOf(inp) { return { term: inp.term, volatility: inp.volatility, riskFree: inp.riskFree }; }
export function resolveInputs(data, state, raw) {
  const d = defaultInputs(data, state, raw.asOf);
  const inp = { ...d, ...raw, backsolve: { ...d.backsolve, ...(raw.backsolve || {}) }, pwerm: { ...d.pwerm, ...(raw.pwerm || {}) }, hybrid: { ...d.hybrid, ...(raw.hybrid || {}) }, dlom: { ...d.dlom, ...(raw.dlom || {}) }, earlyStage: { ...d.earlyStage, ...(raw.earlyStage || {}) }, assetApproach: { ...d.assetApproach, ...(raw.assetApproach || {}) }, crossChecks: { ...d.crossChecks, ...(raw.crossChecks || {}) } };
  parseYmd(inp.asOf);
  need(METHODS[inp.method], 'Choose a valuation method.', 'method');
  return inp;
}
// Marketable (pre-DLOM) value per common share under the chosen method, for a given volatility and term (the sensitivity grid reruns this).
function marketableFor(data, state, S, inp, mkt, cache) {
  const m = inp.method; const out = {};
  const needOpm = m === 'opm-backsolve' || m === 'opm-forward' || m === 'hybrid';
  if (m === 'asset-approach') {
    const nav = assetApproach(S, inp.assetApproach, inp.asOf);
    out.nav = nav;
    if (nav.allocation === 'opm') {
      const a = opmAllocate(S, nav.equityValue, mkt);
      out.opm = { equityValue: nav.equityValue, allocation: a, backsolve: null, commonPerShare: a.common.perShare };
      out.marketable = a.common.perShare;
    } else out.marketable = nav.commonPerShare;
    return out;
  }
  if (needOpm) {
    if (m === 'opm-forward') {
      const a = opmAllocate(S, inp.equityValue, mkt);
      out.opm = { equityValue: inp.equityValue, allocation: a, backsolve: null, commonPerShare: a.common.perShare };
    } else {
      const bs = opmBacksolve(S, inp.backsolve, mkt, { tolerance: inp.tolerance || 1e-9 });
      out.opm = { equityValue: bs.equityValue, allocation: bs.allocation, backsolve: bs, commonPerShare: bs.allocation.common.perShare };
    }
  }
  if (m === 'pwerm' || m === 'hybrid') out.pwerm = cache.pwerm || (cache.pwerm = pwerm(data, state, S, { scenarios: inp.pwerm.scenarios, discountRate: inp.pwerm.discountRate }));
  if (m === 'hybrid') out.hybrid = hybrid({ pwermValue: out.pwerm.marketable, opmValue: out.opm.commonPerShare, weightPwerm: inp.hybrid.weightPwerm });
  out.marketable = m === 'pwerm' ? out.pwerm.marketable : m === 'hybrid' ? out.hybrid.marketable : out.opm.commonPerShare;
  return out;
}
export function runValuation(data, state, rawInputs) {
  const inp = resolveInputs(data, state, rawInputs);
  const warnings = [];
  const res = { draft: true, banner: DRAFT_BANNER, engineVersion: ENGINE_VERSION, method: inp.method, methodName: METHODS[inp.method], asOf: inp.asOf, warnings };
  const S = buildStructure(data, state, { safes: inp.safes });
  warnings.push(...S.warnings);
  res.structure = snapshot(S);
  const mkt = marketOf(inp);
  const dl = (vol, term) => dlom({ method: inp.dlom.method, manualPct: inp.dlom.manualPct, volatility: inp.dlom.volatility || vol, term: inp.dlom.term || term, riskFree: inp.riskFree, dividendYield: inp.dividendYield || 0 });
  let marketable, equityValue = null;
  if (inp.method === 'early-stage') {
    const es = earlyStage(data, state, { asOf: inp.asOf, ...inp.earlyStage });
    need(isNum(es.perShare), inp.earlyStage.approach === 'net-assets' ? 'Enter net assets to use the asset approach.' : 'Capital invested could not be worked out.', 'early');
    res.earlyStage = es; marketable = es.perShare; equityValue = es.equityValue;
    if (es.pricedRound) warnings.push('This company has a priced round; a cost or asset approach alone is rarely a good basis for common stock value. Consider a market-based method.');
    res.dlom = inp.dlom.method === 'manual' ? dlom({ method: 'manual', manualPct: inp.dlom.manualPct }) : dlom({ method: 'manual', manualPct: 0 });
  } else {
    checkMarketInputs(mkt);
    const cache = {};
    const r = marketableFor(data, state, S, inp, mkt, cache);
    if (r.opm) {
      equityValue = r.opm.equityValue;
      res.opm = { equityValue: r.opm.equityValue, term: inp.term, volatility: inp.volatility, riskFree: inp.riskFree, commonPerShare: r.opm.commonPerShare, backsolve: r.opm.backsolve && { classId: r.opm.backsolve.classId, className: r.opm.backsolve.className, price: r.opm.backsolve.price, iterations: r.opm.backsolve.iterations, residualPerShare: r.opm.backsolve.residualPerShare, tolerance: r.opm.backsolve.tolerance, converged: r.opm.backsolve.converged }, allocation: r.opm.allocation };
      if (r.opm.backsolve && !r.opm.backsolve.converged) warnings.push('The backsolve did not reach its tolerance; treat the equity value with caution.');
    }
    if (r.pwerm) res.pwerm = r.pwerm;
    if (r.hybrid) res.hybrid = r.hybrid;
    marketable = r.marketable;
    if (r.nav) {
      equityValue = r.nav.equityValue;
      res.assetApproach = { totalAssets: r.nav.totalAssets, totalLiabilities: r.nav.totalLiabilities, equityValue: r.nav.equityValue, allocation: r.nav.allocation, fullyDilutedCommon: r.nav.fullyDilutedCommon, commonPerShare: r.nav.commonPerShare, schedule: r.nav.schedule };
      warnings.push(...r.nav.scheduleWarnings);
      if (hasPricedRound(data, inp.asOf)) warnings.push('This company has a priced round; a net asset value alone is rarely a good basis for common stock value. Consider a market-based method.');
      if (r.nav.allocation === 'common-only' && S.optionShares) warnings.push('Options and warrants are counted in the share count at no exercise cost, which is conservative (a lower value per share).');
    }
    res.dlom = dl(inp.volatility, inp.term);
    // volatility x term sensitivity of the concluded (after-DLOM) value per common share
    const vols = inp.sensitivity?.vols || [-0.2, -0.1, 0, 0.1, 0.2].map(x => roundTo(inp.volatility + x, 6)).filter(v => v > 0.05);
    const terms = inp.sensitivity?.terms || [-2, -1, 0, 1, 2].map(x => roundTo(inp.term + x, 4)).filter(t => t >= 0.25);
    const grid = vols.map(v => terms.map(t => {
      try { const g = marketableFor(data, state, S, inp, { term: t, volatility: v, riskFree: inp.riskFree }, cache); return g.marketable * (1 - dl(v, t).selected); } catch { return null; }
    }));
    res.sensitivity = { vols, terms, base: { volatility: inp.volatility, term: inp.term }, values: grid };
  }
  res.marketablePerShare = marketable;
  if (equityValue != null) res.equityValue = equityValue;
  res.finalPerShare = marketable * (1 - res.dlom.selected);
  // cross-checks (indications of total equity value; never combined into the conclusion)
  const cc = {};
  if (inp.crossChecks.multiple) cc.multiple = multipleCheck(inp.crossChecks.multiple);
  if (inp.crossChecks.dcf) cc.dcf = dcfCheck(inp.crossChecks.dcf);
  for (const c of Object.values(cc)) { if (equityValue) c.vsModel = c.equityValue / equityValue; (c.warnings || []).forEach(w => warnings.push(w)); }
  if (Object.keys(cc).length) res.crossChecks = cc;
  if (!S.classes.length && inp.method !== 'early-stage') warnings.push('There is no preferred stock, so the allocation is simple: common and options share all value.');
  res.inputs = inp;
  return finalize(res);
}
// One rounding pass over the results (see the rules at the top of the file). Infinity becomes null.
function finalize(res) {
  const usd = roundUsd, ps = roundPs, fr = roundFrac;
  if (res.opm) {
    const a = res.opm.allocation;
    res.opm.equityValue = usd(res.opm.equityValue);
    res.opm.commonPerShare = ps(res.opm.commonPerShare);
    res.opm.allocation = {
      equityValue: usd(a.equityValue),
      common: { value: usd(a.common.value), perShare: ps(a.common.perShare) },
      classes: a.classes.map(c => ({ ...c, value: usd(c.value), perShare: c.perShare == null ? null : ps(c.perShare), pct: fr(c.value / a.equityValue) })),
      tranches: a.tranches.map(t => ({ ...t, value: usd(t.value), perOption: ps(t.perOption) })),
      commonPct: fr(a.common.value / a.equityValue),
      tranchesPct: fr(a.tranches.reduce((s, t) => s + t.value, 0) / a.equityValue),
    };
    res.opm.breakpoints = a.segments.map((s, i) => ({ n: i + 1, from: usd(s.lo), to: s.hi === Infinity ? null : usd(s.hi), trigger: s.trigger, commonPer: s.p == null ? null : ps(s.p), shares: [
      ...(s.common > 0 ? [{ name: 'Common', pct: fr(s.common) }] : []), ...s.classes.map((x, j) => x > 0 && { name: res.structure.classes[j].name, pct: fr(x) }).filter(Boolean),
      ...s.tranches.map((x, j) => x > 0 && { name: `Options and warrants at $${res.structure.tranches[j].strike.toFixed(4)}`, pct: fr(x) }).filter(Boolean)] }));
    if (res.opm.backsolve) { res.opm.backsolve.residualPerShare = roundTo(res.opm.backsolve.residualPerShare, 12); }
  }
  if (res.pwerm) {
    res.pwerm = { discountRate: res.pwerm.discountRate, marketable: ps(res.pwerm.marketable), rows: res.pwerm.rows.map(r => ({ ...r, commonPer: ps(r.commonPer), pv: ps(r.pv), weighted: ps(r.weighted), exitValue: usd(r.exitValue), years: roundYears(r.years) })) };
  }
  if (res.hybrid) res.hybrid = { ...res.hybrid, pwermValue: ps(res.hybrid.pwermValue), opmValue: ps(res.hybrid.opmValue), marketable: ps(res.hybrid.marketable) };
  const d = res.dlom;
  res.dlom = { method: d.method, finnerty: d.finnerty == null ? null : fr(d.finnerty), chaffe: d.chaffe == null ? null : fr(d.chaffe), average: d.average == null ? null : fr(d.average), selected: fr(d.selected) };
  res.marketablePerShare = ps(res.marketablePerShare);
  res.finalPerShare = ps(res.finalPerShare);
  if (res.equityValue != null) res.equityValue = usd(res.equityValue);
  if (res.assetApproach) { const n = res.assetApproach; res.assetApproach = { ...n, totalAssets: usd(n.totalAssets), totalLiabilities: usd(n.totalLiabilities), equityValue: usd(n.equityValue), schedule: n.schedule && n.schedule.map(l => ({ ...l, amount: usd(l.amount) })), fullyDilutedCommon: n.fullyDilutedCommon, commonPerShare: n.commonPerShare == null ? null : ps(n.commonPerShare) }; }
  if (res.earlyStage) res.earlyStage = { ...res.earlyStage, equityValue: res.earlyStage.equityValue == null ? null : usd(res.earlyStage.equityValue), perShare: res.earlyStage.perShare == null ? null : ps(res.earlyStage.perShare), approaches: res.earlyStage.approaches.map(a => ({ ...a, equityValue: a.equityValue == null ? null : usd(a.equityValue), perShare: a.perShare == null ? null : ps(a.perShare) })) };
  if (res.sensitivity) res.sensitivity = { ...res.sensitivity, values: res.sensitivity.values.map(r => r.map(v => (v == null ? null : ps(v)))) };
  if (res.crossChecks) for (const c of Object.values(res.crossChecks)) { for (const k of ['enterpriseValue', 'equityValue', 'pvSum', 'pvTerminal', 'terminalValue']) if (k in c) c[k] = usd(c[k]); if ('vsModel' in c) c.vsModel = roundTo(c.vsModel, 4); if (c.pvFlows) c.pvFlows = c.pvFlows.map(usd); if ('terminalShare' in c) c.terminalShare = fr(c.terminalShare); }
  return res;
}

// ---------------------------------------------------------------------------------------------- saved runs
export function makeRun(inputsResolved, results, { id, createdAt, by, label = '' }) {
  need(id && createdAt && by, 'A run needs an id, a created time and an author.', 'run');
  const { inputs, ...rest } = results;
  return { id, label, method: results.method, asOf: results.asOf, createdAt, by, inputs, results: rest, fmvId: null };
}
export function saveRun(data, run) { (data.valuationRuns || (data.valuationRuns = [])).push(run); return run; }
export function runsList(data) { return [...(data.valuationRuns || [])].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')); }

// ---------------------------------------------------------------------------------------------- FMV records
export const FMV_TYPES = {
  independent: 'Independent appraisal (enter appraiser and report date)',
  board: 'Board determination',
  internal: 'Internal estimate',
};
// Only an independent appraisal is labelled a 409A valuation; everything else says plainly that it is not.
export const isIndependent = (f) => f && f.type === 'independent';
export function fmvTypeLabel(f) {
  if (!f) return '';
  if (f.type === 'independent') return '409A independent appraisal';
  if (f.type === 'board') return 'Board determination (not a 409A valuation)';
  if (f.type === 'internal') return 'Internal estimate (not a 409A valuation)';
  return 'Recorded before types were tracked';
}
export function fmvDetail(f, data) {
  if (!f) return '';
  if (f.type === 'independent') return `Report dated ${f.reportDate || f.date}${f.appraiser ? ' by ' + f.appraiser : ''}; current for 12 months, until ${fmvExpiry(f, data)}`;
  const n = valuationRefreshMonths(data);
  return `Valuation date ${f.date}; current for ${n} month${n === 1 ? '' : 's'}, until ${fmvExpiry(f, data)}`;
}
// Record a fair market value. The type must be chosen explicitly; there is no default. An independent appraisal also needs
// the appraiser and the report date, and is current for 12 months from that report date.
export function recordFmv(data, { type, value, date, appraiser, reportDate, note = '', id, by = '', recordedAt = '', run = null } = {}) {
  need(FMV_TYPES[type], 'Choose what kind of value this is: an independent appraisal, a board determination or an internal estimate.', 'type_required');
  need(id, 'A record id is required.', 'id');
  const v = +value;
  need(value !== '' && value != null && isNum(v) && v > 0, 'Enter a value per share above zero.', 'value');
  const eff = date; parseYmd(eff);
  const rec = { id, date: eff, value: roundPs(v), type };
  if (run) { rec.runId = run.id; rec.runValue = run.results.finalPerShare; }
  if (type === 'independent') {
    need(String(appraiser || '').trim(), 'Enter the name of the appraiser.', 'appraiser_required');
    need(isYmd(reportDate), "Enter the date of the appraiser's report (YYYY-MM-DD).", 'report_date_invalid');
    rec.appraiser = String(appraiser).trim(); rec.reportDate = reportDate; rec.expiresOn = addMonthsYmd(reportDate, 12);
    rec.source = `Independent appraisal by ${rec.appraiser}, report dated ${reportDate}`;
  } else rec.source = type === 'board' ? 'Board determination' : 'Internal estimate';
  if (String(note).trim()) rec.note = String(note).trim();
  if (by) rec.recordedBy = by; if (recordedAt) rec.recordedAt = recordedAt;
  (data.fmvs || (data.fmvs = [])).push(rec);
  return rec;
}
// Turn a run into a recorded FMV (the value defaults to the run's draft estimate; the appraiser's or board's own value can replace it).
export function recordRunAsFmv(data, run, opts = {}) {
  need(run && run.results && isNum(run.results.finalPerShare) && run.results.finalPerShare > 0, 'This run has no value per share to record.', 'no_value');
  need(FMV_TYPES[opts.type], 'Choose what kind of value this is: an independent appraisal, a board determination or an internal estimate.', 'type_required');
  need(!run.fmvId || !(data.fmvs || []).some(f => f.id === run.fmvId), 'This run has already been recorded as a value. Remove that record first to record it again.', 'already_recorded');
  const rec = recordFmv(data, { ...opts, value: opts.value == null || opts.value === '' ? run.results.finalPerShare : opts.value, date: opts.date || run.asOf, run });
  run.fmvId = rec.id;
  return rec;
}

// ---------------------------------------------------------------------------------------------- grant strike check
export const PRICED_AWARDS = ['ISO', 'NSO', 'SAR'];
// Is a grant's exercise price allowed on its grant date? Options (and SARs) need a fair market value in effect and a strike
// at or above it. Anything else needs a typed override reason, which the caller records on the grant.
export function checkGrantStrike(data, { date, strike, awardType = 'ISO', overrideReason = '' }) {
  if (!PRICED_AWARDS.includes(String(awardType).toUpperCase())) return { applies: false, ok: true, status: 'not_applicable', needsOverride: false, message: '' };
  const f = fmvAt(data, date);
  let status = 'ok', message = '';
  if (!f) { status = 'no_fmv'; message = `No fair market value is recorded on or before ${date}, so there is nothing to price this grant against.`; }
  else if (!f.valid) { status = 'stale_fmv'; message = f.roundAfter ? `The latest recorded value (${f.date}) is out of date: a priced round closed on ${f.roundAfter}.` : `The latest recorded value (${f.date}) expired on ${f.expires}.`; }
  else if (strike < f.value - 1e-9) { status = 'below_fmv'; message = `The exercise price $${strike} is below the fair market value in effect on ${date} ($${f.value}, recorded ${f.date}). Options priced below fair market value can bring tax penalties for the holder.`; }
  const needsOverride = status !== 'ok';
  const reason = String(overrideReason || '').trim();
  if (!needsOverride) return { applies: true, ok: true, status, fmv: f, needsOverride: false, message: '' };
  if (reason.length >= 5) return { applies: true, ok: true, status, fmv: f, needsOverride: true, message, override: { reason, status, fmvId: f ? f.id : null, fmvValue: f ? f.value : null, strike, date } };
  return { applies: true, ok: false, status, fmv: f, needsOverride: true, message: message + ' To grant anyway, type a reason (at least a few words); it is saved on the grant.' };
}

// ---------------------------------------------------------------------------------------------- material events and settings
// Events the company records by hand. One dated after the value in effect raises the "material event" alert.
export const EVENT_TYPES = {
  'acquisition-offer': 'Acquisition offer received',
  'secondary-sale': 'Secondary sale of common stock',
  'outlook-change': 'Significant change in outlook or forecast',
  'missed-milestone': 'Missed major milestone',
};
export function recordValuationEvent(data, { type, date, note = '', id, by = '', recordedAt = '' } = {}) {
  need(EVENT_TYPES[type], 'Choose what kind of event this is.', 'event_type');
  need(isYmd(date), 'Enter the date of the event (YYYY-MM-DD).', 'event_date');
  const n = String(note || '').trim();
  need(n.length >= 3, 'Add a short note saying what happened.', 'event_note');
  need(id, 'An event id is required.', 'id');
  const rec = { id, type, date, note: n };
  if (by) rec.recordedBy = by; if (recordedAt) rec.recordedAt = recordedAt;
  (data.valuationEvents || (data.valuationEvents = [])).push(rec);
  data.valuationEvents.sort((a, b) => a.date.localeCompare(b.date));
  return rec;
}
export const removeValuationEvent = (data, id) => { data.valuationEvents = (data.valuationEvents || []).filter(e => e.id !== id); };
export const eventLabel = (e) => EVENT_TYPES[e.type] || 'Event';
// The company setting "Approaching an IPO or sale" and how often its own values must be refreshed (12 months by default).
export function setIpoSetting(data, { approaching, months = 12 }) {
  need(REFRESH_INTERVALS.includes(+months), 'Choose a refresh interval of 12, 6, 3 or 1 months.', 'interval');
  const s = data.valuationSettings || (data.valuationSettings = {});
  s.ipoApproaching = !!approaching; s.refreshMonths = +months;
  return s;
}
// Events dated after a value (up to asOf).
export const eventsSince = (data, sinceDate, asOf) => (data.valuationEvents || []).filter(e => e.date > sinceDate && e.date <= asOf);

// ---------------------------------------------------------------------------------------------- alerts
export const DEFAULT_SAFE_THRESHOLD = 250000;
export function valuationAlerts(data, state, { asOf = state.asOf } = {}) {
  const out = [];
  const add = (level, kind, text, date = '') => out.push({ level, kind, text, date, link: 'valuation' });
  const optionsInUse = state.grants.length > 0 || state.pools.some(p => p.reservedTotal);
  const f = fmvAt(data, asOf);
  if (optionsInUse && !f) add('warning', 'fmv-missing', 'No fair market value is recorded for the common stock, and options are in use. Prepare an estimate or record an appraiser\'s value before granting options.');
  if (f) {
    const exp = fmvExpiry(f, data), label = f.type === 'independent' ? 'independent appraisal' : 'recorded value';
    if (asOf > exp) add('warning', 'fmv-expired', `The ${label} of $${f.value} (${f.type === 'independent' ? 'report dated ' + (f.reportDate || f.date) : f.date}) expired on ${exp}.`, exp);
    else if (daysBetween(asOf, exp) <= (valuationRefreshMonths(data) < 12 && f.type !== 'independent' ? Math.min(60, valuationRefreshMonths(data) * 15) : 60)) add('info', 'fmv-expiring', `The ${label} of $${f.value} expires on ${exp} (${daysBetween(asOf, exp)} days).`, exp);
    // approaching an IPO or sale: an independent appraisal stays current for 12 months, but a refresh is recommended sooner
    const months = valuationRefreshMonths(data);
    if (f.type === 'independent' && months < 12 && asOf <= exp) {
      const base = f.reportDate || f.date, due = addMonths(base, months);
      if (asOf > due) add('warning', 'fmv-refresh-recommended', `The company is approaching an IPO or sale and has chosen to refresh its value every ${months} month${months === 1 ? '' : 's'}. The independent appraisal (${base}) is still current until ${exp}, but a refresh was recommended by ${due}.`, due);
    }
    for (const e of eventsSince(data, f.date, asOf)) add('warning', 'material-event', `${eventLabel(e)} on ${e.date}: "${e.note}". It happened after the last recorded value (${f.date}) and is a material event: the value should be refreshed.`, e.date);
    const pref = new Set(classesAt(data, state).filter(c => c.kind === 'preferred').map(c => c.id));
    const round = effectiveLedger(data).filter(t => t.type === 'issue' && pref.has(t.classId) && t.source !== 'SAFE conversion' && t.date > f.date && t.date <= asOf).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (round) add('warning', 'material-round', `A priced round closed on ${round.date}, after the last recorded value (${f.date}). It is a material event: the value should be refreshed.`, round.date);
    const threshold = data.valuationSettings?.safeThreshold ?? DEFAULT_SAFE_THRESHOLD;
    for (const t of effectiveLedger(data).filter(x => x.type === 'safe' && x.date > f.date && x.date <= asOf && x.amount >= threshold)) add('info', 'material-safe', `${t.label || 'A SAFE'} for $${Math.round(t.amount).toLocaleString('en-US')} was signed on ${t.date}, after the last recorded value (${f.date}). Large financings can make a value stale.`, t.date);
    const rev = [...(data.valuationSettings?.revenue || [])].filter(x => x.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
    if (rev.length >= 2) {
      const prior = [...rev].reverse().find(x => x.date <= f.date), cur = rev[rev.length - 1];
      if (prior && prior.amount > 0 && cur.date > prior.date && Math.abs(cur.amount / prior.amount - 1) >= 0.5) add('info', 'material-revenue', `Revenue moved from $${Math.round(prior.amount).toLocaleString('en-US')} (${prior.date}) to $${Math.round(cur.amount).toLocaleString('en-US')} (${cur.date}) since the last recorded value; a change this large can be material.`, cur.date);
    }
    // grants priced below the value that is in effect today
    const px = state.grants.filter(g => g.outstanding > 0 && PRICED_AWARDS.includes(g.awardType) && (g.originalStrike ?? g.strike) < f.value - 1e-9);
    const during = px.filter(g => g.date >= f.date), earlier = px.length - during.length;
    for (const g of during) add('warning', 'grant-below-fmv', `Grant ${g.label} (${g.date}) has a strike of $${g.strike}, below the $${f.value} value that was in effect when it was made${g.fmvOverride ? ` (override recorded: "${g.fmvOverride.reason}")` : ''}.`, g.date);
    if (earlier) add('info', 'grant-below-fmv', `${earlier} outstanding grant${earlier === 1 ? ' has' : 's have'} a strike below today's value of $${f.value}. That is expected for grants made at an earlier, lower value; new grants should be priced at or above the value in effect.`);
  }
  for (const g of state.grants) if (g.fmvOverride) add('info', 'grant-override', `Grant ${g.label} was made with an override of the fair market value check: "${g.fmvOverride.reason}".`, g.date);
  return out;
}

// ---------------------------------------------------------------------------------------------- appraiser package
// CSV cell: quotes doubled; text that a spreadsheet could read as a formula is prefixed with an apostrophe.
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
export const toCsv = (head, rows) => [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
// The questions the package asks the company to answer. The forecast confirmation must be answered (yes or no); the rest are
// optional. "Significant events" is filled from the recorded material events since the last value unless the company edited it.
export const FORECAST_STATEMENT = 'The forecast in this package is the one the board uses to run the business';
export const FORECAST_WARNING = "A forecast that differs from the one the board uses to run the business can undermine the valuation. Give the appraiser the board's forecast, or say why it differs.";
export const COMPARABLES_NOTE = 'Five or more comparable public companies is typical.';
export function splitList(x) { return (Array.isArray(x) ? x : String(x || '').split(/[\n,;]+/)).map(v => String(v).trim()).filter(Boolean); }
export function defaultSignificantEvents(data, asOf) {
  const last = (data.fmvs || []).filter(f => f.date <= asOf).sort((a, b) => b.date.localeCompare(a.date))[0];
  return (data.valuationEvents || []).filter(e => e.date <= asOf && (!last || e.date > last.date)).map(e => `${e.date}: ${eventLabel(e)}. ${e.note}`).join('\n');
}
export function packageQuestions(data, asOf, info = {}) {
  need(info && typeof info.forecastConfirmed === 'boolean', `Answer the confirmation "${FORECAST_STATEMENT}" with yes or no before preparing the package.`, 'forecast_confirmation');
  const opt = info.optionsNext12Months;
  const hasOpt = opt !== '' && opt != null && !(typeof opt === 'number' && Number.isNaN(opt));
  need(!hasOpt || (isNum(+opt) && +opt >= 0), 'Options expected to be granted in the next 12 months must be zero or more.', 'options_next_12');
  const comps = splitList(info.comparables);
  const events = info.significantEvents == null ? defaultSignificantEvents(data, asOf) : String(info.significantEvents).trim();
  return {
    forecastConfirmedByBoard: info.forecastConfirmed,
    forecastStatement: FORECAST_STATEMENT,
    forecastConfirmation: info.forecastConfirmed ? 'Confirmed: the forecast in this package is the one the board uses to run the business.' : 'Not confirmed: the forecast in this package is not the one the board uses to run the business.',
    forecastWarning: info.forecastConfirmed ? null : FORECAST_WARNING,
    optionsExpectedNext12Months: hasOpt ? +opt : null,
    comparablePublicCompanies: comps, comparablesCount: comps.length, comparablesNote: COMPARABLES_NOTE,
    expectedSaleOrIpoTiming: String(info.saleOrIpoTiming || '').trim() || null,
    significantEventsSinceLastValuation: events || null,
    approachingIpoOrSale: !!data.valuationSettings?.ipoApproaching, refreshIntervalMonths: valuationRefreshMonths(data),
  };
}
export function appraiserPackage(data, state, run, { includeEin = false, asOf = state.asOf, generatedOn = '', info = data.valuationSettings?.package } = {}) {
  const q = packageQuestions(data, asOf, info || {});
  const name = (id) => data.stakeholders.find(s => s.id === id)?.name || '';
  const cls = (id) => classesAt(data, state).find(c => c.id === id)?.name || '';
  const co = { ...(data.company || {}) }; if (!includeEin) delete co.ein;
  const byClass = {}; for (const c of state.certs) byClass[c.classId] = (byClass[c.classId] || 0) + c.shares;
  const files = {};
  // cap table
  const ct = capTableRows(data, state);
  files['cap_table.csv'] = toCsv(['Stakeholder', ...classesAt(data, state).map(c => c.name), 'Options and warrants outstanding', 'Fully diluted', '% fully diluted'], ct.rows.map(r => [name(r.holderId), ...classesAt(data, state).map(c => r.byClass[c.id] || 0), r.options, r.fd, roundTo(r.pctFD * 100, 4)]));
  // classes
  const classRows = classesAt(data, state).map(c => ({ name: c.name, kind: c.kind, authorized: c.authorized, outstanding: byClass[c.id] || 0, issuePrice: c.issuePrice, liqPref: c.kind === 'preferred' ? (c.liqPref || 1) : '', participating: c.kind === 'preferred' ? (c.participating ? 'yes' : 'no') : '', cap: c.kind === 'preferred' && c.participating ? (c.participationCap || 'none') : '', seniority: c.kind === 'preferred' ? (c.seniority || 0) : '', conversion: c.kind === 'preferred' ? (c.conversionRatio || 1) : '' }));
  files['share_classes.csv'] = toCsv(['Class', 'Kind', 'Authorized', 'Outstanding', 'Original issue price', 'Liquidation preference (multiple)', 'Participating', 'Participation cap (multiple of issue price)', 'Seniority (higher is paid first)', 'Conversion ratio'], classRows.map(r => [r.name, r.kind, r.authorized, r.outstanding, r.issuePrice, r.liqPref, r.participating, r.cap, r.seniority, r.conversion]));
  // financing history
  const fin = effectiveLedger(data).filter(t => t.type === 'issue' && classesAt(data, state).find(c => c.id === t.classId)?.kind === 'preferred' && t.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  files['financing_history.csv'] = toCsv(['Date', 'Class', 'Investor', 'Shares', 'Price per share', 'Amount', 'Source'], fin.map(t => [t.date, cls(t.classId), name(t.holderId), t.shares, t.price, roundUsd(t.shares * (t.price || 0)), t.source || t.note || '']));
  // options and warrants
  const live = state.grants.filter(g => g.outstanding > 0);
  files['options_warrants.csv'] = toCsv(['Grant', 'Holder', 'Type', 'Granted', 'Outstanding', 'Vested and exercisable', 'Exercise price', 'Grant date', 'Expires'], live.map(g => [g.label, name(g.holderId), g.awardType, g.shares, g.outstanding, g.exercisable, g.strike, g.date, g.expiresOn || '']));
  // SAFEs and notes
  const cv = state.safes.filter(s => s.status === 'outstanding');
  files['safes_notes.csv'] = toCsv(['Label', 'Kind', 'Holder', 'Date', 'Amount', 'Valuation cap', 'Discount', 'Interest rate', 'Maturity'], cv.map(s => [s.label || '', s.kind === 'note' ? 'note' : 'SAFE', name(s.holderId), s.date, s.amount, s.cap || '', s.discount || '', s.rate || '', s.maturity || '']));
  // prior FMVs
  const fm = [...(data.fmvs || [])].sort((a, b) => a.date.localeCompare(b.date));
  files['prior_fair_market_values.csv'] = toCsv(['Valuation date', 'Value per common share', 'Type', 'Source', 'Appraiser', 'Report date', 'Current until'], fm.map(f => [f.date, f.value, fmvTypeLabel(f), f.source || '', f.appraiser || '', f.reportDate || '', fmvExpiry(f, data)]));
  // run
  const r = run?.results;
  if (r) {
    files['draft_estimate_summary.csv'] = toCsv(['Item', 'Value'], [['Status', DRAFT_BANNER], ['Method', r.methodName], ['As of', r.asOf], ['Equity value', r.equityValue ?? ''], ['Value per common share before marketability discount', r.marketablePerShare], ['Marketability discount', r.dlom.selected], ['Estimated value per common share', r.finalPerShare], ['Term (years)', run.inputs.term], ['Volatility', run.inputs.volatility], ['Risk-free rate', run.inputs.riskFree]]);
    if (r.opm) {
      files['draft_opm_allocation.csv'] = toCsv(['Security', 'Shares', 'Value', 'Value per share', '% of equity'], [['Common', r.structure.commonShares, r.opm.allocation.common.value, r.opm.allocation.common.perShare, r.opm.allocation.commonPct], ...r.opm.allocation.classes.map(c => [c.name, c.shares, c.value, c.perShare ?? '', c.pct]), ...r.opm.allocation.tranches.map(t => [`Options and warrants at $${t.strike.toFixed(4)}`, t.n, t.value, t.perOption, ''])]);
      files['draft_breakpoints.csv'] = toCsv(['#', 'From (equity value)', 'To (equity value)', 'Starts when', 'Who shares the next dollar'], r.opm.breakpoints.map(b => [b.n, b.from, b.to ?? 'and above', b.trigger, b.shares.map(s => `${s.name} ${roundTo(s.pct * 100, 2)}%`).join('; ')]));
    }
    if (r.pwerm) files['draft_pwerm.csv'] = toCsv(['Scenario', 'Type', 'Probability', 'Years', 'Exit value', 'Common per share at exit', 'Present value', 'Weighted'], r.pwerm.rows.map(x => [x.name, x.type, x.probability, x.years, x.exitValue, x.commonPer, x.pv, x.weighted]));
  }
  if (r && r.assetApproach && r.assetApproach.schedule) files['draft_asset_schedule.csv'] = toCsv(['Type', 'Description', 'Amount', 'Treatment', 'Changed from default', 'Note'], [...r.assetApproach.schedule.map(l => [l.typeLabel, l.description, l.amount, l.included ? 'included' : 'excluded', l.overridden ? 'yes' : 'no', l.note]), ['', ASSET_SCHEDULE_NOTE, '', '', '', '']]);
  files['data_package_questions.csv'] = toCsv(['Question', 'Answer'], [[FORECAST_STATEMENT, q.forecastConfirmedByBoard ? 'Yes' : 'No'], ...(q.forecastWarning ? [['Warning', q.forecastWarning]] : []), ['Options expected to be granted in the next 12 months', q.optionsExpectedNext12Months ?? ''], ['Comparable public companies', q.comparablePublicCompanies.join('; ')], ['Expected timing of a sale or IPO', q.expectedSaleOrIpoTiming || ''], ['Significant events since the last valuation', q.significantEventsSinceLastValuation || '']]);
  const manifest = {
    title: 'Appraiser data package', status: DRAFT_BANNER,
    notice: 'Prepared by the company from its equity records for an independent appraiser to review. It is not a valuation, and the draft estimate in it is the company\'s own working estimate, not a 409A valuation or a safe-harbor determination.',
    asOf, generatedOn, taxIdIncluded: !!includeEin, company: co,
    files: Object.keys(files),
    capTable: { outstandingShares: ct.outstanding, optionsAndWarrants: ct.optionsOut, unissuedPool: ct.poolAvailable, fullyDiluted: ct.fullyDiluted },
    shareClasses: classRows,
    financingHistory: fin.map(t => ({ date: t.date, class: cls(t.classId), investor: name(t.holderId), shares: t.shares, pricePerShare: t.price, source: t.source || t.note || '' })),
    optionsAndWarrants: live.map(g => ({ grant: g.label, holder: name(g.holderId), type: g.awardType, outstanding: g.outstanding, strike: g.strike, grantDate: g.date, expires: g.expiresOn || null })),
    convertibles: cv.map(s => ({ label: s.label || '', kind: s.kind === 'note' ? 'note' : 'SAFE', date: s.date, amount: s.amount, cap: s.cap || null, discount: s.discount || null, rate: s.rate || null, maturity: s.maturity || null })),
    priorFairMarketValues: fm.map(f => ({ date: f.date, value: f.value, type: f.type || null, typeLabel: fmvTypeLabel(f), source: f.source || '', appraiser: f.appraiser || null, reportDate: f.reportDate || null, currentUntil: fmvExpiry(f, data) })),
    dataPackageQuestions: q,
    assetSchedule: run?.results?.assetApproach?.schedule ? { note: ASSET_SCHEDULE_NOTE, lines: run.results.assetApproach.schedule.map(l => ({ type: l.typeLabel, description: l.description, amount: l.amount, treatment: l.included ? 'included' : 'excluded', changedFromDefault: l.overridden, note: l.note })) } : null,
    valuationEvents: (data.valuationEvents || []).filter(e => e.date <= asOf).map(e => ({ date: e.date, type: e.type, typeLabel: eventLabel(e), note: e.note })),
    valuationRun: run ? { id: run.id, label: run.label || '', createdAt: run.createdAt, by: run.by, method: run.method, asOf: run.asOf, inputs: run.inputs, results: run.results } : null,
  };
  files['package.json'] = JSON.stringify(manifest, null, 2);
  files['README.txt'] = `${DRAFT_BANNER}\r\n\r\nForecast confirmation: ${q.forecastConfirmation}${q.forecastWarning ? '\r\nWARNING: ' + q.forecastWarning : ''}\r\n\r\nThis folder is a data package for an independent appraiser, prepared on ${generatedOn || asOf} from the company's equity records as of ${asOf}.\r\n${includeEin ? 'The company tax ID (EIN) IS included in package.json.' : 'The company tax ID (EIN) is NOT included.'}\r\n\r\npackage.json has everything in one file. The CSV files are the same data as separate tables.\r\nThe draft_* files are the company's own working estimate; the appraiser is asked to form an independent view.\r\n`;
  return files;
}
function capTableRows(data, state) {
  const rows = {};
  const row = (id) => rows[id] || (rows[id] = { holderId: id, byClass: {}, options: 0, shares: 0, asConverted: 0 });
  const convert = conversionOf(data, state);
  for (const c of state.certs) { const r = row(c.holderId); r.byClass[c.classId] = (r.byClass[c.classId] || 0) + c.shares; r.shares += c.shares; r.asConverted += convert(c.classId, c.shares); }
  for (const g of state.grants) if (g.outstanding > 0) row(g.holderId).options += g.outstanding;
  const outstanding = Object.values(rows).reduce((a, r) => a + r.shares, 0), optionsOut = Object.values(rows).reduce((a, r) => a + r.options, 0);
  const poolAvailable = state.pools.reduce((a, p) => a + Math.max(0, p.available), 0);
  const fullyDiluted = Object.values(rows).reduce((a, r) => a + r.asConverted, 0) + optionsOut + poolAvailable;
  const list = Object.values(rows).map(r => ({ ...r, fd: r.asConverted + r.options, pctFD: fullyDiluted ? (r.asConverted + r.options) / fullyDiluted : 0 })).sort((a, b) => b.fd - a.fd);
  return { rows: list, outstanding, optionsOut, poolAvailable, fullyDiluted };
}
