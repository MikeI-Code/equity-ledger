// @ts-check
// The Currency page: the reporting currency, the exchange rates the company has recorded, and recording a purchase
// or a SAFE agreed in another currency (currency.js).
import {
  CURRENCIES, FX_FIELDS, reportingCurrency, prefixOf, converted, rateOn,
} from './currency.js';
import { effectiveLedger } from './corrections.js';
import { isDay } from './ledgerRules.js';
import {
  input, select, problemBox, forgetDraft, formValues, text, refuse, commit, record,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, any>} Row */

/** @type {PageContext} */
let ctx;

const data = () => /** @type {Row} */ (/** @type {unknown} */ (ctx.data));
const rates = () => /** @type {Row[]} */ (data().fxRates || []);
const others = () => CURRENCIES.filter((c) => c !== reportingCurrency(data()));
const locked = () => /** @type {Row[]} */ (data().ledger).some((e) => e.fx || e.entry?.fx);
const options = (/** @type {string[]} */ list) => list.map((c) => /** @type {[string, string]} */ ([c, c]));
const figure = (/** @type {number} */ n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 10 });

function reportingCard() {
  const current = reportingCurrency(data());
  if (locked()) {
    return `<section class="card narrow"><h2>Reporting currency</h2><p><b>${current}</b></p><p class="muted">It cannot
      change: recorded transactions were converted into it.</p></section>`;
  }
  return `<section class="card narrow"><h2>Reporting currency</h2><p class="muted">Every total, price and report is in
    this currency. Changing it does not convert anything already recorded: it only relabels it.</p>
    <form class="grid-form" data-form="fx-reporting">
    ${select('fx-reporting', 'currency', 'Currency', options(CURRENCIES), { value: current })}
    ${problemBox('fx-reporting')}<button class="btn" type="submit">Change</button></form></section>`;
}

function rateRows() {
  return [...rates()].sort((a, b) => b.date.localeCompare(a.date)).map((r) => `<tr><td>${ctx.esc(r.date)}</td>
    <td>1 ${ctx.esc(r.currency)} = ${figure(r.rate)} ${ctx.esc(reportingCurrency(data()))}</td>
    <td>${ctx.esc(r.source)}</td><td>${ctx.esc(r.by)}</td><td class="r">
    <button type="button" class="btn small" data-act="fx-rate-remove" data-id="${ctx.esc(r.id)}">Remove</button></td>
    </tr>`).join('');
}

function ratesCard() {
  const table = rates().length
    ? `<table><thead><tr><th>Date</th><th>Rate</th><th>Source</th><th>Recorded by</th><th></th></tr></thead>
      <tbody>${rateRows()}</tbody></table>` : '<p class="muted">No rates recorded yet.</p>';
  return `<section class="card"><h2>Exchange rates</h2><p class="muted">The app fetches no rates. Record the rate you
    used and where it came from. Removing one does not change transactions already recorded with it.</p>${table}
    <form class="row" data-form="fx-rate">
    ${select('fx-rate', 'currency', 'Currency', options(others()))}
    ${input('fx-rate', 'rate', `${reportingCurrency(data())} for 1 unit`, { attrs: 'inputmode="decimal" required' })}
    ${input('fx-rate', 'date', 'Date', { type: 'date', value: ctx.today(), attrs: 'required' })}
    ${input('fx-rate', 'source', 'Source', { attrs: 'required maxlength="120"' })}
    ${problemBox('fx-rate')}<button class="btn" type="submit">Record rate</button></form></section>`;
}

function dealForm() {
  const people = /** @type {Row[]} */ (data().stakeholders)
    .map((s) => /** @type {[string, string]} */ ([s.id, s.name]));
  const classes = /** @type {Row[]} */ (data().classes).map((c) => /** @type {[string, string]} */ ([c.id, c.name]));
  return `<section class="card narrow"><h2>Record a deal in another currency</h2><p class="muted">The rate used is the
    latest one recorded on or before the date of the deal.</p><form class="grid-form" data-form="fx-deal">
    ${select('fx-deal', 'kind', 'What', [['issue', 'Shares bought'], ['safe', 'SAFE investment']])}
    ${select('fx-deal', 'holderId', 'Who', people)}
    ${select('fx-deal', 'currency', 'Currency', options(others()))}
    ${input('fx-deal', 'date', 'Date', { type: 'date', value: ctx.today(), attrs: 'required' })}
    ${input('fx-deal', 'original', 'Price per share, or amount invested, in that currency', {
    attrs: 'inputmode="decimal" required',
  })}
    ${select('fx-deal', 'classId', 'Share class', classes, { hint: 'for shares' })}
    ${input('fx-deal', 'shares', 'Number of shares', { attrs: 'inputmode="numeric"', hint: 'for shares' })}
    ${input('fx-deal', 'cap', 'Valuation cap', {
    attrs: 'inputmode="decimal"', hint: `for a SAFE, in ${reportingCurrency(data())}`,
  })}
    ${input('fx-deal', 'discount', 'Discount %', { attrs: 'inputmode="decimal"', hint: 'for a SAFE' })}
    ${problemBox('fx-deal')}<button class="btn primary" type="submit">Record</button></form></section>`;
}

