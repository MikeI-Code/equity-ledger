// @ts-check
// The Tender offers page: record an offer, see the elections holders made in the portal, and settle it into ledger
// entries after it closes (tender.js).
import { offerState, offerProblem, settlement, settlementOf, BUYER_COMPANY } from './tender.js';
import { tenderElections } from './portalAdmin.js';
import { serverMode } from './store.js';
import { previewEntries } from './ledgerCheck.js';
import {
  input, select, checkbox, problemBox, forgetDraft, formValues, text, list, refuse, commitEntries,
} from './formKit.js';
import { publishHolders } from './publishHolders.js';
import { savedWords } from './saveOutcome.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./tender.js').Offer} Offer */
/** @typedef {Record<string, any>} Row */

/** @type {PageContext} */
let ctx;
/** The worked-out settlement on screen; it is worked out again before it is recorded. */
let preview = /** @type {{offerId: string, elections: Row[], made: ReturnType<typeof settlement>} | null} */ (null);
let message = '';

const data = () => /** @type {Row} */ (/** @type {unknown} */ (ctx.data));
const offers = () => /** @type {Offer[]} */ (data().tenderOffers || []);
const number = (/** @type {string} */ typed) => (typed ? Number(typed.replaceAll(',', '')) : 0);
const newId = () => 'tx_' + crypto.randomUUID();

const STATES = {
  upcoming: 'Not open yet', open: 'Open', closed: 'Closed, not settled', settled: 'Settled', cancelled: 'Cancelled',
};

function actions(/** @type {Offer} */ offer, /** @type {string} */ state) {
  const button = (/** @type {string} */ act, /** @type {string} */ label) => (
    `<button type="button" class="btn small" data-act="${act}" data-id="${ctx.esc(offer.id)}">${label}</button>`
  );
  if (state === 'closed') {
    return button('tender-preview', 'Work out settlement') + ' ' + button('tender-cancel', 'Cancel');
  }
  return state === 'open' || state === 'upcoming' ? button('tender-cancel', 'Cancel offer') : '';
}

function offerCard(/** @type {Offer} */ offer) {
  const state = offerState(data(), offer, ctx.today());
  const buyer = offer.buyer === BUYER_COMPANY ? 'The company' : ctx.holderName(offer.buyer);
  const sold = settlementOf(data(), offer.id).reduce((a, e) => a + e.shares, 0);
  const who = offer.holderIds.length ? offer.holderIds.map((id) => ctx.holderName(id)).join(', ')
    : 'Everyone holding the class';
  return `<section class="card"><h2>${ctx.esc(offer.name)}</h2><p><span class="tag">${STATES[state]}</span></p>
    <table><tbody>
    <tr><th scope="row">Buyer</th><td>${buyer}</td></tr>
    <tr><th scope="row">Shares</th><td>${ctx.clsName(offer.classId)}, at most ${ctx.num(offer.maxShares)} in all${
  offer.perHolderLimit ? `, ${ctx.num(offer.perHolderLimit)} per holder` : ''}</td></tr>
    <tr><th scope="row">Price per share</th><td>${ctx.price(offer.price)}</td></tr>
    <tr><th scope="row">Window</th><td>${ctx.esc(offer.opensOn)} to ${ctx.esc(offer.closesOn)}</td></tr>
    <tr><th scope="row">May take part</th><td>${who}</td></tr>
    ${sold ? `<tr><th scope="row">Bought</th><td>${ctx.num(sold)} shares</td></tr>` : ''}
    </tbody></table><p>${actions(offer, state)}</p>${previewHtml(offer)}</section>`;
}

function previewHtml(/** @type {Offer} */ offer) {
  if (preview?.offerId !== offer.id) return '';
  const { made } = preview;
  if (made.problem) return `<p class="error" role="alert">${ctx.esc(made.problem)}</p>`;
  const rows = made.rows.map((r) => `<tr><td>${ctx.holderName(r.holderId)}</td><td class="r">${ctx.num(r.elected)}</td>
    <td class="r">${ctx.num(r.eligible)}</td><td class="r">${ctx.num(r.accepted)}</td>
    <td class="r">${ctx.money(r.amount, 2)}</td></tr>`).join('');
  return `<h3>Settlement</h3><table><thead><tr><th>Holder</th><th class="r">Offered</th><th class="r">Can sell now</th>
    <th class="r">Taken</th><th class="r">To be paid</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="muted">Recording writes ${made.entries.length} ledger entries dated today. The app does not move money
    or handle tax: pay the holders yourself.</p>
    <button type="button" class="btn primary" data-act="tender-settle" data-id="${ctx.esc(offer.id)}">Record
    settlement</button>`;
}

function newForm() {
  const classes = /** @type {Row[]} */ (data().classes)
    .map((c) => /** @type {[string, string]} */ ([c.id, c.name]));
  const people = /** @type {Row[]} */ (data().stakeholders)
    .map((s) => /** @type {[string, string]} */ ([s.id, s.name]));
  const invited = people.map(([id, name]) => checkbox('tender-new', `h_${id}`, name)).join('');
  return `<section class="card narrow"><h2>New offer</h2><form class="grid-form" data-form="tender-new">
    ${input('tender-new', 'name', 'Name', { attrs: 'required maxlength="120"' })}
    ${select('tender-new', 'classId', 'Share class', classes)}
    ${input('tender-new', 'price', 'Price per share', { attrs: 'inputmode="decimal" required' })}
    ${select('tender-new', 'buyer', 'Buyer', [[BUYER_COMPANY, 'The company'], ...people])}
    ${input('tender-new', 'opensOn', 'Opens on', { type: 'date', value: ctx.today(), attrs: 'required' })}
    ${input('tender-new', 'closesOn', 'Last day', { type: 'date', attrs: 'required' })}
    ${input('tender-new', 'maxShares', 'Most shares bought in all', { attrs: 'inputmode="numeric" required' })}
    ${input('tender-new', 'perHolderLimit', 'Most per holder', { attrs: 'inputmode="numeric"', hint: 'optional' })}
    <fieldset><legend>Only these holders (leave all unticked for everyone holding the class)</legend>${invited}
    </fieldset>${problemBox('tender-new')}<button class="btn primary" type="submit">Record offer</button></form>
    </section>`;
}

