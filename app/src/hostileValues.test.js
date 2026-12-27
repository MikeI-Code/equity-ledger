// @ts-check
// node src/hostileValues.test.js : an imported file or a server answer can hold text where an id, a date, a kind or a
// number belongs. Every field is given markup in turn and every page and document must show it as text.
//
// A "field" is a path such as .ledger{grant}.date, and each changed one carries its own number, which the failure
// names. Stored records are changed one field at a time on the pages; elsewhere one field of each collection at a time.
import assert from 'node:assert/strict';
import { bootApp } from './testDom.js';
import { richCompany } from './testFixture.js';
import { deriveState } from './model.js';
import { appFeatures } from './features.js';

// what is printed does not depend on the time zone, so once is enough
if (process.env.TZ && process.env.TZ !== 'UTC') process.exit(0);

/** @param {string | number} n */
const mark = (n) => `"'><img src=x data-p="${n}">`;
const RAW = /<img src=x data-p="?([\w.-]*)/g;

/**
 * @typedef {{ name: string, group: string }} Field
 */

/**
 * The path of one step into a value. Ledger entries are told apart by their kind.
 * @param {string} path
 * @param {string} key
 * @param {any} value
 * @param {boolean} inList
 */
function step(path, key, value, inList) {
  if (!inList) return `${path}.${key}`;
  return path.endsWith('.ledger') ? `${path}{${value?.type}}` : `${path}[]`;
}

/**
 * Every text and number field of a value.
 * @param {unknown} root
 * @returns {Field[]}
 */
function fieldsOf(root) {
  const found = new Map();
  const walk = (/** @type {any} */ value, /** @type {string} */ path) => {
    if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) walk(inner, step(path, key, inner, Array.isArray(value)));
    } else if (typeof value === 'string' || typeof value === 'number') {
      // the collection the field is in, such as .classes[] or .ledger{grant}
      found.set(path, { name: path, group: /^\.[^.[{]*(\{\w*\}|\[\])?/.exec(path)?.[0] ?? '' });
    }
  };
  walk(root, '');
  return [...found.values()];
}

/**
 * Splits the fields so that no two of one collection are changed together.
 * @param {Field[]} fields
 * @returns {string[][]}
 */
function rounds(fields) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const { name, group } of fields) groups.set(group, [...groups.get(group) || [], name]);
  const lists = [...groups.values()];
  const most = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: most }, (_, i) => lists.flatMap((list) => list[i] ?? []));
}

/** @type {string[]} the field each number stands for */
const numbered = [];

/**
 * A copy with markup in the chosen fields. A changed id is changed wherever it is used, object keys included.
 * @param {any} root
 * @param {string[]} chosen
 * @returns {{ data: any, renamed: Map<unknown, string> }}
 */
function poison(root, chosen) {
  const numbers = new Map(chosen.map((name) => [name, numbered.push(name) - 1]));
  /** @type {Map<unknown, string>} */
  const renamed = new Map();
  /** @type {(value: any, path: string) => any} */
  const change = (value, path) => {
    if (Array.isArray(value)) return value.map((inner) => change(inner, step(path, '', inner, true)));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, change(v, step(path, k, v, false))]));
    }
    const n = numbers.get(path);
    if (n === undefined || (typeof value !== 'string' && typeof value !== 'number')) return value;
    const next = String(value) + mark(n);
    if (/[a-z]Id$|\.id$/.test(path)) renamed.set(value, next);
    return next;
  };
  return { data: rename(change(root, ''), renamed), renamed };
}

/**
 * @param {any} value
 * @param {Map<unknown, string>} renamed
 * @returns {any}
 */
function rename(value, renamed) {
  if (Array.isArray(value)) return value.map((inner) => rename(inner, renamed));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [renamed.get(k) ?? k, rename(v, renamed)]));
  }
  return renamed.get(value) ?? value;
}

/** @type {Map<string, string>} field or place to the first piece of page that showed its markup as markup */
const failed = new Map();
/**
 * @param {string} where
 * @param {string} html
 */
function check(where, html) {
  for (const found of html.matchAll(RAW)) {
    const name = numbered[Number(found[1])] ?? where;
    if (!failed.has(name)) failed.set(name, `${where}: ${html.slice(Math.max(0, found.index - 90), found.index)}`);
  }
}

