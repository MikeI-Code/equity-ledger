// Open Cap Table Format (OCF) export (requirement 3.3). Maps the ledger to OCF 1.x JSON files.
// Reference: github.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF. Written from memory of the
// public schema; items marked UNCERTAIN should be validated against the schema before filing.
import { deriveState, awardTypeOf } from './model.js';
import {
  vestingOf, stockIssuance, exerciseTransactions, forfeitTransactions, convertibleIssuance, markDepartures,
  windowMarks, awardMarks, saleMarks, completeTransactions,
} from './ocfHoldings.js';
import { mark, addComments } from './ocfMarkers.js';
import { omissionComments } from './ocfLimits.js';
import {
  lapseTransactions, exerciseWindows, eventTransactions, asIssued, refusalTransactions, securityEntries,
  cancelledByDeparture, departedGrants, sourceCancellations, exerciseComment, compensationOf, repurchaseTransactions,
} from './ocfEvents.js';
import { effectiveLedger } from './corrections.js';

let currency = 'USD'; // the reporting currency of the company being exported
const money = (n) => ({ amount: String(n ?? 0), currency }); // OCF Monetary.amount is a numeric string
const num = (n) => String(n ?? 0);                                 // OCF Numeric is a string
const FILES = { manifest: 'Manifest.ocf.json', stakeholders: 'Stakeholders.ocf.json', classes: 'StockClasses.ocf.json', plans: 'StockPlans.ocf.json', transactions: 'Transactions.ocf.json', valuations: 'Valuations.ocf.json', vesting: 'VestingTerms.ocf.json', legends: 'StockLegendTemplates.ocf.json' };

