// @ts-check
// Freezes what every page renders and what the main actions do, so that code can move between modules
// without changing behaviour. Also checks that every data-act and data-form on screen has a handler.
// After an intended change: UPDATE_SNAPSHOTS=1 node src/pages.test.js, then read the diff.
// DUMP_PAGES=<dir> writes each frozen string to a file, to compare two versions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { bootApp, freezeTimeAndRandom } from './testDom.js';
import { runFlows } from './testFlows.js';

const SNAPSHOT = new URL('./pages.snapshot.json', import.meta.url);

const restartRandom = freezeTimeAndRandom();
const { richCompany, bareCompany } = await import('./testFixture.js');
const { REPORTS } = await import('./reports.js');
const { TEMPLATES } = await import('./templates.js');

const company = richCompany();
restartRandom();
const app = await bootApp(company);

/** @type {Record<string, string>} */
const frozen = {};
/** @type {string[]} */
const rendered = [];
/** @type {(key: string, text: string) => void} */
const freeze = (key, text) => {
  assert.equal(frozen[key], undefined, 'key used twice: ' + key);
  frozen[key] = text;
};

const PAGES = [
  'dashboard',
  'captable',
  'captable?cols=shares,fd',
  'voting',
  'stakeholders',
  'employees',
  'slips',
  'holder-access',
  'issue',
  'waiting',
  'cofounder',
  'certificates',
  'grants',
  'manage',
  'manage?tab=83b',
  'manage?tab=givenup',
  'departure',
  'equity-events',
  'plan/new',
  'plan/missing',
  'equity-events?tab=convert',
  'equity-events?tab=reprice',
  'tenders',
  'safes',
  'ledger',
  'raise',
  'fundraise',
  'rounds',
  'updates',
  'rights',
  'dataroom',
  'safemodel',
  'round',
  'waterfall',
  'sale',
  'scenarios',
  'proforma',
  'proforma/pf_1',
  'expense',
  'expense/exp_1',
  'scenarios?type=round',
  'scenarios?compare=scn_1,scn_2',
  'valuation',
  'compliance',
  'deadlines',
  'consents',
  'consents?body=shareholder',
  'offers',
  'exercises',
  'decisions',
  'decisions?sel=dec_1',
  'board',
  'documents',
  'packages',
  'notices',
  'report-run',
  'templates',
  'reports',
  'reports?tab=custom',
  'reports?search=owner',
  'report-builder',
  'report-builder?custom=rep_2',
  'report/captable-summary?custom=rep_1',
  'portal',
  'entity',
  'settings',
  'currency',
  'setup',
  'companies',
  'security',
  'apikeys',
  'how',
  'no-such-page',
  'consent/cons_1',
  'consent/cons_2',
  'consent/missing',
  'scenario/scn_1',
  'scenario/scn_2',
  'scenario/missing',
  'report/missing',
  'template/missing',
  'word-templates',
  'import-sheet',
  'word-template/missing',
  'draft/draft_1',
  'cofounder/pkt_1',
  'setup/company',
  'setup/charter',
  'setup/admin',
  'setup/signatories',
  'setup/classes',
  'setup/holders',
  'setup/review',
  ...REPORTS.map((report) => 'report/' + report.id),
  ...TEMPLATES.map((template) => 'template/' + template.id),
];

/**
 * The detail pages of records whose ids come from the data.
 * @param {import('./types.js').CompanyData} data
 */
function recordPages(data) {
  const grants = data.ledger.filter((entry) => entry.type === 'grant');
  return [
    ...data.stakeholders.map((holder) => 'stakeholder/' + holder.id),
    ...grants.map((grant) => 'grant/' + grant.id),
    ...data.pools.map((pool) => 'plan/' + pool.id),
    ...data.stakeholders.map((holder) => 'departure?holder=' + holder.id),
    'ledger?sel=' + data.ledger[0].id,
    'stakeholders?sel=' + data.stakeholders[0].id,
  ];
}

/** @type {(prefix: string, pages: string[]) => void} */
const visit = (prefix, pages) => {
  for (const page of pages) {
    restartRandom();
    const html = app.show('#/' + page);
    rendered.push(html);
    freeze(`${prefix} ${page}`, html);
  }
};

