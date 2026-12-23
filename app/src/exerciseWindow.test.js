// @ts-check
// node src/exerciseWindow.test.js : the window after a departure, the lapse, and every way past it that is refused.
import { deriveState } from './model.js';
import { checkSave, previewEntries, checkNewCompany } from './ledgerCheck.js';
import { closingDate, windowDays, windowShut, isWindow } from './exerciseWindow.js';
import { approveRequest } from './portalAdmin.js';
import { holderSnapshot } from './portal.js';
import { createExerciseRequest, decideRequest } from '../api/_lib/portal/service.js';
import { createStore } from '../api/_lib/portal/store.js';
import { validateStaged } from './pendingImport.js';
import { toOCF } from './ocf.js';
import { ocfToLedger } from './ocfImport.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
/** @typedef {import('./types.js').RawEntry} Entry */

const grant = tx('g', 'grant', '2024-01-01', {
  label: 'ES-1', holderId: 'ada', poolId: 'plan', awardType: 'ISO', optionType: 'ISO', shares: 400, strike: 1,
  vestStart: '2024-01-01', months: 4, cliffMonths: 0, every: 1,
});
const left = (/** @type {object} */ rest = {}) => tx('t', 'terminate', '2025-01-01', { grantId: 'g', ...rest });
const exercise = (/** @type {string} */ date, /** @type {number} */ shares, id = 'x') => (
  tx(id, 'exercise', date, { grantId: 'g', shares })
);
const base = company({ ledger: [tx('p', 'pool', '2024-01-01', { poolId: 'plan', shares: 1000 }), grant] });
const gone = withEntries(base, [left()]);
const codes = (/** @type {any} */ data, /** @type {Entry[]} */ ...entries) => (
  previewEntries(data, entries).map((p) => p.code).join()
);
const at = (/** @type {any} */ data, /** @type {string} */ date) => deriveState(data, date);

// ---------- which window ----------
assert(windowDays([undefined, undefined], 'other') === 90, '90 days when nothing is set');
assert(windowDays([{ default: 30 }, { resignation: 10 }], 'resignation') === 30, 'the grant comes before the plan');
assert(windowDays([{ for_cause: 0 }, { default: 60 }], 'other') === 60, 'the plan fills what the grant leaves out');
assert(windowDays([{ for_cause: 0 }], 'for_cause') === 0, 'a window of no days');
const iso = { awardType: 'ISO', expiresOn: '2025-02-01' };
assert(closingDate(iso, undefined, { date: '2025-01-01' }) === '2025-02-01', 'never past expiry');
assert(closingDate(iso, undefined, { date: '2025-01-01', exercisableUntil: '2030-01-01' }) === '2025-02-01',
  'nor when the departure says later');
assert(closingDate({ awardType: 'ISO', exerciseWindow: { default: null } }, undefined, { date: '2025-01-01' }) === '',
  'null runs until the award expires');
assert(closingDate({ awardType: 'WARRANT' }, undefined, { date: '2025-01-01' }) === '', 'warrants are not affected');
assert(closingDate({ awardType: 'RSU' }, undefined, { date: '2025-01-01' }) === '', 'nor are RSUs');
assert(isWindow({ default: null, for_cause: 0 }) && !isWindow({ default: -1 }) && !isWindow({ quit: 3 }), 'shape');
assert(!windowShut('2025-04-01', Date.parse('2025-04-01T12:00:00')), 'the last day is open');
assert(windowShut('2025-04-01', Date.parse('2025-04-02T12:00:00')), 'the day after is not');

// ---------- the lapse ----------
const last = at(gone, '2025-04-01');
assert(last.grants[0].windowClosesOn === '2025-04-01' && last.grants[0].exercisable === 400, 'open on day 90');
const next = at(gone, '2025-04-02');
assert(next.grants[0].outstanding === 0 && next.grants[0].lapsed === 400, 'lapsed on day 91');
assert(next.pools[0].available === 1000 && last.pools[0].available === 600, 'the pool goes up on the lapse date');
const kept = { ...gone, pools: [{ ...gone.pools[0], recycle: false }] };
assert(at(kept, '2025-04-02').pools[0].available === 600, 'a plan that does not recycle keeps nothing back');

// ---------- the save check ----------
assert(codes(gone, exercise('2025-04-01', 400)) === '', 'the last day is accepted');
assert(codes(gone, exercise('2025-04-02', 1)) === 'exercise_window', 'one day late is refused');
assert(codes(withEntries(base, [left({ exercisableUntil: '2025-06-01' })]), exercise('2025-05-01', 1)) === '',
  'the departure can give more time');
assert(codes(gone, tx('f', 'forfeit', '2025-05-01', { grantId: 'g', shares: 10 })) === 'forfeit_lapsed',
  'lapsed units cannot be given up again');
assert(codes(gone, tx('t2', 'terminate', '2025-06-01', { grantId: 'g' })) === 'terminate_again',
  'a second departure does not reopen the window');
// dated before the saved departure, it is replayed first and the saved one passes the award by
const byHolder = withEntries(base, [tx('t', 'terminate', '2025-01-01', { holderId: 'ada', reason: 'resignation' })]);
assert(codes(byHolder, tx('t2', 'terminate', '2024-12-15', { grantId: 'g', exercisableUntil: '2027-01-01' }))
  === 'terminate_again', 'nor one dated earlier');
