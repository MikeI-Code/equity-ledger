// node src/notify.test.js : notification emails: who gets them, what they leave out, and that they never break the action.
import { MemoryStore } from '../api/_lib/portal/store.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handlePortal } from '../api/_lib/portal.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { createNotifier } from '../api/_lib/notify.js';
import { emailConfig, sendEmail, signedHeaders } from '../api/_lib/email.js';
let failed = 0;
const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? 'ok   ' : 'FAIL ') + msg + (ok ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)); if (!ok) failed++; };
const O = 'https://portal.test', AP = 'https://app.test';
const env = { PORTAL_ADMIN_TOKEN: 'admin-token-0123456789', PORTAL_URL: O, APP_ORIGIN: AP, DATA_ENCRYPTION_KEY: 'ab'.repeat(32), SIGNUP: 'on' };
const store = new MemoryStore(), accounts = new MemoryAccountStore(), sent = [], logs = []; let broken = false;
const notify = createNotifier(env, { holdMs: 1e6, log: (...a) => logs.push(a.join(' ')), send: async (m) => { if (broken) throw new Error('mail is down'); sent.push(m); } });
const take = async () => { await notify.flush(); return sent.splice(0); };
const account = async (path, body, cookie) => { const r = await handleAccount(new Request(AP + '/api/account' + path, { method: 'POST', headers: { origin: AP, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }), env, { store: accounts }); return { json: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const su = await account('/signup', { name: 'Owner', email: 'owner@x.test', password: 'owner-password-1' }), co = await account('/companies', { name: 'Test Co', data: {} }, su.cookie), companyId = co.json.company?.id || co.json.id;
await account('/signup', { name: 'Viewer', email: 'viewer@x.test', password: 'owner-password-1' });
await accounts.putMembership({ userId: Object.values(accounts.d.users).find(u => u.email === 'viewer@x.test').id, companyId, role: 'viewer', createdAt: Date.now() });
const call = async (path, { body, cookie, headers = {}, raw } = {}) => { const r = await handlePortal(new Request(O + '/api/portal' + path, { method: 'POST', headers: { origin: O, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ?? JSON.stringify(body) }), env, { store, accounts, notify }); return { status: r.status, json: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const admin = (path, body) => call(path, { body, cookie: su.cookie, headers: { 'x-company-id': companyId } });
const join = async (path, body) => (await call('/invite/accept', { body: { token: (await admin(path, body)).json.token, password: 'a-long-password' } })).cookie;
await admin('/publish', { snapshots: [{ holderId: 'h1', snapshot: { holder: { id: 'h1', name: 'Holder One' }, awards: [{ id: 'g1', label: 'ES-1', type: 'NSO', exercisable: 100, canRequestExercise: true, strike: 1.23 }], signatures: [] } }] });
const guest = await join('/guests', { name: 'Test Counsel', email: 'counsel@law.test' }), h1 = await join('/invites', { holderId: 'h1', email: 'h1@x.test', name: 'Holder One' });
const upload = (name) => call('/uploads', { cookie: guest, raw: Buffer.from('%PDF-1.4\n' + name), headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-note': encodeURIComponent('Private note') } });

const a = await upload('Secret merger.pdf'), b = await upload('Second.pdf'); eq([a.status, b.status], [200, 200], 'two files sent in');
let m = await take(); eq(m.map(x => x.to), ['owner@x.test'], 'one email for both, to the owner and not to a viewer');
eq([m[0].subject, m[0].text.includes(AP + '/#/documents')], ['Test Counsel sent 2 documents', true], 'it says who, how many and where to look');
eq(/merger|Second|Private/.test(JSON.stringify(m)), false, 'and leaves out file names and notes');
const d1 = await admin(`/admin/uploads/${a.json.upload.id}/decide`, { decision: 'accepted' }), d2 = await admin(`/admin/uploads/${b.json.upload.id}/decide`, { decision: 'declined', note: 'Wrong version' });
eq([d1.status, d2.status, 'email' in d1.json], [200, 200, false], 'reviewed; the answer keeps its shape'); m = await take();
eq([m.length, m[0].to, /1 document accepted, 1 document declined/.test(m[0].text), m[0].text.includes(O), /Wrong|merger|app\.test/.test(m[0].text)], [1, 'counsel@law.test', true, true, false], 'the sender gets one email with the outcome, pointing at the portal');
const rq = await call('/requests', { cookie: h1, body: { grantId: 'g1', shares: 40 } }); eq(rq.status, 200, 'a holder asks to exercise'); m = await take();
eq([m.length, m[0]?.to, m[0]?.subject, /40|1\.23|ES-1/.test(m[0]?.text)], [1, 'owner@x.test', 'Holder One asked to exercise', false], 'the owner is told, without numbers');
eq((await admin(`/requests/${rq.json.request.id}/decide`, { decision: 'declined' })).status, 200, 'answered'); m = await take(); eq([m.length, m[0]?.to], [1, 'h1@x.test'], 'the holder is told');
broken = true; eq((await upload('y')).status, 200, 'the upload works while email is down'); await notify.flush(); eq([logs.length, /mail is down/.test(logs[0]), /@/.test(logs[0])], [1, true, false], 'the failure is logged without an address'); broken = false;
eq((await call('/uploads', { cookie: guest, raw: Buffer.from('nope'), headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'a.pdf' } })).status, 400, 'a refused file'); eq((await take()).length, 0, 'sends nothing');

// ---- reminders (reminders.js decides when; here is what they say)
await notify.remind('election', 'owner@x.test', { who: 'Holder\nOne', company: 'Test Co', date: '2027-03-31' }); m = sent.splice(0);
eq([m[0].subject, m[0].text.includes("by 2027-03-31. That date can't be extended."), m[0].text.includes(AP + '/#/manage?tab=83b')], ['83(b) election for Holder One: mail by 2027-03-31', true, true], 'a reminder goes at once, with the date and a link');
broken = true; eq(await notify.remind('ready', 'owner@x.test', {}).catch((e) => e.message), 'mail is down', 'and its failure reaches the caller'); broken = false;

// ---- the sender
eq([createNotifier({}), emailConfig({ EMAIL_FROM: 'a@b.test' })], [null, null], 'email is off until it is fully set up');
const hd = signedHeaders({ host: 'email.us-east-1.amazonaws.com', path: '/v2/email/outbound-emails', body: '{}', region: 'us-east-1', id: 'ID', secret: 'SECRET' }, Date.UTC(2026, 0, 2, 3, 4, 5));
eq([hd['x-amz-date'], /^AWS4-HMAC-SHA256 Credential=ID\/20260102\/us-east-1\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/.test(hd.authorization), JSON.stringify(hd).includes('SECRET')], ['20260102T030405Z', true, false], 'the request has the shape AWS asks for, without the secret in it');
const cfg = emailConfig({ EMAIL_FROM: 'ledger@b.test', SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'ID', SES_SECRET_ACCESS_KEY: 'S', EMAIL_REPLY_TO: 'me@b.test' }); let got;
await sendEmail(cfg, { to: 'x@y.test', subject: 'Hi\r\nBcc: evil@z.test', text: 'T' }, { fetch: async (u, o) => { got = { u, ...JSON.parse(o.body) }; return new Response('{}'); } });
eq([got.u, got.Destination, got.ReplyToAddresses, got.Content.Simple.Subject.Data], ['https://email.us-east-1.amazonaws.com/v2/email/outbound-emails', { ToAddresses: ['x@y.test'] }, ['me@b.test'], 'Hi Bcc: evil@z.test'], 'one recipient, and a subject cannot add headers');
eq(await sendEmail(cfg, { to: 'x@y.test', subject: 'a', text: 'b' }, { fetch: async () => new Response('Address x@y.test is bad', { status: 400 }) }).catch(e => e.message), 'SES answered 400 Address (address) is bad', 'an SES refusal is reported without the address');
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
