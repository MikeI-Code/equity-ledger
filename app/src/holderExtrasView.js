// @ts-check
// Holder portal: the value view, what an investor has paid in, downloads, the cap table the company lets them see,
// and beneficiaries. Pure functions to HTML strings, from the holder's own /me answer. Imports no admin code.

import { NOTHING_TO_PAY, holdingAtPrice } from './holderValue.js';
import { priceDigits } from './fmt.js';

/** @typedef {import('./holderValue.js').ValueView} ValueView */
/** @typedef {{ name: string, relationship: string, contact: string, percent: number | string }} Beneficiary */
/**
 * @typedef {object} ExtrasState what the page remembers between redraws
 * @property {number | null} price the price picked for the value view
 * @property {Beneficiary[] | null} beneficiaries null until the holder asks to see them
 * @property {string} message about the last save
 */

/** @returns {ExtrasState} */
export const emptyExtras = () => ({ price: null, beneficiaries: null, message: '' });

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (/** @type {unknown} */ s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ENTITIES[/** @type {keyof typeof ENTITIES} */ (c)]);
const num = (/** @type {number} */ n) => Math.round(n).toLocaleString('en-US');
const money = (/** @type {number} */ n) => '$' + Number(n || 0).toLocaleString('en-US',
  { minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, priceDigits(n)) });
const pct = (/** @type {number} */ x) => (x * 100).toFixed(2) + '%';
const kpi = (/** @type {string} */ label, /** @type {string} */ value) => (
  `<div class="kpi"><span>${esc(label)}</span><b>${value}</b></div>`);

/**
 * @param {ValueView} view
 * @param {number | null} picked
 * @returns {number} the price to show, inside the range the company chose
 */
export const shownPrice = (view, picked) => Math.min(view.max, Math.max(view.min, picked ?? view.start));

/**
 * @param {string} name
 * @param {ReturnType<typeof holdingAtPrice>['shares']} part
 * @param {boolean} [owned] shares already owned, which have no gain to show
 */
function valueRows(name, part, owned = false) {
  const row = (/** @type {string} */ label, /** @type {typeof part.total} */ a, first = '') => (
    `<tr>${first}<td>${label}</td><td class="r">${num(a.units)}</td><td class="r">${money(a.value)}</td>`
    + `<td class="r">${money(a.cost)}</td><td class="r">${owned ? '—' : money(a.gain)}</td></tr>`);
  return row('Vested', part.vested, `<th scope="rowgroup" rowspan="3">${esc(name)}</th>`)
    + row('Not yet vested', part.unvested) + row('<b>Both</b>', part.total);
}

// "Gain" is shown for awards only: what a holder paid for shares they own is not taken off their value.
const HEADS = '<thead><tr><th>Holding</th><th>Part</th><th class="r">Units</th><th class="r">Value</th>'
  + '<th class="r">Exercise cost</th><th class="r">Gain before tax</th></tr></thead>';

/**
 * The figures for one price. Redrawn on its own while the slider moves.
 * @param {ValueView} view
 * @param {number} price
 */
export function valueResultsHtml(view, price) {
  const at = holdingAtPrice(view, price);
  const { total } = at;
  const owns = view.shares.vested + view.shares.unvested > 0;
  const body = (owns ? valueRows('Shares you own', at.shares, true) : '')
    + at.awards.map((a) => valueRows(a.award.label, a)).join('')
    + valueRows('Total', total);
  const notes = view.awards.some((a) => NOTHING_TO_PAY.includes(a.type))
    ? '<p class="muted">For stock appreciation rights you pay nothing: the "exercise cost" shown is the base price '
      + 'that is taken off before you are paid.</p>' : '';
  const phantom = at.phantoms.length ? '<h3>Phantom units (paid in cash, not included above)</h3><table><tbody>'
    + at.phantoms.map((p) => `<tr><td>${esc(p.award.label)}</td><td class="r">Vested ${money(p.vested.gain)}</td>`
      + `<td class="r">Not yet vested ${money(p.unvested.gain)}</td></tr>`).join('') + '</tbody></table>' : '';
  const { net } = at;
  return `<p role="status">At ${money(price)} a share, value after exercise cost and before tax: vested `
    + `<b>${money(net.vested)}</b>, not yet vested <b>${money(net.unvested)}</b>, together <b>${money(net.total)}</b>. `
    + `Of that, gain on awards is <b>${money(total.total.gain)}</b>.</p>`
    + `<div class="scroll"><table>${HEADS}<tbody>${body}</tbody></table></div>${notes}${phantom}`;
}

/**
 * @param {ValueView} view
 * @param {number | null} picked
 */
function valueHtml(view, picked) {
  const price = shownPrice(view, picked);
  return `<section class="card"><h2>What it could be worth</h2>
    <p class="note">An illustration, not a valuation, a forecast or an offer to buy. The company does not promise that
    any share can be sold at these prices. Figures are before tax; ask your accountant what you would owe. Shares are
    counted as common shares.</p>
    <div class="row"><label>Price per common share
      <input type="range" min="${esc(view.min)}" max="${esc(view.max)}" step="any" value="${price}"
        data-value-price></label>
    <label>Or type a price<input type="number" min="${esc(view.min)}" max="${esc(view.max)}" step="any" value="${price}"
      data-value-price></label></div>
    <p class="muted">The company set the range: ${money(view.min)} to ${money(view.max)}.</p>
    <div data-value-results>${valueResultsHtml(view, price)}</div></section>`;
}

/**
 * What they have paid in and the papers they can take away.
 * @param {any} snapshot
 */
