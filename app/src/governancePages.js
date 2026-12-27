// @ts-check
// Board and shareholder written consents, and voting power. Consents: set up who takes part and reusable
// resolution templates, draft a consent, circulate it, record each response, and see when it has the
// approvals it needs.
import { consentTally, deriveState, uid, votingPower } from './model.js';
import { consentEffective, docRef, forDocRef } from './signhelp.js';
import { writtenConsentDoc } from './docs.js';
import { escapeHtml } from './formKit.js';

/**
 * @typedef {import('./pageContext.js').PageContext} PageContext
 * @typedef {import('./registry.js').Submission} Submission
 * @typedef {import('./registry.js').AppEvent} AppEvent
 * @typedef {import('./types.js').Consent} Consent
 * @typedef {Consent['body']} Body
 * @typedef {import('./types.js').ConsentTally} Tally
 */

// Consents: board and shareholder written consents. Set up who takes part and reusable
// resolution templates, draft a consent, circulate it, record each response, and see when
// it has the approvals it needs.
/** @type {Record<Body, string[][]>} */
const CONSENT_TEMPLATES = {
  board: [
    [
      'Approve option grants',
      'the stock option grants listed in the attached schedule are approved, at an exercise price equal to the ' +
        'fair market value of the common stock on the grant date.',
    ],
    [
      'Adopt a 409A valuation',
      'the independent valuation of the common stock dated as shown is adopted as its fair market value for ' +
        'option grants until it is replaced.',
    ],
    [
      'Appoint an officer',
      'the person named is appointed to the office stated, to serve at the pleasure of the board.',
    ],
    [
      'Open a bank account',
      "the officers are authorized to open and operate accounts in the company's name with the bank named and " +
        'to sign its standard resolutions.',
    ],
    [
      'Approve the annual budget',
      'the operating budget for the coming fiscal year, as presented to the board, is approved.',
    ],
  ],
  shareholder: [
    [
      'Increase the option pool',
      'the number of shares reserved under the equity incentive plan is increased by the number stated.',
    ],
    [
      'Increase authorized shares',
      'an amendment to the certificate of incorporation increasing the authorized shares to the number stated ' +
        'is approved.',
    ],
    [
      'Elect directors',
      'the persons named are elected as directors to serve until their successors are elected and qualified.',
    ],
    [
      'Approve a financing',
      'the sale of preferred stock on the terms presented, and the related amendments to the certificate of ' +
        'incorporation, are approved.',
    ],
  ],
};
/**
 * The directors and templates of one kind of consent, set up with the standard ones on first use.
 * @param {PageContext} ctx
 * @param {Body} body
 */
export function consentSetup(ctx, body) {
  const { data } = ctx;
  const all = data.consentSetup || (data.consentSetup = {});
  const isDirector = (/** @type {import('./types.js').Stakeholder} */ x) =>
    /board|director/i.test((x.relationship || '') + ' ' + (x.title || ''));
  const found = all[body];
  if (found) return found;
  const fresh = {
    participants: body === 'board' ? data.stakeholders.filter(isDirector).map((x) => x.id) : [],
    templates: CONSENT_TEMPLATES[body].map(([title, text]) => ({ id: uid('ctpl'), title, text })),
  };
  all[body] = fresh;
  return fresh;
}
const CONSENT_STATUS = {
  draft: 'Draft',
  circulating: 'Out for approval',
  passed: 'Approved',
  failed: 'Not approved',
  withdrawn: 'Withdrawn',
};
/** @type {(rule: string) => string} */
const ruleLabel = (r) =>
  (r === 'unanimous' ? 'Unanimous' : r === 'majority' ? 'Majority' : `At least ${escapeHtml(r)}%`);
/** @type {(tally: Tally) => string} */
const statusTag = (t) => `<span class="tag ${escapeHtml(t.status)}">${CONSENT_STATUS[t.status]}</span>`;

