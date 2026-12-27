// @ts-check
// What the server refuses or gives up on: oversized bodies, stalled downloads, another company's documents, and
// company data with markup where an id, a date or an amount belongs. The real server is started once, on the built app.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCapped, readText } from '../api/_lib/requestBody.js';
import { _inPieces, handlePackagePublic, _resetPublicLimits } from '../api/_lib/packagesPublic.js';
import { sendResponse } from '../api/_lib/bridge.js';
import { handlePortal } from '../api/_lib/portal.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { MemoryStore } from '../api/_lib/portal/store.js';
import { MemorySigningStore } from '../api/_lib/signing/store.js';
import { recordCreated } from '../api/_lib/signing/service.js';
import { createShare, putShareFile } from '../api/_lib/accounts/packageShares.js';
import { loadKeys } from '../api/_lib/accounts/datakey.js';
import * as portal from '../api/_lib/portal/service.js';
import { extractWithAi } from '../api/_lib/aiExtract.js';
import { checkNewCompany, checkSave } from './ledgerCheck.js';
import { markedFields } from './plainValues.js';
import { ocfToLedger } from './ocfImport.js';
import { prefixOf } from './currency.js';
import { prepareText, MAX_AI_TEXT } from './aiFields.js';
import { asserter, company, tx } from './testCompany.js';

const check = asserter();
const same = (/** @type {any} */ got, /** @type {any} */ want, /** @type {string} */ message) => (
  check(JSON.stringify(got) === JSON.stringify(want), `${message} (${JSON.stringify(got)})`)
);
const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), NODE_ENV: 'test' };

// ---------- request bodies ----------
{
  let sent = 0;
  const endless = () => new Request('https://x.test/', /** @type {any} */ ({
    method: 'POST',
    duplex: 'half',
    body: new ReadableStream({
      pull(c) {
        sent += 65536;
        c.enqueue(new Uint8Array(65536));
      },
    }),
  }));
  const code = await readCapped(endless(), 1024 * 1024).catch((e) => [e.status, e.code]);
  same([code, sent < 2 * 1024 * 1024], [[413, 'payload_too_large'], true],
    'a body without a length is read up to the limit and no further');
  same(await readText(new Request('https://x.test/', { method: 'POST', body: 'é' })), 'é',
    'text within the limit is read whole');
}

