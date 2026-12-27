// @ts-check
// Offers and approvals: who has not accepted, offering an award, reminders, later dates, and writing the answers given
// in the portal into the ledger.
import { vestingSchedule, deriveState } from './model.js';
import { grantNoticeDoc } from './docs.js';
import { sendForSignature } from './signing.js';
import { makeDocument, templateForPurpose, templatesInUse } from './wordDocs.js';
import { wordStore } from './wordStore.js';
import { portalCall } from './portalAdmin.js';
import { NOTICE_TYPES } from './offerTerms.js';
import {
  answerEntry, extensionProblem, isRecorded, isWaiting, offerEntry, offerOverview, problemsWith,
} from './offerRows.js';
import {
  commitEntries, forgetDraft, formValues, input, isBusy, list, once, problemBox, refuse, savedWords, select, text,
} from './formKit.js';
import { isInvited } from './portalHolderIds.js';
import { signedOfferHtml } from './offerPortalView.js';
import { publishHolders } from './publishHolders.js';
import { confirmSaved } from './saveOutcome.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, any>} Row */

const STATUS = /** @type {Record<string, [string, string]>} */ ({
  offered: ['pending', 'Awaiting acceptance'], accepted: ['ok', 'Accepted'], declined: ['declined', 'Declined'],
  expired: ['expired', 'Expired'],
});

/**
 * @typedef {object} Heard
 * @property {'none' | 'loading' | 'ready' | 'error'} state
 * @property {boolean} signing
 * @property {Row[]} answers
 * @property {Row[]} [accepted] acceptances with the terms as stored
 * @property {string} message
 */

/** What the portal server said last, for the company that is open. */
let server = /** @type {Heard} */ ({ state: 'none', signing: false, answers: [], message: '' });

/** Goes up when another company is opened, so that a late reply about the last one is dropped. */
let opened = 0;

const forget = () => {
  opened += 1;
  server = { state: 'none', signing: false, answers: [], message: '' };
};

async function load(/** @type {PageContext} */ ctx) {
  const asked = opened;
  server = { ...server, state: 'loading' };
  try {
    const out = /** @type {Row} */ (await portalCall('/admin/offers'));
    if (asked !== opened) return undefined;
    server = {
      state: 'ready', signing: !!out.signing, answers: out.answers || [], accepted: out.accepted || [], message: '',
    };
  } catch (e) {
    if (asked !== opened) return undefined;
    server = { state: 'error', signing: false, answers: [], message: /** @type {Error} */ (e).message };
  }
  return ctx.route()[0] === 'offers' ? ctx.render() : undefined;
}

const serverNote = (/** @type {PageContext} */ ctx) => {
  if (server.state === 'error') {
    return `<p class="note">The portal server could not be asked: ${ctx.esc(server.message)} Offers can still be
      recorded here, but holders cannot answer in the portal and no reminders can be sent.</p>`;
  }
  return server.state === 'ready' ? '' : '<p class="muted">Asking the portal server…</p>';
};

function answersCard(/** @type {PageContext} */ ctx) {
  if (!server.answers.length) return '';
  const rows = server.answers.map((a) => `<tr><td>${ctx.esc(a.holderName)}</td><td>${ctx.esc(a.grantLabel)}</td>
    <td>${a.response === 'accept' ? 'Accepted' : 'Declined'}</td><td>${ctx.esc(a.answeredOn)}</td>
    <td><button type="button" class="btn small" data-act="offer-reject" data-id="${ctx.esc(a.grantId)}"
    aria-label="Reject the answer for ${ctx.esc(a.grantLabel)}">Reject</button></td></tr>`).join('');
  return `<section class="card scroll"><h2>Answers to record</h2><p class="muted">Holders answered in the portal.
    Recording writes each answer to the ledger, dated the day it was given.</p><p class="note">Record these before
    you grant new awards: until then an accepted offer can show as expired here, but its units are still held and a
    save that gives them away is refused. Reject an answer only if it should not count.</p>
    <table><thead><tr><th>Holder</th>
    <th>Award</th><th>Answer</th><th>Answered</th>
    <th><span class="sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table>
    <div class="row"><button type="button" class="btn primary" data-act="offers-record">Record
    ${server.answers.length} answer${server.answers.length === 1 ? '' : 's'}</button></div>
    ${problemBox('offers-record')}</section>`;
}

