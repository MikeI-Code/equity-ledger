// node src/signhelp.test.js : pure helpers behind the in-app signing UI (status pills, live merge, backoff,
// timeline, row actions, frame messages, doc references, server -> SignuDoc conversion and board-consent effect).
import * as h from './signhelp.js';
import { applySignuDoc } from './esign.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const sg = (id, status, extra = {}) => ({ id, name: id.toUpperCase(), email: id + '@x.test', status, viewedAt: null, signedAt: null, declinedAt: null, ...extra });
const env = (over = {}) => ({ id: 'e1', docRef: 'template:d1:nda', title: 'NDA', status: 'sent', final: false, signers: [sg('a', 'notified'), sg('b', 'pending')], createdAt: 1000, updatedAt: 1000, completedAt: null, ...over });

// ---- doc refs ----
assert(h.docRef('safe', 's1', 's1') === 'safe:s1', 'docRef: doc id left out when it is the record id');
assert(h.docRef('template', 'nda', 'd1') === 'template:d1:nda', 'docRef: record id then doc id');
assert(h.docRef('packet', 'rspa', 'p1') === 'packet:p1:rspa' && h.docRef('consent', 'consent', 'c9') === 'consent:c9:consent', 'docRef for packets and consents');
assert(JSON.stringify(h.parseDocRef('template:d1:nda')) === '{"kind":"template","recordId":"d1","docId":"nda"}' && h.parseDocRef('safe:s1').docId === 's1' && h.parseDocRef('') === null, 'parseDocRef round trip');

// ---- pills ----
assert(h.pillState(null).label === 'Not sent', 'pill: no envelope');
assert(h.pillState(env()).label === 'Out for signature' && h.pillState(env()).status === 'sent', 'pill: sent');
assert(h.pillState(env({ signers: [sg('a', 'notified', { viewedAt: 5 }), sg('b', 'pending')] })).status === 'viewed', 'pill: viewed');
assert(h.pillState(env({ signers: [sg('a', 'signed'), sg('b', 'notified')] })).label === 'Signed 1 of 2', 'pill: partly signed');
assert(h.pillState(env({ status: 'completed' })).status === 'signed' && h.pillState(env({ status: 'completed' })).label === 'Signed', 'pill: completed shows as signed');
assert(['declined', 'voided', 'expired'].every(s => h.pillState(env({ status: s })).status === s), 'pill: declined, voided, expired');

// ---- latest / lists ----
const list = [env({ id: 'old', status: 'voided', updatedAt: 10 }), env({ id: 'new', updatedAt: 20 }), env({ id: 'other', docRef: 'safe:s1', updatedAt: 30 })];
assert(h.latestFor(h.forDocRef(list, 'template:d1:nda')).id === 'new', 'latestFor: a newer send replaces a voided one');
assert(h.latestFor([]) === null, 'latestFor: empty');

// ---- merge ----
const map = new Map();
let r = h.mergeEnvelopes(map, [env({ updatedAt: 5 })]);
assert(r.changed.length === 1 && !r.changed[0].prev && map.size === 1, 'merge: new envelope');
r = h.mergeEnvelopes(map, [env({ updatedAt: 5 })]);
assert(r.changed.length === 0, 'merge: identical copy is not a change');
r = h.mergeEnvelopes(map, [env({ updatedAt: 3, status: 'draft' })]);
assert(r.changed.length === 0 && map.get('e1').status === 'sent', 'merge: an older copy never replaces a newer one');
r = h.mergeEnvelopes(map, [env({ updatedAt: 9, signers: [sg('a', 'signed', { signedAt: 8 }), sg('b', 'notified')] })]);
assert(r.changed.length === 1 && r.changed[0].prev.updatedAt === 5, 'merge: newer copy replaces and reports prev');
assert(h.announcements(r.changed).join() === 'A signed "NDA"', 'announcements: a signer signed');
const done = h.mergeEnvelopes(map, [env({ updatedAt: 12, status: 'completed', completedAt: 12, signers: [sg('a', 'signed'), sg('b', 'signed')] })]);
assert(h.announcements(done.changed).join() === '"NDA" is fully signed', 'announcements: completion replaces the per-signer line');
assert(h.announcements([{ prev: env(), next: env({ status: 'declined', signers: [sg('a', 'declined'), sg('b', 'pending')] }) }])[0] === 'A declined "NDA"', 'announcements: declined');
assert(h.announcements([{ prev: env(), next: env({ updatedAt: 2 }) }]).length === 0, 'announcements: nothing for a quiet change');

