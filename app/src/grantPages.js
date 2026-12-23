// @ts-check
// The grant form. It starts from the chosen plan's vesting, exercise window and early exercise terms, and records
// performance conditions. The save check, run here before saving, refuses what the plan does not allow.
import {
  ACCELERATION, applyVestingTemplate, deriveState, uid, vestingTemplates, fmvAt,
} from './model.js';
import { previewEntries } from './ledgerCheck.js';
import { checkGrantStrike, fmvTypeLabel } from './valuation.js';
import { CONDITION_KINDS } from './fieldRules.js';
import { sharePrice } from './fmt.js';
import {
  checkbox, draftOf, escapeHtml, formValues, input, isBusy, keepDraft, once, problemBox, record, refuse, select, text,
} from './formKit.js';
import { windowFields, windowFrom, windowValues } from './windowFields.js';
import { AWARD_TYPE_WORDS } from './planPages.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./formKit.js').Values} Values */
/** @typedef {Record<string, any>} Row */

const KEY = 'grant';
const TYPES = ['ISO', 'NSO', 'RSU', 'RSA', 'SAR', 'WARRANT', 'PHANTOM'];
const PRICED = ['ISO', 'NSO', 'SAR'];
const WINDOWED = ['ISO', 'NSO', 'SAR'];
const CONDITION_ROWS = 5;
const KIND_WORDS = /** @type {Record<string, string>} */ ({
  event: 'Event', target: 'Target', market: 'Market measure',
});

/** The fields a plan fills in. */
function planDefaults(/** @type {PageContext} */ ctx, /** @type {Row | undefined} */ plan) {
  const template = vestingTemplates(ctx.data).find((t) => t.id === plan?.vestingTemplateId);
  const vesting = template ? applyVestingTemplate(template) : {
    months: 48, cliffMonths: 12, every: 1, acceleration: 'none',
  };
  return {
    vestingTemplateId: template?.id || '',
    ...Object.fromEntries(Object.entries(vesting).map(([k, v]) => [k, String(v)])),
    ...windowValues(plan?.exerciseWindow),
    ...(plan?.allowEarlyExercise ? { allowEarlyExercise: 'on' } : {}),
  };
}

/** The plan the form shows: the one picked, else the first. */
const planShown = (/** @type {PageContext} */ ctx) => {
  const draft = draftOf(KEY);
  const id = draft ? text(draft.values, 'poolId') : ctx.data.pools[0]?.id;
  return /** @type {Row | undefined} */ (ctx.data.pools.find((p) => p.id === id));
};

function typeSelect(/** @type {Row | undefined} */ plan) {
  const allowed = (/** @type {string} */ t) => !plan?.awardTypes?.length || plan.awardTypes.includes(t);
  const draft = draftOf(KEY);
  const chosen = draft ? text(draft.values, 'awardType') : TYPES.find(allowed);
  const options = TYPES.map((t) => `<option value="${t}"${t === chosen ? ' selected' : ''}`
    + `${allowed(t) ? '' : ' disabled'}>${AWARD_TYPE_WORDS[t]}${allowed(t) ? '' : ': not in this plan'}</option>`);
  return `<label>Type<select name="awardType">${options.join('')}</select></label>`;
}

function conditionRows() {
  const kinds = /** @type {[string, string][]} */ (CONDITION_KINDS.map((k) => [k, KIND_WORDS[k]]));
  const rows = Array.from({ length: CONDITION_ROWS }, (_, i) => `<fieldset><legend>Condition ${i + 1}</legend>
    ${input(KEY, `c${i}_name`, 'Name', { attrs: 'maxlength="200"' })}${select(KEY, `c${i}_kind`, 'Kind', kinds)}
    ${input(KEY, `c${i}_units`, 'Units', { type: 'number', attrs: 'min="1" step="1"' })}
    ${input(KEY, `c${i}_pct`, 'or % of award', { type: 'number', attrs: 'min="0" max="100" step="any"' })}
    ${input(KEY, `c${i}_due`, 'Due', { type: 'date' })}
    ${input(KEY, `c${i}_min`, 'Lowest result %', { type: 'number', attrs: 'min="0" max="100" step="any"' })}
    ${input(KEY, `c${i}_max`, 'Highest result %', { type: 'number', attrs: 'min="0" max="100" step="any"' })}
    </fieldset>`).join('');
  const draft = draftOf(KEY);
  const named = (/** @type {unknown} */ _, /** @type {number} */ i) => !!text(draft?.values || {}, `c${i}_name`);
  const open = draft && Array.from({ length: CONDITION_ROWS }, named).some(Boolean);
  return `<details style="grid-column:1/-1"${open ? ' open' : ''}><summary>Performance conditions (optional)</summary>
    <p class="muted">These units vest on results instead of time; the rest follow the vesting schedule. Not for
    restricted stock.</p>${rows}</details>`;
}

