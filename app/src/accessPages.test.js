// @ts-check
// node src/accessPages.test.js : the custom role screens against the real account handler, with no network.
// The member's copy of the app never asks for the company, shows only what the role covers, escapes what people
// typed, and its forms save through the narrow operations.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { company, tx, asserter } from './testCompany.js';

const check = asserter();
const ORIGIN = 'https://equity.example.test';
const env = {
  NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN,
  DATABASE_URL: '',
};
const db = new MemoryAccountStore();
/** @type {Record<string, string>} */
const cookies = {};
let who = 'owner';
/** @type {string[]} */
const asked = [];

const stored = new Map();
const storage = {
  getItem: (/** @type {string} */ k) => stored.get(k) ?? null,
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => { stored.set(k, String(v)); },
  removeItem: (/** @type {string} */ k) => { stored.delete(k); },
};
Object.assign(globalThis, {
  window: { addEventListener() {} },
  localStorage: storage,
  sessionStorage: storage,
  FormData: class {
    /** @param {any} form */
    constructor(form) {
      return /** @type {any} */ (Object.entries(form.fields).flatMap(([k, v]) => [v].flat().map((x) => [k, x])));
    }
  },
  fetch: async (/** @type {string} */ path, /** @type {any} */ init = {}) => {
    asked.push(`${init.method || 'GET'} ${path}`);
    const headers = {
      ...init.headers,
      ...(init.method && init.method !== 'GET' ? { origin: ORIGIN } : {}),
      ...(cookies[who] ? { cookie: 'account_session=' + cookies[who] } : {}),
    };
    const req = new Request(ORIGIN + path, { method: init.method || 'GET', headers, body: init.body });
    const res = await handleAccount(req, env, { store: db });
    const session = res.headers.get('set-cookie')?.match(/^account_session=([^;]*)/)?.[1];
    if (session !== undefined) cookies[who] = session;
    return res;
  },
});

const post = async (/** @type {string} */ path, /** @type {object} */ body) => {
  const res = await fetch('/api/account' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const out = await res.json();
  assert.ok(res.ok, JSON.stringify(out));
  return out;
};

const person = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ department) => (
  { id, name, department, email: id + '@example.test', type: 'individual' }
);
const seed = company({
  stakeholders: [person('ada', 'Ada <b>Example</b>', 'Engineering'), person('zed', 'Zed Hidden', 'Sales')],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000, issuePrice: 0.1 }],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  ledger: [
    tx('r', 'pool', '2023-01-01', { poolId: 'plan', shares: 5000 }),
    tx('g', 'grant', '2024-01-01', {
      label: 'ES-1', holderId: 'ada', poolId: 'plan', awardType: 'ISO', optionType: 'ISO', shares: 480, strike: 1,
      vestStart: '2024-01-01', months: 48, cliffMonths: 12, every: 1,
    }),
  ],
});

await post('/signup', { name: 'Owner Person', email: 'owner@example.test', password: 'a-long-password' });
await post('/companies', { name: 'Acme Test Inc.', data: seed });
who = 'member';
await post('/signup', { name: 'Member Person', email: 'member@example.test', password: 'a-long-password' });
who = 'owner';

const store = await import('./store.js');
const { forgetDraft } = await import('./formKit.js');
const { accessFeature, restrictedPage, rolesSection } = await import('./accessPages.js');
let drawn = 0;
/** @type {string[]} */
const toasts = [];
const ctx = /** @type {any} */ ({
  render: () => { drawn += 1; }, toast: (/** @type {string} */ m) => toasts.push(m), sure: async () => true,
  data: seed,
});
const feature = accessFeature(ctx);
const settle = async (/** @type {() => boolean} */ done) => {
  for (let i = 0; i < 500 && !done(); i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(done(), 'timed out');
};
/** Submits a form of the feature, as the app's submit handler does. */
const submit = (/** @type {string} */ name, /** @type {object} */ fields, /** @type {string} */ intent = '') => {
  const form = { fields, closest: () => null };
  const sent = { form, fields, error: () => {}, event: { submitter: { value: intent } } };
  return feature.forms?.[name](/** @type {any} */ (sent));
};

await store.initStore();
check(store.currentRole() === 'owner', 'the owner opens the company');
let stale = 0;
rolesSection(() => { stale += 1; });
await settle(() => !rolesSection().includes('Loading'));
check(rolesSection().includes('No custom roles yet'), 'the roles card lists none');
feature.actions?.['access-new'](/** @type {any} */ ({ dataset: {} }), /** @type {any} */ ({}));
check(rolesSection().includes('data-form="access-role"'), 'the editor opens');

const role = {
  name: 'Engineering head', departments: 'Engineering', costCenters: '',
  perm: ['people:change', 'awards:change', 'awards:approve', 'exercises:change', 'awards:view'],
};
submit('access-role', role, 'preview');
await settle(() => rolesSection().includes('As this role sees it'));
let html = rolesSection();
check(html.includes('Ada &lt;b&gt;Example') && !html.includes('<b>Example'), 'the preview escapes names');
check(!html.includes('Zed Hidden') && !html.includes('data-form="access-person"'), 'and has no forms');
submit('access-role', role, 'save');
await settle(() => toasts.includes('Role saved.'));
await settle(() => rolesSection().includes('Engineering head'));
const roleId = /data-act="access-edit" data-id="([^"]+)"/.exec(rolesSection())?.[1] || '';
check(roleId, 'the saved role is listed');

