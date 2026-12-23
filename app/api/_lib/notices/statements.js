// @ts-check
// A holder's equity statement as it stood on a day, kept encrypted and read by that holder only.
import { sameHolder } from '../../../src/corrections.js';
import { deriveState, equityStatement } from '../../../src/model.js';
import { encryptJson, decryptJson } from '../accounts/datakey.js';

/** Statements kept for each holder. */
const KEEP = 12;

/**
 * @typedef {Record<string, any>} Row
 */

/**
 * The figures of one statement. Values at the 409A price are estimates.
 * @param {Row} data
 * @param {Row} state derived as of the statement date
 * @param {string} holderId
 */
export function statementFigures(data, state, holderId) {
  const es = /** @type {Row} */ (equityStatement(/** @type {any} */ (data), /** @type {any} */ (state), holderId));
  const className = (/** @type {string} */ id) => data.classes.find((/** @type {Row} */ c) => c.id === id)?.name || '';
  return {
    asOf: es.asOf,
    company: data.company?.name || '',
    shares: es.shares,
    classes: Object.entries(es.byClass).map(([id, shares]) => ({ name: className(id), shares })),
    options: es.options,
    fmv: es.fmv,
    fmvDate: es.fmvDate,
    value: es.fmv ? { shares: es.value.sharesAtFmv, options: es.value.optionsAtFmv } : null,
    grants: es.grants.map((/** @type {Row} */ g) => ({
      label: g.label, type: g.type || '', granted: g.granted, vested: g.vested, unvested: g.unvested,
      exercised: g.exercised, strike: g.strike, next: g.next ? { date: g.next.date, shares: g.next.shares } : null,
    })),
  };
}

/**
 * Makes the statements of one date for the holders given who hold something. One made earlier is left as it is.
 * @param {{ records: import('./store.js').NoticeStore, keys: any, companyId: string, data: Row, date: string,
 *   holderIds: string[] }} job
 * @returns {Promise<string[]>} the holders who now have a statement for that date
 */
export async function makeStatements({ records, keys, companyId, data, date, holderIds }) {
  const state = /** @type {Row} */ (deriveState(/** @type {any} */ (data), date));
  const holds = new Set([
    ...state.certs.map((/** @type {Row} */ c) => c.holderId),
    ...[...state.grants, ...state.phantoms].filter((g) => g.outstanding > 0).map((g) => g.holderId),
  ]);
  const all = await records.list(companyId, 'statement');
  const made = [];
  for (const holderId of holderIds.filter((id) => holds.has(id))) {
    const mine = all.filter((s) => s.holderId === holderId);
    if (!mine.some((s) => s.date === date)) {
      const rec = encryptJson(keys, companyId, statementFigures(data, state, holderId));
      const includes = [...sameHolder(data, holderId)];
      await records.put(companyId, 'statement', `${holderId}.${date}`,
        { holderId, date, rec, ...(includes.length > 1 ? { includes } : {}) });
      const old = mine.sort((a, b) => b.date.localeCompare(a.date)).slice(KEEP - 1);
      for (const s of old) await records.del(companyId, 'statement', `${holderId}.${s.date}`);
    }
    made.push(holderId);
  }
  return made;
}

/**
 * A statement made while two records were one person is no longer shown once they are two again.
 * @param {{ records: import('./store.js').NoticeStore, keys: any, companyId: string, holderIds: string[] }} who
 * @returns {Promise<Row[]>} this person's statements, newest first
 */
export async function statementsOf({ records, keys, companyId, holderIds }) {
  const mine = new Set(holderIds);
  return (await records.list(companyId, 'statement'))
    .filter((s) => mine.has(s.holderId) && (s.includes || []).every((/** @type {string} */ id) => mine.has(id)))
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((s) => ({ date: s.date, ...decryptJson(keys, companyId, s.rec) }));
}
