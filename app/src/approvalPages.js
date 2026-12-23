// @ts-check
// Sending a draft set to the board, and the approval shown on a grant. The draft set and grant pages call the two card
// functions; the actions are registered here.
import { uid } from './model.js';
import { previewEntries } from './ledgerCheck.js';
import { consentSetup, setResolution } from './governancePages.js';
import {
  approvalOf, consentOfSet, consentStanding, passedConsents, setFingerprint, unapprovedOfSet,
} from './approvals.js';
import { forgetDraft, input, once, problemBox, record, refuse, select, text, formValues } from './formKit.js';
import { sayWhenSaved } from './saveOutcome.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, any>} Row */

const STANDING = /** @type {Record<string, string>} */ ({
  missing: 'The consent is no longer on file.', draft: 'The consent has not been sent for approval.',
  circulating: 'Waiting for the directors.', passed: 'The board approved it.', failed: 'The consent did not pass.',
  withdrawn: 'The consent was withdrawn.',
});

const button = (/** @type {PageContext} */ ctx, /** @type {string} */ act, /** @type {string} */ id,
  /** @type {string} */ words, kind = '') => (
  `<button type="button" class="btn${kind}" data-act="${act}" data-id="${ctx.esc(id)}">${words}</button>`
);

/** The buttons that fit where a set and its consent stand. */
function boardButtons(/** @type {PageContext} */ ctx, /** @type {Row} */ set,
  /** @type {{ standing: string, changed: boolean, sent: boolean, unlinked: number }} */ at) {
  const { standing, changed, sent, unlinked } = at;
  const passed = standing === 'passed' && !changed;
  const resend = !sent || changed || ['failed', 'withdrawn'].includes(standing);
  return [
    resend && (set.status !== 'issued' || unlinked) ? button(ctx, 'board-send', set.id, 'Send to the board') : '',
    set.status === 'awaiting' && passed ? button(ctx, 'board-approved', set.id, 'Mark set approved', ' primary') : '',
    set.status === 'awaiting' ? button(ctx, 'board-reopen', set.id, 'Reopen for changes') : '',
    unlinked && passed
      ? button(ctx, 'board-link', set.id, `Link ${unlinked} grant${unlinked === 1 ? '' : 's'}`) : '',
  ].join('');
}

/**
 * The board's part of a draft set: send it, see how it stands, and link grants already issued.
 * @param {PageContext} ctx
 * @param {Row} set
 * @returns {string} HTML
 */
export function draftBoardCard(ctx, set) {
  if (!set.rows.length) return '';
  const consent = consentOfSet(ctx.data, set);
  const standing = set.consentId ? consentStanding(ctx.data, consent, ctx.today()) : '';
  const changed = !!consent && consent.setFingerprint !== setFingerprint(set);
  const unlinked = set.status === 'issued' && set.kind === 'options'
    ? unapprovedOfSet(ctx.data, set, ctx.today()) : [];
  const link = consent ? ` <a href="#/consent/${ctx.esc(consent.id)}">Open the consent</a>` : '';
  const none = '<p class="muted">Board approval: not recorded.</p>';
  const status = standing ? `<p>${STANDING[standing]}${link}</p>` : none;
  const warning = changed ? '<p class="note">The set changed after it was sent. Send it to the board again.</p>' : '';
  const buttons = boardButtons(ctx, set, { standing, changed, sent: !!consent, unlinked: unlinked.length });
  const shares = set.kind === 'shares'
    ? '<p class="muted">For shares, the approval is kept on this set, not on each certificate.</p>' : '';
  return `<section class="card"><h2>Board approval</h2>${status}${warning}${shares}<div class="row">${buttons}</div>
    </section>`;
}

const approvalWords = (/** @type {PageContext} */ ctx, /** @type {Row} */ approval) => {
  const consent = (ctx.data.consents || []).find((c) => c.id === approval.consentId);
  const from = approval.consentId
    ? consent ? `<a href="#/consent/${ctx.esc(consent.id)}">${ctx.esc(consent.title)}</a>`
      + (consent.withdrawn ? ' (withdrawn)' : '') : 'A consent no longer on file'
    : ctx.esc(approval.ref || 'Recorded without a reference');
  return `${from}${approval.approvedOn ? `, approved ${ctx.esc(approval.approvedOn)}` : ''}`;
};

/**
 * The approval of one grant, with a form to record it when there is none.
 * @param {PageContext} ctx
 * @param {Row} g
 * @returns {string} HTML
 */
