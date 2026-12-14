// node src/aiExtract.test.js : AI document reading and "Fill from a document". No model is called: a fake fetch or
// client stands in for the OpenAI-compatible endpoint and the Claude API, so these tests check what is sent, what is kept from an answer, and who may ask.
// Every document here is made up (fake names, fake EINs such as 00-0000001, a fake Social Security number).
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { prepareText, allowedFields, outputSchema, checkAiAnswer, mergeFields, AI_CONFIDENCE, PROFILE_FIELDS } from './aiFields.js';
import { extractWithAi, aiExtractEnabled, aiSettings, AiExtractError, DEFAULT_ANTHROPIC_MODEL } from '../api/_lib/aiExtract.js';
import { fillRows, entityTypeOption } from './formFill.js';
import { analyzeDocument, LOW_CONFIDENCE } from './docTypes.js';
import { emptyCompany } from './model.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
const rejects = async (p, code, m) => { try { await p; assert(false, m + ' (no error)'); } catch (e) { assert(e instanceof AiExtractError && e.code === code, `${m}${e.code === code ? '' : ` (got ${e.code || e.message})`}`); } };

const LETTER = `Articles of Incorporation filed with the Nevada Secretary of State
Entity Name: Sample Holdings, Inc. NV Business ID: NV20240000001
The corporation's resident agent is Desert Test Agents LLC of 400 Fixture Road, Carson City, NV 89701.
Formed on March 4, 2024. Federal EIN 00-000OOO1 assigned. Director SSN on file: 000-00-0000.
Principal office: 12 Sample Way, Reno, NV 89501. Phone (775) 555-0100.`;

// ======================================================================================== what is sent
{
  const sent = prepareText(LETTER);
  assert(!/00-000OOO1|000-00-0000/.test(sent) && (sent.match(/\[number withheld\]/g) || []).length === 2, 'prepareText: the EIN (with OCR letter O) and the SSN are withheld');
  assert(/89701/.test(sent) && /\(775\) 555-0100/.test(sent) && /March 4, 2024/.test(sent), 'prepareText: ZIP codes, phone numbers and dates are kept');
  assert(!/\n/.test(sent) && !/ {2}/.test(sent), 'prepareText: whitespace is collapsed');
  assert(!allowedFields('ein_notice').includes('ein') && !allowedFields('unknown').includes('ein'), 'the EIN is never a field the model may fill');
  eq(allowedFields('profile'), PROFILE_FIELDS, 'profile fields are the company profile form fields');
  const sch = outputSchema('agent_designation');
  eq(sch.properties.type.enum, ['agent_designation'], 'schema: a known type is fixed');
  assert(outputSchema('unknown').properties.type.enum.includes('good_standing') && sch.additionalProperties === false && sch.properties.fields.items.additionalProperties === false, 'schema: an unknown document may be typed; no extra properties');
  assert(AI_CONFIDENCE < LOW_CONFIDENCE, 'AI values are below the review threshold, so they are highlighted');
}

