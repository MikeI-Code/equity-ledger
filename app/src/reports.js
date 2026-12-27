// Report library: ready-made reports generated from the ledger. Each report has a category,
// a short description, its columns and a rows() function. Options: asOf (a date), from/to
// (a period for transaction reports) and months (for the vesting distribution).
import { todayLocal, deriveState, capTable, vestingSchedule, vestedShares, addMonths, fmvAt, valueOnExercise } from './model.js';
import { effectiveLedger } from './corrections.js';
import { offerStatus } from './awardEvents.js';
import { multiplyMoney, roundTo, sumMoney } from './money.js';
import { personDetails, detailColumns } from './awardViews.js';
import { asIssued } from './ocfEvents.js';

const tagged = (data) => (data?.ledger || []).some((t) => t.tags?.length);
const netColumns = (data) => ((data?.ledger || []).some((t) => t.method === 'net') ? [['withheld', 'Shares withheld'], ['issued', 'Shares issued']] : []);
const valueNoteColumns = (data) => (effectiveLedger(data).some((t) => t.type === 'exercise' && valueOnExercise(data, t).note) ? [['valueNote', 'Value check']] : []);
const recordedValues = (data) => effectiveLedger(data).some((t) => t.type === 'exercise' && Number(t.fmv) > 0);
const byDate = (a, b) => (a.date || '').localeCompare(b.date || '');
const inPeriod = (d, o) => (!o.from || d >= o.from) && (!o.to || d <= o.to);

function helpers(data) {
  const name = (id) => data.stakeholders.find(s => s.id === id)?.name || '';
  const cls = (id) => data.classes.find(c => c.id === id)?.name || '';
  const pool = (id) => data.pools.find(p => p.id === id)?.name || '';
  const all = deriveState(data, '9999-12-31');
  const cert = (id) => all.allCerts.find(c => c.id === id);
  const grant = (id) => effectiveLedger(data).find(t => t.type === 'grant' && t.id === id);
  return { name, cls, pool, all, cert, grant };
}

export const REPORT_CATEGORIES = ['Cap table', 'Stakeholders', 'Equity awards', 'Transactions', 'Others'];

