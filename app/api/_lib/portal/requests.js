// @ts-check
// Exercise and cash-out requests on a server that can read the company's records. Every step is checked against those
// records as they are now. The admin's app writes the ledger entry; a request is completed only once that entry is
// found in the saved records, so the server never says shares were issued when the ledger does not. The app records
// payments only: nothing here moves money.
import { deriveState, fmvAt, todayLocal } from '../../../src/model.js';
import { termsChangedSince } from '../../../src/offerTerms.js';
import { sameHolder } from '../../../src/corrections.js';
import {
  EXERCISE_TYPES, cashOutBar, earlyRule, election83bDue, exerciseSettings, payoutPerUnit, paymentDeadline,
  taxEstimate, unitsHeld,
} from '../../../src/exerciseTerms.js';
import { netWithheld } from '../../../src/awardEvents.js';
import { multiplyMoney } from '../../../src/money.js';
import { companyDocument } from './companyDocuments.js';
import { newId, randomToken, sha256 } from './crypto.js';
import { acceptedOffers } from './acceptedOffers.js';
import { tellNotices, withNotices } from './outbox.js';
import { canMove, requestKind } from './requestStates.js';
import { PortalError, inScope } from './service.js';

/** @typedef {Record<string, any>} Row */

/**
 * @typedef {object} RequestContext
 * @property {any} store the portal store
 * @property {Row} data the company's records, normalised
 * @property {string} companyId
 * @property {number} now
 * @property {{ accounts: any, keys: any, companyId: string }} [company] receipts and the company's own documents
 * @property {Record<string, any>} [events] passed on to listeners
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const bad = (/** @type {string} */ message, code = 'invalid_request') => new PortalError(400, code, message);
const conflict = (/** @type {string} */ message, /** @type {string} */ code) => new PortalError(409, code, message);
const notFound = () => new PortalError(404, 'not_found', 'Request not found.');
const clip = (/** @type {unknown} */ value, /** @type {number} */ size) => String(value ?? '').trim().slice(0, size);
export const todayOf = (/** @type {{ now: number }} */ ctx) => todayLocal(new Date(ctx.now));
const stateOn = (/** @type {Pick<RequestContext, 'data'>} */ ctx, /** @type {string} */ date) => /** @type {Row} */ (
  deriveState(/** @type {any} */ (ctx.data), date)
);
const planOf = (/** @type {RequestContext} */ ctx, /** @type {Row} */ g) => (
  /** @type {Row[]} */ (ctx.data.pools || []).find((p) => p.id === g.poolId)
);
const holderName = (/** @type {RequestContext} */ ctx, /** @type {string} */ id) => String(
  /** @type {Row[]} */ (ctx.data.stakeholders).find((s) => s.id === id)?.name || '',
);

/** The company's exercise and cash-out rows, whichever flow made them. */
async function companyRows(/** @type {RequestContext} */ ctx) {
  const rows = /** @type {Row[]} */ (await ctx.store.list('requests'));
  return rows.map((r) => r.value)
    .filter((r) => ['exercise', 'cashout'].includes(requestKind(r)) && inScope(r, { companyId: ctx.companyId }));
}
// rows stay under the id they were written with, so a merged person has them under more than one
async function holderRows(/** @type {RequestContext} */ ctx, /** @type {string} */ holderId) {
  const ids = [...sameHolder(ctx.data, holderId)];
  const found = await Promise.all(ids.map((id) => ctx.store.list('requests', { holderId: id })));
  return /** @type {Row[]} */ (found.flat()).map((r) => r.value)
    .filter((r) => ['exercise', 'cashout'].includes(requestKind(r)) && theirs(ctx, r, holderId));
}
/** A merge is one company's word about its own records: a row of another company is never part of it. */
const theirs = (/** @type {RequestContext} */ ctx, /** @type {Row} */ r, /** @type {string} */ holderId) => (
  inScope(r, { companyId: ctx.companyId }) || (!r.companyId && r.holderId === holderId)
);

/** A notice about a request, to be written with the change it tells of. The data holds ids, dates and counts only. */
const notice = (/** @type {RequestContext} */ ctx, /** @type {any} */ kind, /** @type {Row} */ row,
  /** @type {Record<string, any>} */ data = {}) => ({
  kind, companyId: ctx.companyId, holderId: row.holderId, subject: row.id,
  data: { grantId: row.grantId, shares: row.shares, ...data }, at: ctx.now,
});
const cancelledNotice = (/** @type {RequestContext} */ ctx, /** @type {Row} */ row,
  /** @type {string} */ reason) => (
  requestKind(row) === 'cashout' ? notice(ctx, 'cashout.decided', row, { status: 'cancelled' })
    : notice(ctx, 'exercise.cancelled', row, { reason })
);

/**
 * Changes a row only if nobody else has since it was read, writing what there is to tell in the same write, and then
 * tells it.
 */
