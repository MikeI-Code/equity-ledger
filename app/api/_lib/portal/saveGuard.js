// @ts-check
// What the portal knows that the company's records do not, checked when the records are saved:
//  - an entry or correction that carries a holder's request or offer answer matches that row and what was signed
//  - an exercise, cash-out or offer answer that was called off must not be written after all
//  - an offer accepted in time holds its units until the answer is recorded or rejected, so they are not given away
// ledgerWrites.js asks this after the ledger's own rules have passed, holding the company's lock. It looks at the
// records as they will read after the save, so it makes no difference by which path an entry comes to read that way:
// added, put in place of an older one by a correction, brought back with an earlier version or imported. No HTTP here.
import { checkSave } from '../../../src/ledgerCheck.js';
import { numberedFrom } from '../../../src/certNumbers.js';
import { effectiveLedger } from '../../../src/corrections.js';
import { normalizeData } from '../../../src/model.js';
import { answerEntry } from '../../../src/offerRows.js';
import { termsChangedSince } from '../../../src/offerTerms.js';
import { answerEntryId } from './offers.js';
import { checkedAward, ledgerEntry, requestEntryId } from './requests.js';
import { requestKind } from './requestStates.js';
import { PortalError } from './service.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */
/** @typedef {() => Promise<any>} PortalStore gives the portal store of this server */
/**
 * @typedef {object} Save
 * @property {Row | null} previous the saved records
 * @property {Row} next the records to save
 * @property {Row[]} changed entries that read differently after the save, or were not there before
 * @property {Set<string>} known ids of the entries that were in force before
 */

/** Entries that can record a request or an answer, or take units out of a plan. */
const CONCERNS = new Set(['exercise', 'cash_out', 'grant', 'issue', 'pool', 'correction', 'offer']);
const HELD_CODES = ['over_pool', 'over_reserved'];
const CALLED_OFF = ['cancelled', 'declined', 'expired'];
const REQUEST_ENTRIES = new Map([['exercise', 'exercise'], ['cash_out', 'cashout']]);
/** What a holder signed to, as it appears on the entry of the request. */
const SIGNED = ['grantId', 'requestId', 'shares', 'units', 'method', 'early', 'fmv', 'withheldShares',
  'pricePerUnit', 'amount'];

/** The company's portal rows; none when this server has no portal. */
async function companyRows(/** @type {PortalStore} */ portal, /** @type {string} */ companyId) {
  let store;
  try {
    store = await portal();
  } catch (e) {
    if (/** @type {{ code?: string }} */ (e).code === 'not_configured') return [];
    throw e;
  }
  return /** @type {Row[]} */ (await store.list('requests')).map((r) => r.value)
    .filter((r) => r.companyId === companyId);
}

/** An entry as text, without who it now belongs to and how it came to read so. */
const content = (/** @type {Row} */ entry) => JSON.stringify(
  Object.keys(entry).filter((k) => !['holderId', 'toHolderId', 'correctedBy'].includes(k)).sort()
    .map((k) => [k, entry[k]]),
);

/** @returns {Save} */
function compare(/** @type {Row | null} */ previous, /** @type {Row} */ next) {
  const before = new Map(effectiveLedger(/** @type {any} */ (previous || {}))
    .map((/** @type {Row} */ e) => [e.id, content(e)]));
  const changed = /** @type {Row[]} */ (effectiveLedger(/** @type {any} */ (next)))
    .filter((e) => before.get(e.id) !== content(e));
  return { previous, next, changed, known: new Set([...before.keys()].map(String)) };
}

/** Why an entry may not record its request, or ''. */
function closedReason(/** @type {Row} */ row) {
  if (CALLED_OFF.includes(row.status)) {
    return `The request ${row.reference || ''} was ${row.status}, so it cannot be recorded.`;
  }
  return row.tracked && row.status !== 'completed' && !row.confirmed
    ? `The confirmation of request ${row.reference} was undone. Confirm the payment again before recording it.` : '';
}