export const REPORTS = [
  {
    id: 'captable-summary', category: 'Cap table', name: 'Ownership summary', period: false,
    blurb: 'Shares by class, options and fully diluted ownership for each stakeholder on a chosen date.',
    columns: (data) => [['holder', 'Stakeholder'], ...data.classes.map(c => ['class:' + c.id, c.name]), ['shares', 'Shares outstanding'], ['options', 'Options outstanding'], ['fd', 'Fully diluted'], ['pctOutstanding', '% outstanding'], ['pctFD', '% fully diluted'], ['cash', 'Amount invested']],
    rows(data, o) {
      const { name } = helpers(data); const ct = capTable(data, deriveState(data, o.asOf));
      const rows = ct.rows.map(r => ({ holder: name(r.holderId), ...Object.fromEntries(data.classes.map(c => ['class:' + c.id, r.byClass[c.id] || 0])), shares: r.shares, options: r.options, fd: r.fd, pctOutstanding: r.pctOutstanding, pctFD: r.pctFD, cash: r.cash }));
      if (ct.poolAvailable) rows.push({ holder: 'Pool available', options: ct.poolAvailable, fd: ct.poolAvailable, pctFD: ct.poolAvailable / ct.fullyDiluted });
      return rows;
    },
  },
  {
    id: 'captable-ledger', category: 'Cap table', name: 'Cap table ledger', period: true,
    blurb: 'Every recorded event in date order, with who it affected and the shares or amount involved.',
    columns: (data) => [['date', 'Date'], ['event', 'Event'], ['holder', 'Stakeholder'], ['security', 'Security'], ['shares', 'Shares'], ['amount', 'Amount'], ['note', 'Note'], ...(tagged(data) ? [['tags', 'Tags']] : [])],
    rows(data, o) {
      const h = helpers(data);
      return [...effectiveLedger(data)].filter(t => inPeriod(t.date, o)).sort(byDate).map(t => {
        const c = t.certId ? h.cert(t.certId) : null; const g = t.grantId ? h.grant(t.grantId) : null;
        const holder = t.holderId || t.toHolderId || c?.holderId || g?.holderId;
        const security = t.classId === 'all' ? 'Every share class' : t.classId ? h.cls(t.classId) : c ? c.label : g ? g.label : t.poolId ? h.pool(t.poolId) : t.safeId ? (effectiveLedger(data).find(x => x.id === t.safeId)?.label || '') : t.label || '';
        return { date: t.date, event: EVENT[t.type] || t.type, holder: holder ? h.name(holder) : '', security, shares: t.shares || t.units || '', ...(t.tags?.length ? { tags: t.tags.join(', ') } : {}), amount: t.amount || (t.shares && t.price ? multiplyMoney(t.shares, t.price) : ''), note: t.note || t.source || eventNote(t) };
      });
    },
  },
  {
    id: 'directory', category: 'Stakeholders', name: 'Stakeholder directory', period: false,
    blurb: 'Profile, relationship, employment and contact details for every stakeholder, with what each holds.',
    columns: (data) => [['name', 'Name'], ['type', 'Type'], ['relationship', 'Relationship'], ['title', 'Job title'], ['employeeId', 'Employee ID'], ['costCenter', 'Cost center'], ['email', 'Email'], ['address', 'Address'], ['shares', 'Shares'], ['options', 'Options'], ...detailColumns(data)],
    rows(data, o) {
      const ct = capTable(data, deriveState(data, o.asOf));
      return data.stakeholders.map(s => { const r = ct.rows.find(x => x.holderId === s.id); return { ...personDetails(s), name: s.name, type: s.type || '', relationship: s.relationship || '', title: s.title || '', employeeId: s.employeeId || '', costCenter: s.costCenter || '', email: s.email || '', address: s.address || '', shares: r?.shares || 0, options: r?.options || 0 }; });
    },
  },
  {
    id: 'grant-vesting', category: 'Equity awards', name: 'Grant vesting overview', period: false,
    blurb: 'Each grant on one row: its schedule, cliff, what has vested and when it finishes, to compare grants side by side.',
    columns: () => [['grant', 'Grant'], ['holder', 'Holder'], ['type', 'Type'], ['date', 'Grant date'], ['strike', 'Exercise price'], ['granted', 'Granted'], ['vestStart', 'Vesting start'], ['schedule', 'Schedule'], ['vested', 'Vested'], ['unvested', 'Unvested'], ['vestEnd', 'Fully vested on'], ['status', 'Status']],
    rows(data, o) {
      const { name } = helpers(data); const st = deriveState(data, o.asOf);
      return [...st.grants, ...st.phantoms].map(g => ({ grant: g.label, holder: name(g.holderId), type: g.optionType || '', date: g.date, strike: g.strike, granted: g.shares, vestStart: g.vestStart, schedule: `${g.months} months${g.cliffMonths ? `, ${g.cliffMonths}-month cliff` : ''}, every ${g.every || 1} month${(g.every || 1) === 1 ? '' : 's'}`, vested: g.vested, unvested: Math.max(0, g.shares - g.vested - g.cancelled), vestEnd: addMonths(g.vestStart, g.months || 0), status: g.terminatedOn ? 'Service ended ' + g.terminatedOn : g.vested >= g.shares ? 'Fully vested' : 'Vesting' }));
    },
  },
  {
    id: 'award-position', category: 'Equity awards', name: 'Award position summary', period: false,
    blurb: "Each person's overall position across all their grants: granted, vested, exercised, cancelled and outstanding.",
    columns: () => [['holder', 'Holder'], ['grants', 'Grants'], ['granted', 'Granted'], ['vested', 'Vested'], ['exercised', 'Exercised'], ['cancelled', 'Cancelled'], ['outstanding', 'Outstanding'], ['exercisable', 'Exercisable now'], ['costToExercise', 'Cost to exercise']],
    rows(data, o) {
      const { name } = helpers(data); const st = deriveState(data, o.asOf); const by = {};
      for (const g of st.grants.filter(x => !x.refused)) {
        const r = by[g.holderId] || (by[g.holderId] = { holder: name(g.holderId), grants: 0, granted: 0, vested: 0, exercised: 0, cancelled: 0, outstanding: 0, exercisable: 0, costToExercise: 0 });
        r.grants++; r.granted += g.shares; r.vested += g.vested; r.exercised += g.exercised; r.cancelled += g.cancelled; r.outstanding += g.outstanding;
        const ex = Math.min(g.outstanding, g.exercisable); r.exercisable += ex; r.costToExercise = sumMoney([r.costToExercise, multiplyMoney(ex, g.strike)]);
      }
      return Object.values(by).sort((a, b) => b.granted - a.granted);
    },
  },
  {
    id: 'award-tranches', category: 'Equity awards', name: 'Award vesting details', period: false,
    blurb: 'Every vesting tranche of every grant with its date, size and whether it has vested, is still to come or was forfeited.',
    columns: () => [['grant', 'Grant'], ['holder', 'Holder'], ['date', 'Vesting date'], ['shares', 'Shares'], ['cumulative', 'Cumulative'], ['status', 'Status']],
    rows(data, o) {
      const { name } = helpers(data); const st = deriveState(data, o.asOf); const out = [];
      for (const g of [...st.grants, ...st.phantoms]) for (const t of vestingSchedule(g)) out.push({ grant: g.label, holder: name(g.holderId), date: t.date, shares: t.shares, cumulative: t.cumulative, status: g.refused || (g.terminatedOn && t.date > g.terminatedOn) ? 'Forfeited' : t.date <= o.asOf ? 'Vested' : 'Upcoming' });
      return out.sort(byDate);
    },
  },
  {
    id: 'vesting-monthly', category: 'Equity awards', name: 'Monthly vesting distribution', period: false, months: true,
    blurb: 'How many options vest in each of the coming months, grant by grant, for planning and expense forecasts.',
    columns: (data, o) => [['grant', 'Grant'], ['holder', 'Holder'], ...monthKeys(o).map(m => ['m:' + m, m]), ['total', 'Total']],
    rows(data, o) {
      const { name } = helpers(data); const st = deriveState(data, o.asOf); const keys = monthKeys(o);
      const rows = [...st.grants, ...st.phantoms].filter(g => !g.refused && (!g.terminatedOn || g.terminatedOn > o.asOf)).map(g => {
        const r = { grant: g.label, holder: name(g.holderId), total: 0 };
        for (const m of keys) { const end = monthEnd(m); const start = monthEnd(prevMonth(m)); const v = Math.max(0, vestedShares(g, end) - vestedShares(g, start)); r['m:' + m] = v; r.total += v; }
        return r;
      }).filter(r => r.total > 0);
      const tot = { grant: 'Total', holder: '', total: 0 };
      for (const m of keys) { tot['m:' + m] = rows.reduce((a, r) => a + r['m:' + m], 0); tot.total += tot['m:' + m]; }
      return rows.length ? [...rows, tot] : rows;
    },
  },
  {
    id: 'exercises', category: 'Equity awards', name: 'Exercise report', period: true,
    blurb: 'Option exercises in the period: shares, exercise price, cash paid and the 409A value on the day.',
    columns: (data) => [['date', 'Exercise date'], ['holder', 'Holder'], ['grant', 'Grant'], ['type', 'Type'], ['shares', 'Shares'], ['strike', 'Exercise price'], ['paid', 'Cash paid'], ['fmv', recordedValues(data) ? 'Value per share used' : '409A value per share'], ['spread', 'Spread (FMV − price) × shares'], ['certificate', 'Certificate'], ...netColumns(data), ...valueNoteColumns(data)],
    rows(data, o) {
      const h = helpers(data);
      const made = new Map(deriveState(data, '9999-12-31').exercises.map(x => [x.id, x])); // price and count on the day
      return effectiveLedger(data).filter(t => t.type === 'exercise' && inPeriod(t.date, o)).sort(byDate).map(t => {
        const g = h.grant(t.grantId); const c = h.cert(t.id); const x = made.get(t.id); const n = x ? x.units : c ? c.shares : t.shares; const strike = x ? x.strike : g?.strike || 0; const f = valueOnExercise(data, t);
        return { ...(x?.method === 'net' ? { withheld: x.withheld, issued: x.issued } : {}), date: t.date, holder: h.name(g?.holderId), grant: g?.label || '', type: g?.optionType || '', shares: n, strike, paid: x?.method === 'net' ? 0 : multiplyMoney(n, strike), fmv: f.value ?? '', spread: f.value === null ? '' : multiplyMoney(n, roundTo(Math.max(0, f.value - strike), 10)), ...(f.note ? { valueNote: f.note } : {}), certificate: c?.label || '' };
      });
    },
  },
  {
    id: 'lapsed', category: 'Equity awards', name: 'Cancelled and lapsing awards', period: false,
    blurb: 'Grants where service ended: unvested options returned to the pool, vested options left and the last day to exercise them.',
    columns: () => [['grant', 'Grant'], ['holder', 'Holder'], ['ended', 'Service ended'], ['cancelled', 'Unvested cancelled'], ['vestedLeft', 'Vested not exercised'], ['deadline', 'Exercise by'], ['status', 'Status']],
    rows(data, o) {
      const { name } = helpers(data); const st = deriveState(data, o.asOf);
      return [...st.grants, ...st.phantoms].filter(g => g.terminatedOn).map(g => { const left = Math.max(0, g.vested - g.exercised); return { grant: g.label, holder: name(g.holderId), ended: g.terminatedOn, cancelled: g.cancelled - g.cashedOut - g.forfeitedVested, vestedLeft: left, deadline: g.windowClosesOn || '', status: !left ? 'Closed' : g.windowLapsed || g.expired ? 'Lapsed' : g.windowClosesOn ? 'Window open' : 'No deadline' }; });
    },
  },
  {
    id: 'offer-acceptance', category: 'Equity awards', name: 'Offer and acceptance status', period: false,
    blurb: 'Every award that was offered: awaiting acceptance, accepted, declined or expired, with the dates.',
    columns: () => OFFER_COLUMNS,
    rows: (data, o) => offerRows(data, o.asOf),
  },
  {
    id: 'exercise-payments', category: 'Equity awards', name: 'Exercise payments and cash-outs', period: true,
    blurb: 'Payments recorded for exercises and cash-outs in the period, with their references.',
    columns: () => PAYMENT_COLUMNS,
    rows: (data, o) => paymentRows(data, o),
  },
  {
    id: 'share-issuance', category: 'Transactions', name: 'Share issuance report', period: true,
    blurb: 'Shares issued in the period, to whom, in which class, at what price, and how they were paid for.',
    columns: () => [['date', 'Date'], ['certificate', 'Certificate'], ['holder', 'Stakeholder'], ['class', 'Class'], ['shares', 'Shares'], ['price', 'Price per share'], ['amount', 'Amount'], ['source', 'Source']],
    rows(data, o) {
      const h = helpers(data);
      // the numbers of the day of issue: a later split changes what is held, not what was issued
      return h.all.allCerts.filter(c => inPeriod(c.date, o) && !/^(transfer from|balance of)/.test(c.source)).sort(byDate).map(c => { const issued = asIssued(c); return { date: c.date, certificate: c.label, holder: h.name(c.holderId), class: h.cls(c.classId), shares: issued.shares, price: issued.price, amount: multiplyMoney(issued.shares, issued.price), source: c.source }; });
    },
  },
  {
    id: 'share-transfer', category: 'Transactions', name: 'Share transfer report', period: true,
    blurb: 'Shares moved between stakeholders, with the certificates cancelled and issued.',
    columns: () => [['date', 'Date'], ['from', 'From'], ['to', 'To'], ['class', 'Class'], ['shares', 'Shares'], ['oldCert', 'Certificate surrendered'], ['newCert', 'Certificate issued']],
    rows(data, o) {
      const h = helpers(data);
      return effectiveLedger(data).filter(t => t.type === 'transfer' && inPeriod(t.date, o)).sort(byDate).map(t => { const c = h.cert(t.certId); const n = h.cert(t.id); return { date: t.date, from: h.name(c?.holderId), to: h.name(t.toHolderId), class: h.cls(c?.classId), shares: t.shares, oldCert: c?.label || '', newCert: n?.label || '' }; });
    },
  },
  {
    id: 'share-cancel', category: 'Transactions', name: 'Share cancellation report', period: true,
    blurb: 'Certificates cancelled directly (not by transfer), with holder, class and shares.',
    columns: () => [['date', 'Date'], ['certificate', 'Certificate'], ['holder', 'Stakeholder'], ['class', 'Class'], ['shares', 'Shares'], ['note', 'Note']],
    rows(data, o) {
      const h = helpers(data);
      return effectiveLedger(data).filter(t => t.type === 'cancel_cert' && inPeriod(t.date, o)).sort(byDate).map(t => { const c = h.cert(t.certId); return { date: t.date, certificate: c?.label || '', holder: h.name(c?.holderId), class: h.cls(c?.classId), shares: c?.shares || 0, note: t.note || '' }; });
    },
  },
  {
    id: 'convertibles', category: 'Transactions', name: 'Convertible issuance report', period: true,
    blurb: 'SAFEs and convertible notes issued in the period with their key terms and whether they have converted.',
    columns: () => [['date', 'Date'], ['label', 'Instrument'], ['kind', 'Type'], ['holder', 'Investor'], ['amount', 'Amount'], ['cap', 'Valuation cap'], ['discount', 'Discount'], ['rate', 'Interest rate'], ['maturity', 'Maturity'], ['status', 'Status']],
    rows(data, o) {
      const h = helpers(data);
      return effectiveLedger(data).filter(t => t.type === 'safe' && inPeriod(t.date, o)).sort(byDate).map(t => { const conv = effectiveLedger(data).find(x => x.type === 'safe_convert' && x.safeId === t.id && x.date <= o.asOf); return { date: t.date, label: t.label, kind: t.kind === 'note' ? 'Convertible note' : 'SAFE', holder: h.name(t.holderId), amount: t.amount, cap: t.cap || '', discount: t.discount || '', rate: t.rate || '', maturity: t.maturity || '', status: conv ? 'Converted ' + conv.date : 'Outstanding' }; });
    },
  },
  {
    id: 'audit', category: 'Others', name: 'Audit activity report', period: true,
    blurb: 'Who recorded each change and when, next to the date the event took effect.',
    columns: () => [['recorded', 'Recorded at'], ['by', 'Recorded by'], ['date', 'Effective date'], ['event', 'Event'], ['note', 'Note']],
    rows(data, o) {
      return [...data.ledger].filter(t => inPeriod((t.recorded || t.date).slice(0, 10), o)).sort((a, b) => (a.recorded || '').localeCompare(b.recorded || '')).map(t => ({ recorded: (t.recorded || '').replace('T', ' ').slice(0, 19), by: t.by || '', date: t.date, event: EVENT[t.type] || t.type, note: t.note || '' }));
    },
  },
  {
    id: 'fmv', category: 'Others', name: '409A value history', period: false,
    blurb: 'Every fair market value on record, the period each one applied to, and the one in force on the chosen date.',
    columns: () => [['date', 'Valuation date'], ['value', 'Value per share'], ['source', 'Source'], ['until', 'Applies until'], ['current', 'In force on date']],
    rows(data, o) {
      const list = [...(data.fmvs || [])].sort(byDate); const cur = fmvAt(data, o.asOf);
      return list.map((f, i) => { const next = list[i + 1]; const exp = addMonths(f.date, 12); const until = next && next.date < exp ? next.date : exp; return { date: f.date, value: f.value, source: f.source || '', until, current: cur && cur.id === f.id ? (cur.valid ? 'Yes' : 'Yes, but stale') : '' }; });
    },
  },
  {
    id: 'pool-balance', category: 'Others', name: 'Equity pool available balance', period: false,
    blurb: 'Each plan reserve: shares reserved, granted, returned from cancellations and still available to grant.',
    columns: () => [['pool', 'Plan'], ['class', 'Class'], ['reserved', 'Reserved'], ['granted', 'Granted'], ['returned', 'Returned'], ['exercised', 'Exercised'], ['available', 'Available'], ['used', '% used']],
    rows(data, o) {
      const { cls } = helpers(data); const st = deriveState(data, o.asOf);
      return st.pools.map(p => { const ex = st.grants.filter(g => g.poolId === p.id).reduce((a, g) => a + g.exercised, 0); return { pool: p.name, class: cls(p.classId), reserved: p.reservedTotal, granted: p.granted, returned: p.returned, exercised: ex, available: p.available, used: p.reservedTotal ? 1 - p.available / p.reservedTotal : 0 }; });
    },
  },
];