async function move(/** @type {{ store: any, events?: Record<string, any> }} */ ctx, /** @type {Row} */ row,
  /** @type {Row} */ changes, /** @type {import('./outbox.js').Pending[]} */ notices = []) {
  if (changes.status && changes.status !== row.status && !canMove(row.status, changes.status)) {
    throw conflict(`This request is ${row.status.replace('_', ' ')}.`, 'not_allowed');
  }
  const next = withNotices({ ...row, ...changes, rev: (row.rev || 0) + 1 }, notices);
  if (!await ctx.store.replaceIf('requests', row.id, row, next, { holderId: row.holderId })) {
    throw conflict('This request changed meanwhile. Reload and try again.', 'changed');
  }
  return tellNotices(ctx, next);
}

/** Who decided, as the audit log takes it: a user id, or nobody when the shared admin token was used. */
export const actor = (/** @type {string} */ by) => (
  by === 'admin token' ? { userId: null, via: by } : { userId: by, via: undefined }
);

/** Writes a decision to the company's audit log. Ids only: what was paid and by whom stays on the request. */
async function audit(/** @type {RequestContext} */ ctx, /** @type {string} */ by, /** @type {string} */ action,
  /** @type {Row} */ row) {
  const { userId, via } = actor(by);
  await ctx.company?.accounts.addAudit({
    companyId: ctx.companyId, userId, action: `request.${action}`, at: ctx.now,
    detail: { requestId: row.id, ...(via ? { via } : {}) },
  });
}

// ---------- what a holder may ask for ----------
/** The holder's own award, merged records included. */
function ownAward(/** @type {Pick<RequestContext, 'data'>} */ ctx, /** @type {Row} */ state,
  /** @type {string} */ holderId, /** @type {string} */ grantId) {
  const ids = sameHolder(ctx.data, holderId);
  return /** @type {Row[]} */ ([...state.grants, ...state.phantoms]).find((g) => g.id === grantId
    && ids.has(g.holderId));
}

const accepted = (/** @type {Row} */ g) => ['', undefined, 'accepted'].includes(g.offerStatus);
const wholeUnits = (/** @type {unknown} */ value) => {
  const units = Number(value);
  if (!Number.isInteger(units) || units < 1) throw bad('Enter a whole number of units.');
  return units;
};

/** How many units an award still allows for a kind of request. */
function room(/** @type {Row} */ g, /** @type {Row[]} */ rows, /** @type {boolean} */ early) {
  const limit = early ? g.outstanding : g.exercisable;
  return g.expired ? 0 : Math.max(0, limit - unitsHeld(rows, g.id));
}

/** The number of shares a net exercise keeps back, refused when nothing would be left to issue. */
function netTerms(/** @type {RequestContext} */ ctx, /** @type {Row} */ g, /** @type {number} */ units) {
  if (!exerciseSettings(ctx.data).netAllowed) throw bad('The company does not offer net exercise.');
  const fmv = fmvAt(/** @type {any} */ (ctx.data), todayOf(ctx));
  if (!fmv?.valid || !(fmv.value > g.strike)) {
    throw bad('A net exercise needs a current value per share above your exercise price.');
  }
  const withheld = netWithheld(units, g.strike, fmv.value);
  if (withheld >= units) throw bad('Nothing would be left to issue. Choose more units, or pay in cash.');
  return { valuePerShare: fmv.value, withheldShares: withheld, issuedShares: units - withheld };
}

/** What would be signed for an exercise, from the records today. */
function exerciseOf(/** @type {RequestContext} */ ctx, /** @type {Row} */ g, /** @type {Row} */ ask,
  /** @type {number} */ vestedFree) {
  const units = wholeUnits(ask.shares);
  if (!EXERCISE_TYPES.includes(g.awardType) || !accepted(g)) throw bad('This award cannot be exercised online.');
  if (g.windowClosesOn && todayOf(ctx) > g.windowClosesOn) {
    throw conflict(`The exercise window for this award closed on ${g.windowClosesOn}.`, 'window_closed');
  }
  if (g.expired) throw conflict('This award has expired.', 'expired');
  const method = ask.method === 'net' ? 'net' : 'cash';
  if (ask.early && !earlyRule(g, planOf(ctx, g))) throw bad('This award cannot be exercised before it vests.');
  // it is an early exercise only when it takes units that have not vested: only those need an 83(b) election
  const early = !!ask.early && units > vestedFree;
  if (early && method === 'net') throw bad('An early exercise is paid in cash.');
  const net = method === 'net' ? netTerms(ctx, g, units) : {};
  return {
    kind: 'exercise', grantNumber: g.label || '', awardType: g.awardType, units, pricePerUnit: g.strike || 0,
    totalPrice: multiplyMoney(units, g.strike || 0), method, early,
    amountDue: method === 'net' ? 0 : multiplyMoney(units, g.strike || 0), ...net,
  };
}

