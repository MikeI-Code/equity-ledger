// @ts-check
// Fixing a saved ledger entry from the screen: remove it (void) or replace some of its values. Both add a correction
// entry with a reason; the original stays in the list and in the entry's history.
import { activeCorrections, entryHistory, isVoided, lastUndoable } from './corrections.js';
import { previewEntries } from './ledgerCheck.js';
import { uid, todayLocal } from './model.js';
import { openModal, confirmDialog, promptDialog, closeOverlays, toast } from './ui.js';

const CHARS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (/** @type {unknown} */ s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => /** @type {Record<string, string>} */ (CHARS)[c]);

/** @typedef {import('./types.js').RawEntry} Entry */
/** @typedef {import('./types.js').RawData} Data */
/** @typedef {{ data: () => Data, user: () => string, save: () => void, render: () => void }} Context */

// The values a correction can change. Who and what an entry is about cannot: void it and record a new one.
const FIELDS = [
  ['date', 'Date', 'date'], ['shares', 'Shares', 'number'], ['price', 'Price per share', 'number'],
  ['strike', 'Exercise price', 'number'], ['amount', 'Amount', 'number'], ['cap', 'Valuation cap', 'number'],
  ['note', 'Note', 'text'],
];
const editable = (/** @type {Entry} */ entry) => (
  FIELDS.filter(([key]) => key === 'date' || key === 'note' || entry[key] !== undefined)
);
const fixable = (/** @type {Entry} */ entry) => !['correction', 'holder_merge'].includes(entry.type);

/**
 * A marker for the ledger list: whether an entry has been voided or replaced.
 * @param {Data} data
 * @param {Entry} entry
 * @returns {string} HTML
 */
export function correctionTag(data, entry) {
  if (isVoided(data, entry.id)) return ' <span class="tag bad">Voided</span>';
  return activeCorrections(data.ledger).has(entry.id) ? ' <span class="tag info">Corrected</span>' : '';
}

/**
 * The detail text of a correction entry.
 * @param {Data} data
 * @param {Entry} entry a correction
 * @param {(target: any) => string} describe HTML describing the corrected entry
 * @returns {string} HTML
 */
export function correctionDetail(data, entry, describe) {
  const target = /** @type {Entry[]} */ (data.ledger).find((e) => e.id === entry.targetId);
  const verb = entry.action === 'void' ? 'Voided' : 'Replaced';
  const what = target ? `the entry dated ${esc(target.date)}: ${describe(target)}` : 'an earlier entry';
  return `${verb} ${what} <span class="muted">(${esc(entry.reason)})</span>`;
}

/**
 * The history of one entry and the buttons that correct it, for the detail pane.
 * @param {Data} data
 * @param {Entry} entry
 * @param {boolean} canEdit
 * @returns {string} HTML
 */
export function correctionPanel(data, entry, canEdit) {
  const later = entryHistory(data, entry.id).slice(1);
  const rows = later.map((c) => {
    const values = c.action === 'replace' ? editable(c.entry || {}).filter(([k]) => c.entry?.[k] !== undefined)
      .map(([k, label]) => `${label.toLowerCase()} ${esc(c.entry[k])}`).join(', ') : '';
    const who = c.by ? ' by ' + esc(c.by) : '';
    const what = c.action === 'void' ? 'Voided' : 'Replaced';
    return `<li>${what} on ${esc(c.date)}${who}: ${esc(c.reason)}<small class="muted">${values}</small></li>`;
  });
  const history = rows.length ? `<h3>Corrections</h3><ul class="pane-list">${rows.join('')}</ul>` : '';
  if (!canEdit || entry.type === 'correction' || isVoided(data, entry.id)) return history;
  const button = (/** @type {string} */ action, /** @type {string} */ label) => (
    `<button type="button" class="btn small" data-corr="${action}" data-id="${esc(entry.id)}">${label}</button>`
  );
  const replace = fixable(entry) ? button('replace', 'Correct') : '';
  return `${history}<p class="pane-foot">${replace} ${button('void', 'Remove')}</p>`;
}

/** @type {(user: string, targetId: string, action: string, reason: string, entry?: Entry) => Entry} */
const correction = (user, targetId, action, reason, entry) => ({
  id: uid('tx'), recorded: new Date().toISOString(), by: user, type: 'correction', date: todayLocal(), targetId, action,
  ...(entry ? { entry } : {}), reason: reason.trim(),
});

// Voiding a stakeholder merge brings the merged record back, under its old id, so its entries have an owner again.
/** @type {(data: Data, target: Entry) => Entry[]} */
function revived(data, target) {
  const present = data.stakeholders.some((/** @type {Entry} */ s) => s.id === target.fromId);
  if (target.type !== 'holder_merge' || present) return data.stakeholders;
  return [...data.stakeholders, { id: target.fromId, name: target.fromName, type: 'individual', relationship: '' }];
}