/** What an event without a number of shares changed. */
function eventNote(t) {
  if (t.type === 'split') return `${t.numerator} for ${t.denominator}`;
  if (t.type === 'anti_dilution') return `Conversion price ${t.priceBefore} to ${t.priceAfter}`;
  if (t.type === 'reprice') return `New price ${t.strike}: ${t.reason}${t.approvalRef ? ` (approval ${t.approvalRef})` : ''}`;
  return '';
}

export const EVENT = { anti_dilution: 'Conversion price adjusted', split: 'Stock split', convert_class: 'Preferred shares converted', reprice: 'Exercise price changed', repurchase: 'Shares bought back', settle: 'Stock units settled', forfeit: 'Award given up', change_of_control: 'Sale of the company', safe_amend: 'Convertible terms changed', vesting_amend: 'Vesting terms recorded', cash_out: 'Vested units cashed out', performance: 'Performance result', offer: 'Award offer updated', approval: 'Grant approved', correction: 'Entry corrected', holder_merge: 'Stakeholders merged', issue: 'Shares issued', transfer: 'Shares transferred', cancel_cert: 'Certificate cancelled', pool: 'Plan reserve increased', grant: 'Options granted', exercise: 'Options exercised', terminate: 'Service ended', safe: 'Convertible issued', safe_convert: 'Convertible converted' };
function monthKeys(o) { const n = Math.max(1, Math.min(36, +o.months || 12)); const out = []; let m = o.asOf.slice(0, 7); for (let i = 0; i < n; i++) { m = nextMonth(m); out.push(m); } return out; }
function nextMonth(m) { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; }
function prevMonth(m) { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; }
const OFFER_COLUMNS = [
  ['grant', 'Award'], ['holder', 'Holder'], ['units', 'Units'], ['status', 'Status'], ['acceptBy', 'Accept by'],
  ['answered', 'Answered'],
];
const OFFER_WORDS = {
  offered: 'Awaiting acceptance', accepted: 'Accepted', declined: 'Declined', expired: 'Expired',
};