// ======================================================================================== what is kept from an answer
{
  const sent = prepareText(LETTER);
  const r = checkAiAnswer(sent, 'profile', { type: 'profile', fields: [
    { name: 'agentName', value: 'Desert Test Agents LLC', quote: "The corporation's resident agent is Desert Test Agents LLC" },
    { name: 'agentAddress', value: '400 Fixture Road, Carson City, NV 89701', quote: 'of 400 Fixture Road,  Carson City, NV 89701.' },
    { name: 'incorporatedOn', value: '2024-03-04', quote: 'Formed on March 4, 2024.' },
    { name: 'state', value: 'Nevada', quote: 'filed with the Nevada Secretary of State' },
    { name: 'name', value: 'Sample Holdings, Inc.', quote: 'ENTITY NAME: Sample Holdings, Inc.' }, // case differs: still found
    { name: 'principalAddress', value: '99 Invented Street, Reno, NV 89501', quote: 'Principal office: 12 Sample Way, Reno, NV 89501.' }, // value not in its quote
    { name: 'fileNumber', value: 'NV20240000009', quote: 'NV Business ID: NV20240000009' }, // quote not in the document
    { name: 'phone', value: '[number withheld]', quote: 'Federal EIN [number withheld] assigned.' }, // a withheld number
    { name: 'ein', value: '00-0000001', quote: 'Federal EIN' }, // never accepted
    { name: 'agentName', value: 'Other Agent LLC', quote: 'resident agent is Desert' }, // a second answer for the same field
  ] });
  eq(Object.keys(r.fields).sort(), ['agentAddress', 'agentName', 'incorporatedOn', 'name', 'state'], 'answer: only values whose quote is in the document and supports them are kept');
  eq([r.fields.agentName.value, r.fields.incorporatedOn.value, r.fields.state.value, r.fields.name.value], ['Desert Test Agents LLC', '2024-03-04', 'Nevada', 'Sample Holdings, Inc.'], 'answer: values');
  assert(Object.values(r.fields).every((f) => sent.includes(f.snippet) && f.source === 'ai' && f.confidence === AI_CONFIDENCE), 'answer: every snippet is exact text of what was sent, tagged AI');
  eq(r.dropped.sort(), ['agentName', 'ein', 'fileNumber', 'phone', 'principalAddress'], 'answer: what was left out is counted');
  const d = checkAiAnswer(sent, 'profile', { fields: [{ name: 'incorporatedOn', value: '2024-03-05', quote: 'Formed on March 4, 2024.' }, { name: 'state', value: 'NV', quote: 'Carson City, NV 89701' }] });
  assert(!d.fields.incorporatedOn && d.fields.state?.value === 'Nevada', 'answer: a date not in its quote is dropped; a state abbreviation is read as the state');
  const u = checkAiAnswer(sent, 'unknown', { type: 'agent_designation', fields: [{ name: 'agentName', value: 'Desert Test Agents LLC', quote: 'resident agent is Desert Test Agents LLC' }, { name: 'investor', value: 'Sample Holdings, Inc.', quote: 'Sample Holdings, Inc.' }] });
  assert(u.type === 'agent_designation' && u.fields.agentName && !u.fields.investor, 'answer: an unknown document takes the type the model chose, and only that type\'s fields');
  eq(checkAiAnswer(sent, 'unknown', { type: 'not_a_type', fields: [] }).type, 'unknown', 'answer: an invalid type stays unknown');
  const m = mergeFields({ agentName: { value: 'From Patterns LLC', snippet: 'x', confidence: 0.9 } }, r.fields);
  assert(m.agentName.value === 'From Patterns LLC' && m.state.source === 'ai', 'merge: the pattern reader wins; AI fills gaps');
}

