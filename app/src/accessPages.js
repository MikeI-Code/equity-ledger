// @ts-check
// Custom roles in the app. Owners get the role editor, preview and assignment on the Companies page. A member who
// holds a custom role never loads the company: they see the view the server builds and save only through the narrow
// operations it offers. The server decides everything; this only draws and sends.
import * as store from './store.js';
import { AREAS } from './accessModel.js';
import {
  escapeHtml as esc, input, select, checkbox, problemBox, keepDraft, forgetDraft, forgetDrafts, formValues, text,
  list, once, refuse,
} from './formKit.js';
import { viewHtml, permissionWords, scopeWords } from './accessViewHtml.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, any>} Row */

const EMPTY = () => ({
  companyId: '', mine: /** @type {Row | null} */ (null), documents: /** @type {Row[] | null} */ (null),
  roles: /** @type {Row | null} */ (null), editing: '', preview: /** @type {Row | null} */ (null), link: '',
});
let state = EMPTY();
/** @type {PageContext} */
let ctx;
/** Told when a member or invitation changed here, so that the lists above the roles card are read again. */
let membersChanged = () => {};

const base = () => `/companies/${encodeURIComponent(state.companyId)}`;

/** A call under the open company. */
const request = (/** @type {string} */ method, /** @type {string} */ path,
  /** @type {object|undefined} */ body = undefined, /** @type {Record<string, string>} */ headers = {}) => (
  /** @type {Promise<any>} */ (store.companyRequest(method, state.companyId, path, body, headers))
);

/** Starts again when another company is open. */
function follow() {
  const id = /** @type {any} */ (store.currentCompany())?.id || '';
  if (state.companyId !== id) state = { ...EMPTY(), companyId: id };
  return id;
}

/** Runs a load and draws the page again, unless another company was opened meanwhile. */
async function load(/** @type {() => Promise<(into: ReturnType<typeof EMPTY>) => void>} */ task) {
  const at = state;
  const apply = await task();
  if (at !== state) return;
  apply(at);
  ctx.render();
}

const failed = (/** @type {any} */ e) => ({ error: e.message || String(e) });

// ---------------- the member's own view ----------------

async function loadMine() {
  await load(async () => {
    try {
      const mine = await request('GET', '/access');
      const documents = mine.view.role.permissions.documents
        ? (await request('GET', '/documents')).documents : null;
      return (s) => Object.assign(s, { mine, documents });
    } catch (e) {
      return (s) => { s.mine = failed(e); };
    }
  });
}

/**
 * The page a member with a custom role gets in place of every company page.
 * @returns {string}
 */
export function restrictedPage() {
  follow();
  if (!state.mine) {
    state.mine = { loading: true };
    loadMine();
  }
  const mine = /** @type {Row} */ (state.mine);
  if (!mine.view) {
    const body = mine.error ? `<p class="error" role="alert">${esc(mine.error)}</p>
      <p><button type="button" class="btn" data-act="access-refresh">Try again</button></p>`
      : '<p class="muted">Loading…</p>';
    return `<div class="head"><h1>My access</h1></div><section class="card narrow">${body}</section>`;
  }
  const { view } = mine;
  const csvUrl = store.accountUrl(base() + '/access/export.csv');
  const documentUrl = (/** @type {string} */ id) => (
    store.accountUrl(`${base()}/documents/${encodeURIComponent(id)}/file`)
  );
  return `<div class="head"><h1>${esc(view.companyName)}</h1>
    <button type="button" class="btn ghost" data-act="access-refresh">Refresh</button></div>
  <p class="notice" role="status">Your role is <b>${esc(view.role.name)}</b>. You see only what it covers,
    as of ${esc(view.asOf)}. ${scopeWords(view.role)}.</p>
  ${viewHtml(view, { editable: true, documents: state.documents, documentUrl, csvUrl })}`;
}

/**
 * Sends one narrow change on the version on screen, then reads the view again.
 * @param {string} key the form
 * @param {string} op
 * @param {Row} args
 * @param {string} done what to say when it is saved
 * @param {Submission | null} submission
 */
async function change(key, op, args, done, submission) {
  const version = state.mine?.version;
  const values = submission ? formValues(submission.form) : {};
  await once(key, async () => {
    try {
      await request('POST', '/access/changes', { op, args },
        { 'if-match': `"${version}"` });
      forgetDraft(key);
      ctx.toast(done);
    } catch (e) {
      const stale = /** @type {any} */ (e).status === 409;
      keepDraft(key, values, {
        problems: [stale ? 'The company changed. Check what is shown now and save again.' : failed(e).error],
      });
    }
    await loadMine();
  });
}

