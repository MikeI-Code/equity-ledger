// @ts-check
// Fixing a saved ledger entry from the screen: remove it (void) or replace some of its values. Both add a correction
// entry with a reason; the original stays in the list and in the entry's history.
import { activeCorrections, effectiveLedger, entryHistory, isVoided, lastUndoable } from './corrections.js';
import { previewEntries } from './ledgerCheck.js';
import { unmerge } from './mergeUndo.js';
import { conversionPartners } from './safePairs.js';
import { departurePartners } from './departure.js';
import { uid, todayLocal, awardTypeOf, deriveState } from './model.js';
import { paymentMismatches } from './awardViews.js';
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
  ['fmv', 'Value per share', 'number'], ['units', 'Units', 'number'], ['pricePerUnit', 'Price per unit', 'number'],
  ['pct', 'Percentage earned', 'number'], ['expiresOn', 'Offer closes / expires', 'date'],
  ['exercisableUntil', 'Last day to exercise', 'date'], ['note', 'Note', 'text'],
];
/** An SAR exercise is paid from the value per share, which older entries did not store. */
const needsValue = (/** @type {Entry} */ entry, /** @type {Data | undefined} */ data) => {
  if (entry.type !== 'exercise') return false;
  const grant = /** @type {Entry[]} */ (data?.ledger || []).find((e) => e.id === entry.grantId);
  return !!grant && awardTypeOf(/** @type {any} */ (grant)) === 'SAR';
};
const editable = (/** @type {Entry} */ entry, /** @type {Data | undefined} */ data = undefined) => (
  FIELDS.filter(([key]) => key === 'date' || key === 'note' || entry[key] !== undefined
    || (key === 'fmv' && needsValue(entry, data)) || (key === 'exercisableUntil' && entry.type === 'terminate'))
);
const fixable = (/** @type {Entry} */ entry) => !['correction', 'holder_merge'].includes(entry.type);

/**
 * The markers of the ledger list: whether an entry has been voided or replaced. The corrections are read once for the
 * whole list, not once for each of its rows.
 * @param {Data} data
 * @returns {(entry: Entry) => string} HTML for one entry
 */
