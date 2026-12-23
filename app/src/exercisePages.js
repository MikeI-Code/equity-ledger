// @ts-check
// Exercises and cash-outs: what holders asked for, approval, payment, recording the shares or the payout, and the
// company's settings for all of it. The app records payments; it never moves money.
import { portalCall, publishSnapshots } from './portalAdmin.js';
import { recordRequest, requestStep } from './exerciseFlow.js';
import { CASH_OUT_TYPES, election83bDue, exerciseSettings } from './exerciseTerms.js';
import { multiplyMoney } from './money.js';
import { promptDialog } from './ui.js';
import {
  checkbox, commit, draftOf, forgetDraft, forgetDrafts, formValues, input, isBusy, list, once, problemBox, refuse,
  savedWords, text,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./formKit.js').Values} Values */
/** @typedef {Record<string, any>} Row */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 'exercises';
const STATUS = /** @type {Record<string, [string, string]>} */ ({
  pending: ['pending', 'Asked'], approved: ['ok', 'Approved, to record'],
  awaiting_payment: ['pending', 'Waiting for payment'], payment_reported: ['info', 'Payment reported'],
  completed: ['ok', 'Completed'], declined: ['declined', 'Declined'], cancelled: ['withdrawn', 'Cancelled'],
  expired: ['expired', 'Expired'],
});
const DONE = ['completed', 'declined', 'cancelled', 'expired'];

/** What the portal server said last, for the company that is open. */
let server = /** @type {{ state: string, requests: Row[], message: string }} */ (
  { state: 'none', requests: [], message: '' }
);
/** Goes up when another company is opened, so that a late reply about the last one is dropped. */
let opened = 0;

const forget = () => {
  opened += 1;
  server = { state: 'none', requests: [], message: '' };
  forgetDrafts();
};

async function load(/** @type {PageContext} */ ctx) {
  const asked = opened;
  server = { ...server, state: 'loading' };
  try {
    const out = /** @type {Row} */ (await portalCall('/requests'));
    if (asked !== opened) return undefined;
    server = { state: 'ready', requests: out.requests || [], message: '' };
  } catch (e) {
    if (asked !== opened) return undefined;
    server = { state: 'error', requests: [], message: /** @type {Error} */ (e).message };
  }
  return ctx.route()[0] === PAGE ? ctx.render() : undefined;
}

// ---------- the requests ----------
const isCashOut = (/** @type {Row} */ r) => r.kind === 'cashout';

/** What was asked, in words. */
function asked(/** @type {PageContext} */ ctx, /** @type {Row} */ r) {
  if (isCashOut(r)) return `Cash-out of ${ctx.num(r.shares)} units for ${ctx.money(r.cost, 2)}`;
  const how = r.method === 'net'
    ? `net: ${ctx.num(r.signed.terms.withheldShares)} withheld, ${ctx.num(r.signed.terms.issuedShares)} issued`
    : `${ctx.money(r.cost, 2)} to pay`;
  return `Exercise ${ctx.num(r.shares)} units, ${how}${r.early ? ', before vesting' : ''}`;
}

/** Facts an admin needs before acting, including the tax estimate. */
function details(/** @type {PageContext} */ ctx, /** @type {Row} */ r) {
  const lines = [`Ref ${ctx.esc(r.reference)}`, `signed by ${ctx.esc(r.signed.name)} on ${
    ctx.esc(r.signed.at.slice(0, 10))}`];
  if (r.payBy && r.status === 'awaiting_payment') lines.push(`pay by ${ctx.esc(r.payBy)}`);
  if (r.payment) {
    lines.push(`holder paid ${ctx.esc(r.payment.paidOn)}, their ref ${ctx.esc(r.payment.reference)}${
      r.payment.uploadId ? ', receipt under <a href="#/documents">Documents</a>' : ''}`);
  }
  if (r.early) {
    lines.push(r.electionDue ? `83(b) due ${ctx.esc(r.electionDue)}`
      : 'the holder has 30 days from the exercise date to file an 83(b) election');
  }
  if (r.note) lines.push(`“${ctx.esc(r.note)}”`);
  if (r.decisionNote) lines.push(ctx.esc(r.decisionNote));
  const tax = r.estimate;
  if (tax?.kind === 'nso' && tax.gain !== null) {
    lines.push(`estimate: NSO gain ${ctx.money(tax.gain, 2)}${
      tax.withholding === null ? '' : `, withholding ${ctx.money(tax.withholding, 2)}`}`);
  }
  return lines.join(' · ');
}

const button = (/** @type {PageContext} */ ctx, /** @type {string} */ act, /** @type {Row} */ r,
  /** @type {string} */ label, look = '') => (
  `<button type="button" class="btn small ${look}" data-act="${act}" data-id="${ctx.esc(r.id)}">${label}</button>`
);

function approveForm(/** @type {PageContext} */ ctx, /** @type {Row} */ r) {
  const key = 'exercise-approve:' + r.id;
  const date = !isCashOut(r) && r.cost > 0 ? input(key, 'payBy', 'Last day to pay', {
    type: 'date', hint: `blank is ${exerciseSettings(ctx.data).payDays} days`,
  }) : '';
  return `<form class="row" data-form="exercise-approve" data-id="${ctx.esc(r.id)}">${date}
    <button class="btn small primary">Approve</button>
    ${button(ctx, 'exercise-decline', r, 'Decline', 'danger')}</form>${problemBox(key)}`;
}

/** The words of the step that records the entry, for each kind of request. */
function recordWords(/** @type {Row} */ r) {
  if (isCashOut(r)) return { date: 'Paid on', button: 'Record payout', reference: 'Payment reference' };
  if (r.cost > 0) return { date: 'Payment received on', button: 'Confirm payment and issue shares', reference: '' };
  return { date: 'Exercise date', button: 'Issue shares', reference: '' };
}

function recordForm(/** @type {PageContext} */ ctx, /** @type {Row} */ r) {
  const key = 'exercise-record:' + r.id;
  const words = recordWords(r);
  const fixed = r.confirmed;
  const fields = fixed ? `<p class="note">Confirmed for ${ctx.esc(fixed.receivedOn)}, not yet on the ledger.</p>`
    : `${input(key, 'receivedOn', words.date, { type: 'date', value: r.payment?.paidOn || ctx.today() })}
      ${words.reference ? input(key, 'reference', words.reference) : ''}`;
  const newDay = !fixed && r.status === 'payment_reported' ? input(key, 'payBy',
    'New last day to pay, if it did not arrive', { type: 'date' }) : '';
  const due = fixed && r.early && election83bDue(fixed.receivedOn) < ctx.today()
    ? '<p class="note">The 30-day 83(b) deadline for this date has passed. Tell the holder.</p>' : '';
  const undo = fixed ? button(ctx, 'exercise-reopen', r, 'Undo confirmation')
    : r.status === 'payment_reported' ? button(ctx, 'exercise-reopen', r, 'Payment not received') : '';
  return `<form class="row" data-form="exercise-record" data-id="${ctx.esc(r.id)}">${fields}
    <button class="btn small primary">${words.button}</button> ${newDay}${undo}
    ${fixed ? '' : button(ctx, 'exercise-cancel', r, 'Cancel request', 'danger')}</form>${due}${problemBox(key)}`;
}

function actions(/** @type {PageContext} */ ctx, /** @type {Row} */ r) {
  if (r.status === 'pending') return approveForm(ctx, r);
  return DONE.includes(r.status) ? '' : recordForm(ctx, r);
}

function requestRow(/** @type {PageContext} */ ctx, /** @type {Row} */ r) {
  const [tag, words] = STATUS[r.status] || ['', r.status];
  return `<tr><td>${ctx.esc(r.holderName)}<div class="muted">${ctx.esc(r.grantLabel)}</div></td>
    <td>${asked(ctx, r)}<div class="muted">${details(ctx, r)}</div></td>
    <td><span class="tag ${tag}">${words}</span></td><td>${actions(ctx, r)}</td></tr>`;
}

function requestsCard(/** @type {PageContext} */ ctx, /** @type {string} */ title, /** @type {Row[]} */ rows,
  /** @type {string} */ none) {
  const body = rows.length ? `<table><thead><tr><th>Holder</th><th>Request</th><th>Status</th>
    <th><span class="sr">Actions</span></th></tr></thead><tbody>${rows.map((r) => requestRow(ctx, r)).join('')}
    </tbody></table>` : `<p class="muted">${none}</p>`;
  return `<section class="card scroll"><h2>${title}</h2>${body}</section>`;
}

// ---------- settings ----------
const percent = (/** @type {number} */ rate) => Math.round(rate * 1e6) / 1e4;

function settingsCard(/** @type {PageContext} */ ctx) {
  const s = exerciseSettings(ctx.data);
  const key = 'exercise-settings';
  // what was typed is kept when the form is refused: redrawing the saved bank details would lose a change unnoticed
  const draft = draftOf(key)?.values;
  const instructions = draft ? text(draft, 'instructions') : s.instructions;
  const rates = draft ? text(draft, 'taxRates') : s.taxRates.map((r) => `${r.label}: ${percent(r.rate)}`).join('\n');
  const cash = s.cashOut;
  const types = CASH_OUT_TYPES.map((t) => checkbox(key, 'types', t === 'PHANTOM' ? 'Phantom units' : t,
    { value: t, checked: !!cash?.types.includes(t) })).join('');
  return `<section class="card"><h2>Settings</h2><form class="stack" data-form="${key}">
    <label>How to pay the company (bank instructions)<textarea name="instructions" rows="5" maxlength="2000">${
  ctx.esc(instructions)}</textarea></label>
    <p class="muted">Kept encrypted with the company's records. Shown only to a signed-in holder while a payment is due
    on a request you approved.${s.instructionsUpdatedOn
    ? ` Last changed ${ctx.esc(s.instructionsUpdatedOn)} by ${ctx.esc(s.instructionsUpdatedBy)}.` : ''}</p>
    ${input(key, 'payDays', 'Days to pay after approval', {
    type: 'number', value: s.payDays, attrs: 'min="1" max="365"',
  })}
    ${checkbox(key, 'netAllowed', 'Holders may ask for a net exercise (shares withheld)', { checked: s.netAllowed })}
    ${checkbox(key, 'netToPool', 'Withheld shares return to the plan', { checked: s.netToPool })}
    <label>Withholding rates for the estimate on NSOs, one per line as “name: percent”
    <textarea name="taxRates" rows="3" maxlength="500">${ctx.esc(rates)}</textarea></label>
    <p class="muted">Used only to show an estimate. Ask your accountant which rates apply.</p>
    <fieldset><legend>Cash-out window (leave the price empty for none)</legend>
    ${input(key, 'opensOn', 'Opens on', { type: 'date', value: cash?.opensOn })}
    ${input(key, 'closesOn', 'Closes on', { type: 'date', value: cash?.closesOn })}
    ${input(key, 'pricePerShare', 'Settlement price per share', {
    type: 'number', value: cash?.pricePerShare || '', attrs: 'step="any" min="0"',
  })}
    <p class="muted">Options and warrants pay this price less their exercise price.</p>${types}
    ${checkbox(key, 'inServiceOnly', 'Only people still in service', { checked: !!cash?.inServiceOnly })}
    </fieldset><button class="btn">Save settings</button></form>${problemBox(key)}</section>`;
}

/** "Federal: 22" per line, as fractions. */
function ratesFrom(/** @type {string} */ typed) {
  return typed.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const match = line.match(/^(.+?)\s*:\s*(\d+(?:\.\d+)?)\s*%?$/);
    const rate = match ? Number(match[2]) / 100 : 0;
    if (!match || !(rate > 0 && rate < 1)) throw new Error(`Write “${line}” as “name: percent”, below 100.`);
    return { label: match[1].slice(0, 60), rate };
  });
}

