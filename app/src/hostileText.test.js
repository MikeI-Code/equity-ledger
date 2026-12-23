// @ts-check
// node src/hostileText.test.js : every page, drawn with markup typed into every name, note and file name, shows it as
// text. Server answers are stand-ins that carry the same markup.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { richCompany } from './testFixture.js';
import { appFeatures } from './features.js';

const MARK = `"'><img src=x onerror=alert(1)>`;
const RAW = '<img src=x';
/** Fields a person types, or a file or another system supplies. */
const TEXT_KEYS = new Set([
  'name', 'title', 'label', 'note', 'notes', 'reason', 'description', 'text', 'subject', 'highlights', 'lowlights',
  'asks', 'agreement', 'prior', 'actor', 'by', 'summary', 'fileName', 'filename', 'address', 'email', 'ref',
  'approvalRef', 'instructions', 'why', 'employeeId', 'costCenter', 'department', 'phone', 'appraiser', 'message',
  'statement', 'counsel', 'company', 'holderName', 'grantLabel', 'decisionNote', 'hint', 'buyer_name', 'body', 'error',
  'className', 'plan',
]);

/**
 * @param {any} value
 * @param {string} [key]
 * @returns {any} a copy with the markup added to every typed field
 */
function hostile(value, key = '') {
  if (typeof value === 'string') {
    // "body" also names the kind of a consent, and a date or an id is never typed
    const fixed = !value || !TEXT_KEYS.has(key) || /^(board|shareholder)$|^\d{4}-\d\d-\d\d/.test(value);
    return fixed ? value : value + MARK;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (['resolutions', 'tags'].includes(key) ? item + MARK : hostile(item, key)));
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hostile(v, k)]));
}

const day = '2026-06-01';
const at = '2026-06-01T00:00:00.000Z';
const base = /** @type {any} */ (richCompany());
const [ada, bo] = base.stakeholders;
const common = base.classes[0].id;
const firstGrant = base.ledger.find((/** @type {any} */ e) => e.type === 'grant');
base.tenderOffers = [{
  id: 'to_1', name: 'Offer', classId: common, price: 5, buyer: 'company', opensOn: '2026-01-01',
  closesOn: '2027-12-31', maxShares: 50, perHolderLimit: 0, holderIds: [ada.id, bo.id],
}];
base.wordTemplates = [{
  id: 'wt_1', name: 'Letter', purpose: 'grant_notice', versions: [{
    id: 'wf_1', number: 1, fileName: 'letter.docx', size: 10, sha256: 'ab', at, by: 'ada@example.test',
    fields: [{ name: 'holder_name', count: 1, outsideRow: 0 }],
  }],
}];
base.fxRates = [{ id: 'fx_1', currency: 'EUR', rate: 1.1, date: day, source: 'Bank', by: 'ada', recorded: at }];
base.ledger.push({
  id: 'tx_fix', type: 'correction', date: day, targetId: 'tx_extra3', action: 'void', reason: 'Typed twice', by: 'ada',
  recorded: at,
});
Object.assign(firstGrant, { tags: ['Tagged'], note: 'A note' });
const company = hostile(base);

// asked before the app starts: several features keep the context they were last made with
const featurePages = () => appFeatures(/** @type {any} */ ({ data: company }))
  .flatMap((feature) => Object.keys(feature.pages || {}));
