// @ts-check
// The HTML of the Emails and updates page (noticePages.js holds what it does).
import { reportChoices } from './reportRef.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {Record<string, any>} Row */

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PROBLEM = '<p class="error" role="alert"></p>';

/**
 * @param {PageContext} ctx
 * @param {[string, string][]} options value and label
 * @param {string} chosen
 */
const optionList = (ctx, options, chosen) => options.map(([value, label]) => (
  `<option value="${ctx.esc(value)}"${value === chosen ? ' selected' : ''}>${ctx.esc(label)}</option>`)).join('');

/**
 * @param {PageContext} ctx
 * @param {{ name: string, value: string, label: string, on: boolean }} box
 */
const check = (ctx, { name, value, label, on }) => (
  `<label class="check"><input type="checkbox" name="${name}" value="${ctx.esc(value)}"${on ? ' checked' : ''}> ` +
  `${ctx.esc(label)}</label>`);

/** @param {PageContext} ctx @param {Row} overview @param {Row | null} preview */
function emailsView(ctx, overview, preview) {
  const { settings, kinds } = overview;
  const group = (/** @type {string} */ to, /** @type {string} */ title) => (
    `<h3>${title}</h3>` + kinds.filter((/** @type {Row} */ k) => k.to === to).map((/** @type {Row} */ k) => (
      `<div class="row">${check(ctx, { name: 'on', value: k.id, label: k.label, on: settings.on[k.id] })}` +
      (k.id.startsWith('exercise_') ? '' : (
        `<button type="button" class="btn ghost small" data-act="notice-preview" data-kind="${ctx.esc(k.id)}">` +
        'Preview</button>')) + '</div>')).join(''));
  const shown = preview ? (
    `<section class="card"><h2>Preview</h2><p><b>${ctx.esc(preview.subject)}</b></p>` +
    `<p style="white-space:pre-wrap">${ctx.esc(preview.text)}</p>` +
    (overview.emailOn
      ? `<button class="btn" data-act="notice-test" data-kind="${ctx.esc(preview.kind)}">Send a test to me</button>`
      : '') + '</section>') : '';
  const { statement } = settings;
  const frequencies = /** @type {[string, string][]} */ (
    [['monthly', 'Every month'], ['quarterly', 'Every quarter'], ['yearly', 'Every January']]);
  return (
    '<p class="muted">Choose which emails this company sends. No email contains share numbers, prices or values: ' +
    'it says something is ready and links to the app. Holder emails go only to people with a holder portal ' +
    'account, and nothing from before you switch an email on is sent.</p>' +
    `<form class="card stack" data-form="notice-settings">${group('holders', 'To holders')}` +
    `${group('team', 'To your team')}<h3>Timing</h3><div class="grid-form">` +
    '<label>Offer reminders, days before it expires' +
    `<input name="offerDays" value="${ctx.esc(settings.offerDays.join(', '))}"></label>` +
    '<label>Window reminders, days before it closes' +
    `<input name="windowDays" value="${ctx.esc(settings.windowDays.join(', '))}"></label>` +
    `<label>Statements<select name="frequency">${optionList(ctx, frequencies, statement.frequency)}</select></label>` +
    '<label>Statement day of the month<input name="monthday" type="number" min="1" max="28" ' +
    `value="${ctx.esc(statement.monthday)}"></label></div>` +
    `${PROBLEM}<button class="btn primary">Save email settings</button>` +
    `</form>${shown}`);
}

