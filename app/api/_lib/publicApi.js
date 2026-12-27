// @ts-check
// The read API: handleApi(Request, env) -> Response, under /api/v1 (see API.md). A key in the Authorization header
// is the only credential: no cookie is read and no cross-origin header is sent. What a key is given comes from the
// same builder as a custom role's view (accessView.js), so a field that is not listed there does not leave.
// The one write is POST /drafts, which stages a pending import exactly as the assistant tool does (mcp/tools.js).
import { readText } from './requestBody.js';
import { createAccountStore } from './accounts/store.js';
import { loadKeys, decryptJson } from './accounts/datakey.js';
import { authenticateKey } from './accounts/apiKeys.js';
import { AccountError } from './accounts/service.js';
import { buildAccessView, companyCopy } from './accounts/accessView.js';
import { TOOLS, ToolError, validateArgs } from './mcp/tools.js';
import { limited } from './portal.js';
import { trimSlashes } from './cookies.js';
import { grants, isScoped } from '../../src/accessModel.js';
import { effectiveLedger } from '../../src/corrections.js';
import { CASH_OUT_PAID, EVENT, REPORTS, runReport } from '../../src/reports.js';
import { isDay } from '../../src/ledgerRules.js';

/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} Call
 * @property {any} store
 * @property {any} keys
 * @property {Row} key the API key record
 * @property {Row} user its creator
 * @property {string} role the creator's role now
 * @property {URLSearchParams} query
 * @property {Request} req
 * @property {number} now
 */

/** Areas a key must read before it may see the ledger itself or run a report over the whole company. */
export const WHOLE_RECORD = ['captable', 'people', 'awards', 'exercises', 'fundraising'];
const MAX_BODY = 2 * 1024 * 1024;
const HEADERS = {
  'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
};

const send = (/** @type {number} */ status, /** @type {unknown} */ body, headers = {}) => (
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...headers } })
);
const fail = (/** @type {number} */ status, /** @type {string} */ code, /** @type {string} */ message,
  headers = {}) => (
  send(status, { error: { code, message } }, headers)
);
const invalid = (/** @type {string} */ message) => new AccountError(400, 'invalid_request', message);
/** What of each report is a fair market value: the columns named, or '*' when the report is nothing else. */
const VALUE_COLUMNS = /** @type {Record<string, string[] | '*'>} */ ({
  fmv: '*', exercises: ['fmv', 'spread', 'valueNote'],
});
const denied = () => new AccountError(403, 'forbidden', 'This key does not include that.');

function day(/** @type {Call} */ c, /** @type {string} */ name, fallback = '') {
  const value = c.query.get(name) || fallback;
  if (value && !isDay(value)) throw invalid(`"${name}" must be a date written YYYY-MM-DD.`);
  return value;
}
const today = (/** @type {Call} */ c) => new Date(c.now).toISOString().slice(0, 10);

async function companyData(/** @type {Call} */ c) {
  const record = await c.store.getData(c.key.companyId);
  const data = record && decryptJson(c.keys, c.key.companyId, record);
  if (!data) throw new AccountError(404, 'not_found', 'This company has no records yet.');
  return companyCopy(data);
}

const need = (/** @type {Call} */ c, /** @type {string} */ area) => {
  if (!grants(c.key.access, area, 'view')) throw denied();
};
const seesValues = (/** @type {Call} */ c) => grants(c.key.access, 'valuation', 'view');
/**
 * Entries without any fair market value: a net exercise carries the one it was done at, and what a cash-out paid
 * follows from one.
 */
const withoutValues = (/** @type {Row[]} */ entries) => entries.map((entry) => {
  const paid = entry.type === 'cash_out' ? ['pricePerUnit', 'amount'] : [];
  return JSON.parse(JSON.stringify(entry, (key, value) => (
    key === 'fmv' || paid.includes(key) ? undefined : value)));
});
const needWholeRecord = (/** @type {Call} */ c) => {
  if (isScoped(c.key.access)) throw denied();
  for (const area of WHOLE_RECORD) need(c, area);
};

/** One section of the filtered view, as of a day. */
async function section(/** @type {Call} */ c, /** @type {string} */ area, /** @type {string} */ name) {
  need(c, area);
  const asOf = day(c, 'asOf', today(c));
  const company = await c.store.getCompany(c.key.companyId);
  const context = { today: asOf, companyName: company?.name || '' };
  const view = buildAccessView(await companyData(c), c.key.access, context);
  return { asOf, [name]: view[name] ?? null };
}

async function company(/** @type {Call} */ c) {
  const out = await section(c, 'settings', 'profile');
  const record = await c.store.getCompany(c.key.companyId);
  return { name: record?.name || '', ...out };
}

