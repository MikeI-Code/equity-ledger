// @ts-check
// Documents > Word templates: a company uploads its own Word files with {{fields}}, checks them, and makes documents
// from them for one record or many, to download or to send for signature after a preview.
import { uid } from './model.js';
import { canWrite } from './store.js';
import { sha256Hex, saveBlob } from './docStore.js';
import { sendForSignature } from './signing.js';
import { applySignuDoc } from './esign.js';
import { wordStore } from './wordStore.js';
import { inspectTemplate, makeDocument } from './wordDocs.js';
import { fieldsFor, recordsFor, PURPOSES } from './wordFields.js';
import { writeOfficeZip, zipName, OFFICE_LIMITS } from './officeZip.js';
import { bulkDocuments, zipOfPdfs } from './wordBulk.js';
import { once } from './formKit.js';
import { sayWhenSaved } from './saveOutcome.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./types.js').WordTemplate} WordTemplate */
/** @typedef {import('./wordDocs.js').Made} Made */
/** @typedef {{ made: Made, recordId: string, templateId: string, versionId: string, purpose: string }} Result */
/**
 * @typedef {object} State
 * @property {{ name: string, problems: string[] } | null} refused the last upload that could not be used
 * @property {Result[]} results the documents made last
 * @property {number} preview the result shown, or -1
 * @property {string} error
 */

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const newState = () => /** @type {State} */ ({ refused: null, results: [], preview: -1, error: '' });
let state = newState();

const list = (/** @type {PageContext} */ ctx, /** @type {string[]} */ items) =>
  `<ul>${items.map((item) => `<li>${ctx.esc(item)}</li>`).join('')}</ul>`;
const templates = (/** @type {PageContext} */ ctx) => ctx.data.wordTemplates || [];
const latest = (/** @type {WordTemplate} */ t) => t.versions[t.versions.length - 1];
const fileBase = (/** @type {string} */ name) => zipName(1, name, 'docx').slice('001 - '.length);

// ---------- the list and upload ----------
function uploadCard(/** @type {PageContext} */ ctx) {
  if (!canWrite()) return '';
  const options = Object.entries(PURPOSES).map(([id, p]) => `<option value="${id}">${p.label}</option>`);
  const existing = templates(ctx).filter((t) => !t.retired)
    .map((t) => `<option value="${ctx.esc(t.id)}">New version of ${ctx.esc(t.name)}</option>`);
  const refused = state.refused
    ? `<div role="alert"><p class="error">${ctx.esc(state.refused.name)} was not saved:</p>`
      + `${list(ctx, state.refused.problems)}</div>` : '';
  return `<section class="card"><h2>Upload a template</h2>
  <p class="muted">A Word file (.docx) with fields written as {{name}}, for example {{holder.name}}. The fields you
  can use are listed below. Upload your lawyer's wording as it is: the app fills the fields and adds no wording of its
  own.</p>${refused}
  <form class="grid-form" data-form="word-upload">
  <label>Name<input name="name" type="text" placeholder="Option agreement" maxlength="120"></label>
  <label>What it is for<select name="purpose">${options.join('')}</select></label>
  <label>Save as<select name="templateId"><option value="">A new template</option>${existing.join('')}</select></label>
  <label>Word file<input name="file" type="file" accept=".docx" required></label>
  <button class="btn primary">Check and save</button></form></section>`;
}

function fieldsCard(/** @type {PageContext} */ ctx) {
  const groups = Object.entries(PURPOSES).map(([id, purpose]) => `<details><summary>${purpose.label}</summary><table>
  <thead><tr><th>Write this</th><th>You get</th></tr></thead><tbody>${fieldsFor(id).map((f) =>
    `<tr><td><code>{{${f.name}}}</code></td><td>${ctx.esc(f.label)}</td></tr>`).join('')}</tbody></table></details>`);
  return `<section class="card"><h2>Fields you can use</h2><p class="muted">For a vesting table, make one table row
  with the vesting fields in it. The row repeats once for each vesting date.</p>${groups.join('')}</section>`;
}

