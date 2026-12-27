// MCP server (Model Context Protocol, Streamable HTTP) at POST /api/mcp: handleMcp(Request, env) -> Response.
// Written by hand against modelcontextprotocol.io (latest revision 2026-07-28, plus the earlier initialize-based
// revisions that today's clients still speak). No SDK. Tools are in ./mcp/tools.js, tokens in ./accounts/mcp.js.
//
// Transport: every message is one POST with a JSON-RPC body; a request gets one JSON response (no SSE), a notification
// gets 202 with no body. GET and DELETE get 405 (no server-to-client stream, no sessions).
// Versions: 2026-07-28 is stateless (each request carries _meta protocol version and the MCP-Protocol-Version and
// Mcp-Method headers; server/discover). 2025-11-25, 2025-06-18 and 2025-03-26 use `initialize`. JSON-RPC batches are
// accepted only for 2025-03-26 (or when no version header is sent, which that revision assumes); later revisions removed them.
// Auth: `Authorization: Bearer elmcp_...` (a personal access token, see MCP.md), else 401. Origin: a present Origin
// must be listed in APP_ORIGIN (DNS rebinding protection); clients that are not browsers send none.
// Every authenticated call is written to the audit log (tool names and argument names, never company data).
import { readText } from './requestBody.js';
import { createAccountStore } from './accounts/store.js';
import { loadKeys, isProduction } from './accounts/datakey.js';
import { authenticateToken } from './accounts/mcp.js';
import { AccountError } from './accounts/service.js';
import { allowedOrigins } from './accounts.js';
import { limited } from './portal.js';
import { trimSlashes } from './cookies.js';
import { TOOLS, ToolError, toolDefs, validateArgs } from './mcp/tools.js';

export const MODERN_VERSIONS = ['2026-07-28'];
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
export const SERVER_INFO = { name: 'equity-ledger', title: 'Equity Ledger', version: '0.1.0' };
export const INSTRUCTIONS = 'Equity Ledger holds one company\'s cap table. The read tools return its ownership, securities, ledger and an Open Cap Table Format export. The draft tools (only offered to read-and-draft tokens) never change the cap table: they save a pending import that a person must review and accept in the Equity Ledger app. To move data in from another system, read it there, run preview_import_ocf (or build records for stage_entries), tell the user what was skipped or does not reconcile, then stage it and ask them to accept it in the app.';
/** The most messages one request may carry. Each counts towards the limit on calls. */
export const MAX_BATCH = 20;
const META = 'io.modelcontextprotocol/protocolVersion';
const E = { PARSE: -32700, INVALID: -32600, NOT_FOUND: -32601, PARAMS: -32602, INTERNAL: -32603, HEADER: -32020, VERSION: -32022 };
const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

const rpcErr = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } });
const send = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? { 'cache-control': 'no-store', ...headers } : { ...HEADERS, ...headers } });

function originOk(req, env) {
  const o = req.headers.get('origin');
  if (o === null) return true;
  const norm = trimSlashes(o).toLowerCase();
  let list = allowedOrigins(env);
  if (!list.length && !isProduction(env)) { const u = new URL(req.url); list = [((req.headers.get('x-forwarded-proto') || u.protocol.replace(':', '')) + '://' + (req.headers.get('host') || u.host)).toLowerCase()]; }
  return list.includes(norm);
}
const decodeHeader = (v) => { const m = /^=\?base64\?(.*)\?=$/.exec(v || ''); if (!m) return v; try { return Buffer.from(m[1], 'base64').toString('utf8'); } catch { return null; } };

function toolResult(summary, data) {
  const json = JSON.stringify(data);
  const text = json.length > 60000 ? json.slice(0, 60000) + '\n[truncated here; the complete result is in structuredContent]' : json;
  return { content: [{ type: 'text', text: summary }, { type: 'text', text }], structuredContent: data, isError: false };
}
const toolFail = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