// ======================================================================================== the model call: OpenAI-compatible (default)
{
  const env = { AI_EXTRACT_BASE_URL: 'http://gateway.test:4000/v1/', AI_EXTRACT_MODEL: 'some-model', AI_EXTRACT_API_KEY: 'test-key' };
  assert(!aiExtractEnabled({}) && aiExtractEnabled(env) && !aiExtractEnabled({ ...env, AI_EXTRACT: 'off' }), 'enabled once a model is named; AI_EXTRACT=off turns it off');
  assert(!aiExtractEnabled({ AI_EXTRACT_API_KEY: 'k' }) && aiExtractEnabled({ AI_EXTRACT_MODEL: 'llama3', AI_EXTRACT_BASE_URL: 'http://localhost:11434/v1' }), 'a key alone is not enough; a keyless local gateway is allowed');
  assert(!aiExtractEnabled({ AI_EXTRACT_MODEL: 'm', AI_EXTRACT_BASE_URL: 'file:///etc/passwd' }), 'only http(s) endpoints');
  eq(aiSettings({ AI_EXTRACT_MODEL: 'm' }).baseUrl, 'https://api.openai.com/v1', 'the default endpoint is OpenAI');
  const calls = [];
  const reply = (content, extra = {}) => ({ status: 200, body: { choices: [{ finish_reason: 'stop', message: { content }, ...extra }] } });
  const fakeFetch = (...answers) => async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    if (a instanceof Error) throw a;
    return { ok: a.status < 300, status: a.status, json: async () => a.body };
  };
  const ANSWER = JSON.stringify({ type: 'profile', fields: [{ name: 'agentName', value: 'Desert Test Agents LLC', quote: 'resident agent is Desert Test Agents LLC' }] });
  const out = await extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: fakeFetch(reply(ANSWER)) });
  eq([out.type, out.fields.agentName?.value, out.model], ['profile', 'Desert Test Agents LLC', 'some-model'], 'openai: the answer is checked and returned with the model name');
  const c = calls[0];
  eq(c.url, 'http://gateway.test:4000/v1/chat/completions', 'openai: posts to {base}/chat/completions (trailing slash trimmed)');
  assert(c.init.headers.authorization === 'Bearer test-key' && c.body.model === 'some-model', 'openai: the key as a bearer token, the configured model');
  assert(c.body.response_format?.type === 'json_schema' && c.body.response_format.json_schema.strict === true && !('temperature' in c.body), 'openai: strict structured output');
  assert(c.body.messages[0].role === 'system' && /<document>/.test(c.body.messages[1].content), 'openai: system rules, the document fenced');
  assert(!/00-000OOO1|000-00-0000/.test(c.init.body) && /\[number withheld\]/.test(c.init.body), 'openai: no EIN or SSN leaves the server');
  calls.length = 0;
  await extractWithAi({ text: LETTER, type: 'profile' }, { AI_EXTRACT_MODEL: 'llama3', AI_EXTRACT_BASE_URL: 'http://localhost:11434/v1' }, { fetch: fakeFetch(reply('```json\n' + ANSWER + '\n```')) });
  assert(!('authorization' in calls[0].init.headers), 'openai: no authorization header without a key; a fenced JSON reply is read');
  calls.length = 0;
  const r2 = await extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: fakeFetch({ status: 400, body: { error: { message: 'response_format json_schema is not supported' } } }, reply('Here you go: ' + ANSWER)) });
  assert(calls.length === 2 && calls[1].body.response_format.type === 'json_object' && r2.fields.agentName, 'openai: without structured outputs, it asks for plain JSON and still checks the answer');
  const err = (status) => fakeFetch({ status, body: { error: { message: 'x' } } });
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: err(401) }), 'ai_auth', 'openai: a rejected key');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: err(404) }), 'ai_model', 'openai: an unknown model');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: err(429) }), 'ai_busy', 'openai: rate limited');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: fakeFetch(new TypeError('fetch failed')) }), 'ai_unreachable', 'openai: the gateway cannot be reached');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: fakeFetch(reply(ANSWER, { finish_reason: 'length' })) }), 'ai_incomplete', 'openai: a cut-off answer');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: fakeFetch(reply(ANSWER, { finish_reason: 'content_filter' })) }), 'ai_refused', 'openai: a filtered answer');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { fetch: fakeFetch(reply('no json here')) }), 'ai_bad_answer', 'openai: an unreadable answer');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, {}, { fetch: fakeFetch(reply(ANSWER)) }), 'ai_off', 'refused when not set up');
  await rejects(extractWithAi({ text: 'short', type: 'profile' }, env, { fetch: fakeFetch(reply(ANSWER)) }), 'too_little_text', 'refuses too little text');
  await rejects(extractWithAi({ text: 'word '.repeat(40000), type: 'profile' }, env, { fetch: fakeFetch(reply(ANSWER)) }), 'too_long', 'refuses a document over the limit instead of cutting it short');
}

// ======================================================================================== the model call: Claude API
{
  const env = { AI_EXTRACT_PROVIDER: 'anthropic', AI_EXTRACT_API_KEY: 'test-key' };
  assert(aiExtractEnabled(env) && !aiExtractEnabled({ AI_EXTRACT_PROVIDER: 'anthropic' }), 'anthropic: needs a key');
  const calls = [];
  const answer = (obj, extra = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }], ...extra });
  const fake = (res) => ({ messages: { create: async (p) => { calls.push({ path: 'messages', p }); return res; } }, beta: { messages: { create: async (p) => { calls.push({ path: 'beta', p }); return res; } } } });
  const good = fake(answer({ type: 'profile', fields: [{ name: 'agentName', value: 'Desert Test Agents LLC', quote: 'resident agent is Desert Test Agents LLC' }] }));
  const out = await extractWithAi({ text: LETTER, type: 'profile' }, env, { client: good });
  eq([out.fields.agentName?.value, out.model], ['Desert Test Agents LLC', DEFAULT_ANTHROPIC_MODEL], 'anthropic: the answer is checked; the default model');
  const p = calls[0].p;
  assert(calls[0].path === 'beta' && p.fallbacks === 'default' && p.output_config?.format?.type === 'json_schema' && p.output_config.effort === 'low' && !('thinking' in p), 'anthropic: structured output at low effort, server-side refusal fallback');
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { client: fake({ stop_reason: 'refusal', content: [] }) }), 'ai_refused', 'anthropic: a refusal is an error');
  const boom = { beta: { messages: { create: async () => { const e = new Error('x'); e.status = 401; throw e; } } } };
  await rejects(extractWithAi({ text: LETTER, type: 'profile' }, env, { client: boom }), 'ai_auth', 'anthropic: a rejected key');
}

