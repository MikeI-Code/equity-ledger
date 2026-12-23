// @ts-check
// node src/ledgerCheck.test.js : what a save may add to the ledger, and what it must never change.
import { checkSave, checkNewCompany, previewEntries } from './ledgerCheck.js';
import {
  sampleCompany, normalizeData, deriveState, draftSetEntries, mergeStakeholders, emptyCompany,
} from './model.js';

let failed = 0;
const assert = (/** @type {unknown} */ c, /** @type {string} */ m) => {
  if (!c) {
    failed += 1;
    console.error('FAIL', m);
  } else console.log('ok', m);
};
/** @typedef {import('./types.js').RawEntry} Entry */

const clone = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

// a small company with one of everything an entry can point at
/** @type {any} */
const base = normalizeData(/** @type {any} */ ({
  company: { name: 'Acme Test Inc.', incorporated: '2023-01-01' },
  stakeholders: [{ id: 'ada', name: 'Ada Example' }, { id: 'bo', name: 'Bo Example' }],
  classes: [
    { id: 'common', name: 'Common', kind: 'common', authorized: 10000 },
    { id: 'seed', name: 'Seed', kind: 'preferred', authorized: 1000 },
  ],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  fmvs: [{ id: 'f', date: '2024-01-01', value: 2 }],
  ledger: [
    { id: 'p', type: 'pool', date: '2024-01-01', poolId: 'plan', shares: 1000 },
    { id: 'i', type: 'issue', date: '2024-01-02', holderId: 'ada', classId: 'common', shares: 500, price: 0.01 },
    {
      id: 'r', type: 'issue', date: '2024-01-03', holderId: 'bo', classId: 'common', shares: 400, price: 0.01,
      vesting: { months: 48, cliff: 12 },
    },
    {
      id: 'g', type: 'grant', date: '2024-02-01', label: 'ES-1', holderId: 'bo', poolId: 'plan', shares: 480, strike: 2,
      vestStart: '2024-02-01', months: 48,
    },
    {
      id: 'u', type: 'grant', date: '2024-02-01', label: 'ES-2', holderId: 'ada', poolId: 'plan', shares: 100,
      awardType: 'RSU', strike: 0, vestStart: '2023-01-01', months: 12,
    },
    {
      id: 's', type: 'safe', date: '2024-03-01', holderId: 'ada', amount: 50000, cap: 1000000, discount: 0.2,
      label: 'S1',
    },
  ],
}));
const codes = (/** @type {Entry[]} */ entries, from = base) => (
  checkSave(from, { ...from, ledger: [...from.ledger, ...entries] }).map((p) => p.code)
);
const tx = (/** @type {string} */ id, /** @type {string} */ type, /** @type {string} */ date,
  /** @type {object} */ rest) => (
  { id, type, date, recorded: date + 'T00:00:00Z', by: 'owner@example.test', ...rest }
);
/** @type {(name: string, ...entries: Entry[]) => void} */
const ok = (name, ...entries) => {
  const got = previewEntries(base, entries);
  assert(!got.length, `allowed: ${name} ${got.map((p) => p.message).join(' ')}`);
};

// ---------- every entry the app writes ----------
const day = '2025-06-01';
ok('issue', tx('n',
  'issue', day, { holderId: 'bo', classId: 'seed', shares: 10, price: 1.5, source: 'SAFE conversion' }),
  tx('n2', 'safe_convert', day, { safeId: 's', shares: 10 }));
ok('issue with vesting and acceleration', tx('n', 'issue', day, {
  holderId: 'bo', classId: 'common', shares: 10, price: 0, vesting: { months: 12, cliff: 0, acceleration: 'double' },
}));
ok('transfer of part, then of the balance', tx('n',
  'transfer', day, { certId: 'i', toHolderId: 'bo', shares: 100 }),
  tx('n2', 'transfer', day, { certId: 'n_r', toHolderId: 'bo', shares: 400 }));
ok('cancel a certificate', tx('n', 'cancel_cert', day, { certId: 'i' }));
ok('repurchase', tx('n',
  'repurchase', day, { certId: 'r', shares: 10, terminated: true, terminationReason: 'other' }));
ok('repurchase of everything unvested', tx('n', 'repurchase', day, { certId: 'r', reason: '' }));
ok('plan reserve increase', tx('n', 'pool', day, { poolId: 'plan', shares: 5 }));
ok('plan reserve reduction (imports)', tx('n', 'pool', day, { poolId: 'plan', shares: -5 }));
ok('a reserve increase past the authorized shares only warns', tx('n',
  'pool', day, { poolId: 'plan', shares: 1000000 }));
