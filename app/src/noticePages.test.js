// @ts-check
// node src/noticePages.test.js : the Emails and updates page, the page a scheduled report email links to, and what
// the holder page shows. The server is a stand-in.
import { noticeFeature } from './noticePages.js';
import { noticesHtml, emailChoicesHtml } from './portalView.js';
import { holderRoute } from '../server/public-portal.mjs';
import { findReport, reportChoices } from './reportRef.js';
import { newDef } from './reportBuilder.js';
import { KINDS, normalizeSettings, changedSettings } from '../api/_lib/notices/kinds.js';
import { asserter, company } from './testCompany.js';

const assert = asserter();
const same = (/** @type {unknown} */ a, /** @type {unknown} */ b, /** @type {string} */ m) =>
  assert(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)}`);
const settle = () => new Promise((r) => setTimeout(r, 5));

// ---------- settings ----------
const before = normalizeSettings();
same([before.on.vesting, before.on.exercise_answer, before.on.report], [false, true, true], 'defaults');
const after = changedSettings(before, { on: { vesting: true }, windowDays: '30, 3, 999, 3' }, '2027-03-01');
same([after.since.vesting, after.since.report, after.windowDays], ['2027-03-01', undefined, [3, 30]],
  'a kind counts from the day it is switched on; days are cleaned');
same(changedSettings(after, { on: { vesting: true } }, '2027-05-01').since.vesting, '2027-03-01', 'still from then');

// ---------- reports by reference ----------
const data = company();
const built = { ...newDef(), id: 'rep_b', name: 'Holders' };
data.customReports = [built];
same(findReport(data, 'saved:rep_b')?.run('2027-03-01').columns.length, built.columns.length, 'a built report runs');
same([findReport(data, 'saved:nope'), findReport(data, 'lib:nope')], [null, null], 'unknown reports');
same(reportChoices(data)[0], ['saved:rep_b', 'Holders (your report)'], 'saved reports come first');

// ---------- the holder page ----------
const html = noticesHtml({ announcements: [{ title: '<b>Hi</b>', body: 'x<script>', publishedAt: 0 }] });
assert(!/<b>Hi|<script>/.test(html), 'announcements are escaped');
assert(/name="vesting" checked/.test(emailChoicesHtml({ emailChoices: [{ id: 'vesting', label: 'V', on: true }] })),
  'email choices');
same(emailChoicesHtml({}), '', 'no choices, no card');
assert(holderRoute('POST', '/notices/choices'), 'the public portal lets holders save their choices');
assert(!holderRoute('GET', '/notices/choices'), 'and nothing else there');

// ---------- the admin page ----------
/** @type {[string, string, any][]} */
const calls = [];
const overview = {
  emailOn: true, kinds: KINDS, settings: before, stakeholders: 2,
  members: [{ userId: 'u1', name: '<i>Ann</i>', role: 'admin' }],
  announcements: [{ id: 'an_1', title: '<img>', body: 'b', status: 'draft', count: 0, audience: { type: 'all' } }],
  schedules: [{ id: 'sch_1', name: 'R', frequency: 'weekly', weekday: 1, recipients: ['u1', 'gone'] }],
  runs: [{
    period: '2027-03-01', name: 'R', status: 'failed', error: '', results: [{ userId: 'u1', status: 'failed' }],
  }],
};
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
  const path = url.split('/companies/')[1];
  calls.push([init.method, path, init.body ? JSON.parse(init.body) : null]);
  const out = path.includes('/runs/')
    ? { company: 'Acme Test Inc.', report: 'saved:rep_b', name: 'Holders', period: '2027-03-01' } : overview;
  return { ok: true, status: 200, json: async () => out };
});
globalThis.FormData = /** @type {any} */ (class {
  constructor(/** @type {any} */ form) { this.fields = form.fields; }

  get(/** @type {string} */ name) { return [this.fields[name] ?? null].flat()[0]; }

  getAll(/** @type {string} */ name) { return [this.fields[name] ?? []].flat(); }
});

let search = '';
/** @type {string[][]} */
const downloads = [];
const ctx = /** @type {any} */ ({
  data, esc: (/** @type {unknown} */ s) => String(s ?? '').replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`),
  num: String, query: () => new URLSearchParams(search), render: () => {}, toast: () => {}, alert: () => {},
  sure: async () => true, downloadRows: (/** @type {string} */ name) => downloads.push([name]),
});
const feature = noticeFeature(ctx);
const page = (/** @type {string} */ name) => feature.pages?.[name]('') || '';

assert(/needs server accounts/.test(page('notices')), 'without a server there is nothing to send');
/** @type {any} */ (globalThis).EQUITY_COMPANY_ID = 'co_1';
assert(/Loading/.test(page('notices')), 'loads first');
await settle();
for (const tab of ['emails', 'announcements', 'reports']) {
  search = `tab=${tab}`;
  assert(!/<i>Ann|<img>/.test(page('notices')), `${tab}: names and titles are escaped`);
}
assert(/former member/.test(page('notices')), 'a recipient who left is named as such');

const submit = async (/** @type {string} */ form, /** @type {any} */ fields, dataset = {}) => {
  calls.length = 0;
  feature.forms?.[form](/** @type {any} */ ({ form: { fields, dataset }, fields, error: () => {} }));
  await settle();
  return calls[0];
};
const saved = await submit('notice-settings', { on: ['vesting'], frequency: 'monthly', monthday: '5' });
same([saved[0], saved[2].on.vesting, saved[2].on.report, saved[2].statement.monthday], ['PUT', true, false, 5],
  'every kind is sent as on or off');
same((await submit('notice-announce', { id: '', title: 'T', body: 'B', audience: 'people', people: ['ada'] }))[2],
  { title: 'T', body: 'B', audience: { type: 'people', values: ['ada'] } }, 'draft with chosen people');
same((await submit('notice-publish', { email: 'yes' }, { id: 'an_1' })).slice(1),
  ['co_1/notices/announcements/an_1/publish', { email: true }], 'publish with email');
same((await submit('notice-schedule', {
  report: 'lib:x', frequency: 'daily', weekday: '1', monthday: '1', recipients: ['u1'],
}))[2].recipients, ['u1'], 'schedule');

// ---------- the linked report ----------
search = 'company=co_2&run=sch_1.2027-03-01';
page('report-run');
await settle();
assert(/Choose that company/.test(page('report-run')), 'another company is open');
search = 'company=co_1&run=sch_1.2027-03-01';
page('report-run');
await settle();
assert(/Holders/.test(page('report-run')) && /2027-03-01/.test(page('report-run')), 'the report as of its date');
feature.actions?.['notice-csv'](/** @type {any} */ ({ dataset: {} }), /** @type {any} */ ({}));
same(downloads, [['holders-2027-03-01.csv']], 'download');