function page() {
  const note = serverMode() ? '' : `<p class="notice">Holders answer in the holder portal, which needs the server.
    Here you can record offers, but no elections will arrive.</p>`;
  const cards = [...offers()].sort((a, b) => b.opensOn.localeCompare(a.opensOn)).map(offerCard).join('');
  return `<div class="head"><h1>Tender offers</h1></div><p class="muted">An offer to buy shares from holders at one
    price. Only fully vested shares can be offered. If more is offered than wanted, everyone is cut back in the same
    proportion. Tender offers are regulated: take legal advice. The app keeps the record only.</p>${note}
    ${message ? `<p class="error" role="alert">${ctx.esc(message)}</p>` : ''}${cards}${newForm()}`;
}

function saveOffer(/** @type {Submission} */ submission) {
  const values = formValues(submission.form);
  const people = /** @type {Row[]} */ (data().stakeholders).map((s) => s.id);
  const offer = {
    id: 'to_' + crypto.randomUUID(), name: text(values, 'name').trim().slice(0, 120),
    classId: text(values, 'classId'), price: number(text(values, 'price')), buyer: text(values, 'buyer'),
    opensOn: text(values, 'opensOn'), closesOn: text(values, 'closesOn'),
    maxShares: number(text(values, 'maxShares')), perHolderLimit: number(text(values, 'perHolderLimit')),
    holderIds: people.filter((id) => list(values, `h_${id}`).length > 0),
  };
  const problem = offerProblem(data(), offer)
    || (offer.closesOn < ctx.today() ? 'The last day is already past.' : '');
  if (problem) return refuse(ctx, submission, 'tender-new', [problem]);
  forgetDraft('tender-new');
  data().tenderOffers = [...offers(), offer];
  ctx.save();
  return undefined;
}

const offerOf = (/** @type {HTMLElement} */ button) => offers().find((o) => o.id === button.dataset.id);

async function onCancel(/** @type {HTMLElement} */ button) {
  if (!await ctx.sure('Cancel this offer? Holders can no longer answer it.')) return;
  data().tenderOffers = offers().map((o) => (o.id === button.dataset.id ? { ...o, cancelled: true } : o));
  preview = null;
  ctx.save();
  ctx.render();
}

/** Reads the elections and works the settlement out against the company as it is now. */
async function workOut(/** @type {string} */ offerId) {
  const { elections } = /** @type {{elections: any[]}} */ (await tenderElections(offerId));
  const offer = offers().find((o) => o.id === offerId);
  if (!offer) return null;
  const made = settlement(data(), offer, elections, { today: ctx.today(), newId });
  // the server takes new entries only in the name of who saves them, with the time
  const stamp = { by: ctx.user.email, recorded: new Date().toISOString() };
  return { offerId, elections, made: { ...made, entries: made.entries.map((e) => ({ ...e, ...stamp })) } };
}

async function onPreview(/** @type {HTMLElement} */ button) {
  message = '';
  try {
    preview = await workOut(String(button.dataset.id));
  } catch (e) {
    message = 'The elections could not be read: ' + /** @type {Error} */ (e).message;
  }
  ctx.render();
}

async function onSettle(/** @type {HTMLElement} */ button) {
  const offer = offerOf(button);
  if (!offer || !await ctx.sure('Record this settlement in the ledger? Entries cannot be edited afterwards.')) return;
  message = '';
  try {
    const fresh = await workOut(offer.id);
    if (!fresh) return;
    const shown = JSON.stringify(preview?.made.rows);
    preview = fresh;
    const problems = fresh.made.problem ? [] : previewEntries(ctx.data, /** @type {any} */ (fresh.made.entries));
    if (fresh.made.problem || problems.length) {
      message = fresh.made.problem || problems.map((p) => p.message).join(' ');
    } else if (JSON.stringify(fresh.made.rows) !== shown) {
      message = 'The elections or holdings changed. Check the new figures and record again.';
    } else {
      const refused = await commitEntries(ctx, fresh.made.entries);
      message = refused.join(' ');
      if (!refused.length) {
        preview = null;
        // the buyer is left out by publishHolders unless they have a portal page
        const concerned = [...fresh.made.rows.map((r) => String(r.holderId)), ...(offer.buyer ? [offer.buyer] : [])];
        if (!await publishHolders(ctx, concerned)) {
          message = `${savedWords(ctx, '')} Holder pages are not updated: publish them from Holder portal once saved.`;
        }
      }
    }
  } catch (e) {
    message = 'Not recorded: ' + /** @type {Error} */ (e).message;
  }
  ctx.render();
}

/**
 * @param {PageContext} context
 * @returns {import('./registry.js').Feature}
 */
export function tenderFeature(context) {
  ctx = context;
  preview = null;
  message = '';
  return {
    pages: { tenders: page },
    nav: [{ group: 'Equity', page: 'tenders', label: 'Tender offers', after: 'equity-events' }],
    actions: { 'tender-cancel': onCancel, 'tender-preview': onPreview, 'tender-settle': onSettle },
    forms: {
      'tender-new': saveOffer,
    },
    saved: { 'tender-new': 'Offer recorded.' },
  };
}