assert(codes(byHolder, tx('t3', 'terminate', '2025-02-01', { grantId: 'g', reason: 'sacked' }))
  .includes('bad_value'), 'a reason the replay does not know is refused');
assert(codes(base, left({ exercisableUntil: '2024-12-31' })) === 'bad_value', 'not before the departure');
assert(codes(withEntries(base, [exercise('2025-05-01', 100)]), left()) === 'exercise_window',
  'a departure that would make a saved exercise late is a conflict');

// ---------- what is already saved ----------
const old = withEntries(gone, [exercise('2025-06-01', 100)]);
const late = at(old, '2025-07-01');
assert(late.certs.length === 1 && late.certs[0].shares === 100, 'a late exercise saved before still loads');
assert(late.grants[0].lapsed === 300 && late.grants[0].lateExercised === 100, 'and the rest has lapsed');
assert(checkSave(old, old).length === 0, 'it does not block saving');
assert(codes(old, tx('n', 'pool', '2025-08-01', { poolId: 'plan', shares: 5 })) === '', 'nor a later entry');
assert(checkNewCompany(old).length === 0, 'nor importing the file');

// ---------- recycled units, then the window is extended ----------
const regrant = tx('g2', 'grant', '2025-05-01', { ...grant, id: 'g2', date: '2025-05-01', label: 'ES-2',
  shares: 1000, vestStart: '2025-05-01' });
assert(codes(gone, regrant) === '', 'lapsed units can be granted again');
const reused = withEntries(gone, [regrant]);
assert(codes(reused, tx('c', 'correction', '2025-06-01', {
  targetId: 't', action: 'replace', reason: 'more time',
  entry: { ...left({ exercisableUntil: '2030-01-01' }) },
})) === 'over_pool', 'extending the window after the units were granted again is refused');
assert(codes(gone, regrant, tx('g3', 'grant', '2025-03-01', { ...grant, id: 'g3', date: '2025-03-01',
  label: 'ES-3', shares: 700 })).includes('over_pool'), 'units cannot be granted again before they lapse');

// ---------- the plan's window, outside the ledger ----------
const longer = { ...gone, pools: [{ ...gone.pools[0], exerciseWindow: { default: 3000 } }] };
assert(checkSave(gone, longer).map((p) => p.code).join() === 'history_rewritten', 'a plan edit cannot reopen');
const wrong = { ...base, pools: [{ ...base.pools[0], exerciseWindow: { default: -4 } }] };
assert(checkSave(base, wrong).map((p) => p.code).join() === 'bad_value', 'a plan window must be readable');

// ---------- admin approval, portal request and approval route ----------
const ask = { id: 'xr1', grantId: 'g', shares: 10 };
await approveRequest(structuredClone(gone), ask, { date: '2025-04-02' }).then(
  () => assert(false, 'late approval'),
  (e) => assert(/closed on 2025-04-01/.test(e.message), 'the admin cannot approve after the window'),
);
const award = holderSnapshot(gone, 'ada', '2025-02-01').awards[0];
assert(award.windowCloses === '2025-04-01' && award.canRequestExercise, 'the snapshot carries the closing date');
assert(holderSnapshot(gone, 'ada', '2025-05-01').awards[0].canRequestExercise === false, 'and closes itself');

const store = await createStore({});
const snapshot = holderSnapshot(gone, 'ada', '2025-02-01');
await store.put('snapshots', 'ada', { holderId: 'ada', publishedAt: 1, snapshot }, { holderId: 'ada' });
const session = { holderId: 'ada' };
const noon = (/** @type {string} */ day) => Date.parse(day + 'T12:00:00');
const onTime = noon('2025-04-01');
const first = await createExerciseRequest(store, session, { grantId: 'g', shares: 5, note: '' }, onTime);
const approved = { decision: 'approved', note: '', ledgerEntryId: '' };
const declined = { ...approved, decision: 'declined' };
assert(first.status === 'pending', 'a request on the last day is taken');
const refused = (/** @type {Promise<unknown>} */ p) => p.then(() => '', (e) => e.code);
assert(await refused(createExerciseRequest(store, session, { grantId: 'g', shares: 5, note: '' }, noon('2025-04-02')))
  === 'window_closed', 'a request one day late is refused although the snapshot is older');
assert(await refused(decideRequest(store, first.id, approved, noon('2025-04-02')))
  === 'window_closed', 'and so is approving it late');
assert((await decideRequest(store, first.id, declined, noon('2025-04-02'))).status === 'declined',
  'declining still works');

// ---------- assistant drafts ----------
const draft = (/** @type {string} */ date) => validateStaged({
  entries: [{ id: 'dx', type: 'exercise', date, grantId: 'g', shares: 1 }],
}, /** @type {any} */ (gone));
const lateDraft = draft('2025-04-02');
assert(lateDraft.report?.reconciliation.ok === false, 'a late exercise in a draft is flagged');
assert(draft('2025-04-01').report?.reconciliation.ok === true, 'one in time is not');

// ---------- OCF keeps the lapse ----------
const sar = { ...gone, ledger: gone.ledger };
const bundle = /** @type {any} */ (toOCF(sar, { asOf: '2025-07-01' }));
const lapse = bundle['Transactions.ocf.json'].items.find((/** @type {Entry} */ t) => t.id === 'tx_g_lapse');
assert(lapse?.quantity === '400' && lapse.date === '2025-04-02', 'the lapse is exported');
assert(ocfToLedger(bundle).report.reconciliation.ok, 'and comes back');
