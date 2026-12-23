// @ts-check
// The OCF transactions for what a holder ends up with: shares issued, awards exercised, settled or forfeited, SAFEs and
// notes, and the marks that let this app read a departure or a vesting schedule back as it was.
import { windowDays, LEAVING_REASONS, DEFAULT_WINDOW_DAYS } from './exerciseWindow.js';
import { asIssued } from './ocfEvents.js';
import { mark, addComments, marksOf } from './ocfMarkers.js';

/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} Held what the replay worked out, and how to write values
 * @property {Row} state the ledger replayed to its end
 * @property {Record<string, Row>} certs every certificate by id
 * @property {(n: number) => object} money
 * @property {(vesting: Row) => (string | undefined)} termsFor the id of the vesting terms for a schedule
 */

const SEC = (/** @type {string} */ id) => 'sec_' + id;

const ACCELERATION = ['acceleration', 'accelPct', 'doubleTriggerWindowMonths', 'preWindowMonths',
  'accelIfNotAssumed'];

/** The acceleration terms of an award or of restricted stock, which OCF has no field for. */
function accelerationMarks(/** @type {Row} */ terms) {
  if (!terms.acceleration || terms.acceleration === 'none') return [];
  return [mark('accel', { terms: Object.fromEntries(ACCELERATION.map((key) => [key, terms[key]])) })];
}

/**
 * The terms of an award OCF cannot state: acceleration, performance conditions and the results recorded for them.
 * @param {Row} grant
 * @param {Row[]} ledger the entries in force up to the date of the file
 * @returns {string[]}
 */
export function awardMarks(grant, ledger) {
  const results = ledger.filter((e) => e.type === 'performance' && e.grantId === grant.id)
    .map(({ date, conditionId, pct }) => ({ date, conditionId, pct }));
  return [
    ...accelerationMarks(grant),
    ...(grant.conditions?.length ? [mark('conditions', { list: grant.conditions })] : []),
    ...(results.length ? [mark('results', { list: results })] : []),
  ];
}

/** The sales of the company, which set off acceleration. */
export function saleMarks(/** @type {Row[]} */ ledger) {
  const sales = ledger.filter((e) => e.type === 'change_of_control')
    .map(({ date, acquirerAssumes }) => ({ date, acquirerAssumes }));
  return sales.length ? [mark('control', { sales })] : [];
}

/**
 * The vesting of a schedule: the OCF terms for other tools, and the exact figures for this one.
 * @param {Row} schedule vestStart, months, cliffMonths, every
 * @param {Held} held
 * @returns {{ vesting_terms_id?: string, comment: string }}
 */
export function vestingOf(schedule, held) {
  const { vestStart, months, cliffMonths, every, before } = schedule;
  const comment = mark('vesting', {
    start: vestStart, months: months || 0, cliff: cliffMonths || 0, every: every || 1, before: before || undefined,
  });
  const id = held.termsFor(schedule);
  return id ? { vesting_terms_id: id, comment } : { comment };
}

/**
 * A certificate as a stock issuance.
 * @param {Row} cert
 * @param {{ id: string, date: string, custom?: string, comments?: string[] }} tx
 * @param {Held} held
 * @returns {Row}
 */
export function stockIssuance(cert, tx, held) {
  const issued = asIssued(cert);
  const item = {
    object_type: 'TX_STOCK_ISSUANCE', id: tx.id, date: tx.date, security_id: SEC(cert.id),
    custom_id: tx.custom || cert.label, stakeholder_id: cert.holderId, stock_class_id: cert.classId,
    share_price: held.money(issued.price || 0), quantity: String(issued.shares),
    ...(cert.poolId ? { stock_plan_id: cert.poolId } : {}), security_law_exemptions: [], stock_legend_ids: [],
  };
  const vesting = cert.restricted ? vestingOf(cert.restricted, held) : null;
  if (vesting?.vesting_terms_id) Object.assign(item, { vesting_terms_id: vesting.vesting_terms_id });
  return addComments(item, ...(tx.comments || []),
    ...(vesting ? [vesting.comment, ...accelerationMarks(cert.restricted)] : []));
}

/**
 * An exercise, a settlement of units or a SAR payment, with the shares it issued.
 * @param {Row} entry an exercise or settle entry
 * @param {Held} held
 * @param {string[]} how comments saying how it was made
 * @returns {Row[]} [] when the entry did not take effect
 */
export function exerciseTransactions(entry, held, how) {
  const cert = held.certs[entry.id];
  const paid = held.state.payouts.find((/** @type {Row} */ p) => p.id === entry.id);
  if (!cert && !paid) return [];
  const exercised = held.state.exercises.find((/** @type {Row} */ x) => x.id === entry.id);
  const units = paid?.units ?? exercised?.units ?? asIssued(cert).shares;
  const sar = paid ? [mark('sar', { fmv: paid.fmv, mode: paid.mode })] : [];
  const exercise = addComments({
    object_type: 'TX_EQUITY_COMPENSATION_EXERCISE', id: 'tx_' + entry.id, date: entry.date,
    security_id: SEC(entry.grantId), quantity: String(units), resulting_security_ids: cert ? [SEC(entry.id)] : [],
  }, ...how, ...sar);
  if (!cert) return [exercise];
  const source = entry.type === 'settle' ? 'Issued on settlement of units' : 'Issued on option exercise';
  return [exercise, stockIssuance(cert, { id: `tx_${entry.id}_iss`, date: entry.date, comments: [source] }, held)];
}

