// @ts-check
// The sample company with something on every page, built with fixed ids and dates. Test support only.
import { sampleCompany, emptyCompany } from './model.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').Stakeholder} Stakeholder */
/** @typedef {import('./types.js').Pool} Pool */
/** @typedef {import('./types.js').ShareClass} ShareClass */
/** @typedef {import('./types.js').LedgerEntry} LedgerEntry */

/**
 * The sample company plus consents, scenarios, saved reports, documents, packets and so on, so that pages
 * render their lists and detail views rather than empty states.
 * @returns {import('./types.js').CompanyData} company data
 */
export function richCompany() {
  const data = sampleCompany();
  const [ada, , jordan, priya, advisor, seedFund, angels] = data.stakeholders;
  const [common, seed] = data.classes;
  const [plan] = data.pools;
  const created = '2026-01-10T12:00:00.000Z';
  jordan.email = 'jordan@example.test';
  seedFund.email = 'seed@example.test';
  addLedgerEntries(data, { jordan, priya, angels, plan, common });
  data.company.signatories = [
    { name: 'Ada Example', title: 'CEO', email: 'ada@example.test', signs: ['certificates'] },
  ];
  data.company.ein = '00-0000000';
  data.company.protective = { threshold: 50, actions: ['new-class'] };
  data.company.infoSent = {};
  data.company.filings = [{ id: 'fil_1', year: 2025, filedOn: '2026-02-20', amount: 400 }];
  data.company.agent = { name: 'Acme Agent Co', address: '1 Test Street', through: '2027-01-01' };
  data.board = {
    seats: [{ id: 'seat_1', label: 'Seat 1', electedBy: common.id, directorId: ada.id, since: '2024-01-10' }],
  };
  data.tasks = [{ id: 'task_1', title: 'Renew the agent', date: '2027-01-05', done: false }];
  data.consentSetup = {
    board: {
      participants: [ada.id],
      templates: [{ id: 'ctpl_1', title: 'Approve grants', text: 'the grants are approved.' }],
    },
  };
  data.consents = [
    {
      id: 'cons_1',
      body: 'board',
      title: 'Board grants',
      resolutions: ['the grants are approved.'],
      threshold: 'unanimous',
      participants: [ada.id],
      responses: {},
      created,
      circulated: '2026-01-11',
    },
    {
      id: 'cons_2',
      body: 'shareholder',
      title: 'Pool increase',
      resolutions: ['the pool is increased.'],
      threshold: 'majority',
      participants: [],
      responses: {},
      created,
    },
  ];
  data.consents[1].responses[ada.id] = { answer: 'approve', date: '2026-01-12' };
  data.scenarios = [
    {
      id: 'scn_1',
      type: 'waterfall',
      name: 'Modest sale',
      exitValue: 30000000,
      debt: 500000,
      date: '2026-12-01',
      created,
    },
    {
      id: 'scn_2',
      type: 'round',
      name: 'Series A',
      investment: 5000000,
      preMoney: 20000000,
      poolPct: 10,
      includeSafes: true,
      date: '2026-12-01',
      created,
    },
  ];
  data.proFormas = [{ id: 'pf_1', name: 'Convert all', date: '2026-12-01', created, convert: {}, exercise: {} }];
  data.expenseReports = [{
    id: 'exp_1', name: 'Expense 2026', standard: 'asc718', from: '2026-01-01', to: '2026-12-31',
    granularity: 'quarter', attribution: 'straight', forfeiture: 'actual', forfeitureRate: 0, volatility: 60,
    riskFree: 4, dividendYield: 0, created,
  }];
  data.customReports = [
    { id: 'rep_1', base: 'captable-summary', name: 'People', opts: { from: '', to: '', months: 12, columns: [] } },
    {
      id: 'rep_2',
      name: 'Built',
      source: 'stakeholders',
      columns: ['name'],
      filters: [],
      sort: { field: '', dir: 'asc' },
      asOf: '2026-12-01',
    },
  ];
  data.updates = [
    {
      id: 'upd_1',
      subject: 'December',
      date: '2026-12-01',
      highlights: 'Shipped',
      lowlights: '',
      asks: 'Intros',
      metrics: true,
      recipients: [seedFund.id],
      created,
    },
  ];
  data.documents = [{ id: 'doc_1', templateId: 'nda', title: 'NDA', values: { party: priya.id }, created }];
  data.packets = [
    {
      id: 'pkt_1',
      type: 'hire_cofounder',
      holderId: priya.id,
      shares: 1000,
      price: 0.0001,
      months: 48,
      cliff: 12,
      accel: 'none',
      prior: 'None',
      date: '2026-11-01',
      created,
      docs: {},
    },
  ];
  data.fundraise = {
    target: 1000000,
    cap: 10000000,
    discount: 0.2,
    closeBy: '2027-03-01',
    offers: [
      {
        id: 'ofr_1',
        holderId: angels.id,
        amount: 100000,
        cap: '',
        discount: '',
        status: 'draft',
        created: '2026-12-01',
      },
    ],
  };
  data.benchmarks = { source: 'Example survey', p25: 5000000, p50: 10000000, p75: 20000000 };
  data.drafts = [
    {
      id: 'draft_1',
      name: 'New hires',
      kind: 'options',
      status: 'approved',
      created,
      updated: created,
      rows: [
        {
          holderId: jordan.id,
          poolId: plan.id,
          shares: 1000,
          strike: 0.3,
          optionType: 'ISO',
          vestStart: '2026-12-01',
          months: 48,
          cliffMonths: 12,
          every: 1,
        },
      ],
    },
  ];
  data.promised = [
    {
      id: 'prm_1',
      holderId: advisor.id,
      form: 'options',
      poolId: plan.id,
      shares: 5000,
      agreedOn: '2026-11-01',
      waitMonths: 3,
      months: 24,
      cliffMonths: 0,
      every: 1,
      agreement: 'Advisor letter',
      created,
    },
  ];
  data.savedViews = [{ id: 'view_1', page: 'captable', name: 'Short', query: 'cols=shares' }];
  data.decisions = [
    {
      id: 'dec_1',
      at: created,
      actor: 'Ada Example',
      action: 'accepted',
      source: 'draft-set',
      summary: 'Approved hires',
      ledgerIds: [],
      docIds: [],
    },
  ];
  return { ...data, classes: [common, seed] };
}