// ---------- the company ----------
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
/** Documents made from a record, by the kind of button that opens them. */
const documentsOf = (/** @type {any} */ data) => [
  ...data.ledger.flatMap((/** @type {any} */ e) => ['cert', 'grant', 'safe']
    .filter((kind) => e.type === (kind === 'cert' ? 'issue' : kind)).map((kind) => [kind, e.id])),
  ...(data.drafts || []).map((/** @type {any} */ d) => ['consent', d.id]),
  ...(data.consents || []).map((/** @type {any} */ c) => ['wconsent', c.id]),
  ...(data.documents || []).map((/** @type {any} */ d) => ['saved', d.id]),
  ...(data.updates || []).map((/** @type {any} */ u) => ['update', u.id]),
  ['incumbency', ''], ['minutes', '2026'],
];

const featurePages = (/** @type {any} */ data) => appFeatures(/** @type {any} */ ({ data }))
  .flatMap((feature) => Object.keys(feature.pages || {}));
// asked before the app starts: several features keep the context they were last made with
const registered = featurePages(base);
const app = await bootApp(base);

const ids = (/** @type {any[] | undefined} */ records) => (records || []).map((record) => record.id);
const FIXED = [
  ...registered,
  'captable', 'ledger', 'manage', 'manage?tab=83b', 'manage?tab=givenup', 'safes', 'raise', 'fundraise', 'rounds',
  'updates', 'rights', 'dataroom', 'board', 'documents', 'packages', 'valuation', 'compliance', 'deadlines',
  'decisions', 'portal', 'entity', 'settings', 'setup/holders', 'setup/review', 'voting', 'stakeholders', 'employees',
  'slips', 'certificates', 'grants', 'dashboard', 'waterfall', 'sale', 'round', 'safemodel', 'issue', 'waiting',
  'equity-events?tab=convert', 'equity-events?tab=reprice', 'reports?tab=custom', 'report-builder?custom=rep_2',
  'report/captable-summary?custom=rep_1',
];
const pagesFor = (/** @type {any} */ c) => [...new Set([
  ...FIXED,
  ...ids(c.ledger).flatMap((id) => [`ledger?sel=${id}`]),
  ...ids(c.stakeholders).slice(0, 3).flatMap((id) => [`stakeholders?sel=${id}`, `departure?holder=${id}`,
    `stakeholder/${id}`]),
  ...ids(c.ledger.filter((/** @type {any} */ e) => `${e.type}`.startsWith('grant'))).map((id) => `grant/${id}`),
  ...Object.entries({
    plan: c.pools, consent: c.consents, scenario: c.scenarios, proforma: c.proFormas, expense: c.expenseReports,
    'word-template': c.wordTemplates, draft: c.drafts, cofounder: c.packets,
  }).flatMap(([page, records]) => ids(records).map((id) => `${page}/${id}`)),
])];

const settle = async (turns = 3) => {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};
// changed records make some pages give up, and the app logs that
console.error = () => {};
/** @type {Set<string>} */
const drawn = new Set();
/** @param {string} page */
function draw(page) {
  try {
    const html = app.show('#/' + page);
    drawn.add(page.split(/[/?]/)[0]);
    check(page, html);
  } catch { /* a page that cannot be drawn shows nothing */ }
}

// ---------- stored records ----------
let documents = 0;
// a document that cannot be made from a changed record fails inside the app's own click handler
const cannot = () => {};
process.on('unhandledRejection', cannot);
// pages: one field at a time. Changed together, one field can empty the page that prints another.
for (const chosen of [[], ...fieldsOf(base).map((field) => [field.name])]) {
  const { data } = poison(base, chosen);
  app.load(data);
  pagesFor(data).forEach(draw);
}
// documents: each is made from a few fields, so one of each collection at a time is enough and much quicker
for (const chosen of [[], ...rounds(fieldsOf(base))]) {
  const { data } = poison(base, chosen);
  app.load(data);
  for (const [kind, id] of documentsOf(data)) {
    try {
      app.record.blobs.length = 0;
      await app.click({ act: 'doc', kind, id });
      for (const blob of app.record.blobs) {
        documents += 1;
        check(`${kind} document`, await blob.text());
      }
    } catch { /* a document that cannot be made shows nothing */ }
  }
}
process.off('unhandledRejection', cannot);

