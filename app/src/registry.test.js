// @ts-check
// The feature registry: lookups, clashes, the order of navigation entries and the live context.
import assert from 'node:assert/strict';
import { createRegistry, liveContext } from './registry.js';

const registry = createRegistry();
/** @type {string[]} */
const calls = [];
registry.register({
  pages: { one: () => '<p>one</p>' },
  parents: { detail: 'one' },
  actions: { 'x-special': () => 'special' },
  actionPrefixes: { 'x-': () => 'prefix' },
  forms: { save: () => false },
  saved: { save: 'Kept.' },
  nav: [{ group: 'A', page: 'one', label: 'One', after: null }],
  listeners: { change: () => calls.push('first') },
  commands: () => [{ title: 'Do one', group: 'Actions', run: () => {} }],
});
registry.register({
  nav: [
    { group: 'A', page: 'two', label: 'Two', after: 'one' },
    { group: 'B', page: 'three', label: 'Three' },
  ],
  listeners: { change: () => calls.push('second') },
});

const button = /** @type {HTMLElement} */ ({});
const event = /** @type {any} */ (/** @type {Event} */ ({}));
assert.equal(registry.pages().one(''), '<p>one</p>');
assert.deepEqual(registry.parents(), { detail: 'one' });
assert.equal(registry.action('x-special')?.(button, event), 'special');
assert.equal(registry.action('x-other')?.(button, event), 'prefix');
assert.equal(registry.action('y'), null);
assert.equal(registry.action('constructor'), null);
assert.equal(registry.form('toString'), null);
assert.ok(registry.form('save'));
assert.equal(registry.savedText('save'), 'Kept.');
assert.equal(registry.savedText('other'), '');
registry.emit('change', event);
registry.emit('input', event);
assert.deepEqual(calls, ['first', 'second']);
assert.equal(registry.commands().length, 1);

/** @type {[string, [string, string][]][]} */
const builtIn = [['A', [['zero', 'Zero']]]];
assert.deepEqual(registry.navigation(builtIn), [
  [
    'A',
    [
      ['one', 'One'],
      ['two', 'Two'],
      ['zero', 'Zero'],
    ],
  ],
  ['B', [['three', 'Three']]],
]);
assert.equal(builtIn[0][1].length, 1, 'the built-in list is not changed');

assert.throws(() => registry.register({ pages: { one: () => '' } }), /registered twice/);
assert.throws(() => registry.register({ forms: { save: () => true } }), /registered twice/);
const lost = createRegistry();
lost.register({ nav: [{ group: 'A', page: 'p', label: 'P', after: 'missing' }] });
assert.throws(() => lost.navigation(builtIn), /not in A/);

let open = 'first company';
const context = liveContext(() => ({ data: open }));
assert.equal(context.data, 'first company');
open = 'second company';
assert.equal(context.data, 'second company');
console.log('registry: ok');