function fmvLine(/** @type {PageContext} */ ctx) {
  const f = fmvAt(ctx.data, ctx.today());
  const value = f
    ? `Fair market value in effect today: <b>${sharePrice(f.value)}</b> (${escapeHtml(fmvTypeLabel(f))}`
      + `${f.valid ? '' : '; out of date, see <a href="#/valuation">Valuation</a>'}).`
    : 'No fair market value is recorded yet: <a href="#/valuation">prepare an estimate</a> or record an '
      + 'appraiser\'s value.';
  return `<p class="muted">${value} Options and SARs can't be granted below it without a typed reason.</p>`;
}

/** @param {string} [chosen] the acceleration the plan's vesting template starts with */
function accelerationFields(chosen) {
  const options = /** @type {[string, string][]} */ (Object.entries(ACCELERATION));
  return `${select(KEY, 'acceleration', 'Acceleration', options, { value: chosen || 'none' })}
    ${input(KEY, 'accelPct', 'Accelerated share', {
    type: 'number', value: 100, attrs: 'min="1" max="100"', hint: '% of unvested, if acceleration applies',
  })}
    ${input(KEY, 'doubleTriggerWindowMonths', 'Double-trigger window', {
    type: 'number', value: 12, attrs: 'min="0"', hint: 'months after a sale',
  })}
    ${input(KEY, 'preWindowMonths', 'Protection before a sale', {
    type: 'number', value: 3, attrs: 'min="0"', hint: 'months',
  })}
    ${checkbox(KEY, 'accelIfNotAssumed', 'Fully vests if the buyer doesn\'t take over the award')}`;
}

/**
 * The "Grant an award" card of the grants page.
 * @param {PageContext} ctx
 * @returns {string} HTML
 */
export function grantCard(ctx) {
  const { data } = ctx;
  const plan = planShown(ctx);
  const starts = planDefaults(ctx, plan);
  const value = (/** @type {string} */ name) => /** @type {Record<string, string>} */ (starts)[name];
  const next = 'ES-' + (data.ledger.filter((t) => t.type === 'grant').length + 1);
  const people = data.stakeholders.map((s) => [s.id, s.name]);
  const holders = /** @type {[string, string][]} */ ([['', 'Choose…'], ...people]);
  const plans = /** @type {[string, string][]} */ ([...data.pools.map((p) => [p.id, p.name]), ['', 'No plan']]);
  const classes = /** @type {[string, string][]} */ (data.classes.map((c) => [c.id, c.name]));
  const templates = /** @type {[string, string][]} */ ([['', 'Custom'],
    ...vestingTemplates(data).map((t) => [t.id, t.name])]);
  const number = (/** @type {string} */ name, /** @type {string} */ label, /** @type {string} */ attrs) => (
    input(KEY, name, label, { type: 'number', value: value(name), attrs })
  );
  return `<details class="card"${draftOf(KEY) ? ' open' : ''}><summary>Grant an award</summary>
  <form class="grid-form" data-form="grant">
    ${input(KEY, 'label', 'Grant ID', { value: next, attrs: 'required' })}
    ${select(KEY, 'holderId', 'Stakeholder', holders, { attrs: 'required' })}
    ${select(KEY, 'poolId', 'Plan', plans, { value: plan?.id, hint: 'not needed for warrants' })}
    ${typeSelect(plan)}
    ${select(KEY, 'classId', 'Share class', classes, { hint: 'warrants only' })}
    ${input(KEY, 'shares', 'Quantity', { type: 'number', attrs: 'min="1" required' })}
    ${input(KEY, 'strike', 'Price', {
    type: 'number', value: 0, attrs: 'step="any" min="0"', hint: 'exercise, base or purchase price; 0 for RSUs',
  })}
    ${input(KEY, 'date', 'Grant date', { type: 'date', value: ctx.today() })}
    ${select(KEY, 'vestingTemplateId', 'Vesting template', templates, {
    value: value('vestingTemplateId'), attrs: 'data-vt-pick',
  })}
    ${input(KEY, 'vestStart', 'Vesting start', { type: 'date', value: ctx.today() })}
    ${number('months', 'Vesting months', 'min="0"')}${number('cliffMonths', 'Cliff months', 'min="0"')}
    ${number('every', 'Vest every (months)', 'min="1"')}
    ${accelerationFields(value('acceleration'))}
    ${input(KEY, 'expiresOn', 'Expiry date', { type: 'date', hint: 'optional; warrants and short-term awards' })}
    ${select(KEY, 'settleIn', 'SARs are paid in', [['cash', 'Cash'], ['shares', 'Shares (net of the base price)']])}
    ${checkbox(KEY, 'noVesting', 'Fully vested at grant (no vesting schedule)')}
    ${checkbox(KEY, 'allowEarlyExercise', 'Options may be exercised before they vest', {
    checked: !!plan?.allowEarlyExercise,
  })}
    ${windowFields(KEY, plan?.exerciseWindow)}
    ${conditionRows()}
    ${input(KEY, 'fmvOverride', 'Override reason', {
    attrs: 'autocomplete="off" placeholder="Leave blank unless the check blocks the grant"',
    hint: 'only if the price is below the fair market value in effect on the grant date, or none is in effect',
  })}
    ${fmvLine(ctx)}
    <button class="btn primary">Grant</button></form>${problemBox(KEY)}
    <p class="muted">RSUs turn into shares when you settle vested units. RSAs are issued as shares straight away and
    unvested shares can be bought back. SARs pay the gain over the base price. Warrants can go to anyone, don't need a
    plan and can expire. Manage all of them on <a href="#/manage">Manage equity</a>.</p></details>`;
}

