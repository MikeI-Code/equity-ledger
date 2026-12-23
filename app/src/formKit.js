// @ts-check
// Shared pieces of the administrator forms: what was typed is kept while a form is refused or previewed, refusals are
// shown beside the form, and a change the server turns down is taken back out of the open company.

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, string | string[]>} Values */
/** @typedef {{ values: Values, problems: string[], preview: string }} Draft */
/** @typedef {(data: import('./types.js').CompanyData) => void} Undo */

/** Forms whose save has not finished: pressing again must not record a second time. */
const running = new Set();
export const isBusy = (/** @type {string} */ key) => running.has(key);

/**
 * Runs a save unless one for the same form is still going.
 * @param {string} key
 * @param {() => Promise<unknown>} task
 */
export async function once(key, task) {
  if (running.has(key)) return;
  running.add(key);
  try {
    await task();
  } finally {
    running.delete(key);
  }
}

/** @type {Map<string, Draft>} */
const drafts = new Map();

/** The draft of a form, if anything typed in it is being kept. */
export const draftOf = (/** @type {string} */ key) => drafts.get(key);
export const forgetDraft = (/** @type {string} */ key) => drafts.delete(key);
export const forgetDrafts = () => drafts.clear();

/**
 * @param {string} key
 * @param {Values} values
 * @param {{ problems?: string[], preview?: string }} [state]
 */
export function keepDraft(key, values, { problems = [], preview = '' } = {}) {
  drafts.set(key, { values, problems, preview });
}

/**
 * Everything a form holds; a name used by several controls gives a list.
 * @param {HTMLFormElement} form
 * @returns {Values}
 */
export function formValues(form) {
  /** @type {Values} */
  const values = {};
  for (const [name, value] of new FormData(form)) {
    const known = values[name];
    values[name] = known === undefined ? String(value) : [...[known].flat(), String(value)];
  }
  return values;
}

/** One value of a form, trimmed. */
export const text = (/** @type {Values} */ values, /** @type {string} */ name) => (
  String([values[name] ?? ''].flat()[0]).trim()
);
/** All values of a name. */
export const list = (/** @type {Values} */ values, /** @type {string} */ name) => (
  values[name] === undefined ? [] : [values[name]].flat()
);

const CHARS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (/** @type {unknown} */ s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => /** @type {Record<string, string>} */ (CHARS)[c]);

const shown = (/** @type {string} */ key, /** @type {string} */ name, /** @type {unknown} */ initial) => {
  const draft = drafts.get(key);
  return draft ? text(draft.values, name) : String(initial ?? '');
};
const hint = (/** @type {string | undefined} */ words) => (
  words ? ` <span class="muted">(${escapeHtml(words)})</span>` : ''
);

/**
 * A labelled input that shows what was typed last. Labels, hints and option words are plain text and are escaped
 * here, so that a name can be passed as it is. Only `attrs` is HTML.
 * @param {string} key the form
 * @param {string} name
 * @param {string} label text
 * @param {{ type?: string, value?: unknown, attrs?: string, hint?: string }} [options]
 */
export function input(key, name, label, { type = 'text', value = '', attrs = '', hint: words } = {}) {
  return `<label>${escapeHtml(label)}${hint(words)}<input name="${escapeHtml(name)}" type="${type}" `
    + `value="${escapeHtml(shown(key, name, value))}"${attrs ? ' ' + attrs : ''}></label>`;
}

/**
 * @param {string} key
 * @param {string} name
 * @param {string} label text
 * @param {[string, string][]} options value and words
 * @param {{ value?: unknown, attrs?: string, hint?: string }} [settings]
 */
export function select(key, name, label, options, { value = '', attrs = '', hint: words } = {}) {
  const chosen = shown(key, name, value);
  const items = options.map(([v, words2]) => (
    `<option value="${escapeHtml(v)}"${v === chosen ? ' selected' : ''}>${escapeHtml(words2)}</option>`
  )).join('');
  return `<label>${escapeHtml(label)}${hint(words)}<select name="${escapeHtml(name)}"${attrs ? ' ' + attrs : ''}>`
    + `${items}</select></label>`;
}

/**
 * @param {string} key
 * @param {string} name
 * @param {string} label text
 * @param {{ checked?: boolean, value?: string }} [options]
 */
export function checkbox(key, name, label, { checked = false, value = 'on' } = {}) {
  const draft = drafts.get(key);
  const on = draft ? list(draft.values, name).includes(value) : checked;
  return `<label class="check"><input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(value)}"`
    + `${on ? ' checked' : ''}> ${escapeHtml(label)}</label>`;
}

/** Why the form was refused, if it was. */
export function problemBox(/** @type {string} */ key) {
  const problems = drafts.get(key)?.problems || [];
  return `<p class="error" role="alert" data-formerr>${problems.map(escapeHtml).join('<br>')}</p>`;
}

/**
 * Keeps what was typed and says why it was not saved. A form in a dialog is not redrawn: that would close it.
 * @param {PageContext} ctx
 * @param {Submission} submission
 * @param {string} key
 * @param {(string | { message: string })[]} problems
 * @returns {false} nothing was saved
 */
