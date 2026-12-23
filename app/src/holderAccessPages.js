// @ts-check
// Holder views: what an administrator lets people see in the holder portal. The price range of the value view is
// kept with the company and reaches holders when published. Cap table levels and beneficiaries live on the server,
// so they need a signed-in owner or admin; a level applies to the holder's next request.

import { valueRange } from './holderValue.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./pageContext.js').AppEvent} AppEvent */
/** @typedef {import('./registry.js').Submission} Submission */

const LEVELS = [
  ['none', 'No cap table: only their own holdings, with no percentages'],
  ['own', 'Own: their holdings and their own percentages'],
  ['summary', 'Summary: totals by share class'],
  ['full', 'Full: every holder by name'],
];

/** @typedef {{ company: string, levels: Record<string, string>, beneficiaries: number, error: string }} Loaded */

/** @type {{ loaded: Loaded | null, loading: string }} */
const page = { loaded: null, loading: '' };

const companyId = () => String(/** @type {any} */ (globalThis).EQUITY_COMPANY_ID || '');

/**
 * @param {string} path
 * @param {object} [body]
 */
async function call(path, body) {
  const api = /** @type {any} */ (globalThis).EQUITY_PORTAL_API || '/api/portal';
  const res = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers: { 'x-company-id': companyId(), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const out = await res.json().catch(() => ({}));
    throw new Error(out?.error?.message || `The request failed (${res.status}).`);
  }
  return res;
}

/** @param {PageContext} ctx */
async function load(ctx) {
  const company = companyId();
  page.loading = company;
  /** @type {Loaded} */
  let loaded;
  try {
    const out = await (await call('/admin/holder-settings')).json();
    loaded = { company, levels: out.levels, beneficiaries: out.beneficiaries, error: '' };
  } catch (e) {
    loaded = { company, levels: {}, beneficiaries: 0, error: /** @type {Error} */ (e).message };
  }
  // another company may have been opened while the server was answering
  if (company !== companyId() || page.loading !== company) return;
  page.loaded = loaded;
  page.loading = '';
  if (ctx.route()[0] === 'holder-access') ctx.render();
}

/** @param {PageContext} ctx */
function valueCard(ctx) {
  const { data, esc } = ctx;
  const range = valueRange(data.holderValueView);
  return `<section class="card"><h2>Value view</h2>
  <p class="muted">Holders move a price slider and see the value, exercise cost and gain before tax of their own
  shares and awards, labelled as an illustration and not a valuation. It is off until you turn it on. Choose a range
  you are comfortable showing, then publish on the <a href="#/portal">Holder portal</a> page.</p>
  <form class="grid-form" data-form="holder-value">
    <label class="check"><input type="checkbox" name="on" ${range ? 'checked' : ''}> Show the value view</label>
    <label>Lowest price per common share
      <input name="min" type="number" min="0" step="any" value="${esc(range?.min ?? '')}"></label>
    <label>Highest price per common share
      <input name="max" type="number" min="0" step="any" value="${esc(range?.max ?? '')}"></label>
    <button class="btn primary">Save</button></form></section>`;
}

/**
 * @param {PageContext} ctx
 * @param {Loaded} loaded
 */
function levelRows(ctx, loaded) {
  const { data, esc } = ctx;
  return data.stakeholders.filter((s) => s.email || loaded.levels[s.id]).map((s) => {
    const level = loaded.levels[s.id] || 'own';
    const options = LEVELS.map(([value, label]) => (
      `<option value="${value}" ${value === level ? 'selected' : ''}>${esc(label)}</option>`)).join('');
    return `<tr><td>${esc(s.name)}</td><td>${esc(s.relationship || '')}</td><td><select data-holder-level="${esc(s.id)}"
      aria-label="Cap table access for ${esc(s.name)}">${options}</select></td></tr>`;
  }).join('');
}

