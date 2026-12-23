// @ts-check
// "Person leaves": pick the person, the day and the reason, see what happens to every award and unvested share, then
// record it once. A recorded departure can be reversed as a whole.
import { deriveState, TERMINATION_REASONS } from './model.js';
import { effectiveLedger } from './corrections.js';
import { planDeparture, reverseDeparture } from './departure.js';
import {
  checkbox, draftOf, forgetDrafts, formValues, input, keepDraft, problemBox, record, refuse, select, text,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./formKit.js').Values} Values */

const reasonWords = (/** @type {string} */ reason) => (
  /** @type {Record<string, string>} */ (TERMINATION_REASONS)[reason] || 'Other'
);

/** People who still serve for an award or for restricted shares. */
function serving(/** @type {PageContext} */ ctx) {
  const state = deriveState(ctx.data, '9999-12-31');
  const ids = new Set([
    ...[...state.grants, ...state.phantoms].filter((g) => !g.terminatedOn && g.outstanding > 0).map((g) => g.holderId),
    ...state.certs.filter((c) => c.restricted && !c.restricted.terminatedOn).map((c) => c.holderId),
  ]);
  return ctx.data.stakeholders.filter((s) => ids.has(s.id));
}

const formKey = (/** @type {string} */ holderId) => 'departure:' + holderId;

const departureFrom = (/** @type {Values} */ values, /** @type {string} */ holderId) => ({
  holderId,
  date: text(values, 'date'),
  reason: text(values, 'reason') || 'other',
  exercisableUntil: text(values, 'exercisableUntil') || undefined,
  repurchase: !!text(values, 'repurchase'),
});

/** What a preview was made for: it is out of date once the form or the ledger changes. */
const previewKey = (/** @type {PageContext} */ ctx, /** @type {Values} */ values) => (
  JSON.stringify([values, ctx.data.ledger.length])
);

/** Why the form cannot be previewed, or ''. */
function inputProblem(/** @type {ReturnType<typeof departureFrom>} */ departure) {
  if (!departure.date) return 'Enter the last day of service.';
  if (departure.exercisableUntil && departure.exercisableUntil < departure.date) {
    return 'The last day to exercise is before the departure.';
  }
  return '';
}

function effectRows(/** @type {PageContext} */ ctx, /** @type {ReturnType<typeof planDeparture>} */ plan) {
  return plan.effects.map((e) => {
    const held = e.held ? `${ctx.num(e.held)} until ${ctx.esc(e.heldUntil)}` : '—';
    return `<tr><td>${ctx.esc(e.label)}</td><td>${ctx.esc(e.kind)}</td><td class="r">${ctx.num(e.vested)}</td>`
      + `<td class="r">${ctx.num(e.returned)}</td><td class="r">${held}</td>`
      + `<td class="r">${ctx.num(e.exercisable)}</td><td>${ctx.esc(e.lastDay || '—')}</td></tr>`;
  }).join('');
}

function previewHtml(/** @type {PageContext} */ ctx, /** @type {string} */ key, /** @type {string} */ holderId) {
  const draft = draftOf(key);
  if (!draft?.preview || draft.preview !== previewKey(ctx, draft.values)) return '';
  const plan = planDeparture(ctx.data, departureFrom(draft.values, holderId));
  if (plan.problems.length) return '';
  return `<div class="scroll"><table><thead><tr><th>Award or shares</th><th>Kind</th><th class="r">Vested</th>`
    + `<th class="r">Unvested cancelled or bought back</th><th class="r">Held for a sale</th>`
    + `<th class="r">Can be exercised</th><th>Last day to exercise</th></tr></thead>`
    + `<tbody>${effectRows(ctx, plan)}</tbody></table></div>`
    + `<p class="note">Nothing is recorded yet. Press "Record departure" to save it. If you change anything above, `
    + `you will see a new preview first.</p>`;
}

function departureForm(/** @type {PageContext} */ ctx, /** @type {string} */ holderId) {
  const key = formKey(holderId);
  const preview = previewHtml(ctx, key, holderId);
  const reasons = /** @type {[string, string][]} */ (Object.entries(TERMINATION_REASONS));
  return `<form class="grid-form" data-form="departure" data-id="${ctx.esc(holderId)}">
    ${input(key, 'date', 'Last day of service', { type: 'date', value: ctx.today() })}
    ${select(key, 'reason', 'Reason', reasons, { value: 'other' })}
    ${input(key, 'exercisableUntil', 'Last day to exercise', {
    type: 'date', hint: 'blank follows each award and plan',
  })}
    ${checkbox(key, 'repurchase', 'Buy back unvested restricted shares at the price paid')}
    ${preview ? `<div style="grid-column:1/-1">${preview}</div>` : ''}
    <button class="btn primary">${preview ? 'Record departure' : 'Preview'}</button>
    </form>${problemBox(key)}`;
}

/** The departures in force that were recorded as one action. */
function recorded(/** @type {PageContext} */ ctx) {
  /** @type {Map<string, {holderId: string, date: string, reason: string, count: number}>} */
  const found = new Map();
  const byId = new Map(/** @type {any[]} */ (effectiveLedger(ctx.data)).map((e) => [e.id, e]));
  for (const e of byId.values()) {
    if (!e.departureId || e.type !== 'terminate') continue;
    const holderId = (byId.get(e.grantId) || byId.get(e.certId))?.holderId || '';
    const known = found.get(e.departureId);
    if (known) known.count += 1;
    else found.set(e.departureId, { holderId, date: e.date, reason: e.reason, count: 1 });
  }
  return [...found];
}

function reverseRows(/** @type {PageContext} */ ctx) {
  const rows = recorded(ctx).map(([id, d]) => {
    const key = 'departure-reverse:' + id;
    return `<li><b>${ctx.holderName(d.holderId)}</b> left on ${ctx.esc(d.date)} `
      + `(${ctx.esc(reasonWords(d.reason).toLowerCase())}; ${d.count} award(s) or certificate(s))`
      + `<form class="row" data-form="departure-reverse" data-id="${ctx.esc(id)}">`
      + input(key, 'why', 'Why reverse it', { attrs: 'required maxlength="500"' })
      + `<button class="btn">Reverse departure</button></form>${problemBox(key)}</li>`;
  });
  return rows.length
    ? `<ul class="issues">${rows.join('')}</ul>` : '<p class="muted">No departures recorded this way.</p>';
}

function departureView(/** @type {PageContext} */ ctx) {
  const people = serving(ctx);
  const asked = ctx.query().get('holder') || '';
  const holderId = people.some((s) => s.id === asked) ? asked : '';
  const options = people.map((s) => (
    `<option value="${ctx.esc(s.id)}"${s.id === holderId ? ' selected' : ''}>${ctx.esc(s.name)}</option>`
  )).join('');
  return `<div class="head"><h1>Person leaves</h1></div>
  <p class="muted">Ends service on all of a person's awards and unvested shares at once. You see the effect before
  anything is saved, and it can be reversed. This app gives no legal or tax advice: check the terms with counsel.</p>
  <section class="card"><h2>Record a departure</h2>
  <label>Person<select data-departure-holder><option value="">Choose…</option>${options}</select></label>
  ${holderId ? departureForm(ctx, holderId) : ''}
  ${people.length ? '' : '<p class="muted">Nobody holds an award or unvested shares that still vest.</p>'}</section>
  <section class="card"><h2>Recorded departures</h2>${reverseRows(ctx)}</section>`;
}

/** First press shows the preview; a second press with nothing changed records it. */
function saveDeparture(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const holderId = submission.form.dataset.id || '';
  const key = formKey(holderId);
  const values = formValues(submission.form);
  const departure = departureFrom(values, holderId);
  const wrong = inputProblem(departure);
  if (wrong) return refuse(ctx, submission, key, [wrong]);
  const plan = planDeparture(ctx.data, departure);
  if (plan.problems.length) return refuse(ctx, submission, key, plan.problems);
  if (draftOf(key)?.preview !== previewKey(ctx, values)) {
    keepDraft(key, values, { preview: previewKey(ctx, values) });
    ctx.render();
    return false;
  }
  void confirmDeparture(ctx, submission, key, departure);
  return false;
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 * @param {string} key
 * @param {ReturnType<typeof departureFrom>} departure
 */
async function confirmDeparture(ctx, submission, key, departure) {
  const name = ctx.data.stakeholders.find((s) => s.id === departure.holderId)?.name || 'this person';
  if (!await ctx.sure(`Record that ${name} left on ${departure.date}? Vesting stops on that date.`)) return;
  // planned again: the company may have been reloaded while the question was open
  const plan = planDeparture(ctx.data, departure);
  if (plan.problems.length) {
    refuse(ctx, submission, key, plan.problems);
    return;
  }
  const entries = plan.entries.map((e) => ({ ...e, by: ctx.user.email }));
  await record(ctx, submission, key, entries, 'Departure recorded.');
}

function saveReversal(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const id = submission.form.dataset.id || '';
  const key = 'departure-reverse:' + id;
  const why = text(formValues(submission.form), 'why');
  if (!why) return refuse(ctx, submission, key, ['Say why the departure is being reversed.']);
  void confirmReversal(ctx, submission, key, { id, why });
  return false;
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 * @param {string} key
 * @param {{ id: string, why: string }} asked
 */
async function confirmReversal(ctx, submission, key, { id, why }) {
  if (!await ctx.sure('Reverse this departure? Vesting and awards go back to how they were.')) return;
  const { entries, problems } = reverseDeparture(ctx.data, id, {
    user: ctx.user.email, reason: why, today: ctx.today(),
  });
  if (problems.length) {
    refuse(ctx, submission, key, problems);
    return;
  }
  await record(ctx, submission, key, entries, 'Departure reversed.');
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function departureFeature(ctx) {
  return {
    pages: { departure: () => departureView(ctx) },
    nav: [{ group: 'Equity', page: 'departure', label: 'Person leaves', after: 'manage' }],
    forms: {
      departure: (submission) => saveDeparture(ctx, submission),
      'departure-reverse': (submission) => saveReversal(ctx, submission),
    },
    listeners: {
      change: (event) => {
        if (event.target.matches('[data-departure-holder]')) {
          location.hash = ctx.withQuery('departure', { holder: event.target.value });
        }
      },
    },
    reset: forgetDrafts,
  };
}
