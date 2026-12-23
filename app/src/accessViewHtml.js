// @ts-check
// What a custom role's view looks like, for the member (with the forms their role allows) and for an owner's
// preview (without). It draws only what the server sent: nothing is hidden here, because nothing extra arrives.
import { AREAS, grants } from './accessModel.js';
import { escapeHtml as esc, input, select, problemBox } from './formKit.js';
import { sharePrice } from './fmt.js';

/** @typedef {Record<string, any>} Row */
/** @typedef {import('./accessModel.js').RoleDef} RoleDef */
/** @typedef {{ editable: boolean, documents?: Row[] | null, documentUrl?: (id: string) => string,
 *   csvUrl?: string }} Options */
/** @typedef {[string, string, ((value: any) => string)?]} Column key, heading, format */

const amount = (/** @type {any} */ v) => Number(v || 0).toLocaleString('en-US');
const percent = (/** @type {any} */ v) => (Number(v || 0) * 100).toFixed(2) + '%';
const price = (/** @type {any} */ v) => (v === undefined ? '' : sharePrice(v));

/**
 * A table of rows; a column no row has a value for is left out.
 * @param {string} title
 * @param {Column[]} columns
 * @param {Row[] | undefined} rows
 * @param {string} [after] HTML below the table
 */
function table(title, columns, rows, after = '') {
  if (!rows) return '';
  const used = columns.filter(([key]) => rows.some((r) => r[key] !== undefined && r[key] !== ''));
  const numeric = (/** @type {Column} */ c) => (c[2] === amount || c[2] === price || c[2] === percent);
  const kind = (/** @type {Column} */ c) => (numeric(c) ? ' class="num"' : '');
  const head = used.map((c) => `<th${kind(c)}>${esc(c[1])}</th>`).join('');
  const body = rows.map((r) => '<tr>' + used.map((c) => (
    `<td${kind(c)}>${esc(c[2] ? c[2](r[c[0]]) : r[c[0]])}</td>`
  )).join('') + '</tr>').join('');
  const grid = rows.length ? `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>`
    + '</table></div>' : '<p class="muted">Nothing to show.</p>';
  return `<section class="card"><h2>${esc(title)}</h2>${grid}${after}</section>`;
}

const formCard = (/** @type {string} */ form, /** @type {string} */ title, /** @type {string} */ fields,
  /** @type {string} */ button) => `<section class="card narrow"><h2>${esc(title)}</h2>
  <form class="stack" data-form="${form}">${fields}${problemBox(form)}
  <button class="btn primary">${esc(button)}</button></form></section>`;

const options = (/** @type {Row[]} */ rows, /** @type {(r: Row) => string} */ words) => (
  /** @type {[string, string][]} */ ([['', 'Choose'], ...rows.map((r) => [r.id, words(r)])])
);

const PERSON_COLUMNS = /** @type {Column[]} */ ([
  ['name', 'Name'], ['email', 'Email'], ['relationship', 'Relationship'], ['title', 'Title'],
  ['department', 'Department'], ['costCenter', 'Cost center'], ['employeeId', 'Employee ID'], ['address', 'Address'],
]);

/** The fields of a person, for adding one or changing one. */
function personFields(/** @type {string} */ key, /** @type {boolean} */ adding) {
  const field = (/** @type {string} */ name, /** @type {string} */ label) => input(key, name, label);
  return field('name', 'Name') + (adding ? field('email', 'Email') + field('department', 'Department')
    + field('costCenter', 'Cost center') : '') + field('relationship', 'Relationship') + field('title', 'Title')
    + field('employeeId', 'Employee ID') + field('address', 'Address');
}

function peopleSection(/** @type {Row} */ view, /** @type {Options} */ o) {
  const list = table('People', PERSON_COLUMNS, view.people);
  if (!o.editable || !grants(/** @type {RoleDef} */ (view.role), 'people', 'change')) return list;
  return list
    + formCard('access-person-add', 'Add a person', personFields('access-person-add', true), 'Add person')
    + formCard('access-person', 'Edit a person',
      select('access-person', 'id', 'Person', options(view.people, (p) => p.name))
      + '<p class="muted">A field left empty is not changed.</p>' + personFields('access-person', false),
      'Save person');
}