const registered = featurePages();
const app = await bootApp(company);
/** The stand-in clock never runs a delayed timer, so waiting is done in turns. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

// ---------- the server, as an owner sees it ----------
const role = {
  id: 'role_1', name: 'Role', permissions: { people: ['view'] }, departments: ['Team'], costCenters: ['Centre'],
};
const member = { userId: 'u1', name: 'Member', email: 'member@example.test', role: 'custom', roleId: 'role_1' };
const request = {
  id: 'rq_1', kind: 'exercise', method: 'cash', status: 'pending', shares: 10, cost: 10, strike: 1,
  reference: 'REF', holderId: ada.id, holderName: 'Holder', grantLabel: 'ES-1', note: 'Note',
  signed: { name: 'Signer', at, terms: {} },
  payment: { paidOn: day, reference: 'Paid' }, decisionNote: 'Decided',
};
/** @type {[RegExp, unknown][]} */
const ANSWERS = [
  [/\/config$/, { server: true }],
  [/\/me$/, { user: { id: 'u0', name: 'Owner', email: 'ada@example.test' }, twoStep: { enabled: true, backupLeft: 3 } }],
  [/\/companies$/, { companies: [{ id: 'co_1', name: 'Acme', role: 'owner' }] }],
  [/\/companies\/co_1\/data$/, { role: 'owner', version: 1, data: company }],
  [/\/members$/, { members: [member], invites: [{ id: 'i1', email: 'new@example.test', role: 'viewer' }] }],
  [/\/roles$/, { roles: [role] }],
  [/\/versions$/, { versions: [{ version: 1, updatedAt: at, updatedBy: 'u1' }] }],
  [/\/api-keys$/, {
    keys: [{
      id: 'k1', name: 'Key', hint: 'eqk…', permissions: { people: ['view'] }, departments: ['Team'], costCenters: [],
      status: 'active', email: 'member@example.test',
    }],
  }],
  [/\/mcp-tokens$/, {
    role: 'owner', tokens: [{ id: 't1', name: 'Laptop', hint: 'h', status: 'active', scope: 'read' }],
  }],
  [/\/imports$/, { imports: [{ id: 'im1', createdAt: at, by: 'Assistant', via: 'MCP', counts: {}, kind: 'ledger' }] }],
  [/\/signed-imports$/, {
    imports: [{
      id: 'sg1', title: 'Signed', signerCount: 1, status: 'filed', sourceOrigin: '', completedAt: at, importedAt: at,
      importedBy: 'ada', verification: { status: 'verified' },
    }],
  }],
  [/\/documents$/, {
    documents: [{
      id: 'up1', filename: 'scan.pdf', title: 'Scan', typeLabel: 'Letter', uploadedAt: at, uploadedBy: 'ada',
      applied: [{ label: 'Applied' }], mime: 'application/pdf',
    }],
  }],
  [/\/sessions$/, { sessions: [{ id: 's1', ua: 'Firefox/1', ip: '127.0.0.1', createdAt: at, lastSeenAt: at }] }],
  [/\/portal\/requests$/, { requests: [request, { ...request, id: 'rq_2', status: 'awaiting_payment' }] }],
  [/\/admin\/status$/, {
    holders: [{ holderId: bo.id, name: 'Holder', email: 'h@example.test', guest: true, inviteLive: true }],
  }],
  [/\/admin\/uploads$/, {
    uploads: [
      { id: 'u1', filename: 'a.pdf', size: 1, note: 'Note', by: 'Sender', email: 's@example.test', status: 'pending' },
      { id: 'u2', filename: 'b.pdf', size: 1, by: 'Sender', status: 'accepted', decisionNote: 'Filed' },
    ],
  }],
  [/\/admin\/rooms$/, {
    rooms: [{
      id: 'r1', name: 'Room', folders: ['Corporate'],
      files: [{ id: 'f1', folder: 'Corporate', filename: 'deck.pdf', size: 1, addedBy: 'ada', at }],
      members: [{ id: 'm1', name: 'Investor', email: 'i@example.test', opened: 0 }],
      events: [{ name: 'Investor', email: 'i@example.test', filename: 'deck.pdf', at }],
    }],
  }],
  [/\/admin\/offers$/, {
    signing: true,
    answers: [{ grantId: 'x', holderName: 'Holder', grantLabel: 'ES-1', response: 'accept', answeredOn: day }],
  }],
  [/\/admin\/holder-settings$/, { levels: {}, beneficiaries: 1 }],
  [/\/notices(\?.*)?$/, {
    emailOn: true, kinds: [], stakeholders: 1, members: [{ userId: 'u1', name: 'Member', role: 'admin' }],
    settings: { on: {}, since: {}, offerDays: [7], windowDays: [7], statement: { frequency: 'off', monthday: 1 } },
    announcements: [{ id: 'an_1', title: 'News', body: 'Body', status: 'draft', count: 0, audience: { type: 'all' } }],
    schedules: [{ id: 'sch_1', name: 'Weekly', frequency: 'weekly', weekday: 1, recipients: ['u1'] }],
    runs: [{ period: day, name: 'Weekly', status: 'failed', error: 'Error', results: [] }],
  }],
];
const unanswered = new Set();
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url) => {
  const found = ANSWERS.find(([pattern]) => pattern.test(url));
  if (!found) unanswered.add(url);
  const body = !found ? {} : url.endsWith('/data') ? found[1] : hostile(found[1]);
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
});
const store = await import(new URL('./store.js', import.meta.url).href);
await store.initStore();
assert.equal(store.currentRole(), 'owner', 'the company is open on the stand-in server');