// ---- backoff ----
assert(h.backoffMs(0) === 0, 'backoff: no failures polls again at once');
assert([1, 2, 3, 4].map(h.backoffMs).join() === '2000,4000,8000,16000', 'backoff: doubles');
assert(h.backoffMs(50) === 60000 && h.backoffMs(6) === 60000, 'backoff: capped at 60 s');
assert(h.isFatalStatus(401) && h.isFatalStatus(503) && !h.isFatalStatus(500) && !h.isFatalStatus(502), 'fatal statuses stop the loop, 5xx retries');

// ---- timeline ----
const tl = h.timeline(env({ createdAt: 10, status: 'completed', completedAt: 90, signers: [sg('a', 'signed', { viewedAt: 20, signedAt: 30 }), sg('b', 'signed', { viewedAt: 40, signedAt: 80 })] }));
assert(tl.map(x => x.kind).join() === 'sent,viewed,signed,viewed,signed,completed', 'timeline: ordered events');
assert(tl.every((x, i) => i === 0 || tl[i - 1].at <= x.at), 'timeline: oldest first');
assert(h.timeline(env({ createdAt: 10, status: 'voided', updatedAt: 50 })).pop().text === 'Voided', 'timeline: voided');
assert(h.signerLabel(sg('a', 'notified')) === 'Sent' && h.signerLabel(sg('a', 'pending')) === 'Waiting' && h.signerLabel(sg('a', 'notified', { viewedAt: 1 })) === 'Viewed', 'signer labels');

// ---- actions ----
const acts = (e, o) => h.availableActions(e, o).join();
assert(acts(env(), { canWrite: true }) === 'status,remind,void', 'actions: admin on an email envelope');
assert(acts(env(), { canWrite: true, embedded: true }) === 'status,embed,void', 'actions: embedded has Sign here and no Remind');
assert(acts(env(), { canWrite: false }) === 'status', 'actions: viewer sees status only');
assert(acts(env({ status: 'completed' }), { canWrite: false }) === 'status,download,certificate', 'actions: viewer can download when completed');
assert(acts(env({ status: 'completed' }), { canWrite: true }) === 'status,download,certificate', 'actions: no void once completed');
assert(acts(env({ status: 'voided' }), { canWrite: true }) === 'status' && acts(null, {}) === '', 'actions: nothing more for voided or no envelope');
assert(h.embedSigners(env()).map(s => s.id).join() === 'a', 'embedSigners: only the signer whose turn it is');

// ---- sending an uploaded file ----
assert([null, ...['declined', 'voided', 'expired', 'draft'].map(status => env({ status }))].every(h.canSendUpload), 'upload: can be sent, or sent again after it was declined, voided or expired');
assert(!h.canSendUpload(env()) && !h.canSendUpload(env({ status: 'completed' })), 'upload: not while it is out, and not once everyone has signed');

// ---- postMessage ----
const frame = {}; const ORIGIN = 'https://sign.example.com';
const msg = (o) => ({ origin: ORIGIN, source: frame, data: { type: 'signudoc:signed' }, ...o });
assert(h.frameMessage(msg(), { allowedOrigin: ORIGIN, frameWindow: frame }) === 'signed', 'frame: accepted from the SignuDoc origin and our frame');
assert(h.frameMessage(msg({ origin: 'https://evil.test' }), { allowedOrigin: ORIGIN, frameWindow: frame }) === null, 'frame: wrong origin ignored');
assert(h.frameMessage(msg({ source: {} }), { allowedOrigin: ORIGIN, frameWindow: frame }) === null, 'frame: other window ignored');
assert(h.frameMessage(msg({ data: { type: 'other:thing' } }), { allowedOrigin: ORIGIN, frameWindow: frame }) === null && h.frameMessage(msg({ data: 'x' }), { allowedOrigin: ORIGIN, frameWindow: frame }) === null, 'frame: unknown message ignored');
assert(h.frameMessage(msg({ data: { type: 'signudoc:declined' } }), { allowedOrigin: ORIGIN, frameWindow: frame }) === 'declined' && h.frameMessage(msg({ data: { type: 'signudoc:error', state: 'expired' } }), { allowedOrigin: ORIGIN, frameWindow: frame }) === 'error', 'frame: declined and error');
assert(h.embedOriginOk(`${ORIGIN}/embed/sign/x?origin=y`, ORIGIN) === ORIGIN && h.embedOriginOk('https://evil.test/x', ORIGIN) === null, 'embed link origin must match config');
assert(h.embedOriginOk('javascript:alert(1)', null) === null && h.embedOriginOk('nope', null) === null && h.embedOriginOk('https://a.test/x', null) === 'https://a.test', 'embed link: bad schemes refused, no config accepts the link origin');