function draftForm(/** @type {Row} */ view) {
  const key = 'access-draft';
  return formCard(key, 'Draft an option grant',
    input(key, 'name', 'Name of the draft')
    + select(key, 'holderId', 'Person', options(view.people || [], (p) => p.name))
    + select(key, 'poolId', 'Plan', options(view.plans || [], (p) => p.name))
    + input(key, 'shares', 'Options', { type: 'number', attrs: 'min="1" step="1"' })
    + input(key, 'strike', 'Exercise price', { type: 'number', attrs: 'min="0" step="any"' })
    + select(key, 'optionType', 'Type', [['ISO', 'ISO'], ['NSO', 'NSO']])
    + input(key, 'vestStart', 'Vesting starts', { type: 'date' })
    + input(key, 'months', 'Months to vest in full', { type: 'number', value: 48, attrs: 'min="0" step="1"' })
    + input(key, 'cliffMonths', 'Cliff in months', { type: 'number', value: 12, attrs: 'min="0" step="1"' }),
    'Save draft');
}

const draftRows = (/** @type {Row[]} */ drafts) => drafts.flatMap((d) => d.rows.map((/** @type {Row} */ r) => (
  { draft: d.name, status: d.status, ...r }
)));

function awardSections(/** @type {Row} */ view, /** @type {Options} */ o) {
  const role = /** @type {RoleDef} */ (view.role);
  const awards = table('Awards', [
    ['label', 'Number'], ['holderName', 'Person'], ['awardType', 'Type'], ['date', 'Granted'],
    ['shares', 'Shares', amount], ['strike', 'Price', price], ['vested', 'Vested', amount],
    ['exercised', 'Exercised', amount], ['outstanding', 'Outstanding', amount],
  ], view.awards);
  if (!view.drafts) return awards;
  const approve = !o.editable || !grants(role, 'awards', 'approve') ? '' : view.drafts
    .filter((/** @type {Row} */ d) => d.status === 'draft')
    .map((/** @type {Row} */ d) => `<button type="button" class="btn small" data-act="access-approve" `
      + `data-id="${esc(d.id)}">Approve ${esc(d.name)}</button>`)
    .join(' ');
  const drafts = table('Draft option grants', [
    ['draft', 'Draft'], ['status', 'Status'], ['holderName', 'Person'], ['planName', 'Plan'],
    ['shares', 'Options', amount], ['strike', 'Price', price], ['vestStart', 'Vesting starts'],
  ], draftRows(view.drafts), approve ? `<p class="row">${approve}</p>${problemBox('access-approve')}` : '');
  const draft = o.editable && grants(role, 'awards', 'change') ? draftForm(view) : '';
  return awards + drafts + draft;
}

function exerciseSection(/** @type {Row} */ view, /** @type {Options} */ o) {
  const done = table('Exercises', [
    ['holderName', 'Person'], ['date', 'Date'], ['units', 'Units', amount], ['strike', 'Price', price],
  ], view.exercises);
  if (!o.editable || !view.exercisable) return done;
  if (!view.exercisable.length) return done;
  const key = 'access-exercise';
  const words = (/** @type {Row} */ a) => [a.holderName, a.awardType, a.date, `${amount(a.exercisable)} exercisable`]
    .join(', ');
  return done + formCard(key, 'Record a cash exercise',
    select(key, 'grantId', 'Award', options(view.exercisable, words))
    + input(key, 'shares', 'Shares', { type: 'number', attrs: 'min="1" step="1"' })
    + input(key, 'date', 'Date', { type: 'date', value: view.asOf }), 'Record exercise');
}

function capSection(/** @type {Row} */ view) {
  const cap = view.captable;
  if (!cap) return '';
  const t = cap.totals;
  const pool = cap.poolAvailable === undefined ? '' : ` Available in plans: ${amount(cap.poolAvailable)}.`;
  const totals = `<p>Shares: ${amount(t.shares)}. Options and awards: ${amount(t.options)}. `
    + `Fully diluted: ${amount(t.fd)}.${pool}</p>`;
  return table('Cap table', [
    ['holderName', 'Holder'], ['shares', 'Shares', amount], ['options', 'Options and awards', amount],
    ['fd', 'Fully diluted', amount], ['pctFD', 'Ownership', percent],
  ], cap.rows, totals);
}