ok('warrant without a plan', tx('n', 'grant', day, {
  label: 'W-1', holderId: 'ada', poolId: '', classId: 'common', awardType: 'WARRANT', shares: 5, strike: 0, months: 0,
}));
ok('SAR and its exercise', tx('n', 'grant', day, {
  label: 'ES-3', holderId: 'ada', poolId: 'plan', awardType: 'SAR', shares: 12, strike: 1, vestStart: '2023-01-01',
  months: 12, settleIn: 'cash',
}), tx('n2', 'exercise', day, { grantId: 'n', shares: 12, fmv: 2, settleIn: 'shares' }));
ok('restricted stock award', tx('n', 'grant', day, {
  label: 'ES-3', holderId: 'ada', poolId: 'plan', awardType: 'RSA', shares: 12, strike: 0, months: 12,
}));
ok('exercise', tx('n', 'exercise', day, { grantId: 'g', shares: 100 }));
ok('settle', tx('n', 'settle', day, { grantId: 'u', shares: 100 }));
ok('settle everything', tx('n', 'settle', day, { grantId: 'u' }));
ok('forfeit', tx('n', 'forfeit', day, { grantId: 'g', shares: 480, reason: '' }));
ok('terminate a grant', tx('n', 'terminate', day, { grantId: 'g', reason: 'resignation' }));
ok('terminate restricted stock', tx('n', 'terminate', day, { certId: 'r', reason: 'other' }));
ok('terminate a person', tx('n', 'terminate', day, { holderId: 'bo' }));
ok('sale of the company', tx('n', 'change_of_control', day, { acquirerAssumes: false, note: '' }));
ok('SAFE and note', tx('n',
  'safe', day, { kind: 'note', holderId: 'bo', amount: 10, cap: 0, discount: 0, maturity: '' }));
ok('SAFE amendment', tx('n', 'safe_amend', day, { safeId: 's', cap: 900000, discount: 0.2, fromSafeId: null }));
ok('vesting terms, dated back to the issue', tx('n', 'vesting_amend', '2024-01-03', {
  certId: 'r', restricted: { vestStart: '2024-01-03', months: 24, cliffMonths: 0, every: 1 },
}));
ok('unknown extra fields', tx('n',
  'exercise', day, { grantId: 'g', shares: 1, method: 'cash', requestId: 'q' }));
ok('a draft set', ...draftSetEntries(base, {
  id: 'd', kind: 'options', name: 'Hires',
  rows: [{ holderId: 'ada', poolId: 'plan', shares: 10, strike: 2, months: 48 }],
}, day).map((/** @type {Entry} */ e, /** @type {number} */ n) => ({ id: 'row' + n, ...e })));
const merged = mergeStakeholders(base, 'ada', 'bo');
assert(!checkSave(base, merged).length, 'allowed: merging two stakeholders');

// ---------- history cannot be rewritten ----------
/** @type {(change: (ledger: any[], data: any) => unknown) => string} */
const edit = (change) => {
  const next = clone(base);
  change(next.ledger, next);
  return checkSave(base, next).map((p) => p.code).join();
};
assert(edit((l) => { l[1].shares = 501; }) === 'entry_changed', 'altering a saved entry is refused');
assert(edit((l) => { l[1].date = '2020-01-01'; }) === 'entry_changed', 'back-dating a saved entry is refused');
assert(edit((l) => { delete l[1].price; }) === 'entry_changed', 'removing a field is refused');
assert(edit((l) => l.splice(2, 1)) === 'entry_removed', 'deleting a saved entry is refused');
assert(edit((l) => l.splice(l.length - 1, 1)) === 'entry_removed', 'deleting the last entry is refused');
assert(edit((l) => l.splice(1, 2, l[2], l[1])) === 'entry_moved', 'reordering saved entries is refused');
assert(edit((l) => l.unshift(tx('n', 'pool', day, { poolId: 'plan', shares: 1 }))) === 'entry_moved',
  'slipping a new entry in front of saved ones is refused');
assert(edit((l, d) => { delete d.ledger; }) === 'entry_removed', 'dropping the ledger is refused');
assert(checkSave(base, null)[0].code === 'entry_removed', 'saving nothing over a ledger is refused');
assert(!edit((l) => { l[1] = Object.fromEntries(Object.entries(l[1]).reverse()); }),
  'key order does not matter');