/** @param {PageContext} ctx @param {Row} overview @param {Row | null} edit */
function announcementForm(ctx, overview, edit) {
  const audience = edit?.audience || { type: 'all', values: [] };
  const people = ctx.data.stakeholders || [];
  const relationships = [...new Set(people.map((s) => s.relationship || '').filter(Boolean))].sort();
  const types = /** @type {[string, string][]} */ (
    [['all', 'Every stakeholder'], ['relationship', 'By relationship'], ['people', 'Chosen people']]);
  return (
    `<form class="card stack" data-form="notice-announce"><h2>${edit ? 'Change draft' : 'New announcement'}</h2>` +
    `<input type="hidden" name="id" value="${ctx.esc(edit?.id || '')}">` +
    `<label>Title<input name="title" maxlength="200" required value="${ctx.esc(edit?.title || '')}"></label>` +
    `<label>Text<textarea name="body" rows="6" maxlength="10000" required>${ctx.esc(edit?.body || '')}</textarea>` +
    `</label><label>Who it is for<select name="audience">${optionList(ctx, types, audience.type)}</select></label>` +
    '<fieldset><legend>Relationships (used with "By relationship")</legend>' +
    relationships.map((r) => check(ctx, {
      name: 'relationship', value: r, label: r, on: audience.values.includes(r),
    })).join('') + '</fieldset>' +
    '<label>People (used with "Chosen people")<select name="people" multiple size="6">' +
    people.map((s) => (
      `<option value="${ctx.esc(s.id)}"${audience.values.includes(s.id) ? ' selected' : ''}>` +
      `${ctx.esc(s.name)}</option>`)).join('') +
    `</select></label>${PROBLEM}<button class="btn primary">Save draft and preview</button></form>`);
}

/** @param {PageContext} ctx @param {Row} overview @param {Row} a @param {Row | null} who */
function announcementCard(ctx, overview, a, who) {
  const button = (/** @type {string} */ act, /** @type {string} */ label) => (
    `<button type="button" class="btn small" data-act="${act}" data-id="${ctx.esc(a.id)}">${label}</button>`);
  const canEmail = overview.emailOn && overview.settings.on.announcement;
  const publishForm = (
    `<form class="row" data-form="notice-publish" data-id="${ctx.esc(a.id)}">` +
    (canEmail ? check(ctx, { name: 'email', value: 'yes', label: 'Also email them', on: false })
      : '<span class="muted">Announcement emails are off, so this goes to the portal only.</span>') +
    `${PROBLEM}<button class="btn small primary">Publish</button></form>`);
  const rows = who && who.id === a.id ? (
    '<table><thead><tr><th>Name</th><th>Email address</th><th>Email</th></tr></thead><tbody>' +
    who.rows.map((/** @type {Row} */ r) => (
      `<tr><td>${ctx.esc(r.name)}</td><td>${ctx.esc(r.email)}</td><td>${ctx.esc(r.status)}</td></tr>`)).join('') +
    '</tbody></table>') : '';
  const actions = a.status === 'draft'
    ? `${button('notice-edit', 'Change')}${button('notice-who', 'Who gets it')}${button('notice-delete', 'Delete')}`
    : `${button('notice-who', 'Who it went to')}` +
      (a.status === 'published' ? button('notice-withdraw', 'Withdraw') : '');
  const count = a.status === 'draft' ? '' : ` · ${a.count} ${a.count === 1 ? 'person' : 'people'}`;
  return (
    `<section class="card"><h2>${ctx.esc(a.title)} <span class="tag">${ctx.esc(a.status)}</span></h2>` +
    `<p style="white-space:pre-wrap">${ctx.esc(a.body)}</p><p class="muted">${count.replace(' · ', '')}</p>` +
    `<div class="row">${actions}</div>${a.status === 'draft' ? publishForm : ''}${rows}</section>`);
}

/** @param {PageContext} ctx @param {Row} run @param {Map<string, string>} names */
function runRow(ctx, run, names) {
  const results = run.results.map((/** @type {Row} */ r) => `${names.get(r.userId) || 'Former member'}: ${r.status}`);
  return (
    `<tr><td>${ctx.esc(run.period)}</td><td>${ctx.esc(run.name)}</td><td>${ctx.esc(run.status)}</td>` +
    `<td>${ctx.esc(run.error || results.join('; '))}</td></tr>`);
}

/** When a schedule runs, in words. */
function whenText(/** @type {Row} */ s) {
  if (s.frequency === 'daily') return 'Every day';
  if (s.frequency === 'weekly') return `Every ${WEEKDAYS[s.weekday]}`;
  return `Monthly on day ${s.monthday}`;
}