function profileSection(/** @type {Row} */ view, /** @type {Options} */ o) {
  const p = view.profile;
  if (!p) return '';
  const names = /** @type {[string, string][]} */ ([
    ['name', 'Legal name'], ['entityType', 'Entity type'], ['country', 'Country'], ['state', 'State'],
    ['incorporated', 'Incorporated'], ['address', 'Address'], ['phone', 'Phone'], ['currency', 'Currency'],
  ]);
  const lines = names.filter(([k]) => p[k]).map(([k, label]) => `<dt>${label}</dt><dd>${esc(p[k])}</dd>`).join('');
  const show = `<section class="card"><h2>Company profile</h2><dl class="kv">${lines}</dl></section>`;
  if (!o.editable || !grants(/** @type {RoleDef} */ (view.role), 'settings', 'change')) return show;
  const key = 'access-company';
  return show + formCard(key, 'Contact details', input(key, 'address', 'Address', { value: p.address })
    + input(key, 'phone', 'Phone', { value: p.phone }), 'Save contact details');
}

function documentSection(/** @type {Row} */ view, /** @type {Options} */ o) {
  if (!grants(/** @type {RoleDef} */ (view.role), 'documents', 'view')) return '';
  if (!o.editable) return '<section class="card"><h2>Documents</h2><p>Every uploaded document.</p></section>';
  if (!o.documents) return '<section class="card"><h2>Documents</h2><p class="muted">Loading…</p></section>';
  const url = o.documentUrl || (() => '');
  const items = o.documents.map((d) => `<li><a href="${esc(url(d.id))}" download>${esc(d.filename)}</a></li>`);
  return `<section class="card"><h2>Documents</h2>${items.length ? `<ul>${items.join('')}</ul>`
    : '<p class="muted">Nothing to show.</p>'}</section>`;
}

/**
 * What a role grants, in words.
 * @param {RoleDef} role
 * @returns {string} HTML
 */
export function permissionWords(role) {
  return Object.entries(role.permissions).map(([area, actions]) => {
    const spec = AREAS[area];
    const words = actions.map((a) => spec?.actions[a] || a).join(', ');
    return `<b>${esc(spec?.label || area)}</b>: ${esc(words)}`;
  }).join('<br>') || 'Nothing';
}

/**
 * Who a role reaches, in words.
 * @param {Pick<RoleDef, 'departments'|'costCenters'>} role
 * @returns {string} HTML
 */
export function scopeWords(role) {
  const parts = [];
  if (role.departments.length) parts.push('departments: ' + role.departments.join(', '));
  if (role.costCenters.length) parts.push('cost centers: ' + role.costCenters.join(', '));
  return parts.length ? esc('People in these ' + parts.join('; ')) : 'The whole company';
}

/**
 * Every section of a view.
 * @param {Row} view from the server
 * @param {Options} o
 * @returns {string}
 */
export function viewHtml(view, o) {
  const link = o.csvUrl && grants(/** @type {RoleDef} */ (view.role), 'reports', 'view')
    ? `<p><a class="btn" href="${esc(o.csvUrl)}" download>Download as CSV</a></p>` : '';
  return link + capSection(view) + peopleSection(view, o) + awardSections(view, o) + exerciseSection(view, o)
    + table('SAFEs and notes', [
      ['holderName', 'Holder'], ['kind', 'Kind'], ['date', 'Date'], ['amount', 'Amount', amount],
      ['cap', 'Cap', amount], ['status', 'Status'],
    ], view.safes)
    + table('Fair market values', [
      ['date', 'Date'], ['value', 'Value', price], ['type', 'Type'], ['expiresOn', 'Expires'],
    ], view.values)
    + profileSection(view, o)
    + table('Who has access', [['name', 'Name'], ['email', 'Email'], ['role', 'Role']], view.team)
    + documentSection(view, o);
}