/** @type {(ctx: Context, id: string, title: string) => Promise<void>} */
async function voidEntry(ctx, id, title) {
  const entryWith = (/** @type {Data} */ d) => (
    /** @type {Entry[]} */ (d.ledger).find((e) => e.id === id)
  );
  if (!entryWith(ctx.data())) return;
  const reason = await promptDialog(title, {
    text: 'The entry stays in the history, marked as voided, and no longer counts.', label: 'Reason', required: true,
    requiredMessage: 'Say why this entry is wrong.', confirmLabel: 'Remove entry',
  });
  if (reason === null) return;
  // read again: the app may have reloaded its copy while the dialog was open
  const data = ctx.data();
  const target = data && entryWith(data);
  if (!target) return;
  const entry = correction(ctx.user(), id, 'void', reason);
  const stakeholders = revived(data, target);
  const problems = previewEntries({ ...data, stakeholders }, [entry]);
  if (problems.length) {
    await confirmDialog('Other entries depend on this one', {
      text: problems.map((p) => p.message).join(' ') + ' Correct or remove those first.', confirmLabel: 'OK',
    });
    return;
  }
  data.stakeholders = stakeholders;
  data.ledger.push(entry);
  ctx.save();
  ctx.render();
}

/**
 * "Undo last recorded": voids the latest entry that still counts.
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function undoLast(ctx) {
  const last = lastUndoable(ctx.data());
  if (!last) return toast('There is nothing left to undo.', 'error');
  return voidEntry(ctx, last.id, 'Undo the last recorded entry?');
}

/** @type {(entry: Entry) => string} */
function replaceForm(entry) {
  const inputs = editable(entry).map(([key, label, type]) => {
    const step = type === 'number' ? ' step="any" min="0"' : '';
    const value = esc(entry[key] ?? '');
    return `<label class="asof">${label} <input name="${key}" type="${type}"${step} value="${value}"></label>`;
  });
  return `<form data-corr-form data-id="${esc(entry.id)}">${inputs.join('')}
    <label class="asof">Reason <input name="reason" required maxlength="500"></label>
    <p><button type="submit" class="btn primary">Save correction</button></p></form>`;
}

/**
 * The entry with the values typed into the form, or null when nothing changed.
 * @type {(current: Entry, values: FormData) => Entry | null}
 */
function changedEntry(current, values) {
  const next = { ...current };
  let changed = false;
  for (const [key, , type] of editable(current)) {
    const typed = String(values.get(key) ?? '').trim();
    if (typed === String(current[key] ?? '')) continue;
    changed = true;
    next[key] = type === 'number' && typed !== '' ? Number(typed) : typed;
  }
  delete next.correctedBy;
  return changed ? next : null;
}

/** What an entry says today, with earlier corrections applied. */
const asItStands = (/** @type {Data} */ data, /** @type {string} */ id) => {
  const original = /** @type {Entry[]} */ (data.ledger).find((e) => e.id === id);
  const change = activeCorrections(data.ledger).get(id);
  return original && { ...original, ...change?.entry };
};

/** @type {(ctx: Context, form: HTMLFormElement) => void} */
function submitReplacement(ctx, form) {
  const data = ctx.data();
  const id = String(form.dataset.id);
  const values = new FormData(form);
  const reason = String(values.get('reason') || '').trim();
  const next = changedEntry(/** @type {Entry} */ (asItStands(data, id)), values);
  const error = form.closest('.overlay')?.querySelector('[data-formerr]');
  const say = (/** @type {string} */ message) => {
    if (error) error.textContent = message;
  };
  if (!next) return say('Change at least one value.');
  if (!reason) return say('Say why this entry is being corrected.');
  const entry = correction(ctx.user(), id, 'replace', reason, next);
  const problems = previewEntries(data, [entry]);
  if (problems.length) return say(problems.map((p) => p.message).join(' '));
  data.ledger.push(entry);
  closeOverlays();
  ctx.save();
  return ctx.render();
}

/**
 * Wires the Correct and Remove buttons and the correction form.
 * @param {HTMLElement} app
 * @param {Context} ctx
 */
export function installCorrections(app, ctx) {
  app.addEventListener('click', (ev) => {
    const button = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (ev.target).closest('[data-corr]'));
    if (!button) return;
    ev.preventDefault();
    const id = String(button.dataset.id);
    const { corr } = button.dataset;
    if (corr === 'void') voidEntry(ctx, id, 'Remove this entry?');
    else openModal({ title: 'Correct this entry', html: replaceForm(asItStands(ctx.data(), id)) });
  });
  app.addEventListener('submit', (ev) => {
    const form = /** @type {HTMLFormElement | null} */ (
      /** @type {HTMLElement} */ (ev.target).closest('[data-corr-form]')
    );
    if (!form) return;
    ev.preventDefault();
    submitReplacement(ctx, form);
  });
}
