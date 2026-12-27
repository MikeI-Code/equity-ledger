// @ts-check
// Anti-dilution on screen: what each protected class gets in a modelled round, the terms each preferred class
// carries, and recording an adjustment for a down round that was closed outside the round modeller.
import { deriveState, uid } from './model.js';
import { classesAt } from './equityEvents.js';
import { ANTI_DILUTION_TERMS, conversionPrice } from './antiDilution.js';
import { previewEntries } from './ledgerCheck.js';
import { roundPrice } from './money.js';
import {
  forgetDrafts, formValues, input, once, problemBox, record, refuse, select, text,
} from './formKit.js';
import { sayWhenSaved } from './saveOutcome.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./types.js').RoundModel} RoundModel */

const cell = (/** @type {string} */ text_) => `<td class="r">${text_}</td>`;
const termName = (/** @type {string | undefined} */ term) => (
  /** @type {Record<string, string>} */ (ANTI_DILUTION_TERMS)[term || ''] || 'No protection'
);
const PAY_TO_PLAY = 'Pay-to-play (an investor losing this protection by not buying into the round) is not modelled.';
const RECORD = 'ad-record';

/**
 * What the protected classes get in a modelled round; '' when no class is protected.
 * @param {PageContext} ctx
 * @param {RoundModel} r
 * @returns {string}
 */
export function antiDilutionCard(ctx, r) {
  const ad = r.antiDilution;
  if (!ad) return '';
  if (ad.infeasible) {
    return '<section class="card"><h2>Anti-dilution</h2><p class="error" role="alert">No share price satisfies these '
      + 'terms: the protected shares would take up the whole pre-money valuation. The figures on this page leave '
      + 'anti-dilution out, and the round cannot be closed like this.</p></section>';
  }
  const { esc, num, price } = ctx;
  const lines = ad.rows.map((a) => (
    `<tr><td>${esc(a.name)}</td><td>${termName(a.term)}</td>${cell(price(a.priceBefore))}`
    + `${cell(a.priceAfter < a.priceBefore ? price(a.priceAfter) : 'Not triggered')}`
    + `${cell(a.base == null ? '—' : num(a.base))}${cell(num(a.extra))}</tr>`
  ));
  const where = ad.inPreMoney
    ? 'The extra shares are counted in the pre-money, so they lower the new price and dilute the existing holders.'
    : 'The extra shares are left out of the pre-money, so the new investors are diluted by them too.';
  return '<section class="card scroll"><h2>Anti-dilution</h2><table><thead><tr><th>Class</th><th>Term</th>'
    + '<th class="r">Conversion price now</th><th class="r">After this round</th><th class="r">Shares counted (A)</th>'
    + `<th class="r">Extra common on conversion</th></tr></thead><tbody>${lines.join('')}</tbody></table>`
    + `<p class="muted">${where} Weighted average: new price = old price × (A + B) / (A + C). A is what was `
    + 'outstanding before the round as converted (broad-based adds outstanding options and warrants; the unissued '
    + 'pool is in neither). B is the shares the new money would have bought at the old price, C the shares it does '
    + 'buy. SAFE and note conversion shares and the pool increase are not counted in A or C, and SAFE caps are read '
    + `before these extra shares. ${PAY_TO_PLAY} Check the charter's own wording with your counsel.</p></section>`;
}

/**
 * The terms of each preferred class and the adjustments already recorded.
 * @param {PageContext} ctx
 * @returns {string}
 */
export function antiDilutionTermsCard(ctx) {
  const { data, esc, price } = ctx;
  const prefs = classesAt(data, deriveState(data, ctx.today())).filter((c) => c.kind === 'preferred');
  if (!prefs.length) return '';
  const options = [['none', 'No protection'], ...Object.entries(ANTI_DILUTION_TERMS)];
  const rows = prefs.map((c) => {
    const items = options.map(([v, words]) => (
      `<option value="${v}"${(c.antiDilution || 'none') === v ? ' selected' : ''}>${words}</option>`
    ));
    return `<label>${esc(c.name)} (converts at ${price(conversionPrice(c))})`
      + `<select name="term:${esc(c.id)}">${items.join('')}</select></label>`;
  });
  return '<section class="card"><h2>Anti-dilution terms</h2><p class="muted">What the charter gives each preferred '
    + `class when stock is later sold more cheaply. ${PAY_TO_PLAY}</p>`
    + `<form class="grid-form" data-form="ad-terms">${rows.join('')}<button class="btn">Save terms</button></form>`
    + recordForm(ctx, prefs) + recorded(ctx) + '</section>';
}