// ---- consent effect (display only) ----
assert(h.consentEffective([env()]).effective === false, 'consent not effective while out for signature');
const eff = h.consentEffective([env({ status: 'voided', updatedAt: 1 }), env({ id: 'e2', status: 'completed', completedAt: 77, updatedAt: 77 })]);
assert(eff.effective && eff.on === 77, 'consent effective once an envelope completes');

// ---- server envelope -> company data (packets, data.signatures) ----
const data = { packets: [{ id: 'p1', holderId: 'h1', docs: {} }], stakeholders: [], signatures: [] };
const serverEnv = env({ id: 'e9', docRef: h.docRef('packet', 'rspa', 'p1'), title: 'RSPA', status: 'completed', completedAt: Date.parse('2026-03-02T10:00:00Z'), signers: [sg('a', 'signed', { signedAt: Date.parse('2026-03-02T10:00:00Z') })] });
const applied = applySignuDoc(data, h.toSignuDoc(serverEnv));
assert(applied.length === 1 && data.packets[0].docs.rspa.status === 'signed' && data.packets[0].docs.rspa.signedOn === '2026-03-02', 'server completion marks the packet document signed');
assert(data.signatures[0].docId === 'rspa' && data.signatures[0].recordId === 'p1' && data.signatures[0].status === 'completed', 'server envelope tracked in data.signatures');
const local = h.fromLocalSignature(data.signatures[0]);
assert(local.docRef === serverEnv.docRef && local.status === 'completed' && local.local, 'local record round trips to the same docRef');
const tpl = { stakeholders: [], signatures: [] };
applySignuDoc(tpl, h.toSignuDoc(env({ id: 'e3', docRef: h.docRef('template', 'nda', 'd1') })));
assert(tpl.signatures[0]?.kind === 'template' && tpl.signatures[0].docId === 'nda' && tpl.signatures[0].recordId === 'd1' && tpl.signatures[0].status === 'sent', 'template envelope tracked with kind, doc and record');

// ---- poll loop ----
const delays = []; let live = 0, maxLive = 0, calls = 0; const plan = [new Error('boom'), new Error('boom'), null, null];
const loopA = h.createPollLoop({
  step: async () => { live++; maxLive = Math.max(maxLive, live); await Promise.resolve(); live--; calls++; const x = plan.shift(); if (x) throw x; if (!plan.length) loopA.stop(); },
  shouldRun: () => true, sleep: async (ms) => { delays.push(ms); },
});
loopA.start(); loopA.start();
await new Promise(r => setTimeout(r, 20));
assert(calls === 4 && maxLive === 1, 'loop: one request at a time, a second start() is ignored');
assert(delays.join() === '2000,4000', 'loop: backs off 2 s then 4 s after errors, no wait after success');
let fatalCalls = 0; const loopB = h.createPollLoop({ step: async () => { fatalCalls++; throw Object.assign(new Error('no'), { status: 401 }); }, shouldRun: () => true, sleep: async () => {} });
loopB.start(); await new Promise(r => setTimeout(r, 10));
assert(fatalCalls === 1 && !loopB.active, 'loop: a 401 ends the loop instead of retrying');
let hidden = false, runs = 0; const loopC = h.createPollLoop({ step: async () => { runs++; await new Promise(r => setTimeout(r, 2)); }, shouldRun: () => !hidden, sleep: async () => {} });
loopC.start(); await new Promise(r => setTimeout(r, 15)); hidden = true; await new Promise(r => setTimeout(r, 15)); const stopped = runs;
await new Promise(r => setTimeout(r, 15));
assert(stopped > 1 && runs === stopped && !loopC.active, 'loop: stops when shouldRun turns false (tab hidden)');
hidden = false; loopC.start(); await new Promise(r => setTimeout(r, 15)); loopC.stop();
assert(runs > stopped, 'loop: restarts after being stopped');
let aborted = false; const loopD = h.createPollLoop({ step: (signal) => new Promise((_, rej) => signal.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')); })), shouldRun: () => true, sleep: async () => {} });
loopD.start(); await new Promise(r => setTimeout(r, 5)); loopD.stop(); await new Promise(r => setTimeout(r, 5));
assert(aborted && !loopD.active, 'loop: stop() aborts the request in flight');

if (failed) { console.error(`\n${failed} FAIL`); process.exit(1); } else console.log('\nall signhelp tests passed');
