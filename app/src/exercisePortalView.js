// @ts-check
// The holder's exercise and cash-out: asking, reading and signing the terms, paying and following each request.
// Everything shown comes from the server; this file imports nothing from the admin code.
import { priceDigits } from './fmt.js';
import { displayPrefix } from './currency.js';
import { companyDocumentsHtml } from './portalDocuments.js';

/** @typedef {Record<string, any>} Row */

const CHARS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (/** @type {unknown} */ s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => /** @type {Record<string, string>} */ (CHARS)[c]);
const num = (/** @type {number} */ n) => Number(n || 0).toLocaleString('en-US');
const money = (/** @type {number} */ n) => displayPrefix() + Number(n || 0).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, priceDigits(n)),
});

const STATUS = /** @type {Record<string, [string, string]>} */ ({
  pending: ['pending', 'Waiting for the company'], approved: ['ok', 'Approved'],
  awaiting_payment: ['due', 'Approved: payment due'], payment_reported: ['pending', 'Payment reported'],
  completed: ['ok', 'Completed'], declined: ['declined', 'Declined'], cancelled: ['withdrawn', 'Cancelled'],
  expired: ['expired', 'Expired'],
});
const CANCELLABLE = ['pending', 'approved', 'awaiting_payment'];

/** The agreement, as the words above the signature. */
const AGREEMENT = {
  cash: 'I exercise the units above on these terms and will pay the total price to the company. I understand the shares'
    + ' are issued only after the company confirms the payment.',
  net: 'I exercise the units above by net exercise. No cash is paid: the company keeps back shares worth the total'
    + ' price and issues the rest.',
  early: ' Shares not yet vested stay on the vesting schedule, and the company may buy them back at the price paid if'
    + ' my service ends.',
  cashout: 'I ask the company to cancel the units above in exchange for the payment shown. The company decides whether'
    + ' to accept, and pays outside this app.',
};

const rows = (/** @type {[string, string][]} */ pairs) => `<table><tbody>${pairs
  .map(([label, value]) => `<tr><th>${label}</th><td>${value}</td></tr>`).join('')}</tbody></table>`;

/** The estimate, always called one. */
export function estimateHtml(/** @type {Row | null | undefined} */ tax, early = false) {
  if (!tax || tax.kind === 'none') return '';
  const confirm = (early ? 'For units not yet vested it assumes you file an 83(b) election; without one they are '
    + 'generally taxed as they vest. ' : '') + 'This is an estimate, not tax advice. Confirm it with your accountant.';
  if (tax.gain === null) {
    return `<p class="muted">No current value per share is on record, so no tax estimate is shown. ${confirm}</p>`;
  }
  if (tax.kind === 'iso') {
    return `<p class="note">Estimate: the value above your price is ${money(tax.gain)}. Exercising incentive stock
      options (ISOs) is usually not ordinary income, but this amount may count for the alternative minimum tax
      (AMT). ${confirm}</p>`;
  }
  const held = tax.withholding === null ? ''
    : ` Estimated withholding: ${money(tax.withholding)} (${tax.lines.map((/** @type {Row} */ l) => (
      `${esc(l.label)} ${Math.round(l.rate * 1e6) / 1e4}%: ${money(l.amount)}`)).join(', ')}). It is not part of the
      price.`;
  return `<p class="note">Estimate: taxable gain ${money(tax.gain)} (value above your price).${held} ${confirm}</p>`;
}

/** The terms the server worked out, with the signature under them. */
/** The terms of a request as a table, from the figures in them. */
function termsTable(/** @type {Row} */ t) {
  const cashOut = t.kind === 'cashout';
  const pairs = /** @type {[string, string][]} */ ([
    ['Company', esc(t.company)], ['Holder', esc(t.holder)], ['Award', esc(t.grantNumber)], ['Units', num(t.units)],
  ]);
  if (cashOut) {
    pairs.push(['Settlement price per share', money(t.pricePerShare)], ['Your exercise price', money(t.exercisePrice)],
      ['Paid per unit', money(t.paidPerUnit)], ['Payment to you', money(t.amount)]);
  } else {
    pairs.push(['Price per unit', money(t.pricePerUnit)], ['Total price', money(t.totalPrice)]);
    if (t.method === 'net') {
      pairs.push(['Value per share', money(t.valuePerShare)], ['Shares kept back', num(t.withheldShares)],
        ['Shares issued to you', num(t.issuedShares)]);
    } else pairs.push(['You pay', money(t.amountDue)]);
  }
  return rows(pairs);
}