/**
 * Exercise, departure, note and pool increase, so that the history pages have something to show.
 * @param {CompanyData} data
 * @param {Record<'jordan' | 'priya' | 'angels', Stakeholder> & { plan: Pool, common: ShareClass }} who
 */
function addLedgerEntries(data, { jordan, priya, angels, plan, common }) {
  /** @type {(holder: Stakeholder) => string} */
  const grantOf = (holder) =>
    data.ledger.find((entry) => entry.type === 'grant' && entry.holderId === holder.id)?.id || '';
  /** @type {(Record<string, unknown> & { type: string })[]} */
  const extra = [
    { type: 'exercise', date: '2025-06-01', grantId: grantOf(jordan), shares: 1000 },
    { type: 'terminate', date: '2026-02-01', grantId: grantOf(priya), reason: 'voluntary' },
    {
      type: 'safe',
      kind: 'note',
      date: '2025-07-01',
      holderId: angels.id,
      amount: 100000,
      cap: 12000000,
      discount: 0.2,
      rate: 0.05,
      maturity: '2027-07-01',
      label: 'NOTE-1',
    },
    { type: 'pool', date: '2026-03-01', poolId: plan.id, shares: 100000 },
    {
      type: 'issue',
      date: '2026-04-01',
      holderId: jordan.id,
      classId: common.id,
      shares: 10000,
      price: 0.3,
      vesting: { months: 48, cliff: 12 },
    },
  ];
  extra.forEach((entry, index) =>
    data.ledger.push(
      /** @type {LedgerEntry} */ ({ id: 'tx_extra' + index, recorded: '2026-04-01T00:00:00.000Z', ...entry }),
    ),
  );
}

/** A new company with nothing recorded yet, for the empty states. */
export function bareCompany() {
  return emptyCompany('Acme Test Inc.');
}