/** The cash-out window as typed, or null when no price is given. */
function windowFrom(/** @type {Values} */ values) {
  const price = text(values, 'pricePerShare');
  if (!price) return null;
  const opensOn = text(values, 'opensOn');
  const closesOn = text(values, 'closesOn');
  const types = list(values, 'types');
  if (!(Number(price) > 0)) throw new Error('The settlement price must be above zero.');
  if (!DAY.test(opensOn) || !DAY.test(closesOn) || closesOn < opensOn) {
    throw new Error('Give the day the window opens and the day it closes.');
  }
  if (!types.length) throw new Error('Choose which awards can be cashed out.');
  return { opensOn, closesOn, pricePerShare: Number(price), types, inServiceOnly: !!text(values, 'inServiceOnly') };
}

/** The settings record to save, keeping who last changed the bank instructions and when. */
export function settingsFrom(/** @type {Values} */ values, /** @type {Row} */ data, /** @type {string} */ by,
  /** @type {string} */ today) {
  const before = exerciseSettings(data);
  const payDays = Number(text(values, 'payDays'));
  if (!Number.isInteger(payDays) || payDays < 1 || payDays > 365) throw new Error('Give 1 to 365 days to pay.');
  const instructions = text(values, 'instructions').slice(0, 2000);
  const changed = instructions !== before.instructions;
  return {
    instructions, instructionsUpdatedOn: changed ? today : before.instructionsUpdatedOn,
    instructionsUpdatedBy: changed ? by : before.instructionsUpdatedBy, payDays,
    netAllowed: !!text(values, 'netAllowed'), netToPool: !!text(values, 'netToPool'),
    taxRates: ratesFrom(text(values, 'taxRates')), cashOut: windowFrom(values),
  };
}

