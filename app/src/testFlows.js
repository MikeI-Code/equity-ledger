// @ts-check
// One pass through the click actions, forms and changes of the pages, freezing what each one leaves behind.
// Test support only.

/** @typedef {import('./testDom.js').BootedApp} App */
/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {[name: string, page: string, act: (app: App) => unknown]} Step */

/** @returns {Step[]} */
function reportSteps() {
  /** @type {(app: App, dataset: Record<string, string>) => Promise<void>} */
  const bld = (app, dataset) => app.click(dataset);
  return [
    ['report search', 'reports', (app) => app.submit({ form: 'rp-search' }, { search: 'own' })],
    [
      'report options',
      'report/captable-summary',
      (app) =>
        app.change({
          form: { dataset: { form: 'rp-opts', id: 'captable-summary' }, fields: { asOf: '2026-01-01', months: '6' } },
        }),
    ],
    [
      'report column',
      'report/captable-summary',
      (app) => app.change({ dataset: { rpcol: 'shares', id: 'captable-summary' } }),
    ],
    [
      'report save',
      'report/captable-summary',
      (app) => app.submit({ form: 'rp-save', id: 'captable-summary' }, { name: 'Mine' }),
    ],
    ['report remove', 'reports?tab=custom', (app) => app.click({ act: 'rp-del', id: 'rep_1' })],
    ['builder column up', 'report-builder', (app) => bld(app, { bld: 'col-up', key: 'relationship' })],
    ['builder add filter', 'report-builder', (app) => bld(app, { bld: 'f-add' })],
    [
      'builder pick column',
      'report-builder',
      (app) => app.change({ dataset: { bld: 'col', key: 'email' }, checked: true }),
    ],
    ['builder drop filter', 'report-builder', (app) => bld(app, { bld: 'f-del', i: '0' })],
    ['builder csv', 'report-builder', (app) => bld(app, { bld: 'csv' })],
    ['builder save', 'report-builder', (app) => app.submit({ form: 'bld-save' }, { name: 'Flow report' })],
    ['report download', 'report/captable-summary', (app) => app.click({ act: 'rp-gen', id: 'captable-summary' })],
    [
      'report download saved',
      'reports',
      (app) => app.click({ act: 'rp-gen', id: 'captable-summary', custom: 'rep_1' }),
    ],
    ['report print', 'report/captable-summary', (app) => app.click({ act: 'rp-print', id: 'captable-summary' })],
    ['builder download saved', 'reports?tab=custom', (app) => app.click({ act: 'bld-csv-saved', id: 'rep_2' })],
    ['report saved opened', 'report/captable-summary?custom=rep_1', () => {}],
  ];
}

/** @returns {Step[]} */
function scenarioSteps() {
  const round = { preMoney: '9000000', investment: '1000000', targetPoolPct: '12', includeSafes: 'on' };
  return [
    [
      'scenario new',
      'scenarios',
      (app) =>
        app.submit(
          { form: 'scn-new', type: 'waterfall' },
          { name: 'New sale', exitValue: '1000000', debt: '0', date: '2026-12-01' },
        ),
    ],
    ['scenario compare', 'scenarios', (app) => app.submit({ form: 'scn-compare' }, { ids: ['scn_1', 'scn_2'] })],
    [
      'scenario edit',
      'scenario/scn_1',
      (app) =>
        app.change({
          form: { dataset: { form: 'scn-edit', id: 'scn_1' }, fields: { name: 'Edited', exitValue: '7', debt: '1' } },
        }),
    ],
    ['scenario delete', 'scenarios', (app) => app.click({ act: 'scn-del', id: 'scn_2' })],
    ['round inputs', 'round', (app) => app.change({ form: { dataset: { form: 'roundinput' }, fields: round } })],
    ['exit input', 'waterfall', (app) => app.change({ form: { dataset: { form: 'exitinput' } }, value: '12345678' })],
    ['exit shown', 'waterfall', () => {}],
    ['exit slider', 'waterfall', (app) => app.input({ name: 'exitRange', value: '77000000' })],
    [
      'safe add',
      'safemodel',
      (app) => app.submit({ form: 'sm-add' }, { name: 'Try', amount: '50000', cap: '8000000' }),
    ],
    [
      'safe terms',
      'safemodel',
      (app) =>
        app.change({
          form: { dataset: { form: 'sm-terms' }, fields: { investment: '100', preMoney: '200', targetPoolPct: '5' } },
        }),
    ],
    ['safe tab', 'safemodel', (app) => app.click({ act: 'sm-tab', tab: 'custom' })],
    ['safe custom', 'safemodel', (app) => app.click({ act: 'sm-custom' })],
    ['safe remove', 'safemodel', (app) => app.click({ act: 'sm-del', i: '0' })],
    ['safe holder', 'safemodel', (app) => app.change({ dataset: { smHolder: '' }, value: '' })],
    ['safe existing', 'safemodel', (app) => app.change({ dataset: { smExisting: '' }, checked: false })],
    ['apply round', 'round', (app) => app.click({ act: 'applyround' })],
  ];
}