/** Whether the entry says something else than what was confirmed for this signed request. */
function differs(/** @type {Row} */ row, /** @type {Row} */ entry, /** @type {boolean} */ isNew) {
  if (entry.id !== requestEntryId(row) || REQUEST_ENTRIES.get(entry.type) !== requestKind(row)) return true;
  if (!row.confirmed) return entry.grantId !== row.grantId || (entry.shares ?? entry.units) !== row.shares;
  const signed = /** @type {Row} */ (ledgerEntry(row));
  if (SIGNED.some((k) => entry[k] !== signed[k]) || entry.payment?.amount !== signed.payment.amount) return true;
  // a completed request's entry may have had its date put right; until then it is the day the money arrived
  return isNew && row.status !== 'completed' && entry.date !== signed.date;
}

/** Why the terms the holder signed no longer hold on the day the money arrived, or ''. */
function termsReason(/** @type {Row} */ data, /** @type {Row} */ row) {
  try {
    checkedAward({ data }, row, row.confirmed.receivedOn, row.confirmed.receivedOn);
    return '';
  } catch (e) {
    if (!(e instanceof PortalError)) throw e;
    return `Request ${row.reference}: ${e.message}`;
  }
}

/** @returns {Problem | null} why this exercise or cash-out may not stand for this row */
function requestProblem(/** @type {Save} */ save, /** @type {() => Row} */ after, /** @type {Row} */ row,
  /** @type {Row} */ entry) {
  const entryId = String(entry.id);
  const closed = closedReason(row);
  if (closed) return { code: 'request_closed', message: closed, entryId };
  const isNew = !save.known.has(entryId);
  const signed = row.tracked ? row.signed?.terms : null;
  if (signed ? differs(row, entry, isNew) : entry.grantId !== row.grantId || entry.shares !== row.shares) {
    const message = `This is not what was asked for in request ${row.reference || row.id}. ${row.status === 'completed'
      ? 'The request is completed, so its signed figures cannot be changed: void the entry and record a new one.'
      : 'Record it as the request gives it, or cancel the request.'}`;
    return { code: 'request_mismatch', message, entryId };
  }
  // once recorded, the entry is history: what changes the award afterwards does not reopen it
  const changed = signed && row.confirmed && row.status !== 'completed' ? termsReason(after(), row) : '';
  return changed ? { code: 'terms_changed', message: changed, entryId } : null;
}

/** @type {(rows: Row[], save: Save, after: () => Row) => Problem[]} */
function requestProblems(rows, save, after) {
  const requests = rows.filter((r) => ['exercise', 'cashout'].includes(requestKind(r)));
  return save.changed.filter((e) => REQUEST_ENTRIES.has(e.type)).flatMap((entry) => requests
    .filter((r) => r.id === entry.requestId || requestEntryId(r) === entry.id)
    .flatMap((row) => requestProblem(save, after, row, entry) || []));
}

/** The answer an 'offer' entry carries: by its id, or by the holder's words on it. */
function answerRow(/** @type {Row[]} */ answers, /** @type {Row} */ entry) {
  const id = String(entry.id);
  return answers.find((r) => id.startsWith(`tx_${r.id}_`) && /^\d+$/.test(id.slice(`tx_${r.id}_`.length)))
    || (entry.acceptance ? answers.find((r) => r.grantId === entry.grantId) : undefined);
}

/** Whether the entry says what the holder answered, about the terms they were shown. */
function sameAnswer(/** @type {Row} */ row, /** @type {Row} */ entry) {
  const signed = /** @type {Row} */ (answerEntry('', { ...row, entryId: answerEntryId(row) }));
  return entry.id === signed.id && entry.grantId === signed.grantId && entry.status === signed.status
    && entry.date === signed.date && JSON.stringify(entry.acceptance) === JSON.stringify(signed.acceptance);
}

/**
 * An answer's entry after the answer was rejected or replaced by a later one, one that says something else, or an
 * acceptance of terms that have changed since.
 * @returns {Problem | null}
 */
