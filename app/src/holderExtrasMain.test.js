// @ts-check
// node src/holderExtrasMain.test.js : the holder page's handlers. The slider redraws the figures in place,
// beneficiaries are fetched only when asked for, saved as typed, and forgotten at sign-out.
import assert from 'node:assert/strict';
import { holderExtrasState, installHolderExtras, resetHolderExtras } from './holderExtrasMain.js';

/** @type {Record<string, (event: any) => void>} */
const listeners = {};
const card = { innerHTML: '' };
const results = { innerHTML: '' };
const slider = { value: '1', dataset: { valuePrice: '' } };
const typed = { value: '1', dataset: { valuePrice: '' } };
/** @type {any} */ (globalThis).document = {
  addEventListener: (/** @type {string} */ type, /** @type {(event: any) => void} */ handler) => {
    listeners[type] = handler;
  },
  querySelector: (/** @type {string} */ selector) => ({
    '[data-beneficiaries]': card, '[data-value-results]': results,
  })[selector] || null,
  querySelectorAll: () => [slider, typed],
};

/** @type {[string, object | undefined][]} */
const calls = [];
let signedOut = false;
let refuse = 0;
const valueView = {
  min: 1, max: 10, start: 2, shares: { vested: 100, unvested: 0 }, awards: [], phantoms: [],
};
installHolderExtras({
  api: async (path, body) => {
    calls.push([path, body]);
    if (refuse) throw Object.assign(new Error('Refused.'), { status: refuse });
    return { beneficiaries: /** @type {any} */ (body)?.beneficiaries || [] };
  },
  view: () => ({ snapshot: { valueView } }),
  signedOut: () => {
    signedOut = true;
  },
});
const settle = () => new Promise((resolve) => setImmediate(resolve));
const click = async (/** @type {string} */ act, id = '') => {
  const button = { dataset: { holderAct: act, id } };
  listeners.click({ target: { closest: () => button } });
  await settle();
};

slider.value = '7.123456';
listeners.input({ target: slider });
assert.match(results.innerHTML, /\$712\.35/, 'the figures follow the slider');
assert.equal(typed.value, '7.123456', 'and so does the typed price, to the six places prices are stored with');
slider.value = '99';
listeners.input({ target: slider });
assert.match(results.innerHTML, /\$1,000\.00/, 'held inside the range');
assert.equal(calls.length, 0);

await click('beneficiary-open');
assert.deepEqual(calls, [['/beneficiaries', undefined]], 'read only when asked');
assert.match(card.innerHTML, /Person 1/);
for (const [name, value] of [['name', 'Dee Example'], ['percent', '100']]) {
  listeners.input({ target: { name, value, dataset: { beneficiary: '0' } } });
}
await click('beneficiary-add');
assert.match(card.innerHTML, /value="Dee Example"[\s\S]*Person 2/, 'what was typed survives a redraw');
await click('beneficiary-remove', '1');
const error = { textContent: '' };
const form = { querySelector: () => error };
const submit = async () => {
  listeners.submit({ target: { closest: () => form }, preventDefault: () => {} });
  await settle();
};
refuse = 400;
await submit();
assert.equal(error.textContent, 'Refused.', 'a refusal is shown on the form, which stays filled in');
assert.equal(holderExtrasState().beneficiaries?.length, 1);
refuse = 0;
await submit();
assert.match(JSON.stringify(calls.at(-1)), /Dee Example/);
assert.match(card.innerHTML, /Saved\./);
assert.equal(holderExtrasState().beneficiaries, null, 'closed after saving');

refuse = 401;
await click('beneficiary-open');
assert.ok(signedOut, 'an ended session goes back to sign-in');
resetHolderExtras();
assert.deepEqual(holderExtrasState(), { price: null, beneficiaries: null, message: '' });
console.log('holder page handlers ok');