function acceptedCard(/** @type {PageContext} */ ctx) {
  if (!server.accepted?.length) return '';
  return `<section class="card scroll"><h2>Accepted in the portal</h2>${server.accepted.map((a) => (
    `<div class="request"><p>${ctx.esc(a.holderName)} · ${ctx.esc(a.grantLabel)}</p>${signedOfferHtml(a.signed)}</div>`
  )).join('')}</section>`;
}

const answeredIds = () => new Set(server.answers.map((a) => a.grantId));

function rowButtons(/** @type {PageContext} */ ctx, /** @type {Row} */ o) {
  if (!isWaiting(o) || answeredIds().has(o.id)) return '';
  const remind = `<button type="button" class="btn small" data-act="offer-remind" data-id="${ctx.esc(o.id)}">Send
    reminder</button>`;
  const notice = server.signing && NOTICE_TYPES.includes(o.type)
    ? ` <button type="button" class="btn small" data-act="offer-notice" data-id="${ctx.esc(o.id)}">
      ${o.envelopeId ? 'Send notice again' : 'Send notice to sign'}</button>` : '';
  return remind + notice;
}

function offersCard(/** @type {PageContext} */ ctx, /** @type {Row[]} */ offers) {
  if (!offers.length) {
    return '<section class="card"><h2>Offers</h2><p class="muted">No award has been offered.</p></section>';
  }
  const rows = offers.map((o) => {
    const [tag, words] = STATUS[o.status] || ['', o.status];
    const invited = isInvited(ctx.data, o.holderId);
    const answered = answeredIds().has(o.id) ? ' <span class="muted">answered, not yet recorded</span>'
      : isWaiting(o) && !invited
        ? ' <span class="muted">not invited to the portal, so cannot answer there</span>' : '';
    const pick = isWaiting(o) ? `<input type="checkbox" name="ids" value="${ctx.esc(o.id)}"
      aria-label="Select ${ctx.esc(o.label)}">` : '';
    return `<tr><td>${pick}</td><td>${ctx.holderName(o.holderId)}</td>
      <td><a href="#/grant/${ctx.esc(o.id)}">${ctx.esc(o.label)}</a></td><td class="r">${ctx.num(o.units)}</td>
      <td><span class="tag ${tag}">${ctx.esc(words)}</span>${answered}</td><td>${ctx.esc(o.expiresOn || '—')}</td>
      <td>${rowButtons(ctx, o)}</td></tr>`;
  }).join('');
  const bulk = offers.some(isWaiting) ? `<div class="row">
    ${input('offer-bulk', 'expiresOn', 'New date to accept by', { type: 'date' })}
    <button class="btn" name="do" value="extend">Extend selected</button>
    <button class="btn" name="do" value="remind">Remind selected</button></div>` : '';
  return `<section class="card scroll"><h2>Offers</h2><form data-form="offer-bulk"><table><thead><tr>
    <th><span class="sr">Select</span></th><th>Holder</th><th>Award</th><th class="r">Units</th><th>Status</th>
    <th>Accept by</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table>${bulk}
    </form>${problemBox('offer-bulk')}</section>`;
}

/** A person's name as plain text, for places that escape it themselves. `ctx.holderName` is already HTML. */
const nameOf = (/** @type {PageContext} */ ctx, /** @type {string} */ id) => (
  ctx.data.stakeholders.find((s) => s.id === id)?.name || 'Unknown'
);

