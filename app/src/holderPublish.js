// @ts-check
// The part of a holder's snapshot that serves the value view, the investor figures and the downloads. Runs in the
// administrator's browser. Everything here is about the one holder: no other person's record is copied.

import { capTable, conversionOf, equityStatement } from './model.js';
import { certificateDoc, equityStatementsDoc } from './docs.js';
import { valueRange } from './holderValue.js';
import { sumMoney } from './money.js';

/** Documents travel inside the snapshot, which the server limits to 1 MB, so they stop well short of it. */
export const MAX_DOWNLOAD_CHARS = 600000;

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').DerivedState} DerivedState */

/**
 * @param {CompanyData} data
 * @param {DerivedState} state
 * @param {string} holderId
 * @param {{ min: number, max: number }} range
 * @returns {import('./holderValue.js').ValueView}
 */
function valueView(data, state, holderId, range) {
  const convert = conversionOf(data, state);
  let owned = 0;
  let unvestedShares = 0;
  for (const cert of state.certs.filter((c) => c.holderId === holderId)) {
    owned += convert(cert.classId, cert.shares);
    unvestedShares += convert(cert.classId, cert.restricted ? cert.unvested || 0 : 0);
  }
  const award = (/** @type {any} */ g) => ({
    id: g.id,
    label: g.label,
    type: g.awardType || g.optionType,
    strike: g.strike || 0,
    vested: g.exercisable,
    unvested: Math.max(0, g.outstanding - g.exercisable),
  });
  const held = (/** @type {any[]} */ list) => list.filter((g) => g.holderId === holderId && g.outstanding > 0);
  const fmv = equityStatement(data, state, holderId).fmv;
  return {
    ...range,
    start: Math.min(range.max, Math.max(range.min, fmv || range.min)),
    shares: { vested: owned - unvestedShares, unvested: unvestedShares },
    awards: held(state.grants).map(award),
    phantoms: held(state.phantoms).map(award),
  };
}

/**
 * The holder's equity statement and certificates, as the administrator would print them.
 * @param {CompanyData} data
 * @param {DerivedState} state
 * @param {{ id: string, name: string }} holder
 */
function downloads(data, state, holder) {
  const statement = equityStatementsDoc(data, [{ name: holder.name, es: equityStatement(data, state, holder.id) }]);
  let size = statement.length;
  let omitted = 0;
  /** @type {{ id: string, label: string, html: string }[]} */
  const certificates = [];
  // a certificate that has been offered and not accepted is not the holder's to print yet
  const notTheirs = ['offered', 'declined'];
  const own = state.certs.filter(
    (/** @type {any} */ c) => c.holderId === holder.id && !notTheirs.includes(c.offerStatus),
  );
  for (const cert of own.sort((a, b) => b.date.localeCompare(a.date))) {
    const html = certificateDoc(data, cert, data.classes.find((k) => k.id === cert.classId));
    if (size + html.length > MAX_DOWNLOAD_CHARS) {
      omitted += 1;
    } else {
      size += html.length;
      certificates.push({ id: cert.id, label: cert.label, html });
    }
  }
  return { statement, certificates, omitted };
}

/**
 * @param {CompanyData} data
 * @param {DerivedState} state
 * @param {{ id: string, name: string }} holder
 */
export function holderExtras(data, state, holder) {
  const range = valueRange(data.holderValueView);
  const row = capTable(data, state).rows.find((r) => r.holderId === holder.id);
  // SAFEs and notes that converted are counted through the shares they became, not a second time
  const safes = state.safes.filter((s) => s.holderId === holder.id && s.status === 'outstanding');
  const onSafes = sumMoney(safes.map((s) => s.amount));
  return {
    invested: { total: row?.cash || 0, onSafes },
    downloads: downloads(data, state, holder),
    ...(range ? { valueView: valueView(data, state, holder.id, range) } : {}),
  };
}