/** The values of a form that were filled in. */
function filled(/** @type {Submission} */ submission) {
  const values = formValues(submission.form);
  return Object.fromEntries(Object.keys(values).map((k) => [k, text(values, k)]).filter(([, v]) => v !== ''));
}

const numbers = (/** @type {Row} */ row, /** @type {string[]} */ names) => {
  for (const name of names) if (row[name] !== undefined) row[name] = Number(row[name]);
  return row;
};

function savePerson(/** @type {Submission} */ submission, /** @type {boolean} */ adding) {
  const key = adding ? 'access-person-add' : 'access-person';
  const args = filled(submission);
  if (!adding && !args.id) return refuse(ctx, submission, key, ['Choose a person.']);
  change(key, adding ? 'person.add' : 'person.update', args, adding ? 'Person added.' : 'Person saved.', submission);
  return false;
}

function saveDraft(/** @type {Submission} */ submission) {
  const { name, ...row } = filled(submission);
  numbers(row, ['shares', 'strike', 'months', 'cliffMonths']);
  change('access-draft', 'draft.create', { name, rows: [row] }, 'Draft saved.', submission);
  return false;
}

function saveExercise(/** @type {Submission} */ submission) {
  const args = numbers(filled(submission), ['shares']);
  change('access-exercise', 'exercise.record', args, 'Exercise recorded.', submission);
  return false;
}

function saveContact(/** @type {Submission} */ submission) {
  const values = formValues(submission.form);
  const args = { address: text(values, 'address'), phone: text(values, 'phone') };
  change('access-company', 'company.update', args, 'Contact details saved.', submission);
  return false;
}

async function approve(/** @type {HTMLElement} */ button) {
  const { id } = button.dataset;
  if (!await ctx.sure('Approve this draft?')) return;
  await change('access-approve', 'draft.approve', { id }, 'Draft approved.', null);
}

// ---------------- the owner's role editor ----------------

async function loadRoles() {
  await load(async () => {
    try {
      const [{ roles }, { members }] = await Promise.all([
        request('GET', '/roles'), /** @type {Promise<any>} */ (store.membersOf(state.companyId)),
      ]);
      return (s) => { s.roles = { roles, members }; };
    } catch (e) {
      return (s) => { s.roles = failed(e); };
    }
  });
}

const KEY = 'access-role';
/** What was typed belongs to one role: a save that answers late must not fill the form of another. */
const roleKey = (/** @type {string} */ editing) => `${KEY}:${editing}`;

/** Departments and cost centres typed as a comma separated list. */
const units = (/** @type {string} */ words) => words.split(',').map((w) => w.trim()).filter(Boolean);

/** The definition the role form holds. */
function definition(/** @type {Record<string, string | string[]>} */ values) {
  /** @type {Record<string, string[]>} */
  const permissions = {};
  for (const item of list(values, 'perm')) {
    const [area, action] = item.split(':');
    (permissions[area] ||= []).push(action);
  }
  return {
    name: text(values, 'name'),
    permissions,
    departments: units(text(values, 'departments')),
    costCenters: units(text(values, 'costCenters')),
  };
}

/** The departments or cost centres recorded for people, to type from. */
function recorded(/** @type {'department'|'costCenter'} */ field) {
  const all = (ctx.data?.stakeholders || []).map((s) => String(/** @type {Row} */ (s)[field] || '').trim());
  const found = [...new Set(all.filter(Boolean))].sort();
  return found.length ? `In use: ${esc(found.join(', '))}` : 'None recorded on people yet';
}

function roleForm(/** @type {Row | undefined} */ role) {
  const key = roleKey(state.editing);
  const areas = Object.entries(AREAS).map(([area, spec]) => {
    const boxes = Object.entries(spec.actions).map(([action, label]) => checkbox(key, 'perm', label, {
      value: `${area}:${action}`, checked: !!role?.permissions[area]?.includes(action),
    })).join('');
    return `<fieldset><legend>${esc(spec.label)}</legend>${boxes}</fieldset>`;
  }).join('');
  return `<form class="stack" data-form="${KEY}"><h3>${role ? 'Edit role' : 'New role'}</h3>
    ${input(key, 'name', 'Name of the role', { value: role?.name, attrs: 'maxlength="80" required' })}
    ${areas}
    ${input(key, 'departments', 'Limit to departments', { value: role?.departments.join(', ') })}
    <p class="muted">${recorded('department')}</p>
    ${input(key, 'costCenters', 'Limit to cost centers', { value: role?.costCenters.join(', ') })}
    <p class="muted">${recorded('costCenter')}</p>
    <p class="muted">Leave both empty for the whole company. A role limited this way reaches a person in any of the
      departments or cost centers named. Totals it sees cover only those people.</p>
    ${problemBox(key)}
    <p class="row"><button class="btn primary" name="intent" value="save">Save role</button>
      <button class="btn" name="intent" value="preview">Preview what it sees</button>
      <button type="button" class="btn ghost" data-act="access-close">Close</button></p></form>`;
}