function dealsCard() {
  const rows = /** @type {Row[]} */ (effectiveLedger(data())).filter((e) => e.fx).map((e) => {
    const what = FX_FIELDS[e.type] === 'amount' ? 'Amount' : 'Price per share';
    const own = prefixOf(e.fx.currency) + figure(e.fx.original);
    const value = prefixOf(reportingCurrency(data())) + figure(e[FX_FIELDS[e.type]]);
    return `<tr><td>${ctx.esc(e.date)}</td><td>${ctx.holderName(e.holderId)}</td><td>${what}</td>
      <td class="r">${ctx.esc(own)}</td><td class="r">${figure(e.fx.rate)} (${ctx.esc(e.fx.rateDate)})</td>
      <td class="r">${ctx.esc(value)}</td></tr>`;
  }).join('');
  if (!rows) return '';
  return `<section class="card scroll"><h2>Deals in other currencies</h2><table><thead><tr><th>Date</th><th>Who</th>
    <th>Figure</th><th class="r">As agreed</th><th class="r">Rate used</th><th class="r">Recorded as</th></tr></thead>
    <tbody>${rows}</tbody></table></section>`;
}

const page = () => `<div class="head"><h1>Currency</h1></div>${reportingCard()}${ratesCard()}${dealForm()}
  ${dealsCard()}`;

const number = (/** @type {string} */ typed) => Number(typed.replaceAll(',', ''));

function saveReporting(/** @type {Submission} */ submission) {
  const currency = text(formValues(submission.form), 'currency');
  if (!CURRENCIES.includes(currency) || currency === reportingCurrency(data())) return false;
  (async () => {
    const question = `Show this company in ${currency}? Figures already recorded are not converted.`;
    if (!await ctx.sure(question)) return;
    const problems = await commit(ctx, (before) => {
      const company = /** @type {Row} */ (before.company);
      const was = company.currency;
      company.currency = currency;
      return (after) => { /** @type {Row} */ (after.company).currency = was; };
    });
    if (problems.length) refuse(ctx, submission, 'fx-reporting', problems);
    else ctx.render();
  })();
  return false;
}

function saveRate(/** @type {Submission} */ submission) {
  const values = formValues(submission.form);
  const rate = {
    id: 'fx_' + crypto.randomUUID(), currency: text(values, 'currency'), rate: number(text(values, 'rate')),
    date: text(values, 'date'), source: text(values, 'source').slice(0, 120), by: ctx.user.email,
    recorded: new Date().toISOString(),
  };
  const problems = [];
  if (!others().includes(rate.currency)) problems.push('Choose a currency other than the reporting one.');
  if (!(rate.rate > 0) || !Number.isFinite(rate.rate)) problems.push('Enter a rate above zero.');
  if (!isDay(rate.date) || rate.date > ctx.today()) problems.push('Enter a date up to today.');
  if (!rate.source) problems.push('Say where the rate came from.');
  if (problems.length) return refuse(ctx, submission, 'fx-rate', problems);
  forgetDraft('fx-rate');
  data().fxRates = [...rates(), rate];
  ctx.save();
  return undefined;
}

async function onRemoveRate(/** @type {HTMLElement} */ button) {
  if (!await ctx.sure('Remove this rate? Transactions already recorded keep it.')) return;
  data().fxRates = rates().filter((r) => r.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

/** The fields a SAFE or a share purchase has besides its money, or what is missing. */
function dealFields(/** @type {Record<string, string | string[]>} */ values, /** @type {string} */ kind) {
  if (kind === 'issue') {
    const shares = number(text(values, 'shares'));
    if (!Number.isSafeInteger(shares) || shares <= 0) return { problem: 'Enter a whole number of shares.' };
    return { fields: { classId: text(values, 'classId'), shares } };
  }
  const cap = number(text(values, 'cap') || '0');
  const discount = number(text(values, 'discount') || '0') / 100;
  if (!(cap >= 0) || !(discount >= 0 && discount < 1)) return { problem: 'Check the cap and the discount.' };
  const count = /** @type {Row[]} */ (data().ledger).filter((t) => t.type === 'safe' && t.kind !== 'note').length;
  return { fields: { kind: 'safe', cap, discount, rate: 0, maturity: '', label: 'SAFE-' + (count + 1) } };
}

function saveDeal(/** @type {Submission} */ submission) {
  const values = formValues(submission.form);
  const kind = text(values, 'kind') === 'safe' ? 'safe' : 'issue';
  const currency = text(values, 'currency');
  const date = text(values, 'date');
  const original = number(text(values, 'original'));
  const stop = (/** @type {string} */ why) => refuse(ctx, submission, 'fx-deal', [why]);
  if (!isDay(date) || date > ctx.today()) return stop('Enter a date up to today.');
  if (!text(values, 'holderId')) return stop('Choose who the deal is with.');
  if (!(original > 0) || !Number.isFinite(original)) return stop('Enter a price or amount above zero.');
  const rate = rateOn(data(), currency, date);
  if (!rate) return stop(`Record a rate for ${currency} dated on or before ${date} first.`);
  const { fields, problem } = dealFields(values, kind);
  if (!fields) return stop(problem || '');
  const entry = {
    id: 'tx_' + crypto.randomUUID(), type: kind, date, holderId: text(values, 'holderId'), ...fields,
    [FX_FIELDS[kind]]: converted(kind, original, rate.rate),
    fx: { currency, original, rate: rate.rate, rateDate: rate.date },
    by: ctx.user.email, recorded: new Date().toISOString(),
  };
  record(ctx, submission, 'fx-deal', [entry], 'Recorded.');
  return false;
}

/**
 * @param {PageContext} context
 * @returns {import('./registry.js').Feature}
 */
export function currencyFeature(context) {
  ctx = context;
  return {
    pages: { currency: page },
    nav: [{ group: 'Company', page: 'currency', label: 'Currency', after: 'settings' }],
    actions: {
      'fx-rate-remove': onRemoveRate,
    },
    forms: {
      'fx-reporting': saveReporting,
      'fx-rate': saveRate,
      'fx-deal': saveDeal,
    },
    saved: { 'fx-rate': 'Rate recorded.' },
  };
}
