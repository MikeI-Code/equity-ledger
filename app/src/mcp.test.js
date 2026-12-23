// node src/mcp.test.js : no network, no database. The MCP server (POST /api/mcp) and the token / pending-import routes
// it relies on, over a MemoryAccountStore: handshake and version negotiation, tools/list schemas, token auth failures,
// role caps, every read tool against the app's own capTable, the OCF export -> preview round trip, staging leaving the
// ledger untouched, accept (apply) and discard, strict stage_entries validation, audit entries and JSON-RPC error codes.
import { randomBytes } from 'node:crypto';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { handleMcp, SUPPORTED_VERSIONS } from '../api/_lib/mcp.js';
import { loadKeys, decryptBytes } from '../api/_lib/accounts/datakey.js';
import { sampleCompany, deriveState, capTable } from './model.js';
import { toOCF } from './ocf.js';
import { resolvePending, companyFromDraft, applyDraftToData } from './pendingImport.js';
import { _resetLimiter } from '../api/_lib/portal.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };

const ORIGIN = 'https://equity.example.test';
const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
const keys = loadKeys(env);
const store = new MemoryAccountStore();
const DAY = 24 * 3600 * 1000;
let NOW = Date.parse('2026-06-15T12:00:00Z');
const ASOF = '2026-06-01';

// ---------- account side: tiny cookie client ----------
function client() {
  const c = { cookie: '' };
  c.call = async (method, path, body, now = NOW) => {
    const h = {}; if (method !== 'GET') { h['content-type'] = 'application/json'; h.origin = ORIGIN; } if (c.cookie) h.cookie = 'account_session=' + c.cookie;
    const res = await handleAccount(new Request('https://equity.example.test/api/account' + path, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }), env, { store, now });
    const sc = res.headers.get('set-cookie'); const v = sc?.match(/^account_session=([^;]*)/)?.[1]; if (v !== undefined) c.cookie = v;
    let out = {}; try { out = await res.json(); } catch { /* none */ }
    return { status: res.status, body: out };
  };
  return c;
}
const A = client(), V = client(), B = client(), M = client();
for (const [c, n] of [[A, 'alice'], [V, 'vera'], [B, 'bob'], [M, 'mallory']]) await c.call('POST', '/signup', { name: n, email: n + '@x.test', password: n + '-password-1' });

const data = sampleCompany();
let r = await A.call('POST', '/companies', { name: 'Acme, Inc.', data });
const CO = r.body.company.id;
const uidOf = async (e) => (await store.getUserByEmail(e)).id;
await store.putMembership({ userId: await uidOf('vera@x.test'), companyId: CO, role: 'viewer', createdAt: NOW });
await store.putMembership({ userId: await uidOf('bob@x.test'), companyId: CO, role: 'admin', createdAt: NOW });
const other = (await B.call('POST', '/companies', { name: 'Bobco', data: sampleCompany() })).body.company.id;

// ---------- tokens ----------
const mk = async (client, co, scope, extra = {}) => client.call('POST', `/companies/${co}/mcp-tokens`, { name: scope + ' token', scope, ...extra });
r = await mk(A, CO, 'draft');
const TOK = r.body.token;
assert(r.status === 200 && /^elmcp_[A-Za-z0-9_-]{43}$/.test(TOK) && r.body.record.scope === 'draft' && !('key' in r.body.record), 'owner creates a draft token; it is shown once with a prefix');
const raw = JSON.stringify(store.d.mcpTokens);
assert(!raw.includes(TOK) && Object.keys(store.d.mcpTokens).length === 1, 'only the SHA-256 of the token is stored');
const TREAD = (await mk(A, CO, 'read')).body.token;
r = await mk(V, CO, 'draft');
assert(r.status === 403 && r.body.error.code === 'forbidden', 'a viewer cannot create a draft token (cannot exceed the member role)');
const VREAD = (await mk(V, CO, 'read')).body.token;
assert((await mk(A, 'co_doesnotexist', 'read')).status === 404 && (await mk(B, CO, 'draft')).status === 200, 'unknown company 404; an admin may create a draft token');
assert((await mk(A, CO, 'weird')).status === 400 && (await mk(A, CO, 'read', { expiresInDays: 0 })).status === 400 && (await A.call('POST', `/companies/${CO}/mcp-tokens`, { name: ' ', scope: 'read' })).status === 400, 'bad scope, expiry or name refused');
r = await A.call('GET', `/companies/${CO}/mcp-tokens`);
assert(r.body.tokens.length === 4 && r.body.tokens.every(t => t.status === 'active' && t.hint.startsWith('elmcp_') && !t.token), 'owner lists every token of the company, without secrets');
assert((await V.call('GET', `/companies/${CO}/mcp-tokens`)).body.tokens.length === 1, 'a viewer sees only their own tokens');

// ---------- MCP client ----------
const post = async (body, { token = TOK, headers = {}, origin, now = NOW, raw: isRaw = false } = {}) => {
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers };
  if (token) h.authorization = 'Bearer ' + token; if (origin) h.origin = origin;
  const res = await handleMcp(new Request('https://equity.example.test/api/mcp', { method: 'POST', headers: h, body: isRaw ? body : JSON.stringify(body) }), env, { store, now });
  let out = null; const t = await res.text(); try { out = t ? JSON.parse(t) : null; } catch { /* none */ }
  return { status: res.status, body: out, headers: res.headers };
};
let rid = 0;
const rpc = (method, params, opts) => post({ jsonrpc: '2.0', id: ++rid, method, ...(params !== undefined ? { params } : {}) }, opts);
const INIT = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test-client', version: '1.0' } };
const call = async (name, args = {}, opts) => { const x = await rpc('tools/call', { name, arguments: args }, opts); return { ...x, res: x.body?.result, sc: x.body?.result?.structuredContent, err: x.body?.result?.isError, text: x.body?.result?.content?.[0]?.text }; };
const dataNow = async () => { const rec = await store.getData(CO); return { rec, ver: rec.version }; };

