// @ts-check
// node src/signedCopy.test.js : after signing, the holder and the company can read again what was signed, as it was
// stored then, not as today's records would word it.
import { asserter, company, tx } from './testCompany.js';
import { grantOf } from './testAdmin.js';
import { TOKEN, offerServer } from './testOfferServer.js';
import { offersHtml } from './offerPortalView.js';
import { requestsHtml, signedExerciseHtml } from './exercisePortalView.js';

const assert = asserter();
const data = company({
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000, issuePrice: 0.1 }],
  fmvs: [{ id: 'fmv', date: '2026-06-01', value: 4, type: 'appraisal' }],
  ledger: [
    tx('reserve', 'pool', '2023-06-01', { poolId: 'plan', shares: 2000 }),
    grantOf('g1', 'ada', 480),
    grantOf('n1', 'ada', 100, { date: '2026-12-01' }),
    tx('off', 'offer', '2026-12-02', { grantId: 'n1', status: 'offered', expiresOn: '2027-01-31' }),
  ],
});
const first = data.company.name;
const server = offerServer(data);
const ada = await server.signIn('ada', 'ada@example.test');
const post = (/** @type {string} */ path, /** @type {object} */ body) => (
  server.call(path, { method: 'POST', cookie: ada, body: /** @type {any} */ (body) }));
const me = async () => (await server.call('/me', { cookie: ada })).json;

const offered = (await me()).offers[0];
await post('/offers/n1', { response: 'accept', name: 'Ada Typed', termsHash: offered.termsHash });
const choice = { grantId: 'g1', shares: 10 };
const { quote } = (await post('/requests/quote', choice)).json;
await post('/requests', { ...choice, name: 'Ada Signed', termsHash: quote.termsHash });

// the wording stored with each signature
for (const kept of /** @type {any[]} */ (await server.store.list('requests'))) {
  const row = kept.value;
  const wording = (/** @type {string} */ title) => ({ title, html: '<p>Wording as signed</p>' });
  if (row.kind === 'offer') row.terms.documents = [wording('Old grant notice')];
  else row.signed.terms.agreement = wording('Old exercise agreement');
  await server.store.put('requests', row.id, row, { holderId: row.holderId });
}
// then the records move on
data.company.name = 'Renamed Test Company';
server.save(data);

const view = await me();
const asHolder = String(requestsHtml(view)) + String(offersHtml(view));
assert(asHolder.split('View what was signed').length === 3, 'the holder gets a view for each signature');
assert(asHolder.includes('Old exercise agreement') && asHolder.includes('Old grant notice')
  && asHolder.includes('Ada Signed') && asHolder.includes('Ada Typed'), 'with the stored wording and names');
const copies = asHolder.match(/<details class="signed-copy">[\s\S]*?<\/table>/g) || [];
assert(copies.length === 2 && copies.every((c) => c.includes(first) && !c.includes('Renamed Test Company')),
  'the terms are those stored');

const requests = (await server.call('/requests', { token: TOKEN })).json.requests;
assert(String(signedExerciseHtml(requests[0].signed)).includes('Old exercise agreement'), 'the company reads it too');
const offers = (await server.call('/admin/offers', { token: TOKEN })).json;
assert(offers.accepted?.[0]?.signed.terms.documents[0].title === 'Old grant notice', 'and the accepted offer');
assert(signedExerciseHtml(null) === '' && signedExerciseHtml({ name: 'x' }) === '', 'nothing stored, no link');