// ---------- every page ----------
const ids = (/** @type {any[] | undefined} */ records) => (records || []).map((record) => record.id);
const grants = company.ledger.filter((/** @type {any} */ e) => e.type === 'grant');
const DETAILS = {
  stakeholder: ids(company.stakeholders), grant: ids(grants), plan: ['new', ...ids(company.pools)],
  consent: ids(company.consents), scenario: ids(company.scenarios), proforma: ids(company.proFormas),
  expense: ids(company.expenseReports), 'word-template': ['wt_1'], draft: ids(company.drafts),
  cofounder: ids(company.packets),
};
const PAGES = [...new Set([
  ...registered,
  'captable', 'ledger', 'manage', 'manage?tab=83b', 'manage?tab=givenup', 'safes', 'raise', 'fundraise', 'rounds',
  'updates', 'rights', 'dataroom', 'board', 'documents', 'packages', 'valuation', 'compliance', 'deadlines',
  'decisions', 'decisions?sel=dec_1', 'portal', 'entity', 'settings', 'setup/holders', 'setup/review', 'companies',
  'security', 'voting', 'stakeholders', 'employees', 'slips', 'certificates', 'grants', 'dashboard', 'waterfall',
  'sale', 'round', 'safemodel', 'issue', 'waiting', 'notices?tab=announcements', 'notices?tab=reports',
  'equity-events?tab=convert', 'equity-events?tab=reprice', 'reports?tab=custom', 'report-builder?custom=rep_2',
  'report/captable-summary?custom=rep_1', `ledger?sel=${firstGrant.id}`, `stakeholders?sel=${ada.id}`,
  `departure?holder=${ada.id}`,
  ...Object.entries(DETAILS).flatMap(([page, all]) => all.map((id) => `${page}/${id}`)),
])];