// ---------- what the sample company has none of ----------
// one entry of every other kind, so that each has its line in the ledger
const issued = base.ledger.find((/** @type {any} */ e) => e.type === 'issue');
const safe = base.ledger.find((/** @type {any} */ e) => e.type === 'safe');
const onGrant = { grantId: firstGrant.id };
const onCert = { certId: issued.id };
const more = Object.entries({
  split: { numerator: 2, denominator: 1, classId: 'all' },
  transfer: { ...onCert, toHolderId: bo.id, shares: 1 },
  cancel_cert: onCert,
  repurchase: { ...onCert, shares: 1, price: 1 },
  reprice: { ...onGrant, strike: 1, priorStrike: 2 },
  convert_class: { ...onCert, toClassId: common, shares: 1 },
  anti_dilution: { classId: common, priceBefore: 2, priceAfter: 1 },
  cash_out: { ...onGrant, units: 1, amount: 1, pricePerUnit: 1 },
  performance: { ...onGrant, pct: 50 },
  offer: { ...onGrant, status: 'offered' },
  approval: { ...onGrant, ref: 'Minute 4', approvedOn: day },
  settle: { ...onGrant, shares: 1 },
  forfeit: { ...onGrant, shares: 1, reason: 'Declined' },
  change_of_control: { note: 'Sold', acquirerAssumes: false },
  safe_convert: { safeId: safe.id, shares: 1 },
  safe_amend: { safeId: safe.id, cap: 1000, discount: 0.1, fromSafeId: safe.id },
  vesting_amend: { ...onCert, restricted: { vestStart: day, months: 12, cliffMonths: 3, every: 1 } },
}).map(([type, fields], i) => ({ id: `tx_more${i}`, type, date: day, ...fields }));
for (const field of [{ name: '' }, ...fieldsOf({ ledger: more })]) {
  const { data } = poison({ ...base, ledger: [...base.ledger, ...more] }, [field.name]);
  app.load(data);
  draw('ledger');
  data.ledger.slice(base.ledger.length).forEach((/** @type {any} */ e) => draw(`ledger?sel=${e.id}`));
}
const valuation = await import(new URL('./valuation.js', import.meta.url).href);
const state = deriveState(base);
const inputs = valuation.defaultInputs(base, state, day);
const run = valuation.makeRun(inputs, valuation.runValuation(base, state, inputs),
  { id: 'run_1', createdAt: at, by: 'ada@example.test', label: 'First' });
for (const field of [{ name: '' }, ...fieldsOf({ valuationRuns: [run] })]) {
  const { data } = poison({ ...base, valuationRuns: [run] }, [field.name]);
  app.load(data);
  draw('valuation');
  try {
    // the saved run opened on screen, then its report
    await app.click({ act: 'val-open', id: data.valuationRuns[0].id });
    check('opened valuation', app.app.innerHTML);
    app.record.blobs.length = 0;
    await app.click({ act: 'doc', kind: 'val', id: data.valuationRuns[0].id });
    for (const blob of app.record.blobs) check('valuation report', await blob.text());
  } catch { /* a report that cannot be made shows nothing */ }
}

// ---------- the address ----------
app.load(base);
const typed = mark('address').replaceAll(' ', '%20');
const KEYS = ['holder', 'sel', 'tab', 'body', 'search', 'q', 'from', 'to', 'edit', 'category', 'tx', 'doc', 'custom',
  'type', 'compare', 'run', 'company', 'source', 'action', 'ordering', 'relationship', 'view', 'cols', 'page',
  'page_size', 'manage'];
for (const page of new Set(pagesFor(base).map((p) => p.split(/[/?]/)[0]))) {
  draw(`${page}/${typed}`);
  draw(`${page}?${KEYS.map((key) => `${key}=${encodeURIComponent(mark('address'))}`).join('&')}`);
  for (const key of KEYS) draw(`${page}?${key}=${encodeURIComponent(mark('address'))}`);
}

