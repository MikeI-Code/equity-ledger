// @ts-check
// The expense report pages: the list, one report's settings, assumptions and figures, and its exports.
import { toCsv } from './valuation.js';
import { addDays } from './model.js';
import { checkbox, draftOf, input, list, problemBox, select, text } from './formKit.js';
import { buildReport, byCostCentre, disclosure, EXCLUDED, GRANULARITY, journalEntries, lastLock, STANDARDS }
  from './expenseReport.js';
import { VALUE_METHODS } from './expenseValue.js';
import { draftKey, onDeleteReport, RATES, reportOf, reports, saveAssessment, saveAssumptions, saveNewReport,
  saveSettings, saveTreatments, submitLock } from './expenseForms.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./types.js').ExpenseReport} Report */
/** @typedef {ReturnType<typeof buildReport>} Built */
/** @typedef {{ line: string, units: number, price: number | null }} RollLine */

const MISSING = /** @type {Record<string, string>} */ ({
  ...EXCLUDED,
  no_value: 'No value per share at grant: give one in the assumptions.',
  no_market_value: 'Has a market condition: give its fair value from a model that allows for the condition.',
});

const cell = (/** @type {string} */ words) => `<td class="r">${words}</td>`;
const card = (/** @type {string} */ title, /** @type {string} */ body) => (
  `<section class="card scroll"><h2>${title}</h2>${body}</section>`
);
const table = (/** @type {string[]} */ head, /** @type {string[]} */ rows) => (
  `<table><thead><tr>${head.map((h, i) => `<th${i ? ' class="r"' : ''}>${h}</th>`).join('')}</tr></thead>`
  + `<tbody>${rows.join('')}</tbody></table>`
);
const options = (/** @type {Record<string, string>} */ map) => /** @type {[string, string][]} */ (Object.entries(map));

const REVIEW_NOTE = '<p class="error" role="note"><b>An accountant must review these figures before they are used.</b> '
  + 'They are worked out from the records and the assumptions entered here. Income tax, payroll taxes, cash-settled '
  + 'awards, earnings per share and private-company elections are not covered.</p>';

/** The fields shared by the new-report form and the settings form. */
function settingsFields(/** @type {string} */ key, /** @type {Partial<Report>} */ r) {
  const fixed = r.locks?.length ? 'disabled' : '';
  return input(key, 'name', 'Name', { value: r.name, attrs: 'required' })
    + select(key, 'standard', 'Standard', options(STANDARDS), { value: r.standard })
    + input(key, 'from', 'From', { type: 'date', value: r.from, attrs: `required ${fixed}` })
    + input(key, 'to', 'To', { type: 'date', value: r.to, attrs: 'required' })
    + select(key, 'granularity', 'Periods', options(GRANULARITY), { value: r.granularity, attrs: fixed })
    + select(key, 'attribution', 'Attribution', [['straight', 'Straight-line (service only)'],
      ['graded', 'Graded, by tranche']], { value: r.attribution, hint: 'IFRS 2 is always by tranche' })
    + select(key, 'forfeiture', 'Forfeitures', [['actual', 'As they happen'], ['estimate', 'Estimated, trued up']],
      { value: r.forfeiture, hint: 'IFRS 2 always estimates' })
    + Object.entries(RATES).map(([name, [label]]) => input(key, name, label, {
      type: 'number', value: /** @type {any} */ (r)[name], attrs: 'step="any" required',
    })).join('');
}