/** The conditions typed, and why they cannot be kept. */
function conditionsFrom(/** @type {Values} */ values) {
  const conditions = [];
  for (let i = 0; i < CONDITION_ROWS; i += 1) {
    const of = (/** @type {string} */ field) => text(values, `c${i}_${field}`);
    const name = of('name');
    const sized = of('units') || of('pct');
    if (!name && !sized) continue;
    if (!name) return { conditions, problem: `Condition ${i + 1}: give it a name.` };
    if (!!of('units') === !!of('pct')) {
      return { conditions, problem: `Condition ${i + 1}: enter units or a percentage, not both.` };
    }
    conditions.push({
      id: uid('cond'), name, kind: of('kind') || 'event',
      ...(of('units') ? { units: Number(of('units')) } : { pct: Number(of('pct')) }),
      ...(of('due') ? { due: of('due') } : {}),
      ...(of('min') ? { minPct: Number(of('min')) } : {}), ...(of('max') ? { maxPct: Number(of('max')) } : {}),
    });
  }
  return { conditions, problem: '' };
}

/** What is wrong with the form before an entry is made, or ''. */
function inputProblem(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const type = text(values, 'awardType') || 'ISO';
  if (!text(values, 'holderId')) return 'Choose a stakeholder.';
  const state = deriveState(ctx.data, '9999-12-31');
  const plan = state.pools.find((p) => p.id === text(values, 'poolId'));
  if (type !== 'WARRANT' && !plan) return 'Choose the plan this award comes from.';
  if (type !== 'PHANTOM' && plan && Number(text(values, 'shares')) > plan.available) {
    return `Only ${ctx.num(plan.available)} are available in ${plan.name}.`;
  }
  if (PRICED.includes(type) && !(Number(text(values, 'strike')) > 0)) return 'Enter the exercise or base price.';
  if (!text(values, 'noVesting') && !(Number(text(values, 'months')) >= 1)) {
    return 'Vesting must last at least one month, or tick "Fully vested at grant".';
  }
  const expires = text(values, 'expiresOn');
  return expires && expires <= text(values, 'date') ? 'The expiry date must be after the grant date.' : '';
}

function vestingTerms(/** @type {Values} */ values) {
  const full = !!text(values, 'noVesting');
  const number = (/** @type {string} */ name) => Number(text(values, name));
  const months = (/** @type {string} */ name, /** @type {number} */ normal) => (
    text(values, name) === '' ? normal : number(name)
  );
  const acceleration = text(values, 'acceleration') || 'none';
  return {
    vestStart: text(values, 'vestStart') || text(values, 'date'), months: full ? 0 : number('months'),
    cliffMonths: full ? 0 : number('cliffMonths') || 0, every: number('every') || 1, acceleration,
    ...(acceleration !== 'none' ? {
      accelPct: number('accelPct') || 100,
      doubleTriggerWindowMonths: months('doubleTriggerWindowMonths', 12),
      preWindowMonths: months('preWindowMonths', 3),
    } : {}),
    ...(text(values, 'accelIfNotAssumed') ? { accelIfNotAssumed: true } : {}),
  };
}

