// @ts-check
// The API keys page: owners and admins make and revoke keys for the read API (API.md). The server decides
// everything; a new key is kept only on screen until the page is left.
import * as store from './store.js';
import { AREAS } from './accessModel.js';
import {
  escapeHtml as esc, input, checkbox, problemBox, keepDraft, forgetDraft, formValues, text, list, once,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, any>} Row */

const KEY = 'api-key';
const AREA_IDS = ['captable', 'people', 'awards', 'exercises', 'fundraising', 'valuation', 'settings', 'reports'];
const EMPTY = () => ({ companyId: '', keys: /** @type {Row | null} */ (null), fresh: '' });
let state = EMPTY();
/** @type {PageContext} */
let ctx;

/** The open company when this server has accounts and the signed-in person manages it. */
function managed() {
  const company = /** @type {any} */ (store.serverMode() ? store.currentCompany() : null);
  return company && ['owner', 'admin'].includes(company.role) ? company : null;
}

const request = (/** @type {string} */ method, /** @type {string} */ path,
  /** @type {object|undefined} */ body = undefined) => (
  /** @type {Promise<any>} */ (store.companyRequest(method, state.companyId, path, body))
);

async function load() {
  const at = state;
  try {
    const { keys } = await request('GET', '/api-keys');
    at.keys = { list: keys };
  } catch (e) {
    at.keys = { error: /** @type {Error} */ (e).message };
  }
  if (at === state) ctx.render();
}

const areas = (/** @type {Row} */ key) => Object.keys(key.permissions).map((a) => AREAS[a]?.label || a).join(', ');
const when = (/** @type {number | null} */ at) => (at ? new Date(at).toISOString().slice(0, 10) : '');

function keyRow(/** @type {Row} */ k) {
  const limit = [...k.departments, ...k.costCenters].join(', ');
  const revoke = k.status === 'active'
    ? `<button type="button" class="btn small" data-act="api-key-revoke" data-id="${esc(k.id)}">Revoke</button>` : '';
  return `<tr><td>${esc(k.name)}<div class="muted">${esc(k.hint)}</div></td>
    <td>${esc(areas(k))}${k.drafts ? '; stages drafts' : ''}
      ${limit ? `<div class="muted">Only: ${esc(limit)}</div>` : ''}</td>
    <td>${esc(k.status)}</td><td>${when(k.expiresAt) || 'Never'}</td>
    <td>${when(k.lastUsedAt) || 'Not used'}</td><td>${esc(k.email)}</td><td class="r">${revoke}</td></tr>`;
}

function keyTable() {
  const keys = /** @type {Row} */ (state.keys);
  if (keys.error) return `<p class="error" role="alert">${esc(keys.error)}</p>`;
  if (!keys.list) return '<p class="muted">Loading…</p>';
  if (!keys.list.length) return '<p class="muted">No keys yet.</p>';
  return `<table><thead><tr><th>Name</th><th>May read</th><th>Status</th><th>Expires</th><th>Last used</th>
    <th>Made by</th><th></th></tr></thead><tbody>${keys.list.map(keyRow).join('')}</tbody></table>`;
}

function form() {
  const boxes = AREA_IDS.map((id) => checkbox(KEY, 'area', esc(AREAS[id].label), { value: id })).join('');
  return `<form class="grid-form" data-form="api-key">
    ${input(KEY, 'name', 'Name', { attrs: 'required maxlength="80"', hint: 'the system it is for' })}
    <fieldset><legend>May read</legend>${boxes}
      <p class="muted">Without Valuation, reports and transactions leave out fair market values.</p></fieldset>
    ${input(KEY, 'departments', 'Only these departments', { hint: 'optional, comma separated' })}
    ${input(KEY, 'costCenters', 'Only these cost centres', { hint: 'optional, comma separated' })}
    ${input(KEY, 'days', 'Expires after (days)', { type: 'number', value: 90, attrs: 'min="1" max="365"' })}
    ${checkbox(KEY, 'drafts', 'May also stage drafts for a person to accept')}
    ${problemBox(KEY)}<button class="btn primary" type="submit">Create key</button></form>`;
}

function page() {
  const company = managed();
  if (!company) {
    return `<div class="head"><h1>API keys</h1></div><section class="card narrow"><p class="muted">API keys need
      company accounts on a server, and an owner or admin.</p></section>`;
  }
  if (state.companyId !== company.id) state = { ...EMPTY(), companyId: company.id };
  if (!state.keys) {
    state.keys = {};
    load();
  }
  const fresh = state.fresh ? `<p class="notice" role="status">Copy this key now. It is not shown again.
    <code>${esc(state.fresh)}</code></p>` : '';
  return `<div class="head"><h1>API keys</h1></div>${fresh}
  <section class="card"><h2>Keys</h2>${keyTable()}</section>
  <section class="card narrow"><h2>New key</h2>
    <p class="muted">A key lets another system read this company's records through <code>/api/v1</code>. It can never
    change the cap table. It stops working when the person who made it stops being an owner or admin.</p>
    ${form()}</section>`;
}

const units = (/** @type {string} */ words) => words.split(',').map((w) => w.trim()).filter(Boolean);

function saveKey(/** @type {Submission} */ submission) {
  const values = formValues(submission.form);
  const body = {
    name: text(values, 'name'),
    permissions: Object.fromEntries(list(values, 'area').map((a) => [a, ['view']])),
    departments: units(text(values, 'departments')),
    costCenters: units(text(values, 'costCenters')),
    expiresInDays: text(values, 'days'),
    drafts: list(values, 'drafts').length > 0,
  };
  once(KEY, async () => {
    try {
      const out = await request('POST', '/api-keys', body);
      state.fresh = out.key;
      forgetDraft(KEY);
    } catch (e) {
      keepDraft(KEY, values, { problems: [/** @type {Error} */ (e).message] });
    }
    await load();
  });
  return false;
}

async function onRevoke(/** @type {HTMLElement} */ button) {
  if (!await ctx.sure('Revoke this key? Anything using it stops working.')) return;
  try {
    await request('DELETE', `/api-keys/${encodeURIComponent(button.dataset.id || '')}`);
  } catch (e) {
    ctx.toast(/** @type {Error} */ (e).message, 'error');
  }
  await load();
}

/**
 * @param {PageContext} context
 * @returns {import('./registry.js').Feature}
 */
export function apiKeyFeature(context) {
  ctx = context;
  return {
    pages: { apikeys: page },
    nav: [{ group: 'Company', page: 'apikeys', label: 'API keys', after: 'security' }],
    actions: {
      'api-key-revoke': onRevoke,
    },
    forms: {
      'api-key': saveKey,
    },
    reset: () => { state = EMPTY(); },
  };
}