function listView(/** @type {PageContext} */ ctx) {
  const { esc } = ctx;
  const year = ctx.today().slice(0, 4);
  const blank = {
    name: `Share-based compensation ${year}`, standard: /** @type {const} */ ('asc718'), from: `${year}-01-01`,
    to: `${year}-12-31`, granularity: /** @type {const} */ ('quarter'), attribution: /** @type {const} */ ('straight'),
    forfeiture: /** @type {const} */ ('actual'), forfeitureRate: 0, volatility: 60, riskFree: 4, dividendYield: 0,
  };
  const rows = [...reports(ctx)].reverse().map((r) => (
    `<tr><td><a href="#/expense/${esc(r.id)}">${esc(r.name)}</a></td>${cell(esc(STANDARDS[r.standard]))}`
    + `${cell(`${esc(r.from)} to ${esc(r.to)}`)}${cell(lastLock(r) ? esc(lastLock(r)?.through || '') : '—')}`
    + `${cell(lastLock(r) ? '' : `<button class="btn ghost small" data-act="ex-del" data-id="${esc(r.id)}">`
      + 'Delete</button>')}</tr>`
  ));
  return '<div class="head"><h1>Expense reports</h1></div>' + REVIEW_NOTE
    + '<p class="muted">Share-based compensation for your accountant, with the assumptions stored in each report. '
    + 'The quick estimate on the compliance page is separate and unchanged.</p>'
    + card('New report', `<form class="grid-form" data-form="ex-new">${problemBox('ex-new')}`
      + `${settingsFields('ex-new', blank)}<button class="btn primary">Create report</button></form>`)
    + card('Saved reports', rows.length
      ? table(['Name', 'Standard', 'Range', 'Locked through', ''], rows) : '<p class="muted">None yet.</p>');
}

/**
 * One award's row. After a refused save it shows what was typed, where an unticked box stays unticked.
 * @param {PageContext} ctx
 * @param {Built['items'][number]} item
 * @param {string} key the report's draft
 */
function assumptionRow(ctx, item, key) {
  const { esc, holderName } = ctx;
  const { award, assumption: a, value, missing } = item;
  const id = esc(award.id);
  // an award made since the refusal has nothing typed yet
  const last = draftOf(key);
  const draft = last?.values['method:' + award.id] === undefined ? undefined : last;
  const typed = (/** @type {string} */ name, /** @type {unknown} */ stored) => (
    draft ? text(draft.values, `${name}:${award.id}`) : stored
  );
  const ticked = (/** @type {string} */ name, /** @type {boolean} */ stored) => (
    draft ? list(draft.values, name).includes(award.id) : stored
  );
  const number = (/** @type {string} */ field, /** @type {unknown} */ v, /** @type {string} */ label) => (
    `<td><input type="number" step="any" name="${field}:${id}" value="${esc(typed(field, v) ?? '')}" `
    + `aria-label="${label} of ${esc(award.label)}"></td>`
  );
  const methods = Object.entries(VALUE_METHODS).map(([k, words]) => (
    `<option value="${k}"${typed('method', a.method) === k ? ' selected' : ''}>${words}</option>`
  )).join('');
  const tick = (/** @type {string} */ name, /** @type {boolean} */ on, /** @type {string} */ words) => (
    `<label class="check"><input type="checkbox" name="${name}" value="${id}"${on ? ' checked' : ''}> ${words}</label>`
  );
  return `<tr><td>${esc(award.label)} (${esc(award.type)})<br><span class="muted">${holderName(award.holderId)}, `
    + `${esc(award.date)}</span></td><td><select name="method:${id}" aria-label="Method of ${esc(award.label)}">`
    + `${methods}</select></td>${number('price', a.price, 'Value per share')}`
    + `${number('volatility', a.volatility, 'Volatility')}${number('riskFree', a.riskFree, 'Risk-free rate')}`
    + `${number('dividendYield', a.dividendYield, 'Dividend yield')}${number('term', a.term, 'Term')}`
    + `${number('fairValue', a.fairValue, 'Entered fair value')}`
    + `${number('marketValue', a.marketValue, 'Market condition value')}`
    + `<td><input name="source:${id}" value="${esc(typed('source', a.source))}" `
    + `aria-label="Source for ${esc(award.label)}"></td>`
    + `${cell(value === null ? '—' : ctx.price(value))}<td>`
    + `${tick('reviewed', ticked('reviewed', !!a.reviewed), 'Reviewed')}`
    + `${award.excluded === 'warrant' ? tick('include', ticked('include', !!a.include), 'Issued for services') : ''}`
    + `${missing ? `<span class="error">${esc(MISSING[missing])}</span>` : ''}</td></tr>`;
}