/** @param {PageContext} ctx @param {Row} overview */
function reportsView(ctx, overview) {
  const names = new Map(overview.members.map((/** @type {Row} */ m) => [m.userId, m.name]));
  const scheduled = overview.schedules.map((/** @type {Row} */ s) => (
    `<li><b>${ctx.esc(s.name)}</b><span class="muted">${whenText(s)}, to ` +
    `${ctx.esc(s.recipients.map((/** @type {string} */ id) => names.get(id) || 'former member').join(', '))}</span>` +
    `<span class="row"><button class="btn ghost small" data-act="notice-unschedule" data-id="${ctx.esc(s.id)}">` +
    'Stop</button></span></li>')).join('');
  const frequencies = /** @type {[string, string][]} */ (
    [['weekly', 'Weekly'], ['daily', 'Daily'], ['monthly', 'Monthly']]);
  const days = WEEKDAYS.map((d, i) => /** @type {[string, string]} */ ([String(i), d]));
  const off = overview.settings.on.report ? '' : (
    '<p class="notice">Scheduled reports are switched off under Emails.</p>');
  return (
    '<p class="muted">The people you choose get an email with a link. They sign in to read the report; nothing is ' +
    `attached. Someone who has left the company is not sent it.</p>${off}` +
    `<section class="card"><ul class="steps">${scheduled || '<li class="muted">No schedules yet.</li>'}` +
    '</ul></section>' +
    '<form class="card stack" data-form="notice-schedule"><h2>New schedule</h2><div class="grid-form">' +
    `<label>Report<select name="report">${optionList(ctx, reportChoices(ctx.data), '')}</select></label>` +
    `<label>How often<select name="frequency">${optionList(ctx, frequencies, 'weekly')}</select></label>` +
    `<label>Day of the week (weekly)<select name="weekday">${optionList(ctx, days, '1')}</select></label>` +
    '<label>Day of the month (monthly)<input name="monthday" type="number" min="1" max="31" value="1"></label></div>' +
    '<fieldset><legend>Send to</legend>' +
    overview.members.map((/** @type {Row} */ m) => check(ctx, {
      name: 'recipients', value: m.userId, label: `${m.name} (${m.role})`, on: false,
    })).join('') +
    `</fieldset>${PROBLEM}<button class="btn primary">Schedule</button></form>` +
    '<section class="card scroll"><h2>Run log</h2>' + (overview.runs.length
      ? '<table><thead><tr><th>Date</th><th>Report</th><th>Result</th><th>Details</th></tr></thead><tbody>' +
        overview.runs.map((/** @type {Row} */ run) => runRow(ctx, run, names)).join('') + '</tbody></table>'
      : '<p class="muted">Nothing has run yet.</p>') + '</section>');
}

const TABS = /** @type {const} */ ([['emails', 'Emails'], ['announcements', 'Announcements'],
  ['reports', 'Scheduled reports']]);

/**
 * @param {PageContext} ctx
 * @param {{ overview: Row, tab: string, preview: Row | null, edit: Row | null, who: Row | null }} view
 */
export function noticesHtml(ctx, { overview, tab, preview, edit, who }) {
  const tabs = TABS.map(([id, label]) => (
    `<a href="#/notices?tab=${id}" class="${tab === id ? 'on' : ''}">${label}</a>`)).join('');
  const offline = overview.emailOn ? '' : (
    '<p class="notice">Email is not set up on this server, so nothing is emailed. Announcements still appear in the ' +
    'holder portal.</p>');
  let body = emailsView(ctx, overview, preview);
  if (tab === 'reports') body = reportsView(ctx, overview);
  if (tab === 'announcements') {
    body = announcementForm(ctx, overview, edit) + overview.announcements.map(
      (/** @type {Row} */ a) => announcementCard(ctx, overview, a, who)).join('');
  }
  return `<nav class="tabs" aria-label="Sections">${tabs}</nav>${offline}${body}`;
}
