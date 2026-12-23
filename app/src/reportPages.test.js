// @ts-check
// node src/reportPages.test.js : the reports page copes with a saved report it does not recognise.
import { reportFeature } from './reportPages.js';
import { asserter, company } from './testCompany.js';

const assert = asserter();
const esc = (/** @type {unknown} */ s) => String(s ?? '').replace(/</g, '&lt;');
const data = company({ customReports: [{ id: 'rep_x', base: 'no-such-report', name: 'Old <b> one', opts: {} }] });
let saves = 0;
const ctx = /** @type {any} */ ({
  data, esc, asOfBar: () => '', query: () => new URLSearchParams('tab=custom'),
  save: () => { saves += 1; }, render: () => {},
});
const feature = reportFeature(ctx);
let html = '';
try {
  html = /** @type {any} */ (feature.pages).reports();
} catch (e) {
  assert(false, 'the page renders: ' + /** @type {Error} */ (e).message);
}
assert(html.includes('does not have the report') && html.includes('Old &lt;b> one'), 'it says why, by name');
assert(html.includes('data-act="rp-del" data-id="rep_x"'), 'and offers to remove it');
/** @type {any} */ (feature.actions)['rp-del']({ dataset: { id: 'rep_x' } });
assert(!data.customReports.length && saves === 1, 'removing it saves');