function assumptionsCard(/** @type {PageContext} */ ctx, /** @type {Report} */ report, /** @type {Built} */ built) {
  const items = built.items.filter((m) => m.award.excluded !== 'cash_settled');
  if (!items.length) return card('Assumptions', '<p class="muted">No awards to measure.</p>');
  const head = ['Award', 'Method', 'Value per share', 'Volatility %', 'Risk-free %', 'Dividend %', 'Term (years)',
    'Entered fair value', 'Market condition value', 'Fair value source', 'Value per unit', 'Status'];
  const key = draftKey('ex-assumptions', report.id);
  return card('Assumptions, grant by grant', '<p class="muted">Rows not yet stored start from the report\'s rates, '
    + 'the recorded share value at grant and the simplified term (average of the weighted time to vest and the '
    + 'contract life). Saving stores every row with the report.</p>'
    + `<form data-form="ex-assumptions" data-id="${ctx.esc(report.id)}">${problemBox(key)}`
    + table(head, items.map((m) => assumptionRow(ctx, m, key)))
    + '<button class="btn primary">Save assumptions</button></form>');
}

/** Performance assessments and the treatment of units given up, only when there are any. */
function judgements(/** @type {PageContext} */ ctx, /** @type {Report} */ report, /** @type {Built} */ built) {
  const { esc, holderName } = ctx;
  const conditions = built.items.flatMap((m) => m.award.conditions.filter((c) => c.kind !== 'market')
    .map((c) => ({ key: `${m.award.id}:${c.id}`, words: `${m.award.label}: ${c.name}` })));
  const given = built.items.flatMap((m) => m.award.events.filter((e) => e.type === 'forfeit' && !e.byCompany)
    .map((e) => ({ award: m.award, event: e })));
  let out = '';
  if (conditions.length) {
    const key = draftKey('ex-probability', report.id);
    const history = conditions.flatMap((c) => (report.probability?.[c.key] || []).map((a) => (
      `<li>${esc(c.words)}: ${esc(a.date)}, ${a.probable ? `probable, ${a.pct}% expected` : 'not probable'}</li>`
    )));
    out += card('Performance conditions', '<p class="muted">A performance condition is expensed only while judged '
      + 'probable, at the payout expected, with a catch-up when the judgement changes. A recorded outcome replaces '
      + 'the judgement.</p>'
      + `<form class="grid-form" data-form="ex-probability" data-id="${esc(report.id)}">`
      + `${problemBox(key)}`
      + select(key, 'condition', 'Condition', conditions.map((c) => [c.key, c.words]))
      + input(key, 'date', 'Assessed on', { type: 'date', value: ctx.today(), attrs: 'required' })
      + input(key, 'pct', 'Expected payout %', { type: 'number', value: 100, attrs: 'step="any"' })
      + checkbox(key, 'probable', 'Probable', { checked: true })
      + `<button class="btn">Record assessment</button></form><ul>${history.join('')}</ul>`);
  }
  if (given.length) {
    const rows = given.map(({ award, event }) => {
      const draft = draftOf(draftKey('ex-treatment', report.id));
      const how = (draft && text(draft.values, 'treat:' + event.entryId))
        || report.treatments?.[event.entryId] || 'cancellation';
      return `<tr><td>${esc(award.label)} (${holderName(award.holderId)}), ${esc(event.date)}</td><td>`
        + `<select name="treat:${esc(event.entryId)}" aria-label="Treatment">`
        + `<option value="cancellation"${how === 'cancellation' ? ' selected' : ''}>Cancellation: recognise the `
        + `rest now</option><option value="forfeiture"${how === 'forfeiture' ? ' selected' : ''}>Forfeiture: `
        + 'reverse the unvested cost</option></select></td></tr>';
    });
    out += card('Units given up while still in service', `<form data-form="ex-treatment" data-id="${esc(report.id)}">`
      + problemBox(draftKey('ex-treatment', report.id))
      + `${table(['Entry', 'Treatment'], rows)}<button class="btn">Save</button></form>`);
  }
  return out;
}

