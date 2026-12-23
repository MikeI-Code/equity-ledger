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
function corrected(/** @type {Row | undefined} */ original, /** @type {Map<string, Row>} */ inForce) {
  const next = original && { ...original, ...inForce.get(original.id)?.entry };
  if (next) delete next.correctedBy;
  return /** @type {Row | undefined} */ (next);
}

const asItStands = (/** @type {Row} */ data, /** @type {string} */ id) => (
  corrected(data.ledger.find((/** @type {Row} */ e) => e.id === id), activeCorrections(data.ledger))
);

const taggable = (/** @type {Row} */ data, /** @type {Row | undefined} */ e) => (
  !!e && !['correction', 'holder_merge'].includes(e.type) && !isVoided(/** @type {any} */ (data), e.id)
);

const chips = (/** @type {Row | undefined} */ entry) => /** @type {string[]} */ (entry?.tags || [])
  .map((t) => ` <span class="tag">${escapeHtml(t)}</span>`).join('');

/**
 * The tags of each entry as they stand, for a list. The ledger is read once for the whole list.
 * @param {Row} data
 * @returns {(entry: Row) => string} HTML for one entry
 */
export function tagLists(data) {
  const inForce = activeCorrections(data.ledger);
  const byId = new Map();
  for (const e of data.ledger) if (!byId.has(e.id)) byId.set(e.id, e);
  return (entry) => chips(corrected(byId.get(entry.id), inForce));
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
    const shown = chips(now);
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