export function refuse(ctx, submission, key, problems) {
  const messages = problems.map((p) => (typeof p === 'string' ? p : p.message));
  // a dialog shows its own error; a draft kept for it would turn up on the page underneath
  if (submission.form.closest?.('.overlay')) {
    submission.error(messages.join(' '));
    return false;
  }
  keepDraft(key, formValues(submission.form), { problems: messages });
  ctx.render();
  return false;
}

/** Save states in which nothing gets written until the person does something about it. */
const STUCK = ['conflict', 'error'];

/**
 * What to say after a change: when the server could not be reached it is still only in this tab.
 * @param {PageContext} ctx
 * @param {string} done what to say when it is saved
 * @returns {string}
 */
export const savedWords = (ctx, done) => (ctx.syncStatus().state === 'offline'
  ? 'Not saved yet. The change is kept in this tab and will be retried.' : done);

/**
 * Makes a change to the open company and saves it. When the save is turned down the change is taken back, so that
 * nothing unsaved stays on screen looking recorded. After a conflict it stays, so that keeping this version saves it;
 * no further change is made until that is settled, or pressing the button again would record it twice.
 * @param {PageContext} ctx
 * @param {(data: import('./types.js').CompanyData) => Undo} change makes the change, returns how to undo it. The
 *   undo is given the company as it is by then: the app may have read its copy again while the server answered.
 * @returns {Promise<string[]>} why it was not saved; empty when it was
 */
export async function commit(ctx, change) {
  const stuck = ctx.syncStatus();
  if (STUCK.includes(stuck.state)) return [`Not saved. ${stuck.message}`];
  const undo = change(ctx.data);
  ctx.save();
  await ctx.flush();
  const status = ctx.syncStatus();
  if (status.state === 'conflict') {
    return [`${status.message} Your entry is not saved yet. If you keep your version it is saved with it, `
      + 'so do not record it again.'];
  }
  if (status.state === 'error') return [`Not saved. ${status.message}`];
  if (status.state !== 'refused' && status.state !== 'readonly') return [];
  undo(ctx.data);
  ctx.save();
  const problems = /** @type {{ message: string }[]} */ (status.problems || []);
  return problems.length ? problems.map((p) => p.message) : [status.message];
}

/**
 * Appends ledger entries and saves them.
 * @param {PageContext} ctx
 * @param {Record<string, unknown>[]} entries
 * @returns {Promise<string[]>} why they were not saved
 */
export const commitEntries = (ctx, entries) => commit(ctx, (before) => {
  before.ledger.push(.../** @type {any[]} */ (entries));
  const ids = new Set(entries.map((e) => e.id));
  return (data) => {
    for (let i = data.ledger.length - 1; i >= 0; i -= 1) {
      if (ids.has(data.ledger[i].id)) data.ledger.splice(i, 1);
    }
  };
});

/**
 * Commits, then either forgets the draft and says what happened, or shows the refusal.
 * @param {PageContext} ctx
 * @param {Submission} submission
 * @param {string} key
 * @param {Record<string, unknown>[]} entries
 * @param {string} done what to say when it is saved
 */
export async function record(ctx, submission, key, entries, done) {
  const problems = await commitEntries(ctx, entries);
  if (problems.length) {
    refuse(ctx, submission, key, problems);
    return false;
  }
  forgetDraft(key);
  ctx.render();
  ctx.toast(savedWords(ctx, done));
  return true;
}

/** What a preview was made for: it is out of date once the form or the ledger changes. */
const previewKey = (/** @type {PageContext} */ ctx, /** @type {Values} */ values) => (
  JSON.stringify([values, ctx.data.ledger.length])
);

/**
 * The typed values, when the preview on screen is still the one for them.
 * @param {PageContext} ctx
 * @param {string} key
 * @returns {Values | null}
 */
export function previewedValues(ctx, key) {
  const draft = drafts.get(key);
  return draft?.preview && draft.preview === previewKey(ctx, draft.values) ? draft.values : null;
}

/**
 * The first press shows what would happen; a second press with nothing changed asks and records it.
 * @param {PageContext} ctx
 * @param {Submission} submission
 * @param {string} key
 * @param {{ build: (values: Values) => { entries: Record<string, unknown>[], problems: (string |
 *   { message: string })[] }, question: (values: Values) => string, done: string }} action
 * @returns {false}
 */
export function previewThenRecord(ctx, submission, key, { build, question, done }) {
  if (isBusy(key)) return false;
  const values = formValues(submission.form);
  const first = build(values);
  if (first.problems.length) return refuse(ctx, submission, key, first.problems);
  if (drafts.get(key)?.preview !== previewKey(ctx, values)) {
    keepDraft(key, values, { preview: previewKey(ctx, values) });
    ctx.render();
    return false;
  }
  void once(key, async () => {
    if (!await ctx.sure(question(values))) return;
    // built again: the company may have been reloaded while the question was open
    const { entries, problems } = build(values);
    if (problems.length) refuse(ctx, submission, key, problems);
    else await record(ctx, submission, key, entries, done);
  });
  return false;
}
