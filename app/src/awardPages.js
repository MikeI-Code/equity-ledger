// @ts-check
// What can be done with one award on its page: exercise (paid in cash, net of shares, or before vesting), a cash-out
// of vested units and the result of a performance condition. The app records payments; it never moves money.
import { deriveState, uid, fmvAt } from './model.js';
import { effectiveLedger } from './corrections.js';
import { previewEntries } from './ledgerCheck.js';
import { netWithheld } from './awardEvents.js';
import { earlyRule } from './exerciseTerms.js';
import { grantApprovalCard } from './approvalPages.js';
import { multiplyMoney } from './money.js';
import { sharePrice } from './fmt.js';
import {
  checkbox, forgetDrafts, formValues, input, isBusy, once, previewedValues, previewThenRecord, problemBox, record,
  refuse, select, text,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./formKit.js').Values} Values */
/** @typedef {Record<string, any>} Row */

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const awardOn = (/** @type {PageContext} */ ctx, /** @type {string} */ grantId, /** @type {string} */ date,
  /** @type {Row[]} */ more = []) => {
  const state = deriveState(/** @type {any} */ ({ ...ctx.data, ledger: [...effectiveLedger(ctx.data), ...more] }),
    DAY.test(date) ? date : ctx.today());
  return /** @type {Row | undefined} */ ([...state.grants, ...state.phantoms].find((g) => g.id === grantId));
};

const entry = (/** @type {PageContext} */ ctx, /** @type {string} */ type, /** @type {string} */ grantId,
  /** @type {Values} */ values, /** @type {Row} */ rest) => ({
  id: uid('tx'), recorded: new Date().toISOString(), by: ctx.user.email, type, date: text(values, 'date'), grantId,
  ...rest,
});

const checked = (/** @type {PageContext} */ ctx, /** @type {Row} */ e) => (
  { entries: [e], problems: previewEntries(ctx.data, /** @type {any} */ ([e])).map((p) => p.message) }
);
const failed = (/** @type {string} */ message) => ({ entries: /** @type {Row[]} */ ([]), problems: [message] });

/** Whether the award may be exercised before it vests. */
function earlyAllowed(/** @type {PageContext} */ ctx, /** @type {Row} */ g) {
  return earlyRule(g, ctx.data.pools.find((p) => p.id === g.poolId));
}

// ---------- exercise ----------
/** How an exercise is paid: the extra fields of the entry, or why it cannot be done. */
function paymentTerms(/** @type {PageContext} */ ctx, /** @type {Row} */ g, /** @type {Values} */ values) {
  const net = text(values, 'method') === 'net';
  if (g.awardType !== 'SAR' && !net) return { terms: {}, problem: '' };
  const value = Number(text(values, 'fmv')) > 0 ? Number(text(values, 'fmv'))
    : fmvAt(ctx.data, text(values, 'date'))?.value;
  if (!value || !(value > 0)) {
    return { terms: {}, problem: 'Enter the value per share: there is no 409A value on record for that date.' };
  }
  if (g.awardType === 'SAR') {
    return { terms: { fmv: value, settleIn: text(values, 'settleIn') || 'cash' }, problem: '' };
  }
  if (!(value > g.strike)) {
    return { terms: {}, problem: 'A net exercise needs a value per share above the exercise price.' };
  }
  return {
    terms: {
      method: 'net', fmv: value, withheldShares: netWithheld(Number(text(values, 'shares')), g.strike, value),
      ...(text(values, 'withheldToPool') ? { withheldToPool: true } : {}),
    },
    problem: '',
  };
}

function exerciseBuilt(/** @type {PageContext} */ ctx, /** @type {string} */ grantId, /** @type {Values} */ values) {
  const date = text(values, 'date');
  const shares = Number(text(values, 'shares'));
  const g = awardOn(ctx, grantId, date);
  if (!g || !(shares > 0)) return failed('Enter how many to exercise.');
  if (g.expired) return failed('This award has expired.');
  if (g.windowClosesOn && date > g.windowClosesOn) {
    return failed(`The exercise window closed on ${g.windowClosesOn}.`);
  }
  const early = !!text(values, 'early');
  const limit = early ? g.outstanding : g.exercisable;
  if (shares > limit) return failed(`Only ${ctx.num(limit)} can be exercised on ${date}.`);
  const { terms, problem } = paymentTerms(ctx, g, values);
  if (problem) return failed(problem);
  return checked(ctx, entry(ctx, 'exercise', grantId, values, { shares, ...terms, ...(early ? { early } : {}) }));
}

function exercisePreview(/** @type {PageContext} */ ctx, /** @type {string} */ grantId) {
  const values = previewedValues(ctx, 'exercise:' + grantId);
  if (!values) return '';
  const { entries: [e], problems } = exerciseBuilt(ctx, grantId, values);
  if (problems.length) return '';
  const g = /** @type {Row} */ (awardOn(ctx, grantId, String(e.date)));
  const paid = e.method === 'net'
    ? `${ctx.num(e.shares)} options at a value of ${sharePrice(e.fmv)}: <b>${ctx.num(e.withheldShares)}</b> shares are `
      + `withheld to cover the price and <b>${ctx.num(e.shares - e.withheldShares)}</b> are issued. No cash is paid.`
    : `${ctx.num(e.shares)} shares are issued for ${ctx.money(multiplyMoney(Number(e.shares), g.strike), 2)}.`;
  const early = e.early ? ' Shares not yet vested can be bought back at the price paid if the holder leaves. An 83(b) '
    + 'election must reach the IRS within 30 days of this exercise; confirm with your counsel or accountant.' : '';
  return `<p class="note">${paid}${early} Nothing is recorded yet.</p>`;
}

function sarFields(/** @type {PageContext} */ ctx, /** @type {Row} */ g, /** @type {string} */ key) {
  const f = fmvAt(ctx.data, ctx.ui.asOf);
  return `${input(key, 'fmv', 'Value per share', {
    type: 'number', attrs: 'step="any" min="0"',
    hint: `blank uses the 409A value${f ? ', ' + sharePrice(f.value) : ''}`,
  })}
    ${select(key, 'settleIn', 'Paid in', [['cash', 'Cash'], ['shares', 'Shares (net of the base price)']], {
    value: g.settleIn === 'shares' ? 'shares' : 'cash',
  })}
    <p class="muted">The holder gets the gain over the ${sharePrice(g.strike)} base price. Paid in shares, that is
    units × gain ÷ value, rounded down.</p>`;
}

function optionFields(/** @type {PageContext} */ ctx, /** @type {Row} */ g, /** @type {string} */ key) {
  const early = earlyAllowed(ctx, g) ? checkbox(key, 'early', 'Exercise before vesting (early exercise)') : '';
  return `${select(key, 'method', 'Paid by', [['cash', 'Cash'], ['net', 'Net exercise (shares withheld)']])}
    ${input(key, 'fmv', 'Value per share', {
    type: 'number', attrs: 'step="any" min="0"', hint: 'net exercise only; blank uses the 409A value',
  })}
    ${checkbox(key, 'withheldToPool', 'Withheld shares return to the plan (net exercise)')}${early}`;
}

/**
 * The exercise form of an option, warrant or stock appreciation right.
 * @param {PageContext} ctx
 * @param {Row} g the award as of the page's date
 * @returns {string} HTML
 */
export function exerciseForm(ctx, g) {
  const key = 'exercise:' + g.id;
  const sar = g.awardType === 'SAR';
  const early = earlyAllowed(ctx, g);
  const preview = exercisePreview(ctx, g.id);
  const max = early ? g.outstanding : g.exercisable;
  const button = preview ? 'Record exercise' : sar ? 'Pay out' : 'Exercise';
  return `<form class="stack" data-form="exercise" data-id="${ctx.esc(g.id)}">
    ${input(key, 'shares', sar ? 'Units to pay out' : 'Options to exercise', {
    type: 'number', value: g.exercisable, attrs: `min="1" max="${max}"`,
  })}
    ${input(key, 'date', 'Date', { type: 'date', value: ctx.ui.asOf })}
    ${sar ? sarFields(ctx, g, key) : optionFields(ctx, g, key)}${preview}
    <button class="btn primary"${max > 0 ? '' : ' disabled'}>${button}</button></form>${problemBox(key)}`;
}

function saveExercise(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const grantId = submission.form.dataset.id || '';
  const key = 'exercise:' + grantId;
  if (isBusy(key)) return false;
  const values = formValues(submission.form);
  // a plain exercise is recorded at once; net and early exercises are shown first
  if (text(values, 'method') === 'net' || text(values, 'early')) {
    return previewThenRecord(ctx, submission, key, {
      build: (typed) => exerciseBuilt(ctx, grantId, typed),
      question: () => 'Record this exercise?', done: 'Exercise recorded.',
    });
  }
  const { entries, problems } = exerciseBuilt(ctx, grantId, values);
  if (problems.length) return refuse(ctx, submission, key, problems);
  void once(key, () => record(ctx, submission, key, entries, 'Exercise recorded.'));
  return false;
}

// ---------- cash-out ----------
function cashOutBuilt(/** @type {PageContext} */ ctx, /** @type {string} */ grantId, /** @type {Values} */ values) {
  const units = Number(text(values, 'units'));
  if (!(units > 0)) return failed('Enter how many vested units are paid out.');
  if (text(values, 'pricePerUnit') === '') return failed('Enter the price per unit.');
  const pricePerUnit = Number(text(values, 'pricePerUnit'));
  return checked(ctx, entry(ctx, 'cash_out', grantId, values, {
    units, pricePerUnit, amount: multiplyMoney(units, pricePerUnit),
  }));
}

function cashOutForm(/** @type {PageContext} */ ctx, /** @type {Row} */ g) {
  const key = 'cashout:' + g.id;
  const values = previewedValues(ctx, key);
  const built = values && cashOutBuilt(ctx, g.id, values);
  const preview = built && !built.problems.length
    ? `<p class="note">${ctx.num(built.entries[0].units)} units are cancelled for a payment of `
      + `<b>${ctx.money(built.entries[0].amount, 2)}</b>, recorded here and paid outside the app. Nothing is recorded `
      + 'yet.</p>' : '';
  return `<h2>Cash out vested units</h2><form class="stack" data-form="cash-out" data-id="${ctx.esc(g.id)}">
    ${input(key, 'units', 'Vested units', { type: 'number', attrs: `min="1" max="${ctx.esc(g.exercisable)}"` })}
    ${input(key, 'pricePerUnit', 'Price per unit', { type: 'number', attrs: 'step="any" min="0"' })}
    ${input(key, 'date', 'Date', { type: 'date', value: ctx.ui.asOf })}${preview}
    <button class="btn"${g.exercisable > 0 ? '' : ' disabled'}>${preview ? 'Record' : 'Preview'} cash-out</button>
    </form>${problemBox(key)}`;
}

// ---------- performance ----------
function outcomeBuilt(/** @type {PageContext} */ ctx, /** @type {string} */ grantId, /** @type {Values} */ values) {
  if (text(values, 'pct') === '') return failed('Enter the result as a percentage (0 if it was not met).');
  return checked(ctx, entry(ctx, 'performance', grantId, values, {
    conditionId: text(values, 'conditionId'), pct: Number(text(values, 'pct')),
  }));
}

function outcomePreview(/** @type {PageContext} */ ctx, /** @type {string} */ grantId) {
  const values = previewedValues(ctx, 'performance:' + grantId);
  if (!values) return '';
  const { entries: [e], problems } = outcomeBuilt(ctx, grantId, values);
  if (problems.length) return '';
  const before = /** @type {Row} */ (awardOn(ctx, grantId, String(e.date)));
  const after = /** @type {Row} */ (awardOn(ctx, grantId, String(e.date), [e]));
  return `<p class="note"><b>${ctx.num(after.vested - before.vested)}</b> units vest and `
    + `<b>${ctx.num(after.cancelled - before.cancelled)}</b> are cancelled. Nothing is recorded yet.</p>`;
}

const conditionSize = (/** @type {PageContext} */ ctx, /** @type {Row} */ c) => (
  c.units === undefined ? `${c.pct}% of the award` : `${ctx.num(c.units)} units`
);

function performanceSection(/** @type {PageContext} */ ctx, /** @type {Row} */ g) {
  const key = 'performance:' + g.id;
  const rows = /** @type {Row[]} */ (g.conditions).map((c) => {
    const outcome = g.outcomes?.[c.id];
    const result = outcome ? `${outcome.pct}% on ${ctx.esc(outcome.date)}: ${ctx.num(outcome.units)} units earned`
      : 'No result yet';
    return `<tr><td>${ctx.esc(c.name)}</td><td>${conditionSize(ctx, c)}</td><td>${ctx.esc(c.due || '—')}</td>`
      + `<td>${result}</td></tr>`;
  }).join('');
  const open = /** @type {[string, string][]} */ (/** @type {Row[]} */ (g.conditions)
    .filter((c) => !g.outcomes?.[c.id]).map((c) => [c.id, c.name]));
  const preview = outcomePreview(ctx, g.id);
  const form = open.length ? `<form class="stack" data-form="performance" data-id="${ctx.esc(g.id)}">
    ${select(key, 'conditionId', 'Condition', open)}
    ${input(key, 'pct', 'Result %', { type: 'number', attrs: 'min="0" max="100" step="any"', hint: '0 is not met' })}
    ${input(key, 'date', 'Date', { type: 'date', value: ctx.ui.asOf })}${preview}
    <button class="btn">${preview ? 'Record result' : 'Preview result'}</button></form>${problemBox(key)}` : '';
  return `<h2>Performance conditions</h2><div class="scroll"><table><thead><tr><th>Condition</th><th>Covers</th>
    <th>Due</th><th>Result</th></tr></thead><tbody>${rows}</tbody></table></div>${form}`;
}

/**
 * Cash-out and performance results, for the awards they apply to.
 * @param {PageContext} ctx
 * @param {Row} g
 * @returns {string} HTML
 */
export function awardForms(ctx, g) {
  const cash = g.awardType === 'SAR' ? '' : cashOutForm(ctx, g);
  return `${grantApprovalCard(ctx, g)}${cash}${g.conditions?.length ? performanceSection(ctx, g) : ''}`;
}

/** The awards of a replayed state by id, built once however many rows ask. */
const byId = /** @type {WeakMap<Row, Map<string, Row>>} */ (new WeakMap());
function awardsById(/** @type {Row} */ state) {
  let found = byId.get(state);
  if (!found) {
    found = new Map([...state.grants, ...state.phantoms].map((/** @type {Row} */ g) => [g.id, g]));
    byId.set(state, found);
  }
  return found;
}

/**
 * Links from a row of Manage equity to what can be done with the award on its own page. They are links, not dialogs:
 * a dialog would close when the preview is drawn.
 * @param {PageContext} ctx
 * @param {{ kind: string, id: string }} row
 * @param {Row} state the ledger replayed for the date the page shows, once for all its rows
 * @returns {string} HTML
 */
export function awardLinks(ctx, row, state) {
  const g = row.kind === 'grant' ? awardsById(state).get(row.id) : undefined;
  if (!g || g.expired) return '';
  const options = !['RSU', 'RSA', 'SAR', 'PHANTOM'].includes(g.awardType);
  const names = [
    options && g.exercisable > 0 ? 'Net exercise' : '',
    earlyAllowed(ctx, g) && g.outstanding > g.exercisable ? 'Early exercise' : '',
    g.awardType !== 'SAR' && g.exercisable > 0 ? 'Cash out' : '',
    g.undecided > 0 ? 'Record result' : '',
  ].filter(Boolean);
  return names.map((name) => ` <a class="btn ghost small" href="#/grant/${ctx.esc(g.id)}">${name}</a>`).join('');
}

const simple = (/** @type {PageContext} */ ctx, /** @type {Submission} */ submission, /** @type {string} */ prefix,
  /** @type {typeof cashOutBuilt} */ build, /** @type {string} */ done) => {
  const grantId = submission.form.dataset.id || '';
  return previewThenRecord(ctx, submission, `${prefix}:${grantId}`, {
    build: (values) => build(ctx, grantId, values), question: () => 'Record this? It is added to the ledger.', done,
  });
};

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function awardFeature(ctx) {
  return {
    forms: {
      exercise: (submission) => saveExercise(ctx, submission),
      'cash-out': (submission) => submitCashOut(ctx, submission),
      performance: (submission) => submitOutcome(ctx, submission),
    },
    reset: forgetDrafts,
  };
}

function submitCashOut(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  return simple(ctx, submission, 'cashout', cashOutBuilt, 'Cash-out recorded.');
}
function submitOutcome(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  return simple(ctx, submission, 'performance', outcomeBuilt, 'Result recorded.');
}