function offerForm(/** @type {PageContext} */ ctx, /** @type {Row[]} */ offerable) {
  if (!offerable.length) return '';
  const options = /** @type {[string, string][]} */ (offerable
    .map((a) => [a.id, `${a.label}, ${nameOf(ctx, a.holderId)}, ${ctx.num(a.units)} units`]));
  return `<section class="card"><h2>Offer an award</h2><p class="muted">An award on the ledger counts as accepted. Once
    offered, the holder has to accept it by the date you give, or it is cancelled and its units return to the plan.</p>
    <form class="stack" data-form="offer-new">${select('offer-new', 'grantId', 'Award', options)}
    ${input('offer-new', 'expiresOn', 'Accept by', { type: 'date' })}
    <button class="btn primary">Offer</button></form>${problemBox('offer-new')}</section>`;
}

function approvalsCard(/** @type {PageContext} */ ctx, /** @type {Row[]} */ unapproved) {
  const sets = ctx.drafts().filter((s) => s.status !== 'issued');
  const setRows = sets.map((s) => `<tr><td><a href="#/draft/${ctx.esc(s.id)}">${ctx.esc(s.name)}</a></td>
    <td>${ctx.esc(ctx.DRAFT_STATUS[s.status])}</td></tr>`).join('');
  const waiting = sets.length ? `<table><thead><tr><th>Draft set</th><th>Status</th></tr></thead>
    <tbody>${setRows}</tbody></table>` : '';
  const grants = unapproved.map((a) => `<li><a href="#/grant/${ctx.esc(a.id)}">${ctx.esc(a.label)}</a>,
    ${ctx.holderName(a.holderId)}</li>`).join('');
  const missing = unapproved.length ? `<details><summary>${unapproved.length} award${unapproved.length === 1 ? '' : 's'}
    with board approval not recorded</summary><ul>${grants}</ul></details>` : '';
  if (!waiting && !missing) return '';
  return `<section class="card scroll"><h2>Before awards are offered</h2>${waiting}${missing}</section>`;
}

function offersView(/** @type {PageContext} */ ctx) {
  if (server.state === 'none') void load(ctx);
  const { offers, offerable, unapproved } = offerOverview(ctx.data, ctx.today());
  const open = offers.filter(isWaiting).length;
  return `<div class="head"><h1>Offers &amp; approvals</h1>
    <button type="button" class="btn small" data-act="offers-refresh">Refresh</button></div>
    <p class="muted">${ctx.num(open)} offer${open === 1 ? '' : 's'} waiting for an answer.</p>${serverNote(ctx)}
    ${answersCard(ctx)}${offersCard(ctx, offers)}${offerForm(ctx, offerable)}${
  approvalsCard(ctx, unapproved)}${acceptedCard(ctx)}`;
}

/** Tells the holders. Says so plainly when nothing on the server sends messages. */
async function notify(/** @type {PageContext} */ ctx, /** @type {string[]} */ grantIds,
  /** @type {boolean} */ reminder) {
  if (server.state !== 'ready') return 'No message was sent: the portal server is not available.';
  try {
    const out = /** @type {Row} */ (await portalCall('/admin/offers/notify', { grantIds, reminder }));
    if (!out.notified.length) return 'No message: those offers are no longer waiting.';
    return out.delivering ? `Passed on for ${out.notified.length}.`
      : 'No message was sent: nothing on this server delivers them yet. Tell the holder yourself.';
  } catch (e) {
    return `No message was sent: ${/** @type {Error} */ (e).message}`;
  }
}

/** The notice from the company's own template, when it marked one; null for the built-in notice. */
async function companyNotice(/** @type {PageContext} */ ctx, /** @type {string} */ grantId) {
  const found = templateForPurpose(ctx.data, 'grant_notice');
  if (!found) return null;
  const bytes = await wordStore(ctx.user.email).get(found.version.id);
  const made = await makeDocument(ctx.data, bytes, { purpose: 'grant_notice', recordId: grantId, today: ctx.today() });
  const name = found.template.name;
  if (made.missing.length) throw new Error(`${name} has no value for: ${made.missing.join(', ')}.`);
  if (made.blockers.length) throw new Error(`${name} cannot be signed in the app. ${made.blockers.join(' ')}`);
  return made;
}