const heads = (/** @type {Built} */ built) => built.periods.map((p) => `${p.key}${p.locked ? ' (locked)' : ''}`);

function figures(/** @type {PageContext} */ ctx, /** @type {Report} */ report, /** @type {Built} */ built) {
  const { esc, holderName, money } = ctx;
  const amounts = (/** @type {number[]} */ list) => list.map((n) => cell(money(n))).join('');
  const rows = built.byAward.map((r) => (
    `<tr><td>${esc(r.label)} <span class="muted">${holderName(r.holderId)}</span>`
    + `${r.missing ? `<br><span class="error">${esc(MISSING[r.missing])}</span>` : ''}</td>`
    + `${cell(money(r.opening))}${amounts(r.amounts)}${cell(money(r.closing))}</tr>`
  ));
  rows.push(`<tr><td><b>Total</b></td>${cell(money(built.rollForward.opening))}`
    + `${amounts(built.totals.map((t) => t.amount))}${cell(money(built.rollForward.closing))}</tr>`);
  if (built.totals.some((t) => t.prior)) {
    rows.push(`<tr><td><i>of which: adjustment to locked periods</i></td>${cell('')}`
      + `${amounts(built.totals.map((t) => t.prior))}${cell('')}</tr>`);
  }
  const centres = byCostCentre(built).map((c) => `<tr><td>${esc(c.centre)}</td>${amounts(c.amounts)}</tr>`);
  const journal = journalEntries(built, report).map((l) => (
    `<tr><td>${esc(l.period)}</td><td>${esc(l.debit)}</td><td>${esc(l.credit)}</td>${cell(money(l.amount))}</tr>`
  ));
  const roll = built.rollForward;
  const lines = [['Opening cumulative cost', roll.opening], ['Charged', roll.charged], ['Reversed', roll.reversed],
    ['Adjustment to locked periods', roll.prior], ['Closing cumulative cost', roll.closing]];
  return card('Expense by award', table(['Award', 'Before', ...heads(built), 'Cumulative'], rows))
    + card('Expense by cost centre', table(['Cost centre', ...heads(built)], centres))
    + card('Journal entry summary', journal.length
      ? table(['Period', 'Debit', 'Credit', 'Amount'], journal) : '<p class="muted">Nothing to book.</p>')
    + card('Opening to closing', table(['', 'Amount'], lines.map(([w, n]) => (
      `<tr><td>${w}</td>${cell(money(/** @type {number} */ (n)))}</tr>`
    ))));
}

/** The disclosure figures as rows of words and values. */
function disclosureRows(/** @type {Report} */ report, /** @type {ReturnType<typeof disclosure>} */ d,
  /** @type {(n: number) => string | number} */ money, /** @type {(n: number) => string | number} */ price) {
  const span = (/** @type {{ low: number, high: number } | null} */ r, /** @type {string} */ unit) => (
    r ? `${r.low === r.high ? r.low : `${r.low} to ${r.high}`}${unit}` : '—'
  );
  return /** @type {[string, string | number][]} */ ([
    [`Expense, ${report.from} to ${report.to}`, money(d.expense)],
    ['Unrecognised cost at the end date', money(d.unrecognised)],
    ['Weighted-average years over which it will be recognised', d.remainingYears.toFixed(2)],
    ['Weighted-average grant-date fair value of units granted', d.grantFairValue === null ? '—'
      : price(d.grantFairValue)],
    ['Expected volatility of options granted', span(d.volatility, '%')],
    ['Risk-free rate', span(d.riskFree, '%')], ['Dividend yield', span(d.dividendYield, '%')],
    ['Expected term', span(d.term, ' years')],
    ['Intrinsic value of options exercised', money(d.intrinsicExercised)],
  ]);
}

