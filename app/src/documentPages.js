// @ts-check
// Documents (everything generated from the records, and the agreements made from templates) and the
// agreement templates.
import { capExportButtons } from './capTableExport.js';
import { deriveState, form3921, uid } from './model.js';
import { TEMPLATES, renderTemplate } from './templates.js';
import { prepareElection } from './election83b.js';
import { comp } from './compliancePages.js';

/**
 * @typedef {import('./pageContext.js').PageContext} PageContext
 * @typedef {import('./registry.js').Submission} Submission
 * @typedef {import('./types.js').DerivedState} DerivedState
 * @typedef {typeof TEMPLATES[number]} Template
 * @typedef {import('./types.js').SavedDocument} SavedDocument
 * @typedef {{ name: string, label: string, type: string, options?: string[], value?: unknown }} Field
 */

/**
 * @param {PageContext} ctx
 * @param {string} kind
 * @param {string | number} id
 * @param {string} [label]
 */
const openButton = (ctx, kind, id, label = 'Open') =>
  `<button class="btn small" data-act="doc" data-kind="${kind}" data-id="${ctx.esc(id)}">${label}</button>`;

/**
 * The buttons that send a record for signature, with the menu of what can be done with its latest envelope.
 * @param {PageContext} ctx
 * @param {[sendItems: string, kind: string, id: string, docId?: string]} record
 */
function withSignature(ctx, [sendItems, kind, id, docId]) {
  const menu = ctx.sigMenu(kind, id, docId);
  return sendItems + (menu ? (sendItems ? '<div class="menu-sep"></div>' : '') + menu : '');
}

/** @type {(heads: string, rows: string[], empty: string) => string} */
const listOrNote = (heads, rows, empty) =>
  rows.length ? `<table><thead><tr>${heads}</tr></thead><tbody>${rows.join('')}</tbody></table>` : empty;
/** @type {(title: string, body: string) => string} */
const card = (title, body) => `<section class="card scroll"><h2>${title}</h2>${body}</section>`;
/** @type {(text: string) => string} */
const muted = (text) => `<p class="muted">${text}</p>`;

const newDocState = () => ({ minutesYear: new Date().getFullYear() });
const docState = newDocState();