// ======================================================================================== the route: editors only
{
  const ORIGIN = 'https://equity.example.test';
  const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN, AI_EXTRACT_MODEL: 'some-model', AI_EXTRACT_BASE_URL: 'http://gateway.test/v1', AI_EXTRACT_API_KEY: 'test-key' };
  const store = new MemoryAccountStore(); const NOW = Date.parse('2026-06-15T12:00:00Z');
  let sent = 0;
  const aiDeps = { fetch: async () => { sent++; return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ type: 'profile', fields: [] }) } }] }) }; } };
  const client = (e = env) => {
    const c = { cookie: '' };
    c.call = async (method, path, body) => {
      const h = {}; if (method !== 'GET') { h['content-type'] = 'application/json'; h.origin = ORIGIN; } if (c.cookie) h.cookie = 'account_session=' + c.cookie;
      const res = await handleAccount(new Request(ORIGIN + '/api/account' + path, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }), e, { store, now: NOW, aiDeps });
      const val = res.headers.get('set-cookie')?.match(/^account_session=([^;]*)/)?.[1]; if (val !== undefined) c.cookie = val;
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    return c;
  };
  const A = client(), V = client(), B = client();
  for (const [c, n] of [[A, 'alice'], [V, 'vera'], [B, 'bob']]) await c.call('POST', '/signup', { name: n, email: n + '@x.test', password: n + '-password-1' });
  const CO = (await A.call('POST', '/companies', { name: 'Acme, Inc.', data: emptyCompany('Acme, Inc.') })).body.company.id;
  await store.putMembership({ userId: (await store.getUserByEmail('vera@x.test')).id, companyId: CO, role: 'viewer', createdAt: NOW });
  eq((await A.call('GET', '/config')).body.aiExtract, true, 'config: tells the browser AI reading is available');
  eq((await client({ ...env, AI_EXTRACT_MODEL: '' }).call('GET', '/config')).body.aiExtract, false, 'config: not available without a model');
  let r = await A.call('POST', `/companies/${CO}/extract`, { text: LETTER, type: 'profile' });
  assert(r.status === 200 && r.body.type === 'profile' && sent === 1, 'route: an owner can read a document with AI');
  r = await V.call('POST', `/companies/${CO}/extract`, { text: LETTER, type: 'profile' }); assert(r.status === 403 && sent === 1, 'route: a viewer cannot');
  r = await B.call('POST', `/companies/${CO}/extract`, { text: LETTER, type: 'profile' }); assert(r.status === 404 && sent === 1, 'route: someone outside the company cannot');
  r = await client().call('POST', `/companies/${CO}/extract`, { text: LETTER }); assert(r.status === 401, 'route: signed out cannot');
  r = await A.call('POST', `/companies/${CO}/extract`, { type: 'profile' }); assert(r.status === 400, 'route: text is required');
}