// ================= handshake and version negotiation =================
r = await rpc('initialize', INIT);
assert(r.status === 200 && r.body.result.protocolVersion === '2025-11-25' && JSON.stringify(r.body.result.capabilities) === '{"tools":{}}' && r.body.result.serverInfo.name === 'equity-ledger' && r.body.id === rid, 'initialize: echoes a supported version, capabilities {tools:{}}, serverInfo');
for (const v of ['2025-06-18', '2025-03-26']) assert((await rpc('initialize', { ...INIT, protocolVersion: v })).body.result.protocolVersion === v, `initialize negotiates ${v}`);
assert((await rpc('initialize', { ...INIT, protocolVersion: '1999-01-01' })).body.result.protocolVersion === '2025-11-25', 'an unknown requested version is answered with the newest supported legacy one');
assert((await rpc('initialize', { ...INIT, protocolVersion: '2026-07-28' })).body.result.protocolVersion === '2025-11-25', 'initialize never answers with the stateless-era version');
r = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
assert(r.status === 202 && r.body === null, 'notifications/initialized: 202 with no body');
assert((await rpc('ping')).body.result && JSON.stringify((await rpc('ping')).body.result) === '{}', 'ping returns {}');
r = await rpc('initialize', {});
assert(r.body.error.code === -32602, 'initialize without protocolVersion/clientInfo: -32602');
r = await rpc('tools/list', undefined, { headers: { 'mcp-protocol-version': '1999-01-01' } });
assert(r.status === 400 && r.body.error.code === -32022 && r.body.error.data.supported.includes('2025-11-25') && r.body.error.data.requested === '1999-01-01', 'unsupported MCP-Protocol-Version header: 400 with -32022 and the supported list');
assert((await rpc('tools/list', undefined, { headers: { 'mcp-protocol-version': '2025-06-18' } })).body.result.tools.length > 0, 'a supported MCP-Protocol-Version header is accepted');
// stateless revision
const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
const MH = { 'mcp-protocol-version': '2026-07-28' };
r = await rpc('server/discover', { _meta: META }, { headers: { ...MH, 'mcp-method': 'server/discover' } });
assert(r.status === 200 && r.body.result.resultType === 'complete' && r.body.result.supportedVersions.join() === SUPPORTED_VERSIONS.join() && r.body.result._meta['io.modelcontextprotocol/serverInfo'].name === 'equity-ledger', 'server/discover (2026-07-28)');
r = await rpc('tools/list', { _meta: META }, { headers: { ...MH, 'mcp-method': 'tools/list' } });
assert(r.status === 200 && r.body.result.resultType === 'complete' && r.body.result.tools.length === 12, 'tools/list with per-request _meta and headers');
r = await rpc('tools/list', { _meta: META }, { headers: { ...MH, 'mcp-method': 'tools/call' } });
assert(r.status === 400 && r.body.error.code === -32020, 'Mcp-Method that differs from the body: 400 / -32020');
r = await rpc('tools/list', { _meta: META }, { headers: { 'mcp-method': 'tools/list' } });
assert(r.status === 400 && r.body.error.code === -32020, 'missing MCP-Protocol-Version on a stateless request: 400 / -32020');
r = await rpc('tools/call', { name: 'get_company', arguments: {}, _meta: META }, { headers: { ...MH, 'mcp-method': 'tools/call', 'mcp-name': 'get_company' } });
assert(r.status === 200 && r.body.result.structuredContent.companyId === CO, 'tools/call on the stateless revision');
r = await rpc('tools/call', { name: 'get_company', arguments: {}, _meta: META }, { headers: { ...MH, 'mcp-method': 'tools/call', 'mcp-name': 'other' } });
assert(r.status === 400 && r.body.error.code === -32020, 'Mcp-Name that differs from params.name: -32020');
r = await rpc('tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } }, { headers: { 'mcp-protocol-version': '2030-01-01', 'mcp-method': 'tools/list' } });
assert(r.status === 400 && r.body.error.code === -32022, 'unknown stateless version: -32022');
// batches: only the revision that has them
r = await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
assert(r.status === 200 && Array.isArray(r.body) && r.body.length === 2 && r.body[0].id === 1 && r.body[1].id === 2, 'batch accepted for 2025-03-26 (no version header): notification gets no entry');
assert((await post([{ jsonrpc: '2.0', method: 'notifications/initialized' }])).status === 202, 'a batch of only notifications: 202');
r = await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }], { headers: { 'mcp-protocol-version': '2025-06-18' } });
assert(r.status === 400 && r.body.error.code === -32600, 'batch refused for 2025-06-18 and later');
assert((await post([])).status === 400, 'empty batch refused');