// ---------- shape of new entries ----------
const exercise = (/** @type {object} */ rest) => (
  codes([tx('n', 'exercise', day, { grantId: 'g', shares: 1, ...rest })]).join()
);
assert(codes([tx('n', 'tender_offer', day, {})]).join() === 'unknown_type', 'a type from a newer version is named');
assert(previewEntries(base, [tx('n', 'tender_offer', day, {})])[0].message.includes('newer version'), 'and explained');
assert(codes([tx('i', 'exercise', day, { grantId: 'g', shares: 1 })]).join() === 'duplicate_id',
  'ids are unique');
assert(codes([tx('', 'exercise', day, {})]).join() === 'missing_id', 'an id is required');
assert(codes([tx('n', 'exercise', '2025-02-30', { grantId: 'g', shares: 1 })]).join() === 'bad_date',
  'dates are real');
for (const shares of [0, -5, 1.5, '10', null]) {
  assert(/bad_value|missing_field/.test(exercise({ shares })),
    `share count ${JSON.stringify(shares)} is refused`);
}
for (const price of [-1, 'free', Infinity]) {
  const got = codes([tx('n', 'issue', day, { holderId: 'ada', classId: 'common', shares: 1, price })]).join();
  assert(got === 'bad_value', `price ${price} is refused`);
}
/** @type {[string, Entry][]} */
const dangling = [
  ['holder', tx('n', 'issue', day, { holderId: 'zz', classId: 'common', shares: 1 })],
  ['class', tx('n', 'issue', day, { holderId: 'ada', classId: 'zz', shares: 1 })],
  ['plan', tx('n', 'pool', day, { poolId: 'zz', shares: 1 })],
  ['certificate', tx('n', 'transfer', day, { certId: 'zz', toHolderId: 'bo', shares: 1 })],
  ['grant', tx('n', 'exercise', day, { grantId: 'zz', shares: 1 })],
  ['SAFE', tx('n', 'safe_convert', day, { safeId: 'zz' })],
];
for (const [name, entry] of dangling) {
  assert(codes([entry]).includes('unknown_reference'), `a missing ${name} is refused`);
}
assert(edit((l, d) => d.stakeholders.pop()) === 'unknown_reference,unknown_reference',
  'removing a stakeholder the ledger names is refused');
assert(edit((l, d) => d.classes.splice(0, 1)).includes('unknown_reference'),
  'removing a share class in use is refused');
assert(codes([{ id: 'n', type: 'correction', date: day, targetId: 'i', action: 'void' }]).join() === 'missing_field',
  'a correction needs a reason');
assert(codes([tx('n',
  'correction', day, { targetId: 'later', action: 'void', reason: 'x' })]).join() === 'bad_target',
  'a correction must name an earlier entry');
assert(codes([tx('n', 'correction', day, {
  targetId: 'i', action: 'replace', reason: 'x', entry: { ...base.ledger[1], shares: -1 },
})]).join() === 'bad_value', 'a replacement is checked like a new entry');

// ---------- vesting lengths that would stall the calculations ----------
const vested = (/** @type {object} */ rest) => (
  codes([tx('n', 'grant', day, { holderId: 'ada', poolId: 'plan', shares: 1, ...rest })]).join()
);
assert(vested({ every: -1 }).includes('bad_value') && vested({ months: 9e15 }) === 'bad_value', 'huge or negative');
assert(codes([tx('n', 'vesting_amend', day, { certId: 'r', restricted: { months: 48, every: -1 } })]).join()
  === 'bad_value', 'nested vesting terms are bounded too');
assert(checkNewCompany({ ledger: [tx('n', 'grant', day, { months: 1e12 })] })[0].code === 'bad_value',
  'and on import');

// ---------- ledger rules ----------
const one = (/** @type {string} */ type, /** @type {object} */ rest, date = day) => (
  codes([tx('n', type, date, rest)]).join()
);
assert(one('issue', { holderId: 'ada', classId: 'seed', shares: 1001 }) === 'over_authorized,over_reserved'
  || one('issue', { holderId: 'ada', classId: 'seed', shares: 1001 }).includes('over_authorized'),
'issuing beyond authorized is refused');
assert(one('issue', { holderId: 'ada', classId: 'common', shares: 8200 }) === 'over_reserved',
  'issuing into the plan reserve is refused, as the issue form does');
assert(one('grant', { holderId: 'ada', poolId: 'plan', shares: 421, strike: 2 }) === 'over_pool',
  'granting more than the plan has is refused');
assert(!one('grant', { holderId: 'ada', poolId: 'plan', shares: 420, strike: 2 }), 'granting the rest is fine');
assert(exercise({ shares: 200 }) === 'exercise_over', 'exercising more than vested is refused');
assert(one('exercise', { grantId: 'g', shares: 1 }, '2024-01-15') === 'exercise_over',
  'an exercise dated before the grant is refused');
