// @ts-check
// Short labels on ledger entries. A saved entry is never edited, so changing its tags is a correction with a reason.
import { uid } from './model.js';
import { activeCorrections, isVoided } from './corrections.js';
import { previewEntries } from './ledgerCheck.js';
import {
  escapeHtml, forgetDrafts, formValues, input, isBusy, once, problemBox, record, refuse, text,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, any>} Row */

/** An entry with the latest correction of it applied. */
function asItStands(/** @type {Row} */ data, /** @type {string} */ id) {
  const original = data.ledger.find((/** @type {Row} */ e) => e.id === id);
  const next = original && { ...original, ...activeCorrections(data.ledger).get(id)?.entry };
  if (next) delete next.correctedBy;
  return /** @type {Row | undefined} */ (next);
}

const taggable = (/** @type {Row} */ data, /** @type {Row | undefined} */ e) => (
  !!e && !['correction', 'holder_merge'].includes(e.type) && !isVoided(/** @type {any} */ (data), e.id)
);

/**
 * The tags of an entry as they stand, for a list.
 * @param {Row} data
 * @param {Row} entry
 * @returns {string} HTML
 */
export function tagList(data, entry) {
  return /** @type {string[]} */ (asItStands(data, entry.id)?.tags || [])
    .map((t) => ` <span class="tag">${escapeHtml(t)}</span>`).join('');
}

/**
 * The tags of an entry and the form that changes them, for the detail pane.
 * @param {Row} data
 * @param {Row} entry
 * @param {boolean} canEdit
 * @returns {string} HTML
 */
export function tagPanel(data, entry, canEdit) {
  const now = asItStands(data, entry.id);
  if (!canEdit || !taggable(data, now)) {
    const shown = tagList(data, entry);
    return shown ? `<h3>Tags</h3><p>${shown}</p>` : '';
  }
  const key = 'tags:' + entry.id;
  return `<h3>Tags</h3><form class="stack" data-form="entry-tags" data-id="${escapeHtml(entry.id)}">
    ${input(key, 'tags', 'Tags', { value: (now?.tags || []).join(', '), hint: 'separated by commas' })}
    ${input(key, 'why', 'Why change them', { attrs: 'maxlength="500"' })}
    <button class="btn small">Save tags</button></form>${problemBox(key)}`;
}

function saveTags(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const id = submission.form.dataset.id || '';
  const key = 'tags:' + id;
  if (isBusy(key)) return false;
  const values = formValues(submission.form);
  const now = asItStands(ctx.data, id);
  if (!now || !taggable(ctx.data, now)) return refuse(ctx, submission, key, ['That entry can no longer be tagged.']);
  const tags = [...new Set(text(values, 'tags').split(',').map((t) => t.trim()).filter(Boolean))];
  if (tags.join('\n') === (now.tags || []).join('\n')) return refuse(ctx, submission, key, ['Change the tags first.']);
  const reason = text(values, 'why');
  if (!reason) return refuse(ctx, submission, key, ['Say why the tags are changing.']);
  const correction = {
    id: uid('tx'), recorded: new Date().toISOString(), by: ctx.user.email, type: 'correction', date: ctx.today(),
    targetId: id, action: 'replace', entry: { ...now, tags }, reason,
  };
  const problems = previewEntries(ctx.data, /** @type {any} */ ([correction]));
  if (problems.length) return refuse(ctx, submission, key, problems);
  void once(key, () => record(ctx, submission, key, [correction], 'Tags saved.'));
  return false;
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function tagFeature(ctx) {
  return {
    forms: {
      'entry-tags': (submission) => saveTags(ctx, submission),
    },
    reset: forgetDrafts,
  };
}