function templateRows(/** @type {PageContext} */ ctx) {
  return templates(ctx).map((t) => {
    const version = latest(t);
    const retire = canWrite()
      ? `<button type="button" class="btn small ghost" data-act="word-retire" data-id="${ctx.esc(t.id)}">`
        + `${t.retired ? 'Restore' : 'Retire'}</button>` : '';
    const use = t.retired ? '<span class="tag">Retired</span>'
      : `<a class="btn small primary" href="#/word-template/${ctx.esc(t.id)}">Use</a>`;
    return `<tr><td>${ctx.esc(t.name)}</td><td>${ctx.esc(PURPOSES[t.purpose]?.label || t.purpose)}</td>`
      + `<td>${ctx.esc(version.number)}</td><td>${ctx.esc(version.at.slice(0, 10))} ${ctx.esc(version.by || '')}</td>`
      + `<td>${use} <button type="button" class="btn small" data-act="word-original" data-id="${ctx.esc(t.id)}">`
      + `Download</button> ${retire}</td></tr>`;
  }).join('');
}

function sentRows(/** @type {PageContext} */ ctx) {
  return (ctx.data.wordDocuments || []).map((d) => {
    const key = `word-${d.purpose}`;
    const menu = ctx.sigMenu('template', d.id, key);
    return `<tr><td>${ctx.esc(d.title)}</td><td>${ctx.esc(d.created.slice(0, 10))}</td>`
      + `<td>${ctx.sigCell('template', d.id, key)}</td><td>`
      + `<button type="button" class="btn small" data-act="word-again" data-id="${ctx.esc(d.id)}">Word copy</button> `
      + `${menu ? ctx.rowMenu(d.title, menu) : ''}</td></tr>`;
  }).join('');
}

function listView(/** @type {PageContext} */ ctx) {
  const rows = templateRows(ctx);
  const sent = sentRows(ctx);
  const table = rows
    ? `<table><thead><tr><th>Name</th><th>For</th><th>Version</th><th>Uploaded</th><th>
      <span class="sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table>`
    : '<p class="muted">No templates yet.</p>';
  const sentCard = sent
    ? `<section class="card scroll"><h2>Sent for signature</h2><table><thead><tr><th>Document</th><th>Sent</th>
      <th>Signature</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${sent}</tbody></table></section>`
    : '';
  return `<div class="head"><h1>Word templates</h1><a class="btn" href="#/documents">Documents</a></div>
  <section class="card scroll"><h2>Your templates</h2>${table}</section>${uploadCard(ctx)}${sentCard}
  <section class="card"><h2>Download many at once</h2><p class="muted">The app's own drafts as PDF files in one ZIP,
  as your records stand today.</p><p class="row">
  <button type="button" class="btn small" data-act="word-bulk" data-kind="grants">Option grant notices</button>
  <button type="button" class="btn small" data-act="word-bulk" data-kind="certificates">Share certificates</button>
  </p></section>${fieldsCard(ctx)}`;
}

// ---------- making documents ----------
function resultCard(/** @type {PageContext} */ ctx, /** @type {Result} */ result, /** @type {number} */ index) {
  const { made } = result;
  if (made.missing.length) {
    const known = fieldsFor(result.purpose);
    const names = made.missing.map((name) => known.find((f) => f.name === name)?.label || name);
    return `<section class="card"><h3>${ctx.esc(made.title)}</h3><p class="error">Not made. Fill these in first:</p>`
      + `${list(ctx, names)}</section>`;
  }
  return `<section class="card"><h3>${ctx.esc(made.title)}</h3><p class="row">
  <button type="button" class="btn small primary" data-act="word-preview" data-index="${index}">Preview</button>
  <button type="button" class="btn small" data-act="word-download" data-index="${index}">Download Word file</button>
  </p>${index === state.preview ? previewOf(ctx, result, index) : ''}</section>`;
}

