// @ts-check
// node src/offerTemplates.test.js : an offer keeps the wording it was sent with. A template uploaded afterwards is
// neither shown nor recorded until the award is sent again.
import assert from 'node:assert/strict';
import { encryptBytes, loadKeys } from '../api/_lib/accounts/datakey.js';
import { MemorySigningStore } from '../api/_lib/signing/store.js';
import { offerEntry } from './offerRows.js';
import { docx, para } from './testDocx.js';
import { templatesInUse } from './wordDocs.js';
import { offerServer, BASE_ENV, COMPANY } from './testOfferServer.js';
import { company, tx } from './testCompany.js';
import { grantOf } from './testRequestCompany.js';

const keys = loadKeys(BASE_ENV);
const version = (/** @type {string} */ id, /** @type {string} */ at) => (
  { id, fileName: `${id}.docx`, size: 1, sha256: id, fields: [], at, by: 'owner@example.test' });

/** An option offered while version one of the company's notice was in use. */
async function world({ signed = false, kept = true } = {}) {
  const sentAt = new Date(2026, 11, 20, 12);
  const data = company({
    fmvs: [{ id: 'fmv', date: '2026-06-01', value: 4, type: 'appraisal' }],
    ledger: [tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 2000 }),
      grantOf('g1', 'ada', 480, { awardType: 'NSO', optionType: 'NSO', date: '2026-12-01' })],
  });
  data.wordTemplates = [{ id: 'wt', name: 'Our notice', purpose: 'grant_notice',
    versions: [version('wf_version_one', '2026-06-01T00:00:00.000Z')] }];
  const offer = offerEntry('owner@example.test', '2026-12-20', {
    grantId: 'g1', expiresOn: '2027-01-15', ...(signed ? { envelopeId: 'env1' } : {}),
    ...(kept ? { templates: templatesInUse(data) } : {}),
  });
  data.ledger.push({ ...offer, recorded: sentAt.toISOString() });
  const signing = /** @type {any} */ (new MemorySigningStore());
  const server = offerServer(data, signed ? { signing, env: { SIGNUDOC_URL: 'https://sign.test',
    SIGNUDOC_API_KEY: 'k', SIGNUDOC_WEBHOOK_SECRET: 's' } } : { signing });
  signing.d.envelopes.env1 = { id: 'env1', companyId: COMPANY, docRef: 'grant:g1', status: 'signed',
    createdAt: sentAt.getTime(), signers: [{ id: 's1', ref: 'holder-ada', email: 'ada@example.test',
      status: 'signed', signedAt: sentAt.getTime() }] };
  const word = (/** @type {string} */ id, /** @type {string} */ text) => server.accounts.insertWordFile({
    id, companyId: COMPANY, size: 1, createdAt: 1,
    file: encryptBytes(keys, COMPANY, Buffer.from(docx(para(text))), `wordtpl:${id}:file`),
  });
  await word('wf_version_one', 'FAIR VALUE, dated {{today}}');
  await word('wf_version_two', 'PRICE YOU PAID');
  const cookie = await server.signIn('ada', 'ada@example.test');
  const upload = () => {
    data.wordTemplates[0].versions.push(version('wf_version_two', new Date(server.clock.now).toISOString()));
    server.save(data);
  };
  const shown = async () => {
    const me = await server.call('/me', { cookie });
    assert.equal(me.status, 200, JSON.stringify(me.json));
    return me.json.offers[0];
  };
  return { server, data, cookie, upload, shown };
}

for (const [signed, kept] of [[false, true], [true, true], [false, false], [true, false]]) {
  const how = `${signed ? 'signed' : 'typed'} offer, versions ${kept ? 'kept' : 'not kept'}`;
  const { server, cookie, upload, shown } = await world({ signed, kept });
  const before = await shown();
  assert.match(before.terms.documents?.[0]?.html || '', /FAIR VALUE/, how);
  server.clock.now += 1000;
  upload();
  const after = await shown();
  assert.equal(after.terms.documents[0].versionId, 'wf_version_one', how);
  assert.equal(after.termsHash, before.termsHash, how);
  assert.match(after.terms.documents[0].html, /December 20, 2026|2026-12-20|20 December 2026/, `${how}: dated when sent`);
  const answer = await server.call('/offers/g1', { method: 'POST', cookie,
    body: { response: 'accept', name: 'Ada Example', termsHash: after.termsHash } });
  assert.equal(answer.status, 200, `${how}: ${JSON.stringify(answer.json)}`);
  const [row] = await server.store.list('requests');
  assert.equal(/** @type {any} */ (row.value).terms.documents[0].versionId, 'wf_version_one', how);
}

// sending the award again takes the new wording; moving the last day does not
{
  const { server, data, upload, shown } = await world();
  server.clock.now += 1000;
  upload();
  const add = (/** @type {{ expiresOn: string, templates?: Record<string, string> }} */ offer) => {
    data.ledger.push({ ...offerEntry('owner@example.test', '2026-12-24', { grantId: 'g1', ...offer }),
      recorded: new Date(server.clock.now).toISOString() });
    server.save(data);
  };
  add({ expiresOn: '2027-01-20' });
  assert.equal((await shown()).terms.documents[0].versionId, 'wf_version_one');
  add({ expiresOn: '2027-01-21', templates: templatesInUse(data) });
  assert.equal((await shown()).terms.documents[0].versionId, 'wf_version_two');
}
console.log('offerTemplates: ok');
