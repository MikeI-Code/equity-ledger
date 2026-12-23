// @ts-check
// The sidebar and palette order and labels are part of how the app behaves, and it is not inside any page's HTML: this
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
  registry
    .navigation(base)
    .map(([group, entries]) => [group, entries.map(([page, label]) => `${page}=${label}`).join('|')]),
);

// as main.js listed them before the features were moved out, plus the pages added since
assert.deepEqual(groups, {
  Overview: ['dashboard=Overview'].join('|'),
  Ownership: [
    'captable=Ownership table',
    'voting=Voting power',
    'stakeholders=Stakeholders',
    'employees=Team equity',
    'slips=Equity statements',
  ].join('|'),
  Equity: [
    'issue=Issue equity',
    'waiting=Equity in waiting',
    'cofounder=Add a co-founder',
    'certificates=Share certificates',
    'grants=Grants & awards',
    'manage=Manage equity',
    'departure=Person leaves',
    'equity-events=Splits & repricing',
    'tenders=Tender offers',
    'safes=SAFEs & notes',
    'ledger=Transaction ledger',
  ].join('|'),
  Fundraising: [
    'raise=Raise funds',
    'fundraise=SAFE fundraise',
    'rounds=Funding history',
    'updates=Investor updates',
    'rights=Investor rights',
    'dataroom=Deal room',
  ].join('|'),
  Modeling: [
    'safemodel=Model SAFEs',
    'proforma=Pro forma cap table',
    'round=Model a round',
    'waterfall=Exit payout',
    'sale=Sale & acceleration',
    'scenarios=Scenarios',
    'valuation=Valuation',
  ].join('|'),
  Governance: [
    'compliance=Compliance & tax',
    'deadlines=Deadlines',
    'expense=Expense reports',
    'consents=Consents',
    'offers=Offers & approvals',
    'exercises=Exercises & cash-outs',
    'decisions=Decisions',
    'board=Board of directors',
  ].join('|'),
  Documents: [
    'documents=Documents',
    'packages=Packages',
    'word-templates=Word templates',
    'templates=Agreement templates',
    'reports=Reports',
    'import-sheet=Import',
    'portal=Holder portal|holder-access=Holder views',
    'notices=Emails and updates',
  ].join('|'),
  Company: [
    'entity=Company profile',
    'settings=Share classes & plans',
    'currency=Currency',
    'setup=Company setup',
    'companies=Companies',
    'security=Security',
    'apikeys=API keys',
    'how=How it works',
  ].join('|'),
});
assert.deepEqual(registry.parents(), {
  consent: 'consents',
  plan: 'settings',
  report: 'reports',
  'report-builder': 'reports',
  'word-template': 'word-templates',
  'import-sheet': 'reports',
  'report-run': 'reports',
  scenario: 'scenarios',
  template: 'templates',
});

console.log('pass  feature navigation');