/** The grant notice of an award, made before anything is recorded so that a template problem stops the offer. */
async function noticeFor(/** @type {PageContext} */ ctx, /** @type {string} */ grantId) {
  const state = deriveState(ctx.data, ctx.today());
  const g = state.grants.find((x) => x.id === grantId);
  if (!g) throw new Error('That award is no longer on the ledger.');
  const plan = ctx.data.pools.find((p) => p.id === g.poolId)?.name;
  const own = await companyNotice(ctx, g.id);
  const html = own?.html || grantNoticeDoc(ctx.data, g, vestingSchedule(g, state.changesOfControl), plan);
  return {
    kind: 'grant', docId: g.id, recordId: g.id, html, title: own?.title || `Grant notice ${g.label}`,
    parties: { party: g.holderId }, delivery: /** @type {const} */ ('embedded'),
  };
}

/** Sends a grant notice for the holder to sign in the portal. Returns the envelope id. */
async function sendNotice(/** @type {PageContext} */ ctx, /** @type {Row} */ notice) {
  const sent = await sendForSignature(ctx.data, /** @type {any} */ (notice));
  return String(sent.envelope.id);
}

const noticeNeeded = (/** @type {Row} */ award) => server.signing && NOTICE_TYPES.includes(award.type);

async function offerAward(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission,
  /** @type {string} */ grantId, /** @type {string} */ expiresOn) {
  const award = offerOverview(ctx.data, ctx.today()).offerable.find((a) => a.id === grantId);
  if (!award) return refuse(ctx, submission, 'offer-new', ['That award can no longer be offered.']);
  const first = offerEntry(ctx.user.email, ctx.today(), { grantId, expiresOn });
  const early = problemsWith(ctx.data, first);
  if (early.length) return refuse(ctx, submission, 'offer-new', early);
  if (!await ctx.sure(`Offer ${award.label} to ${nameOf(ctx, award.holderId)}?`, {
    text: `It counts as accepted now. Once offered, it is cancelled if it is not accepted by ${expiresOn}.`,
  })) return false;
  const templates = templatesInUse(ctx.data);
  let notice = null;
  if (noticeNeeded(award)) {
    try {
      notice = await noticeFor(ctx, grantId);
    } catch (e) {
      const why = /** @type {Error} */ (e).message;
      return refuse(ctx, submission, 'offer-new', [`Not offered. The grant notice could not be made: ${why}`]);
    }
  }
  // the versions the notice was made from are recorded with the offer, so the holder is shown the same wording
  const offered = { ...first, templates };
  const problems = await commitEntries(ctx, [offered]);
  if (problems.length) {
    const next = `use "${notice ? 'Send notice to sign' : 'Send reminder'}" on this page.`;
    return refuse(ctx, submission, 'offer-new', notRecorded(ctx, problems, next));
  }
  forgetDraft('offer-new');
  const told = await announce(ctx, offered, award.holderId, notice);
  ctx.render();
  return ctx.toast(told);
}

/** What is left to say and do when an offer is in this tab only. */
const heldBack = (/** @type {PageContext} */ ctx, /** @type {string} */ next) => (
  `${savedWords(ctx, '')} Nothing was sent to holders. Once it is saved, ${next}`
);

/** Why a save was turned down; after a conflict the offer may still be kept, and nobody has been told of it. */
const notRecorded = (/** @type {PageContext} */ ctx, /** @type {string[]} */ problems, /** @type {string} */ next) => (
  ctx.syncStatus().state === 'conflict'
    ? [...problems, `Nothing was sent to holders. Once it is saved, ${next}`] : problems
);

/** The holder has the notice already, so nobody should be told to send it again. */
const sentNotRecorded = (/** @type {string} */ why) => (
  `The grant notice was sent, but that is not recorded yet. ${why} Do not send it again: save this change first.`
);