export async function handleMcp(req, env = process.env, { store: given, now = Date.now() } = {}) {
  try {
    if (req.method !== 'POST') return send(405, rpcErr(null, E.INVALID, 'Use POST. This server has no GET stream and no sessions.'), { allow: 'POST' });
    if (!originOk(req, env)) return send(403, rpcErr(null, E.INVALID, 'Origin not allowed.'));
    const keys = loadKeys(env);
    const store = given || await createAccountStore(env);
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '');
    const authn = await authenticateToken(store, m ? m[1] : '', now);
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
    if (!authn.ok) {
      if (limited('mcp-fail:' + (ip || 'local'), 20, 600000, now)) return send(429, rpcErr(null, E.INVALID, 'Too many attempts.'), { 'retry-after': '600' });
      if (authn.token) await store.addAudit({ companyId: authn.token.companyId, userId: authn.token.userId, action: 'mcp.auth_failed', detail: { reason: authn.reason, tokenId: authn.token.id, tokenName: authn.token.name }, at: now });
      return send(401, rpcErr(null, E.INVALID, 'A valid access token is required. Send Authorization: Bearer <token>.'), { 'www-authenticate': 'Bearer realm="equity-ledger"' });
    }
    const who = authn;
    const tooMany = () => limited('mcp:' + who.token.id, 300, 60000, now);
    const slowDown = () => send(429, rpcErr(null, E.INTERNAL, 'Too many requests. Slow down.'), { 'retry-after': '30' });
    if (tooMany()) return slowDown();

    let text; try { text = await readText(req); } catch (e) { if (e.status !== 413) throw e; return send(413, rpcErr(null, E.INVALID, 'Request too large.')); }
    let body; try { body = JSON.parse(text); } catch { return send(400, rpcErr(null, E.PARSE, 'Parse error: the body is not valid JSON.')); }

    const hv = req.headers.get('mcp-protocol-version');
    const env2 = { store, keys, who, now, hv, headers: req.headers, ip };

    if (Array.isArray(body)) {
      if (hv && hv !== '2025-03-26') return send(400, rpcErr(null, E.INVALID, `JSON-RPC batches are not supported by protocol version ${hv}. Send one message per request.`));
      if (!body.length) return send(400, rpcErr(null, E.INVALID, 'Empty batch.'));
      if (body.length > MAX_BATCH) return send(400, rpcErr(null, E.INVALID, `A batch may hold at most ${MAX_BATCH} messages.`));
      for (let i = 1; i < body.length; i++) if (tooMany()) return slowDown(); // the first is counted already
      const out = [];
      for (const msg of body) {
        if (isObj(msg) && msg.method === 'initialize') { out.push(rpcErr(msg.id, E.INVALID, 'initialize must not be part of a batch.')); continue; }
        const r = await dispatch(msg, env2, true);
        if (r.body !== undefined) out.push(r.body);
      }
      return out.length ? send(200, out) : send(202);
    }
    const r = await dispatch(body, env2, false);
    return r.body === undefined ? send(r.status || 202) : send(r.status || 200, r.body);
  } catch (e) {
    if (e instanceof AccountError || (e.status && e.code)) return send(e.status === 503 ? 503 : 500, rpcErr(null, E.INTERNAL, e.status === 503 ? e.message : 'Internal error.'));
    console.error('[mcp]', e);
    return send(500, rpcErr(null, E.INTERNAL, 'Internal error.'));
  }
}