function answerProblem(/** @type {Save} */ save, /** @type {Row} */ row, /** @type {Row} */ entry) {
  const entryId = String(entry.id);
  const who = `The answer of ${row.holderName} for ${row.grantLabel}`;
  if (row.status === 'cancelled' || entry.id !== answerEntryId(row)) {
    const message = `${who} was rejected or replaced, so it cannot be recorded. Reload the offers page.`;
    return { code: 'answer_closed', message, entryId };
  }
  if (!sameAnswer(row, entry)) {
    return { code: 'answer_mismatch', message: `${who} is not what this entry says. Record it from the offers page.`,
      entryId };
  }
  // once recorded, the answer is history: what changes the award afterwards does not reopen it
  const stale = !save.known.has(entryId) && row.status !== 'completed' && row.response === 'accept'
    && termsChangedSince(save.next, row.grantId, row.createdAt, row.answeredOn);
  return stale ? { code: 'terms_changed', entryId, message: `${who}: the terms changed after it was given. Reject it `
    + 'and offer the award again.' } : null;
}

/** @type {(rows: Row[], save: Save) => Problem[]} */
function answerProblems(rows, save) {
  const answers = rows.filter((r) => requestKind(r) === 'offer');
  return save.changed.filter((e) => e.type === 'offer').flatMap((entry) => {
    const row = answerRow(answers, entry);
    return row ? answerProblem(save, row, entry) || [] : [];
  });
}

/** Acceptances that are neither in the records nor being written by this save, as the entries they would become. */
function heldAnswers(/** @type {Row[]} */ rows, /** @type {Row} */ previous, /** @type {Row[]} */ added) {
  const recorded = new Set(previous.ledger.map((/** @type {Row} */ e) => e.id));
  const answeredNow = new Set(added.filter((e) => e.type === 'offer').map((e) => e.grantId));
  return rows.filter((r) => requestKind(r) === 'offer' && r.status === 'pending' && r.response === 'accept'
    && !recorded.has(answerEntryId(r)) && !answeredNow.has(r.grantId))
    .map((r) => ({ row: r, entry: answerEntry('portal', { ...r, entryId: answerEntryId(r) }) }));
}

/**
 * The plan shortfalls that appear once the waiting acceptances are counted.
 * @type {(rows: Row[], previous: Row, next: Row, added: Row[]) => Problem[]}
 */
function heldUnitProblems(rows, previous, next, added) {
  const held = heldAnswers(rows, previous, added);
  if (!held.length) return [];
  const ledger = [...previous.ledger, ...held.map((h) => h.entry)];
  // the held entries are not certificates of anyone, so numbering stays where the saved company has it
  const marker = numberedFrom(/** @type {any} */ (previous));
  const found = checkSave({ ...previous, numberedFrom: marker, ledger },
    { ...next, numberedFrom: marker, ledger: [...ledger, ...added] })
    .filter((p) => HELD_CODES.includes(p.code));
  const names = held.slice(0, 3).map(({ row }) => (
    `${row.holderName} accepted ${row.grantLabel} (${row.terms?.units} units)`)).join(', ');
  return found.map((p) => ({ ...p, code: 'held_units', message: `${p.message} ${names} in time, and the answer is `
    + 'not recorded yet, so those units are held. Record or reject it under Offers & approvals first.' }));
}

/**
 * Why the portal refuses a save that the ledger rules allow.
 * @param {PortalStore | undefined} portal
 * @param {string} companyId
 * @param {Row | null} previous the saved records
 * @param {Row | null} next the records to save
 * @returns {Promise<Problem[]>}
 */
export async function portalSaveProblems(portal, companyId, previous, next) {
  if (!portal || !next?.ledger) return [];
  const save = compare(previous, next);
  if (!save.changed.some((e) => CONCERNS.has(e.type))) return [];
  const rows = await companyRows(portal, companyId);
  /** @type {Row | undefined} */
  let normalised;
  const after = () => {
    normalised ||= /** @type {Row} */ (normalizeData(structuredClone(/** @type {any} */ (next))));
    return normalised;
  };
  const closed = [...requestProblems(rows, save, after), ...answerProblems(rows, save)];
  if (closed.length || !previous?.ledger) return closed;
  const added = /** @type {Row[]} */ (next.ledger).slice(previous.ledger.length);
  // only a save that adds to the ledger can give away held units; a restored version is a step back
  const kept = (/** @type {Row} */ e, /** @type {number} */ i) => next.ledger[i]?.id === e.id;
  const extended = previous.ledger.every(kept);
  return extended ? heldUnitProblems(rows, previous, next, added) : [];
}