function previewOf(/** @type {PageContext} */ ctx, /** @type {Result} */ result, /** @type {number} */ index) {
  const { made } = result;
  const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(made.html)?.[1]
    .replace(/<p class="noprint">[\s\S]*?<\/p>/, '') || '';
  const lost = made.warnings.length ? `<p>Not carried over:</p>${list(ctx, made.warnings)}` : '';
  const send = made.blockers.length
    ? `<div role="alert"><p class="error">This cannot be signed in the app. Download the Word file instead.</p>`
      + `${list(ctx, made.blockers)}</div>`
    : canWrite() ? `<p class="row">
      <button type="button" class="btn small primary" data-act="word-send" data-index="${index}">Send for signature
      </button> <button type="button" class="btn small" data-act="word-send" data-delivery="embedded"
      data-index="${index}">Sign here, on this screen</button></p>` : '';
  return `<p class="muted"><b>This is the copy that would be signed. Its layout is simplified:</b> the wording comes
  from your template, but fonts, spacing, indents and page breaks differ from Word. A signature page for
  ${PURPOSES[result.purpose].signers} is added at the end. Read it before you send it.</p>${lost}${send}
  <div class="doc-preview">${body}</div>`;
}

function useView(/** @type {PageContext} */ ctx, /** @type {string} */ id) {
  const t = templates(ctx).find((x) => x.id === id);
  if (!t || t.retired) return '<p>Template not found. <a href="#/word-templates">All templates</a></p>';
  const records = recordsFor(ctx.data, t.purpose, ctx.today());
  const exercise = t.purpose === 'exercise_agreement'
    ? `<label>Exercise date<input name="date" type="date" value="${ctx.today()}" required></label>
    <label>Shares being exercised<input name="shares" type="number" min="1" step="1" required></label>` : '';
  const boxes = records.map((r) => `<label class="check"><input type="checkbox" name="record" `
    + `value="${ctx.esc(r.id)}"> ${ctx.esc(r.title)}</label>`).join('');
  const results = state.results.filter((r) => r.templateId === id);
  const all = results.filter((r) => r.made.docx).length > 1
    ? '<p><button type="button" class="btn" data-act="word-zip">Download all as ZIP</button></p>' : '';
  return `<div class="head"><h1>${ctx.esc(t.name)}</h1><span class="tag">${ctx.esc(PURPOSES[t.purpose].label)}</span>
  </div><p class="muted"><a href="#/word-templates">‹ Word templates</a> · version ${ctx.esc(latest(t).number)}</p>
  <section class="card"><form class="grid-form" data-form="word-make" data-id="${ctx.esc(t.id)}">
  <fieldset><legend>Make it for</legend>${boxes || '<p class="muted">Nothing on record to fill it for yet.</p>'}
  </fieldset>${exercise}<button class="btn primary">Make documents</button></form>
  ${state.error ? `<p class="error" role="alert">${ctx.esc(state.error)}</p>` : ''}</section>
  ${all}${state.results.map((r, i) => (r.templateId === id ? resultCard(ctx, r, i) : '')).join('')}`;
}

// ---------- actions ----------
/** Saves an uploaded file as a new template or a new version, if it can be used. */
async function upload(/** @type {PageContext} */ ctx, /** @type {Submission} */ { form, fields, error }) {
  const file = /** @type {File | string | null} */ (new FormData(form).get('file'));
  if (!canWrite()) return error('You have view-only access to this company.');
  if (!file || typeof file === 'string' || !file.size) return error('Choose a .docx file.');
  if (file.size > OFFICE_LIMITS.maxFileBytes) return error('The file is larger than 5 MB.');
  const previous = templates(ctx).find((t) => t.id === fields.templateId);
  const purpose = previous?.purpose || fields.purpose;
  if (!PURPOSES[purpose]) return error('Choose what the template is for.');
  const name = previous?.name || (fields.name || '').trim() || file.name.replace(/\.docx$/i, '');
  state = newState();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const inspection = await inspectTemplate(bytes, purpose);
    if (inspection.problems.length) {
      state.refused = { name: file.name, problems: inspection.problems };
      return ctx.render();
    }
    const id = uid('wf');
    await wordStore(ctx.user.email).put(id, bytes);
    const version = {
      id, number: previous ? latest(previous).number + 1 : 1, fileName: file.name, size: bytes.length,
      sha256: await sha256Hex(bytes), fields: inspection.fields, at: new Date().toISOString(), by: ctx.user.email,
    };
    const known = ctx.data.wordTemplates || (ctx.data.wordTemplates = []);
    const target = known.find((t) => t.id === previous?.id);
    if (target) target.versions.push(version);
    else known.push({ id: uid('wt'), name, purpose, versions: [version] });
    ctx.save();
    ctx.render();
    const unsignable = inspection.blockers.length
      ? ' It can be downloaded but not signed in the app; open it to see why.' : '';
    await sayWhenSaved(ctx, `Saved ${name}, version ${version.number}.${unsignable}`);
  } catch (e) {
    state.refused = { name: file.name, problems: [e instanceof Error ? e.message : String(e)] };
    ctx.render();
  }
}