async function saveRole(/** @type {Submission} */ submission, /** @type {boolean} */ preview) {
  const values = formValues(submission.form);
  const role = definition(values);
  const editing = state.editing;
  const id = editing === 'new' ? '' : editing;
  const key = roleKey(editing);
  await once(key, async () => {
    try {
      if (preview) {
        const { view } = await request('POST', '/roles/preview', role);
        if (state.editing !== editing) return;
        keepDraft(key, values);
        state.preview = view;
        ctx.render();
        return;
      }
      await request(id ? 'PUT' : 'POST',
        id ? `/roles/${encodeURIComponent(id)}` : '/roles', role);
      if (state.editing === editing) close();
      else forgetDraft(key);
      ctx.toast('Role saved.');
      await loadRoles();
    } catch (e) {
      // the form on screen may be another role's by now, so the refusal is also said aloud
      if (state.editing !== editing) ctx.toast(`${role.name || 'The role'} was not saved. ${failed(e).error}`);
      refuse(ctx, submission, key, [failed(e).error]);
    }
  });
}

function close() {
  forgetDraft(roleKey(state.editing));
  state.editing = '';
  state.preview = null;
}

function submitRole(/** @type {Submission} */ submission) {
  const button = /** @type {HTMLButtonElement | null} */ (submission.event?.submitter || null);
  saveRole(submission, button?.value === 'preview');
  return false;
}

/**
 * A change made from the role section: sent, then the list read again. `typed` is what the form held, shown again
 * if the change is refused; a button has none.
 */
async function send(/** @type {string} */ key, /** @type {() => Promise<unknown>} */ task,
  /** @type {string} */ done, /** @type {boolean} */ members = false,
  /** @type {import('./formKit.js').Values} */ typed = {}) {
  await once(key, async () => {
    try {
      await task();
      forgetDraft(key);
      if (members) membersChanged();
      ctx.toast(done);
    } catch (e) {
      keepDraft(key, typed, { problems: [failed(e).error] });
    }
    await loadRoles();
  });
}

function assign(/** @type {Submission} */ submission) {
  const { userId, roleId } = filled(submission);
  if (!userId || !roleId) return refuse(ctx, submission, 'access-assign', ['Choose a member and a role.']);
  send('access-assign', () => request('PUT',
    `/members/${encodeURIComponent(userId)}/access`, { roleId }), 'Role given.', true, formValues(submission.form));
  return false;
}

function invite(/** @type {Submission} */ submission) {
  const { email, roleId } = filled(submission);
  if (!email || !roleId) return refuse(ctx, submission, 'access-invite', ['Enter an email address and a role.']);
  send('access-invite', async () => {
    const at = state;
    const made = await request('POST', '/access-invites', { email, roleId });
    at.link = made.link || '';
  }, 'Invitation link created.', true, formValues(submission.form));
  return false;
}

async function deleteRole(/** @type {HTMLElement} */ button) {
  const id = String(button.dataset.id);
  if (!await ctx.sure('Delete this role?')) return;
  await send('access-delete', () => request('DELETE',
    `/roles/${encodeURIComponent(id)}`), 'Role deleted.');
}

function roleTable(/** @type {Row[]} */ roles) {
  if (!roles.length) return '<p class="muted">No custom roles yet.</p>';
  const rows = roles.map((r) => `<tr><td>${esc(r.name)}</td><td>${permissionWords(/** @type {any} */ (r))}</td>
    <td>${scopeWords(/** @type {any} */ (r))}</td>
    <td><button type="button" class="btn small" data-act="access-edit" data-id="${esc(r.id)}">Edit</button>
    <button type="button" class="btn small danger" data-act="access-delete" data-id="${esc(r.id)}">Delete</button></td>
    </tr>`).join('');
  return `<div class="table-wrap"><table><thead><tr><th>Role</th><th>Can</th><th>Reaches</th><th></th></tr></thead>
    <tbody>${rows}</tbody></table></div>${problemBox('access-delete')}`;
}