/** What would be signed for a cash-out, from the records and the company's window today. */
function cashOutOf(/** @type {RequestContext} */ ctx, /** @type {Row} */ g, /** @type {Row} */ ask) {
  const units = wholeUnits(ask.shares);
  const settings = exerciseSettings(ctx.data);
  const why = cashOutBar(g, settings, todayOf(ctx));
  if (why) throw conflict(why, 'not_eligible');
  const pricePerShare = settings.cashOut?.pricePerShare || 0;
  const paidPerUnit = payoutPerUnit(g, pricePerShare);
  return {
    kind: 'cashout', grantNumber: g.label || '', awardType: g.awardType, units, pricePerShare,
    exercisePrice: ['RSU', 'PHANTOM'].includes(g.awardType) ? 0 : g.strike || 0, paidPerUnit,
    amount: multiplyMoney(units, paidPerUnit),
  };
}

const hashOf = (/** @type {Row} */ terms) => sha256(JSON.stringify(terms));

/** The terms, the units available and the estimate for what a holder wants to ask. */
async function priced(/** @type {RequestContext} */ ctx, /** @type {Row} */ session, /** @type {Row} */ ask) {
  const state = stateOn(ctx, todayOf(ctx));
  const g = ownAward(ctx, state, session.holderId, String(ask.grantId));
  if (!g) throw new PortalError(404, 'not_found', 'That award was not found.');
  const cash = ask.kind === 'cashout';
  const rows = await companyRows(ctx);
  const own = cash ? cashOutOf(ctx, g, ask) : exerciseOf(ctx, g, ask, room(g, rows, false));
  const available = room(g, rows, 'early' in own && !!own.early);
  if (own.units > available) {
    throw bad(available ? `You can ask for up to ${available} units now.` : 'There is nothing left to ask for.');
  }
  const agreement = cash ? null : await companyDocument(ctx.company, ctx.data, 'exercise_agreement', {
    recordId: g.id, today: todayOf(ctx),
    inputs: { date: todayOf(ctx), shares: own.units, early: 'early' in own && !!own.early },
  });
  const terms = {
    company: ctx.data.company?.name || '', holder: holderName(ctx, g.holderId), ...own,
    ...(agreement ? { agreement } : {}),
  };
  const fmv = fmvAt(/** @type {any} */ (ctx.data), todayOf(ctx));
  const estimate = cash ? { kind: 'none' } : taxEstimate({
    type: g.awardType, units: own.units, strike: g.strike || 0, fmv: fmv?.valid ? fmv.value : 0,
    rates: exerciseSettings(ctx.data).taxRates,
  });
  return {
    g, terms, termsHash: hashOf(terms), estimate,
    ...('early' in own && own.early ? { electionDueIfToday: election83bDue(todayOf(ctx)) } : {}),
  };
}

/**
 * What the holder reads before signing.
 * @param {RequestContext} ctx
 * @param {Row} session
 * @param {Row} ask grantId, shares, kind, method, early
 */
export async function quoteRequest(ctx, session, ask) {
  const { g, ...quote } = await priced(ctx, session, ask);
  return { ...quote, grantId: g.id };
}

/**
 * Takes a signed request.
 * @param {RequestContext} ctx
 * @param {Row} session
 * @param {Row} ask the quote's choices, the typed name and the hash of the terms read
 * @returns {Promise<{ row: Row, repeated: boolean }>} repeated: this was asked already and is still waiting
 */
export async function createRequest(ctx, session, ask) {
  // a second press of the button: it would ask the holder to pay twice. Looked for before the units are counted,
  // since the first may have taken the last of them.
  const waiting = (await holderRows(ctx, session.holderId)).find((r) => r.companyId === ctx.companyId
    && r.status === 'pending' && r.grantId === ask.grantId && r.signed?.termsHash === ask.termsHash);
  if (waiting) return { row: waiting, repeated: true };
  const { g, terms, termsHash, estimate } = await priced(ctx, session, ask);
  if (ask.termsHash !== termsHash) {
    throw conflict('The terms have changed. Read them again before you sign.', 'terms_changed');
  }
  const unready = /** @type {Row} */ (terms).agreement?.problem;
  if (unready) throw conflict(unready, 'document_not_ready');
  const name = clip(ask.name, 200);
  if (!name) throw bad('Type your full name to sign.');
  const cash = terms.kind === 'cashout';
  const prefix = cash ? 'cr' : 'xr';
  const row = {
    id: newId(prefix), kind: terms.kind, tracked: true, rev: 0, status: 'pending', companyId: ctx.companyId,
    holderId: session.holderId, holderName: terms.holder, grantId: g.id, grantLabel: terms.grantNumber,
    awardType: terms.awardType, shares: terms.units, strike: g.strike || 0,
    cost: 'amount' in terms ? terms.amount : terms.amountDue, method: 'method' in terms ? terms.method : 'cash',
    early: 'early' in terms && !!terms.early, estimate,
    reference: (cash ? 'CO-' : 'EX-') + randomToken(8).replace(/[^A-Za-z0-9]/g, 'X').slice(0, 8).toUpperCase(),
    signed: { name, email: session.email, at: new Date(ctx.now).toISOString(), terms, termsHash },
    note: clip(ask.note, 500), createdAt: ctx.now, decidedAt: null, decisionNote: '', ledgerEntryId: null,
  };
  const asked = withNotices(row, [notice(ctx, cash ? 'cashout.requested' : 'exercise.requested', row)]);
  await ctx.store.put('requests', row.id, asked, { holderId: row.holderId });
  return { row: await tellNotices(ctx, asked), repeated: false };
}