async function make(/** @type {PageContext} */ ctx, /** @type {Submission} */ { form, fields, error }) {
  const template = templates(ctx).find((t) => t.id === form.dataset.id);
  const chosen = new FormData(form).getAll('record').map(String);
  if (!template) return;
  if (!chosen.length) return error('Tick at least one.');
  state = newState();
  const version = latest(template);
  try {
    const bytes = await wordStore(ctx.user.email).get(version.id);
    for (const recordId of chosen) {
      const made = await makeDocument(ctx.data, bytes, {
        purpose: template.purpose, recordId, today: ctx.today(), inputs: { date: fields.date, shares: fields.shares },
      });
      state.results.push({ made, recordId, templateId: template.id, versionId: version.id, purpose: template.purpose });
    }
  } catch (e) {
    state.error = e instanceof Error ? e.message : String(e);
  }
  ctx.render();
}

const download = (/** @type {Uint8Array} */ bytes, /** @type {string} */ name, /** @type {string} */ type) =>
  saveBlob(new Blob([bytes.slice()], { type }), name);

async function downloadOriginal(/** @type {PageContext} */ ctx, /** @type {string} */ id) {
  const template = templates(ctx).find((t) => t.id === id);
  if (!template) return;
  const bytes = await wordStore(ctx.user.email).get(latest(template).id);
  download(bytes, fileBase(template.name), DOCX);
}

/** The Word file of a sent document, made again from the version and values it was sent with. */
async function downloadAgain(/** @type {PageContext} */ ctx, /** @type {string} */ id) {
  const sent = (ctx.data.wordDocuments || []).find((d) => d.id === id);
  if (!sent) return;
  const bytes = await wordStore(ctx.user.email).get(sent.versionId);
  const made = await makeDocument(ctx.data, bytes, {
    purpose: sent.purpose, recordId: sent.recordId, today: ctx.today(), frozen: sent,
  });
  if (made.docx) download(made.docx, fileBase(sent.title), DOCX);
}

function onDownloadAll(/** @type {PageContext} */ ctx) {
  const made = state.results.filter((r) => r.made.docx);
  const files = Object.fromEntries(made.map((r, i) =>
    [zipName(i + 1, r.made.title, 'docx'), /** @type {Uint8Array} */ (r.made.docx)]));
  download(writeOfficeZip(files), `documents-${ctx.today()}.zip`, 'application/zip');
}

async function downloadBulk(/** @type {PageContext} */ ctx, /** @type {string} */ kind) {
  const documents = bulkDocuments(ctx.data, kind === 'grants' ? 'grants' : 'certificates', ctx.today());
  if (!documents.length) return ctx.toast('There is nothing of that kind on record.', 'info');
  download(await zipOfPdfs(documents), `${kind}-${ctx.today()}.zip`, 'application/zip');
}

/** The same document sent again is the same record, so that a retry cannot make a second envelope. */
async function documentId(/** @type {Result} */ result) {
  const content = JSON.stringify([result.versionId, result.recordId, result.made.values, result.made.schedule]);
  return `wd_${(await sha256Hex(new TextEncoder().encode(content))).slice(0, 24)}`;
}

/** Whether an envelope for this very document is still open or has been completed. */
function alreadyOut(/** @type {PageContext} */ ctx, /** @type {string} */ id, /** @type {string} */ purpose) {
  const envelope = ctx.sigFor('template', id, `word-${purpose}`);
  return !!envelope && !['declined', 'voided', 'expired'].includes(envelope.status);
}