function disclosureCard(/** @type {PageContext} */ ctx, /** @type {Report} */ report, /** @type {Built} */ built) {
  const d = disclosure(ctx.data, report, built);
  const rows = disclosureRows(report, d, ctx.money, ctx.price)
    .map(([w, v]) => `<tr><td>${ctx.esc(w)}</td>${cell(String(v))}</tr>`);
  const roll = (/** @type {RollLine[]} */ lines, /** @type {string} */ price) => table(['', 'Units', price],
    lines.map((l) => (
      `<tr><td>${l.line[0].toUpperCase() + l.line.slice(1)}</td>${cell(ctx.num(l.units))}`
      + `${cell(l.price === null ? '—' : ctx.price(l.price))}</tr>`
    )));
  return card('Disclosure table', table(['Measure', 'Value'], rows)
    + `<h3>Options and warrants</h3>${roll(d.options, 'Weighted-average exercise price')}`
    + `<h3>Awards not yet vested</h3>${roll(d.nonvested, 'Weighted-average grant-date fair value')}`
    + (report.standard === 'ifrs2' ? '<p class="muted">IFRS 2 also asks for the weighted-average share price at '
      + 'exercise, the range of exercise prices and remaining contract lives: add these by hand.</p>' : ''));
}

function lockCard(/** @type {PageContext} */ ctx, /** @type {Report} */ report, /** @type {Built} */ built) {
  const ready = built.periods.filter((p) => !p.locked && p.to < ctx.today() && addDays(p.to, 1).endsWith('-01'));
  const key = draftKey('ex-lock', report.id);
  const done = (report.locks || []).map((l) => (
    `<li>Through ${ctx.esc(l.through)}, locked ${ctx.esc(l.lockedOn)} by ${ctx.esc(l.by)}</li>`
  ));
  const form = ready.length
    ? `<form class="grid-form" data-form="ex-lock" data-id="${ctx.esc(report.id)}">${problemBox(key)}`
      + select(key, 'through', 'Lock up to the end of', ready.map((p) => [p.to, `${p.key} (${p.to})`]))
      + '<button class="btn">Lock</button></form>'
    : '<p class="muted">No ended period is waiting to be locked.</p>';
  return card('Locked periods', '<p class="muted">A locked period keeps its figures. A later change to the records '
    + 'or assumptions shows as an adjustment in the first open period. A lock cannot be undone.</p>'
    + `${done.length ? `<ul>${done.join('')}</ul>` : ''}${form}`);
}

function detailView(/** @type {PageContext} */ ctx, /** @type {string} */ id) {
  const report = reportOf(ctx, id);
  if (!report) return '<p>Report not found. <a href="#/expense">All expense reports</a></p>';
  const { esc } = ctx;
  const built = buildReport(ctx.data, report);
  const unreviewed = built.items.filter((m) => !m.missing && !m.assumption.reviewed).length;
  const left = built.byAward.filter((r) => r.missing).length;
  const restricted = built.otherRestricted
    ? `${built.otherRestricted} restricted share issues outside the award plans are not included. ` : '';
  const exports = [['periods', 'Expense CSV'], ['journal', 'Journal CSV'], ['assumptions', 'Assumptions CSV'],
    ['disclosure', 'Disclosure CSV']].map(([what, words]) => (
    `<button class="btn" data-act="ex-csv" data-id="${esc(id)}" data-what="${what}">${words}</button>`
  )).join(' ');
  return `<div class="head"><h1>${esc(report.name)}</h1><div>${exports}</div></div>`
    + `<p class="muted"><a href="#/expense">‹ All expense reports</a> · ${STANDARDS[report.standard]}</p>`
    + REVIEW_NOTE
    + `<p role="status">${unreviewed} awards use assumptions not marked as reviewed; ${left} are not measured. `
    + `${restricted}</p>`
    + figures(ctx, report, built) + disclosureCard(ctx, report, built) + lockCard(ctx, report, built)
    + card('Settings', `<form class="grid-form" data-form="ex-settings" data-id="${esc(id)}">`
      + problemBox(draftKey('ex-settings', id)) + settingsFields(draftKey('ex-settings', id), report)
      + '<button class="btn primary">Save settings</button></form>')
    + assumptionsCard(ctx, report, built) + judgements(ctx, report, built);
}