/** The printed and downloaded output of the buttons on a set of pages. */
async function printed() {
  const seen = new Set();
  for (const html of [...rendered]) {
    for (const [, attributes] of html.matchAll(
      /<button([^>]*data-act="(?:doc|rp-gen|rp-print|cs-print|slip-open|slip-all|rounds-csv|f3921-csv|upd-open|sh-csv|ledger-csv|csv|ct-xlsx|sh-xlsx|ledger-xlsx|rounds-xlsx|f3921-xlsx|bld-csv-saved|pkt-doc|fr-print)"[^>]*)>/g,
    )) {
      /** @type {Record<string, string>} */
      const dataset = {};
      for (const [, name, value] of attributes.matchAll(/data-([\w-]+)="([^"]*)"/g)) {
        dataset[name.replace(/-(\w)/g, (_, /** @type {string} */ letter) => letter.toUpperCase())] = value;
      }
      const key = JSON.stringify(dataset);
      if (seen.has(key)) continue;
      seen.add(key);
      restartRandom();
      app.record.blobs.length = 0;
      app.record.downloads.length = 0;
      await app.click(dataset);
      const files = await Promise.all(app.record.blobs.map((blob) => blob.text()));
      freeze('print ' + key, [...app.record.downloads, ...files].join('\n'));
    }
  }
}

/**
 * Every act and form name written by the pages.
 * @param {string} attribute
 */
function namesOnScreen(attribute) {
  const names = new Set();
  for (const html of rendered) {
    for (const [, name] of html.matchAll(new RegExp(`\\s${attribute}="([^"$]+)"`, 'g'))) names.add(name);
  }
  return [...names].sort();
}

/** The source of every module that is part of the app. */
function appSource() {
  const folder = new URL('./', import.meta.url);
  return readdirSync(folder)
    .filter((file) => file.endsWith('.js') && !file.endsWith('.test.js') && !file.startsWith('test'))
    .map((file) => readFileSync(new URL(file, folder), 'utf8'))
    .join('\n');
}

/**
 * Names that no click handler compares against and no registration lists.
 * @param {string[]} names
 * @param {string} source
 * @param {{ exact: RegExp[], prefix: RegExp[] }} patterns
 */
function unhandled(names, source, patterns) {
  const exact = new Set();
  /** @type {string[]} */
  const prefixes = [];
  for (const pattern of patterns.exact) for (const [, name] of source.matchAll(pattern)) exact.add(name);
  for (const pattern of patterns.prefix) for (const [, name] of source.matchAll(pattern)) prefixes.push(name);
  return names.filter((name) => !exact.has(name) && !prefixes.some((prefix) => name.startsWith(prefix)));
}

await app.click({ act: 'none' });
visit('page', PAGES);
visit('page', recordPages(company));
await printed();

const source = appSource();
assert.deepEqual(
  unhandled(namesOnScreen('data-act'), source, {
    exact: [/\b(?:act|a|what) === '([\w-]+)'/g, /^\s*'?([\w-]+)'?: (?:\([\w, ]*\) => )?(?:on|click)\w*(?:\(.*\))?,?$/gm],
    prefix: [/act\.startsWith\('([\w-]+-)'\)/g],
  }),
  [],
  'data-act without a handler',
);
assert.deepEqual(
  unhandled(namesOnScreen('data-form'), source, {
    exact: [
      /case '([\w-]+)':/g,
      /kind [!=]== '([\w-]+)'/g,
      /data-form="([\w-]+)"\]/g,
      /dataset\.form [!=]== '([\w-]+)'/g,
      /^\s*'?([\w-]+)'?: (?:\([\w, ]*\) => )?(?:save|submit)\w*(?:\(.*\))?,?$/gm,
    ],
    prefix: [/kind\.startsWith\('([\w-]+-)'\)/g],
  }),
  [],
  'data-form without a handler',
);

await runFlows({ app, company, freeze, restartRandom });

app.load(bareCompany());
restartRandom();
rendered.length = 0;
visit(
  'empty',
  PAGES.filter((page) => !/^(report|template)\//.test(page)),
);
app.load(null);
localStorage.removeItem('el_data_ada@example.test');
visit('onboarding', ['dashboard']);

/** @type {(text: string) => string} */
const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16) + ' ' + text.length;
const summary = Object.fromEntries(Object.entries(frozen).map(([key, text]) => [key, digest(text)]));
if (process.env.DUMP_PAGES) {
  mkdirSync(process.env.DUMP_PAGES, { recursive: true });
  for (const [key, text] of Object.entries(frozen)) {
    writeFileSync(`${process.env.DUMP_PAGES}/${key.replace(/[^\w=.-]+/g, '_')}.html`, text);
  }
}
if (process.env.UPDATE_SNAPSHOTS) writeFileSync(SNAPSHOT, JSON.stringify(summary, null, 1) + '\n');
const expected = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
const changed = Object.keys({ ...expected, ...summary }).filter((key) => expected[key] !== summary[key]);
assert.deepEqual(changed, [], 'rendered output changed');
console.log(`pages: ${Object.keys(summary).length} frozen outputs match`);
process.exit(0);
