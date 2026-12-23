// @ts-check
// What the expense report forms do: check what was typed, change the stored report and save it. The server refuses
// a change to a locked period; the change is then taken back here.
import { uid } from './model.js';
import { commit, forgetDraft, formValues, list, refuse, savedWords, text } from './formKit.js';
import { buildReport, GRANULARITY, lockThrough, measuredAwards, STANDARDS } from './expenseReport.js';
import { VALUE_METHODS } from './expenseValue.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./types.js').ExpenseReport} Report */
/** @typedef {import('./formKit.js').Values} Values */

export const reports = (/** @type {PageContext} */ ctx) => ctx.data.expenseReports || [];
export const reportOf = (/** @type {PageContext} */ ctx, /** @type {string | undefined} */ id) => (
  reports(ctx).find((r) => r.id === id)
);

/** The draft of one form of one report: a refused entry must never fill another report's form. */
export const draftKey = (/** @type {string} */ form, /** @type {string} */ reportId) => `${form}:${reportId}`;

/** The rates a report may carry, with the lowest and highest accepted, in percent. */
export const RATES = /** @type {const} */ ({
  forfeitureRate: ['Expected forfeitures a year %', 0, 100],
  volatility: ['Volatility %', 0, 500],
  riskFree: ['Risk-free rate %', -10, 100],
  dividendYield: ['Dividend yield %', 0, 100],
});
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A number within limits, or a problem. */
function numberIn(/** @type {string} */ words, /** @type {string} */ label, /** @type {number} */ low,
  /** @type {number} */ high, /** @type {string[]} */ problems) {
  const n = Number(words);
  if (words !== '' && Number.isFinite(n) && n >= low && n <= high) return n;
  problems.push(`${label}: give a number from ${low} to ${high}.`);
  return 0;
}

/** The settings of a report as typed, with what is wrong with them. */
export function settingsFrom(/** @type {Values} */ values, /** @type {Report | undefined} */ current) {
  const problems = /** @type {string[]} */ ([]);
  const locked = !!current?.locks?.length;
  const pick = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ allowed) => {
    const chosen = text(values, name);
    return Object.hasOwn(allowed, chosen) ? chosen : Object.keys(allowed)[0];
  };
  const from = locked ? /** @type {Report} */ (current).from : text(values, 'from');
  const to = text(values, 'to');
  if (!DAY.test(from) || !DAY.test(to) || to < from) problems.push('Give a start date and a later end date.');
  else if (Number(to.slice(0, 4)) - Number(from.slice(0, 4)) > 40) problems.push('Cover 40 years at most.');
  const rates = Object.fromEntries(Object.entries(RATES).map(([name, [label, low, high]]) => (
    [name, numberIn(text(values, name), label, low, high, problems)]
  )));
  const settings = /** @type {any} */ ({
    name: text(values, 'name') || 'Expense report', from, to,
    granularity: locked ? current?.granularity : pick('granularity', GRANULARITY),
    standard: pick('standard', STANDARDS),
    attribution: pick('attribution', { straight: 1, graded: 1 }),
    forfeiture: pick('forfeiture', { actual: 1, estimate: 1 }),
    ...rates,
  });
  return { settings, problems };
}

/** Saves a new list of reports, taking it back when the save is turned down. */
async function store(/** @type {PageContext} */ ctx, /** @type {(all: Report[]) => Report[]} */ next) {
  return commit(ctx, (data) => {
    const was = data.expenseReports;
    data.expenseReports = next(was || []);
    return (current) => {
      current.expenseReports = was;
    };
  });
}

/** Saves one changed report, then says so or shows why not. */
async function keep(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission, /** @type {string} */ key,
  /** @type {Report} */ report, /** @type {string} */ done) {
  const problems = await store(ctx, (all) => all.map((r) => (r.id === report.id ? report : r)));
  if (problems.length) return refuse(ctx, submission, key, problems);
  forgetDraft(key);
  ctx.render();
  ctx.toast(savedWords(ctx, done));
  return false;
}

/** Creates a report from the form. */
export async function saveNewReport(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const { settings, problems } = settingsFrom(formValues(submission.form), undefined);
  if (problems.length) return refuse(ctx, submission, 'ex-new', problems);
  const report = { ...settings, id: uid('exp'), created: new Date().toISOString(), by: ctx.user.email };
  const refused = await store(ctx, (all) => [...all, report]);
  if (refused.length) return refuse(ctx, submission, 'ex-new', refused);
  forgetDraft('ex-new');
  ctx.go('expense/' + report.id);
  // it returns false like every form here, so the shared confirmation does not speak for it
  ctx.toast(savedWords(ctx, 'Report created.'));
  return false;
}

/** Saves the settings of a report. */
export function saveSettings(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const report = reportOf(ctx, submission.form.dataset.id);
  if (!report) return false;
  const { settings, problems } = settingsFrom(formValues(submission.form), report);
  const key = draftKey('ex-settings', report.id);
  if (problems.length) return refuse(ctx, submission, key, problems);
  return keep(ctx, submission, key, { ...report, ...settings }, 'Settings saved.');
}