export function grantApprovalCard(ctx, g) {
  if (g.approval) return `<h2>Board approval</h2><p>${approvalWords(ctx, g.approval)}</p>`;
  const key = 'approval:' + g.id;
  const consents = /** @type {[string, string][]} */ ([
    ['', 'None'], ...passedConsents(ctx.data, ctx.today()).map((c) => [c.id, c.title]),
  ]);
  return `<h2>Board approval</h2><p class="muted">Not recorded.</p>
    <form class="stack" data-form="grant-approval" data-id="${ctx.esc(g.id)}">
    ${select(key, 'consentId', 'Passed board consent', consents)}
    ${input(key, 'approvedOn', 'or the date it was approved', { type: 'date' })}
    ${input(key, 'ref', 'and where it is recorded', { attrs: 'maxlength="200"' })}
    <button class="btn">Record approval</button></form>${problemBox(key)}`;
}

const setOf = (/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) => (
  /** @type {Row | undefined} */ (ctx.drafts().find((s) => s.id === control.dataset.id))
);

const touch = (/** @type {PageContext} */ ctx, /** @type {Row} */ set) => {
  set.updated = new Date().toISOString();
  ctx.save();
  ctx.render();
};

function onSendToBoard(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const set = setOf(ctx, control);
  if (!set?.rows.length) return;
  const participants = consentSetup(ctx, 'board').participants;
  if (!participants.length) {
    ctx.alert('Choose the directors under "Manage board consents" on the Consents page first.');
    return;
  }
  const consent = {
    id: uid('cons'), body: /** @type {const} */ ('board'), title: set.name,
    resolutions: [setResolution(ctx, /** @type {any} */ (set))], threshold: '', participants: [...participants],
    responses: {}, created: new Date().toISOString(), circulated: ctx.today(), draftSetId: set.id,
    setFingerprint: setFingerprint(set),
  };
  (ctx.data.consents || (ctx.data.consents = [])).push(consent);
  set.consentId = consent.id;
  if (set.status !== 'issued') set.status = 'awaiting';
  touch(ctx, set);
  void sayWhenSaved(ctx, 'Sent to the board. Record each answer on the consent.');
}

function onBoardApproved(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const set = setOf(ctx, control);
  if (!set || set.status !== 'awaiting') return;
  const consent = consentOfSet(ctx.data, set);
  if (consentStanding(ctx.data, consent, ctx.today()) !== 'passed'
    || consent?.setFingerprint !== setFingerprint(set)) return;
  set.status = 'approved';
  touch(ctx, set);
}

function onBoardReopen(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const set = setOf(ctx, control);
  if (!set || set.status !== 'awaiting') return;
  set.status = 'draft';
  touch(ctx, set);
}

const approvalEntry = (/** @type {PageContext} */ ctx, /** @type {string} */ grantId,
  /** @type {Row} */ approval) => ({
  id: uid('tx'), recorded: new Date().toISOString(), by: ctx.user.email, type: 'approval', date: ctx.today(), grantId,
  ...approval,
});

function onBoardLink(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const set = setOf(ctx, control);
  const consent = set && consentOfSet(ctx.data, set);
  if (!set || !consent || consentStanding(ctx.data, consent, ctx.today()) !== 'passed'
    || consent.setFingerprint !== setFingerprint(set)) return;
  const entries = unapprovedOfSet(ctx.data, set, ctx.today())
    .map((g) => approvalEntry(ctx, g.id, approvalOf(consent)));
  if (!entries.length) return;
  for (const e of entries) ctx.addTx(e);
  ctx.render();
}

function saveApproval(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const grantId = submission.form.dataset.id || '';
  const key = 'approval:' + grantId;
  const values = formValues(submission.form);
  const consent = passedConsents(ctx.data, ctx.today()).find((c) => c.id === text(values, 'consentId'));
  const approvedOn = text(values, 'approvedOn');
  const ref = text(values, 'ref');
  if (!consent && !approvedOn && !ref) {
    return refuse(ctx, submission, key, ['Choose a consent, or give the date or where the approval is recorded.']);
  }
  const approval = consent ? approvalOf(consent) : { ...(approvedOn ? { approvedOn } : {}), ...(ref ? { ref } : {}) };
  const entry = approvalEntry(ctx, grantId, approval);
  const problems = previewEntries(ctx.data, /** @type {any} */ ([entry]));
  if (problems.length) return refuse(ctx, submission, key, problems);
  forgetDraft(key);
  void once(key, () => record(ctx, submission, key, [entry], 'Approval recorded.'));
  return false;
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function approvalFeature(ctx) {
  return {
    actions: {
      'board-send': (control) => onSendToBoard(ctx, control),
      'board-approved': (control) => onBoardApproved(ctx, control),
      'board-reopen': (control) => onBoardReopen(ctx, control),
      'board-link': (control) => onBoardLink(ctx, control),
    },
    forms: {
      'grant-approval': (submission) => saveApproval(ctx, submission),
    },
  };
}