const INTRO = {
  board:
    'Directors approve actions in writing instead of meeting. Each director has one vote; written board ' +
    'consents normally need every director.',
  shareholder:
    'Stockholders approve actions in writing. Votes are the shares each holder has today (preferred counted as ' +
    'converted); holders of a majority of the votes outstanding can usually act without a meeting.',
};

/** @param {PageContext} ctx */
function consentsView(ctx) {
  const { data, kpi, query, today } = ctx;
  const body = query().get('body') === 'shareholder' ? 'shareholder' : 'board';
  const st = deriveState(data, today());
  const setup = consentSetup(ctx, body);
  const list = (data.consents || [])
    .filter((c) => c.body === body)
    .sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  const rows = list.map((c) => ({ c, t: consentTally(data, st, c) }));
  const count = (/** @type {string} */ s) => rows.filter((r) => r.t.status === s).length;
  const kpis = [
    kpi('Drafts', count('draft')),
    kpi('Out for approval', count('circulating')),
    kpi('Approved', count('passed')),
    kpi('Not approved', count('failed')),
  ].join('');
  const tab = (/** @type {Body} */ which) => (body === which ? 'on' : '');
  return (
    '<div class="head"><h1>Consents</h1></div>\n  <nav class="tabs" aria-label="Consent type">' +
    `<a href="#/consents" class="${tab('board')}">Board</a>` +
    `<a href="#/consents?body=shareholder" class="${tab('shareholder')}">Shareholder</a></nav>\n  ` +
    `<p class="muted">${INTRO[body]}</p>\n  <div class="kpis">${kpis}</div>\n  ` +
    `${manageCard(ctx, body, setup)}\n  ${newConsentCard(ctx, body, setup)}\n  ${listCard(ctx, body, rows)}`
  );
}

/**
 * @param {PageContext} ctx
 * @param {Body} body
 * @param {{ participants: string[], templates: import('./types.js').ConsentTemplate[] }} setup
 */
function manageCard(ctx, body, setup) {
  const { esc } = ctx;
  const board = body === 'board';
  const directors = setup.participants.length;
  const count = board ? `${directors} director${directors === 1 ? '' : 's'}, ` : '';
  const items = setup.templates.map(
    (t) =>
      `<li><b>${esc(t.title)}</b> <span class="muted">${esc(t.text)}</span> ` +
      `<button class="btn ghost small" data-act="cs-tpldel" data-body="${body}" ` +
      `data-id="${esc(t.id)}">Remove</button></li>`,
  );
  return (
    `<details class="card" ${board && !directors ? 'open' : ''}>` +
    `<summary><b>Manage ${body} consents</b> <span class="muted">${count}${setup.templates.length} templates</span>` +
    `</summary>\n    ${board ? directorsForm(ctx, setup.participants) : EVERY_HOLDER}\n    ` +
    `<h2>Templates</h2><ul class="issues">${items.join('')}</ul>\n    ` +
    `<form class="grid-form" data-form="cs-tpladd" data-body="${body}"><label>Title<input name="title" required>` +
    '</label><label>Resolution text<input name="text" required placeholder="the … is approved."></label>' +
    '<button class="btn small">Add template</button></form></details>'
  );
}

const EVERY_HOLDER =
  '<p class="muted">Every holder of voting shares takes part, weighted by shares. Mark a class as non-voting on ' +
  'Share classes &amp; plans to leave it out.</p>';

/**
 * @param {PageContext} ctx
 * @param {string[]} chosen
 */