// ---------- what the member with a custom role and the holder see ----------
const views = await Promise.all(['./accessViewHtml.js', './offerPortalView.js', './tenderPortal.js',
  './exercisePortalView.js', './holderExtrasView.js', './portalView.js'].map((file) => import(file)));
const [access, offers, tenders, exercise, extras, portal] = views;
const person = { id: 'p1', name: 'Person', email: 'p@example.test', title: 'Title', department: 'Team' };
const files = [{ id: 'd', title: 'Terms', filename: 'terms.pdf', name: 'terms.pdf', size: 1 }];
const request = {
  id: 'rq_1', kind: 'exercise', method: 'cash', status: 'awaiting_payment', shares: 10, cost: 10, strike: 1,
  reference: 'REF', holderId: 'h', holderName: 'Holder', grantLabel: 'ES-1', note: 'Note', createdAt: 0,
  signed: { name: 'Signer', at, terms: {} }, paid: { paidOn: day }, payment: { paidOn: day, reference: 'Paid' },
};
const outside = {
  member: {
    role: {
      id: 'role_1', name: 'Role', departments: ['Team'], costCenters: ['Centre'],
      permissions: { people: ['view', 'change'], awards: ['view'], documents: ['view'], exercises: ['view'] },
    },
    people: [person], awards: [{ holderName: 'Holder', awardType: 'ISO', label: 'ES-1', date: day, shares: 1 }],
    plans: [{ id: 'p', name: 'Plan', reserved: 1 }], asOf: day, team: [person],
    drafts: [{ id: 'd1', name: 'Draft', rows: [{ holderName: 'Holder', shares: 1 }] }],
    exercises: [{ holderName: 'Holder', date: day, shares: 1 }],
    exercisable: [{ id: 'g', holderName: 'Holder', awardType: 'ISO', date: day, exercisable: 1 }],
    captable: { totals: {}, rows: [{ holderName: 'Holder', shares: 1 }] }, files,
  },
  holder: {
    companyName: 'Acme', canUpload: true,
    offers: [{
      grantId: 'g', termsHash: 'h', acceptBy: day, terms: {
        grantNumber: 'ES-1', company: 'Acme', holder: 'Holder', plan: 'Plan', awardType: 'ISO', documents: files,
        shares: 1, price: 1, grantDate: day, vestStart: day, months: 48, cliffMonths: 12,
        schedule: [{ date: day, shares: 1 }], conditions: [{ name: 'Result', size: '1' }],
      },
    }],
    tenders: [{
      id: 't', name: 'Offer', state: 'open', buyer: 'Buyer', className: 'Common', price: 1, maxShares: 1, limit: 1,
      opensOn: day, closesOn: day, documents: files, elected: 1,
    }],
    exercise: { payment: { instructions: 'Pay here' }, awards: { g: { units: 1, earlyUnits: 0 } } },
    requests: [request],
    announcements: [{ title: 'News', body: 'Body', publishedAt: 0 }],
    statements: [{
      asOf: day, shares: 1, classes: [{ name: 'Common', shares: 1 }], options: {},
      grants: [{ label: 'ES-1', type: 'ISO', granted: 1, vested: 1, strike: 1 }],
    }],
    rooms: [{
      id: 'r', name: 'Room', folders: ['Corporate'],
      files: [{ id: 'f', folder: 'Corporate', filename: 'deck.pdf', size: 1, addedAt: 0 }],
    }],
    uploads: [{ id: 'u', filename: 'a.pdf', size: 1, note: 'Note', status: 'declined', createdAt: 0 }],
  },
  quote: { grantId: 'g', terms: { kind: 'exercise', company: 'Acme', holder: 'Holder', grantNumber: 'ES-1' } },
  kin: [{ name: 'Kin', relationship: 'x', contact: 'y', percent: 100 }],
  table: {
    asOf: day, fullyDiluted: 1, columns: ['Common'], classes: [{ name: 'Common', shares: 1, pctFD: 1 }],
    holders: [{ name: 'Holder', shares: [1], awards: 1, fullyDiluted: 1, pctFD: 1 }],
  },
};
/** @type {Record<string, (v: typeof outside) => string>} */
const VIEWS = {
  'member view': (v) => access.viewHtml(v.member, { editable: true, documents: files, documentUrl: () => '/d' }),
  'role words': (v) => access.permissionWords(v.member.role) + access.scopeWords(v.member.role),
  offers: (v) => offers.offersHtml(v.holder),
  tenders: (v) => tenders.tendersHtml(v.holder),
  requests: (v) => exercise.requestsHtml(v.holder),
  quote: (v) => exercise.awardRequestHtml(v.holder, { id: v.quote.grantId }, v.quote),
  beneficiaries: (v) => extras.beneficiariesHtml({ ...extras.emptyExtras(), beneficiaries: v.kin }),
  'holder cap table': (v) => extras.holderExtrasHtml({ capTable: v.table }, extras.emptyExtras()),
  announcements: (v) => portal.noticesHtml(v.holder),
  rooms: (v) => portal.roomsHtml(v.holder),
  uploads: (v) => portal.uploadsHtml(v.holder),
};
const shownOutside = new Set();
for (const chosen of [[], ...rounds(fieldsOf(outside))]) {
  const { data } = poison(outside, chosen);
  for (const [name, view] of Object.entries(VIEWS)) {
    try {
      const html = view(data) || '';
      if (html) shownOutside.add(name);
      check(name, html);
    } catch { /* a view that cannot be drawn shows nothing */ }
  }
}

