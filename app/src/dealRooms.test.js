// node src/dealRooms.test.js : deal rooms, mostly who can and cannot get a file. In-memory stores, or a throwaway
// Postgres database already migrated: DEAL_ROOM_TEST_DB=postgres://... node src/dealRooms.test.js
import { MemoryStore, PgStore } from '../api/_lib/portal/store.js';
import { MemoryAccountStore, PgAccountStore } from '../api/_lib/accounts/store.js';
import { handlePortal, _resetLimiter } from '../api/_lib/portal.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { holderRoute } from '../server/public-portal.mjs';
import { encryptBytes, loadKeys } from '../api/_lib/accounts/datakey.js';
import { roomFileType, taxFlag } from '../api/_lib/portal/rooms.js';
import { roomsHtml } from './portalView.js';
import { roomHtml } from './dealRooms.js';
let failed = 0;
const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? 'ok   ' : 'FAIL ') + msg + (ok ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)); if (!ok) failed++; };
const DB = process.env.DEAL_ROOM_TEST_DB, pgEnv = { PGSSLMODE: process.env.PGSSLMODE };
const store = DB ? await PgStore.connect(DB, pgEnv) : new MemoryStore(), accounts = DB ? await PgAccountStore.connect(DB, pgEnv) : new MemoryAccountStore();
const O = 'https://portal.test', PW = 'a-long-password', TOKEN = 'admin-token-0123456789';
const env = { PORTAL_ADMIN_TOKEN: TOKEN, PORTAL_URL: O, APP_ORIGIN: 'https://app.test', DATA_ENCRYPTION_KEY: 'ab'.repeat(32), SIGNUP: 'on' };
const box = []; let mail = async (m) => { box.push(m); };
const account = async (path, { body, cookie } = {}) => { const r = await handleAccount(new Request('https://app.test/api/account' + path, { method: 'POST', headers: { origin: 'https://app.test', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }), env, { store: accounts, accounts }); return { json: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const owner = async (email, company) => { const s = await account('/signup', { body: { name: 'Owner', email, password: 'owner-password-1' } }), c = await account('/companies', { cookie: s.cookie, body: { name: company, data: {} } }); return { cookie: s.cookie, companyId: c.json.company?.id || c.json.id }; };
const A = await owner('owner-a@x.test', 'Company A'), B = await owner('owner-b@x.test', 'Company B');
const call = async (path, { method, body, cookie, headers = {}, raw, e = env } = {}) => {
  method ||= body || raw ? 'POST' : 'GET';
  const r = await handlePortal(new Request(O + '/api/portal' + path, { method, headers: { origin: O, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ?? (body && JSON.stringify(body)) }), e, { store, accounts, notify: null, mail });
  const bytes = Buffer.from(await r.arrayBuffer()); let json = {}; try { json = JSON.parse(bytes); } catch { /* a file */ }
  return { status: r.status, json, bytes, headers: r.headers, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const admin = (who, path, o = {}) => call('/admin/rooms' + path, { ...o, cookie: who.cookie, headers: { 'x-company-id': who.companyId, ...(o.headers || {}) } });
const put = (who, room, bytes, name, folder = 'Corporate') => admin(who, `/${room}/files`, { raw: bytes, headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-folder': encodeURIComponent(folder) } });
const rooms = async (who) => (await admin(who, '')).json.rooms, view = async (cookie) => (await call('/me', { cookie })).json.rooms;
const tokenIn = (m) => m.text.match(/#invite=([A-Za-z0-9_-]+)/)?.[1], accept = async (token) => (await call('/invite/accept', { body: { token, password: PW } })).cookie;
const PDF = (x = '') => Buffer.from('%PDF-1.4\n' + x), zip = (x) => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from(x)]);
const now0 = Date.now();

// ---- what may go in
eq([roomFileType(PDF(), 'x'), roomFileType(zip('[Content_Types].xml'), 'Model.xlsx')?.endsWith('sheet'), roomFileType(Buffer.from('a,b\n1,2'), 'a.csv')], ['application/pdf', true, 'text/csv'], 'PDF, Excel and CSV are recognised');
eq([roomFileType(zip('[Content_Types].xml vbaProject.bin'), 'a.xlsx'), roomFileType(zip('evil'), 'a.docx'), roomFileType(zip('x'), 'a.zip'), roomFileType(Buffer.from('<html>'), 'a.html'), roomFileType(Buffer.from('MZ\0\0'), 'a.txt')], [null, null, null, null, null], 'macros, plain zips, web pages and programs are not');
eq([taxFlag({ type: 'ss4', text: 'x'.repeat(50) }), taxFlag({ type: 'rspa', text: 'Exhibit: election. Social Security No. 123-45-6789 and more text' }), taxFlag({ type: 'bylaws', text: '' }), taxFlag({ type: 'bylaws', text: 'These bylaws govern the corporation and its stockholders.' })], ['likely', 'likely', 'unread', ''], 'tax IDs are flagged by type and by text, and unread files are not called safe');

// ---- a room and its files
const R = (await admin(A, '', { body: { name: 'Seed round' } })).json.id, R2 = (await admin(A, '', { body: { name: 'Other room' } })).json.id;
eq((await rooms(A)).map(r => [r.name, r.folders.includes('Financials'), r.files.length, r.members.length]), [['Seed round', true, 0, 0], ['Other room', true, 0, 0]], 'a new room has folders, no files and nobody in it');
const f1 = (await put(A, R, PDF('one'), '../../a\u202e.pdf')).json.file, f2 = (await put(A, R, zip('[Content_Types].xml'), 'Model.xlsx', 'Financials')).json.file, other = (await put(A, R2, PDF('secret'), 'secret.pdf')).json.file;
eq([/[\\/\u202e]/.test(f1.filename), f2.filename, f2.folder], [false, 'Model.xlsx', 'Financials'], 'files keep a safe name and their folder');
eq([(await put(A, R, PDF(), 'a.pdf', 'Nope')).status, (await put(A, R, Buffer.from('<html>'), 'a.pdf')).json.error.code, (await put(A, 'room_missing', PDF(), 'a.pdf')).status], [400, 'unsupported_file', 404], 'a wrong folder, type or room is refused');
await admin(A, '/' + R, { body: { folder: 'Board' } }); await admin(A, '/' + R, { body: { folder: 'board' } }); eq((await rooms(A))[0].folders.filter(f => /board/i.test(f)), ['Board'], 'a folder is added once');
await admin(A, `/${R}/files/${f2.id}`, { body: { folder: 'Board' } }); eq((await rooms(A))[0].files.find(f => f.id === f2.id).folder, 'Board', 'a file can move');
eq((await admin(A, `/${R}/files/${f1.id}`)).bytes.toString(), PDF('one').toString(), 'the owner gets the exact bytes back');

// ---- from the company's documents
const keys = loadKeys(env), addDoc = (id, type, text) => accounts.putDocument({ id, companyId: A.companyId, size: 9, mime: 'application/pdf', createdAt: now0, updatedAt: now0, file: encryptBytes(keys, A.companyId, PDF(id), `doc:${id}:file`), rec: encryptBytes(keys, A.companyId, Buffer.from(JSON.stringify({ filename: id + '.pdf', type, typeLabel: type, text })), `doc:${id}:record`) });
await addDoc('doc_bylaws', 'bylaws', 'These bylaws govern the corporation and its stockholders.'); await addDoc('doc_ss4', 'ss4', 'Application for Employer Identification Number, form text.');
eq((await admin(A, `/${R}/documents`)).json.documents.map(d => [d.id, d.tax, d.here]).sort(), [['doc_bylaws', '', false], ['doc_ss4', 'likely', false]], 'company documents are listed with their warnings');
eq((await admin(A, `/${R}/documents`, { body: { documentId: 'doc_ss4', folder: 'Corporate' } })).json.error.code, 'tax_id', 'one that may show a tax ID needs a clear yes');
eq((await admin(A, `/${R}/documents`, { body: { documentId: 'doc_bylaws', folder: 'Corporate' } })).status, 200, 'a plain one is copied in'); await accounts.deleteDocument(A.companyId, 'doc_bylaws');
const copy = (await rooms(A))[0].files.find(f => f.filename === 'doc_bylaws.pdf'); eq((await admin(A, `/${R}/files/${copy.id}`)).bytes.toString(), PDF('doc_bylaws').toString(), 'and stays when the original is deleted');

// ---- inviting someone new
let inv = (await admin(A, `/${R}/members`, { body: { name: 'Ann Investor', email: ' Ann@Fund.test' } })).json;
eq([inv.emailed, inv.hasAccount, box.at(-1).to, /Seed round|one\.pdf|Model/.test(box.at(-1).subject + box.at(-1).text)], [true, false, 'ann@fund.test', false], 'a new person is emailed, without room or file names');
const ann = await accept(tokenIn(box.at(-1)));
eq((await view(ann)).map(r => [r.name, r.files.length, r.folders]), [['Seed round', 3, ['Corporate', 'Board']]], 'they see that room only, and no empty folders');
const get = (cookie, room, file, o = {}) => call(`/rooms/${room}/files/${file}`, { cookie, ...o });
let g = await get(ann, R, f1.id); eq([g.status, g.bytes.toString(), g.headers.get('content-disposition').startsWith('attachment'), g.headers.get('x-content-type-options'), g.headers.get('cache-control')], [200, PDF('one').toString(), true, 'nosniff', 'private, no-store'], 'and can download its files');
eq((await rooms(A))[0].events.map(e => [e.email, e.filename]), [['ann@fund.test', f1.filename]], 'which the owner can see'); eq((await rooms(A))[0].members.map(m => [m.name, m.signedUp, m.opened]), [['Ann Investor', true, 1]], 'next to their name');

// ---- everyone else
eq([(await get(ann, R2, other.id)).status, (await get(ann, R, other.id)).status, (await get(ann, R, 'rmf_nope')).status, (await get(ann, R, R)).status], [404, 404, 404, 404], 'not a file in another room, by either address');
eq([(await get('', R, f1.id)).status, (await get('', R, f1.id, { method: 'POST', body: {} })).status], [401, 404], 'not without signing in');
const counsel = await accept((await call('/guests', { cookie: A.cookie, headers: { 'x-company-id': A.companyId }, body: { name: 'Counsel', email: 'c@law.test' } })).json.token);
eq([(await view(counsel)), (await get(counsel, R, f1.id)).status], [[], 404], 'a contributor who was not invited sees nothing');
eq([(await admin(B, `/${R}/files/${f1.id}`)).status, (await admin(B, `/${R}`, { body: { name: 'x' } })).status, (await admin(B, `/${R}/members`, { body: { name: 'E', email: 'e@e.test' } })).status, (await rooms(B)).length], [404, 404, 404, 0], 'another company\'s owner cannot see or change it');
eq([(await call('/admin/rooms', { cookie: ann })).status, (await call('/admin/rooms', { headers: { authorization: 'Bearer ' + TOKEN } })).status], [401, 403], 'nor an investor, nor the shared admin token');
eq((await get(ann, R, f1.id, { e: { ...env, PORTAL_REQUIRE_TWO_STEP: '1' } })).status, 403, 'nor a member who has not set up two-step sign-in'); eq((await call('/me', { cookie: ann, e: { ...env, PORTAL_REQUIRE_TWO_STEP: '1' } })).json.rooms, undefined, 'who is not even told the room exists');

// ---- someone who already has an account
const n = box.length; inv = (await admin(A, `/${R}/members`, { body: { name: 'Counsel', email: 'c@law.test' } })).json;
eq([inv.hasAccount, tokenIn(box.at(-1)), box.length - n, (await view(counsel)).length, (await call('/login', { body: { email: 'c@law.test', password: PW } })).status], [true, undefined, 1, 1, 200], 'keeps their password and session, gets no invitation link, and sees the room at once');
await Promise.all([1, 2, 3].map(() => admin(A, `/${R}/members`, { body: { name: 'Counsel', email: 'c@law.test' } }))); eq((await rooms(A))[0].members.filter(m => m.email === 'c@law.test').length, 1, 'inviting twice does not list them twice');
await admin(A, `/${R}/members`, { body: { name: 'Holder', email: 'h1@x.test', holderId: 'h1' } }); const h1 = await accept(tokenIn(box.at(-1)));
eq([(await call('/me', { cookie: h1 })).json.guest || false, (await view(h1)).length], [false, 1], 'a stakeholder keeps their own identity');

// ---- taking it away
const member = async (email) => (await rooms(A))[0].members.find(m => m.email === email)?.id;
await admin(A, `/${R}/members/${await member('c@law.test')}/end`, { body: {} }); eq([(await view(counsel)), (await get(counsel, R, f1.id)).status, (await call('/me', { cookie: counsel })).status], [[], 404, 200], 'ending access closes the room but not their account');
await admin(A, '/' + R, { body: { closed: true } }); eq([(await view(ann)), (await get(ann, R, f1.id)).status, (await admin(A, `/${R}/members`, { body: { name: 'Z', email: 'z@z.test' } })).status], [[], 404, 409], 'closing the room shuts everyone out');
await admin(A, '/' + R, { body: { closed: false } }); eq((await get(ann, R, f1.id)).status, 200, 'reopening lets the same people back');
await admin(A, `/${R}/files/${f1.id}`, { body: { remove: true } }); eq([(await get(ann, R, f1.id)).status, (await admin(A, `/${R}/files/${f1.id}`)).status, (await accounts.getRoomItem(A.companyId, f1.id)).file, (await rooms(A))[0].events.length], [404, 404, null, 2], 'a removed file is really gone, and the history stays');
const annId = (await store.get('accounts', 'ann@fund.test')).holderId;
await call('/revoke', { cookie: A.cookie, headers: { 'x-company-id': A.companyId }, body: { holderId: annId } }); eq([(await call('/me', { cookie: ann })).status, await member('ann@fund.test')], [401, undefined], 'removing portal access takes them out of the room');
const back = await accept((await call('/guests', { cookie: A.cookie, headers: { 'x-company-id': A.companyId }, body: { name: 'Ann', email: 'ann@fund.test' } })).json.token); eq(await view(back), [], 'and inviting them again later does not bring it back');

// ---- email trouble, expiry, pages
mail = async () => { throw new Error('down'); }; const ce = console.error; console.error = () => {}; inv = (await admin(A, `/${R}/members`, { body: { name: 'Dee', email: 'dee@fund.test' } })).json; console.error = ce; mail = async (m) => { box.push(m); };
eq([inv.emailed, /#invite=/.test(inv.link)], [false, true], 'when email fails the owner gets the link to send');
const deeId = (await accounts.listRoomItems(A.companyId, { kind: 'member' })).at(-1).personId; for (const i of await store.list('invites', { holderId: deeId })) await store.del('invites', i.key);
await admin(A, `/${R}/members`, { body: { name: 'Dee', email: 'dee@fund.test' } }); const dee = await accept(tokenIn(box.at(-1))); eq([(await view(dee)).length, (await rooms(A))[0].members.filter(m => m.email === 'dee@fund.test').length], [1, 1], 'a new link after the old one is swept still opens the room');
eq([holderRoute('GET', `/rooms/${R}/files/${f1.id}`), holderRoute('POST', `/rooms/${R}/files/${f1.id}`), holderRoute('GET', '/admin/rooms'), holderRoute('POST', '/admin/rooms'), holderRoute('GET', `/admin/rooms/${R}/files/${f1.id}`), holderRoute('POST', `/admin/rooms/${R}/members`)], [true, false, false, false, false, false], 'the public address has the download and none of the owner\'s routes');
const evil = '<img src=x>'; eq([roomsHtml({ rooms: [{ id: 'r', name: evil, folders: [evil], files: [{ id: 'f', filename: evil, folder: evil, size: 1, addedAt: 1 }] }] }), roomHtml({ name: evil, folders: [evil], files: [{ id: 'f', filename: evil, folder: evil, size: 1 }], members: [{ id: 'm', name: evil, email: evil }], events: [{ name: evil, email: evil, filename: evil, at: 1 }] })].some(h => h.includes(evil)), false, 'names are escaped on both pages');
if (DB) { await store.pool.end(); await accounts.pool.end(); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
