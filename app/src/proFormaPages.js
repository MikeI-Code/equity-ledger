// @ts-check
// The pro forma cap table pages: saved what-ifs, the choice of what converts or is exercised, and the two tables.
import { uid } from './model.js';
import { toCsv } from './valuation.js';
import { proForma, proFormaChoices, proFormaRows } from './proForma.js';
import { formValues, list, text } from './formKit.js';
import { sayWhenSaved } from './saveOutcome.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./types.js').ProForma} ProForma */

const cell = (/** @type {string} */ words) => `<td class="r">${words}</td>`;
const saved = (/** @type {PageContext} */ ctx) => ctx.data.proFormas || [];

function listView(/** @type {PageContext} */ ctx) {
  const { esc } = ctx;
  const rows = [...saved(ctx)].reverse().map((p) => (
    `<tr><td><a href="#/proforma/${esc(p.id)}">${esc(p.name)}</a></td><td>${esc(p.date)}</td>`
    + `<td><button class="btn ghost small" data-act="pf-del" data-id="${esc(p.id)}">Delete</button></td></tr>`
  ));
  const table = rows.length
    ? `<table><thead><tr><th>Name</th><th>Date</th><th></th></tr></thead><tbody>${rows.join('')}</tbody></table>`
    : '<p class="muted">None saved yet.</p>';
  return '<div class="head"><h1>Pro forma cap table</h1></div>'
    + '<p class="muted">Today\'s cap table beside the one that results if chosen SAFEs and notes convert and chosen '
    + 'warrants and awards are exercised. It is a what-if: nothing is recorded in the ledger.</p>'
    + '<section class="card"><h2>New pro forma</h2><form class="grid-form" data-form="pf-new">'
    + `<label>Name<input name="name" required value="Pro forma ${ctx.today()}"></label>`
    + `<label>Conversion and exercise date<input name="date" type="date" required value="${ctx.today()}"></label>`
    + '<button class="btn primary">Create</button></form></section>'
    + `<section class="card scroll"><h2>Saved</h2>${table}</section>`;
}

