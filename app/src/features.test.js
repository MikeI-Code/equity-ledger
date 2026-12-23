// @ts-check
// The sidebar and palette order is part of how the app behaves, and it is not inside any page's HTML: this
// checks that the entries the feature modules register land where they were when main.js listed them all.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appFeatures } from './features.js';
import { createRegistry } from './registry.js';

const main = readFileSync(new URL('./main.js', import.meta.url), 'utf8');
const literal = /const NAV_GROUPS = (\[\n[\s\S]*?\n\]);/.exec(main)?.[1];
assert.ok(literal, 'main.js no longer declares NAV_GROUPS');
/** @type {[string, [string, string][]][]} */
const base = JSON.parse(literal.replaceAll("'", '"').replace(/,(\s*\])/g, '$1'));

const registry = createRegistry();
for (const feature of appFeatures(/** @type {any} */ ({}))) registry.register(feature);
const groups = Object.fromEntries(
  registry.navigation(base).map(([group, entries]) => [group, entries.map(([page]) => page).join(' ')]),
);

assert.deepEqual(groups, {
  Overview: 'dashboard',
  Ownership: 'captable voting stakeholders employees slips',
  Equity: 'issue waiting cofounder certificates grants manage safes ledger',
  Fundraising: 'raise fundraise rounds updates rights dataroom',
  Modeling: 'safemodel round waterfall sale scenarios valuation',
  Governance: 'compliance deadlines consents decisions board',
  Documents: 'documents packages templates reports portal',
  Company: 'entity settings setup companies security how',
});
assert.deepEqual(registry.parents(), {
  consent: 'consents',
  report: 'reports',
  'report-builder': 'reports',
  scenario: 'scenarios',
  template: 'templates',
});

console.log('pass  feature navigation');