// ---------- the server, as an owner sees it ----------
const member = { userId: 'u1', name: 'Member', email: 'member@example.test', role: 'custom', roleId: 'role_1' };
const answers = {
  config: { server: true },
  me: { user: { id: 'u0', name: 'Owner', email: 'ada@example.test' }, twoStep: { enabled: true, backupLeft: 3 } },
  companies: { companies: [{ id: 'co_1', name: 'Acme', role: 'owner' }] },
  data: { role: 'owner', version: 1, data: base },
  members: { members: [member], invites: [{ id: 'i1', email: 'new@example.test', role: 'viewer' }] },
  roles: { roles: [outside.member.role] },
  versions: { versions: [{ version: 1, updatedAt: at, updatedBy: 'u1' }] },
  keys: {
    keys: [{
      id: 'k1', name: 'Key', hint: 'eqk', permissions: { people: ['view'] }, departments: ['Team'], costCenters: [],
      status: 'active', email: 'member@example.test',
    }],
  },
  tokens: { role: 'owner', tokens: [{ id: 't1', name: 'Laptop', hint: 'h', status: 'active', scope: 'read' }] },
  imports: { imports: [{ id: 'im1', createdAt: at, by: 'Assistant', via: 'MCP', counts: {}, kind: 'ledger' }] },
  signed: {
    imports: [{
      id: 'sg1', title: 'Signed', signerCount: 1, status: 'filed', sourceOrigin: '', completedAt: at, importedAt: at,
      importedBy: 'ada', verification: { status: 'verified' },
    }],
  },
  documents: {
    documents: [{
      id: 'up1', filename: 'scan.pdf', title: 'Scan', typeLabel: 'Letter', uploadedAt: at, uploadedBy: 'ada',
      applied: [{ label: 'Applied' }], mime: 'application/pdf',
    }],
  },
  sessions: { sessions: [{ id: 's1', ua: 'Firefox/1', ip: '127.0.0.1', createdAt: at, lastSeenAt: at }] },
  requests: { requests: [{ ...request, tracked: true }, { ...request, id: 'rq_2', status: 'pending' }] },
  status: { holders: [{ holderId: bo.id, name: 'Holder', email: 'h@example.test', guest: true, inviteLive: true }] },
  uploads: { uploads: [{ id: 'u1', filename: 'a.pdf', size: 1, by: 'Sender', status: 'pending' }] },
  rooms: {
    rooms: [{
      id: 'r1', name: 'Room', folders: ['Corporate'],
      files: [{ id: 'f1', folder: 'Corporate', filename: 'deck.pdf', size: 1, addedBy: 'ada', at }],
      members: [{ id: 'm1', name: 'Investor', email: 'i@example.test', opened: 0 }],
      events: [{ name: 'Investor', email: 'i@example.test', filename: 'deck.pdf', at }],
    }],
  },
  offers: {
    signing: true,
    answers: [{ grantId: 'x', holderName: 'Holder', grantLabel: 'ES-1', response: 'accept', answeredOn: day }],
  },
  holderSettings: { levels: {}, beneficiaries: 1 },
  run: { company: 'Acme', report: 'saved:rep_2', name: 'Weekly', period: day },
  tender: { elections: [{ holderId: bo.id, shares: 10 }] },
  notices: {
    emailOn: true, kinds: [], stakeholders: 1, members: [{ userId: 'u1', name: 'Member', role: 'admin' }],
    settings: { on: {}, since: {}, offerDays: [7], windowDays: [7], statement: { frequency: 'off', monthday: 1 } },
    announcements: [{ id: 'an_1', title: 'News', body: 'Body', status: 'draft', count: 0, audience: { type: 'all' } }],
    schedules: [{ id: 'sch_1', name: 'Weekly', frequency: 'weekly', weekday: 1, recipients: ['u1'] }],
    runs: [{ period: day, name: 'Weekly', status: 'failed', error: 'Error', results: [] }],
  },
};
/** @type {[RegExp, keyof typeof answers][]} */
const ROUTES = [
  [/\/config$/, 'config'], [/\/me$/, 'me'], [/\/companies$/, 'companies'], [/\/companies\/co_1\/data$/, 'data'],
  [/\/members$/, 'members'], [/\/roles$/, 'roles'], [/\/versions$/, 'versions'], [/\/api-keys$/, 'keys'],
  [/\/mcp-tokens$/, 'tokens'], [/\/imports$/, 'imports'], [/\/signed-imports$/, 'signed'],
  [/\/documents$/, 'documents'], [/\/sessions$/, 'sessions'], [/\/portal\/requests$/, 'requests'],
  [/\/admin\/status$/, 'status'], [/\/admin\/uploads$/, 'uploads'], [/\/admin\/rooms$/, 'rooms'],
  [/\/admin\/offers$/, 'offers'], [/\/admin\/holder-settings$/, 'holderSettings'], [/\/notices\/runs\//, 'run'],
  [/\/admin\/tenders\/to_1$/, 'tender'], [/\/notices(\?.*)?$/, 'notices'],
];
/** @type {any} */
let served = answers;
globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url) => {
  const route = ROUTES.find(([pattern]) => pattern.test(url));
  const body = route ? served[route[1]] : {};
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
});
const store = await import(new URL('./store.js', import.meta.url).href);
await store.initStore();
assert.equal(store.currentRole(), 'owner', 'the company is open on the stand-in server');