async function saveSettings(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission,
  /** @type {Row} */ next) {
  const problems = await commit(ctx, (data) => {
    const record = /** @type {Row} */ (data);
    const before = record.exerciseSettings;
    record.exerciseSettings = next;
    return (current) => {
      /** @type {Row} */ (current).exerciseSettings = before;
    };
  });
  if (problems.length) return refuse(ctx, submission, 'exercise-settings', problems);
  forgetDraft('exercise-settings');
  ctx.render();
  return ctx.toast(savedWords(ctx, 'Settings saved.'));
}

function submitSettings(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  if (isBusy('exercise-settings')) return false;
  let next;
  try {
    next = settingsFrom(formValues(submission.form), ctx.data, ctx.user.email, ctx.today());
  } catch (e) {
    return refuse(ctx, submission, 'exercise-settings', [/** @type {Error} */ (e).message]);
  }
  void once('exercise-settings', () => saveSettings(ctx, submission, next));
  return false;
}

// ---------- actions ----------
/** Publishes the holder's page after a change, when they are invited. */
async function publish(/** @type {PageContext} */ ctx, /** @type {string} */ holderId) {
  const person = /** @type {Row[]} */ (ctx.data.stakeholders).find((s) => s.id === holderId);
  if (!person?.portalInvited) return;
  try {
    await publishSnapshots(ctx.data, ctx.today(), [holderId]);
  } catch (e) {
    ctx.toast(`Saved, but not published to the portal: ${/** @type {Error} */ (e).message}`, 'error');
  }
}