/** @type {(company: CompanyData) => Step[]} */
function consentSteps(company) {
  const [ada] = company.stakeholders;
  return [
    [
      // somebody other than the director the fixture starts with, so that nothing saved would show
      'consent directors',
      'consents',
      (app) => app.submit({ form: 'cs-dirs', body: 'board' }, { ids: [company.stakeholders[1].id] }),
    ],
    [
      'consent template add',
      'consents',
      (app) => app.submit({ form: 'cs-tpladd', body: 'board' }, { title: 'T', text: 'it is approved.' }),
    ],
    [
      'consent template use',
      'consents',
      (app) => app.change({ dataset: { csTpl: '', body: 'board' }, value: 'ctpl_1' }),
    ],
    ['consent set use', 'consents', (app) => app.change({ dataset: { csSet: '' }, value: 'draft_1' })],
    ['consent template remove', 'consents', (app) => app.click({ act: 'cs-tpldel', body: 'board', id: 'ctpl_1' })],
    [
      'consent new',
      'consents',
      (app) =>
        app.submit(
          { form: 'cs-new', body: 'board' },
          { title: 'N', resolutions: 'RESOLVED, one.\n\ntwo.', threshold: 'unanimous' },
        ),
    ],
    [
      'consent respond',
      'consent/cons_1',
      (app) =>
        app.submit(
          { form: 'cs-resp', id: 'cons_1', holder: ada.id },
          { date: '2026-12-01' },
          { submitter: { value: 'approve' } },
        ),
    ],
    ['consent circulate', 'consent/cons_2', (app) => app.click({ act: 'cs-circ', id: 'cons_2' })],
    ['consent withdraw', 'consent/cons_2', (app) => app.click({ act: 'cs-withdraw', id: 'cons_2' })],
    ['consent delete', 'consent/cons_2', (app) => app.click({ act: 'cs-del', id: 'cons_2' })],
    ['consent print', 'consent/cons_2', (app) => app.click({ act: 'cs-print', id: 'cons_2' })],
    ['board sync', 'board', (app) => app.click({ act: 'board-sync' })],
    ['class vote', 'voting', (app) => app.click({ act: 'cls-vote', id: company.classes[0].id })],
  ];
}

/** @type {(company: CompanyData) => Step[]} */
function statementSteps(company) {
  const holder = company.stakeholders[2];
  return [
    ['statement person', 'slips', (app) => app.change({ dataset: { slipHolder: '' }, value: holder.id })],
    ['statement open', 'slips', (app) => app.click({ act: 'slip-open', id: holder.id })],
    ['statement open all', 'slips', (app) => app.click({ act: 'slip-all' })],
    [
      'statement exits',
      'slips',
      (app) =>
        app.change({
          form: { dataset: { form: 'slip-exits' }, fields: { e0: '1000000', e1: '2000000', e2: '-3' } },
        }),
    ],
    ['statement shown', 'slips?holder=' + holder.id, () => {}],
  ];
}

/** @type {(company: CompanyData) => Step[]} */
function complianceSteps(company) {
  return [
    ['task add', 'deadlines', (app) => app.submit({ form: 'task-add' }, { title: 'File it', date: '2027-02-01' })],
    ['form 3921 csv', 'compliance', (app) => app.click({ act: 'f3921-csv' })],
    ['task done', 'deadlines', (app) => app.click({ act: 'task-done', id: 'task_1' })],
    ['task delete', 'deadlines', (app) => app.click({ act: 'task-del', id: 'task_1' })],
    [
      'compliance inputs',
      'compliance',
      (app) =>
        app.change({
          form: { dataset: { form: 'comp-input' } },
          name: 'volatility',
          value: '45',
        }),
    ],
    [
      'compliance c corp',
      'compliance',
      (app) =>
        app.change({
          form: { dataset: { form: 'comp-input' } },
          name: 'cCorp',
          checked: false,
        }),
    ],
    [
      'value add',
      'compliance',
      (app) =>
        app.submit(
          { form: 'fmv-add' },
          {
            type: 'independent',
            value: '0.5',
            date: '2026-12-01',
            appraiser: 'Acme Test Inc.',
            reportDate: '2026-12-01',
          },
        ),
    ],
    ['value add bad', 'compliance', (app) => app.submit({ form: 'fmv-add' }, { value: '', date: '' })],
    ['value delete', 'compliance', (app) => app.click({ act: 'fmv-del', id: company.fmvs?.[0].id || '' })],
  ];
}

/** @type {(company: CompanyData) => Step[]} */
function documentSteps(company) {
  const [ada] = company.stakeholders;
  return [
    ['template save', 'template/nda', (app) => app.submit({ form: 'tpl', id: 'nda' }, { party: ada.id })],
    ['minutes', 'documents', (app) => app.submit({ form: 'doc-minutes' }, { year: '2025' })],
    ['document delete', 'documents', (app) => app.click({ act: 'doc-del', id: 'doc_1' })],
    ['minutes shown', 'documents', () => {}],
  ];
}

/**
 * Runs every step against a fresh copy of the company and freezes the data, address, page and files it leaves.
 * @param {object} run
 * @param {App} run.app the booted app
 * @param {CompanyData} run.company the starting data
 * @param {(key: string, text: string) => void} run.freeze records one result
 * @param {() => void} run.restartRandom restarts the random sequence
 * @returns {Promise<void>}
 */
export async function runFlows({ app, company, freeze, restartRandom }) {
  const steps = [
    ...reportSteps(),
    ...scenarioSteps(),
    ...consentSteps(company),
    ...statementSteps(company),
    ...complianceSteps(company),
    ...documentSteps(company),
  ];
  for (const [name, page, act] of steps) {
    restartRandom();
    app.load(company);
    app.show('#/' + page);
    app.record.blobs.length = 0;
    app.record.downloads.length = 0;
    await act(app);
    const files = await Promise.all(app.record.blobs.map((blob) => blob.text()));
    const result = [
      JSON.stringify(app.data()),
      location.hash,
      app.app.innerHTML,
      app.formError(),
      ...app.record.downloads,
      ...files,
    ];
    freeze('flow ' + name, result.join('\n\n'));
  }
}