/** @param {PageContext} ctx */
function documentsView(ctx) {
  const { asOfBar, data, splitView, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  const inbox = ctx.uploadInbox();
  const waiting = ctx.portalUploadsWaiting(); // files to review go to the top
  const list = [
    companyRecords(ctx),
    certificates(ctx, st),
    grantNotices(ctx, st),
    safeList(ctx, st),
    boardConsents(ctx),
    statements3921(ctx),
    agreements(ctx),
  ].join('\n  ');
  const sections = `${list}\n  ${waiting ? '' : inbox}\n  ${ctx.uploadsSection()}\n  ${ctx.signaturesSection()}`;
  return (
    `<div class="head"><h1>Documents</h1>${asOfBar()}</div>\n  ${waiting ? inbox : ''}\n  <p class="muted">Every ` +
    'document is generated from your records when you open it, so it always matches the ledger. Each opens in a ' +
    "new tab ready to print or save as PDF. They're drafts for your lawyer to review.</p>\n  " +
    splitView('documents', sections)
  );
}

/** @param {PageContext} ctx */
function companyRecords(ctx) {
  const csv = (/** @type {string} */ act, /** @type {string} */ label) =>
    `<button class="btn small" data-act="${act}">${label} (CSV)</button>`;
  const excel = (/** @type {string} */ act, /** @type {string} */ label) =>
    `<button class="btn small" data-act="${act}">${label} (Excel)</button>`;
  return (
    '<section class="card"><h2>Company records</h2><ul class="steps">\n    <li><b>Certificate of incumbency</b>' +
    `<span class="muted">Officers, directors and stockholders of record as of ${ctx.ui.asOf}. Banks and ` +
    `counterparties often ask for this.</span><span>${openButton(ctx, 'incumbency', '')}</span></li>\n    ` +
    '<li><b>Annual stockholder meeting minutes</b><span class="muted">Pre-filled with the year\'s equity activity ' +
    'for ratification.</span><form class="row" data-form="doc-minutes"><label class="asof">Year <input ' +
    `name="year" type="number" min="2000" max="2100" value="${ctx.esc(docState.minutesYear)}"></label>` +
    '<button class="btn small">Open</button></form></li>\n    <li><b>Spreadsheets</b><span class="muted">' +
    'Ownership table, stakeholder list and the full transaction ledger.</span><span class="row">' +
    `${csv('csv', 'Ownership')}${csv('sh-csv', 'Stakeholders')}${csv('ledger-csv', 'Ledger')}` +
    `${capExportButtons()}${excel('sh-xlsx', 'Stakeholders')}${excel('ledger-xlsx', 'Ledger')}</span></li>\n  ` +
    '</ul></section>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function certificates(ctx, st) {
  const { clsName, esc, holderName, num } = ctx;
  const rows = st.certs.map(
    (c) =>
      `<tr><td>${esc(c.label)}</td><td>${holderName(c.holderId)}</td><td>${clsName(c.classId)}</td>` +
      `<td class="r">${num(c.shares)}</td><td>${esc(c.date)}</td>` +
      `<td>${openButton(ctx, 'cert', c.id, 'Print certificate')}</td></tr>`,
  );
  const heads = '<th>Certificate</th><th>Holder</th><th>Class</th><th class="r">Shares</th><th>Issued</th><th></th>';
  return card('Share certificates', listOrNote(heads, rows, muted('No certificates outstanding.')));
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function grantNotices(ctx, st) {
  const { esc, holderName, num } = ctx;
  const rows = st.grants.map(
    (g) =>
      `<tr><td>${esc(g.label)}</td><td>${holderName(g.holderId)}</td><td>${esc(g.optionType)}</td>` +
      `<td class="r">${num(g.shares)}</td><td>${esc(g.date)}</td>` +
      `<td>${openButton(ctx, 'grant', g.id, 'Grant notice')}</td></tr>`,
  );
  const heads = '<th>Grant</th><th>Holder</th><th>Type</th><th class="r">Options</th><th>Granted</th><th></th>';
  return card('Option grant notices', listOrNote(heads, rows, muted('No grants.')));
}

/**
 * @param {PageContext} ctx
 * @param {DerivedState} st
 */
function safeList(ctx, st) {
  const { esc, holderName, money, rowMenu, sigCell, signSendBtn } = ctx;
  const rows = st.safes.map((s) => {
    const items = signSendBtn('safe', s.id, s.id, true);
    return (
      `<tr><td>${esc(s.label)}</td><td>${holderName(s.holderId)}</td><td class="r">${money(s.amount)}</td>` +
      `<td>${esc(s.status)}</td><td>${sigCell('safe', s.id)}</td>` +
      `<td>${openButton(ctx, 'safe', s.id, 'Terms summary')} ` +
      `${signSendBtn('safe', s.id, s.id)} ${rowMenu(s.label, withSignature(ctx, [items, 'safe', s.id]))}</td></tr>`
    );
  });
  const heads =
    '<th>Instrument</th><th>Investor</th><th class="r">Amount</th><th>Status</th><th>Signature</th>' +
    '<th><span class="sr">Actions</span></th>';
  return card('SAFEs &amp; notes', listOrNote(heads, rows, muted('None recorded.')));
}

/** @param {PageContext} ctx */
function boardConsents(ctx) {
  const { DRAFT_STATUS, drafts, esc } = ctx;
  const rows = drafts().map(
    (s) =>
      `<tr><td><a href="#/draft/${esc(s.id)}">${esc(s.name)}</a></td><td><span class="tag ${esc(s.status)}">` +
      `${DRAFT_STATUS[s.status]}</span></td><td class="r">${s.rows.length}</td>` +
      `<td>${s.rows.length ? openButton(ctx, 'consent', s.id, 'Board consent') : ''}</td></tr>`,
  );
  const note = muted('Board consents are generated for each draft set on <a href="#/issue">Issue equity</a>.');
  return card(
    'Board consents',
    listOrNote('<th>Draft set</th><th>Status</th><th class="r">Rows</th><th></th>', rows, note),
  );
}

/** @param {PageContext} ctx */
function statements3921(ctx) {
  const { data, esc, holderName, num } = ctx;
  const records = form3921(data, comp.year);
  const rows = records.map(
    (r, i) =>
      `<tr><td>${holderName(r.holderId)}</td><td>${esc(r.grantLabel)}</td><td>${esc(r.exerciseDate)}</td>` +
      `<td class="r">${num(r.shares)}</td><td>${openButton(ctx, '3921', i, 'Employee statement')}</td></tr>`,
  );
  const all = records.length
    ? '<button type="button" class="btn small" data-act="f3921-csv">All rows (CSV)</button>'
      + '<button type="button" class="btn small" data-act="f3921-xlsx">All rows (Excel)</button>'
    : '';
  const heads = '<th>Employee</th><th>Grant</th><th>Exercised</th><th class="r">Shares</th><th></th>';
  return card(
    'Form 3921 statements',
    '\n    <form class="row" data-form="comp-input"><label class="asof">Tax year <input name="year" type="number" ' +
      `min="2000" max="2100" value="${esc(comp.year)}"></label>${all}</form>\n    ` +
      listOrNote(heads, rows, muted(`No ISO exercises in ${comp.year}.`)),
  );
}

/**
 * The agreements made from templates and kept with the company.
 * @param {PageContext} ctx
 */
function agreements(ctx) {
  const { data, esc, rowMenu, selAttrs, sigCell, signSendBtn } = ctx;
  const saved = [...(data.documents || [])].sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  const rows = saved.map((d) => {
    const items = signSendBtn('template', d.templateId, d.id, true);
    const menu =
      `${withSignature(ctx, [items, 'template', d.id, d.templateId])}<a class="menu-item" role="menuitem" ` +
      `href="#/template/${esc(d.templateId)}?doc=${esc(d.id)}">Edit terms</a><div class="menu-sep"></div>` +
      `<button type="button" class="menu-item danger" role="menuitem" data-act="doc-del" data-id="${esc(d.id)}">` +
      'Delete</button>';
    return (
      `<tr${selAttrs(d.id)}><td>${esc(d.title)}</td>` +
      `<td>${esc(TEMPLATES.find((t) => t.id === d.templateId)?.name || '')}</td>` +
      `<td>${ctx.esc((d.created || '').slice(0, 10))}</td><td>${sigCell('template', d.id, d.templateId)}</td>` +
      `<td>${openButton(ctx, 'saved', d.id)} ${signSendBtn('template', d.templateId, d.id)} ` +
      `${rowMenu(d.title, menu)}</td></tr>`
    );
  });
  const heads =
    '<th>Document</th><th>Template</th><th>Created</th><th>Signature</th><th><span class="sr">Actions</span></th>';
  const note = muted('Agreements you create from <a href="#/templates">templates</a> are kept here.');
  return card('Your agreements', listOrNote(heads, rows, note));
}

/**
 * The agreement templates by category; each fills the company and a stakeholder in.
 * @param {PageContext} ctx
 */
function templatesView(ctx) {
  const { esc, query } = ctx;
  const categories = [...new Set(TEMPLATES.map((t) => t.category))];
  const chosen = query().get('category') || '';
  const list = TEMPLATES.filter((t) => !chosen || t.category === chosen);
  const tabs = categories.map(
    (c) => `<a href="#/templates?category=${encodeURIComponent(c)}" class="${c === chosen ? 'on' : ''}">${esc(c)}</a>`,
  );
  const cards = list.map(
    (t) =>
      `<a class="kpi tpl" href="#/template/${esc(t.id)}"><span>${esc(t.category)}</span><b>${esc(t.name)}</b>` +
      `<small class="muted">${esc(t.blurb)}</small></a>`,
  );
  return (
    '<div class="head"><h1>Agreement templates</h1><a class="btn" href="#/documents">Your documents</a></div>\n  ' +
    '<p class="muted">Pick a template, choose the other party from your stakeholders and set the key terms. The ' +
    'draft is filled in from your records and saved under Documents. Plain-language first drafts: have a lawyer ' +
    'review before signing.</p>\n  <nav class="tabs" aria-label="Categories"><a href="#/templates" ' +
    `class="${chosen ? '' : 'on'}">All</a>${tabs.join('')}</nav>\n  <div class="kpis">${cards.join('')}</div>\n  ` +
    '<p class="muted">Equity documents for what\'s already on record (certificates, grant notices, board consents, ' +
    'SAFE summaries, Form 3921) are on <a href="#/documents">Documents</a>.</p>'
  );
}

/**
 * One input of a template's form.
 * @param {PageContext} ctx
 * @param {Field} field the field as templates.js defines it
 * @param {{ values: Record<string, any>, prepared: boolean }} form
 */
function templateField(ctx, field, { values, prepared }) {
  const { data, esc } = ctx;
  const value = values[field.name] ?? field.value ?? (field.type === 'date' ? ctx.today() : '');
  const select = (/** @type {string} */ attrs, /** @type {string[]} */ options) =>
    `<label>${esc(field.label)}<select name="${field.name}"${attrs}>${options.join('')}</select></label>`;
  const named = (/** @type {{ id: string, name: string }} */ x) =>
    `<option value="${esc(x.id)}" ${x.id === value ? 'selected' : ''}>${esc(x.name)}</option>`;
  if (field.type === 'party') {
    return select(' required', ['<option value="">Choose…</option>', ...data.stakeholders.map(named)]);
  }
  if (field.type === 'class') return select('', data.classes.map(named));
  if (field.type === 'select') {
    const option = (/** @type {string} */ o) => `<option ${o === value ? 'selected' : ''}>${esc(o)}</option>`;
    return select('', (field.options || []).map(option));
  }
  const wide = prepared && field.name === 'restrictions' ? ' style="grid-column: 1 / -1"' : '';
  const type = field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text';
  const limits = field.type === 'number' ? 'step="any" min="0"' : '';
  return (
    `<label${wide}>${esc(field.label)}<input name="${field.name}" type="${type}" ${limits} ` +
    `value="${esc(value)}" required></label>`
  );
}

/**
 * The election prepared from an issuance in the ledger, when one is asked for.
 * ?tx= (the Prepare 83(b) button) starts it; an election already made keeps its issuance.
 * @param {PageContext} ctx
 * @param {string} id the template
 * @param {SavedDocument | undefined} existing the saved document being edited, if any
 */
function preparedElection(ctx, id, existing) {
  const txId = existing?.values?.txId || ctx.query().get('tx');
  const wanted = id === 'election83b' && !!txId;
  const prepared = wanted ? prepareElection(ctx.data, txId, ctx.ui.asOf) : null;
  const gone = id === 'election83b' && !existing && !!ctx.query().get('tx') && !prepared;
  return { prepared, gone };
}

/**
 * @param {PageContext} ctx
 * @param {string} id
 */
function templateView(ctx, id) {
  const { data, esc } = ctx;
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return '<p>Template not found. <a href="#/templates">All templates</a></p>';
  const docId = ctx.query().get('doc');
  const existing = (data.documents || []).find((d) => d.id === docId);
  const { prepared: prep, gone } = preparedElection(ctx, id, existing);
  if (gone) {
    return (
      '<p>An election can no longer be prepared for this issuance: its deadline has passed, or it is already ' +
      'recorded. <a href="#/manage?tab=83b">83(b) elections</a></p>'
    );
  }
  const values = /** @type {Record<string, any>} */ (existing ? existing.values : prep ? prep.values : {});
  const fields = t.fields.map((/** @type {Field} */ f) => templateField(ctx, f, { values, prepared: !!prep }));
  const check = () =>
    `<section class="card"><h2>Check before you create it</h2><p>${
      existing
        ? 'Compare the form with the signed ' + 'agreement.'
        : 'Filled in from the ledger. Compare it with the signed agreement.'
    } Once it is mailed, the ` +
    `election generally can't be undone.</p><ul>${(prep?.notes || []).map((x) => `<li>${esc(x)}</li>`).join('')}` +
    '</ul></section>';
  const hidden = values.txId ? `<input type="hidden" name="txId" value="${esc(values.txId)}">` : '';
  const addParty = '<p class="muted">Add the other party on <a href="#/stakeholders">Stakeholders</a> first.</p>';
  return (
    `<div class="head"><h1>${esc(t.name)}</h1><span class="tag">${esc(t.category)}</span></div>\n  ` +
    `<p class="muted"><a href="#/templates">‹ All templates</a> · ${esc(t.blurb)}</p>\n  ${prep ? check() : ''}\n  ` +
    `<section class="card"><form class="grid-form" data-form="tpl" data-id="${esc(t.id)}" ` +
    `data-doc="${existing ? esc(existing.id) : ''}">${hidden}${fields.join('')}<button class="btn primary">` +
    `${existing ? 'Save and open' : 'Create and open'}</button></form>\n  ` +
    `${data.stakeholders.length ? '' : addParty}</section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
async function onDocumentDelete(ctx, button) {
  if (!(await ctx.sure('Delete this document?'))) return;
  ctx.data.documents = (ctx.data.documents || []).filter((d) => d.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveMinutesYear(ctx, { fields }) {
  docState.minutesYear = Number(fields.year);
  ctx.openDoc('minutes', fields.year);
  return false;
}

/**
 * Creates or updates a saved agreement from its template's form, and opens it.
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveTemplateDocument(ctx, { form, fields }) {
  const { data } = ctx;
  const t = TEMPLATES.find((x) => x.id === form.dataset.id);
  if (!t) return false;
  const docs = data.documents || (data.documents = []);
  const party = data.stakeholders.find((s) => s.id === fields.party)?.name;
  const title = t.name + (party ? ' · ' + party : '');
  let doc = docs.find((x) => x.id === form.dataset.doc);
  if (doc) Object.assign(doc, { values: fields, title, updated: new Date().toISOString() });
  else {
    doc = { id: uid('doc'), templateId: t.id, title, values: fields, created: new Date().toISOString() };
    docs.push(doc);
  }
  ctx.save();
  ctx.showHtml(renderTemplate(data, t, fields), doc.title);
  ctx.go(fields.txId ? 'manage?tab=83b' : 'documents');
  return false;
}

/**
 * Documents and agreement templates.
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function documentFeature(ctx) {
  return {
    reset: () => {
      Object.assign(docState, newDocState());
    },
    pages: {
      documents: () => documentsView(ctx),
      templates: () => templatesView(ctx),
      template: (id) => templateView(ctx, id),
    },
    parents: { template: 'templates' },
    nav: [
      { group: 'Documents', page: 'documents', label: 'Documents', after: null },
      { group: 'Documents', page: 'templates', label: 'Agreement templates', after: 'packages' },
    ],
    actions: {
      'doc-del': (button) => onDocumentDelete(ctx, button),
    },
    forms: {
      'doc-minutes': (submission) => saveMinutesYear(ctx, submission),
      tpl: (submission) => saveTemplateDocument(ctx, submission),
    },
  };
}