/** The head and rows of one export. */
export function exportRows(/** @type {import('./types.js').CompanyData} */ data, /** @type {Report} */ report,
  /** @type {string} */ what) {
  const built = buildReport(data, report);
  const names = new Map(data.stakeholders.map((s) => [s.id, s.name]));
  const note = 'Prepared for review by an accountant';
  if (what === 'journal') {
    return {
      head: ['Period', 'Date', 'Cost centre', 'Debit', 'Credit', 'Amount', note],
      rows: journalEntries(built, report).map((l) => (
        [l.period, l.date, l.costCentre, l.debit, l.credit, l.amount]
      )),
    };
  }
  if (what === 'assumptions') {
    return {
      head: ['Award', 'Holder', 'Type', 'Grant date', 'Units', 'Price', 'Method', 'Value per share', 'Volatility %',
        'Risk-free %', 'Dividend %', 'Term', 'Value per unit', 'Source', 'Reviewed', 'Not measured because', note],
      rows: built.items.map(({ award, assumption: a, value, missing }) => (
        [award.label, names.get(award.holderId) || '', award.type, award.date, award.shares, award.strike,
          VALUE_METHODS[a.method], a.price ?? '', a.volatility, a.riskFree, a.dividendYield, a.term, value ?? '',
          a.source, a.reviewed ? 'yes' : 'no', missing ? MISSING[missing] : '']
      )),
    };
  }
  if (what === 'disclosure') {
    const d = disclosure(data, report, built);
    const lines = (/** @type {string} */ group,
      /** @type {RollLine[]} */ list) => list.map((l) => (
      [`${group}: ${l.line}`, l.units, l.price ?? '']
    ));
    return {
      head: ['Measure', 'Value or units', 'Weighted-average price or fair value', note],
      rows: [...disclosureRows(report, d, (n) => n, (n) => n), ...lines('Options', d.options),
        ...lines('Not vested', d.nonvested)],
    };
  }
  return {
    head: ['Award', 'Holder', 'Type', 'Cost centre', 'Before', ...heads(built), 'Cumulative', note],
    rows: built.byAward.map((r) => (
      [r.label, names.get(r.holderId) || '', r.type, r.costCentre, r.opening, ...r.amounts, r.closing]
    )),
  };
}

function onExport(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const report = reportOf(ctx, button.dataset.id);
  if (!report) return;
  const what = button.dataset.what || 'periods';
  const { head, rows } = exportRows(ctx.data, report, what);
  ctx.download(`expense-${what}-${report.from}-${report.to}.csv`, toCsv(head, rows), 'text/csv');
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function expenseFeature(ctx) {
  return {
    pages: { expense: (id) => (id ? detailView(ctx, id) : listView(ctx)) },
    nav: [{ group: 'Governance', page: 'expense', label: 'Expense reports', after: 'deadlines' }],
    actions: {
      'ex-del': (button) => onDeleteReport(ctx, button),
      'ex-csv': (button) => onExport(ctx, button),
    },
    forms: {
      'ex-new': (submission) => saveNewReport(ctx, submission),
      'ex-settings': (submission) => saveSettings(ctx, submission),
      'ex-assumptions': (submission) => saveAssumptions(ctx, submission),
      'ex-probability': (submission) => saveAssessment(ctx, submission),
      'ex-treatment': (submission) => saveTreatments(ctx, submission),
      'ex-lock': (submission) => submitLock(ctx, submission),
    },
  };
}
