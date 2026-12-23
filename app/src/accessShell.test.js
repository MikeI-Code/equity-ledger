// @ts-check
// node src/accessShell.test.js : the whole app, signed in as a member with a custom role. Every route shows their
// own page, none asks the server for the company, and the built-in pages never draw.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { asserter } from './testCompany.js';

const check = asserter();
const app = await bootApp(null);
/** @type {string[]} */
const asked = [];
const answers = /** @type {Record<string, object>} */ ({
  '/config': { server: true, signup: { open: false } },
  '/me': { user: { id: 'u1', email: 'member@example.test', name: 'Member Person' }, twoStep: { enabled: false } },
  '/companies': { companies: [{ id: 'co_1', name: 'Acme Test Inc.', role: 'custom' }] },
  '/companies/co_1/access': {
    version: 3,
    view: {
      companyName: 'Acme Test Inc.', asOf: '2026-06-15',
      role: { name: 'People team', permissions: { people: ['view'] }, departments: ['Engineering'], costCenters: [] },
      people: [{ id: 'ada', name: 'Ada Example' }],
    },
  },
});
Object.assign(globalThis, {
  fetch: async (/** @type {string} */ url) => {
    const path = url.replace('/api/account', '');
    asked.push(path);
    const body = answers[path];
    return new Response(JSON.stringify(body || { error: { code: 'not_found', message: 'Not found.' } }), {
      status: body ? 200 : 404, headers: { 'content-type': 'application/json' },
    });
  },
});
Object.assign(window, { addEventListener() {} });

// by address, so that the type checker does not follow this into the unchecked store
const store = await import(new URL('./store.js', import.meta.url).href);
await store.initStore();
const wait = async () => {
  for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r));
};

for (const page of ['dashboard', 'captable', 'stakeholders', 'ledger', 'reports', 'settings', 'grant/g1']) {
  app.show('#/' + page);
  await wait();
  const html = app.show('#/' + page);
  check(html.includes('Your role is <b>People team</b>') && html.includes('Ada Example'), `${page} shows their page`);
  check(!html.includes('href="#/captable"') && !html.includes('href="#/ledger"'), `${page} has no links elsewhere`);
}
check(!asked.some((path) => path.endsWith('/data')), 'the company record was never asked for');
check(!asked.some((path) => path.includes('/api/sign')), 'and no signing calls are made for them');
assert.ok(app.show('#/companies').includes('Your role does not include the member list.'));
process.exit(0);
