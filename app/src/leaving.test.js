// @ts-check
// node src/leaving.test.js : changes that are not saved (offline, changed elsewhere, or refused) are never dropped
// without being asked first: opening another company, signing out, and closing the tab.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { company } from './testCompany.js';

const app = await bootApp(null);
/** @type {'ok' | 'offline' | 'conflict' | 'refused'} */
let mode = 'ok';
const stored = /** @type {Record<string, any>} */ ({
  co_1: company({ company: { name: 'Acme Test Inc.' } }), co_2: company({ company: { name: 'Bravo Test Inc.' } }),
});
/** @type {string[]} */
const posted = [];
const reply = (/** @type {number} */ status, /** @type {object} */ body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
  const path = url.replace('/api/account', '');
  const method = init.method || 'GET';
  if (method === 'POST') posted.push(path);
  if (path === '/config') return reply(200, { server: true });
  if (path === '/me') return reply(200, { user: { id: 'u1', email: 'ada@example.test' }, twoStep: {} });
  if (path === '/companies' && method === 'GET') {
    return reply(200, { companies: Object.keys(stored).map((id) => ({ id, name: id, role: 'owner' })) });
  }
  const id = /^\/companies\/(co_\d)\/data$/.exec(path)?.[1];
  if (id && method === 'GET') return reply(200, { role: 'owner', version: 1, data: stored[id] });
  if (id && method === 'PUT') {
    if (mode === 'offline') throw new TypeError('offline');
    if (mode === 'conflict') return reply(409, { error: { code: 'conflict', message: 'Changed.', version: 2 } });
    if (mode === 'refused') return reply(422, { error: { code: 'refused', message: 'Refused.' } });
    stored[id] = JSON.parse(init.body).data;
    return reply(200, { version: 2 });
  }
  return reply(200, { company: { id: 'co_2' } });
});
// by address, so that the type checker does not follow this into the unchecked store
const store = await import(new URL('./store.js', import.meta.url).href);
await store.initStore();
const wait = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r));
};
const open = () => store.currentCompany().id;
const name = () => store.loadData('ada@example.test').company.name;
const dirty = async () => {
  await store.reloadCompany();
  const data = store.loadData('ada@example.test');
  data.company.name = 'Unsaved Name Inc.';
  store.saveData('ada@example.test', data);
  await store.flush();
};
/** Whether closing the tab is held up. */
const tabHeld = () => {
  let held = false;
  const listeners = /** @type {any} */ (window).listeners.beforeunload;
  for (const listener of listeners) listener({ preventDefault: () => { held = true; }, returnValue: '' });
  return held;
};
const switchTo = async (/** @type {string} */ id) => {
  const form = await app.change({ dataset: { coSwitch: '' }, value: id });
  await wait();
  return form;
};
const signOut = async () => {
  await app.click({ act: 'signout' });
  await wait();
};

app.show('#/dashboard');
assert.equal(tabHeld(), false, 'nothing unsaved: the tab closes');
for (mode of /** @type {const} */ (['offline', 'conflict', 'refused'])) {
  await dirty();
  assert.equal(tabHeld(), true, `${mode}: closing the tab asks`);

  app.decline();
  await switchTo('co_2');
  assert.equal(open(), 'co_1', `${mode}: staying keeps the company`);
  assert.equal(name(), 'Unsaved Name Inc.', `${mode}: and what was not saved`);

  app.decline();
  await signOut();
  assert.ok(store.currentUser(), `${mode}: staying keeps you signed in`);
  assert.equal(name(), 'Unsaved Name Inc.');
  assert.ok(!posted.includes('/logout'));

  await assert.rejects(store.createCompany('Third Test Inc.'), /./);
  assert.ok(!posted.includes('/companies'), `${mode}: no company is made before the question is settled`);
  await assert.rejects(store.acceptInvite('token'), /./);
  assert.ok(!posted.includes('/invites/accept'), `${mode}: nor is an invitation used up`);

  await switchTo('co_2');
  assert.equal(open(), 'co_2', `${mode}: leaving anyway, once asked`);
  await switchTo('co_1');
  assert.equal(name(), 'Acme Test Inc.');
}

mode = 'offline';
await dirty();
// the sign-in page that follows binds its form, which this page stand-in does not have
app.app.querySelector = () => /** @type {any} */ ({ addEventListener() {}, querySelector: () => null });
await signOut();
assert.equal(store.currentUser(), null, 'leaving anyway signs out');
assert.ok(posted.includes('/logout'));
console.log('pass  leaving with unsaved changes');
process.exit(0);
