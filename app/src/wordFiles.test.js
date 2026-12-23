// @ts-check
// The server side of Word templates: who may add and read, what is refused, encryption, and that a stored file never
// changes.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { putWordFile, getWordFile } from '../api/_lib/accounts/wordFiles.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { loadKeys } from '../api/_lib/accounts/datakey.js';
import { docx, para, run } from './testDocx.js';

const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex') };
const keys = loadKeys(env);
const store = new MemoryAccountStore();
for (const id of ['comp_one', 'comp_two']) {
  await store.insertCompany({ id, name: 'Acme Test Inc.', createdBy: 'u_owner', createdAt: 1 },
    { userId: id === 'comp_one' ? 'u_owner' : 'u_other', companyId: id, role: 'owner', createdAt: 1 },
    { companyId: id, version: 1, ciphertext: '', iv: '', tag: '', keyId: '', updatedAt: 1, updatedBy: 'u_owner' });
}
await store.putMembership({ userId: 'u_view', companyId: 'comp_one', role: 'viewer', createdAt: 1 });
const owner = { user: { id: 'u_owner' } };
const bytes = docx(para('{{holder.name}}'));
const upload = { companyId: 'comp_one', fileId: 'wf_first', bytes };

assert.deepEqual(await putWordFile(store, keys, owner, upload), { id: 'wf_first', size: bytes.length });
assert.deepEqual(new Uint8Array(await getWordFile(store, keys, owner, 'comp_one', 'wf_first')), bytes);
assert(!JSON.stringify(/** @type {any} */ (store.d).wordFiles).includes('holder'), 'stored as ciphertext');
const viewer = { user: { id: 'u_view' } };
assert((await getWordFile(store, keys, viewer, 'comp_one', 'wf_first')).length, 'a viewer may read');
await assert.rejects(() => putWordFile(store, keys, viewer, { ...upload, fileId: 'wf_viewer' }), /view-only/);
await assert.rejects(() => putWordFile(store, keys, owner, upload), /already stored/);
await assert.rejects(() => getWordFile(store, keys, { user: { id: 'u_other' } }, 'comp_one', 'wf_first'), /not found/);
await assert.rejects(() => getWordFile(store, keys, { user: { id: 'u_other' } }, 'comp_two', 'wf_first'), /not found/);
const macro = docx(para('x'), { 'word/vbaProject.bin': 'x' });
await assert.rejects(() => putWordFile(store, keys, owner, { ...upload, fileId: 'wf_macro', bytes: macro }), /macros/);
const tracked = docx(para(`<w:del w:id="1">${run('x')}</w:del>`));
await assert.rejects(() => putWordFile(store, keys, owner, { ...upload, fileId: 'wf_del', bytes: tracked }), /tracked/);
assert.equal(await store.countWordFiles('comp_one'), 1, 'refused files are not kept');

const response = await handleAccount(new Request('https://equity.example.test/api/account/companies/comp_one/'
  + 'word-templates/wf_first/file', { method: 'PUT', body: bytes.slice() }), env, { store });
assert.equal(response.status, 415, 'the raw upload is checked by type and origin');

await store.deleteCompany('comp_one');
assert.equal(await store.countWordFiles('comp_one'), 0, 'deleting the company removes its files');
console.log('word files ok');
