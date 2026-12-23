// @ts-check
// Each award as the expense reports need it: its vesting tranches and the events that change its cost, all in the
// units of its grant day, so that a later stock split does not look like a change.
import { accelerationAmount, addDays, awardTypeOf, deriveState, vestingSchedule, addMonths } from './model.js';
import { effectiveLedger } from './corrections.js';
import { splitFactor } from './equityEvents.js';
import { conditionUnits, timeOnly } from './awardEvents.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').ExpenseAward} Award */
/** @typedef {Record<string, any>} Row */

const END = '9999-12-31';

/** The tranches that vest with time, as first granted. */
function timeTranches(/** @type {Row} */ entry) {
  const time = entry.conditions?.length ? timeOnly(entry) : entry;
  if (!(time.shares > 0)) return [];
  const start = entry.vestStart || entry.date;
  const rows = vestingSchedule(/** @type {any} */ ({ ...time, vestStart: start, terminatedOn: null }))
    .map((r) => ({ date: r.date, units: r.shares }));
  const left = time.shares - rows.reduce((sum, r) => sum + r.units, 0);
  // what the schedule does not reach vests at its end; an award with no schedule vests at once
  if (left > 0) rows.push({ date: entry.months ? addMonths(start, +entry.months) : entry.date, units: left });
  return rows;
}

/** Whether a departure entry ends service for an award. */
const ends = (/** @type {Row} */ e, /** @type {Row} */ award, /** @type {string | undefined} */ certId) => (
  e.grantId === award.id || certId === award.id
  || (!e.grantId && !e.certId && e.holderId === award.holderId && e.date >= award.date)
);

/** @type {Record<string, (e: Row, units: (n: number | undefined | null) => number) => Row>} */
const OWN_EVENTS = {
  forfeit: (e, units) => ({ type: 'forfeit', units: units(e.shares), entryId: e.id }),
  performance: (e) => ({ type: 'outcome', conditionId: e.conditionId, pct: e.pct, entryId: e.id }),
  exercise: (e, units) => ({ type: 'exercise', units: units(e.shares), early: !!e.early }),
  settle: (e, units) => ({ type: 'exercise', units: units(e.shares) }),
  cash_out: (e, units) => ({ type: 'cashout', units: units(e.units), amount: +e.amount, dayUnits: e.units }),
  reprice: (e) => ({ type: 'reprice', strike: +e.strike, entryId: e.id }),
};

/** The ledger entries that change what an award costs, apart from offers and sales of the company. */
function eventsOf(/** @type {Row[]} */ ledger, /** @type {Row} */ award, /** @type {(d: string) => number} */ factor,
  /** @type {Map<string, string>} */ boughtEarly) {
  const events = /** @type {Row[]} */ ([]);
  let ended = false;
  for (const e of ledger) {
    const units = (/** @type {number | undefined | null} */ n) => (n == null ? Infinity : n / factor(e.date));
    // a repurchase names a certificate; shares bought early belong to the award they were exercised from
    const certId = e.type === 'repurchase' ? boughtEarly.get(e.certId) || e.certId : e.certId;
    if ((e.type === 'terminate' || (e.type === 'repurchase' && e.terminated)) && !ended && ends(e, award, certId)) {
      ended = true;
      // a repurchase's `reason` is free text; why the person left is its terminationReason, as the ledger reads it
      const why = e.type === 'repurchase' ? e.terminationReason : e.reason;
      events.push({ type: 'terminate', date: e.date, reason: why || 'other' });
    } else if (e.type === 'repurchase' && certId === award.id && !e.terminated) {
      events.push({ type: 'forfeit', date: e.date, units: units(e.shares), entryId: e.id, byCompany: true });
    } else if (e.grantId === award.id && Object.hasOwn(OWN_EVENTS, e.type)) {
      events.push({ ...OWN_EVENTS[e.type](e, units), date: e.date });
    }
  }
  return events;
}

/** The day an offer was turned down or ran out, or ''. */
function refusedOn(/** @type {Row | undefined} */ held, /** @type {Row} */ entry) {
  const offer = held?.offer;
  if (offer?.status === 'declined') return offer.decidedOn || entry.date;
  return offer?.status === 'offered' && offer.expiresOn ? addDays(offer.expiresOn, 1) : '';
}

/** Why an award is left out of the reports, or ''. */
function exclusion(/** @type {Row} */ entry, /** @type {string} */ type) {
  if (type === 'PHANTOM' || (type === 'SAR' && entry.settleIn !== 'shares')) return 'cash_settled';
  return type === 'WARRANT' ? 'warrant' : '';
}

/**
 * Every award granted in the ledger, and how many restricted share issues (not awards) are left out.
 * @param {CompanyData} data
 * @returns {{ awards: Award[], otherRestricted: number }}
 */
export function expenseAwards(data) {
  const ledger = /** @type {Row[]} */ ([...effectiveLedger(data)])
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const state = deriveState(data, END);
  const held = new Map([...state.grants, ...state.phantoms, ...state.rsaAwards].map((g) => [g.id, g]));
  const boughtEarly = new Map(state.allCerts.flatMap((c) => (c.earlyFrom ? [[c.id, c.earlyFrom]] : [])));
  const common = data.classes.find((c) => c.kind === 'common')?.id;
  const awards = ledger.filter((e) => e.type === 'grant').map((entry) => {
    const type = awardTypeOf(entry);
    const classId = entry.classId || data.pools.find((p) => p.id === entry.poolId)?.classId || common;
    const factor = (/** @type {string} */ date) => splitFactor(data, entry.date, date, classId);
    const base = {
      id: entry.id, label: entry.label || entry.id, holderId: entry.holderId, type, date: entry.date,
      start: entry.vestStart || entry.date, shares: entry.shares, strike: +entry.strike || 0,
      expires: entry.expiresOn || addMonths(entry.date, 120), excluded: exclusion(entry, type), classId,
    };
    const events = eventsOf(ledger, base, factor, boughtEarly);
    const refused = refusedOn(held.get(entry.id), entry);
    if (refused) events.push({ type: 'refused', date: refused });
    const departed = events.find((e) => e.type === 'terminate');
    const sped = accelerationAmount({
      ...entry, vestStart: base.start, terminatedOn: departed?.date || null, terminationReason: departed?.reason,
    }, END, state.changesOfControl);
    if (sped.amount > 0 && sped.date) events.push({ type: 'accelerate', date: sped.date, units: sped.amount });
    events.sort((a, b) => a.date.localeCompare(b.date));
    const conditions = (entry.conditions || []).map((/** @type {Row} */ c) => ({
      id: c.id, name: c.name, kind: c.kind, due: c.due, units: conditionUnits(c, entry.shares),
    }));
    return /** @type {Award} */ ({ ...base, tranches: timeTranches(entry), conditions, events, factor });
  });
  const otherRestricted = ledger.filter((e) => e.type === 'issue' && (e.restricted || +e.vesting?.months > 0)).length;
  return { awards, otherRestricted };
}