// ---------- downloads ----------
{
  let done = 0;
  const pieces = (/** @type {number} */ n, /** @type {any} */ times = undefined) => (
    _inPieces(Buffer.alloc(n, 7), () => { done++; }, times)
  );
  same([(await new Response(pieces(200000)).arrayBuffer()).byteLength, done], [200000, 1],
    'a shared file arrives whole and gives its place back');
  const reader = pieces(200000).getReader();
  await reader.read();
  await reader.cancel();
  same(done, 2, 'so does one the visitor leaves');
  const stalled = pieces(500000, { stallMs: 20 }).getReader();
  await stalled.read();
  await new Promise((r) => { setTimeout(r, 60); });
  same(done, 3, 'and one that is not being taken');
}
{
  const store = new MemoryAccountStore();
  const keys = loadKeys(env);
  /** @type {any} */ (store.d.users).u = { id: 'u', email: 'ada@example.test', name: 'Ada' };
  await store.insertCompany({ id: 'co_1', name: 'Acme Test Inc.', createdAt: 1 },
    { userId: 'u', companyId: 'co_1', role: 'owner' });
  const auth = { user: { id: 'u' } };
  const now = Date.now();
  const made = await createShare(store, keys, auth, 'co_1', {
    packageId: 'p1',
    recipientName: 'Bo',
    meta: { packageName: 'P', companyName: 'A', zipName: 'p.zip', files: [] },
  }, now);
  await putShareFile(store, keys, auth, 'co_1', made.share.id,
    Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(300000)]), now);
  _resetPublicLimits();
  const get = (/** @type {string} */ ip, method = 'GET') => handlePackagePublic(
    new Request(`https://x.test/p/${made.token}/download`, { method, headers: { 'x-forwarded-for': ip } }),
    env, /** @type {any} */ ({ store, now }),
  );
  /** @type {any[]} */
  const open = [];
  for (const ip of ['1', '1', '1', '2', '2', '3']) open.push(await get(ip));
  same(open.map((r) => r.status), [200, 200, 503, 200, 200, 503],
    'two downloads for one address and four in all are sent at once');
  same(open[2].headers.get('retry-after'), '60', 'the others are told when to come back');
  same((await get('4', 'HEAD')).status, 200, 'asking about a file takes no place');
  for (const r of open) await r.body?.cancel();
  same((await get('1')).status, 200, 'and places come free again');
}
{
  const server = http.createServer((req, res) => {
    let n = 0;
    sendResponse(res, new Response(new ReadableStream({
      pull(c) {
        if (n++ > 2) c.error(new Error('the source stopped'));
        else c.enqueue(new Uint8Array(1000));
      },
    }), { headers: { 'content-length': '9000' } }));
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', /** @type {any} */ (r)); });
  const url = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/`;
  const error = console.error;
  console.error = () => {};
  const read = () => fetch(url).then((r) => r.arrayBuffer()).then(() => 'whole', () => 'broken');
  const got = [await read(), await read()];
  console.error = error;
  same(got, ['broken', 'broken'], 'a download whose source stops is cut, and the server goes on');
  server.close();
}

// ---------- another company's documents ----------
{
  const store = new MemoryStore();
  const accounts = new MemoryAccountStore();
  const signing = new MemorySigningStore();
  const now = Date.now();
  const companies = /** @type {any} */ (accounts.d.companies);
  for (const id of ['coA', 'coB']) companies[id] = { id, name: id, createdAt: 1 };
  /** @type {string[]} */
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    calls.push(String(u));
    return Response.json({ url: 'https://sign.test/embed/x' });
  };
  const e = { ...env, PORTAL_URL: 'https://portal.test', APP_ORIGIN: 'https://portal.test',
    SIGNUDOC_URL: 'https://sign.test', SIGNUDOC_API_KEY: 'k' };
  await recordCreated(signing,
    { id: 'env_1', status: 'sent', signers: [{ id: 's1', email: 'ada@a.test', status: 'pending' }] },
    { companyId: 'coA', docRef: 'grant:g1', createdBy: 'u', now });
  const signIn = async (/** @type {string} */ companyId, /** @type {string} */ holderId) => {
    const scope = { companyId, defaultCompanyId: 'coA' };
    const email = holderId + '@x.test';
    const snapshot = {
      holder: { id: holderId, name: holderId },
      awards: [],
      signatures: [{ envelopeId: 'env_1', status: 'sent', signers: [{ id: 's1', mine: true, status: 'pending' }] }],
    };
    await portal.publishSnapshots(store, [{ holderId, snapshot }], now, scope);
    const { token } = await portal.createInvite(store, { holderId, email, name: holderId }, now, scope);
    const accepted = await portal.acceptInvite(store, { token, password: 'a-long-password' }, now);
    return /** @type {any} */ (accepted).sessionId;
  };
  const ask = async (
    /** @type {string} */ session,
    /** @type {string} */ path,
    /** @type {object | undefined} */ body = undefined,
  ) => {
    const req = new Request('https://portal.test/api/portal/sign/envelopes/env_1' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        origin: 'https://portal.test', cookie: 'portal_session=' + session, 'content-type': 'application/json',
      },
      body: body && JSON.stringify(body),
    });
    const deps = /** @type {any} */ ({ store, accounts, signing, now, notify: null, mail: null });
    return (await handlePortal(req, e, deps)).status;
  };
  const error = console.error;
  console.error = () => {};
  const [ada, zed] = [await signIn('coA', 'ada'), await signIn('coB', 'zed')];
  const other = [await ask(zed, '/embed-link', { signerId: 's1' }), await ask(zed, '/files/signed'), calls.length];
  const own = await ask(ada, '/embed-link', { signerId: 's1' });
  console.error = error;
  same(other, [403, 403, 0], "a page naming another company's envelope opens nothing");
  same(own, 200, 'its own signer still signs');
  globalThis.fetch = real;
}

// ---------- company data ----------
{
  const bad = '"><b>x</b>';
  const entry = tx('t1', 'issue', '2024-01-01', { holderId: 'ada', classId: 'common', shares: 10, price: 1 });
  const base = company({ ledger: [entry] });
  const change = (/** @type {(c: any) => void} */ fn) => {
    const c = structuredClone(base);
    fn(c);
    return c;
  };
  /** @type {Record<string, (c: any) => void>} */
  const spoiled = {
    'a holder id': (c) => { c.stakeholders[0].id = bad; }, 'a reference': (c) => { c.pools[0].classId = bad; },
    'a date': (c) => { c.company.incorporated = bad; }, 'an amount': (c) => { c.classes[0].authorized = bad; },
    'a currency': (c) => { c.company.currency = bad; }, 'a list keyed by id': (c) => { c.custom = { [bad]: 1 }; },
    'a deep file': (c) => {
      /** @type {any} */
      let x = c.custom = {};
      for (let i = 0; i < 100; i++) x = x.a = {};
    },
  };
  for (const [what, fn] of Object.entries(spoiled)) {
    same([checkSave(base, change(fn)).length > 0, checkNewCompany(change(fn)).length > 0], [true, true],
      `${what} with markup is refused, in a save and in a new company`);
    const old = change(fn);
    same(checkSave(old, structuredClone(old)), [], `${what} already saved does not stop the next save`);
  }
  const typed = change((c) => {
    c.stakeholders[0].name = 'O\'Neil & "Sons" <x>';
    c.stakeholders[0].extra = { 'Size "M"': '<5' };
    c.stakeholders[0].employeeId = 'E"1';
    c.company.address = '1 "A" St';
  });
  same([checkSave(base, typed), checkNewCompany(typed)], [[], []], 'text people type may hold anything');
  same(markedFields(null, { ledger: [{ id: 'a' }] }), [], 'plain data has nothing marked');
  const savedReport = { name: "O'Neil", filters: [{ field: 'holder', op: 'eq', value: "O'Neil <b>" }] };
  same(markedFields(null, { stakeholders: [{ name: "O'Neil" }], customReports: [savedReport] }), [],
    'names and the value of a report filter are typed text');
}
{
  const bad = '"><b>x</b>';
  const id = (/** @type {number} */ n) => bad + n;
  const files = [
    {
      file_type: 'OCF_MANIFEST_FILE',
      ocf_version: '1.0.0',
      issuer: { object_type: 'ISSUER', id: id(0), legal_name: 'Acme' },
    },
    {
      file_type: 'OCF_STAKEHOLDERS_FILE',
      items: [{ object_type: 'STAKEHOLDER', id: id(1), name: { legal_name: 'Ada' }, stakeholder_type: 'INDIVIDUAL' }],
    },
    {
      file_type: 'OCF_STOCK_CLASSES_FILE',
      items: [{
        object_type: 'STOCK_CLASS', id: id(2), name: 'Common', class_type: 'COMMON', default_id_prefix: 'CS-',
        initial_shares_authorized: '1000', votes_per_share: 1, seniority: '1',
      }],
    },
    {
      file_type: 'OCF_TRANSACTIONS_FILE',
      items: [{
        object_type: 'TX_STOCK_ISSUANCE', id: id(3), security_id: id(4), date: '2024-01-01', custom_id: 'CS-1',
        stakeholder_id: id(1), stock_class_id: id(2), share_price: { amount: '1', currency: 'USD' }, quantity: '10',
        security_law_exemptions: [], stock_legend_ids: [],
      }],
    },
  ];
  const { draft } = ocfToLedger(Object.fromEntries(files.map((json, i) => [`f${i}.ocf.json`, json])));
  const text = JSON.stringify(draft);
  check(!text.includes('<b>') && /"holderId":"item\d+"/.test(text),
    'an import gives odd ids new ones and keeps the references together');
}
same([prefixOf('USD'), prefixOf('CHF'), prefixOf('<b>')], ['$', 'CHF ', '? '],
  'only a currency code is written before an amount');

// ---------- text for the AI reader ----------
{
  const at = performance.now();
  for (const unit of ['1, ', ' ', ' \n', '1,000', '000,', '$0', 'a- ', '1 ']) {
    prepareText('1,' + unit.repeat((4 * MAX_AI_TEXT) / unit.length) + 'x');
  }
  check(performance.now() - at < 8000, 'the longest text accepted is cleaned quickly whatever it holds');
  const ai = { AI_EXTRACT_PROVIDER: 'openai', AI_EXTRACT_MODEL: 'm', AI_EXTRACT_BASE_URL: 'http://127.0.0.1:9/v1' };
  const refused = extractWithAi({ text: ' '.repeat(4 * MAX_AI_TEXT + 1), type: 'charter' }, ai,
    { fetch: () => { throw new Error('not reached'); } });
  same(await refused.catch((e) => e.status), 413, 'a longer one is refused');
}

// ---------- the real server ----------
{
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'el-serve-'));
  const probe = createServer();
  await new Promise((r) => { probe.listen(0, '127.0.0.1', /** @type {any} */ (r)); });
  const { port } = /** @type {any} */ (probe.address());
  await new Promise((r) => { probe.close(r); });
  const child = spawn(process.execPath, [join(root, 'server/serve.mjs')], {
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      DATA_ENCRYPTION_KEY: env.DATA_ENCRYPTION_KEY,
      APP_ORIGIN: 'https://app.test',
      PORTAL_ALLOW_FILE_STORE: '1',
      PORTAL_DATA_FILE: join(dir, 'p.json'),
      ACCOUNT_DATA_FILE: join(dir, 'a.json'),
      SIGNING_DATA_FILE: join(dir, 's.json'),
    },
  });
  const url = `http://127.0.0.1:${port}`;
  try {
    /** @type {any} */
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      page = await fetch(url).catch(() => new Promise((r) => { setTimeout(r, 100); }));
    }
    const policy = page.headers.get('content-security-policy') || '';
    const html = await page.text();
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const hash = (/** @type {string} */ s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
    check(inline.length > 0 && inline.every((s) => policy.includes(hash(s))),
      'the page policy names the scripts inside the page');
    check(policy.includes(hash('print()')) && !policy.includes("'unsafe-inline'") && !policy.includes("'unsafe-eval'"),
      'and the Print button, and lets no other inline script run');
    for (const name of ['docs.js', 'docxHtml.js']) {
      check(readFileSync(join(root, 'src', name), 'utf8').includes('onclick="print()"'),
        `${name} still has the button the policy names`);
    }
    const big = await fetch(url + '/api/account/login', {
      method: 'POST',
      headers: { origin: 'https://app.test', 'content-type': 'application/json' },
      body: 'x'.repeat(7 * 1024 * 1024),
    }).then((r) => r.status);
    same(big, 413, 'a request that is too large gets an answer');
    const asset = readdirSync(join(root, 'dist/assets')).find((f) => /^main-.*\.js$/.test(f));
    const files = () => readdirSync(`/proc/${child.pid}/fd`).length;
    if (process.platform === 'linux') {
      const before = files();
      const breakOff = () => new Promise((r) => {
        const q = http.get(`${url}/assets/${asset}`, { agent: false }, (res) => {
          res.destroy();
          r(undefined);
        });
        q.on('error', r);
      });
      for (let round = 0; round < 6; round++) await Promise.all(Array.from({ length: 10 }, breakOff));
      for (let i = 0; i < 40 && files() > before + 5; i++) await new Promise((r) => { setTimeout(r, 50); });
      check(files() <= before + 5, `sixty broken-off downloads leave no file open (${before} -> ${files()})`);
    }
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}