function safeChoices(/** @type {PageContext} */ ctx, /** @type {ProForma} */ p,
  /** @type {ReturnType<typeof proFormaChoices>} */ choices) {
  const { esc, holderName, money, price } = ctx;
  const rows = choices.safes.map((s) => {
    const chosen = p.convert?.[s.id];
    const terms = [s.cap ? `cap ${money(s.cap)}` : '', s.discount ? `${s.discount * 100}% discount` : '',
      s.rate ? `${s.rate * 100}% interest` : ''].filter(Boolean).join(', ') || 'no cap or discount';
    return `<tr><td><label class="check"><input type="checkbox" name="safe" value="${esc(s.id)}"`
      + `${chosen ? ' checked' : ''}> ${esc(s.label)}</label></td><td>${holderName(s.holderId)}</td>`
      + `${cell(money(s.amount))}<td>${esc(terms)}</td><td><input type="number" min="0" step="any" `
      + `name="safePrice:${esc(s.id)}" value="${esc(chosen?.price || '')}" aria-label="Price per share for `
      + `${esc(s.label)}" placeholder="${price(0)}"></td></tr>`;
  });
  if (!rows.length) return '<p class="muted">No SAFEs or notes are outstanding on that date.</p>';
  return '<table><thead><tr><th>Convert</th><th>Holder</th><th class="r">Principal</th><th>Terms</th>'
    + `<th>Price per share (blank: from cap or discount)</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function awardChoices(/** @type {PageContext} */ ctx, /** @type {ProForma} */ p,
  /** @type {ReturnType<typeof proFormaChoices>} */ choices) {
  const { esc, holderName, num, price } = ctx;
  const rows = choices.awards.map((g) => {
    const chosen = p.exercise?.[g.id];
    const net = g.awardType === 'RSU' || g.awardType === 'SAR' ? '—'
      : `<input type="checkbox" name="net" value="${esc(g.id)}"${chosen?.net ? ' checked' : ''} `
        + `aria-label="Net exercise of ${esc(g.label)}">`;
    return `<tr><td><label class="check"><input type="checkbox" name="award" value="${esc(g.id)}"`
      + `${chosen ? ' checked' : ''}> ${esc(g.label)} (${esc(g.awardType)})</label></td>`
      + `<td>${holderName(g.holderId)}</td>${cell(price(g.strike || 0))}${cell(num(g.exercisable))}`
      + `${cell(num(g.outstanding))}<td><input type="number" min="0" step="1" name="units:${esc(g.id)}" `
      + `value="${esc(chosen?.units ?? '')}" aria-label="Units of ${esc(g.label)}"></td><td>${net}</td></tr>`;
  });
  if (!rows.length) return '<p class="muted">No warrants or awards are outstanding on that date.</p>';
  return '<table><thead><tr><th>Exercise or settle</th><th>Holder</th><th class="r">Price</th>'
    + '<th class="r">Exercisable</th><th class="r">Outstanding</th><th>Units (blank: exercisable)</th>'
    + `<th>Net</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function termsForm(/** @type {PageContext} */ ctx, /** @type {ProForma} */ p) {
  const choices = proFormaChoices(ctx.data, p.date);
  return `<section class="card scroll"><h2>Terms</h2><form data-form="pf-terms" data-id="${ctx.esc(p.id)}">`
    + `<div class="grid-form"><label>Name<input name="name" value="${ctx.esc(p.name)}"></label>`
    + `<label>Date<input name="date" type="date" value="${ctx.esc(p.date)}" required></label>`
    + '<label>Assumed price per share <span class="muted">(for discounts, net exercise and SARs)</span>'
    + `<input name="price" type="number" min="0" step="any" value="${ctx.esc(p.price || '')}"></label></div>`
    + `${safeChoices(ctx, p, choices)}${awardChoices(ctx, p, choices)}`
    + '<button class="btn primary">Save and recalculate</button></form></section>';
}

function comparison(/** @type {PageContext} */ ctx, /** @type {ReturnType<typeof proForma>} */ result) {
  const { holderName, num, pct } = ctx;
  const { today, after } = result;
  const lines = result.rows.map((r) => (
    `<tr><td>${holderName(r.holderId)}</td>${cell(num(r.todayFd))}${cell(pct(r.todayPct))}${cell(num(r.shares))}`
    + `${cell(num(r.options))}${cell(num(r.fd))}${cell(pct(r.pct))}${cell(pct(r.change))}</tr>`
  ));
  const pool = (/** @type {number} */ n, /** @type {number} */ of) => pct(of ? n / of : 0);
  return '<section class="card scroll"><h2>Today and pro forma</h2><table><thead><tr><th>Stakeholder</th>'
    + '<th class="r">Today, fully diluted</th><th class="r">Today %</th><th class="r">Shares</th>'
    + '<th class="r">Options left</th><th class="r">Pro forma</th><th class="r">Pro forma %</th>'
    + `<th class="r">Change</th></tr></thead><tbody>${lines.join('')}`
    + `<tr><td><i>Available pool</i></td>${cell(num(today.pool))}${cell(pool(today.pool, today.fullyDiluted))}`
    + `${cell('—')}${cell('—')}${cell(num(after.pool))}${cell(pool(after.pool, after.fullyDiluted))}${cell('')}`
    + `</tr><tr><td><b>Total</b></td>${cell(num(today.fullyDiluted))}${cell('')}${cell(num(after.outstanding))}`
    + `${cell(num(after.options))}${cell(num(after.fullyDiluted))}${cell('')}${cell('')}</tr></tbody></table>`
    + '</section>';
}

function detailView(/** @type {PageContext} */ ctx, /** @type {string} */ id) {
  const p = saved(ctx).find((x) => x.id === id);
  if (!p) return '<p>Pro forma not found. <a href="#/proforma">All pro formas</a></p>';
  const { esc, holderName, money, num, price } = ctx;
  const result = proForma(ctx.data, p, ctx.today());
  const converted = result.conversions.map((c) => (
    `<li>${esc(c.label)} (${holderName(c.holderId)}): ${money(c.amount)} at ${price(c.price)} = `
    + `${num(c.shares)} shares</li>`
  ));
  const exercised = result.exercises.map((e) => (
    `<li>${esc(e.label)} (${holderName(e.holderId)}): ${num(e.units)} units, ${num(e.issued)} shares issued`
    + `${e.cash ? `, ${money(e.cash)} paid` : ''}`
    + `${e.payout ? `, ${money(e.payout)} paid to the holder in cash` : ''}</li>`
  ));
  const done = [...converted, ...exercised];
  return `<div class="head"><h1>${esc(p.name)}</h1><button class="btn" data-act="pf-csv" data-id="${esc(p.id)}">`
    + 'Export CSV</button></div><p class="muted"><a href="#/proforma">‹ All pro formas</a> · today is '
    + `${ctx.today()}; conversions are worked out on the records up to ${esc(result.date)}.</p>`
    + (result.problems.length
      ? `<p class="error" role="alert">${result.problems.map(esc).join('<br>')}</p>` : '')
    + termsForm(ctx, p) + comparison(ctx, result)
    + `<section class="card"><h2>What was applied</h2>${done.length ? `<ul>${done.join('')}</ul>`
      : '<p class="muted">Nothing is selected, so the two tables differ only by records dated between.</p>'}`
    + `<p class="muted">Exercise money received: ${money(result.cash)}. A SAFE's cap price divides the cap by the `
    + 'fully diluted shares including the converting shares; a note adds simple interest to the date. Converted '
    + 'shares count one for one as common. Unvested units typed in are treated as vested. This is an estimate, not '
    + 'legal or tax advice: confirm with your counsel.</p></section>';
}

/** The terms a submitted form describes. */
export function termsFrom(/** @type {import('./formKit.js').Values} */ values) {
  const net = new Set(list(values, 'net'));
  return {
    price: Number(text(values, 'price')) || 0,
    convert: Object.fromEntries(list(values, 'safe').map((id) => (
      [id, { price: Number(text(values, 'safePrice:' + id)) || 0 }]
    ))),
    exercise: Object.fromEntries(list(values, 'award').map((id) => {
      const units = text(values, 'units:' + id);
      return [id, { ...(units === '' ? {} : { units: Number(units) }), ...(net.has(id) ? { net: true } : {}) }];
    })),
  };
}

function saveNew(/** @type {PageContext} */ ctx, /** @type {Submission} */ { fields }) {
  const made = {
    id: uid('pf'), name: String(fields.name || '').trim() || 'Pro forma', date: String(fields.date || ctx.today()),
    created: new Date().toISOString(), price: 0, convert: {}, exercise: {},
  };
  (ctx.data.proFormas || (ctx.data.proFormas = [])).push(made);
  ctx.save();
  ctx.go('proforma/' + made.id);
  return false;
}

function saveTerms(/** @type {PageContext} */ ctx, /** @type {Submission} */ { form }) {
  const p = saved(ctx).find((x) => x.id === form.dataset.id);
  if (!p) return false;
  const values = formValues(form);
  Object.assign(p, termsFrom(values), {
    name: text(values, 'name') || p.name, date: text(values, 'date') || p.date,
  });
  ctx.save();
  ctx.render();
  void sayWhenSaved(ctx, 'Saved.');
  return false;
}

async function onDelete(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  if (!await ctx.sure('Delete this pro forma?')) return;
  ctx.data.proFormas = saved(ctx).filter((x) => x.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

function onExport(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const p = saved(ctx).find((x) => x.id === button.dataset.id);
  if (!p) return;
  const names = new Map(ctx.data.stakeholders.map((s) => [s.id, s.name]));
  const { head, rows } = proFormaRows(proForma(ctx.data, p, ctx.today()), (id) => names.get(id) || 'Unknown');
  ctx.download(`pro-forma-${p.date}.csv`, toCsv(head, rows), 'text/csv');
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function proFormaFeature(ctx) {
  return {
    pages: { proforma: (id) => (id ? detailView(ctx, id) : listView(ctx)) },
    nav: [{ group: 'Modeling', page: 'proforma', label: 'Pro forma cap table', after: 'safemodel' }],
    actions: {
      'pf-del': (button) => onDelete(ctx, button),
      'pf-csv': (button) => onExport(ctx, button),
    },
    forms: {
      'pf-new': (submission) => saveNew(ctx, submission),
      'pf-terms': (submission) => saveTerms(ctx, submission),
    },
  };
}