/** @param {PageContext} ctx */
function serverCards(ctx) {
  if (!companyId()) {
    return '<section class="card"><h2>Cap table access and beneficiaries</h2><p class="muted">These need company '
      + 'accounts on a server. Without them each holder sees only their own holdings and percentages.</p></section>';
  }
  if (page.loaded?.company !== companyId()) {
    if (page.loading !== companyId()) void load(ctx);
    return '<section class="card"><p class="muted">Loading…</p></section>';
  }
  const loaded = /** @type {Loaded} */ (page.loaded);
  if (loaded.error) return `<section class="card"><p class="error" role="alert">${ctx.esc(loaded.error)}</p></section>`;
  const rows = levelRows(ctx, loaded);
  return `<section class="card scroll"><h2>Cap table access</h2>
  <p class="muted">What each person may see of the cap table. A change applies the next time they open or refresh their
  page; nothing needs publishing. Summary and full show today's records, including entries you have not published.
  Full shows other holders' names and holdings, so give it only to someone entitled to them.</p>
  ${rows ? '<table><thead><tr><th>Person</th><th>Relationship</th><th>Sees</th></tr></thead>'
    + `<tbody>${rows}</tbody></table>`
    : '<p class="muted">Add an email address to a person to set their access.</p>'}</section>
  <section class="card"><h2>Beneficiaries</h2><p class="muted">Holders may name beneficiaries on their own page. They
  are stored encrypted, and every export is recorded. ${ctx.num(loaded.beneficiaries)} people have named one.</p>
  <button class="btn" data-act="holder-beneficiaries" ${loaded.beneficiaries ? '' : 'disabled'}>Export (CSV)</button>
  </section>`;
}

/** @param {PageContext} ctx */
function holderAccessView(ctx) {
  return `<div class="head"><h1>Holder views</h1></div>${valueCard(ctx)}${serverCards(ctx)}`;
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveValueView(ctx, { fields, error }) {
  const data = ctx.data;
  if (!fields.on) {
    delete data.holderValueView;
    ctx.save();
    return true;
  }
  const number = (/** @type {string} */ text) => (String(text).trim() === '' ? Number.NaN : Number(text));
  const range = valueRange({ min: number(fields.min), max: number(fields.max) });
  if (!range) {
    error('Give a lowest price of zero or more and a higher highest price.');
    return false;
  }
  data.holderValueView = range;
  ctx.save();
  return true;
}

/** @param {PageContext} ctx */
async function onExportBeneficiaries(ctx) {
  const company = companyId();
  try {
    const csv = await (await call('/admin/holder-beneficiaries')).text();
    if (company === companyId()) ctx.download('beneficiaries.csv', csv, 'text/csv');
  } catch (e) {
    ctx.toast(/** @type {Error} */ (e).message, 'error');
  }
}

/**
 * @param {PageContext} ctx
 * @param {AppEvent} event
 */
async function onLevelChange(ctx, event) {
  const holderId = event.target.dataset?.holderLevel;
  if (!holderId) return;
  const company = companyId();
  const level = event.target.value;
  try {
    await call('/admin/holder-settings', { holderId, level });
    const loaded = /** @type {Loaded | null} */ (page.loaded);
    if (loaded?.company === company) loaded.levels[holderId] = level;
    ctx.toast('Cap table access saved.');
  } catch (e) {
    ctx.toast(/** @type {Error} */ (e).message, 'error');
    // show what the server holds, not what was picked
    page.loaded = null;
    ctx.render();
  }
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function holderAccessFeature(ctx) {
  return {
    reset: () => {
      page.loaded = null;
      page.loading = '';
    },
    pages: { 'holder-access': () => holderAccessView(ctx) },
    nav: [{ group: 'Documents', page: 'holder-access', label: 'Holder views', after: 'portal' }],
    actions: {
      'holder-beneficiaries': () => onExportBeneficiaries(ctx),
    },
    forms: {
      'holder-value': (submission) => saveValueView(ctx, submission),
    },
    saved: { 'holder-value': 'Saved. Publish on the Holder portal page to show holders.' },
    listeners: { change: (event) => void onLevelChange(ctx, event) },
  };
}
