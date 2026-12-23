// @ts-check
// The equity plan editor: dates, allowed award types, the vesting and exercise terms new grants start from, and the
// plan document. A change to a plan never changes awards already recorded; the save check refuses one that would.
import { deriveState, uid, vestingTemplates } from './model.js';
import { effectiveLedger } from './corrections.js';
import { checkSave } from './ledgerCheck.js';
import { PLAN_AWARD_TYPES, planFieldProblem } from './fieldRules.js';
import {
  checkbox, commit, draftOf, forgetDraft, forgetDrafts, formValues, input, isBusy, list, once, problemBox, refuse,
  savedWords,
  select, text,
} from './formKit.js';
import { windowFields, windowFrom } from './windowFields.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./formKit.js').Values} Values */
/** @typedef {Record<string, any>} Row */

export const AWARD_TYPE_WORDS = /** @type {Record<string, string>} */ ({
  ISO: 'Incentive stock options (ISO)', NSO: 'Non-qualified stock options (NSO)', RSU: 'Restricted stock units (RSU)',
  RSA: 'Restricted stock award (RSA)', SAR: 'Stock appreciation rights (SAR)', WARRANT: 'Warrant',
  PHANTOM: 'Phantom units (paid in cash)',
});

const DATES = /** @type {const} */ ([
  ['adoptedOn', 'Adopted on'], ['boardApprovedOn', 'Board approval'], ['stockholderApprovedOn', 'Stockholder approval'],
  ['expiresOn', 'Plan expires'],
]);

const keyOf = (/** @type {string} */ planId) => 'plan:' + planId;

/** The plan as the form describes it, keeping anything the form does not show. */
function planFrom(/** @type {Row} */ old, /** @type {Values} */ values) {
  const plan = /** @type {Row} */ ({ ...old, name: text(values, 'name'), classId: text(values, 'classId') });
  const set = (/** @type {string} */ field, /** @type {unknown} */ value) => {
    if (value === '' || value === undefined) delete plan[field];
    else plan[field] = value;
  };
  for (const [field] of DATES) set(field, text(values, field));
  const types = list(values, 'awardTypes');
  set('awardTypes', types.length ? types : undefined);
  set('vestingTemplateId', text(values, 'vestingTemplateId'));
  set('documentId', text(values, 'documentId'));
  const { window, problem } = windowFrom(values);
  set('exerciseWindow', window);
  // recorded only where it says something other than what a plan without the field already does
  set('allowEarlyExercise', text(values, 'allowEarlyExercise') ? true : undefined);
  set('recycle', text(values, 'recycle') ? undefined : false);
  return { plan, problem };
}

/** The company with the plan in place, and for a new plan the entry that reserves its shares. */
function planned(/** @type {PageContext} */ ctx, /** @type {string} */ planId, /** @type {Values} */ values) {
  const isNew = planId === 'new';
  const old = ctx.data.pools.find((p) => p.id === planId);
  if (!isNew && !old) return { problems: ['That plan no longer exists.'] };
  const { plan, problem } = planFrom(old || { id: uid('pool') }, values);
  if (!plan.name) return { problems: ['Give the plan a name.'] };
  const wrong = problem || planFieldProblem(plan);
  if (wrong) return { problems: [wrong] };
  const entry = isNew ? {
    id: uid('tx'), type: 'pool', date: text(values, 'reservedOn'), recorded: new Date().toISOString(),
    by: ctx.user.email, poolId: plan.id, shares: Number(text(values, 'shares')),
  } : null;
  const pools = isNew ? [...ctx.data.pools, plan] : ctx.data.pools.map((p) => (p.id === planId ? plan : p));
  const next = { ...ctx.data, pools, ledger: [...ctx.data.ledger, ...(entry ? [entry] : [])] };
  return { plan, entry, problems: checkSave(ctx.data, /** @type {any} */ (next)).map((p) => p.message) };
}

/** Puts the plan into the open company; returns how to take it out again. */
const put = (/** @type {any} */ data, /** @type {Row} */ plan, /** @type {Row | null | undefined} */ entry) => {
  const at = data.pools.findIndex((/** @type {Row} */ p) => p.id === plan.id);
  const old = data.pools[at];
  if (old) data.pools[at] = plan;
  else data.pools.push(plan);
  if (entry) data.ledger.push(entry);
  return (/** @type {any} */ current) => {
    const now = current.pools.findIndex((/** @type {Row} */ p) => p.id === plan.id);
    if (now >= 0 && old) current.pools[now] = old;
    else if (now >= 0) current.pools.splice(now, 1);
    const added = current.ledger.findIndex((/** @type {Row} */ e) => e.id === entry?.id);
    if (added >= 0) current.ledger.splice(added, 1);
  };
};