/** Runs one step, shows why it failed beside the request, and reads the list again. */
async function step(/** @type {PageContext} */ ctx, /** @type {Submission | null} */ submission,
  /** @type {string} */ key, /** @type {() => Promise<string[] | void>} */ run, /** @type {string} */ done) {
  let problems;
  try {
    problems = await run() || [];
  } catch (e) {
    problems = [/** @type {Error} */ (e).message];
  }
  await load(ctx);
  if (problems.length) {
    if (submission) refuse(ctx, submission, key, problems);
    else ctx.alert(problems.join('\n'));
    return false;
  }
  forgetDraft(key);
  ctx.render();
  ctx.toast(done);
  return true;
}

const found = (/** @type {string} */ id) => server.requests.find((r) => r.id === id);

function submitApprove(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const id = submission.form.dataset.id || '';
  const key = 'exercise-approve:' + id;
  const payBy = text(formValues(submission.form), 'payBy');
  void once(key, () => step(ctx, submission, key, async () => {
    await portalCall(`/requests/${encodeURIComponent(id)}/decide`, { decision: 'approved', payBy });
  }, 'Approved.'));
  return false;
}

function submitRecord(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  const id = submission.form.dataset.id || '';
  const key = 'exercise-record:' + id;
  const r = found(id);
  if (!r || isBusy(key)) return false;
  const values = formValues(submission.form);
  const receivedOn = r.confirmed?.receivedOn || text(values, 'receivedOn');
  void once(key, async () => {
    const early = r.early ? ` The holder has until ${election83bDue(receivedOn)} to file an 83(b) election.` : '';
    const question = isCashOut(r)
      ? `Record a payment of ${ctx.money(r.cost, 2)} to ${r.holderName}?`
      : r.cost > 0 ? `Has ${ctx.money(multiplyMoney(r.shares, r.strike), 2)} from ${r.holderName} arrived?`
        : `Issue the shares to ${r.holderName}?`;
    if (!await ctx.sure(question, { text: `This is written to the ledger, dated ${receivedOn}.${early}` })) return;
    const done = isCashOut(r) ? 'Payout recorded.' : 'Shares issued.';
    const ok = await step(ctx, submission, key,
      () => recordRequest(ctx, id, { receivedOn, reference: text(values, 'reference') }), savedWords(ctx, done));
    if (ok) await publish(ctx, r.holderId);
  });
  return false;
}