/**
 * What was signed, as stored with the signature: nothing is worked out again.
 * @param {Row | null | undefined} signed
 * @returns {string} empty when no terms were kept
 */
export function signedExerciseHtml(signed) {
  const t = signed?.terms;
  if (!t) return '';
  return `<details class="signed-copy"><summary>View what was signed</summary><p class="muted">Signed by ${
    esc(signed.name)} on ${esc(String(signed.at || '').slice(0, 10))}.</p>${termsTable(t)}${
    companyDocumentsHtml(t.agreement ? [t.agreement] : [])}</details>`;
}

function quoteHtml(/** @type {Row} */ quote) {
  const t = quote.terms;
  const cashOut = t.kind === 'cashout';
  const words = cashOut ? AGREEMENT.cashout : AGREEMENT[t.method === 'net' ? 'net' : 'cash']
    + (t.early ? AGREEMENT.early : '');
  const election = t.early ? `<p class="note"><b>83(b) election:</b> it must reach the IRS within 30 days of the
    exercise date, with no extension. If the exercise were today, that is
    ${esc(quote.electionDueIfToday)}. Ask your own tax
    adviser.</p>` : '';
  return `<div class="note-box"><h3>${cashOut ? 'Cash-out request' : 'Exercise agreement'}</h3>${termsTable(t)}
    ${estimateHtml(quote.estimate, t.early)}${election}
    ${companyDocumentsHtml(t.agreement ? [t.agreement] : [])}<p>${words}</p>
    <form class="stack" data-portal-form="exercise-sign" data-grant="${esc(quote.grantId)}">
    <label>Type your full name to sign<input name="name" maxlength="200" autocomplete="name" required></label>
    <label class="check"><input type="checkbox" name="agree" required> I have read this and agree.</label>
    <label>Note to the company (optional)<input name="note" maxlength="500"></label><p class="error" role="alert"></p>
    <div class="row"><button class="btn primary">Sign and send</button>
    <button type="button" class="btn ghost" data-portal-act="quote-close">Back</button></div></form></div>`;
}

function exerciseStart(/** @type {Row} */ award, /** @type {Row} */ can) {
  const max = Math.max(can.units, can.earlyUnits);
  if (!max) return '';
  const method = can.net && can.units ? `<label>Paid by<select name="method"><option value="cash">Cash</option>
    <option value="net">Net exercise (shares kept back)</option></select></label>` : '';
  const early = can.earlyUnits ? `<label class="check"><input type="checkbox" name="early"> Include units not yet vested
    (early exercise, up to ${num(can.earlyUnits)})</label>` : '';
  return `<form class="stack" data-portal-form="exercise-quote" data-grant="${esc(award.id)}">
    <p class="muted">Exercise: read the terms, sign, and the company approves before anything is paid.</p>
    <div class="row"><label>Units (vested: up to ${num(can.units)})<input name="shares" type="number" min="1"
    max="${max}" step="1" value="${esc(can.units || can.earlyUnits)}" required></label>${method}</div>${early}
    <p class="error" role="alert"></p>
    <div class="row"><button class="btn primary">Review terms</button></div></form>`;
}

function cashOutStart(/** @type {Row} */ award, /** @type {Row} */ can, /** @type {Row} */ window) {
  if (!can.cashOutUnits || !window) return '';
  return `<form class="stack" data-portal-form="exercise-quote" data-grant="${esc(award.id)}" data-kind="cashout">
    <p class="muted">Cash-out: you can ask until ${esc(window.closesOn)}, at ${money(window.pricePerShare)} per share
    before any exercise price.</p><div class="row"><label>Units to cash out (up to ${num(can.cashOutUnits)})
    <input name="shares" type="number" min="1" max="${can.cashOutUnits}" step="1" value="${can.cashOutUnits}" required>
    </label></div><p class="error" role="alert"></p>
    <div class="row"><button class="btn">Review cash-out</button></div></form>`;
}