function memberForms(/** @type {Row[]} */ roles, /** @type {Row[]} */ members) {
  if (!roles.length) return '';
  const names = new Map(roles.map((r) => [r.id, r.name]));
  const held = members.filter((m) => m.role === 'custom')
    .map((m) => `<li>${esc(m.email)}: ${esc(names.get(m.roleId) || 'a role that no longer exists')}</li>`).join('');
  const roleChoices = /** @type {[string, string][]} */ ([['', 'Choose'], ...roles.map((r) => [r.id, r.name])]);
  const memberChoices = /** @type {[string, string][]} */ ([['', 'Choose'],
    ...members.map((m) => [m.userId, m.email])]);
  const link = state.link ? `<p class="notice" role="status">Send this one-time link to the person.<br>
    <input class="copy" readonly value="${esc(state.link)}" aria-label="Invitation link"></p>` : '';
  return `${held ? `<h3>Members with a custom role</h3><ul>${held}</ul>` : ''}
  <form class="row" data-form="access-assign">${select('access-assign', 'userId', 'Member', memberChoices)}
    ${select('access-assign', 'roleId', 'Role', roleChoices)}
    <button class="btn">Give role</button>${problemBox('access-assign')}</form>
  <form class="row" data-form="access-invite">${input('access-invite', 'email', 'Invite by email', { type: 'email' })}
    ${select('access-invite', 'roleId', 'Role', roleChoices)}
    <button class="btn">Create invitation link</button>${problemBox('access-invite')}</form>${link}`;
}

function previewHtml() {
  if (!state.preview) return '';
  return `<section class="card inset" aria-label="Preview"><h2>As this role sees it</h2>
    <p class="muted">${scopeWords(/** @type {any} */ (state.preview.role))}. Nothing here can be changed.</p>
    ${viewHtml(state.preview, { editable: false })}</section>`;
}

/** Reads roles and members again the next time they are drawn, after the member list changed elsewhere. */
export function refreshRoles() {
  state.roles = null;
}

/**
 * The custom roles card of the Companies page, for owners.
 * @param {() => void} [onMembersChanged]
 * @returns {string}
 */
export function rolesSection(onMembersChanged) {
  if (onMembersChanged) membersChanged = onMembersChanged;
  if (!follow() || store.currentRole() !== 'owner') return '';
  if (!state.roles) {
    state.roles = { loading: true };
    loadRoles();
  }
  const data = /** @type {Row} */ (state.roles);
  if (!data.roles) {
    return `<section class="card" id="custom-roles"><h2>Custom roles</h2>
      ${data.error ? `<p class="error">${esc(data.error)}</p>` : '<p class="muted">Loading…</p>'}</section>`;
  }
  const editing = data.roles.find((/** @type {Row} */ r) => r.id === state.editing);
  const form = state.editing ? roleForm(editing)
    : '<p><button type="button" class="btn" data-act="access-new">New role</button></p>';
  return `<section class="card" id="custom-roles"><h2>Custom roles</h2>
    <p class="muted">A custom role sees and does only what you give it. Only an owner makes roles or gives them out.
      Custom roles cannot sign, use an AI assistant connection or read earlier versions.</p>
    ${roleTable(data.roles)}${form}${memberForms(data.roles, data.members)}</section>${previewHtml()}`;
}

function edit(/** @type {string} */ id) {
  close();
  state.editing = id;
  ctx.render();
}

/**
 * @param {PageContext} context
 * @returns {import('./registry.js').Feature}
 */
export function accessFeature(context) {
  ctx = context;
  return {
    actions: {
      'access-new': () => edit('new'),
      'access-edit': (button) => edit(String(button.dataset.id)),
      'access-close': () => { close(); ctx.render(); },
      'access-delete': (button) => deleteRole(button),
      'access-approve': (button) => approve(button),
      'access-refresh': () => { state.mine = null; ctx.render(); },
    },
    forms: {
      'access-role': (submission) => submitRole(submission),
      'access-assign': (submission) => assign(submission),
      'access-invite': (submission) => invite(submission),
      'access-person-add': (submission) => savePerson(submission, true),
      'access-person': (submission) => savePerson(submission, false),
      'access-draft': (submission) => saveDraft(submission),
      'access-exercise': (submission) => saveExercise(submission),
      'access-company': (submission) => saveContact(submission),
    },
    reset: () => { state = EMPTY(); forgetDrafts(); },
  };
}