// ---------- the ledger ----------
/** The id of the entry a request is recorded as. One per request, so it cannot be written twice. */
export const requestEntryId = (/** @type {Row} */ row) => row.ledgerEntryId || `tx_${row.id}`;

/** Whether the saved records hold this request's entry. */
function isSaved(/** @type {RequestContext} */ ctx, /** @type {Row} */ row) {
  const type = requestKind(row) === 'cashout' ? 'cash_out' : 'exercise';
  return /** @type {Row[]} */ (ctx.data.ledger).some((e) => e.id === requestEntryId(row) && e.type === type
    && e.grantId === row.grantId && (e.shares ?? e.units) === row.shares);
}

/** Completes a request whose entry is saved. Returns the row as it now is. */
async function settle(/** @type {RequestContext} */ ctx, /** @type {Row} */ row) {
  // the ledger decides: an entry that reaches the records late still counts, even if the confirmation was undone
  if (!row.tracked || row.status === 'pending' || !canMove(row.status, 'completed') || !isSaved(ctx, row)) return row;
  const saved = /** @type {Row[]} */ (ctx.data.ledger).find((e) => e.id === requestEntryId(row));
  const electionDue = row.early ? election83bDue(String(saved?.date)) : '';
  const told = requestKind(row) === 'cashout' ? notice(ctx, 'cashout.decided', row, { status: 'completed' })
    : notice(ctx, 'exercise.completed', row, electionDue ? { electionDue } : {});
  return move(ctx, row, {
    status: 'completed', completedAt: ctx.now, ledgerEntryId: requestEntryId(row),
    ...(electionDue ? { electionDue } : {}),
  }, [told]);
}

const overdue = (/** @type {RequestContext} */ ctx, /** @type {Row} */ row) => (
  row.tracked && row.status === 'awaiting_payment' && !row.confirmed && row.payBy < todayOf(ctx)
);

/** Cancels a request the holder can no longer be asked to pay. */
async function lapse(/** @type {RequestContext} */ ctx, /** @type {Row} */ row, /** @type {string} */ reason,
  /** @type {string} */ decisionNote) {
  return move(ctx, row, { status: 'cancelled', decidedAt: ctx.now, reason, decisionNote },
    [cancelledNotice(ctx, row, reason)]);
}

/** Cancels a request whose payment deadline has passed without the holder reporting a payment. */
async function expire(/** @type {RequestContext} */ ctx, /** @type {Row} */ row) {
  if (!overdue(ctx, row)) return row;
  const closed = row.chosenPayBy && row.payBy < row.chosenPayBy;
  return lapse(ctx, row, 'payment_deadline', closed
    ? `The exercise window closed on ${row.payBy}, before a payment was reported.`
    : `No payment was reported by ${row.payBy}.`);
}

/** Every recorded event applied, departures dated ahead included: worked out once for the records at hand. */
const finalStates = new WeakMap();
/**
 * The days on which the award of a request closes, as the records now stand; null when it is gone from them.
 * @param {RequestContext} ctx
 * @param {Row} row
 * @returns {(string | undefined)[] | null}
 */
function closingDays(ctx, row) {
  if (!finalStates.has(ctx.data)) finalStates.set(ctx.data, stateOn(ctx, '9999-12-31'));
  const g = ownAward(ctx, finalStates.get(ctx.data), row.holderId, row.grantId);
  return g ? [g.windowClosesOn, g.expiresOn] : null;
}

/**
 * The last day to pay is never past the day the award closes, which a departure recorded after the approval can
 * bring forward. The day first chosen is kept, and comes back if the departure is corrected. A payment already
 * reported or confirmed is left for the company to settle.
 */
async function keepDeadline(/** @type {RequestContext} */ ctx, /** @type {Row} */ row) {
  if (!row.tracked || row.status !== 'awaiting_payment' || row.confirmed) return row;
  const closing = closingDays(ctx, row);
  if (!closing) return lapse(ctx, row, 'award_closed', 'The award is no longer on the ledger.');
  const chosen = row.chosenPayBy || row.payBy;
  const payBy = paymentDeadline(chosen, 0, ...closing);
  if (payBy === row.payBy) return row;
  const due = payBy >= todayOf(ctx) ? [notice(ctx, 'exercise.payment_due', row, { payBy })] : [];
  return move(ctx, row, { payBy, chosenPayBy: chosen }, due);
}