async function transactions(/** @type {Call} */ c) {
  needWholeRecord(c);
  const from = day(c, 'from');
  const to = day(c, 'to');
  const limit = Number(c.query.get('limit') || 200);
  const offset = Number(c.query.get('offset') || 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw invalid('"limit" must be from 1 to 1000.');
  if (!Number.isInteger(offset) || offset < 0) throw invalid('"offset" must be zero or more.');
  const all = /** @type {Row[]} */ (effectiveLedger(await companyData(c)))
    .filter((e) => (!from || e.date >= from) && (!to || e.date <= to))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const page = all.slice(offset, offset + limit);
  return { total: all.length, offset, transactions: seesValues(c) ? page : withoutValues(page) };
}

function reportList(/** @type {Call} */ c) {
  need(c, 'reports');
  needWholeRecord(c);
  const offered = REPORTS.filter((r) => seesValues(c) || VALUE_COLUMNS[r.id] !== '*');
  return { reports: offered.map((r) => ({ id: r.id, name: r.name, category: r.category, period: !!r.period })) };
}

async function report(/** @type {Call} */ c, /** @type {string} */ id) {
  need(c, 'reports');
  needWholeRecord(c);
  const found = REPORTS.find((r) => r.id === id);
  if (!found) throw new AccountError(404, 'not_found', 'No such report.');
  const values = seesValues(c) ? [] : VALUE_COLUMNS[found.id] || [];
  if (values === '*') throw denied();
  const options = { asOf: day(c, 'asOf', today(c)), from: day(c, 'from'), to: day(c, 'to') };
  const out = runReport(await companyData(c), found, options);
  const columns = out.columns.filter((/** @type {string[]} */ [key]) => !values.includes(key));
  const isPayout = (/** @type {Row} */ row) => row.kind === CASH_OUT_PAID || row.event === EVENT.cash_out;
  const rows = out.rows.map((/** @type {Row} */ row) => (
    Object.fromEntries(Object.entries(row).filter(([key]) => !values.includes(key)
      && !(key === 'amount' && !seesValues(c) && isPayout(row))))
  ));
  return { id, name: found.name, asOf: options.asOf, columns, rows };
}

async function draft(/** @type {Call} */ c) {
  if (!c.key.drafts) throw denied();
  if (!(c.req.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
    throw new AccountError(415, 'unsupported_media_type', 'Send JSON.');
  }
  const text = await readText(c.req, MAX_BODY);
  let args;
  try {
    args = JSON.parse(text);
  } catch {
    throw invalid('The body is not valid JSON.');
  }
  const tool = /** @type {Row} */ (TOOLS.find((t) => t.name === 'stage_entries'));
  const problems = validateArgs(tool.inputSchema, args);
  if (problems.length) throw invalid(problems.slice(0, 20).join(' '));
  const who = {
    user: c.user, role: c.role, canDraft: true, token: { id: c.key.id, name: c.key.name, scope: 'draft' },
  };
  const ctx = { store: c.store, keys: c.keys, companyId: c.key.companyId, who, now: c.now };
  return (await tool.run(ctx, args)).data;
}

const GETS = /** @type {Record<string, (c: Call) => unknown>} */ ({
  '/company': company,
  '/people': (/** @type {Call} */ c) => section(c, 'people', 'people'),
  '/captable': (/** @type {Call} */ c) => section(c, 'captable', 'captable'),
  '/awards': (/** @type {Call} */ c) => section(c, 'awards', 'awards'),
  '/transactions': transactions,
  '/reports': reportList,
});

async function route(/** @type {Call} */ c, /** @type {string} */ path) {
  if (c.req.method === 'POST' && path === '/drafts') return draft(c);
  if (c.req.method !== 'GET') {
    throw new AccountError(405, 'method_not_allowed', 'This API reads; only /drafts takes POST.');
  }
  if (Object.hasOwn(GETS, path)) return GETS[path](c);
  const one = path.match(/^\/reports\/([a-z0-9-]{1,60})$/);
  if (one) return report(c, one[1]);
  throw new AccountError(404, 'not_found', 'No such route.');
}

const auditCall = (/** @type {Row} */ store, /** @type {Row} */ key, /** @type {string} */ action,
  /** @type {object} */ detail, /** @type {number} */ now) => store.addAudit({
  companyId: key.companyId, userId: key.userId, action, detail: { keyId: key.id, ...detail }, at: now,
});

/** Run the route for a signed-in key and record the call, refused or not. */
async function answer(/** @type {Call} */ c, /** @type {string} */ path) {
  const detail = { method: c.req.method, path: path.slice(0, 80) };
  try {
    const body = await route(c, path);
    await auditCall(c.store, c.key, 'api.call', { ...detail, status: 200 }, c.now);
    return send(200, body);
  } catch (e) {
    const known = e instanceof AccountError ? e : null;
    if (!known && !(e instanceof ToolError)) throw e;
    const status = known?.status || 422;
    await auditCall(c.store, c.key, 'api.call', { ...detail, status }, c.now);
    return fail(status, known?.code || 'rejected', /** @type {Error} */ (e).message);
  }
}

/**
 * @param {Request} req
 * @param {Record<string, string | undefined>} [env]
 * @param {{ store?: object, now?: number }} [deps]
 * @returns {Promise<Response>}
 */
export async function handleApi(req, env = process.env, { store: given, now = Date.now() } = {}) {
  try {
    const url = new URL(req.url);
    const path = trimSlashes(url.pathname.replace(/^\/api\/v1/, '')) || '/';
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
    const keys = loadKeys(env);
    const store = /** @type {any} */ (given || await createAccountStore(env));
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '')?.[1] || '';
    const authn = await authenticateKey(store, bearer, now);
    if (!authn.ok) {
      if (limited('api-fail:' + ip, 20, 600000, now)) return fail(429, 'rate_limited', 'Too many attempts.');
      if (authn.key) await auditCall(store, authn.key, 'api.auth_failed', { reason: authn.reason }, now);
      return fail(401, 'unauthorized', 'A valid API key is required.', { 'www-authenticate': 'Bearer' });
    }
    if (limited('api:' + authn.key.id, 120, 60000, now)) {
      return fail(429, 'rate_limited', 'Too many requests. Slow down.', { 'retry-after': '60' });
    }
    const { key, user, role } = authn;
    return await answer({ store, keys, key, user, role, query: url.searchParams, req, now }, path);
  } catch (e) {
    const status = /** @type {any} */ (e).status;
    if (status === 503) return fail(503, 'not_configured', /** @type {Error} */ (e).message);
    console.error('[api]', e);
    return fail(500, 'internal_error', 'Something went wrong.');
  }
}