/** A step that asks for a reason first. */
async function withNote(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control,
  /** @type {string} */ title, /** @type {(id: string, note: string) => Promise<unknown>} */ run,
  /** @type {string} */ done) {
  const id = control.dataset.id || '';
  const note = await promptDialog(title, { label: 'Reason (the holder will see it)', confirmLabel: title });
  if (note === null) return;
  await once('exercise-note:' + id, () => step(ctx, null, 'exercise-note:' + id, async () => {
    await run(id, note);
  }, done));
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function exerciseFeature(ctx) {
  return {
    pages: { [PAGE]: () => exercisesView(ctx) },
    nav: [{ group: 'Governance', page: PAGE, label: 'Exercises & cash-outs', after: 'offers' }],
    actions: {
      'exercises-refresh': () => onRefresh(ctx),
      'exercise-decline': (control) => onDecline(ctx, control),
      'exercise-reopen': (control) => onReopen(ctx, control),
      'exercise-cancel': (control) => onCancel(ctx, control),
    },
    forms: {
      'exercise-approve': (submission) => submitApprove(ctx, submission),
      'exercise-record': (submission) => submitRecord(ctx, submission),
      'exercise-settings': (submission) => submitSettings(ctx, submission),
    },
    reset: forget,
  };
}

function exercisesView(/** @type {PageContext} */ ctx) {
  if (server.state === 'none') void load(ctx);
  const note = server.state === 'error'
    ? `<p class="note">The portal server could not be asked: ${ctx.esc(server.message)}</p>`
    : server.state === 'ready' ? '' : '<p class="muted">Asking the portal server…</p>';
  const checked = server.requests.filter((r) => r.tracked);
  const simple = server.requests.some((r) => !r.tracked && r.status === 'pending')
    ? '<p class="note">Requests made without saved company records are on <a href="#/portal">Holder portal</a>.</p>'
    : '';
  return `<div class="head"><h1>Exercises &amp; cash-outs</h1>
    <button type="button" class="btn small" data-act="exercises-refresh">Refresh</button></div>
    <p class="muted">Holders ask and sign in the portal. You approve, confirm the payment, and the app records the
    shares or the payout. The app records payments only; money moves through your bank.</p>${note}${simple}
    ${requestsCard(ctx, 'Open requests', checked.filter((r) => !DONE.includes(r.status)), 'No requests waiting.')}
    ${requestsCard(ctx, 'Finished', checked.filter((r) => DONE.includes(r.status)).slice(0, 20), 'None yet.')}
    ${settingsCard(ctx)}`;
}

function onRefresh(/** @type {PageContext} */ ctx) {
  return load(ctx);
}
function onDecline(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  return withNote(ctx, control, 'Decline request',
    (id, note) => portalCall(`/requests/${encodeURIComponent(id)}/decide`, { decision: 'declined', note }),
    'Declined.');
}
function onReopen(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const field = /** @type {any} */ (control.closest?.('form'))?.elements?.namedItem('payBy');
  const payBy = field?.value || '';
  return withNote(ctx, control, 'Undo or set back', (id, note) => requestStep(id, 'reopen', { note, payBy }),
    'Done.');
}
function onCancel(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  return withNote(ctx, control, 'Cancel request', (id, note) => requestStep(id, 'cancel', { note }), 'Cancelled.');
}
