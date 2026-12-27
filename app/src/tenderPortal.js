// @ts-check
// Tender offers in the holder portal: the terms of an offer and the holder's own answer.
import { prefixOf } from './currency.js';
import { companyDocumentsHtml } from './portalDocuments.js';

/** @typedef {Record<string, any>} Row */

const esc = (/** @type {unknown} */ s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
));
const num = (/** @type {number} */ n) => Number(n).toLocaleString('en-US');

const STATE = /** @type {Record<string, string>} */ ({
  upcoming: 'Not open yet', open: 'Open', closed: 'Closed', settled: 'Settled', cancelled: 'Cancelled',
});

function answerForm(/** @type {Row} */ t) {
  if (t.state !== 'open') return '';
  return `<form class="row" data-portal-form="tender" data-offer="${esc(t.id)}">
    <label>Shares you would sell (0 withdraws)<input name="shares" inputmode="numeric" required
      pattern="[0-9]+" value="${esc(t.elected || '')}"></label>
    <button class="btn primary" type="submit">Send</button><p class="error" role="alert"></p></form>`;
}

function card(/** @type {Row} */ t) {
  const price = prefixOf(t.currency) + Number(t.price).toLocaleString('en-US', { minimumFractionDigits: 2,
    maximumFractionDigits: 6 });
  return `<section class="card"><h2>${esc(t.name)}</h2><p><span class="tag">${STATE[t.state]}</span></p>
    <p>${esc(t.buyer)} offers to buy up to ${num(t.maxShares)} ${esc(t.className)} shares at ${esc(price)} each,
    from ${esc(t.opensOn)} to ${esc(t.closesOn)}.</p>
    <p>You may offer up to <b>${num(t.limit)}</b> shares. ${t.elected ? `You have offered <b>${num(t.elected)}</b>.`
    : 'You have not offered any.'}</p>
    <p class="muted">If more is offered than wanted, only part of yours is bought. You do not have to sell. This is
    not advice; ask your own adviser about tax.</p>${companyDocumentsHtml(t.documents)}${answerForm(t)}</section>`;
}

/**
 * @param {Row} view what /api/portal/me sent
 * @returns {string}
 */
export const tendersHtml = (view) => (view.tenders || []).map(card).join('');

/**
 * Send the holder's answer.
 * @param {(path: string, body: object) => Promise<any>} api
 * @param {HTMLFormElement} form
 * @returns {Promise<string>} what to tell the holder
 */
export async function sendElection(api, form) {
  const typed = /** @type {HTMLInputElement} */ (form.elements.namedItem('shares')).value.trim();
  const shares = /^\d+$/.test(typed) ? Number(typed) : -1;
  await api(`/tenders/${encodeURIComponent(String(form.dataset.offer))}/election`, { shares });
  return shares ? 'Your answer was recorded. You can change it until the offer closes.' : 'Withdrawn.';
}
