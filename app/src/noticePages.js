// @ts-check
// Emails and updates: which emails a company sends, announcements and scheduled reports, and the page a scheduled
// report email links to. It all lives on the server, so it needs server accounts.
import { findReport } from './reportRef.js';
import { noticesHtml } from './noticeViews.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {Record<string, any>} Row */

const base = () => /** @type {any} */ (globalThis).EQUITY_ACCOUNT_API || '/api/account';
const companyId = () => String(/** @type {any} */ (globalThis).EQUITY_COMPANY_ID || '');

/**
 * @param {string} company
 * @param {string} path after /notices
 * @param {{ method?: string, body?: unknown }} [request]
 * @returns {Promise<any>}
 */
async function call(company, path, { method = 'GET', body } = {}) {
  const res = await fetch(`${base()}/companies/${encodeURIComponent(company)}/notices${path}`, {
    method, credentials: 'same-origin',
    ...(method === 'GET' ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out?.error?.message || `Request failed (${res.status})`);
  return out;
}

/** What was loaded for the company that is open. */
function emptyState() {
  return {
    company: '',
    /** @type {Row | null} */
    overview: null,
    error: '',
    /** @type {Row | null} */
    preview: null,
    /** @type {Row | null} */
    edit: null,
    /** @type {Row | null} */
    who: null,
    /** @type {Map<string, Row>} scheduled report runs by company and id */
    runs: new Map(),
  };
}
/** @typedef {ReturnType<typeof emptyState>} State */

/** Loads the page's figures for the company that is open and redraws. */
async function load(/** @type {PageContext} */ ctx, /** @type {State} */ state) {
  const company = companyId();
  state.company = company;
  try {
    const overview = await call(company, '');
    if (state.company !== company) return;
    Object.assign(state, { overview, error: '' });
  } catch (e) {
    state.error = /** @type {Error} */ (e).message;
  }
  ctx.render();
}

/** @param {PageContext} ctx @param {State} state */
function noticesView(ctx, state) {
  const head = '<div class="head"><h1>Emails and updates</h1></div>';
  if (!companyId()) {
    return `${head}<p class="muted">This needs server accounts: emails and announcements are sent by the server.</p>`;
  }
  if (state.company !== companyId()) {
    Object.assign(state, emptyState());
    void load(ctx, state);
  }
  if (state.error) return `${head}<p class="notice" role="alert">${ctx.esc(state.error)}</p>`;
  if (!state.overview) return `${head}<p class="muted">Loading…</p>`;
  const tab = ctx.query().get('tab') || 'emails';
  const { overview, preview, edit, who } = state;
  return head + noticesHtml(ctx, { overview, tab, preview, edit, who });
}

/** Loads the run a report email points to. */
async function loadRun(/** @type {PageContext} */ ctx, /** @type {State} */ state, /** @type {string} */ key) {
  const [company, run] = key.split(' ');
  state.runs.set(key, {});
  try {
    state.runs.set(key, await call(company, `/runs/${encodeURIComponent(run)}`));
  } catch (e) {
    state.runs.set(key, { error: /** @type {Error} */ (e).message });
  }
  ctx.render();
}

/** The report of a run worked out from the open company, or why it cannot be shown. */
function runResult(/** @type {PageContext} */ ctx, /** @type {State} */ state) {
  const company = ctx.query().get('company') || '';
  const key = `${company} ${ctx.query().get('run') || ''}`;
  const info = state.runs.get(key);
  if (!info) {
    void loadRun(ctx, state, key);
    return { waiting: 'Loading…' };
  }
  if (info.error) return { waiting: info.error };
  if (!info.report) return { waiting: 'Loading…' };
  if (company !== companyId()) {
    return { waiting: `This report is for ${info.company}. Choose that company at the top, then it shows here.` };
  }
  const report = findReport(ctx.data, info.report);
  if (!report) return { waiting: 'This saved report no longer exists.' };
  return { info, result: report.run(info.period) };
}

/** @param {PageContext} ctx @param {State} state */
function runView(ctx, state) {
  const { info, result, waiting } = runResult(ctx, state);
  if (!result) return `<div class="head"><h1>Scheduled report</h1></div><p class="muted">${ctx.esc(waiting)}</p>`;
  const cell = (/** @type {unknown} */ v) => (typeof v === 'number' ? ctx.num(v) : ctx.esc(v ?? ''));
  const rows = result.rows.slice(0, 500).map((r) => (
    `<tr>${result.columns.map(([k]) => `<td>${cell(r[k])}</td>`).join('')}</tr>`)).join('');
  return (
    `<div class="head"><h1>${ctx.esc(info.name)}</h1></div><p class="muted">${ctx.esc(info.company)} · as of ` +
    `${ctx.esc(info.period)}. Worked out from the records as they are now.</p>` +
    '<div class="row"><button class="btn primary" data-act="notice-csv">Download (CSV)</button></div>' +
    `<section class="card scroll"><table><thead><tr>${result.columns.map(([, l]) => `<th>${ctx.esc(l)}</th>`)
      .join('')}</tr></thead><tbody>${rows}</tbody></table>` +
    `${result.rows.length > 500 ? '<p class="muted">First 500 rows shown. The download has all of them.</p>' : ''}` +
    '</section>');
}

/** Text that a spreadsheet would read as a formula is written as text. */
const safeCell = (/** @type {unknown} */ v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v ?? '');

/** @param {PageContext} ctx @param {State} state */
function onDownload(ctx, state) {
  const { info, result } = runResult(ctx, state);
  if (!info || !result) return;
  const name = info.name.replace(/[^\w-]+/g, '-').toLowerCase();
  ctx.downloadRows(`${name}-${info.period}.csv`, result.columns.map(([, l]) => l),
    result.rows.map((r) => result.columns.map(([k]) => safeCell(r[k]))));
}

/**
 * Calls the server, then reloads the page's figures. A refusal is shown where it was asked.
 * @param {PageContext} ctx
 * @param {State} state
 * @param {() => Promise<unknown>} task
 * @param {{ done?: string, refused?: (message: string) => void }} [show]
 */
async function change(ctx, state, task, { done = '', refused } = {}) {
  try {
    await task();
    if (done) ctx.toast(done);
    await load(ctx, state);
  } catch (e) {
    const { message } = /** @type {Error} */ (e);
    if (refused) refused(message);
    else ctx.alert(message);
  }
}

/** @param {PageContext} ctx @param {State} state @param {Submission} submission */
function saveSettings(ctx, state, { form, error }) {
  const values = new FormData(form);
  const chosen = new Set(values.getAll('on').map(String));
  const body = {
    on: Object.fromEntries((state.overview?.kinds || []).map((/** @type {Row} */ k) => [k.id, chosen.has(k.id)])),
    offerDays: String(values.get('offerDays') || ''),
    windowDays: String(values.get('windowDays') || ''),
    statement: { frequency: values.get('frequency'), monthday: Number(values.get('monthday')) },
  };
  void change(ctx, state, () => call(state.company, '/settings', { method: 'PUT', body }),
    { done: 'Email settings saved.', refused: error });
  return false;
}

/** @param {PageContext} ctx @param {State} state @param {Submission} submission */
function saveAnnouncement(ctx, state, { form, fields, error }) {
  const values = new FormData(form);
  const type = fields.audience;
  const names = type === 'people' ? 'people' : 'relationship';
  const audience = { type, values: values.getAll(names).map(String) };
  const body = { id: fields.id || undefined, title: fields.title, body: fields.body, audience };
  void change(ctx, state, async () => {
    await call(state.company, '/announcements', { method: 'POST', body });
    state.edit = null;
  }, { done: 'Draft saved.', refused: error });
  return false;
}

/** @param {PageContext} ctx @param {State} state @param {Submission} submission */
function savePublish(ctx, state, { form, fields, error }) {
  const id = form.dataset.id || '';
  const email = !!fields.email;
  void (async () => {
    const question = `Publish to the holder portal${email ? ' and email the people it is for' : ''}? ` +
      'A published announcement cannot be changed.';
    if (!await ctx.sure(question)) return;
    await change(ctx, state, () => call(state.company, `/announcements/${id}/publish`,
      { method: 'POST', body: { email } }), { done: 'Published.', refused: error });
  })();
  return false;
}

/** @param {PageContext} ctx @param {State} state @param {Submission} submission */
function saveSchedule(ctx, state, { form, fields, error }) {
  const recipients = new FormData(form).getAll('recipients').map(String);
  const body = {
    report: fields.report, frequency: fields.frequency, weekday: Number(fields.weekday),
    monthday: Number(fields.monthday), recipients,
  };
  void change(ctx, state, () => call(state.company, '/schedules', { method: 'POST', body }),
    { done: 'Report scheduled.', refused: error });
  return false;
}

/** @param {PageContext} ctx @param {State} state */
function actions(ctx, state) {
  const id = (/** @type {HTMLElement} */ b) => b.dataset.id || '';
  const show = async (/** @type {() => Promise<void>} */ task) => {
    try {
      await task();
      ctx.render();
    } catch (e) {
      ctx.alert(/** @type {Error} */ (e).message);
    }
  };
  return {
    'notice-preview': (/** @type {HTMLElement} */ b) => show(async () => {
      const kind = b.dataset.kind || '';
      state.preview = { kind, ...await call(state.company, `/preview?kind=${encodeURIComponent(kind)}`) };
    }),
    'notice-test': (/** @type {HTMLElement} */ b) => show(async () => {
      const out = await call(state.company, '/test', { method: 'POST', body: { kind: b.dataset.kind } });
      ctx.toast(`Test sent to ${out.to}.`);
    }),
    'notice-who': (/** @type {HTMLElement} */ b) => show(async () => {
      const out = await call(state.company, `/announcements/${id(b)}/recipients`);
      state.who = { id: id(b), rows: out.recipients };
    }),
    'notice-edit': (/** @type {HTMLElement} */ b) => show(async () => {
      state.edit = state.overview?.announcements.find((/** @type {Row} */ a) => a.id === id(b)) || null;
    }),
    'notice-delete': (/** @type {HTMLElement} */ b) => change(ctx, state,
      () => call(state.company, `/announcements/${id(b)}`, { method: 'DELETE' }), { done: 'Draft deleted.' }),
    'notice-withdraw': async (/** @type {HTMLElement} */ b) => {
      if (!await ctx.sure('Take this announcement off the holder portal? Emails already sent stay sent.')) return;
      await change(ctx, state, () => call(state.company, `/announcements/${id(b)}/withdraw`, { method: 'POST' }),
        { done: 'Withdrawn.' });
    },
    'notice-unschedule': (/** @type {HTMLElement} */ b) => change(ctx, state,
      () => call(state.company, `/schedules/${id(b)}`, { method: 'DELETE' }), { done: 'Schedule stopped.' }),
    'notice-csv': () => onDownload(ctx, state),
  };
}

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function noticeFeature(ctx) {
  const state = emptyState();
  return {
    reset: () => {
      Object.assign(state, emptyState());
    },
    pages: {
      notices: () => noticesView(ctx, state),
      'report-run': () => runView(ctx, state),
    },
    parents: { 'report-run': 'reports' },
    nav: [{ group: 'Documents', page: 'notices', label: 'Emails and updates', after: 'portal' }],
    actions: actions(ctx, state),
    forms: {
      'notice-settings': (submission) => saveSettings(ctx, state, submission),
      'notice-announce': (submission) => saveAnnouncement(ctx, state, submission),
      'notice-publish': (submission) => savePublish(ctx, state, submission),
      'notice-schedule': (submission) => saveSchedule(ctx, state, submission),
    },
  };
}