/** The assumption fields that are numbers: label, lowest, highest, and whether it may be left empty. */
const FIELDS = /** @type {const} */ ([
  ['price', 'Value per share', 0, 1e9, true], ['volatility', 'Volatility', 0, 500, false],
  ['riskFree', 'Risk-free rate', -10, 100, false], ['dividendYield', 'Dividend yield', 0, 100, false],
  ['term', 'Expected term', 0, 100, false], ['fairValue', 'Entered fair value', 0, 1e9, true],
  ['marketValue', 'Market condition value', 0, 1e9, true],
]);

/** Every award's assumptions as typed. All are stored, so a later change of a default rate leaves them alone. */
export function saveAssumptions(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const report = reportOf(ctx, submission.form.dataset.id);
  if (!report) return false;
  const values = formValues(submission.form);
  const problems = /** @type {string[]} */ ([]);
  const [reviewed, include] = [new Set(list(values, 'reviewed')), new Set(list(values, 'include'))];
  const assumptions = { ...report.assumptions };
  for (const { award } of measuredAwards(ctx.data, report).items) {
    const id = award.id;
    if (values['method:' + id] === undefined) continue;
    const method = text(values, 'method:' + id);
    const made = /** @type {Record<string, any>} */ ({
      method: Object.hasOwn(VALUE_METHODS, method) ? method : 'black_scholes',
      source: text(values, 'source:' + id).slice(0, 300), reviewed: reviewed.has(id),
      ...(include.has(id) ? { include: true } : {}),
    });
    for (const [field, label, low, high, optional] of FIELDS) {
      const typed = text(values, `${field}:${id}`);
      made[field] = optional && typed === '' ? null
        : numberIn(typed, `${award.label}: ${label}`, low, high, problems);
    }
    assumptions[id] = /** @type {any} */ (made);
  }
  const key = draftKey('ex-assumptions', report.id);
  if (problems.length) return refuse(ctx, submission, key, problems);
  return keep(ctx, submission, key, { ...report, assumptions }, 'Assumptions stored with the report.');
}

/** Records how probable a performance condition was judged on a date. */
export function saveAssessment(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const report = reportOf(ctx, submission.form.dataset.id);
  if (!report) return false;
  const values = formValues(submission.form);
  const problems = /** @type {string[]} */ ([]);
  const [key, date] = [text(values, 'condition'), text(values, 'date')];
  if (!key) problems.push('Choose a condition.');
  if (!DAY.test(date)) problems.push('Give the date of the assessment.');
  const pct = numberIn(text(values, 'pct'), 'Expected payout %', 0, 100, problems);
  const form = draftKey('ex-probability', report.id);
  if (problems.length) return refuse(ctx, submission, form, problems);
  const others = (report.probability?.[key] || []).filter((a) => a.date !== date);
  const probability = {
    ...report.probability,
    [key]: [...others, { date, probable: list(values, 'probable').length > 0, pct }]
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
  return keep(ctx, submission, form, { ...report, probability }, 'Assessment recorded.');
}

/** Records whether units given up were cancelled or forfeited. */
export function saveTreatments(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const report = reportOf(ctx, submission.form.dataset.id);
  if (!report) return false;
  const values = formValues(submission.form);
  const treatments = Object.fromEntries(Object.keys(values).filter((k) => k.startsWith('treat:')).map((k) => (
    [k.slice(6), text(values, k) === 'forfeiture' ? 'forfeiture' : 'cancellation']
  )));
  const key = draftKey('ex-treatment', report.id);
  return keep(ctx, submission, key, /** @type {Report} */ ({ ...report, treatments }), 'Saved.');
}

/** Locks the periods up to the chosen end, after asking. */
export async function submitLock(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const report = reportOf(ctx, submission.form.dataset.id);
  if (!report) return false;
  const through = text(formValues(submission.form), 'through');
  const made = lockThrough(ctx.data, report, through, { by: ctx.user.email, on: ctx.today() });
  const key = draftKey('ex-lock', report.id);
  if ('problem' in made) return refuse(ctx, submission, key, [made.problem]);
  const unreviewed = buildReport(ctx.data, report).items
    .filter((m) => !m.missing && !m.assumption.reviewed).length;
  const warning = unreviewed ? ` ${unreviewed} awards have assumptions nobody has marked as reviewed.` : '';
  if (!await ctx.sure(`Lock every period up to ${through}? A lock cannot be undone.${warning}`)) return false;
  return keep(ctx, submission, key, made.report, `Locked through ${through}.`);
}

/** Deletes a report that has no locked period. */
export async function onDeleteReport(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const report = reportOf(ctx, button.dataset.id);
  if (!report || report.locks?.length || !await ctx.sure(`Delete the report "${report.name}"?`)) return;
  const problems = await store(ctx, (all) => all.filter((r) => r.id !== report.id));
  ctx.render();
  ctx.toast(problems.length ? problems.join(' ') : savedWords(ctx, 'Report deleted.'));
}