/** After an offer is recorded: the notice to sign, the holder's page and the message, each only once it is saved. */
async function announce(/** @type {PageContext} */ ctx, /** @type {Row} */ offered, /** @type {string} */ holderId,
  /** @type {Row | null} */ notice) {
  const again = `use "${notice ? 'Send notice to sign' : 'Send reminder'}" on this page.`;
  if (!await confirmSaved(ctx)) return heldBack(ctx, again);
  if (notice) {
    let envelopeId;
    try {
      envelopeId = await sendNotice(ctx, notice);
    } catch (e) {
      return `Offered, but the grant notice was not sent: ${/** @type {Error} */ (e).message} To try again, ${again}`;
    }
    const entry = offerEntry(ctx.user.email, ctx.today(), {
      grantId: offered.grantId, expiresOn: offered.expiresOn, envelopeId, templates: offered.templates,
    });
    const problems = await commitEntries(ctx, [entry]);
    if (problems.length) return sentNotRecorded(problems.join(' '));
    if (!await confirmSaved(ctx)) return sentNotRecorded(savedWords(ctx, ''));
  }
  if (!await publishHolders(ctx, [holderId])) return heldBack(ctx, again);
  return `Offered. ${await notify(ctx, [offered.grantId], false)}`;
}

function saveOffer(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  if (isBusy('offer-new')) return false;
  const values = formValues(submission.form);
  const expiresOn = text(values, 'expiresOn');
  if (!expiresOn || expiresOn < ctx.today()) {
    return refuse(ctx, submission, 'offer-new', ['Give the last day to accept, today or later.']);
  }
  void once('offer-new', () => offerAward(ctx, submission, text(values, 'grantId'), expiresOn));
  return false;
}

async function extend(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission,
  /** @type {string[]} */ ids, /** @type {string} */ date) {
  // an answer already given needs no later date, so ask first
  await load(ctx);
  const chosen = offerOverview(ctx.data, ctx.today()).offers
    .filter((o) => ids.includes(o.id) && !answeredIds().has(o.id));
  if (!chosen.length) return refuse(ctx, submission, 'offer-bulk', ['Those offers have been answered already.']);
  const problems = chosen.map((o) => extensionProblem(o, date, ctx.today())).filter(Boolean);
  if (problems.length) return refuse(ctx, submission, 'offer-bulk', problems);
  const entries = chosen.map((o) => offerEntry(ctx.user.email, ctx.today(), { grantId: o.id, expiresOn: date }));
  const refused = await commitEntries(ctx, entries);
  if (refused.length) {
    return refuse(ctx, submission, 'offer-bulk', notRecorded(ctx, refused, 'use "Send reminder" on this page.'));
  }
  forgetDraft('offer-bulk');
  const told = await publishHolders(ctx, chosen.map((o) => o.holderId))
    ? `Extended ${chosen.length} to ${date}. ${await notify(ctx, chosen.map((o) => o.id), false)}`
    : heldBack(ctx, 'use "Send reminder" on this page.');
  ctx.render();
  return ctx.toast(told);
}

function saveBulk(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  if (isBusy('offer-bulk')) return false;
  const values = formValues(submission.form);
  const ids = /** @type {string[]} */ (list(values, 'ids'));
  const action = /** @type {HTMLButtonElement | null} */ (submission.event.submitter)?.value;
  if (!ids.length) return refuse(ctx, submission, 'offer-bulk', ['Select at least one offer.']);
  if (action === 'remind') {
    void once('offer-bulk', async () => ctx.toast(await notify(ctx, ids, true)));
    return false;
  }
  const date = text(values, 'expiresOn');
  if (!date) return refuse(ctx, submission, 'offer-bulk', ['Give the new date.']);
  void once('offer-bulk', () => extend(ctx, submission, ids, date));
  return false;
}