/** A row brought up to date: completed if its entry is saved, cancelled if it can no longer be paid. */
const fresh = async (/** @type {RequestContext} */ ctx, /** @type {Row} */ row) => (
  // what an earlier change could not tell is told first
  expire(ctx, await keepDeadline(ctx, await settle(ctx, await tellNotices(ctx, row))))
);

/**
 * Brings every request of the company up to date.
 * @param {RequestContext} ctx
 * @returns {Promise<Row[]>} newest first
 */
export async function sweepRequests(ctx) {
  const rows = [];
  for (const row of await companyRows(ctx)) {
    try {
      rows.push(await fresh(ctx, row));
    } catch (e) {
      // somebody else changed it between the read and the write: the next look sees it
      if (!(e instanceof PortalError)) throw e;
      rows.push(row);
    }
  }
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

async function tracked(/** @type {RequestContext} */ ctx, /** @type {string} */ id) {
  const row = await ctx.store.get('requests', id);
  if (!row?.tracked || !inScope(row, { companyId: ctx.companyId })) throw notFound();
  return fresh(ctx, row);
}

// ---------- the admin's decisions ----------
/** Refuses when what the holder signed is no longer what the records give on that day. */
function checkStillTrue(/** @type {Pick<RequestContext, 'data'>} */ ctx, /** @type {Row} */ row, /** @type {Row} */ g,
  /** @type {string} */ date, /** @type {string | undefined} */ through) {
  const signed = row.signed.terms;
  // a split, repricing or correction changes what a unit is, even where the price happens to read the same
  const changed = termsChangedSince(ctx.data, row.grantId, row.createdAt, through)
    || (g.strike || 0) !== row.strike || (g.label || '') !== (row.grantLabel || '')
    || (row.method === 'net' && fmvAt(/** @type {any} */ (ctx.data), date)?.value !== signed.valuePerShare);
  if (changed) {
    throw conflict('The terms changed after the holder signed. Decline or cancel, and ask them to send it again.',
      'terms_changed');
  }
}

/**
 * The award of a request as it stood on a day: still there, open and unchanged. The day is today for an approval, and
 * the day the money arrived for a confirmation, so a payment made in time still counts when it is confirmed late.
 */
export function checkedAward(/** @type {Pick<RequestContext, 'data'>} */ ctx, /** @type {Row} */ row,
  /** @type {string} */ date, /** @type {string | undefined} */ through = undefined) {
  const g = ownAward(ctx, stateOn(ctx, date), row.holderId, row.grantId);
  if (!g) throw conflict('That award is no longer on the ledger.', 'no_award');
  if (requestKind(row) === 'exercise' && g.windowClosesOn && date > g.windowClosesOn) {
    throw conflict(`The exercise window for this award closed on ${g.windowClosesOn}.`, 'window_closed');
  }
  checkStillTrue(ctx, row, g, date, through);
  return g;
}

/** Refuses an approval when other approved requests leave too few units. */
async function checkRoom(/** @type {RequestContext} */ ctx, /** @type {Row} */ row, /** @type {Row} */ g) {
  const others = (await companyRows(ctx))
    .filter((r) => r.id !== row.id && ['approved', 'awaiting_payment', 'payment_reported'].includes(r.status));
  if (row.shares > room(g, others, row.early)) {
    throw conflict('There are no longer enough units on this award.', 'not_enough');
  }
}

/** The last day to pay: the one the admin chose, or the company's usual, never past the award's own dates. */
function chosenDeadline(/** @type {RequestContext} */ ctx, /** @type {Row} */ row, /** @type {unknown} */ wanted) {
  const today = todayOf(ctx);
  const closing = closingDays(ctx, row) || [];
  const latest = paymentDeadline(today, 366, ...closing);
  if (latest < today) {
    throw conflict('This award can no longer be exercised, so no new payment can be asked for. Cancel the request.',
      'window_closed');
  }
  if (!wanted) return paymentDeadline(today, exerciseSettings(ctx.data).payDays, ...closing);
  const payBy = String(wanted);
  if (!DAY.test(payBy) || payBy < today || payBy > latest) {
    throw bad(`Give a last day to pay between ${today} and ${latest}.`);
  }
  return payBy;
}

/**
 * Approves or declines a pending request. Approving records nothing on the ledger: that happens after the payment.
 * Repeating the same decision answers with the request as it is.
 * @param {RequestContext} ctx
 * @param {string} id
 * @param {{ decision?: unknown, note?: unknown, payBy?: unknown }} body
 * @param {string} by
 * @returns {Promise<Row>}
 */
export async function decide(ctx, id, { decision, note, payBy }, by) {
  if (decision !== 'approved' && decision !== 'declined') throw bad('decision must be approved or declined.');
  const row = await tracked(ctx, id);
  const already = decision === 'approved' ? ['approved', 'awaiting_payment'] : ['declined'];
  if (already.includes(row.status)) return row;
  if (row.status !== 'pending') throw conflict(`This request was already ${row.status}.`, 'not_pending');
  const cash = requestKind(row) === 'cashout';
  const decided = { decidedAt: ctx.now, decidedBy: by, decisionNote: clip(note, 500) };
  if (decision === 'declined') {
    const next = await move(ctx, row, { ...decided, status: 'declined' }, [cash
      ? notice(ctx, 'cashout.decided', row, { status: 'declined' }) : notice(ctx, 'exercise.declined', row)]);
    await audit(ctx, by, 'declined', next);
    return next;
  }
  const g = checkedAward(ctx, row, todayOf(ctx));
  await checkRoom(ctx, row, g);
  const due = !cash && row.cost > 0;
  const last = due ? chosenDeadline(ctx, row, payBy) : '';
  const notices = [cash ? notice(ctx, 'cashout.decided', row, { status: 'approved' })
    : notice(ctx, 'exercise.approved', row)];
  if (due) notices.push(notice(ctx, 'exercise.payment_due', row, { payBy: last }));
  const next = await move(ctx, row, {
    ...decided, status: due ? 'awaiting_payment' : 'approved',
    ...(due ? { payBy: last, chosenPayBy: undefined } : {}),
  }, notices);
  await audit(ctx, by, 'approved', next);
  return next;
}

/** The ledger entry a confirmed request is recorded as, without the who and when the admin's app adds. */
export function ledgerEntry(/** @type {Row} */ row) {
  const { receivedOn, reference } = row.confirmed;
  const payment = {
    reference: reference || row.payment?.reference || row.reference, requestReference: row.reference,
    amount: row.cost, ...(row.payment?.paidOn ? { paidOn: row.payment.paidOn } : {}), receivedOn,
    ...(row.payment?.uploadId ? { receiptUploadId: row.payment.uploadId } : {}),
  };
  const base = { id: requestEntryId(row), date: receivedOn, grantId: row.grantId, requestId: row.id, payment };
  if (requestKind(row) === 'cashout') {
    return { ...base, type: 'cash_out', units: row.shares, pricePerUnit: row.signed.terms.paidPerUnit,
      amount: row.cost, note: `Cash-out ${row.reference}, asked for in the portal by ${row.holderName}.` };
  }
  const net = row.method === 'net' ? {
    method: 'net', fmv: row.signed.terms.valuePerShare, withheldShares: row.signed.terms.withheldShares,
    ...(row.netToPool ? { withheldToPool: true } : {}),
  } : { method: 'cash' };
  return { ...base, type: 'exercise', shares: row.shares, ...net, ...(row.early ? { early: true } : {}),
    note: `Exercise ${row.reference}, signed in the portal by ${row.signed.name} on ${row.signed.at.slice(0, 10)}.` };
}

/** The day money (or, for a net exercise, the shares) changed hands: not in the future, not before the request. */
function receivedDay(/** @type {RequestContext} */ ctx, /** @type {Row} */ row, /** @type {unknown} */ value) {
  const day = value ? String(value) : todayOf(ctx);
  const asked = todayLocal(new Date(row.createdAt));
  if (!DAY.test(day) || day > todayOf(ctx) || day < asked) {
    throw bad(`Give a date between ${asked}, when it was asked for, and today.`);
  }
  if (row.status === 'awaiting_payment' && day > row.payBy) {
    throw bad(`The last day to pay was ${row.payBy}, and no payment had been reported.`);
  }
  return day;
}

/**
 * The admin's word that the payment arrived (or, for a cash-out, was made). It changes no share figure: it fixes the
 * entry the admin's app then saves, and repeating it gives the same entry.
 * @param {RequestContext} ctx
 * @param {string} id
 * @param {{ receivedOn?: unknown, reference?: unknown }} body
 * @param {string} by
 * @returns {Promise<{ request: Row, entry: Row | null }>} no entry when the request is already completed
 */
export async function confirmPayment(ctx, id, body, by) {
  const row = await tracked(ctx, id);
  if (row.status === 'completed') return { request: row, entry: null };
  if (row.confirmed) {
    // the save may have failed and the records moved on since. A split after the money arrived does not matter here:
    // the entry is dated before it and replays on the figures the holder signed.
    checkedAward(ctx, row, row.confirmed.receivedOn, row.confirmed.receivedOn);
    return { request: row, entry: ledgerEntry(row) };
  }
  if (!['approved', 'awaiting_payment', 'payment_reported'].includes(row.status)) {
    throw conflict(`This request is ${row.status}.`, 'not_allowed');
  }
  const receivedOn = receivedDay(ctx, row, body.receivedOn);
  // the save check is the final word on how many units are left
  checkedAward(ctx, row, receivedOn);
  const next = await move(ctx, row, {
    status: row.status === 'awaiting_payment' ? 'payment_reported' : row.status,
    confirmed: { receivedOn, reference: clip(body.reference, 100), by,
      at: ctx.now },
    netToPool: exerciseSettings(ctx.data).netToPool,
  });
  await audit(ctx, by, 'payment_confirmed', next);
  return { request: next, entry: ledgerEntry(next) };
}

/**
 * Marks a confirmed request completed once its entry is in the saved records.
 * @param {RequestContext} ctx
 * @param {string} id
 */
export async function complete(ctx, id) {
  const row = await tracked(ctx, id);
  if (row.status !== 'completed') {
    throw conflict('The entry is not in the saved records yet. Save it and try again.', 'not_saved');
  }
  return row;
}

/**
 * Undoes a confirmation, or says a reported payment did not arrive. Only while the ledger has no entry for it.
 *  - a confirmation of a payment the holder reported is taken back; their report stays
 *  - one the holder never reported, or a report of money that did not arrive, goes back to waiting, with a new day
 * @param {RequestContext} ctx
 * @param {string} id
 * @param {{ payBy?: unknown, note?: unknown }} body
 * @param {string} by
 */
export async function reopen(ctx, id, body, by) {
  const row = await tracked(ctx, id);
  if (row.status === 'completed') throw conflict('This is recorded on the ledger.', 'recorded');
  if (row.status !== 'payment_reported' && !(row.status === 'approved' && row.confirmed)) {
    throw conflict('Nothing to undo on this request.', 'not_allowed');
  }
  /** What is taken off the row stays in its history. */
  const undone = (/** @type {Row} */ what) => [...(row.undone || []), { by, at: ctx.now, ...what }];
  const changed = async (/** @type {Row} */ changes,
    /** @type {import('./outbox.js').Pending[]} */ notices = []) => {
    const next = await move(ctx, row, changes, notices);
    await audit(ctx, by, 'confirmation_undone', next);
    return next;
  };
  if (row.status === 'approved' || (row.confirmed && row.payment)) {
    return changed({ confirmed: null, undone: undone({ confirmed: row.confirmed }) });
  }
  if (!closingDays(ctx, row)) throw conflict('That award is no longer on the ledger. Cancel the request.', 'no_award');
  const payBy = chosenDeadline(ctx, row, body.payBy);
  return changed({
    status: 'awaiting_payment', confirmed: null, payment: null, payBy, chosenPayBy: undefined,
    decisionNote: clip(body.note, 500), undone: undone({ confirmed: row.confirmed, payment: row.payment }),
  }, [notice(ctx, 'exercise.payment_due', row, { payBy })]);
}

/**
 * The company cancels a request that is not yet recorded.
 * @param {RequestContext} ctx
 * @param {string} id
 * @param {{ note?: unknown }} body
 * @param {string} by
 */
export async function adminCancel(ctx, id, body, by) {
  const row = await tracked(ctx, id);
  if (row.status === 'cancelled') return row;
  if (row.confirmed) throw conflict('The payment is confirmed. Undo that first.', 'confirmed');
  const next = await move(ctx, row, {
    status: 'cancelled', decidedAt: ctx.now, decidedBy: by, reason: 'company', decisionNote: clip(body.note, 500),
  }, [cancelledNotice(ctx, row, 'company')]);
  await audit(ctx, by, 'cancelled', next);
  return next;
}

// ---------- the holder ----------
/** The holder's own request. */
async function mine(/** @type {RequestContext} */ ctx, /** @type {Row} */ session, /** @type {string} */ id) {
  const row = await ctx.store.get('requests', id);
  const own = row?.tracked && sameHolder(ctx.data, session.holderId).has(row.holderId);
  if (!own || row.companyId !== ctx.companyId) throw notFound();
  return fresh(ctx, row);
}

/**
 * The holder withdraws a request before they have paid. A cash-out only until the company answers: once it is approved
 * the company owes the payment, so calling it off is the company's to do.
 * @param {RequestContext} ctx
 * @param {Row} session
 * @param {string} id
 */
export async function holderCancel(ctx, session, id) {
  const row = await mine(ctx, session, id);
  const before = row.kind === 'cashout' ? ['pending'] : ['pending', 'approved', 'awaiting_payment'];
  if (!before.includes(row.status) || row.confirmed) {
    throw conflict('This request can no longer be cancelled here. Ask the company.', 'not_allowed');
  }
  return move(ctx, row, { status: 'cancelled', decidedAt: ctx.now, reason: 'holder' },
    [cancelledNotice(ctx, row, 'holder')]);
}

/** A receipt must be a file this holder sent in. */
async function ownReceipt(/** @type {RequestContext} */ ctx, /** @type {Row} */ session,
  /** @type {unknown} */ uploadId) {
  if (!uploadId) return '';
  const upload = await ctx.company?.accounts.getUpload(ctx.companyId, String(uploadId));
  if (!upload || !sameHolder(ctx.data, session.holderId).has(upload.personId)) {
    throw bad('That receipt was not found.');
  }
  return String(upload.id);
}

/**
 * The holder says they have paid.
 * @param {RequestContext} ctx
 * @param {Row} session
 * @param {string} id
 * @param {{ reference?: unknown, paidOn?: unknown, uploadId?: unknown }} body
 */
export async function reportPayment(ctx, session, id, body) {
  const row = await mine(ctx, session, id);
  if (row.status === 'cancelled' && row.reason === 'payment_deadline') {
    throw conflict(`The last day to pay was ${row.payBy}, so the request was cancelled.`, 'deadline_passed');
  }
  if (row.status !== 'awaiting_payment') throw conflict('No payment is due on this request.', 'not_allowed');
  const reference = clip(body.reference, 100);
  if (!reference) throw bad('Enter the reference number of your payment.');
  const paidOn = body.paidOn ? String(body.paidOn) : todayOf(ctx);
  const asked = todayLocal(new Date(row.createdAt));
  if (!DAY.test(paidOn) || paidOn > todayOf(ctx) || paidOn < asked) {
    throw bad(`Give the day you paid, between ${asked} and today.`);
  }
  const uploadId = await ownReceipt(ctx, session, body.uploadId);
  return move(ctx, row, {
    status: 'payment_reported', payment: { reference, paidOn, uploadId, reportedAt: ctx.now },
  }, [notice(ctx, 'exercise.payment_reported', row, { paidOn })]);
}

/** Largest number of units each request form may offer, per award. */
function choicesFor(/** @type {RequestContext} */ ctx, /** @type {Row} */ g, /** @type {Row[]} */ rows) {
  const settings = exerciseSettings(ctx.data);
  const shut = g.expired || (g.windowClosesOn && todayOf(ctx) > g.windowClosesOn);
  const exercisable = EXERCISE_TYPES.includes(g.awardType) && accepted(g) && !shut;
  const fmv = fmvAt(/** @type {any} */ (ctx.data), todayOf(ctx));
  const early = exercisable && earlyRule(g, planOf(ctx, g));
  return {
    units: exercisable ? room(g, rows, false) : 0,
    net: exercisable && settings.netAllowed && !!fmv?.valid && fmv.value > g.strike,
    earlyUnits: early && g.outstanding > g.exercisable ? room(g, rows, true) : 0,
    cashOutUnits: cashOutBar(g, settings, todayOf(ctx)) ? 0 : room(g, rows, false),
  };
}

/** The offers this holder accepted, under every id they have been known by. */
async function holderAcceptances(/** @type {RequestContext} */ ctx, /** @type {string} */ holderId) {
  const ids = [...sameHolder(ctx.data, holderId)];
  const found = await Promise.all(ids.map((id) => ctx.store.list('requests', { holderId: id })));
  return acceptedOffers(/** @type {Row[]} */ (found.flat()).map((r) => r.value)
    .filter((r) => inScope(r, { companyId: ctx.companyId })));
}

/** What the holder is told about one of their requests. */
export function holderRequest(/** @type {Row} */ r) {
  return {
    id: r.id, kind: requestKind(r), tracked: !!r.tracked, grantId: r.grantId, grantLabel: r.grantLabel,
    shares: r.shares, cost: r.cost, method: r.method || 'cash', early: !!r.early, status: r.status,
    createdAt: r.createdAt, decidedAt: r.decidedAt || null, note: r.note || '', decisionNote: r.decisionNote || '',
    reference: r.reference || '', payBy: r.payBy || '', confirmed: !!r.confirmed, electionDue: r.electionDue || '',
    paid: r.payment ? { reference: r.payment.reference, paidOn: r.payment.paidOn } : null,
    estimate: r.estimate || null,
    signed: r.signed?.terms ? { name: r.signed.name, at: r.signed.at, terms: r.signed.terms } : null,
  };
}

/**
 * What the holder's page needs: their requests, what each award allows, the cash-out window, and, only while a payment
 * is due on a request of theirs, how to pay.
 * @param {RequestContext} ctx
 * @param {Row} session
 */
export async function holderExercise(ctx, session) {
  await sweepRequests(ctx);
  const rows = await holderRows(ctx, session.holderId);
  const state = stateOn(ctx, todayOf(ctx));
  const ids = sameHolder(ctx.data, session.holderId);
  const awards = /** @type {Row[]} */ ([...state.grants, ...state.phantoms]).filter((g) => ids.has(g.holderId));
  const settings = exerciseSettings(ctx.data);
  const held = await companyRows(ctx);
  const due = rows.some((r) => r.tracked && ['awaiting_payment', 'payment_reported'].includes(r.status));
  return {
    requests: rows.sort((a, b) => b.createdAt - a.createdAt).map(holderRequest),
    acceptances: await holderAcceptances(ctx, session.holderId),
    exercise: {
      awards: Object.fromEntries(awards.map((g) => [g.id, choicesFor(ctx, g, held)])),
      cashOut: settings.cashOut && { closesOn: settings.cashOut.closesOn,
        pricePerShare: settings.cashOut.pricePerShare },
      payment: due ? { instructions: settings.instructions, updatedOn: settings.instructionsUpdatedOn } : null,
    },
  };
}