function downloadsHtml(snapshot) {
  const { invested, downloads } = snapshot;
  if (!downloads) return '';
  const paid = invested?.total > 0 ? `<div class="kpis">${kpi('Amount paid in', money(invested.total))}`
    + `${invested.onSafes > 0 ? kpi('Of that, on SAFEs and notes', money(invested.onSafes)) : ''}</div>`
    + '<p class="muted">The prices recorded for your shares, plus SAFEs and notes that have not converted.</p>' : '';
  const button = (/** @type {string} */ id, /** @type {string} */ text) => (
    `<button type="button" class="btn small" data-holder-act="download" data-id="${esc(id)}">${esc(text)}</button>`);
  const left = downloads.omitted ? `<p class="muted">${num(downloads.omitted)} older certificates are not listed. `
    + 'Ask the company for copies.</p>' : '';
  return `<section class="card"><h2>Your statement and certificates</h2>${paid}
    <p class="muted">As of ${esc(snapshot.asOf)}. Each opens in your browser, ready to print or save as PDF.</p>
    <div class="row">${button('', 'Download equity statement')}
    ${downloads.certificates.map((/** @type {any} */ c) => button(c.id, 'Certificate ' + c.label)).join('')}</div>
    ${left}</section>`;
}

/** @param {any} table the view the server built for this person's level */
function capTableHtml(table) {
  if (!table) return '';
  const head = `<p class="muted">As of ${esc(table.asOf)}. The company has let you see this. Keep it confidential.
    Fully diluted: ${num(table.fullyDiluted)} shares.</p>`;
  const byClass = `<table><thead><tr><th>Class or group</th><th class="r">Shares</th>
    <th class="r">Fully diluted</th></tr></thead><tbody>${table.classes.map((/** @type {any} */ c) => (
      `<tr><td>${esc(c.name)}</td><td class="r">${num(c.shares)}</td><td class="r">${pct(c.pctFD)}</td></tr>`
    )).join('')}</tbody></table>`;
  const holders = !table.holders ? '' : `<h3>By holder</h3><div class="scroll"><table><thead><tr><th>Holder</th>
    ${table.columns.map((/** @type {string} */ c) => `<th class="r">${esc(c)}</th>`).join('')}
    <th class="r">Options and awards</th><th class="r">Fully diluted</th><th class="r">%</th></tr></thead><tbody>
    ${table.holders.map((/** @type {any} */ h) => `<tr><td>${esc(h.name)}</td>${h.shares.map(
      (/** @type {number} */ n) => `<td class="r">${num(n)}</td>`).join('')}<td class="r">${num(h.awards)}</td>
      <td class="r">${num(h.fullyDiluted)}</td><td class="r">${pct(h.pctFD)}</td></tr>`).join('')}
    </tbody></table></div>`;
  return `<section class="card scroll"><h2>Cap table</h2>${head}${byClass}${holders}</section>`;
}

/**
 * @param {Beneficiary} b
 * @param {number} i
 */
function beneficiaryRow(b, i) {
  const field = (/** @type {keyof Beneficiary} */ key, /** @type {string} */ label, extra = '') => (
    `<label>${label}<input data-beneficiary="${i}" name="${key}" value="${esc(b[key])}" ${extra}></label>`);
  return `<fieldset class="row"><legend>Person ${i + 1}</legend>${field('name', 'Name', 'maxlength="200" required')}
    ${field('relationship', 'Relationship (optional)', 'maxlength="100"')}
    ${field('contact', 'How to reach them (optional)', 'maxlength="300"')}
    ${field('percent', 'Share %', 'type="number" min="0.01" max="100" step="0.01" required')}
    <button type="button" class="btn small" data-holder-act="beneficiary-remove" data-id="${i}"
      aria-label="Remove person ${i + 1}">Remove</button></fieldset>`;
}

/** @param {Beneficiary[]} list */
export const totalPercent = (list) => list.reduce((sum, b) => sum + Math.round(Number(b.percent || 0) * 100), 0) / 100;

/** @param {ExtrasState} state */
export function beneficiariesHtml(state) {
  const list = state.beneficiaries;
  const message = state.message ? `<p role="status">${esc(state.message)}</p>` : '';
  const intro = '<h2>Beneficiaries</h2><p class="muted">Optional. Who should receive your equity if you die. This is '
    + 'a note for the company\'s records; it does not replace a will or any form your plan requires. It is stored '
    + 'encrypted, and the company\'s administrators can export it. Do not enter Social Security or tax numbers.</p>';
  if (!list) {
    return `${intro}${message}<button type="button" class="btn" data-holder-act="beneficiary-open">`
      + 'Show or change your beneficiaries</button>';
  }
  return `${intro}<form class="stack" data-holder-form="beneficiaries">${list.map(beneficiaryRow).join('')}
    ${list.length ? `<p>Total: <b data-beneficiary-total>${totalPercent(list)}</b>% (must be 100).</p>`
      : '<p class="muted">You have not named anyone.</p>'}
    <p class="error" role="alert"></p>${message}<div class="row">
    <button type="button" class="btn" data-holder-act="beneficiary-add">Add a person</button>
    <button class="btn primary">Save</button>
    <button type="button" class="btn ghost" data-holder-act="beneficiary-close">Close</button></div></form>`;
}

/**
 * @param {any} view the /me answer
 * @param {ExtrasState} state
 * @returns {string} the cards shown under a holder's holdings
 */
export function holderExtrasHtml(view, state) {
  const snapshot = view.snapshot;
  // beneficiaries need the company records on the server, which is also what lets a holder send files
  const named = view.canUpload ? `<section class="card" data-beneficiaries>${beneficiariesHtml(state)}</section>` : '';
  return (snapshot?.valueView ? valueHtml(snapshot.valueView, state.price) : '')
    + (snapshot ? downloadsHtml(snapshot) : '') + capTableHtml(view.capTable) + named;
}