// ======================================================================================== Fill from a document
{
  const CHARTER = `State of Delaware Secretary of State Division of Corporations FILED 10:15 AM 03/12/2024 File Number 0000001
CERTIFICATE OF INCORPORATION OF EXAMPLE TEST, INC.
FIRST: The name of this corporation is Example Test, Inc.
SECOND: The address of its registered office in the State of Delaware is 1209 Placeholder Street, in the City of Wilmington, County of New Castle, Delaware 19801. The name of its registered agent at such address is Sample Corporation Trust Company.
FOURTH: The total number of shares of stock which the Corporation is authorized to issue is 10,000,000 shares of Common Stock, par value $0.00001 per share.`;
  const a = analyzeDocument(CHARTER);
  eq([a.type, a.fields.agentName?.value, a.fields.agentAddress?.value], ['charter', 'Sample Corporation Trust Company', '1209 Placeholder Street, in the City of Wilmington, County of New Castle, Delaware 19801'], 'charter: the registered agent and an address that spells out the state');
  const ag = fillRows('agent', a.type, a.fields, { current: { name: '', address: '' }, companyState: 'Delaware' });
  eq(ag.map((r) => [r.input, r.on]), [['name', true], ['address', true]], 'fill agent form: both go in by default when the form is empty');
  const co = fillRows('company', a.type, a.fields, { current: { name: 'Example Test Inc', state: '', fileNumber: '9', incorporated: '', ein: '', address: '' }, companyState: 'Delaware' });
  const row = (rs, n) => rs.find((r) => r.input === n);
  assert(row(co, 'name').same && !row(co, 'name').on, 'fill company form: a name that matches is left alone');
  assert(row(co, 'state').on && row(co, 'incorporated').value === '2024-03-12', 'fill company form: state and incorporation date from a charter');
  assert(!row(co, 'fileNumber').on && /Replaces 9/.test(row(co, 'fileNumber').note), 'fill company form: a value that differs from the form starts unticked');
  assert(!row(co, 'phone') && !row(co, 'entityType'), 'fill company form: only inputs the form has and the document gives');
  // a California statement of information for a Delaware company
  const ca = { state: { value: 'California', snippet: 'State of California' }, fileNumber: { value: '5550001', snippet: 'Entity Number: 5550001' }, agentName: { value: 'Golden Test Agents Inc.', snippet: 'x' } };
  const r1 = fillRows('agent', 'annual_report', ca, { current: { name: '', address: '' }, companyState: 'Delaware' });
  assert(!r1[0].on && /filed in California/.test(r1[0].note), 'fill agent form: an agent from another state\'s report starts unticked, with the reason');
  const r2 = fillRows('company', 'annual_report', ca, { current: { state: '', fileNumber: '' }, companyState: 'Delaware' });
  assert(!row(r2, 'state') && !row(r2, 'fileNumber'), 'fill company form: another state\'s report gives neither the state nor its file number');
  const ein = fillRows('company', 'ein_notice', { ein: { value: '00-0000001', snippet: 'EIN 00-0000001' }, legalName: { value: 'Example Test, Inc.', snippet: 'x' } }, { current: { ein: '', name: '' } });
  assert(row(ein, 'ein').display === '••-•••0001' && row(ein, 'ein').value === '00-0000001' && row(ein, 'name').on, 'fill company form: the EIN goes in, shown masked');
  eq(fillRows('company', 'ein_notice', { ein: { value: '12345' } }, { current: { ein: '' } }), [], 'fill company form: a malformed EIN is not offered');
  eq(['Limited Liability Company', 'S corporation', 'Public Benefit Corporation', 'Corporation', 'Partnership'].map(entityTypeOption), ['LLC', 'S corporation', 'Public benefit corporation', 'C corporation', ''], 'entity type words map to the form options');
  const ai = fillRows('company', 'unknown', { state: { value: 'Nevada', snippet: 'Nevada', source: 'ai' } }, { current: { state: '' } });
  assert(row(ai, 'state')?.source === 'ai', 'fill company form: a state the AI read as the state of incorporation is offered, tagged AI');
}

// ======================================================================================== nothing is logged
{
  const src = ['aiFields.js', 'formFill.js', 'fillFromDoc.js', '../api/_lib/aiExtract.js'].map((f) => readFileSync(new URL('./' + f, import.meta.url), 'utf8')).join('\n');
  assert(!/console\.(log|info|debug|warn|error)/.test(src), 'the AI reading and form fill code never logs');
}

// ======================================================================================== links built with withQuery()
{
  // withQuery() already returns '#/page?…'; a second '#/' in front made "#/#/entity?edit=details", which the router read
  // as an unknown page and sent home (the Edit buttons on Company profile, Manage fundraise)
  const main = readFileSync(new URL('./main.js', import.meta.url), 'utf8');
  assert(/return '#\/' \+ base/.test(main) && !/#\/\$\{withQuery\(/.test(main), 'no link puts #/ in front of withQuery(), which already starts with #/');
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