/**
 * What can be asked for on one award; null when the server offers nothing beyond the simple request.
 * @param {Row} view what /me returned
 * @param {Row} award from the snapshot
 * @param {Row | null} quote the terms being read, if any
 * @returns {string | null}
 */
export function awardRequestHtml(view, award, quote) {
  const can = view.exercise?.awards?.[award.id];
  if (!can) return null;
  if (quote && quote.grantId === award.id) return quoteHtml(quote);
  return exerciseStart(award, can) + cashOutStart(award, can, view.exercise.cashOut);
}

/** How to pay and the form to say it is done. */
function paymentHtml(/** @type {Row} */ view, /** @type {Row} */ r) {
  const payment = view.exercise?.payment;
  const how = payment?.instructions
    ? `<pre class="pay-to">${esc(payment.instructions)}</pre><p class="muted">Check these with the company by a
      route you already know before you send money, especially if they changed (last change
    ${esc(payment.updatedOn)}).</p>`
    : '<p class="note">The company has not entered payment instructions. Ask them how to pay.</p>';
  if (r.status !== 'awaiting_payment') return '';
  const receipt = view.canUpload ? `<label>Receipt (optional: PDF, PNG or JPEG)<input name="receipt" type="file"
    accept=".pdf,.png,.jpg,.jpeg"></label>` : '';
  return `<div class="note-box"><h3>Pay ${money(r.cost)} by ${esc(r.payBy)}</h3>
    <p>Put the reference <b>${esc(r.reference)}</b> on your payment. If no payment is reported by that date, the request
    is cancelled.</p>${how}
    <form class="stack" data-portal-form="exercise-payment" data-id="${esc(r.id)}">
    <label>Your payment's reference number<input name="reference" maxlength="100" required></label>
    <label>Date paid<input name="paidOn" type="date"></label>${receipt}<p class="error" role="alert"></p>
    <div class="row"><button class="btn primary">I have paid</button></div></form></div>`;
}

function requestHtml(/** @type {Row} */ view, /** @type {Row} */ r) {
  const [tag, words] = STATUS[r.status] || ['', r.status];
  const what = r.kind === 'cashout' ? 'Cash-out' : r.method === 'net' ? 'Net exercise' : r.early ? 'Early exercise'
    : 'Exercise';
  const amount = r.kind === 'cashout' ? `payment to you ${money(r.cost)}` : `to pay ${money(r.cost)}`;
  const facts = [`${num(r.shares)} units, ${amount}`, r.reference && `reference ${esc(r.reference)}`,
    r.paid && `you reported paying on ${esc(r.paid.paidOn)}`,
    r.electionDue && `<b>83(b) election due ${esc(r.electionDue)}</b>`,
    r.decisionNote && esc(r.decisionNote)].filter(Boolean).join(' · ');
  const open = r.kind === 'cashout' ? r.status === 'pending' : CANCELLABLE.includes(r.status);
  const cancel = open && (r.tracked ? !r.confirmed : r.status === 'pending')
    ? `<button class="btn small" data-portal-act="cancel" data-id="${esc(r.id)}">Cancel request</button>` : '';
  return `<div class="request"><p><b>${what}: ${esc(r.grantLabel)}</b> <span class="tag ${tag}">${esc(words)}</span></p>
    <p class="muted">${facts}</p>${r.status === 'awaiting_payment' ? paymentHtml(view, r) : ''}${
    signedExerciseHtml(r.signed)}${cancel}</div>`;
}

/**
 * The holder's requests, when the server follows them through payment.
 * @param {Row} view
 * @returns {string | null}
 */
export function requestsHtml(view) {
  if (!view.exercise) return null;
  const list = view.requests || [];
  return `<section class="card scroll"><h2>Your exercise and cash-out requests</h2>${list.length
    ? list.map((/** @type {Row} */ r) => requestHtml(view, r)).join('')
    : '<p class="muted">You have not asked for anything.</p>'}</section>`;
}