/** @param {PageContext} ctx @param {import('./types.js').ShareClass[]} prefs */
function recordForm(ctx, prefs) {
  return '<details><summary>Record an adjustment for a round closed elsewhere</summary>'
    + '<p class="muted">Closing a down round here records the adjustment itself. Use this for a round entered by '
    + 'hand, with the new conversion price your counsel worked out.</p>'
    + `<form class="grid-form" data-form="${RECORD}">`
    + select(RECORD, 'classId', 'Class', prefs.map((c) => [c.id, c.name]))
    + input(RECORD, 'date', 'Effective date', { type: 'date', value: ctx.today() })
    + input(RECORD, 'priceAfter', 'New conversion price', { type: 'number', attrs: 'min="0" step="any" required' })
    + input(RECORD, 'reason', 'Why', { attrs: 'required maxlength="300"' })
    + '<button class="btn">Record adjustment</button></form>' + problemBox(RECORD) + '</details>';
}

/** @param {PageContext} ctx */
function recorded(ctx) {
  const state = deriveState(ctx.data, '9999-12-31');
  const byId = new Map(ctx.data.ledger.map((e) => [e.id, e]));
  const rows = state.adjustments.map((a) => {
    const e = /** @type {any} */ (byId.get(a.id));
    const stored = e?.type === 'anti_dilution' ? e : null;
    const change = stored ? `${ctx.price(stored.priceBefore)} → ${ctx.price(stored.priceAfter)}` : 'corrected';
    return `<li>${ctx.esc(a.date)}: ${ctx.clsName(a.classId)} conversion price ${change} · `
      + '<a href="#/ledger">history</a></li>';
  });
  return rows.length ? `<h3>Recorded adjustments</h3><ul>${rows.join('')}</ul>` : '';
}

/** @param {PageContext} ctx @param {Submission} submission */
function saveTerms(ctx, submission) {
  const values = formValues(submission.form);
  for (const cls of ctx.data.classes) {
    const term = text(values, 'term:' + cls.id);
    if (term === 'none') delete cls.antiDilution;
    else if (Object.hasOwn(ANTI_DILUTION_TERMS, term)) {
      cls.antiDilution = /** @type {'broad' | 'narrow' | 'ratchet'} */ (term);
    }
  }
  ctx.save();
  ctx.render();
  void sayWhenSaved(ctx, 'Terms saved.');
  return false;
}

/** The entry the record form describes, and why it cannot be saved. */
function built(/** @type {PageContext} */ ctx, /** @type {import('./formKit.js').Values} */ values) {
  const date = text(values, 'date');
  const classId = text(values, 'classId');
  const state = deriveState(ctx.data, date || ctx.today());
  const cls = classesAt(ctx.data, state).find((c) => c.id === classId);
  const priceAfter = roundPrice(Number(text(values, 'priceAfter')));
  if (!cls || !date || !(priceAfter > 0)) return { entries: [], problems: ['Choose a class, a date and a price.'] };
  const priceBefore = conversionPrice(cls);
  if (!(priceAfter < priceBefore)) {
    return { entries: [], problems: [`The class converts at ${ctx.price(priceBefore)}: the new price must be lower.`] };
  }
  const entry = {
    id: uid('tx'), type: 'anti_dilution', date, recorded: new Date().toISOString(), by: ctx.user.email, classId,
    priceBefore, priceAfter, basis: cls.antiDilution || 'by hand', reason: text(values, 'reason'),
  };
  return { entries: [entry], problems: previewEntries(ctx.data, [entry]) };
}

/** @param {PageContext} ctx @param {Submission} submission */
function saveAdjustment(ctx, submission) {
  const values = formValues(submission.form);
  const first = built(ctx, values);
  if (first.problems.length) return refuse(ctx, submission, RECORD, first.problems);
  void once(RECORD, async () => {
    if (!await ctx.sure('Record this new conversion price? Holders get more common on conversion from that date.')) {
      return;
    }
    const { entries, problems } = built(ctx, values);
    if (problems.length) refuse(ctx, submission, RECORD, problems);
    else await record(ctx, submission, RECORD, entries, 'Adjustment recorded.');
  });
  return false;
}

/**
 * The forms of the anti-dilution cards, which the round page shows.
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function antiDilutionFeature(ctx) {
  return {
    forms: {
      'ad-terms': (submission) => saveTerms(ctx, submission),
      'ad-record': (submission) => saveAdjustment(ctx, submission),
    },
    reset: forgetDrafts,
  };
}
