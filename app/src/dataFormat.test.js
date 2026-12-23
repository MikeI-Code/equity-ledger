// @ts-check
// Company data says which format wrote it, and a server that does not know that format will neither read nor save it.
// This is what protects a later rollback; the releases from before the mark cannot be protected this way.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import * as svc from '../api/_lib/accounts/service.js';
import { loadKeys, encryptJson } from '../api/_lib/accounts/datakey.js';
import { DATA_FORMAT } from '../api/_lib/accounts/dataFormat.js';
import { company, tx } from './testCompany.js';

const store = new MemoryAccountStore();
const keys = loadKeys({ DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex') });
const now = Date.parse('2026-06-15T12:00:00Z');
await store.insertUser({ id: 'u', email: 'owner@acme.test', name: 'Ada Example', createdAt: now });
const auth = { user: { id: 'u', email: 'owner@acme.test' } };
const data = company({ stakeholders: [], classes: [], ledger: [
  tx('c', 'correction', '2024-01-02', { targetId: 'gone', action: 'void', reason: 'entered twice' })] });

/** The code of the refusal, or '' when the call went through. */
const refusal = (/** @type {Promise<unknown>} */ call) => call.then(() => '', (e) => `${e.status} ${e.code}`);
const NEWER = '422 data_too_new';

const made = await svc.createCompany(store, keys, auth, { name: 'Acme Test Inc.', data }, now);
const id = made.company.id;
let read = await svc.getCompanyData(store, keys, auth, id);
assert.equal(read.data.dataFormat, DATA_FORMAT, 'a new company is marked with the format');

// a save that leaves the mark out, as the app does before it reloads, is marked again
await svc.putCompanyData(store, keys, auth, id, { data, ifMatch: 1 }, now);
read = await svc.getCompanyData(store, keys, auth, id);
assert.equal(read.data.dataFormat, DATA_FORMAT, 'a save is marked with the format');

const later = { ...read.data, dataFormat: DATA_FORMAT + 1 };
assert.equal(await refusal(svc.putCompanyData(store, keys, auth, id, { data: later, ifMatch: 2 }, now)), NEWER,
  'data from a newer format cannot be saved');
assert.equal(await refusal(svc.createCompany(store, keys, auth, { name: 'Later Inc.', data: later }, now)), NEWER,
  'nor made into a company');

// what a newer release left behind
await store.casData(id, 2, { companyId: id, version: 3, ...encryptJson(keys, id, later), updatedAt: now,
  updatedBy: 'u' });
assert.equal(await refusal(svc.getCompanyData(store, keys, auth, id)), NEWER, 'and is not read');
assert.equal(await refusal(svc.putCompanyData(store, keys, auth, id, { data, ifMatch: 3 }, now)), NEWER,
  'so an older server cannot save over it');
await svc.restoreVersion(store, keys, auth, id, 2, 3, now);
assert.equal((await svc.getCompanyData(store, keys, auth, id)).version, 4, 'an owner can go back to a readable one');
assert.equal(await refusal(svc.restoreVersion(store, keys, auth, id, 3, 4, now)), NEWER, 'but not to the newer one');
// a company the first release can read in full is stored exactly as sent
const old = await svc.createCompany(store, keys, auth, { name: 'Plain Inc.', data: { ...data, ledger: [] } }, now);
assert.equal((await svc.getCompanyData(store, keys, auth, old.company.id)).data.dataFormat, undefined);
console.log('data format ok');
