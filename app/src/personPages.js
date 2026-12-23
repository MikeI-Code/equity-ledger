// @ts-check
// Adding and editing a person or entity, including the department and the company's own extra fields.
import { uid } from './model.js';
import { isExtra } from './fieldRules.js';
import {
  commit, draftOf, escapeHtml, forgetDraft, forgetDrafts, formValues, input, isBusy, once, problemBox, refuse,
  savedWords, select,
  text,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./formKit.js').Values} Values */
/** @typedef {Record<string, any>} Row */

export const RELATIONSHIPS = ['founder', 'employee', 'international employee', 'executive', 'officer', 'ex-employee',
  'advisor', 'investor', 'consultant', 'board member'];

const keyOf = (/** @type {string} */ id) => 'person:' + id;

const extraText = (/** @type {Record<string, string> | undefined} */ extra) => (
  Object.entries(extra || {}).map(([name, value]) => `${name}: ${value}`).join('\n')
);

/**
 * The "add" or "edit details" card of a person.
 * @param {PageContext} ctx
 * @param {Row} [person] the record being edited; none when adding
 * @param {boolean} [open] whether the card starts open
 * @returns {string} HTML
 */
export function personCard(ctx, person, open = false) {
  const s = person || { type: 'individual', relationship: 'employee' };
  const key = keyOf(person?.id || 'new');
  const plain = (/** @type {string} */ name, /** @type {string} */ label, attrs = '') => (
    input(key, name, label, { value: s[name], attrs })
  );
  const types = /** @type {[string, string][]} */ ([['individual', 'Individual'], ['entity', 'Entity']]);
  const roles = /** @type {[string, string][]} */ (RELATIONSHIPS.map((r) => [r, r]));
  const draft = draftOf(key);
  const extra = draft ? text(draft.values, 'extra') : extraText(s.extra);
  const form = `<form class="grid-form" data-form="${person ? 'sh-edit' : 'stakeholder'}"`
    + `${person ? ` data-id="${ctx.esc(person.id)}"` : ''}>
    ${plain('name', 'Name', 'required')}${input(key, 'email', 'Email', { type: 'email', value: s.email })}
    ${select(key, 'type', 'Type', types, { value: s.type })}
    ${select(key, 'relationship', 'Relationship', roles, { value: s.relationship })}
    ${plain('title', 'Job title')}${plain('employeeId', 'Employee ID')}${plain('costCenter', 'Cost center')}
    ${plain('address', 'Mailing address')}${plain('department', 'Department')}
    <label style="grid-column:1/-1">Other details <span class="muted">(one per line, as Name: value)</span>
    <textarea name="extra" rows="3">${escapeHtml(extra)}</textarea></label>
    <button class="btn primary">${person ? 'Save' : 'Add'}</button></form>${problemBox(key)}`;
  const title = person ? 'Edit details' : 'Add a stakeholder';
  return `<details class="card"${open || draft ? ' open' : ''}><summary>${title}</summary>${form}</details>`;
}

/**
 * The extra fields typed one per line.
 * @param {string} typed
 * @returns {{ extra: Record<string, string>, problem: string }}
 */
export function extraFrom(typed) {
  /** @type {[string, string][]} */
  const pairs = [];
  for (const line of typed.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.indexOf(':');
    const name = line.slice(0, at).trim();
    if (at < 0 || !name) return { extra: {}, problem: `"${line}": write it as Name: value.` };
    if (pairs.some(([other]) => other === name)) return { extra: {}, problem: `"${name}" is given twice.` };
    pairs.push([name, line.slice(at + 1).trim()]);
  }
  const extra = Object.fromEntries(pairs);
  return isExtra(extra) ? { extra, problem: '' }
    : { extra: {}, problem: 'Other details: up to 50 names of 60 characters, each value up to 500.' };
}

/** The record with what was typed. Empty department and extra fields are left off, as older records have none. */
function personFrom(/** @type {Row} */ old, /** @type {Values} */ values) {
  const fields = ['name', 'email', 'type', 'relationship', 'title', 'employeeId', 'costCenter', 'address'];
  const person = /** @type {Row} */ ({ ...old, ...Object.fromEntries(fields.map((f) => [f, text(values, f)])) });
  const { extra, problem } = extraFrom(text(values, 'extra'));
  const department = text(values, 'department');
  if (department) person.department = department;
  else delete person.department;
  if (Object.keys(extra).length) person.extra = extra;
  else delete person.extra;
  return { person, problem: person.name ? problem : 'Enter a name.' };
}

/** Puts the record into the open company; returns how to take it out again. */
const put = (/** @type {any} */ data, /** @type {Row} */ person) => {
  const at = data.stakeholders.findIndex((/** @type {Row} */ s) => s.id === person.id);
  const old = data.stakeholders[at];
  if (old) data.stakeholders[at] = person;
  else data.stakeholders.push(person);
  return (/** @type {any} */ current) => {
    const now = current.stakeholders.findIndex((/** @type {Row} */ s) => s.id === person.id);
    if (now >= 0 && old) current.stakeholders[now] = old;
    else if (now >= 0) current.stakeholders.splice(now, 1);
  };
};

function savePerson(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const id = submission.form.dataset.id || '';
  const key = keyOf(id || 'new');
  if (isBusy(key)) return false;
  const old = id ? ctx.data.stakeholders.find((s) => s.id === id) : { id: uid('sh') };
  if (!old) return false;
  const { person, problem } = personFrom(old, formValues(submission.form));
  if (problem) return refuse(ctx, submission, key, [problem]);
  // the change is made before the first wait, so the page drawn next already shows it
  const saving = commit(ctx, (data) => put(data, person));
  forgetDraft(key);
  ctx.render();
  void once(key, async () => {
    const refused = await saving;
    if (refused.length) refuse(ctx, submission, key, refused);
    else ctx.toast(savedWords(ctx, id ? 'Saved.' : 'Stakeholder added.'));
  });
  return false;
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function personFeature(ctx) {
  return {
    forms: {
      stakeholder: (submission) => savePerson(ctx, submission),
      'sh-edit': (submission) => savePerson(ctx, submission),
    },
    reset: forgetDrafts,
  };
}