/** @type {string[]} */
const failed = [];
const shown = new Set();
for (const page of PAGES) {
  app.show('#/' + page);
  await settle();
  const html = app.show('#/' + page);
  const found = html.indexOf(RAW);
  if (found >= 0) failed.push(`${page}: ${html.slice(Math.max(0, found - 90), found + 20)}`);
  const twice = html.search(/&amp;(lt|gt|quot|amp|#39);/);
  if (twice >= 0) failed.push(`${page}: text escaped twice: ${html.slice(Math.max(0, twice - 200), twice + 40)}`);
  if (html.includes('&lt;img src=x')) shown.add(page.split(/[/?]/)[0]);
}

// ---------- what appears after a button or a file ----------
const check = (/** @type {string} */ name, /** @type {string} */ html) => {
  const found = html.indexOf(RAW);
  if (found >= 0) failed.push(`${name}: ${html.slice(Math.max(0, found - 90), found + 20)}`);
  assert.ok(html.includes('&lt;img src=x'), `${name} shows the typed text`);
};
const upload = async (/** @type {string} */ form, /** @type {string} */ fileName, /** @type {string} */ content) => {
  await app.submit({ form }, /** @type {any} */ ({
    file: new File([content], fileName), kind: 'people', purpose: 'grant_notice',
  }));
  return app.app.innerHTML;
};
app.show('#/import-sheet');
check('import preview', await upload('imp-check', `people${MARK}.csv`, `Name,Email\n"${MARK.replace('"', '""')}",x\n`));
app.show('#/word-templates');
check('refused Word file', await upload('word-upload', `letter${MARK}.docx`, 'not a Word file'));
for (const [page, dataset, name] of /** @type {[string, Record<string, string>, string][]} */ ([
  ['companies', { act: 'access-edit', id: 'role_1' }, 'role editor'],
  ['notices?tab=announcements', { act: 'notice-edit', id: 'an_1' }, 'announcement editor'],
])) {
  app.show('#/' + page);
  await settle();
  await app.click(dataset);
  await settle();
  check(name, app.app.innerHTML);
}

// ---------- what the member with a custom role and the holder see ----------
const { viewHtml, permissionWords, scopeWords } = await import('./accessViewHtml.js');
const person = { id: 'p1', name: 'Person', email: 'p@example.test', title: 'Title', department: 'Team' };
const view = hostile({
  role: {
    ...role,
    permissions: {
      people: ['view', 'change'], awards: ['view', 'change'], settings: ['view', 'change'], documents: ['view'],
      exercises: ['view', 'change'],
    },
  },
  people: [person], awards: [{ holderName: 'Holder', awardType: 'ISO', label: 'ES-1', date: day }], plans: [person],
  drafts: [{ id: 'd1', name: 'Draft', rows: [{ holderName: 'Holder' }] }], exercises: [{ holderName: 'Holder' }],
  exercisable: [{ id: 'g', holderName: 'Holder', awardType: 'ISO', date: day, exercisable: 1 }], asOf: day,
  profile: { name: 'Acme', address: '1 Street', phone: '1' }, team: [member],
  captable: { totals: {}, rows: [{ holderName: 'Holder' }] },
});
const { offersHtml } = await import('./offerPortalView.js');
const { tendersHtml } = await import('./tenderPortal.js');
const { requestsHtml, awardRequestHtml } = await import('./exercisePortalView.js');
const { beneficiariesHtml, emptyExtras } = await import('./holderExtrasView.js');
const documents = [{ id: 'd', title: 'Terms', filename: 'terms.pdf', name: 'terms.pdf' }];
const holder = hostile({
  offers: [{
    grantId: 'g', termsHash: 'h', acceptBy: day, terms: {
      grantNumber: 'ES-1', company: 'Acme', holder: 'Holder', plan: 'Plan', awardType: 'ISO', documents,
      schedule: [], conditions: [{ name: 'Result', size: '1' }],
    },
  }],
  tenders: [{
    id: 't', name: 'Offer', state: 'open', buyer_name: 'x', buyer: 'Buyer', className: 'Common', price: 1,
    maxShares: 1, limit: 1, opensOn: day, closesOn: day, documents,
  }],
  exercise: { payment: { instructions: 'Pay here' }, awards: { g: { units: 1, earlyUnits: 0 } } },
  requests: [{ ...request, status: 'awaiting_payment', paid: { paidOn: day } }],
});
const quote = hostile({
  grantId: 'g', terms: { kind: 'exercise', company: 'Acme', holder: 'Holder', grantNumber: 'ES-1', units: 1 },
});
const extras = { ...emptyExtras(), beneficiaries: hostile([{ name: 'Kin', relationship: 'x', contact: 'y' }]) };
const outside = {
  'member view': viewHtml(view, { editable: true, documents: hostile(documents), documentUrl: () => '/d' }),
  'role words': permissionWords(view.role) + scopeWords(view.role),
  offers: offersHtml(holder), tenders: tendersHtml(holder), requests: requestsHtml(holder) || '',
  quote: awardRequestHtml(holder, { id: 'g' }, quote) || '', beneficiaries: beneficiariesHtml(extras),
};
for (const [name, html] of Object.entries(outside)) {
  const found = html.indexOf(RAW);
  if (found >= 0) failed.push(`${name}: ${html.slice(Math.max(0, found - 90), found + 20)}`);
}

assert.deepEqual(failed, [], 'markup typed as a name or note is shown as text');
// pages that stayed empty would pass without checking anything
for (const page of [
  'tenders', 'apikeys', 'companies', 'exercises', 'offers', 'notices', 'word-templates', 'word-template', 'currency',
  'stakeholders', 'grant', 'plan', 'expense', 'proforma', 'equity-events', 'documents', 'dataroom', 'portal',
]) {
  assert.ok(shown.has(page), `${page} shows the typed text`);
}
console.log(`Hostile text: ${PAGES.length} pages checked; no answer for ${[...unanswered].join(', ') || 'nothing'}`);
process.exit(0);