// -> { body?, status? }. body undefined = nothing to send back (notification or ignored response).
async function dispatch(msg, c, inBatch) {
  if (!isObj(msg) || msg.jsonrpc !== '2.0') return { status: 400, body: rpcErr(isObj(msg) ? msg.id : null, E.INVALID, 'Not a JSON-RPC 2.0 message.') };
  if (msg.method === undefined && ('result' in msg || 'error' in msg)) return {}; // a client response: accepted and ignored (this server never sends requests)
  if (typeof msg.method !== 'string' || !msg.method) return { status: 400, body: rpcErr(msg.id, E.INVALID, 'Invalid request: "method" must be a string.') };
  const hasId = msg.id !== undefined;
  if (hasId && typeof msg.id !== 'string' && typeof msg.id !== 'number') return { status: 400, body: rpcErr(null, E.INVALID, 'Invalid request: "id" must be a string or a number.') };
  if (msg.params !== undefined && !isObj(msg.params)) return { status: 400, body: rpcErr(msg.id, E.INVALID, 'Invalid request: "params" must be an object.') };
  const params = msg.params || {};
  if (!hasId) return {}; // notification (notifications/initialized, cancelled, ...): accepted, 202, nothing to do

  // ----- protocol version -----
  const metaV = params._meta?.[META];
  let era = 'legacy', version = c.hv || '2025-03-26';
  if (msg.method !== 'initialize') {
    const modern = metaV !== undefined || (c.hv && MODERN_VERSIONS.includes(c.hv));
    if (modern) {
      era = 'modern';
      if (!c.hv || typeof metaV !== 'string' || c.hv !== metaV) return { status: 400, body: rpcErr(msg.id, E.HEADER, 'Header mismatch: the MCP-Protocol-Version header and params._meta["' + META + '"] must both be present and equal.') };
      if (!MODERN_VERSIONS.includes(metaV)) return { status: 400, body: rpcErr(msg.id, E.VERSION, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: metaV }) };
      const mm = c.headers.get('mcp-method');
      if (mm !== msg.method) return { status: 400, body: rpcErr(msg.id, E.HEADER, 'Header mismatch: Mcp-Method must equal the request method.') };
      if (msg.method === 'tools/call' && decodeHeader(c.headers.get('mcp-name')) !== params.name) return { status: 400, body: rpcErr(msg.id, E.HEADER, 'Header mismatch: Mcp-Name must equal params.name.') };
      version = metaV;
    } else if (c.hv && !LEGACY_VERSIONS.includes(c.hv)) {
      return { status: 400, body: rpcErr(msg.id, E.VERSION, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: c.hv }) };
    }
  }
  const complete = (r) => era === 'modern' ? { resultType: 'complete', ...r } : r;
  const ok = (r) => ({ body: { jsonrpc: '2.0', id: msg.id, result: complete(r) } });
  const fail = (code, message, data, status) => ({ status: status || 200, body: rpcErr(msg.id, code, message, data) });
  const audit = (method, extra = {}) => c.store.addAudit({ companyId: c.who.token.companyId, userId: c.who.user.id, action: 'mcp.' + method.replace('/', '.'), detail: { tokenId: c.who.token.id, tokenName: c.who.token.name, scope: c.who.token.scope, protocol: version, ...extra }, at: c.now });

  switch (msg.method) {
    case 'initialize': {
      if (typeof params.protocolVersion !== 'string' || !isObj(params.capabilities) || !isObj(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string')
        return fail(E.PARAMS, 'Invalid params: initialize needs protocolVersion (string), capabilities (object) and clientInfo { name, version }.');
      if (c.hv && MODERN_VERSIONS.includes(c.hv)) return fail(E.NOT_FOUND, 'Method not found: initialize (this protocol version has no handshake; use server/discover).', undefined, 404);
      const negotiated = LEGACY_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : LEGACY_VERSIONS[0];
      await audit('initialize', { client: String(params.clientInfo.name).slice(0, 80), requested: params.protocolVersion.slice(0, 20), negotiated });
      return { body: { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: negotiated, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } } };
    }
    case 'ping': return ok({});
    case 'server/discover':
      await audit('server/discover');
      return ok({ supportedVersions: SUPPORTED_VERSIONS, capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO }, instructions: INSTRUCTIONS });
    case 'tools/list': {
      if (params.cursor !== undefined && params.cursor !== null) return fail(E.PARAMS, 'Invalid params: this server returns every tool in one page, so no cursor is valid.');
      await audit('tools/list');
      return ok({ tools: toolDefs(c.who) });
    }
    case 'tools/call': {
      if (typeof params.name !== 'string' || !params.name) return fail(E.PARAMS, 'Invalid params: "name" (the tool name) is required.');
      if (params.arguments !== undefined && !isObj(params.arguments)) return fail(E.PARAMS, 'Invalid params: "arguments" must be an object.');
      const tool = TOOLS.find(t => t.name === params.name);
      if (!tool) return fail(E.PARAMS, `Unknown tool: ${params.name}`);
      const args = params.arguments || {};
      const base = { tool: tool.name, argKeys: Object.keys(args).slice(0, 20) };
      const errs = validateArgs(tool.inputSchema, args);
      let result, code;
      if (errs.length) result = toolFail('Invalid arguments: ' + errs.slice(0, 20).join(' '));
      else {
        try { const r = await tool.run({ store: c.store, keys: c.keys, companyId: c.who.token.companyId, who: c.who, now: c.now }, args); result = toolResult(r.summary, r.data); }
        catch (e) {
          if (e instanceof ToolError) result = toolFail(e.message);
          else if (e instanceof AccountError) { result = toolFail(e.message); code = e.code; }
          else { console.error('[mcp tool]', tool.name, e); await audit('tools/call', { ...base, ok: false, error: 'internal' }); return fail(E.INTERNAL, 'Internal error while running the tool.'); }
        }
      }
      await audit('tools/call', { ...base, ok: !result.isError, ...(code ? { error: code } : {}) });
      return ok(result);
    }
    default:
      return fail(E.NOT_FOUND, `Method not found: ${msg.method}`, undefined, era === 'modern' ? 404 : 200);
  }
}