/** The exercise terms: the window, early exercise and conditions. */
function awardTerms(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const type = text(values, 'awardType') || 'ISO';
  const { window, problem } = windowFrom(values);
  const performance = conditionsFrom(values);
  const early = ['ISO', 'NSO'].includes(type) && !!text(values, 'allowEarlyExercise');
  const plan = ctx.data.pools.find((p) => p.id === text(values, 'poolId'));
  const terms = {
    ...(WINDOWED.includes(type) && window ? { exerciseWindow: window } : {}),
    ...(early ? { allowEarlyExercise: true } : {}),
    // said outright only where the plan would otherwise allow it
    ...(!early && plan?.allowEarlyExercise && ['ISO', 'NSO'].includes(type) ? { allowEarlyExercise: false } : {}),
    ...(performance.conditions.length ? { conditions: performance.conditions } : {}),
  };
  const clash = early && performance.conditions.length
    ? 'An award with performance conditions cannot be exercised early: untick early exercise.' : '';
  return { terms, problem: problem || performance.problem || clash };
}

/** The grant entry the form describes, or why there is none. */
function grantBuilt(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const wrong = inputProblem(ctx, values);
  if (wrong) return { problems: [wrong] };
  const type = text(values, 'awardType') || 'ISO';
  const { terms, problem } = awardTerms(ctx, values);
  if (problem) return { problems: [problem] };
  const date = text(values, 'date');
  const strike = Number(text(values, 'strike')) || 0;
  const value = checkGrantStrike(ctx.data, {
    date, strike, awardType: type, overrideReason: text(values, 'fmvOverride'),
  });
  if (!value.ok) return { problems: [value.message] };
  const template = vestingTemplates(ctx.data).find((t) => t.id === text(values, 'vestingTemplateId'));
  const entry = {
    id: uid('tx'), recorded: new Date().toISOString(), by: ctx.user.email, type: 'grant', date,
    label: text(values, 'label'), holderId: text(values, 'holderId'), poolId: text(values, 'poolId'),
    ...(type === 'WARRANT' ? { classId: text(values, 'classId') } : {}), awardType: type, optionType: type,
    shares: Number(text(values, 'shares')), strike, ...vestingTerms(values),
    ...(template ? { vestingTemplateId: template.id } : {}),
    ...(text(values, 'expiresOn') ? { expiresOn: text(values, 'expiresOn') } : {}),
    ...(type === 'SAR' ? { settleIn: text(values, 'settleIn') || 'cash' } : {}),
    ...(value.override
      ? { fmvOverride: { ...value.override, by: ctx.user.email, at: new Date().toISOString() } } : {}),
    ...terms,
  };
  const problems = previewEntries(ctx.data, /** @type {any} */ ([entry])).map((p) => p.message);
  return { entry, problems };
}

function saveGrant(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  if (isBusy(KEY)) return false;
  const { entry, problems } = grantBuilt(ctx, formValues(submission.form));
  if (problems.length || !entry) return refuse(ctx, submission, KEY, problems);
  void once(KEY, () => record(ctx, submission, KEY, [entry], 'Award granted.'));
  return false;
}

/** Picking another plan brings in its terms and keeps the rest of what was typed. */
function onPlanPick(/** @type {PageContext} */ ctx, /** @type {HTMLFormElement} */ form,
  /** @type {string} */ planId) {
  const plan = ctx.data.pools.find((p) => p.id === planId);
  /** @type {Values} */
  const values = { ...formValues(form), poolId: planId };
  delete values.allowEarlyExercise;
  Object.assign(values, planDefaults(ctx, plan));
  if (plan?.awardTypes?.length && !plan.awardTypes.includes(/** @type {any} */ (text(values, 'awardType')))) {
    values.awardType = plan.awardTypes[0];
  }
  keepDraft(KEY, values);
  ctx.keepFocus(ctx.render);
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function grantFeature(ctx) {
  return {
    forms: {
      grant: (submission) => saveGrant(ctx, submission),
    },
    listeners: {
      change: (event) => {
        const form = event.target.closest('form');
        if (form?.dataset.form === 'grant' && event.target.name === 'poolId') {
          onPlanPick(ctx, /** @type {any} */ (form), event.target.value);
        }
      },
    },
  };
}