/**
 * Units a holder gave up.
 * @param {Row} entry a forfeit entry
 * @param {Held} held
 * @returns {Row[]} [] when the entry did not take effect
 */
export function forfeitTransactions(entry, held) {
  const done = held.state.forfeits.find((/** @type {Row} */ f) => f.id === entry.id);
  return done ? [{
    object_type: 'TX_EQUITY_COMPENSATION_CANCELLATION', id: 'tx_' + entry.id, date: entry.date,
    security_id: SEC(entry.grantId), quantity: String(done.shares), reason_text: done.reason || 'Forfeited',
  }] : [];
}

/**
 * A SAFE or note on the terms in force: an amendment has no OCF form of its own.
 * @param {Row} entry the safe entry
 * @param {Row} terms the SAFE as replayed
 * @param {(n: number) => object} money
 * @returns {Row}
 */
export function convertibleIssuance(entry, terms, money) {
  const note = entry.kind === 'note';
  const mechanism = {
    type: note ? 'CONVERTIBLE_NOTE_CONVERSION' : 'SAFE_CONVERSION', conversion_mfn: !!entry.mfn,
    ...(terms.cap ? { conversion_valuation_cap: money(terms.cap) } : {}),
    ...(terms.discount ? { conversion_discount: String(terms.discount) } : {}),
    ...(note ? { interest_rates: [{ rate: String(terms.rate || 0) }], compounding_type: 'SIMPLE' } : {}),
  };
  const item = {
    object_type: 'TX_CONVERTIBLE_ISSUANCE', id: 'tx_' + entry.id, date: entry.date, security_id: SEC(entry.id),
    custom_id: entry.label || entry.id, stakeholder_id: entry.holderId, convertible_type: note ? 'NOTE' : 'SAFE',
    investment_amount: money(entry.amount || 0), seniority: 1, security_law_exemptions: [],
    conversion_triggers: [{
      type: 'AUTOMATIC_ON_CONDITION', trigger_id: 'trg_' + entry.id, trigger_condition: 'Equity financing',
      conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', conversion_mechanism: mechanism },
    }],
  };
  return addComments(item, ...(note && entry.maturity ? [mark('note', { maturity: entry.maturity })] : []));
}

/** The exercise windows OCF cannot state (no end, or the reason it has no name for), as a mark. */
export function windowMarks(/** @type {Row} */ data, /** @type {Row} */ grant) {
  const plan = data.pools.find((/** @type {Row} */ p) => p.id === grant.poolId);
  const windows = Object.fromEntries(LEAVING_REASONS.map((reason) => (
    [reason, windowDays([grant.exerciseWindow, plan?.exerciseWindow], reason)])));
  const needed = windows.other !== DEFAULT_WINDOW_DAYS || Object.values(windows).includes(null);
  return needed ? [mark('window', { days: windows })] : [];
}

const left = (/** @type {string} */ on, /** @type {string} */ reason, /** @type {string} */ until) => (
  mark('left', { on, reason, until })
);

/**
 * OCF dates the start of vesting in a transaction of its own, and names warrant cancellations apart.
 * @param {Row[]} transactions changed in place
 */
export function completeTransactions(transactions) {
  const warrants = new Set(transactions.filter((t) => t.object_type === 'TX_WARRANT_ISSUANCE')
    .map((t) => t.security_id));
  const starts = [];
  for (const tx of transactions) {
    if (tx.object_type === 'TX_EQUITY_COMPENSATION_CANCELLATION' && warrants.has(tx.security_id)) {
      tx.object_type = 'TX_WARRANT_CANCELLATION';
    }
    const start = tx.vesting_terms_id && marksOf(tx).vesting?.start;
    if (start && start !== tx.date) {
      starts.push({
        object_type: 'TX_VESTING_START', id: tx.id + '_vs', date: start, security_id: tx.security_id,
        vesting_condition_id: tx.vesting_terms_id + '_start',
      });
    }
  }
  transactions.unshift(...starts);
}

/**
 * Says on each security that its holder's service ended, so that reading the file back ends it again. OCF only has the
 * cancellations a departure caused, and a departure that cancelled nothing would be lost.
 * @param {Row[]} transactions
 * @param {Held} held
 * @param {string} [asOf]
 */
export function markDepartures(transactions, held, asOf = '9999-12-31') {
  const grants = new Map(held.state.grants.map((/** @type {Row} */ g) => [SEC(g.id), g]));
  const stock = new Map(Object.values(held.certs).map((c) => [SEC(c.id), c]));
  for (const tx of transactions) {
    if (!/_ISSUANCE$/.test(tx.object_type)) continue;
    const grant = grants.get(tx.security_id);
    const restricted = stock.get(tx.security_id)?.restricted;
    if (grant?.terminatedOn && grant.terminatedOn <= asOf) {
      // units a later sale speeds up get their own window from that day; one stated last day would end it early
      const sped = !grant.exercisableUntil && grant.accelerated && grant.accelDate > grant.terminatedOn;
      const until = sped ? '' : grant.windowClosesOn || 'none';
      addComments(tx, left(grant.terminatedOn, grant.terminationReason, until));
    } else if (restricted?.terminatedOn && restricted.terminatedOn <= asOf && restricted.terminatedOn >= tx.date) {
      addComments(tx, left(restricted.terminatedOn, restricted.terminationReason, ''));
    }
  }
}