// ================= tools/list =================
r = await rpc('tools/list');
const tools = r.body.result.tools;
const NAMES = ['get_company', 'get_cap_table', 'list_stakeholders', 'list_securities', 'get_ledger', 'list_documents', 'export_ocf', 'preview_import_ocf', 'stage_import_ocf', 'stage_entries', 'preview_formation_record', 'stage_formation_record'];
assert(tools.map(t => t.name).join() === NAMES.join(), 'tools/list: the twelve tools, in a stable order');
assert(tools.every(t => /^[A-Za-z0-9_.-]{1,128}$/.test(t.name) && t.description.length > 40 && t.inputSchema.type === 'object' && t.annotations && typeof t.annotations.readOnlyHint === 'boolean'), 'every tool has a valid name, description, object inputSchema and annotations');
const T = Object.fromEntries(tools.map(t => [t.name, t]));
assert(T.get_cap_table.inputSchema.properties.by.enum.join() === 'holder,class' && T.get_cap_table.inputSchema.properties.asOf.pattern, 'get_cap_table schema: asOf and by');
assert(T.list_securities.inputSchema.properties.type.enum.join() === 'shares,options,rsu,phantom,safe,warrant,all', 'list_securities schema: type enum');
assert(T.get_ledger.inputSchema.properties.limit.maximum === 500, 'get_ledger schema: limit');
assert(T.stage_import_ocf.inputSchema.required.includes('target') && T.stage_import_ocf.inputSchema.properties.target.enum.join() === 'new_company,this_company' && T.stage_import_ocf.inputSchema.properties.files.items.required.join() === 'name,json', 'stage_import_ocf schema: files and target');
const ent = T.stage_entries.inputSchema.properties.entries.items.oneOf;
assert(T.stage_entries.inputSchema.required.join() === 'entries' && ent.length === 21 && ent.every(s => s.additionalProperties === false && s.required.includes('id') && s.required.includes('date')) && ent.some(s => s.properties.type.const === 'transfer' && s.required.includes('certId')), 'stage_entries schema documents every entry type strictly');
assert(['stage_import_ocf', 'stage_entries'].every(n => /never change the cap table/i.test(T[n].description) && T[n].annotations.readOnlyHint === false && T[n].annotations.destructiveHint === false) && /changes nothing/i.test(T.preview_import_ocf.description), 'draft tool descriptions say plainly that nothing changes until a person approves');
assert(T.export_ocf.annotations.readOnlyHint && T.get_ledger.annotations.readOnlyHint, 'read tools are annotated read-only');
assert((await rpc('tools/list', undefined, { token: TREAD })).body.result.tools.map(t => t.name).join() === NAMES.filter(n => !n.startsWith('stage_')).join(), 'a read-only token is not offered the draft tools');