assert(one('transfer', { certId: 'i', toHolderId: 'bo', shares: 501 }) === 'transfer_over',
  'transferring more than held is refused');
assert(codes([
  tx('n', 'transfer', day, { certId: 'i', toHolderId: 'bo', shares: 500 }),
  tx('n2', 'transfer', day, { certId: 'i', toHolderId: 'bo', shares: 1 }),
]).join() === 'transfer_over', 'transferring the same shares twice is refused');
assert(one('repurchase', { certId: 'r', shares: 400 }) === 'repurchase_over',
  'only unvested shares are repurchased');
assert(one('forfeit', { grantId: 'g', shares: 481 }) === 'forfeit_over',
  'giving up more than outstanding is refused');
assert(one('settle', { grantId: 'g', shares: 1 }) === 'settle_over', 'only RSUs are settled');
const used = { ...base, ledger: [...base.ledger, tx('x', 'exercise', day, { grantId: 'g', shares: 150 })] };
assert(codes([tx('n', 'forfeit',
  '2025-01-01', { grantId: 'g', shares: 480 })], used).join() === 'exercise_over',
  'a back-dated entry that breaks a saved one is refused');
assert(edit((l, d) => { d.classes[0].authorized = 100; }).includes('over_authorized'),
  'lowering authorized below what is issued is refused');

// ---------- faults already in the saved data never lock anyone out ----------
const faulty = clone(base);
faulty.classes[0].authorized = 100;
faulty.ledger.push(
  { id: 'o1', type: 'exercise', date: 'soon', grantId: 'gone', shares: -3 },
  { id: 'o2', type: 'transfer', date: day, certId: 'i', toHolderId: 'nobody', shares: 9999 },
  { id: 'o3', type: 'mystery', date: day },
  { id: 'o4', type: 'grant', date: day, holderId: 'ada', poolId: 'plan', shares: 5000, strike: 2 },
);
/** @type {(...entries: Entry[]) => boolean} */
const allows = (...entries) => !checkSave(faulty, { ...faulty, ledger: [...faulty.ledger, ...entries] }).length;
assert(!checkSave(faulty, clone(faulty)).length, 'old faults: the data can be saved again unchanged');
assert(allows(tx('n', 'safe', day, { holderId: 'bo', amount: 1 })),
  'old faults: unrelated entries can be added');
assert(allows(tx('n', 'pool', day, { poolId: 'plan', shares: 10 })), 'old faults: the fix itself can be added');
assert(!allows(tx('n', 'grant', day, { holderId: 'bo', poolId: 'plan', shares: 1, strike: 2 })),
  'old faults: but making one worse is refused');
assert(!allows(tx('n', 'exercise', day, { grantId: 'g', shares: 5000 })), 'old faults: and so is a new one');
const broken = { ...base, classes: [] };
assert(!checkSave(broken, clone(broken)).length, 'data that cannot be calculated can still be saved unchanged');

// ---------- new companies and first saves ----------
assert(!checkNewCompany(faulty.ledger.length ? { ...base, ledger: base.ledger } : base).length,
  'an import is accepted');
assert(!checkNewCompany({ ...faulty, ledger: faulty.ledger.filter((/** @type {Entry} */ e) => e.id === 'o4') }).length,
  'an import that is over its limits is accepted and left to the health checks');
assert(checkNewCompany(faulty).map((p) => p.code).join() === 'bad_date,unknown_type',
  'but not unreadable entries');
assert(!checkNewCompany(null).length && !checkSave(null, sampleCompany()).length,
  'the first save of a company');
assert(!checkSave({}, { n: 1 }).length, 'data with no ledger at all');
assert(checkSave(base, { ledger: {} })[0].code === 'bad_data', 'a ledger that is not a list is refused');

// The sample company, built one entry at a time in the order the entries take effect.
const sample = normalizeData(sampleCompany());
const ordered = [...sample.ledger].sort((a, b) => a.date.localeCompare(b.date));
let refusals = 0;
ordered.forEach((entry, i) => {
  const before = { ...sample, ledger: ordered.slice(0, i) };
  const got = checkSave(before, { ...sample, ledger: ordered.slice(0, i + 1) });
  if (got.length) {
    refusals += 1;
    console.error(entry.type, entry.date, got[0].message);
  }
});
assert(refusals === 0 && ordered.length > 5, 'every step of building the sample company is allowed');
assert(deriveState(sample).certs.length > 0 && !checkSave(emptyCompany('Acme Test Inc.'), sample).length,
  'loading the sample company over an empty one is allowed');

process.exit(failed ? 1 : 0);
