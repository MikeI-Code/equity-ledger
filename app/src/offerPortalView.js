// @ts-check
// The holder's offers: the terms to read, and accepting or declining them. Everything shown comes from the server; this
// file imports nothing from the admin code.
import { priceDigits } from './fmt.js';
import { displayPrefix } from './currency.js';
import { companyDocumentsHtml } from './portalDocuments.js';

/** @typedef {Record<string, any>} Row */

const CHARS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (/** @type {unknown} */ s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => /** @type {Record<string, string>} */ (CHARS)[c]);
const num = (/** @type {number} */ n) => Number(n || 0).toLocaleString('en-US');
const price = (/** @type {number} */ n) => displayPrefix() + Number(n || 0).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, priceDigits(n)),
});

const LABELS = /** @type {[string, string, ((v: any) => string)?][]} */ ([
  ['company', 'Company'], ['holder', 'Offered to'], ['grantNumber', 'Grant number'], ['awardType', 'Type'],
  ['plan', 'Plan'], ['grantDate', 'Grant date'], ['units', 'Number of units', num],
  ['pricePerUnit', 'Price per unit', price], ['vestingStart', 'Vesting starts'],
  ['vestingMonths', 'Vesting months', num], ['cliffMonths', 'Cliff months', num], ['expiresOn', 'Award expires'],
  ['afterLeaving', 'Time to exercise after leaving'],
]);

/** The terms as two tables: what is granted, and when it vests. */
function termsHtml(/** @type {Row} */ terms) {
  const rows = LABELS.filter(([key]) => terms[key] !== undefined && terms[key] !== '')
    .map(([key, label, show]) => `<tr><th>${label}</th><td>${esc(show ? show(terms[key]) : terms[key])}</td></tr>`)
    .join('');
  const schedule = terms.schedule.length ? `<details><summary>Vesting schedule</summary><table><thead><tr><th>Date</th>
    <th class="r">Units</th></tr></thead><tbody>${terms.schedule.map((/** @type {Row} */ r) => (
    `<tr><td>${esc(r.date)}</td><td class="r">${num(r.units)}</td></tr>`)).join('')}</tbody></table></details>` : '';
  const conditions = terms.conditions.length ? `<p>Some units vest only on results:</p><ul>${terms.conditions
    .map((/** @type {Row} */ c) => `<li>${esc(c.name)}: ${esc(c.size)}${c.due ? `, due ${esc(c.due)}` : ''}</li>`)
    .join('')}</ul>` : '';
  return `<table><tbody>${rows}</tbody></table>${schedule}${conditions}`;
}

/** The signing step, for an award whose grant notice has to be signed first. */
function signingHtml(/** @type {Row} */ offer) {
  const s = offer.signature;
  if (!s || s.dead) return '<p class="note">The company has not sent your grant notice for signature yet.</p>';
  if (s.outdated) {
    return '<p class="note">The terms changed after your grant notice was sent. The company needs to send a new one.'
      + '</p>';
  }
  if (s.signed) return '<p><span class="tag ok">Grant notice signed</span></p>';
  return `<p>Sign the grant notice, then accept.</p>
    <button type="button" class="btn primary" data-portal-act="sign" data-env="${esc(s.envelopeId)}"
    data-signer="${esc(s.signerId)}">Sign the grant notice</button>
    <div data-embed-for="${esc(s.envelopeId)}"></div>`;
}

function answerHtml(/** @type {Row} */ offer) {
  if (offer.answer) {
    const word = offer.answer.response === 'accept' ? 'accepted' : 'declined';
    return `<p class="note">You ${word} this offer on ${esc(offer.answer.answeredAt.slice(0, 10))}. The company will
      add it to its records.</p>`;
  }
  const ready = !offer.needsSignature || (offer.signature?.signed && !offer.signature.outdated);
  const accept = ready ? `<label>Type your full name<input name="name" maxlength="200" autocomplete="name" required>
    </label><label class="check"><input type="checkbox" name="read" required> I have read these terms and accept
    the award.</label>` : '';
  return `${offer.needsSignature ? signingHtml(offer) : ''}
    <form class="stack" data-portal-form="offer-accept" data-grant="${esc(offer.grantId)}"
    data-hash="${esc(offer.termsHash)}">${accept}<p class="error" role="alert"></p><div class="row">
    ${ready ? '<button class="btn primary">Accept</button>' : ''}
    <button type="button" class="btn danger" data-portal-act="offer-decline" data-grant="${esc(offer.grantId)}"
    data-hash="${esc(offer.termsHash)}">Decline</button></div></form>`;
}

/**
 * The terms and documents a holder accepted, as stored with the answer.
 * @param {Row | null | undefined} signed
 * @returns {string} empty when no terms were kept
 */
export function signedOfferHtml(signed) {
  const t = signed?.terms;
  if (!t) return '';
  return `<details class="signed-copy"><summary>View what was signed</summary><p class="muted">Accepted by ${
    esc(signed.name)} on ${esc(String(signed.at || '').slice(0, 10))}.</p>${
    termsHtml({ ...t, schedule: t.schedule || [], conditions: t.conditions || [] })}${
    companyDocumentsHtml(t.documents)}</details>`;
}

function acceptancesHtml(/** @type {Row[]} */ list) {
  if (!list.length) return '';
  return `<section class="card scroll"><h2>Offers you accepted</h2>${list.map((a) => (
    `<div class="request"><p><b>${esc(a.grantLabel)}</b></p>${signedOfferHtml(a.signed)}</div>`)).join('')}</section>`;
}

/**
 * @param {Row} view what /me returned
 * @returns {string} HTML, empty when nothing is offered or was accepted
 */
export function offersHtml(view) {
  const open = (view.offers || []).map((/** @type {Row} */ o) => `<section class="card scroll">
    <h2>Award offered to you: ${esc(o.terms.grantNumber)}</h2>
    <p class="muted">${o.acceptBy ? `Accept by ${esc(o.acceptBy)}. After that the offer closes. ` : ''}This is not tax
    or legal advice. Ask your own adviser if you are unsure.</p>
    ${termsHtml(o.terms)}${companyDocumentsHtml(o.terms.documents)}${answerHtml(o)}</section>`).join('');
  return open + acceptancesHtml(view.acceptances || []);
}