/** Writes each waiting answer to the ledger, one save each, so that one refusal does not hold back the others. */
async function recordAnswers(/** @type {PageContext} */ ctx) {
  await load(ctx);
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const holders = [];
  const asked = opened;
  for (const answer of server.answers) {
    if (asked !== opened) return;
    if (isRecorded(ctx.data, answer.entryId)) continue;
    const entry = answerEntry(ctx.user.email, answer);
    let why = problemsWith(ctx.data, entry);
    if (!why.length) why = await commitEntries(ctx, [entry]);
    if (why.length) problems.push(`${answer.grantLabel}, ${answer.holderName}: ${why.join(' ')}`);
    else holders.push(answer.holderId);
  }
  const published = await publishHolders(ctx, holders);
  // the server marks an answer recorded once it finds the entry in the saved records
  await load(ctx);
  if (problems.length) ctx.alert(problems.join('\n'));
  else if (published) ctx.toast(`Recorded ${holders.length} answer${holders.length === 1 ? '' : 's'}.`);
  else ctx.toast(savedWords(ctx, ''), 'error');
  ctx.render();
}

/** Turns a waiting answer down: it is not recorded, and an accepted offer stops holding its units. */
async function rejectAnswer(/** @type {PageContext} */ ctx, /** @type {string} */ grantId) {
  const answer = server.answers.find((a) => a.grantId === grantId);
  if (!answer) return;
  if (!await ctx.sure(`Reject the answer of ${answer.holderName} for ${answer.grantLabel}?`, {
    text: 'It will not be recorded, and nothing tells the holder. If the offer has closed, its units return to the '
      + 'plan.',
  })) return;
  try {
    await portalCall(`/admin/offers/${encodeURIComponent(grantId)}/reject`, {});
    ctx.toast('Answer rejected.');
  } catch (e) {
    ctx.toast(`Not rejected: ${/** @type {Error} */ (e).message}`, 'error');
  }
  await load(ctx);
  ctx.render();
}

async function resendNotice(/** @type {PageContext} */ ctx, /** @type {string} */ grantId) {
  const offer = offerOverview(ctx.data, ctx.today()).offers.find((o) => o.id === grantId);
  if (!offer || !isWaiting(offer)) return;
  try {
    const templates = templatesInUse(ctx.data);
    const envelopeId = await sendNotice(ctx, await noticeFor(ctx, grantId));
    const entry = offerEntry(ctx.user.email, ctx.today(),
      { grantId, expiresOn: offer.expiresOn, envelopeId, templates });
    const problems = await commitEntries(ctx, [entry]);
    if (problems.length) return ctx.alert(sentNotRecorded(problems.join('\n')));
    const published = await publishHolders(ctx, [offer.holderId]);
    ctx.render();
    ctx.toast(published ? 'Grant notice sent.' : `The grant notice was sent. ${savedWords(ctx, '')}`);
  } catch (e) {
    ctx.toast(`Not sent: ${/** @type {Error} */ (e).message}`, 'error');
  }
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function offerFeature(ctx) {
  return {
    pages: { offers: () => offersView(ctx) },
    nav: [{ group: 'Governance', page: 'offers', label: 'Offers & approvals', after: 'consents' }],
    actions: {
      'offers-refresh': () => onRefresh(ctx),
      'offers-record': () => onRecord(ctx),
      'offer-reject': (control) => onReject(ctx, control),
      'offer-remind': (control) => onRemind(ctx, control),
      'offer-notice': (control) => onNotice(ctx, control),
    },
    forms: {
      'offer-new': (submission) => saveOffer(ctx, submission),
      'offer-bulk': (submission) => saveBulk(ctx, submission),
    },
    reset: forget,
  };
}

function onRefresh(/** @type {PageContext} */ ctx) {
  return load(ctx);
}
function onRecord(/** @type {PageContext} */ ctx) {
  return once('offers-record', () => recordAnswers(ctx));
}
function onReject(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const id = control.dataset.id || '';
  return once('offer-reject:' + id, () => rejectAnswer(ctx, id));
}
function onRemind(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const id = control.dataset.id || '';
  return once('offer-remind:' + id, async () => ctx.toast(await notify(ctx, [id], true)));
}
function onNotice(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ control) {
  const id = control.dataset.id || '';
  return once('offer-notice:' + id, () => resendNotice(ctx, id));
}
