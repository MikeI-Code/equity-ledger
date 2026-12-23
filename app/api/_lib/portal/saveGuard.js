// @ts-check
// What the portal knows that the company's records do not, checked when the records are saved:
//  - an exercise, cash-out or offer answer that was called off must not be written after all
//  - an offer accepted in time holds its units until the answer is recorded or rejected, so they are not given away
// ledgerWrites.js asks this after the ledger's own rules have passed. No HTTP here.
import { checkSave } from '../../../src/ledgerCheck.js';
import { numberedFrom } from '../../../src/certNumbers.js';
import { answerEntry } from '../../../src/offerRows.js';
import { answerEntryId } from './offers.js';
import { requestEntryId } from './requests.js';
import { requestKind } from './requestStates.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ code: string, message: string, entryId: string }} Problem */
/** @typedef {() => Promise<any>} PortalStore gives the portal store of this server */

/** Entries that can record a request or take units out of a plan. */
const CONCERNS = new Set(['exercise', 'cash_out', 'grant', 'issue', 'pool', 'correction', 'offer']);
const HELD_CODES = ['over_pool', 'over_reserved'];
const CALLED_OFF = ['cancelled', 'declined', 'expired'];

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

/** Why an entry may not record its request, or ''. */
function closedReason(/** @type {Row} */ row) {
  if (CALLED_OFF.includes(row.status)) {
    return `The request ${row.reference || ''} was ${row.status}, so it cannot be recorded.`;
  }
  return row.tracked && row.status !== 'completed' && !row.confirmed
    ? `The confirmation of request ${row.reference} was undone. Confirm the payment again before recording it.` : '';
}

/** @type {(rows: Row[], added: Row[]) => Problem[]} */
function closedRequestProblems(rows, added) {
  const requests = rows.filter((r) => ['exercise', 'cashout'].includes(requestKind(r)));
  return added.filter((e) => e.type === 'exercise' || e.type === 'cash_out').flatMap((entry) => {
    const row = requests.find((r) => r.id === entry.requestId || requestEntryId(r) === entry.id);
    const message = row ? closedReason(row) : '';
    return message ? [{ code: 'request_closed', message, entryId: String(entry.id) }] : [];
  });
}

/**
 * An answer's entry after the answer was rejected, or replaced by a later one. Its id is the row's and the time of
 * the answer.
 * @type {(rows: Row[], added: Row[]) => Problem[]}
 */
function closedAnswerProblems(rows, added) {
  const answers = rows.filter((r) => requestKind(r) === 'offer');
  return added.filter((e) => e.type === 'offer').flatMap((entry) => {
    const id = String(entry.id);
    const row = answers.find((r) => id.startsWith(`tx_${r.id}_`) && /^\d+$/.test(id.slice(`tx_${r.id}_`.length)));
    if (!row || (id === answerEntryId(row) && row.status !== 'cancelled')) return [];
    const message = `The answer of ${row.holderName} for ${row.grantLabel} was rejected or replaced, so it cannot be `
      + 'recorded. Reload the offers page.';
    return [{ code: 'answer_closed', message, entryId: id }];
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
 * @param {Row | null} next the records to save; its ledger starts with the saved one
 * @returns {Promise<Problem[]>}
 */
export async function portalSaveProblems(portal, companyId, previous, next) {
  const added = /** @type {Row[]} */ (next?.ledger || []).slice(previous?.ledger?.length || 0);
  if (!portal || !added.some((e) => CONCERNS.has(e.type))) return [];
  const rows = await companyRows(portal, companyId);
  const closed = [...closedRequestProblems(rows, added), ...closedAnswerProblems(rows, added)];
  if (closed.length || !previous?.ledger || !next) return closed;
  return heldUnitProblems(rows, previous, next, added);
}