// ================= auth failures =================
r = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null });
assert(r.status === 401 && /Bearer/.test(r.headers.get('www-authenticate')), 'no token: 401 with WWW-Authenticate');
assert((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'elmcp_' + 'x'.repeat(43) })).status === 401 && (await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'not-a-token' })).status === 401, 'unknown or malformed token: 401');
const RV = (await mk(A, CO, 'read')).body;
await A.call('DELETE', `/companies/${CO}/mcp-tokens/${RV.record.id}`);
assert((await rpc('ping', undefined, { token: RV.token })).status === 401, 'revoked token: 401');
const EXP = (await mk(A, CO, 'read', { expiresInDays: 2 })).body;
assert((await rpc('ping', undefined, { token: EXP.token })).status === 200 && EXP.record.expiresAt === NOW + 2 * DAY, 'a token with an expiry works before it');
assert((await rpc('ping', undefined, { token: EXP.token, now: NOW + 3 * DAY })).status === 401, 'expired token: 401');
const BT = (await mk(B, other, 'read')).body.token;
assert((await rpc('get_company', undefined, { token: BT })).status === 200, 'control: a token for its own company works');
await store.deleteMembership(await uidOf('bob@x.test'), other);
assert((await rpc('ping', undefined, { token: BT })).status === 401, 'a token whose member left the company: 401 (membership is checked on every call)');
r = await call('get_company', { companyId: other });
assert(r.err === true && /not accepted/.test(r.text), 'a token cannot be pointed at another company: companyId is refused');
r = await call('get_company');
assert(r.sc.companyId === CO && r.sc.name === 'Example Robotics, Inc.', 'a token only ever reads its own company');
r = await handleMcp(new Request('https://equity.example.test/api/mcp', { method: 'GET', headers: { authorization: 'Bearer ' + TOK } }), env, { store, now: NOW });
assert(r.status === 405 && r.headers.get('allow') === 'POST', 'GET: 405 (no stream)');
assert((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.test' })).status === 403, 'foreign Origin: 403');
assert((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: ORIGIN })).status === 200 && (await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status === 200, 'listed Origin, or none (non-browser client): accepted');
const listed = (await A.call('GET', `/companies/${CO}/mcp-tokens`)).body.tokens;
assert(listed.find(x => x.name === 'draft token' && x.email === 'alice@x.test').lastUsedAt === NOW, 'last-used time is recorded and listed');

// ================= role caps =================
r = await call('stage_entries', { entries: [] }, { token: TREAD });
assert(r.err === true && /read-only/.test(r.text), 'a read-only token cannot stage');
r = await call('stage_import_ocf', { target: 'new_company', files: [{ name: 'x', json: {} }] }, { token: VREAD });
assert(r.err === true && /read-only/.test(r.text), 'a viewer token cannot stage');
const demote = (await mk(B, CO, 'draft')).body.token;
await store.putMembership({ userId: await uidOf('bob@x.test'), companyId: CO, role: 'viewer', createdAt: NOW });
r = await call('stage_entries', { entries: [] }, { token: demote });
assert(r.err === true && /no longer allows/.test(r.text) && (await rpc('tools/list', undefined, { token: demote })).body.result.tools.length === 9, 'a draft token cannot exceed the member\'s current role: demoted to viewer, drafting stops and the tools disappear');
assert((await call('get_company', {}, { token: demote })).sc.access.canStageDrafts === false, 'and get_company says so');
await store.putMembership({ userId: await uidOf('bob@x.test'), companyId: CO, role: 'admin', createdAt: NOW });
assert((await V.call('GET', `/companies/${CO}/imports`)).status === 403, 'viewers cannot list pending imports in the app');

// ================= read tools vs the app's own calculation =================
const st = deriveState(data, ASOF), ct = capTable(data, st);
r = await call('get_company');
assert(r.sc.counts.stakeholders === data.stakeholders.length && r.sc.counts.ledgerEntries === data.ledger.length && r.sc.counts.shareClasses === 2 && r.sc.dataVersion === 1 && r.sc.access.canStageDrafts === true && r.res.content.length === 2 && r.res.content[0].text.includes('Example Robotics'), 'get_company: counts and access; text summary plus structured content');
r = await call('get_cap_table', { asOf: ASOF });
const byId = Object.fromEntries(r.sc.holders.map(h => [h.holderId, h]));
assert(r.sc.totals.outstandingShares === ct.outstanding && r.sc.totals.fullyDiluted === ct.fullyDiluted && r.sc.totals.optionsAndAwardsOutstanding === ct.optionsOut && r.sc.totals.unusedPlanReserve === ct.poolAvailable, `get_cap_table totals match capTable (${ct.outstanding} outstanding, ${ct.fullyDiluted} fully diluted)`);
assert(ct.rows.length === r.sc.holders.length && ct.rows.every(x => byId[x.holderId].shares === x.shares && byId[x.holderId].fullyDiluted === x.fd && Math.abs(byId[x.holderId].pctFullyDiluted - x.pctFD) < 1e-12 && byId[x.holderId].optionsAndAwards === x.options), 'get_cap_table by holder: every row matches capTable');
assert(r.sc.totals.outstandingSafesAndNotes.count === 1 && r.sc.totals.outstandingSafesAndNotes.amount === 750000 && r.sc.holders.find(h => h.name === 'Alex Rivera').byClass[0].className === 'Common', 'holder names and class names resolved; the outstanding SAFE is totalled');
assert((await call('get_cap_table', { asOf: '2026-06-01', by: 'class' })).sc.classes.every(c => c.issued === (ct.classTotals[c.classId] || 0)) && (await call('get_cap_table', { asOf: '2026-06-01', by: 'class' })).sc.classes.length === 2, 'get_cap_table by class matches classTotals');
assert((await call('get_cap_table', { asOf: '2026-06-01' })).sc.totals.outstandingSafesAndNotes.count === 1 && (await call('get_cap_table', { asOf: '2025-01-01' })).sc.totals.outstandingSafesAndNotes.count === 0, 'get_cap_table honours asOf (the 2025-05 SAFE is outstanding on 2026-06-01, not on 2025-01-01)');
assert((await call('get_cap_table', { asOf: '2026-02-30' })).err === true && (await call('get_cap_table', { by: 'sideways' })).err === true, 'bad asOf or by: tool error with a message');
r = await call('list_stakeholders');
assert(r.sc.stakeholders.length === 7 && r.sc.stakeholders.some(s => s.name === 'Northwind Seed Fund' && s.type === 'entity'), 'list_stakeholders');
r = await call('list_securities', { type: 'all' });
const nShares = st.certs.length, nGrants = st.grants.length, nSafes = st.safes.length;
assert(r.sc.securities.length === nShares + nGrants + nSafes && r.sc.securities.filter(x => x.type === 'shares').length === nShares, 'list_securities all: every certificate, grant and SAFE');
assert((await call('list_securities', { type: 'options' })).sc.securities.length === 3 && (await call('list_securities', { type: 'safe' })).sc.securities[0].amount === 750000 && (await call('list_securities', { type: 'rsu' })).sc.securities.length === 0, 'list_securities by type');
const jordan = data.stakeholders.find(s => s.name === 'Jordan Lee').id;
r = await call('list_securities', { holderId: jordan });
assert(r.sc.securities.length === 1 && r.sc.securities[0].quantity === 400000 && r.sc.securities[0].strike === 0.12, 'list_securities by holder');
r = await call('get_ledger');
assert(r.sc.total === data.ledger.length && r.sc.entries.length === data.ledger.length && r.sc.entries.every((e, i, a) => !i || a[i - 1].date <= e.date), 'get_ledger: all entries in date order');
r = await call('get_ledger', { from: '2024-06-01', to: '2024-12-31', limit: 2 });
assert(r.sc.total === data.ledger.filter(e => e.date >= '2024-06-01' && e.date <= '2024-12-31').length && r.sc.returned === 2 && r.sc.truncated === true, 'get_ledger: date range, limit and truncation flag');
assert((await call('get_ledger', { limit: 501 })).err === true, 'get_ledger: limit above 500 refused');
r = await call('list_documents');
assert(Array.isArray(r.sc.documents) && /metadata only/.test(r.text), 'list_documents (metadata only)');
r = await call('export_ocf');
assert(r.sc.files.length >= 5 && r.sc.files.every(f => f.name.endsWith('.ocf.json') && f.json) && r.sc.files.find(f => f.name === 'Manifest.ocf.json').json.issuer.legal_name === 'Example Robotics, Inc.', 'export_ocf: OCF files');
const exported = r.sc.files;
assert(JSON.stringify(exported.map(f => [f.name, f.json])) === JSON.stringify(Object.entries(toOCF(data, {}))), 'export_ocf matches toOCF');

// ================= round trip =================
r = await call('preview_import_ocf', { files: exported });
assert(!r.err && r.sc.reconciliation.ok === true && r.sc.reconciliation.mismatches === 0 && r.sc.skipped.length === 0 && r.sc.counts.entries === data.ledger.length && r.sc.counts.stakeholders === 7, 'export_ocf -> preview_import_ocf: zero mismatches, nothing skipped');
assert(r.sc.reconciliation.totals.fullyDiluted === capTable(data, deriveState(data, '9999-12-31')).fullyDiluted, 'the previewed fully diluted total equals the source cap table');
const before = await dataNow();
assert(before.ver === 1, 'previewing saved nothing (version still 1)');
assert((await call('preview_import_ocf', { ocf: { Stakeholders: 1 } })).err === true && (await call('preview_import_ocf', { files: [{ name: 'bad.json', json: [] }] })).err === true && (await call('preview_import_ocf', {})).err === true, 'bad OCF input: tool errors with messages');

// ================= staging =================
r = await call('stage_import_ocf', { files: exported, target: 'new_company' });
assert(!r.err && r.sc.status === 'pending' && r.sc.changesAppliedToCapTable === false && /have NOT changed/.test(r.text) && r.sc.counts.entries === data.ledger.length, 'stage_import_ocf: a pending import is created');
const IMP1 = r.sc.importId;
const after = await dataNow();
assert(after.ver === before.ver && after.rec.ciphertext === before.rec.ciphertext, 'staging leaves the company data (and ledger) untouched');
r = await A.call('GET', `/companies/${CO}/imports`);
assert(r.body.imports.length === 1 && r.body.imports[0].id === IMP1 && r.body.imports[0].target === 'new_company' && r.body.imports[0].via === 'draft token' && r.body.imports[0].counts.entries === data.ledger.length, 'the app lists the pending import (who staged it, via which token)');
const rawPending = JSON.stringify(store.d.pending);
assert(!rawPending.includes('Alex Rivera') && !rawPending.includes('Example Robotics') && !rawPending.includes('Northwind'), 'the pending payload is encrypted at rest');
const prec = store.d.pending[IMP1];
let swapped = false; try { decryptBytes(keys, other, prec, 'mcp-import:' + IMP1); } catch { swapped = true; }
assert(swapped && decryptBytes(keys, CO, prec, 'mcp-import:' + IMP1).length > 100, 'its AAD binds it to the company and import id (another company cannot open it)');
r = await M.call("GET", `/companies/${CO}/imports/${IMP1}`);
assert(r.status === 404 || r.status === 403, 'a non-member cannot read a pending import');
r = await A.call('GET', `/companies/${CO}/imports/${IMP1}`);
assert(r.status === 200 && r.body.payload.kind === 'ocf' && r.body.payload.files.length === exported.length, 'an owner reads the staged payload');
// accept as new company: exactly what the app does (resolvePending -> companyFromDraft -> create company -> accept)
const res1 = resolvePending(r.body.payload, null);
const newCo = companyFromDraft(res1.draft, 'Acme (OCF import)', { by: 'alice@x.test', files: res1.names, report: res1.report });
const made = await A.call('POST', '/companies', { name: 'Acme (OCF import)', data: newCo });
assert(made.status === 200 && res1.report.reconciliation.ok, 'accepting as a new company builds it from the staged records');
const madeData = (await A.call('GET', `/companies/${made.body.company.id}/data`)).body.data;
assert(capTable(madeData, deriveState(madeData, '9999-12-31')).fullyDiluted === capTable(data, deriveState(data, '9999-12-31')).fullyDiluted && madeData.ledger.length === data.ledger.length, 'the new company has the same ledger size and fully diluted total as the source');
assert((await M.call("POST", `/companies/${CO}/imports/${IMP1}/accept`, {})).status === 404, 'a non-member cannot accept');
assert((await V.call('POST', `/companies/${CO}/imports/${IMP1}/accept`, {})).status === 403, 'a viewer cannot accept');
assert((await A.call('POST', `/companies/${CO}/imports/${IMP1}/accept`, {})).status === 200 && (await A.call('GET', `/companies/${CO}/imports`)).body.imports.length === 0 && (await A.call('POST', `/companies/${CO}/imports/${IMP1}/accept`, {})).status === 404, 'accept removes the pending import (and cannot be repeated)');
// discard
r = await call('stage_import_ocf', { files: exported, target: 'this_company' });
const IMP2 = r.sc.importId;
assert((await V.call('DELETE', `/companies/${CO}/imports/${IMP2}`)).status === 403, 'a viewer cannot discard');
assert((await A.call('DELETE', `/companies/${CO}/imports/${IMP2}`)).status === 200 && (await A.call('GET', `/companies/${CO}/imports/${IMP2}`)).status === 404 && (await A.call('GET', `/companies/${CO}/imports`)).body.imports.length === 0, 'discarding removes it');
assert((await dataNow()).ver === 1, 'accept/discard of imports did not touch the original company');

// ================= stage_entries =================
const holder = data.stakeholders.find(s => s.name === 'Morgan Diaz').id, common = data.classes[0].id, plan = data.pools[0].id;
const ENTRIES = {
  target: 'this_company',
  stakeholders: [{ id: 'ext-1', name: 'Riley Quinn', relationship: 'employee', email: 'riley@example.test' }],
  entries: [
    { id: 'ext-iss', type: 'issue', date: '2026-02-01', holderId: 'ext-1', classId: common, shares: 1000, price: 0.5, note: 'Bought from the old system' },
    { id: 'ext-grant', type: 'grant', date: '2026-02-01', label: 'ES-X1', holderId: 'ext-1', poolId: plan, optionType: 'NSO', shares: 12000, strike: 0.3, vestStart: '2026-02-01', months: 48, cliffMonths: 12 },
    { id: 'ext-tr', type: 'transfer', date: '2026-03-01', certId: 'ext-iss', toHolderId: holder, shares: 400 },
  ],
  expected: { outstandingShares: ct.outstanding + 1000 },
};
r = await call('stage_entries', ENTRIES);
assert(!r.err && r.sc.status === 'pending' && r.sc.target === 'this_company' && r.sc.counts.entries === 3 && r.sc.counts.stakeholders === 1 && r.sc.reconciliation.ok === true, 'stage_entries: validated, reconciled and staged');
const IMP3 = r.sc.importId;
assert((await dataNow()).ver === 1 && JSON.stringify(store.d.pending[IMP3]).includes('Riley') === false, 'staged entries leave the ledger alone and are encrypted');
// the app: fetch, resolve against the current company, apply, save with If-Match, accept
const got = (await A.call('GET', `/companies/${CO}/data`)).body;
const imp = (await A.call('GET', `/companies/${CO}/imports/${IMP3}`)).body;
const res3 = resolvePending(imp.payload, got.data);
const savedEntries = got.data.ledger.length;
applyDraftToData(got.data, res3.draft, { files: res3.names, report: res3.report }, { by: 'alice@x.test', format: 'assistant' });
// the server's clock is the test's NOW, not the real one the draft was stamped with
for (const e of got.data.ledger.slice(savedEntries)) e.recorded = new Date(NOW).toISOString();
const put = await (async () => { const h = { 'content-type': 'application/json', origin: ORIGIN, 'if-match': `"${got.version}"`, cookie: 'account_session=' + A.cookie }; const x = await handleAccount(new Request(`https://equity.example.test/api/account/companies/${CO}/data`, { method: 'PUT', headers: h, body: JSON.stringify({ data: got.data }) }), env, { store, now: NOW }); return { status: x.status, body: await x.json() }; })();
assert(put.status === 200 && put.body.version === 2, 'accepting applies the entries through the normal versioned save');
assert((await A.call('POST', `/companies/${CO}/imports/${IMP3}/accept`, {})).status === 200, 'and then marks the import accepted');
r = await call('get_ledger', { from: '2026-02-01', to: '2026-03-01' });
assert(r.sc.entries.some(e => e.id === 'ext-tr') && r.sc.entries.length === 3 + data.ledger.filter(e => e.date >= '2026-02-01' && e.date <= '2026-03-01').length, 'after accepting, the ledger contains the staged entries');
r = await call('get_cap_table', { asOf: ASOF });
assert(r.sc.holders.find(h => h.name === 'Riley Quinn').shares === 600 && r.sc.holders.find(h => h.name === 'Morgan Diaz').shares === 400 && r.sc.totals.outstandingShares === ct.outstanding + 1000, 'and the cap table reflects them (transfer of 400 of 1,000 shares)');
// validation errors (nothing is staged)
const pend0 = (await A.call('GET', `/companies/${CO}/imports`)).body.imports.length;
const bad = async (patch, re, label) => { const x = await call('stage_entries', { target: 'this_company', ...patch }); assert(x.err === true && re.test(x.text), `stage_entries refuses ${label}: ${x.text?.split('\n')[1] || x.text}`); };
const ok1 = { id: 'v1', type: 'issue', date: '2026-04-01', holderId: holder, classId: common, shares: 10, price: 1 };
await bad({ entries: [{ ...ok1, colour: 'red' }] }, /unknown field "colour"/, 'an unknown field');
await bad({ entries: [{ ...ok1, shares: 1.5 }] }, /"shares" must be a whole number above zero/, 'fractional shares');
await bad({ entries: [{ ...ok1, shares: -5 }] }, /"shares"/, 'negative shares');
await bad({ entries: [{ ...ok1, date: '2026-02-30' }] }, /"date" must be a real date/, 'an impossible date');
await bad({ entries: [{ ...ok1, date: '04/01/2026' }] }, /"date"/, 'a date in the wrong format');
await bad({ entries: [{ ...ok1, holderId: 'nobody' }] }, /refers to holder "nobody"/, 'a dangling holder reference');
await bad({ entries: [{ ...ok1, classId: 'nope' }] }, /refers to class "nope"/, 'a dangling class reference');
await bad({ entries: [{ id: 'v2', type: 'exercise', date: '2026-04-01', grantId: 'ghost', shares: 1 }] }, /refers to grant "ghost"/, 'an exercise of an unknown grant');
await bad({ entries: [{ id: 'v3', type: 'transfer', date: '2026-04-01', certId: 'v4', toHolderId: holder, shares: 1 }, { id: 'v4', type: 'issue', date: '2026-05-01', holderId: holder, classId: common, shares: 5, price: 1 }] }, /refers to cert "v4"/, 'a reference to something dated later');
await bad({ entries: [ok1, { ...ok1 }] }, /already used/, 'duplicate ids in the payload');
await bad({ entries: [{ ...ok1, id: data.ledger[0].id }] }, /already used/, 'an id that already exists in the company');
await bad({ entries: [{ ...ok1, type: 'dividend' }] }, /unknown "type"/, 'an unknown entry type');
await bad({ entries: [{ type: 'issue', date: '2026-04-01' }] }, /"id" is required/, 'a missing id');
await bad({ entries: [{ id: 'v5', type: 'terminate', date: '2026-04-01' }] }, /give one of grantId, certId, holderId/, 'a terminate with no target');
await bad({ entries: [{ id: 'v6', type: 'grant', date: '2026-04-01', label: 'L', holderId: holder, shares: 5, strike: 1, optionType: 'ISO', vestStart: '2026-04-01', months: 12, cliffMonths: 24 }] }, /cliffMonths/, 'a cliff longer than the vesting');
await bad({ entries: [{ id: 'v7', type: 'safe', date: '2026-04-01', holderId: holder, amount: 1000, discount: 20 }] }, /"discount" must be a fraction/, 'a discount written as a percentage');
await bad({ entries: 'nope' }, /entries must be a list/, 'entries that are not a list');
await bad({ entries: [], bonus: 1 }, /bonus is not accepted/, 'an unknown top-level field');
await bad({ entries: [ok1], stakeholders: [{ id: 's9', name: 'X', kind: 'a' }] }, /kind is not accepted/, 'an unknown stakeholder field');
await bad({ entries: [ok1], classes: [{ id: 'c9', name: 'Pref', kind: 'preferred', authorized: 'many' }] }, /authorized must be a whole number/, 'a non-numeric authorized count');
// acceleration terms on restricted stock: the issue's vesting block, and the vesting_amend entry type
const VOK = { id: 'va-i', type: 'issue', date: '2026-04-01', holderId: holder, classId: common, shares: 480, price: 0.01, vesting: { months: 48, cliff: 0 } };
const AMEND = { id: 'va-a', type: 'vesting_amend', date: '2026-04-02', certId: 'va-i' };
await bad({ entries: [{ ...VOK, vesting: { months: 12, accelPct: 50 } }] }, /"accelPct" needs "acceleration"/, 'a percent with no trigger');
await bad({ entries: [{ ...VOK, vesting: { months: 12, acceleration: 'single', preWindowMonths: 1 } }] }, /"preWindowMonths" applies to a double trigger only/, 'a pre-sale window on a single trigger');
await bad({ entries: [{ ...VOK, vesting: { months: 12, acceleration: 'none', accelPct: 50 } }] }, /"accelPct" does not apply when "acceleration" is none/, 'a percent with no acceleration');
await bad({ entries: [{ ...VOK, vesting: { months: 12, acceleration: 'sometimes' } }] }, /"acceleration" must be one of none, single, double/, 'an unknown acceleration mode');
await bad({ entries: [{ ...VOK, vesting: { months: 12, acceleration: 'single', accelPct: 0 } }] }, /"accelPct" must be a whole percent from 1 to 100/, 'a zero percent');
await bad({ entries: [{ ...VOK, vesting: { months: 12, acceleration: 'single', accelPct: 50.5 } }] }, /"accelPct" must be a whole percent/, 'a fractional percent');
await bad({ entries: [{ ...VOK, vesting: { months: 12, acceleration: 'double', doubleTriggerWindowMonths: -1 } }] }, /"doubleTriggerWindowMonths" must be a whole number, zero or more/, 'a negative window');
await bad({ entries: [{ ...VOK, vesting: { months: 12, trigger: 'double' } }] }, /"vesting" must be \{ months/, 'an unknown field inside vesting');
await bad({ entries: [VOK, { ...AMEND, id: 'va-b' }] }, /give one of vesting, acceleration/, 'a vesting_amend that changes nothing');
await bad({ entries: [VOK, { ...AMEND, vesting: { months: 12 }, accelPct: 50 }] }, /"accelPct" needs "acceleration"/, 'a vesting_amend percent with no trigger');
await bad({ entries: [VOK, { ...AMEND, acceleration: 'single', doubleTriggerWindowMonths: 6 }] }, /applies to a double trigger only/, 'a vesting_amend window on a single trigger');
await bad({ entries: [VOK, { ...AMEND, acceleration: 'single', note: 'ok', colour: 'red' }] }, /unknown field "colour"/, 'an unknown field on a vesting_amend');
await bad({ entries: [VOK, { ...AMEND, vesting: { months: 12, acceleration: 'single' } }] }, /"vesting" must be \{ months: whole number above zero, cliff\?: whole number up to months \}/, 'acceleration inside a vesting_amend schedule (it goes on the entry)');
await bad({ entries: [VOK, { ...AMEND, certId: 'nope', acceleration: 'single' }] }, /refers to cert "nope"/, 'a vesting_amend of an unknown certificate');
await bad({ entries: [VOK, { id: 'va-t', type: 'transfer', date: '2026-04-02', certId: 'va-i', toHolderId: holder, shares: 10 }, { ...AMEND, id: 'va-c', date: '2026-04-03', certId: 'va-t', acceleration: 'single' }] }, /"certId" must be the id of an issue entry/, 'a vesting_amend of a transfer');
await bad({ entries: [VOK, { ...AMEND, vesting: { months: 12, cliff: 24 } }] }, /"vesting" must be \{ months/, 'a vesting_amend cliff longer than the schedule');
r = await call('stage_entries', { target: 'this_company', entries: [{ ...VOK, vesting: { months: 48, cliff: 0, acceleration: 'double', accelPct: 100, doubleTriggerWindowMonths: 12, preWindowMonths: 1 } }, { ...AMEND, acceleration: 'single', accelPct: 50 }, { id: 'va-coc', type: 'change_of_control', date: '2026-10-01' }] });
assert(!r.err && r.sc.counts.entries === 3 && r.sc.reconciliation.ok === true, 'stage_entries accepts acceleration terms on an issue and a vesting_amend that changes them');
const IMPV = r.sc.importId;
const vres = resolvePending((await A.call('GET', `/companies/${CO}/imports/${IMPV}`)).body.payload, (await A.call('GET', `/companies/${CO}/data`)).body.data);
const vstate = deriveState({ ...(await A.call('GET', `/companies/${CO}/data`)).body.data, ledger: [...(await A.call('GET', `/companies/${CO}/data`)).body.data.ledger, ...vres.draft.entries] }, '2027-01-01');
const vcert = vstate.certs.find(x => x.id === 'va-i');
assert(vres.draft.entries.some(e => e.type === 'vesting_amend' && e.certId === 'va-i' && e.acceleration === 'single') && vcert.restricted.acceleration === 'single' && vcert.restricted.accelPct === 50 && vcert.accelerated === 210 && vcert.vested === 300, 'the staged vesting_amend applies: single trigger 50% of the 420 unvested at the sale (60 had vested), then 90 by schedule = 300');
await A.call('DELETE', `/companies/${CO}/imports/${IMPV}`);
r = await call('stage_entries', { target: 'this_company', entries: [{ id: 'va-n', type: 'issue', date: '2026-04-01', holderId: holder, classId: common, shares: 10, price: 0.01 }, { ...AMEND, id: 'va-m', certId: 'va-n', acceleration: 'single' }] });
assert(!r.err && r.sc.reconciliation.ok === false && r.sc.reconciliation.mismatchedRows.some(x => /vesting_amend va-m .* had no effect: the shares it names have no vesting schedule/.test(x.label)), 'a vesting_amend on shares with no vesting schedule is staged but shows as a mismatch the reviewer sees');
await A.call('DELETE', `/companies/${CO}/imports/${r.sc.importId}`);
r = await call('list_securities', { type: 'shares' });
assert(r.sc.securities.every(x => x.restricted === false || (x.acceleration && x.months >= 0)), 'list_securities shows the acceleration terms of restricted stock');
r = await call('stage_entries', { target: 'new_company', entries: [], stakeholders: [{ id: 'a', name: 'A' }] });
assert(r.err === true && /no common share class/.test(r.text), 'a new company needs a common class');
r = await call('stage_entries', { target: 'new_company', classes: [{ id: 'c1', name: 'Common', kind: 'common', authorized: 1000 }], stakeholders: [{ id: 'a', name: 'A' }], entries: [{ id: 'e1', type: 'issue', date: '2026-01-01', holderId: 'a', classId: 'c1', shares: 2000, price: 0.01 }] });
assert(!r.err && r.sc.reconciliation.ok === false && r.sc.reconciliation.mismatchedRows[0].label.includes('2,000') && r.sc.counts.mismatches === 1, 'over-issuing a class is staged but reconciles as a mismatch the reviewer sees');
const IMP4 = r.sc.importId;
r = await call('stage_entries', { target: 'new_company', classes: [{ id: 'c1', name: 'Common', kind: 'common', authorized: 1000 }], stakeholders: [{ id: 'a', name: 'A' }], entries: [{ id: 'e1', type: 'issue', date: '2026-01-01', holderId: 'a', classId: 'c1', shares: 100, price: 0.01 }, { id: 'e2', type: 'transfer', date: '2026-02-01', certId: 'e1', toHolderId: 'a', shares: 500 }], expected: { outstandingShares: 90 } });
assert(!r.err && r.sc.reconciliation.mismatchedRows.length === 2 && r.sc.reconciliation.mismatchedRows.some(x => /had no effect/.test(x.label)) && r.sc.reconciliation.mismatchedRows.some(x => x.label === 'Shares outstanding' && x.expected === 90 && x.derived === 100), 'entries with no effect and totals that disagree with "expected" are flagged');
await A.call('DELETE', `/companies/${CO}/imports/${r.sc.importId}`); await A.call('DELETE', `/companies/${CO}/imports/${IMP4}`);
assert((await A.call('GET', `/companies/${CO}/imports`)).body.imports.length === pend0, 'refused payloads created no pending import');
// an accepted-later conflict: ids that appeared after staging are caught when the app re-checks
r = await call('stage_entries', { target: 'this_company', entries: [{ id: 'late-1', type: 'issue', date: '2026-05-01', holderId: holder, classId: common, shares: 1, price: 1 }] });
const IMP5 = r.sc.importId;
const cur = (await A.call('GET', `/companies/${CO}/data`)).body.data; cur.ledger.push({ id: 'late-1', type: 'safe', date: '2026-05-01', holderId: holder, amount: 1 });
let threw = false; try { resolvePending((await A.call('GET', `/companies/${CO}/imports/${IMP5}`)).body.payload, cur); } catch (e) { threw = /already used/.test(e.message); }
assert(threw, 'resolving against changed company data re-validates (an id taken since staging is caught)');
await A.call('DELETE', `/companies/${CO}/imports/${IMP5}`);

// ================= JSON-RPC errors =================
r = await rpc('tools/frobnicate');
assert(r.status === 200 && r.body.error.code === -32601 && r.body.id === rid, 'unknown method: -32601');
r = await rpc('tools/call', {});
assert(r.body.error.code === -32602, 'tools/call without a name: -32602');
r = await rpc('tools/call', { name: 'nope', arguments: {} });
assert(r.body.error.code === -32602 && /Unknown tool/.test(r.body.error.message), 'unknown tool: -32602');
r = await rpc('tools/call', { name: 'get_company', arguments: 'x' });
assert(r.body.error.code === -32602, 'arguments that are not an object: -32602');
r = await rpc('tools/list', { cursor: 'abc' });
assert(r.body.error.code === -32602, 'an invalid cursor: -32602');
r = await post('{not json', { raw: true });
assert(r.status === 400 && r.body.error.code === -32700, 'invalid JSON: -32700');
r = await post({ id: 1, method: 'ping' });
assert(r.status === 400 && r.body.error.code === -32600, 'not a JSON-RPC 2.0 message: -32600');
r = await post({ jsonrpc: '2.0', id: 1, method: 5 });
assert(r.status === 400 && r.body.error.code === -32600, 'a non-string method: -32600');
r = await post({ jsonrpc: '2.0', id: { a: 1 }, method: 'ping' });
assert(r.status === 400 && r.body.error.code === -32600, 'an object id: -32600');
r = await post({ jsonrpc: '2.0', id: 9, method: 'ping', params: [1] });
assert(r.status === 400 && r.body.error.code === -32600, 'array params: -32600');
r = await post({ jsonrpc: '2.0', id: 'abc', method: 'ping' });
assert(r.body.id === 'abc' && r.body.jsonrpc === '2.0', 'string ids are echoed');
r = await call('get_ledger', { from: 5 });
assert(r.err === true && /arguments\.from must be a string/.test(r.text), 'wrong argument type: a tool failure the model can correct');
assert(r.res.content[0].type === 'text', 'tool failures are text content');

// ================= audit log =================
const log = store.d.audit.filter(a => a.companyId === CO && a.action.startsWith('mcp.'));
const acts = new Set(log.map(a => a.action));
assert(['mcp.token_created', 'mcp.token_revoked', 'mcp.initialize', 'mcp.tools.list', 'mcp.tools.call', 'mcp.auth_failed', 'mcp.import_accepted', 'mcp.import_discarded'].every(a => acts.has(a)), `the audit log has ${[...acts].join(', ')}`);
const calls = log.filter(a => a.action === 'mcp.tools.call');
assert(calls.some(a => a.detail.tool === 'get_cap_table' && a.detail.ok === true && a.detail.tokenName === 'draft token') && calls.some(a => a.detail.tool === 'stage_entries' && a.detail.ok === false) && calls.every(a => a.userId && a.at), 'each tool call is logged with tool, token, outcome, user and time');
assert(log.some(a => a.action === 'mcp.auth_failed' && a.detail.reason === 'revoked') && log.some(a => a.action === 'mcp.auth_failed' && a.detail.reason === 'expired'), 'failed authentications with a known token are logged with the reason');
const auditText = JSON.stringify(store.d.audit);
assert(!auditText.includes('Riley') && !auditText.includes('Alex Rivera') && !auditText.includes(TOK) && !auditText.includes('riley@'), 'the audit log never holds company data or tokens');
const shown = (await A.call('GET', `/companies/${CO}/audit`)).body.events;
assert(shown.some(e => e.action === 'mcp.tools.call'), 'owners and admins can read the MCP entries in the company audit log');
_resetLimiter?.();

if (failed) { console.error(`\n${failed} FAILED`); process.exit(1); }
console.log('\nall MCP tests passed');