export function correctionMarks(data) {
  const inForce = activeCorrections(data.ledger);
  return (entry) => {
    const change = inForce.get(entry.id);
    if (!change) return '';
    return change.action === 'void' ? ' <span class="tag bad">Voided</span>'
      : ' <span class="tag info">Corrected</span>';
  };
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
      .map(([k, label]) => `${label.toLowerCase()} ${esc(c.entry[k])}`)
      .concat(c.entry?.tags ? [`tags ${esc(c.entry.tags.join(', ') || 'none')}`] : []).join(', ') : '';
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

/** The entries removed with this one: the rest of its SAFE conversion or of its departure. */
const removedWith = (/** @type {Data} */ data, /** @type {string} */ id) => {
  const departed = departurePartners(/** @type {any} */ (data), id);
  return departed.length > 1 ? departed : conversionPartners(data, id);
};

/** What the person is told before an entry is removed. */
/** @type {(data: Data, entry: Entry, together: string[]) => string} */
function removalText(data, entry, together) {
  const text = ['The entry stays in the history, marked as voided, and no longer counts.'];
  if (together.length > 1) {
    text.push(entry.departureId ? 'Everything recorded when this person left is removed together.'
      : 'The SAFE conversion and the shares it issued are removed together.');
  }
  if (entry.type === 'holder_merge' && !entry.removed) {
    text.push('Only the name of the merged record comes back: enter its email, address and other details again. Draft '
      + 'rows and promises stay with the record that was kept.');
  }
  return text.join(' ');
}

/**
 * What removing an entry would do to the company as it reads now, or null when there is nothing left to remove.
 * @param {Context} ctx
 * @param {string} id
 * @param {string} reason
 */
function removalPlan(ctx, id, reason) {
  const data = ctx.data();
  const target = data && /** @type {Entry[]} */ (data.ledger).find((e) => e.id === id);
  if (!target || isVoided(data, id)) return null;
  const entries = removedWith(data, id).map((x) => correction(ctx.user(), x, 'void', reason));
  const restored = target.type === 'holder_merge' ? unmerge(data, target) : data;
  const problems = previewEntries(restored, entries);
  return { data, entries, restored, problems, warnings: problems.length ? '' : paymentWarnings(data, entries) };
}

/** @type {(ctx: Context, id: string, title: string) => Promise<void>} */
async function voidEntry(ctx, id, title) {
  const asked = /** @type {Entry[]} */ (ctx.data().ledger).find((e) => e.id === id);
  if (!asked) return;
  const reason = await promptDialog(title, {
    text: removalText(ctx.data(), asked, removedWith(ctx.data(), id)),
    label: 'Reason', required: true,
    requiredMessage: 'Say why this entry is wrong.', confirmLabel: 'Remove entry',
  });
  if (reason === null) return;
  let accepted = '';
  // Worked out afresh after every question: the app may have read the company again while it was open.
  for (;;) {
    const plan = removalPlan(ctx, id, reason);
    if (!plan) return;
    if (plan.problems.length) {
      await confirmDialog('Other entries depend on this one', {
        text: plan.problems.map((p) => p.message).join(' ') + ' Correct or remove those first.', confirmLabel: 'OK',
      });
      return;
    }
    if (!plan.warnings || plan.warnings === accepted) {
      Object.assign(plan.data, plan.restored);
      plan.data.ledger.push(...plan.entries);
      ctx.save();
      ctx.render();
      return;
    }
    if (!await paymentAccepted(plan.warnings)) return;
    accepted = plan.warnings;
  }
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

/**
 * The form that replaces values of an entry.
 * @param {Entry} entry as it stands
 * @param {Data} [data]
 * @returns {string} HTML
 */
export function replaceForm(entry, data) {
  const inputs = editable(entry, data).map(([key, label, type]) => {
    // a plan reserve change is negative when shares leave the plan
    const floor = entry.type === 'pool' && key === 'shares' ? '' : ' min="0"';
    const step = type === 'number' ? ' step="any"' + floor : '';
    const value = esc(entry[key] ?? '');
    return `<label class="asof">${label} <input name="${key}" type="${type}"${step} value="${value}"></label>`;
  });
  return `<form data-corr-form data-id="${esc(entry.id)}">${inputs.join('')}
    <label class="asof">Reason <input name="reason" required maxlength="500"></label>
    <p><button type="submit" class="btn primary">Save correction</button></p></form>`;
}

/**
 * The entry with the values typed into the form, or null when nothing changed.
 * @param {Entry} current
 * @param {Pick<FormData, 'get'>} values
 * @param {Data} [data]
 * @returns {Entry | null}
 */
export function changedEntry(current, values, data) {
  const next = { ...current };
  let changed = false;
  for (const [key, , type] of editable(current, data)) {
    const typed = String(values.get(key) ?? '').trim();
    if (typed === String(current[key] ?? '')) continue;
    changed = true;
    // a blank value per share would be read as zero; without the field the value on record is used
    if (['fmv', 'exercisableUntil', 'expiresOn'].includes(key) && typed === '') delete next[key];
    else next[key] = type === 'number' && typed !== '' ? Number(typed) : typed;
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

// A SAFE conversion and its shares agree on date and number, so a change to one is made to the other as well.
// Where one conversion issued several certificates, a new number of shares cannot be shared out here.
/** @type {(ctx: Context, id: string, next: Entry, reason: string) => Entry[]} */
function partnerCorrections(ctx, id, next, reason) {
  const data = ctx.data();
  const before = /** @type {Entry} */ (asItStands(data, id));
  const others = conversionPartners(data, id).filter((other) => other !== id);
  const moved = {
    ...(next.date === before.date ? {} : { date: next.date }),
    ...(next.shares === before.shares || others.length > 1 ? {} : { shares: next.shares }),
  };
  if (!Object.keys(moved).length) return [];
  return others.map((other) => {
    const entry = { ...asItStands(data, other), ...moved };
    delete entry.correctedBy;
    return correction(ctx.user(), other, 'replace', reason, entry);
  });
}

/**
 * Recorded payments that these entries would leave different from what the exercise now costs, in words.
 * @param {any} data
 * @param {Entry[]} entries
 * @returns {string}
 */
function paymentWarnings(data, entries) {
  const found = (/** @type {any} */ company) => (
    paymentMismatches(effectiveLedger(company), deriveState(company, '9999-12-31'))
  );
  const known = new Set(found(data).map((m) => m.text));
  return found({ ...data, ledger: [...data.ledger, ...entries] }).filter((m) => !known.has(m.text))
    .map((m) => m.text).join(' ');
}

/** Asks before saving a change that leaves a recorded payment behind. */
const paymentAccepted = (/** @type {string} */ warnings) => confirmDialog('A recorded payment will not match', {
  text: warnings, confirmLabel: 'Save anyway',
});

/** @type {(ctx: Context, form: HTMLFormElement) => void} */
function submitReplacement(ctx, form) {
  const data = ctx.data();
  const id = String(form.dataset.id);
  const values = new FormData(form);
  const reason = String(values.get('reason') || '').trim();
  const next = changedEntry(/** @type {Entry} */ (asItStands(data, id)), values, data);
  const error = form.closest('.overlay')?.querySelector('[data-formerr]');
  const say = (/** @type {string} */ message) => {
    if (error) error.textContent = message;
  };
  if (!next) return say('Change at least one value.');
  if (!reason) return say('Say why this entry is being corrected.');
  const entries = [correction(ctx.user(), id, 'replace', reason, next), ...partnerCorrections(ctx, id, next, reason)];
  const problems = previewEntries(data, entries);
  if (problems.length) return say(problems.map((p) => p.message).join(' '));
  // what the typed values were worked out on, and what the person was told
  const basis = (/** @type {Data} */ d) => (
    JSON.stringify([isVoided(d, id), asItStands(d, id), paymentWarnings(d, entries)])
  );
  const before = basis(data);
  const save = () => {
    // read again: it may have been reloaded, and changed, while the question was open
    const now = ctx.data();
    if (basis(now) !== before || previewEntries(now, entries).length) {
      return say('The records changed while you were deciding. Nothing was saved. Close this and try again.');
    }
    now.ledger.push(...entries);
    closeOverlays();
    ctx.save();
    ctx.render();
  };
  const warnings = paymentWarnings(data, entries);
  if (!warnings) return save();
  return void paymentAccepted(warnings).then((ok) => (ok ? save() : undefined));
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
    else openModal({ title: 'Correct this entry', html: replaceForm(asItStands(ctx.data(), id), ctx.data()) });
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