// Returns { 'Manifest.ocf.json': {...}, 'Stakeholders.ocf.json': {...}, ... } (no zip).
export function toOCF(data, { asOf } = {}) {
  currency = data.company?.currency || 'USD';
  const st = deriveState(data, '9999-12-31');
  const certById = Object.fromEntries(st.allCerts.map(c => [c.id, c]));
  const inForce = deriveState(data, asOf || '9999-12-31'); // SAFE and vesting terms as amended by then
  // the numbers come from the whole history; the vesting of shares is the one on the date of the file
  for (const c of inForce.allCerts) if (certById[c.id]) certById[c.id] = { ...certById[c.id], restricted: c.restricted };
  const clsById = Object.fromEntries(data.classes.map(c => [c.id, c]));
  const planClass = (poolId) => data.pools.find(p => p.id === poolId)?.classId;
  const SEC_ID = (id) => 'sec_' + id; // security ids are prefixed so they never collide with stakeholder/class ids
  const events = securityEntries([...effectiveLedger(data)]).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const dated = events.filter(e => !asOf || e.date <= asOf);
  const tx = [];
  const poolSeen = {};
  const held = { state: st, certs: certById, money, termsFor: (schedule) => (schedule.months ? vtId(schedule) : undefined) };

  // Stakeholders
  const stakeholders = data.stakeholders.map(s => ({
    object_type: 'STAKEHOLDER', id: s.id, name: { legal_name: s.name },
    stakeholder_type: s.type === 'entity' ? 'INSTITUTION' : 'INDIVIDUAL',
    // UNCERTAIN: relationships enum is FOUNDER|EMPLOYEE|ADVISOR|INVESTOR|... ; we map what we recognise.
    current_relationships: ({ founder: 'FOUNDER', employee: 'EMPLOYEE', advisor: 'ADVISOR', investor: 'INVESTOR', executive: 'OFFICER', officer: 'OFFICER', 'international employee': 'EMPLOYEE', 'ex-employee': 'EMPLOYEE' }[s.relationship] ? [({ founder: 'FOUNDER', employee: 'EMPLOYEE', advisor: 'ADVISOR', investor: 'INVESTOR', executive: 'OFFICER', officer: 'OFFICER', 'international employee': 'EMPLOYEE', 'ex-employee': 'EMPLOYEE' })[s.relationship]] : []),
    ...(s.email ? { contact_info: { primary_email: { email_type: 'BUSINESS', email_address: s.email } } } : {}),
  }));

  // Stock classes. UNCERTAIN: initial_shares_authorized is required; board_approval_date optional (omitted).
  const stockClasses = data.classes.map(c => ({
    object_type: 'STOCK_CLASS', id: c.id, name: c.name,
    class_type: c.kind === 'preferred' ? 'PREFERRED' : 'COMMON',
    default_id_prefix: c.prefix || (c.kind === 'common' ? 'CS' : 'PS'),
    initial_shares_authorized: num(c.authorized),
    votes_per_share: num(c.voting === false ? 0 : 1),
    seniority: num(c.seniority || 0),
    ...(c.issuePrice ? { price_per_share: money(c.issuePrice) } : {}),
    ...(c.par ? { par_value: money(c.par) } : {}),
    ...(c.kind === 'preferred' ? { liquidation_preference_multiple: num(c.liqPref || 0) } : {}),
    ...(c.kind === 'preferred' ? { conversion_rights: [{ type: 'STOCK_CLASS_CONVERSION_RIGHT', conversion_mechanism: { type: 'RATIO_CONVERSION', ratio: { numerator: num(c.conversionRatio || 1), denominator: '1' }, conversion_price: money(c.issuePrice || 0), rounding_type: 'NORMAL' }, converts_to_future_round: false }] } : {}),
    // UNCERTAIN: OCF puts liquidation preference on the class as free-form text in 1.0; kept as comments.
    comments: c.kind === 'preferred' ? [`Liquidation preference ${c.liqPref || 0}x, ${c.participating ? 'participating' : 'non-participating'}`] : [],
  }));

  // Stock plans: first pool event = initial reserve, later ones = TX_STOCK_PLAN_POOL_ADJUSTMENT.
  const stockPlans = data.pools.map(p => {
    const first = events.find(e => e.type === 'pool' && e.poolId === p.id);
    return { object_type: 'STOCK_PLAN', id: p.id, plan_name: p.name, board_approval_date: first?.date || data.company?.incorporated, initial_shares_reserved: num(first?.shares || 0), stock_class_ids: [p.classId], ...(p.recycle === false ? { comments: [mark('plan', { recycle: 0 })] } : {}) };
  });

  // Vesting terms, one per distinct schedule. UNCERTAIN: VESTING_TERMS is modelled with a cliff
  // condition and a monthly relative-time condition; "every N months" approximated with period_type MONTHS.
  const vestingTerms = {};
  const vtId = (g) => { const k = `vt_${g.months || 0}_${g.cliffMonths || 0}_${g.every || 1}`; if (!vestingTerms[k]) vestingTerms[k] = vestingTermsObj(k, g); return k; };

  for (const e of events) {
    switch (e.type) {
      case 'issue': {
        const c = certById[e.id]; // exercise-created certs are emitted from the exercise case instead
        const cert = { id: e.id, label: c?.label || e.id, holderId: e.holderId, classId: e.classId, price: e.price, shares: e.shares, poolId: e.poolId, restricted: c?.restricted };
        tx.push(stockIssuance(cert, { id: 'tx_' + e.id, date: e.date, comments: e.note ? [e.note] : [] }, held));
        break;
      }
      case 'transfer': {
        const res = certById[e.id], bal = certById[e.id + '_r'];
        if (!res) break; // the transfer did not take effect
        tx.push({ object_type: 'TX_STOCK_TRANSFER', id: 'tx_' + e.id, date: e.date, security_id: SEC_ID(e.certId), quantity: num(e.shares), resulting_security_ids: [SEC_ID(e.id)], ...(bal ? { balance_security_id: SEC_ID(bal.id) } : {}) });
        // The securities a transfer produces are issued in their own transactions: that is how OCF says who the
        // transferee is (and that the balance stays with the transferor).
        tx.push({ object_type: 'TX_STOCK_ISSUANCE', id: 'tx_' + e.id + '_iss', date: e.date, security_id: SEC_ID(e.id), custom_id: res.label, stakeholder_id: res.holderId, stock_class_id: res.classId, share_price: money(asIssued(res).price || 0), quantity: num(asIssued(res).shares), security_law_exemptions: [], stock_legend_ids: [], comments: ['Issued on transfer'] });
        if (bal) tx.push({ object_type: 'TX_STOCK_ISSUANCE', id: 'tx_' + e.id + '_bal', date: e.date, security_id: SEC_ID(bal.id), custom_id: bal.label, stakeholder_id: bal.holderId, stock_class_id: bal.classId, share_price: money(asIssued(bal).price || 0), quantity: num(asIssued(bal).shares), security_law_exemptions: [], stock_legend_ids: [], comments: ['Balance after transfer'] });
        break;
      }
      case 'cancel_cert': {
        const c = certById[e.certId];
        tx.push({ object_type: 'TX_STOCK_CANCELLATION', id: 'tx_' + e.id, date: e.date, security_id: SEC_ID(e.certId), quantity: num(c?.shares || e.shares || 0), reason_text: e.note || 'Certificate cancelled' });
        break;
      }
      case 'pool': {
        if (poolSeen[e.poolId]) tx.push({ object_type: 'TX_STOCK_PLAN_POOL_ADJUSTMENT', id: 'tx_' + e.id, date: e.date, stock_plan_id: e.poolId, shares_reserved: num(poolTotal(data, events, e)) });
        poolSeen[e.poolId] = true;
        break;
      }
      case 'grant': {
        const award = awardTypeOf(e);
        // restricted stock is shares from the day it is granted, so OCF knows it as a stock issuance
        if (award === 'RSA') { if (certById[e.id]) tx.push(stockIssuance(certById[e.id], { id: 'tx_' + e.id, date: e.date, custom: e.label, comments: ['Restricted stock award', mark('rsa')] }, held)); break; }
        const warrant = award === 'WARRANT';
        const vesting = vestingOf({ vestStart: e.vestStart || e.date, months: e.months, cliffMonths: e.cliffMonths, every: e.every }, held);
        const terms = vesting.vesting_terms_id ? { vesting_terms_id: vesting.vesting_terms_id } : {};
        const common = { id: 'tx_' + e.id, date: e.date, security_id: SEC_ID(e.id), custom_id: e.label || e.id, stakeholder_id: e.holderId, quantity: num(e.shares), ...(e.poolId ? { stock_plan_id: e.poolId } : {}), ...terms, security_law_exemptions: [] };
        const issuance = warrant
          ? { object_type: 'TX_WARRANT_ISSUANCE', ...common, ...(e.classId ? { stock_class_id: e.classId } : {}), exercise_price: money(e.strike || 0), purchase_price: money(0), exercise_triggers: [], warrant_expiration_date: e.expiresOn || null }
          : { object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE', ...common, ...(e.allowEarlyExercise ? { early_exercisable: true } : {}), ...compensationOf({ ...e, awardType: award }, money), stock_class_id: e.classId || planClass(e.poolId), expiration_date: e.expiresOn || null, termination_exercise_windows: exerciseWindows(data, e) };
        tx.push(addComments(issuance, vesting.comment, ...windowMarks(data, e), ...awardMarks(e, dated)));
        break;
      }
      case 'exercise': case 'settle': {
        const done = st.exercises.find(x => x.id === e.id);
        const made = exerciseTransactions(e, held, exerciseComment(done, e.withheldToPool).comments || []);
        if (made[0] && awardTypeOf(events.find(x => x.id === e.grantId) || {}) === 'WARRANT') made[0].object_type = 'TX_WARRANT_EXERCISE';
        tx.push(...made);
        break;
      }
      case 'forfeit': {
        tx.push(...forfeitTransactions(e, held));
        break;
      }
      case 'terminate': {
        for (const one of departedGrants(data, events, e)) {
          const g = events.find(x => x.type === 'grant' && x.id === one.grantId);
          if (!g) continue;
          const gone = cancelledByDeparture(data, one, asOf);
          const id = e.grantId ? 'tx_' + e.id : `tx_${e.id}_${g.id}`;
          if (gone.units > 0) tx.push({ object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', id, date: gone.date, security_id: SEC_ID(g.id), quantity: num(gone.units), reason_text: 'Service ended: unvested options cancelled', comments: [mark('derived', { by: 'departure' })] });
        }
        break;
      }
      case 'safe': {
        tx.push(convertibleIssuance(e, inForce.safes.find(x => x.id === e.id) || e, money));
        break;
      }
      case 'safe_convert': {
        const ledger = effectiveLedger(data);
        const res = ledger.find(x => x.type === 'issue' && x.safeId === e.safeId && x.date === e.date)
          || ledger.find(x => x.type === 'issue' && x.source === 'SAFE conversion' && x.date === e.date && x.shares === e.shares);
        tx.push({ object_type: 'TX_CONVERTIBLE_CONVERSION', id: 'tx_' + e.id, date: e.date, security_id: SEC_ID(e.safeId), resulting_security_ids: res ? [SEC_ID(res.id)] : [] });
        break;
      }
      case 'repurchase': {
        tx.push(...sourceCancellations(data, e, certById[e.certId]?.earlyFrom, asOf));
        tx.push(...repurchaseTransactions(e, { certs: certById, repurchases: st.repurchases, offers: data.tenderOffers }, currency));
        break;
      }
      case 'split': case 'reprice': case 'convert_class': case 'cash_out': case 'anti_dilution':
        // replayed up to this entry, not to its date: two changes can share a day
        tx.push(...eventTransactions(e, { certs: certById, classes: deriveState({ ...data, ledger: events.slice(0, events.indexOf(e) + 1) }, e.date).classes }, currency));
        break;
      case 'performance': {
        const missed = (id) => deriveState({ ...data, ledger: effectiveLedger(data).filter(x => x.id !== id) }, e.date).grants.find(x => x.id === e.grantId)?.cancelled || 0;
        const gone = (deriveState(data, e.date).grants.find(x => x.id === e.grantId)?.cancelled || 0) - missed(e.id);
        if (gone > 0) tx.push({ object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', id: 'tx_' + e.id, date: e.date, security_id: SEC_ID(e.grantId), quantity: num(gone), reason_text: 'Performance condition not met', comments: [mark('derived', { by: 'performance' })] });
        break;
      }
      // What has no case here (safe_amend, approval, offer, ...) is named in the issuer comments (ocfLimits.js).
    }
  }
  tx.push(...lapseTransactions(data, asOf), ...refusalTransactions(data, asOf));
  if (asOf) for (let i = tx.length - 1; i >= 0; i--) if (tx[i].date > asOf) tx.splice(i, 1);
  markDepartures(tx, held, asOf);
  completeTransactions(tx);

  // Valuations from data.fmvs. Board determinations and internal estimates are not 409A valuations, so they are not exported as one. UNCERTAIN: valuation_type '409A'; stock_class_id should be the common class.
  const common = data.classes.find(c => c.kind === 'common');
  const valuations = (data.fmvs || []).filter(v => v.type !== 'board' && v.type !== 'internal').map(v => ({ object_type: 'VALUATION', id: v.id, provider: v.source || undefined, effective_date: v.date, price_per_share: money(v.value), stock_class_id: common?.id, valuation_type: '409A' }));

  const files = {};
  const wrap = (file_type, items) => ({ file_type, items });
  const issuer = { id: 'issuer_1', legal_name: data.company.name, country_of_formation: 'US', ...(data.company.incorporated ? { formation_date: data.company.incorporated } : {}), ...(data.company.state ? { country_subdivision_of_formation: data.company.state === 'Delaware' ? 'US-DE' : data.company.state } : {}) };
  addComments(issuer, ...omissionComments(data, asOf), ...saleMarks(dated));
  const manifest = { file_type: 'OCF_MANIFEST_FILE', ocf_version: '1.0.0', schema_version: '1.0.0', generated_by: 'Equity Ledger', issuer, as_of: asOf || undefined, stakeholders_files: [{ filepath: FILES.stakeholders }], stock_classes_files: [{ filepath: FILES.classes }], stock_plans_files: [{ filepath: FILES.plans }], transactions_files: [{ filepath: FILES.transactions }] };
  files[FILES.stakeholders] = wrap('OCF_STAKEHOLDERS_FILE', stakeholders);
  files[FILES.classes] = wrap('OCF_STOCK_CLASSES_FILE', stockClasses);
  files[FILES.plans] = wrap('OCF_STOCK_PLANS_FILE', stockPlans);
  files[FILES.transactions] = wrap('OCF_TRANSACTIONS_FILE', tx);
  if (Object.keys(vestingTerms).length) { files[FILES.vesting] = wrap('OCF_VESTING_TERMS_FILE', Object.values(vestingTerms)); manifest.vesting_terms_files = [{ filepath: FILES.vesting }]; }
  if (valuations.length) { files[FILES.valuations] = wrap('OCF_VALUATIONS_FILE', valuations); manifest.valuations_files = [{ filepath: FILES.valuations }]; }
  // StockLegendTemplates: optional; no legends are tracked, so the file is omitted.
  return { [FILES.manifest]: manifest, ...files };
}

function poolTotal(data, events, e) { // the plan's reserve just after event e (for pool adjustments)
  const upTo = events.slice(0, events.indexOf(e) + 1);
  // a split restates the reserve, so the entries no longer add up to it
  if (upTo.some(x => x.type === 'split')) {
    return deriveState({ ...data, ledger: upTo }, e.date).pools.find(p => p.id === e.poolId)?.reservedTotal || 0;
  }
  return upTo.filter(x => x.type === 'pool' && x.poolId === e.poolId).reduce((a, x) => a + x.shares, 0);
}

function vestingTermsObj(id, g) {
  const months = g.months || 0, cliff = g.cliffMonths || 0, every = g.every || 1;
  const conditions = []; const graded = [];
  if (cliff) { conditions.push({ id: id + '_cliff', description: `${cliff}-month cliff`, portion: { numerator: num(cliff), denominator: num(months), remainder: false }, trigger: { type: 'VESTING_SCHEDULE_RELATIVE', period: { type: 'MONTHS', length: cliff, occurrences: 1, cliff_installment: 0 }, relative_to_condition_id: id + '_start' }, next_condition_ids: [id + '_monthly'] }); }
  conditions.unshift({ id: id + '_start', description: 'Vesting commencement', trigger: { type: 'VESTING_START_DATE' }, quantity: '0', next_condition_ids: [cliff ? id + '_cliff' : id + '_monthly'] });
  conditions.push({ id: id + '_monthly', description: `Every ${every} month(s) over ${months} months`, portion: { numerator: num(every), denominator: num(months), remainder: true }, trigger: { type: 'VESTING_SCHEDULE_RELATIVE', period: { type: 'MONTHS', length: every, occurrences: Math.max(1, Math.floor((months - cliff) / every)), cliff_installment: 0 }, relative_to_condition_id: cliff ? id + '_cliff' : id + '_start' }, next_condition_ids: [] });
  // UNCERTAIN: exact portion/cliff modelling differs between OCF versions; this is a best-effort description.
  return { object_type: 'VESTING_TERMS', id, name: `${months}-month vesting${cliff ? `, ${cliff}-month cliff` : ''}, every ${every} month${every === 1 ? '' : 's'}`, description: 'Time-based vesting', allocation_type: 'CUMULATIVE_ROUNDING', vesting_conditions: conditions };
}

// Trigger a browser download of one JSON document: { "Manifest.ocf.json": {...}, ... }.
export function downloadOCF(data, opts) {
  const bundle = toOCF(data, opts);
  const name = (data.company?.name || 'company').replace(/[^\w-]+/g, '-').toLowerCase() + '-ocf.json';
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return name;
}
