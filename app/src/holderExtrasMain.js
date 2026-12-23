// @ts-check
// Holder portal: the behaviour of holderExtrasView.js. portalMain.js draws the cards and calls
// resetHolderExtras() whenever the sign-in screen is shown, so nothing carries over to the next person.

import { beneficiariesHtml, emptyExtras, shownPrice, totalPercent, valueResultsHtml } from './holderExtrasView.js';
import { roundPrice } from './money.js';

let state = emptyExtras();
export const holderExtrasState = () => state;
export const resetHolderExtras = () => {
  state = emptyExtras();
};

/**
 * @typedef {{ api: (path: string, body?: object) => Promise<any>, view: () => any,
 *   signedOut: () => void }} Portal what this needs from the page
 */

function redrawBeneficiaries() {
  const card = document.querySelector('[data-beneficiaries]');
  if (card) card.innerHTML = beneficiariesHtml(state);
}

/**
 * @param {Portal} portal
 * @param {string} id a certificate, or '' for the statement
 */
function download(portal, id) {
  const downloads = portal.view()?.snapshot?.downloads;
  const certificate = downloads?.certificates.find((/** @type {any} */ c) => c.id === id);
  const html = id ? certificate?.html : downloads?.statement;
  if (!html) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const name = id ? 'certificate-' + certificate.label : 'equity-statement';
  link.download = name.replace(/[^A-Za-z0-9._-]+/g, '-') + '.html';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}

/**
 * @param {Portal} portal
 * @param {(error: string) => void} fail
 * @param {() => Promise<void>} work
 */
async function attempt(portal, fail, work) {
  try {
    await work();
  } catch (e) {
    const error = /** @type {Error & { status?: number }} */ (e);
    if (error.status === 401) portal.signedOut();
    else fail(error.message);
  }
}

/**
 * @param {Portal} portal
 * @param {HTMLElement} button
 */
async function onHolderAction(portal, button) {
  const act = button.dataset.holderAct;
  const id = button.dataset.id || '';
  const blank = { name: '', relationship: '', contact: '', percent: '' };
  if (act === 'download') return download(portal, id);
  if (act === 'beneficiary-add') state.beneficiaries?.push(blank);
  if (act === 'beneficiary-remove') state.beneficiaries?.splice(Number(id), 1);
  if (act === 'beneficiary-close') state.beneficiaries = null;
  state.message = '';
  if (act === 'beneficiary-open') {
    await attempt(portal, (message) => {
      state.message = message;
    }, async () => {
      const mine = state;
      const answer = await portal.api('/beneficiaries');
      mine.beneficiaries = answer.beneficiaries.length ? answer.beneficiaries : [blank];
    });
  }
  redrawBeneficiaries();
}

/**
 * @param {Portal} portal
 * @param {HTMLFormElement} form
 */
async function saveBeneficiaries(portal, form) {
  const show = (/** @type {string} */ message) => {
    const line = form.querySelector('.error');
    if (line) line.textContent = message;
  };
  show('');
  await attempt(portal, show, async () => {
    const mine = state;
    const answer = await portal.api('/beneficiaries', { beneficiaries: state.beneficiaries });
    mine.beneficiaries = null;
    mine.message = answer.beneficiaries.length ? 'Saved.' : 'Saved. You have not named anyone.';
    redrawBeneficiaries();
  });
}

/**
 * @param {Portal} portal
 * @param {HTMLInputElement} input
 */
function onHolderInput(portal, input) {
  const index = input.dataset.beneficiary;
  if (index !== undefined && state.beneficiaries) {
    const entry = state.beneficiaries[Number(index)];
    Object.assign(entry, { [input.name]: input.value });
    const total = document.querySelector('[data-beneficiary-total]');
    if (total) total.textContent = String(totalPercent(state.beneficiaries));
    return;
  }
  const view = portal.view()?.snapshot?.valueView;
  if (!view || input.dataset.valuePrice === undefined || input.value === '') return;
  state.price = roundPrice(Number(input.value));
  const price = shownPrice(view, state.price);
  for (const other of document.querySelectorAll('[data-value-price]')) {
    if (other !== input) /** @type {HTMLInputElement} */ (other).value = String(price);
  }
  const results = document.querySelector('[data-value-results]');
  if (results) results.innerHTML = valueResultsHtml(view, price);
}

/** @param {Portal} portal */
export function installHolderExtras(portal) {
  document.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('[data-holder-act]');
    if (button) void onHolderAction(portal, /** @type {HTMLElement} */ (button));
  });
  document.addEventListener('input', (event) => {
    onHolderInput(portal, /** @type {HTMLInputElement} */ (event.target));
  });
  document.addEventListener('submit', (event) => {
    const form = /** @type {HTMLElement} */ (event.target).closest('[data-holder-form="beneficiaries"]');
    if (!form) return;
    event.preventDefault();
    void saveBeneficiaries(portal, /** @type {HTMLFormElement} */ (form));
  });
}