function directorsForm(ctx, chosen) {
  const { data, esc } = ctx;
  const boxes = data.stakeholders.map(
    (s) =>
      `<label class="check"><input type="checkbox" name="ids" value="${esc(s.id)}" ` +
      `${chosen.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`,
  );
  return (
    '<h2>Directors</h2><form class="stack" data-form="cs-dirs" data-body="board">' +
    `<fieldset>${boxes.join('') || '<span class="muted">Add stakeholders first.</span>'}</fieldset>` +
    '<button class="btn small">Save directors</button></form>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {Body} body
 * @param {{ templates: import('./types.js').ConsentTemplate[] }} setup
 */
function newConsentCard(ctx, body, setup) {
  const { drafts, esc } = ctx;
  const board = body === 'board';
  const sets = drafts().filter((s) => s.status !== 'draft');
  const option = (/** @type {{ id: string }} */ item, /** @type {string} */ label) =>
    `<option value="${esc(item.id)}">${esc(label)}</option>`;
  const fromSet =
    sets.length && board
      ? '<label>Or from an equity draft set<select data-cs-set><option value="">Choose…</option>' +
        `${sets.map((s) => option(s, s.name)).join('')}</select></label>`
      : '';
  const rule = (/** @type {boolean} */ unanimous, /** @type {string} */ label) =>
    `<option value="${unanimous ? 'unanimous' : 'majority'}">${label}</option>`;
  const rules = board
    ? rule(true, 'Unanimous') + rule(false, 'Majority of directors')
    : rule(false, 'Majority of votes outstanding') + rule(true, 'Unanimous');
  return (
    `<section class="card"><h2>New ${body} consent</h2><form class="stack" data-form="cs-new" ` +
    `data-body="${body}">\n    <div class="grid-form">` +
    '<label>Title<input name="title" required placeholder="e.g. Q3 option grants"></label>\n    ' +
    `<label>Start from a template<select data-cs-tpl data-body="${body}"><option value="">Choose…</option>` +
    `${setup.templates.map((t) => option(t, t.title)).join('')}</select></label>\n    ${fromSet}\n    ` +
    `<label>Approval needed<select name="threshold">${rules}<option value="66.67">At least two thirds</option>` +
    '<option value="75">At least 75%</option></select></label></div>\n    ' +
    '<label>Resolutions <span class="muted">(one per paragraph; each starts "RESOLVED,")</span>' +
    '<textarea name="resolutions" rows="5" required></textarea></label>\n    ' +
    '<button class="btn primary">Create draft</button></form></section>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {Body} body
 * @param {{ c: Consent, t: Tally }[]} rows
 */
function listCard(ctx, body, rows) {
  const { emptyState, esc, pct, sigCell } = ctx;
  const board = body === 'board';
  const line = (/** @type {{ c: Consent, t: Tally }} */ { c, t }) =>
    `<tr><td><a href="#/consent/${esc(c.id)}">${esc(c.title)}</a></td><td>${esc((c.created || '').slice(0, 10))}</td>` +
    `<td>${ruleLabel(t.rule)}</td><td>${statusTag(t)}</td>` +
    `${board ? `<td>${sigCell('consent', c.id, 'consent')}</td>` : ''}` +
    `<td class="r">${board ? `${t.yes} of ${esc(t.total)}` : pct(t.total ? t.yes / t.total : 0)}</td>` +
    `<td><a href="#/consent/${esc(c.id)}">Open</a></td></tr>`;
  const table = () =>
    '<table><thead><tr><th>Title</th><th>Created</th><th>Rule</th><th>Status</th>' +
    `${board ? '<th>Signature</th>' : ''}<th class="r">Approved</th><th></th></tr></thead>` +
    `<tbody>${rows.map(line).join('')}</tbody></table>`;
  const none = () =>
    emptyState(
      'Nothing awaiting a signature',
      'A consent records a decision without a meeting. Start one from a template and it collects approvals here.',
    );
  return (
    `<section class="card scroll"><h2>${board ? 'Board' : 'Shareholder'} consents</h2>` +
    `${rows.length ? table() : none()}</section>`
  );
}

/**
 * Board consents can be signed by the directors through SignuDoc. The consent is effective when the envelope
 * completes; the approval count is still the ledger's own tally from the responses recorded here (nothing in the
 * ledger changes).
 * @param {PageContext} ctx
 * @param {Consent} c
 */
function consentSignature(ctx, c) {
  const { esc, menuFor, pillOf, rowMenu, sigEnvs, sigFor, sigWriter, signSendBtn } = ctx;
  const env = sigFor('consent', c.id, 'consent');
  const eff = consentEffective(forDocRef(sigEnvs(), docRef('consent', 'consent', c.id)));
  const waiting = env && ['sent', 'draft'].includes(env.status);
  const canSend = sigWriter() && c.circulated && !c.withdrawn && !waiting;
  const menu = menuFor(env);
  const effective = () => {
    const on = new Date(/** @type {string} */ (eff.on)).toLocaleDateString('en-US', { dateStyle: 'medium' });
    return ` <span class="tag ok">Effective ${esc(on)}</span>`;
  };
  const explain = () => {
    if (eff.effective) return 'Every director has signed, so this consent is effective.';
    if (waiting) return 'Waiting for the directors to sign. The consent is effective when the last one signs.';
    return c.circulated
      ? 'Send the consent to the directors to sign electronically. It is effective when the last director signs.'
      : 'Send the consent for approval first, then send it for signature.';
  };
  return (
    `<section class="card"><div class="head"><h2>Director signatures</h2>${pillOf(env)}` +
    `${eff.effective ? effective() : ''}</div>\n    <p class="muted">${explain()}</p>\n    ` +
    `<div class="row">${canSend ? signSendBtn('consent', 'consent', c.id) : ''}` +
    `${menu ? rowMenu(c.title, menu) : ''}</div></section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {string} id
 */
function consentView(ctx, id) {
  const { data, esc, kpi, num, today } = ctx;
  const c = (data.consents || []).find((x) => x.id === id);
  if (!c) return '<p>Consent not found. <a href="#/consents">All consents</a></p>';
  const t = consentTally(data, deriveState(data, today()), c);
  const board = c.body === 'board';
  const value = (/** @type {number} */ n) => (board ? n : num(n));
  const kpis = [
    kpi('For', value(t.yes)),
    kpi('Against', value(t.no)),
    kpi('Not yet responded', value(t.out)),
    kpi('Needed to approve', value(t.needed)),
  ].join('');
  const share = (/** @type {number} */ votes) => ((votes / t.total) * 100).toFixed(2);
  const nobody = board ? 'No directors are set for this consent.' : 'Nobody holds voting shares yet.';
  const bar = t.total
    ? `<div class="stack-bar big"><i style="width:${share(t.yes)}%;background:var(--vz-good)" title="For"></i>` +
      `<i style="width:${share(t.no)}%;background:var(--vz-bad)" title="Against"></i></div>`
    : `<p class="error">${nobody}</p>`;
  const resolutions = (c.resolutions || []).map((r) => `<p><b>RESOLVED,</b> ${esc(r)}</p>`).join('');
  const unsent =
    '<p class="muted">Responses can be recorded once the consent is sent for approval. ' +
    "Sending records today's date; share the consent document with each signer yourself.</p>";
  return (
    `<div class="head"><h1>${esc(c.title)}</h1>${statusTag(t)}</div>\n  ` +
    `<p class="muted"><a href="#/consents${board ? '' : '?body=shareholder'}">‹ ` +
    `${board ? 'Board' : 'Shareholder'} consents</a> · ${ruleLabel(t.rule)} approval</p>\n  ` +
    `<div class="kpis">${kpis}</div>\n  ${bar}\n  ${board ? consentSignature(ctx, c) : ''}\n  ` +
    `<section class="card"><h2>Resolutions</h2>${resolutions}\n    ` +
    `<div class="row">${consentButtons(c, t)}</div>\n    ${c.circulated ? '' : unsent}</section>\n  ` +
    votersCard(ctx, c, t)
  );
}

/**
 * @param {Consent} c
 * @param {Tally} t
 */
function consentButtons(c, t) {
  const button = (/** @type {string} */ kind, /** @type {string} */ act, /** @type {string} */ label) =>
    `<button class="btn${kind}" data-act="${act}" data-id="${escapeHtml(c.id)}">${label}</button>`;
  const open = c.circulated && !c.withdrawn;
  return [
    !c.circulated && !c.withdrawn ? button(' primary', 'cs-circ', 'Send for approval') : '',
    button('', 'cs-print', 'Open consent document'),
    open && t.status === 'circulating' ? button('', 'cs-withdraw', 'Withdraw') : '',
    !c.circulated || c.withdrawn ? button(' danger', 'cs-del', 'Delete') : '',
  ].join('');
}

/**
 * @param {PageContext} ctx
 * @param {Consent} c
 * @param {Tally} t
 */
function votersCard(ctx, c, t) {
  const { holderName, num, pct } = ctx;
  const board = c.body === 'board';
  const line = (/** @type {Tally['voters'][number]} */ v) => {
    const r = (c.responses || {})[v.holderId] || {};
    const votes = board ? '' : `<td class="r">${num(v.weight)}</td><td class="r">${pct(v.weight / t.total)}</td>`;
    const answer =
      r.answer === 'approve'
        ? 'Approves'
        : r.answer === 'reject'
          ? 'Does not approve'
          : '<span class="muted">Waiting</span>';
    const form = c.circulated && !c.withdrawn ? responseForm(ctx, c, v.holderId) : '';
    return (
      `<tr><td>${holderName(v.holderId)}</td>${votes}<td>${answer}</td><td>${ctx.esc(r.date) || ''}</td>` +
      `<td>${form}</td></tr>`
    );
  };
  return (
    `<section class="card scroll"><h2>${board ? 'Directors' : 'Stockholders'}</h2><table><thead><tr><th>Name</th>` +
    `${board ? '' : '<th class="r">Votes</th><th class="r">%</th>'}<th>Response</th><th>Date</th><th></th></tr>` +
    `</thead><tbody>\n  ${t.voters.map(line).join('')}</tbody></table></section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {Consent} c
 * @param {string} holderId
 */
function responseForm(ctx, c, holderId) {
  const r = (c.responses || {})[holderId] || {};
  const answer = (/** @type {string} */ kind, /** @type {string} */ value, /** @type {string} */ label) =>
    `<button class="btn${kind} small" name="answer" value="${value}">${label}</button>`;
  return (
    `<form class="row" data-form="cs-resp" data-id="${ctx.esc(c.id)}" data-holder="${ctx.esc(holderId)}">` +
    `<input name="date" type="date" value="${ctx.esc(r.date) || ctx.today()}" aria-label="Response date">` +
    `${answer('', 'approve', 'Approve')}${answer('', 'reject', 'Reject')}` +
    `${r.answer ? answer(' ghost', '', 'Clear') : ''}</form>`
  );
}

/** @param {PageContext} ctx */
function votingView(ctx) {
  const { asOfBar, clsName, data, holderName, kpi, num, pct, ui } = ctx;
  const v = votingPower(data, deriveState(data, ui.asOf));
  const kpis = [
    kpi('Total votes', num(v.total)),
    kpi('Preferred share of the vote', pct(v.preferredPct)),
    kpi('Holders needed for a majority', v.controlGroupSize || '—'),
    kpi('Non-voting shares', num(v.nonVotingShares)),
  ].join('');
  const tail = (/** @type {{ votes: number, pct: number }} */ r) =>
    `<td class="r">${num(r.votes)}</td><td class="r">${pct(r.pct)}</td></tr>`;
  const holders = v.rows.map((r) => `<tr><td>${holderName(r.holderId)}</td>${tail(r)}`).join('');
  const classes = v.byClass.map((r) => `<tr><td>${clsName(r.classId)}</td>${tail(r)}`).join('');
  const table = (/** @type {string} */ title, /** @type {string} */ first, /** @type {string} */ rows) =>
    `<section class="card scroll"><h2>${title}</h2><table><thead><tr><th>${first}</th><th class="r">Votes</th>` +
    `<th class="r">Share</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  const nobody = '<tr><td colspan="3" class="muted">Nobody holds voting shares yet.</td></tr>';
  return (
    `<div class="head"><h1>Voting power</h1>${asOfBar()}</div>\n  <p class="muted">Each common share has one ` +
    'vote and preferred shares vote as if converted (shares × conversion ratio). Classes marked non-voting, ' +
    'unexercised options and SAFEs carry no votes. Mark a class non-voting on <a href="#/consents">Consents</a>.</p>' +
    `\n  <div class="kpis">${kpis}</div>\n  <div class="grid2">` +
    `${table('By holder', 'Holder', holders || nobody)}\n  ${table('By class', 'Class', classes)}</div>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
function onTemplateRemove(ctx, button) {
  const setup = consentSetup(ctx, /** @type {Body} */ (button.dataset.body));
  setup.templates = setup.templates.filter((t) => t.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

/**
 * The consent as the company holds it now: the app may have reloaded its copy while a question was open.
 * @param {PageContext} ctx
 * @param {string | undefined} id
 * @returns {Consent | undefined}
 */
const consentById = (ctx, id) => (ctx.data.consents || []).find((x) => x.id === id);

/**
 * The buttons of one consent.
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
async function onConsentAct(ctx, button) {
  const { render, save, sure, today } = ctx;
  const act = button.dataset.act;
  if (act === 'cs-tpldel') return onTemplateRemove(ctx, button);
  const c = consentById(ctx, button.dataset.id);
  if (!c) return;
  if (act === 'cs-circ') {
    c.circulated = today();
    save();
    render();
  } else if (act === 'cs-withdraw') {
    if (!(await sure('Withdraw this consent? Responses are kept on record.'))) return;
    const current = consentById(ctx, c.id);
    if (!current) return;
    current.withdrawn = today();
    save();
    render();
  } else if (act === 'cs-del') await onConsentDelete(ctx, c);
  else if (act === 'cs-print') onConsentPrint(ctx, c);
}

/**
 * @param {PageContext} ctx
 * @param {Consent} c
 */
async function onConsentDelete(ctx, c) {
  if (!(await ctx.sure('Delete this consent?'))) return;
  ctx.data.consents = (ctx.data.consents || []).filter((x) => x.id !== c.id);
  ctx.save();
  ctx.go('consents' + (c.body === 'board' ? '' : '?body=shareholder'));
}

/**
 * @param {PageContext} ctx
 * @param {Consent} c
 */
function onConsentPrint(ctx, c) {
  const { data, showHtml, today } = ctx;
  const nameOf = (/** @type {string} */ id) => data.stakeholders.find((s) => s.id === id)?.name || 'Unknown';
  showHtml(writtenConsentDoc(data, c, consentTally(data, deriveState(data, today()), c), nameOf), c.title);
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveDirectors(ctx, { form }) {
  consentSetup(ctx, 'board').participants = new FormData(form).getAll('ids').map(String);
  ctx.save();
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveTemplate(ctx, { form, fields }) {
  const template = { id: uid('ctpl'), title: fields.title.trim(), text: fields.text.trim() };
  consentSetup(ctx, /** @type {Body} */ (form.dataset.body)).templates.push(template);
  ctx.save();
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 * @returns {boolean} false: the new consent's page is opened instead of redrawing this one
 */
function saveConsent(ctx, { form, fields }) {
  const { alert, data, go, save } = ctx;
  const body = /** @type {Body} */ (form.dataset.body);
  const resolutions = fields.resolutions
    .split(/\n\s*\n|\r?\n/)
    .map((x) => x.trim().replace(/^RESOLVED,\s*/i, ''))
    .filter(Boolean);
  if (body === 'board' && !consentSetup(ctx, 'board').participants.length) {
    alert('Choose the directors under "Manage board consents" first.');
    return false;
  }
  const c = {
    id: uid('cons'),
    body,
    title: fields.title.trim(),
    resolutions,
    threshold: fields.threshold,
    participants: body === 'board' ? [...consentSetup(ctx, 'board').participants] : [],
    responses: {},
    created: new Date().toISOString(),
  };
  (data.consents || (data.consents = [])).push(c);
  save();
  go('consent/' + c.id);
  return false;
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveResponse(ctx, { form, fields, event }) {
  const c = (ctx.data.consents || []).find((x) => x.id === form.dataset.id);
  if (!c || !c.circulated || c.withdrawn) return false;
  const holder = form.dataset.holder || '';
  const answer = /** @type {HTMLButtonElement | null} */ (event.submitter)?.value || '';
  if (answer) c.responses[holder] = { answer, date: fields.date || ctx.today() };
  else delete c.responses[holder];
  ctx.save();
  return true;
}

/**
 * @param {PageContext} ctx
 * @param {AppEvent} event a change event of the app
 */
function onTemplatePick(ctx, event) {
  if (!event.target.matches('[data-cs-tpl]') || !event.target.value) return;
  const setup = consentSetup(ctx, /** @type {'board' | 'shareholder'} */ (event.target.dataset.body));
  const t = setup.templates.find((x) => x.id === event.target.value);
  const f = /** @type {HTMLFormElement} */ (event.target.closest('form'));
  if (t) {
    addParagraph(f, t.text);
    const title = /** @type {HTMLInputElement} */ (f.querySelector('[name="title"]'));
    if (!title.value) title.value = t.title;
  }
  event.target.value = '';
}

/**
 * @param {HTMLFormElement} form the new consent form
 * @param {string} text a resolution to add to it
 */
function addParagraph(form, text) {
  const area = /** @type {HTMLTextAreaElement} */ (form.querySelector('[name="resolutions"]'));
  area.value = (area.value.trim() ? area.value.trim() + '\n\n' : '') + text;
}

/**
 * @param {PageContext} ctx
 * @param {AppEvent} event a change event of the app
 */
function onDraftSetPick(ctx, event) {
  if (!event.target.matches('[data-cs-set]') || !event.target.value) return;
  const s = ctx.drafts().find((x) => x.id === event.target.value);
  const f = /** @type {HTMLFormElement} */ (event.target.closest('form'));
  if (s) {
    addParagraph(f, setResolution(ctx, s));
    const title = /** @type {HTMLInputElement} */ (f.querySelector('[name="title"]'));
    if (!title.value) title.value = s.name;
  }
  event.target.value = '';
}

/**
 * @param {PageContext} ctx
 * @param {import('./types.js').DraftSet} s
 * @returns {string} the resolution approving everything in a draft issuance set
 */
export function setResolution(ctx, s) {
  const { data, num, price } = ctx;
  const total = s.rows.reduce((a, r) => a + r.shares, 0);
  const holder = (/** @type {string} */ id) => data.stakeholders.find((h) => h.id === id)?.name || 'Unknown';
  const terms = (/** @type {import('./types.js').DraftRow} */ r) =>
    s.kind === 'options'
      ? `${r.optionType || ''} options at ${price(Number(r.strike))} per share`
      : `shares at ${price(Number(r.price))} per share`;
  const lines = s.rows.map((r) => `${holder(r.holderId)}: ${num(r.shares)} ${terms(r)}`).join('; ');
  const what = s.kind === 'options' ? 'grant of stock options' : 'issuance of shares';
  const count = `${s.rows.length} recipient${s.rows.length === 1 ? '' : 's'}, ${num(total)} shares in total`;
  return `the ${what} described in "${s.name}" (${count}) is approved: ${lines}.`;
}

/**
 * Board and shareholder consents, and voting power.
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function governanceFeature(ctx) {
  return {
    pages: {
      consents: () => consentsView(ctx),
      consent: (id) => consentView(ctx, id),
      voting: () => votingView(ctx),
    },
    parents: { consent: 'consents' },
    nav: [
      { group: 'Ownership', page: 'voting', label: 'Voting power', after: 'captable' },
      { group: 'Governance', page: 'consents', label: 'Consents', after: 'deadlines' },
    ],
    actionPrefixes: { 'cs-': (button) => onConsentAct(ctx, button) },
    forms: {
      'cs-dirs': (submission) => saveDirectors(ctx, submission),
      'cs-tpladd': (submission) => saveTemplate(ctx, submission),
      'cs-new': (submission) => saveConsent(ctx, submission),
      'cs-resp': (submission) => saveResponse(ctx, submission),
    },
    listeners: {
      change: (event) => {
        onTemplatePick(ctx, event);
        onDraftSetPick(ctx, event);
      },
    },
  };
}