const SERVER_PAGES = [
  ...pagesFor(base), 'companies', 'security', 'notices?tab=announcements', 'notices?tab=reports',
  'report-run?company=co_1&run=sch_1.2026-06-01',
];
// the company's own records were checked above; here, what else the server says
const { data: stored, ...others } = answers;
const serverFields = fieldsOf(others).filter((field) => !field.name.startsWith('.config'));
for (const chosen of rounds(serverFields)) {
  const { data, renamed } = poison(others, chosen);
  served = { ...data, data: rename(stored, renamed) };
  try {
    await store.initStore();
  } catch {
    continue;
  }
  for (const before of SERVER_PAGES) {
    let page = before;
    for (const [from, to] of renamed) page = page.replace(String(from), to);
    draw(page);
    // the first visit asks the server, the second shows what it said
    await settle();
    draw(page);
  }
}

assert.deepEqual(Object.fromEntries(failed), {}, 'markup in an id, a date, a kind or a number is shown as text');
// pages, documents and views that never appeared would pass without checking anything
for (const page of ['captable', 'ledger', 'grant', 'stakeholder', 'consent', 'scenario', 'draft', 'documents',
  'security', 'companies', 'dataroom', 'offers', 'exercises', 'notices', 'report-run', 'word-template']) {
  assert.ok(drawn.has(page), `${page} was drawn`);
}
assert.ok(documents > 50, `documents were made (${documents})`);
assert.deepEqual(Object.keys(VIEWS).filter((name) => !shownOutside.has(name)), [], 'every view was drawn');
console.log(`Hostile values: ${numbered.length} fields checked, ${documents} documents`);
process.exit(0);