function savePlan(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const planId = submission.form.dataset.id || 'new';
  const key = keyOf(planId);
  if (isBusy(key)) return false;
  const values = formValues(submission.form);
  const { plan, entry, problems } = planned(ctx, planId, values);
  if (problems.length || !plan) return refuse(ctx, submission, key, problems);
  void once(key, async () => {
    const refused = await commit(ctx, (data) => put(data, plan, entry));
    if (refused.length) {
      refuse(ctx, submission, key, refused);
      return;
    }
    forgetDraft(key);
    ctx.go('plan/' + plan.id);
    ctx.render();
    ctx.toast(savedWords(ctx, entry ? 'Plan created.' : 'Plan saved.'));
  });
  return false;
}

/** What the plan holds today, and what relies on its terms. */
function usage(/** @type {PageContext} */ ctx, /** @type {Row} */ plan) {
  const state = deriveState(ctx.data, ctx.today());
  const pool = state.pools.find((p) => p.id === plan.id);
  const own = /** @type {Row[]} */ (effectiveLedger(ctx.data))
    .filter((e) => e.type === 'grant' && e.poolId === plan.id && !e.exerciseWindow).length;
  return `<p class="muted">Reserved ${ctx.num(pool?.reservedTotal || 0)}, available ${ctx.num(pool?.available || 0)}.
    ${own ? `${ctx.num(own)} award(s) have no exercise window of their own, so a later departure uses this plan's.
    Departures already recorded keep their dates.` : ''}</p>`;
}

function planForm(/** @type {PageContext} */ ctx, /** @type {Row} */ plan, /** @type {string} */ planId) {
  const key = keyOf(planId);
  const classes = /** @type {[string, string][]} */ (ctx.data.classes.map((c) => [c.id, c.name]));
  const templates = /** @type {[string, string][]} */ ([['', 'None'],
    ...vestingTemplates(ctx.data).map((t) => [t.id, t.name])]);
  const documents = /** @type {[string, string][]} */ ([['', 'None'],
    ...(/** @type {Row[]} */ (ctx.data.documents || [])).map((d) => [d.id, d.title || d.name || d.id])]);
  const types = PLAN_AWARD_TYPES.map((t) => checkbox(key, 'awardTypes', AWARD_TYPE_WORDS[t], {
    value: t, checked: !!plan.awardTypes?.includes(t),
  })).join('');
  const reserve = planId === 'new' ? input(key, 'shares', 'Shares reserved', {
    type: 'number', attrs: 'min="1" step="1"',
  }) + input(key, 'reservedOn', 'Reserved on', { type: 'date', value: ctx.today() }) : '';
  return `<form class="grid-form" data-form="plan-save" data-id="${ctx.esc(planId)}">
    ${input(key, 'name', 'Plan name', { value: plan.name })}
    ${select(key, 'classId', 'Share class', classes, { value: plan.classId })}${reserve}
    ${DATES.map(([field, label]) => input(key, field, label, { type: 'date', value: plan[field] })).join('')}
    <fieldset style="grid-column:1/-1"><legend>Awards allowed (none ticked allows every kind)</legend>${types}
    </fieldset>
    ${select(key, 'vestingTemplateId', 'Default vesting', templates, { value: plan.vestingTemplateId })}
    ${select(key, 'documentId', 'Plan document', documents, { value: plan.documentId, hint: 'from Documents' })}
    ${windowFields(key, plan.exerciseWindow)}
    ${checkbox(key, 'allowEarlyExercise', 'Options may be exercised before they vest', {
    checked: !!plan.allowEarlyExercise,
  })}
    ${checkbox(key, 'recycle', 'Options that lapse after someone leaves return to the plan', {
    checked: plan.recycle !== false,
  })}
    <button class="btn primary">${planId === 'new' ? 'Create plan' : 'Save plan'}</button>
    </form>${problemBox(key)}`;
}

function planView(/** @type {PageContext} */ ctx) {
  const planId = ctx.route()[1] || 'new';
  const found = ctx.data.pools.find((p) => p.id === planId);
  if (!found && planId !== 'new') return '<p>Not found. <a href="#/settings">Share classes &amp; plans</a></p>';
  const plan = /** @type {Row} */ (found || { classId: ctx.data.classes.find((c) => c.kind === 'common')?.id });
  const title = found ? ctx.esc(found.name) : 'New equity plan';
  const kept = draftOf(keyOf(planId));
  return `<div class="head"><h1>${title}</h1></div>
    <p class="muted"><a href="#/settings">‹ Share classes &amp; plans</a>.
    New grants start from these terms. Awards already made keep their own; one without its own exercise window uses
    the plan's if its holder leaves later.</p>
    ${found ? usage(ctx, plan) : ''}<section class="card">${planForm(ctx, plan, planId)}
    ${kept?.problems.length ? '<p class="muted">Nothing was saved.</p>' : ''}</section>`;
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function planFeature(ctx) {
  return {
    pages: { plan: () => planView(ctx) },
    parents: { plan: 'settings' },
    forms: {
      'plan-save': (submission) => savePlan(ctx, submission),
    },
    reset: forgetDrafts,
  };
}