function offerRows(data, asOf) {
  const { name } = helpers(data);
  const state = deriveState(data, asOf);
  return [...state.grants, ...state.phantoms, ...state.rsaAwards].filter((g) => g.offer).map((g) => ({
    grant: g.label, holder: name(g.holderId), units: g.shares,
    status: OFFER_WORDS[offerStatus(g.offer, asOf)] || '', acceptBy: g.offer.expiresOn || '',
    answered: g.offer.decidedOn || '',
  }));
}

/** The kind of a payment row whose amount follows from the value per share. */
export const CASH_OUT_PAID = 'Cash-out, paid by the company';

const PAYMENT_COLUMNS = [
  ['date', 'Date'], ['kind', 'Kind'], ['holder', 'Holder'], ['grant', 'Award'], ['units', 'Units'],
  ['amount', 'Amount'], ['receivedOn', 'Received on'], ['paidOn', 'Paid on'], ['reference', 'Reference'],
];

/** Only what was recorded as paid: an exercise typed in without a payment is in the exercise report. */
function paymentRows(data, options) {
  const { grant, name } = helpers(data);
  return effectiveLedger(data)
    .filter((t) => (t.type === 'cash_out' || (t.type === 'exercise' && t.payment)) && inPeriod(t.date, options))
    .sort(byDate)
    .map((t) => {
      const g = grant(t.grantId);
      return {
        date: t.date, kind: t.type === 'cash_out' ? CASH_OUT_PAID : 'Exercise, paid to the company',
        holder: name(g?.holderId), grant: g?.label || '', units: t.shares ?? t.units,
        amount: t.type === 'cash_out' ? t.amount : t.payment.amount,
        receivedOn: t.payment?.receivedOn || '', paidOn: t.payment?.paidOn || '',
        reference: t.payment?.reference || '',
      };
    });
}

function monthEnd(m) { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); }
function addDays(d, n) { return new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10); }

// Run a report: its columns (all, or the chosen ones in order) and rows.
export function runReport(data, report, opts = {}) {
  const o = { asOf: todayLocal(), months: 12, ...opts };
  const all = report.columns(data, o);
  const cols = o.columns && o.columns.length ? all.filter(([k]) => o.columns.includes(k)) : all;
  return { columns: cols, allColumns: all, rows: report.rows(data, o), options: o };
}