async function onSend(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const result = state.results[Number(button.dataset.index)];
  if (!result || result.made.blockers.length || result.made.missing.length) return;
  if (!canWrite()) return ctx.toast('You have view-only access to this company.', 'error');
  const { made, purpose } = result;
  const delivery = button.dataset.delivery === 'embedded' ? 'embedded' : 'email';
  if (!(await ctx.sure(`Send "${made.title}" for signature? Have you read the preview?`))) return;
  const id = await documentId(result);
  if (alreadyOut(ctx, id, purpose)) return ctx.toast('This document is already out for signature.', 'info');
  await once(`word-send:${id}`, async () => {
    try {
      const sent = await sendForSignature(ctx.data, {
        kind: 'template', docId: `word-${purpose}`, recordId: id, html: made.html, title: made.title,
        parties: { party: made.holderId }, delivery,
      });
      const data = ctx.data; // read again: it may have been reloaded while sending
      applySignuDoc(data, sent.envelope);
      const known = data.wordDocuments || (data.wordDocuments = []);
      if (!known.some((d) => d.id === id)) {
        known.push({
          id, templateId: result.templateId, versionId: result.versionId, purpose, recordId: result.recordId,
          holderId: made.holderId, title: made.title, values: made.values, schedule: made.schedule,
          created: new Date().toISOString(), by: ctx.user.email,
        });
      }
      ctx.save();
      await sayWhenSaved(ctx, `Sent "${made.title}" for signature.`, { already: 'The document was sent.' });
    } catch (e) {
      ctx.toast(`Not sent: ${e instanceof Error ? e.message : e}`, 'error');
    }
    ctx.render();
  });
}

async function onRetire(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  const id = button.dataset.id || '';
  const found = templates(ctx).find((t) => t.id === id);
  if (!canWrite() || !found) return;
  if (!found.retired && !(await ctx.sure(`Retire ${found.name}? Documents already sent stay as they are.`))) return;
  const template = templates(ctx).find((t) => t.id === id);
  if (!template) return;
  template.retired = !template.retired;
  ctx.save();
  ctx.render();
}

/** Says why a download did not happen. */
const attempt = (/** @type {PageContext} */ ctx, /** @type {() => Promise<unknown>} */ task) =>
  task().catch((e) => ctx.toast(e instanceof Error ? e.message : String(e), 'error'));

function onPreview(/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) {
  state.preview = Number(button.dataset.index);
  ctx.render();
}
function onDownload(/** @type {HTMLElement} */ button) {
  const result = state.results[Number(button.dataset.index)];
  if (result?.made.docx) download(result.made.docx, fileBase(result.made.title), DOCX);
}
const onOriginal = (/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) =>
  attempt(ctx, () => downloadOriginal(ctx, button.dataset.id || ''));
const onAgain = (/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) =>
  attempt(ctx, () => downloadAgain(ctx, button.dataset.id || ''));
const onBulk = (/** @type {PageContext} */ ctx, /** @type {HTMLElement} */ button) =>
  attempt(ctx, () => downloadBulk(ctx, button.dataset.kind || ''));

async function saveUpload(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  await upload(ctx, submission);
  return false; // the page is redrawn and the outcome said by upload itself
}
async function submitMake(/** @type {PageContext} */ ctx, /** @type {Submission} */ submission) {
  await make(ctx, submission);
  return false;
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function wordTemplateFeature(ctx) {
  return {
    reset: () => {
      state = newState();
    },
    pages: {
      'word-templates': () => listView(ctx),
      'word-template': (id) => useView(ctx, id),
    },
    parents: { 'word-template': 'word-templates' },
    nav: [{ group: 'Documents', page: 'word-templates', label: 'Word templates', after: 'packages' }],
    actions: {
      'word-preview': (button) => onPreview(ctx, button),
      'word-download': (button) => onDownload(button),
      'word-zip': () => onDownloadAll(ctx),
      'word-original': (button) => onOriginal(ctx, button),
      'word-again': (button) => onAgain(ctx, button),
      'word-bulk': (button) => onBulk(ctx, button),
      'word-send': (button) => onSend(ctx, button),
      'word-retire': (button) => onRetire(ctx, button),
    },
    forms: {
      'word-upload': (submission) => saveUpload(ctx, submission),
      'word-make': (submission) => submitMake(ctx, submission),
    },
  };
}