submit('access-invite', { email: 'member@example.test', roleId });
await settle(() => rolesSection().includes('/#/invite/'));
const token = /#\/invite\/([^"]+)"/.exec(rolesSection())?.[1];
check(stale === 1, 'the member list is marked for reading again after an invitation');
// a refused invitation or assignment keeps what was entered
const kept = (/** @type {string} */ form) => {
  const html2 = new RegExp(`data-form="${form}"[\\s\\S]*?</form>`).exec(rolesSection())?.[0] || '';
  return { html: html2, chosen: [...html2.matchAll(/<option value="([^"]*)" selected>/g)].map((m) => m[1]) };
};
const refused = async (/** @type {string} */ form, /** @type {object} */ fields) => {
  forgetDraft(form); // so that the wait below is for this refusal and not the last one
  submit(form, fields);
  await settle(() => /data-formerr>[^<]/.test(kept(form).html));
  return kept(form);
};
const again = await refused('access-invite', { email: 'owner@example.test', roleId });
check(again.html.includes('value="owner@example.test"'), 'a refused invitation keeps the email address');
check(again.chosen.join() === roleId, 'and the role chosen');
const given = await refused('access-assign', { userId: 'nobody', roleId });
check(given.chosen.join() === roleId, 'a refused assignment keeps the role chosen');
const owner = /<option value="([^"]+)">owner@example\.test/.exec(given.html)?.[1] || '';
const own = await refused('access-assign', { userId: owner, roleId });
check(owner && own.chosen.join() === `${owner},${roleId}`, 'and the member chosen');
// a refusal that arrives after another role was opened stays with the role it was typed for
feature.actions?.['access-edit'](/** @type {any} */ ({ dataset: { id: roleId } }), /** @type {any} */ ({}));
submit('access-role', { ...role, name: '', departments: 'Latecomer' }, 'save');
feature.actions?.['access-new'](/** @type {any} */ ({ dataset: {} }), /** @type {any} */ ({}));
await settle(() => toasts.some((t) => /was not saved/.test(t)));
check(!kept('access-role').html.includes('Latecomer') && !/data-formerr>[^<]/.test(kept('access-role').html),
  'another role\'s form is not filled with it');
feature.actions?.['access-close'](/** @type {any} */ ({ dataset: {} }), /** @type {any} */ ({}));
const realFetch = globalThis.fetch;
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ path, /** @type {any} */ init) => {
  if (path.endsWith('/access-invites')) throw new TypeError('the network is down');
  return realFetch(path, init);
});
const offline = await refused('access-invite', { email: 'late@example.test', roleId });
check(offline.html.includes('value="late@example.test"') && offline.chosen.join() === roleId,
  'a request that fails keeps what was entered');
globalThis.fetch = realFetch;
await feature.actions?.['access-delete'](/** @type {any} */ ({ dataset: { id: roleId } }), /** @type {any} */ ({}));
check(!toasts.includes('Role deleted.') && /in role|another one first/.test(rolesSection()),
  'a role with an invitation out is not deleted, and the page says why');
who = 'member';
await post('/invites/accept', { token });

// the member's app
feature.reset?.();
asked.length = 0;
await store.initStore();
check(store.currentRole() === 'custom' && store.loadData('member@example.test') === null, 'no company is loaded');
check(!store.canWrite(), 'the app does not treat them as a writer of the record');
check(!asked.some((a) => a.includes('/data')), 'and never asked for it');
restrictedPage();
await settle(() => !restrictedPage().includes('Loading'));
html = restrictedPage();
check(html.includes('Ada &lt;b&gt;Example') && !html.includes('Zed'), 'only their department, escaped');
for (const form of ['access-person-add', 'access-person', 'access-draft', 'access-exercise']) {
  check(html.includes(`data-form="${form}"`), `the ${form} form is offered`);
}
check(!html.includes('data-form="access-company"') && !html.includes('Cap table') && !html.includes('.csv'),
  'nothing the role was not given');
check(rolesSection() === '', 'no role editor for them');

const saved = async (/** @type {string} */ message) => {
  const before = drawn;
  await settle(() => toasts.includes(message) && drawn > before);
};
submit('access-person', { id: 'ada', title: 'Lead', name: '' });
await saved('Person saved.');
check(restrictedPage().includes('Lead'), 'the page shows the change');
submit('access-draft', {
  name: 'Refresh', holderId: 'ada', poolId: 'plan', shares: '100', strike: '1.5', optionType: 'ISO', months: '48',
  cliffMonths: '12', vestStart: '',
});
await saved('Draft saved.');
const draftId = /data-act="access-approve" data-id="([^"]+)"/.exec(restrictedPage())?.[1];
await feature.actions?.['access-approve'](/** @type {any} */ ({ dataset: { id: draftId } }), /** @type {any} */ ({}));
check(toasts.includes('Draft approved.'), 'approving a draft');
submit('access-exercise', { grantId: 'g', shares: '9999', date: '' });
await settle(() => restrictedPage().includes('role="alert" data-formerr>') && /data-formerr>[^<]/.test(restrictedPage()));
check(!toasts.includes('Exercise recorded.'), 'a refused save says why beside the form');
submit('access-exercise', { grantId: 'g', shares: '10', date: '' });
await saved('Exercise recorded.');
check(!asked.some((a) => /\/data$/.test(a)), 'no save went through the whole record');
