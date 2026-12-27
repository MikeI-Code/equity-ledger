// @ts-check
// Equity statements: a plain statement for each person of what they hold, ready to print or send.
import { TEAM_RELATIONSHIPS, deriveState, equityStatement } from './model.js';
import { equityStatementsDoc, statementBody } from './docs.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */

// Equity statements: a plain statement for each person of what they hold, what has vested,
// what it costs to exercise and what it's worth, ready to print or send.
const DEFAULT_EXITS = [25000000, 100000000, 500000000];
const slipUi = { exits: DEFAULT_EXITS };
/** @typedef {import('./registry.js').AppEvent} AppEvent */

/**
 * @param {PageContext} ctx
 * @param {import('./types.js').DerivedState} st
 * @returns those who hold shares or options
 */
function slipPeople(ctx, st) {
  const { data } = ctx;
  const held = new Set([
    ...st.certs.map((c) => c.holderId),
    ...[...st.grants, ...st.phantoms].filter((g) => g.outstanding > 0).map((g) => g.holderId),
  ]);
  return data.stakeholders.filter((s) => held.has(s.id));
}
/** @param {PageContext} ctx */
function slipsView(ctx) {
  const { asOfBar, data, esc, kpi, money, num, query, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  const people = slipPeople(ctx, st);
  const asked = query().get('holder');
  const id =
    people.find((s) => s.id === asked)?.id
      || people.find((s) => [...st.grants, ...st.phantoms].some((g) => g.holderId === s.id))?.id || people[0]?.id;
  const nameOf = (/** @type {string} */ holderId) => data.stakeholders.find((s) => s.id === holderId)?.name || '';
  const es = id ? equityStatement(data, st, id, { exitValues: slipUi.exits }) : null;
  return (
    `<div class="head"><h1>Equity statements</h1>${asOfBar()}</div>
  <p class="muted">A one-page statement for each person: shares and options held, what has vested, the next ` +
    `vesting date, the cost to exercise, and what it's worth at your latest 409A value, at the last round price ` +
    `and at a few sale prices. Useful for offer letters, reviews and year-end.</p>
  ${
    people.length
      ? `<section class="card"><div class="grid-form"><label>Person<select ` +
        `data-slip-holder>${people
          .map((s) => `<option ` + `value="${esc(s.id)}" ${s.id === id ? 'selected' : ''}>${esc(s.name)}</option>`)
          .join('')}</select></label></div>
    <form class="grid-form" data-form="slip-exits">${slipUi.exits
      .map(
        (v, i) =>
          `<label>Sale ` +
          `price ${i + 1}<input name="e${i}" type="number" min="0" step="1000000" value="${v}"></label>`,
      )
      .join('')}</form>
    <div class="row"><button class="btn primary" data-act="slip-open" data-id="${esc(id)}">Open statement</button>` +
        `<button class="btn" data-act="slip-all">Open statements for the team ` +
        `(${people.filter(isTeam).length})</button></div></section>
  ${
    es
      ? `<div class="kpis">${kpi('Shares held', num(es.shares))}${kpi(
          'Options ' + 'vested',
          num(es.options.vested),
        )}${kpi('Options unvested', num(es.options.unvested))}${kpi(
          'Cost to exercise ' + 'vested',
          money(es.options.costToExercise),
        )}${kpi('Value at 409A ' + 'price', es.fmv ? money(es.value.sharesAtFmv + es.value.optionsAtFmv) : '—')}${kpi(
          'Value at last round ' + 'price',
          es.roundPrice ? money(es.value.sharesAtRound + es.value.optionsAtRound) : '—',
        )}</div>
  <section class="card scroll doc-preview">${statementBody(data, es, nameOf(id))}</section>`
      : ''
  }`
      : '<p class="muted">Nobody holds shares or options yet.</p>'
  }`
  );
}
/**
 * @param {PageContext} ctx
 * @param {string[]} ids stakeholders to make statements for
 */
function openSlips(ctx, ids) {
  const { data, showHtml, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  const items = ids.map((id) => ({
    name: data.stakeholders.find((s) => s.id === id)?.name || '',
    es: equityStatement(data, st, id, { exitValues: slipUi.exits }),
  }));
  if (items.length)
    showHtml(
      equityStatementsDoc(data, items),
      items.length === 1 ? 'Equity statement ' + items[0].name : 'Equity statements',
    );
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
function onSlipOpen(ctx, button) {
  openSlips(ctx, [button.dataset.id || '']);
}
/** @param {PageContext} ctx */
function onSlipAll(ctx) {
  const { data, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  openSlips(
    ctx,
    slipPeople(ctx, st)
      .filter(isTeam)
      .map((s) => s.id),
  );
}
const submitIgnored = () => false;
/**
 * @param {PageContext} ctx
 * @param {AppEvent} event a change event of the app
 */
function onSlipChange(ctx, event) {
  const { keepFocus, render, withQuery } = ctx;
  const form = event.target.closest('form');
  if (event.target.matches('[data-slip-holder]')) location.hash = withQuery('slips', { holder: event.target.value });
  if (form?.dataset.form === 'slip-exits') {
    const d = new FormData(/** @type {HTMLFormElement} */ (form));
    slipUi.exits = slipUi.exits.map((v, i) => Math.max(0, Number(d.get('e' + i)) || 0));
    keepFocus(render);
  }
}

/**
 * The equity statements page.
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function statementsFeature(ctx) {
  return {
    reset: () => {
      slipUi.exits = DEFAULT_EXITS;
    },
    pages: { slips: () => slipsView(ctx) },
    nav: [{ group: 'Ownership', page: 'slips', label: 'Equity statements', after: 'employees' }],
    actions: {
      'slip-open': (button) => onSlipOpen(ctx, button),
      'slip-all': () => onSlipAll(ctx),
    },
    forms: {
      'slip-exits': submitIgnored,
    },
    listeners: { change: (event) => onSlipChange(ctx, event) },
  };
}
/** @param {import('./types.js').Stakeholder} holder */
const isTeam = (holder) => TEAM_RELATIONSHIPS.includes((holder.relationship || '').toLowerCase());
