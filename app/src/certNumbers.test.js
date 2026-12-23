// @ts-check
// node src/certNumbers.test.js : numbers already shown stay, old files read as before, and corrections stay cheap.
import { performance } from 'node:perf_hooks';
import { deriveState, normalizeData, emptyCompany } from './model.js';
import { effectiveLedger } from './corrections.js';
import { checkSave } from './ledgerCheck.js';
import { UNNUMBERED } from './certNumbers.js';
import { rebase } from './rebase.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
const labels = (/** @type {any} */ data, asOf = '9999-12-31') => (
  Object.fromEntries(deriveState(data, asOf).allCerts.map((c) => [c.id, c.label]))
);
const issue = (/** @type {string} */ id, /** @type {string} */ date, /** @type {object} */ rest = {}) => (
  tx(id, 'issue', date, { holderId: 'ada', classId: 'common', shares: 1, ...rest })
);
const classes = [{ id: 'common', name: 'Common', kind: 'common', authorized: 100000000 }];
/** A company as an older version saved it: no marker. */
const older = (/** @type {any[]} */ ledger) => ({ ...company({ classes }), numberedFrom: undefined, ledger });

// ---------- a backdated issue ----------
{
  const data = older([issue('b', '2024-02-01'), issue('a', '2024-01-01'), issue('c', '2024-03-01')]);
  const shown = JSON.stringify({ a: 'CS-1', b: 'CS-2', c: 'CS-3' });
  const sorted = (/** @type {any} */ d) => JSON.stringify(Object.fromEntries(Object.entries(labels(d)).sort()));
  assert(sorted(data) === shown, 'an old file numbers in date order, as before');
  const opened = normalizeData(structuredClone(data));
  assert(sorted(opened) === shown, 'and the same once opened');
  const next = withEntries(opened, [issue('late', '2023-06-01')]);
  assert(labels(next).late === 'CS-4' && labels(next).a === 'CS-1', 'a backdated issue takes the next free number');
  assert(labels(next, '2024-01-15').late === 'CS-4' && labels(next, '2024-01-15').a === 'CS-1',
    'on an earlier date too');
  assert(!checkSave(data, next).length, 'the server accepts it over the old stored copy');
  const without = { ...next, numberedFrom: undefined };
  assert(checkSave(next, without).map((p) => p.code).join() === 'numbering_changed', 'the marker cannot be dropped');
  assert(checkSave(next, { ...next, numberedFrom: 4 }).map((p) => p.code).join() === 'numbering_changed',
    'or moved');
  const theirs = { ...data, ledger: [...data.ledger, issue('theirs', '2024-04-01')] };
  const merged = /** @type {any} */ (rebase(data, next, theirs));
  assert(!checkSave(theirs, merged).length && labels(merged).theirs === 'CS-4' && labels(merged).late === 'CS-5',
    'keeping my version numbers my entry after theirs');
}
{
  const data = older([issue('b', '2024-02-01'), issue('a', '2024-01-01')]);
  const mine = normalizeData(structuredClone(data));
  const merged = /** @type {any} */ (rebase(data, mine, { ...data, ledger: [] }));
  assert(merged.numberedFrom === 2, `over an emptied company my file keeps its numbering: ${merged.numberedFrom}`);
  const odd = { ...data, numberedFrom: 99 };
  assert(!checkSave(odd, normalizeData(structuredClone(odd))).length, 'a marker beyond the end can still be saved');
}
{
  const fresh = /** @type {any} */ (emptyCompany('Acme Test Inc.'));
  const cls = fresh.classes[0].id;
  fresh.ledger.push(issue('x', '2024-02-01', { classId: cls }), issue('y', '2024-01-01', { classId: cls }));
  const got = labels(normalizeData(structuredClone(fresh)));
  assert(got.x === 'CS-1' && got.y === 'CS-2', 'a new company numbers in the order recorded, also after reloading');
}

// ---------- renaming a class with no prefix ----------
{
  const stored = older([tx('p', 'issue', '2024-01-01', { holderId: 'ada', classId: 'seed', shares: 5 })]);
  stored.classes = [{ id: 'seed', name: 'Seed Preferred', kind: 'preferred', authorized: 10 }];
  const opened = normalizeData(structuredClone(stored));
  opened.classes[0].name = 'Series A Preferred';
  assert(labels(opened).p === 'PSP-1', `the number stays: ${labels(opened).p}`);
  assert(!checkSave(stored, opened).length, 'renaming is accepted once shares exist');
  assert(opened.classes[0].prefix === undefined, 'and no prefix is shown that nobody entered');
}

// ---------- the same numbers as replaying the whole ledger around every correction ----------
/** How numbers were kept before: slow, but plainly right for an older ledger. */
function replayedAround(/** @type {any} */ data) {
  /** @type {Map<string, string>} */
  const byId = new Map();
  /** @type {Record<string, number>} */
  const counters = {};
  const number = (/** @type {any[]} */ entries) => {
    const run = deriveState({ ...data, ledger: entries }, '9999-12-31', { labels: { byId, counters } });
    for (const c of run.allCerts) {
      if (byId.has(c.id)) continue;
      byId.set(c.id, c.label);
      const [, prefix, n] = /** @type {RegExpExecArray} */ (/^(.*)-(\d+)$/.exec(c.label));
      counters[prefix] = Math.max(counters[prefix] || 0, +n);
    }
  };
  data.ledger.forEach((/** @type {any} */ e, /** @type {number} */ i) => {
    if (e.type !== 'correction') return;
    if (data.ledger[i - 1]?.type !== 'correction') number(data.ledger.slice(0, i));
    number(data.ledger.slice(0, i + 1));
  });
  number(data.ledger);
  return byId;
}

/** A source of invented but repeatable choices. */
function chooser(/** @type {number} */ seed) {
  let state = seed;
  const random = (/** @type {number} */ n) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
  const day = () => `2024-${String(1 + random(12)).padStart(2, '0')}-${String(1 + random(28)).padStart(2, '0')}`;
  const vesting = () => ({
    vestStart: '2024-01-01', months: 24, cliffMonths: random(2) * 12, every: 1,
    ...(random(2) ? { acceleration: random(2) ? 'single' : 'double', accelPct: 100 } : {}),
  });
  return { random, day, vesting };
}
/** @typedef {ReturnType<typeof chooser> & { id: string, from: any }} Choice */

const newIssue = (/** @type {Choice} */ { id, day, random, vesting }) => (
  issue(id, day(), { shares: 100, ...(random(2) ? { restricted: vesting() } : {}) })
);

/** One maker for each kind of entry: acting on a certificate, a grant, a person or the whole company. */
/** @type {((c: Choice) => any)[]} */
const KINDS = [
  newIssue, newIssue, newIssue,
  ({ id, day, random, from }) => (
    tx(id, 'transfer', day(), { certId: from.id, toHolderId: 'bo', shares: 10 + random(100) })
  ),
  ({ id, day, random, from }) => (
    tx(id, 'transfer', day(), { certId: from.id, toHolderId: 'bo', shares: 10 + random(100) })
  ),
  ({ id, day, random, from }) => tx(id, 'repurchase', day(), { certId: from.id, shares: 1 + random(20) }),
  ({ id, day, random }) => tx(id, 'exercise', day(), { grantId: 'g', shares: 1 + random(500) }),
  ({ id, day, random }) => (
    tx(id, 'terminate', day(), { holderId: random(2) ? 'bo' : 'ada', reason: 'without_cause' })
  ),
  ({ id, day, from }) => tx(id, 'repurchase', day(), { certId: from.id }),
  ({ id, day }) => tx(id, 'settle', day(), { grantId: 'r' }),
  // from here on: what acts whatever its date
  ({ id, day }) => tx(id, 'change_of_control', day()),
  ({ id, day, from, vesting }) => tx(id, 'vesting_amend', day(), { certId: from.id, restricted: vesting() }),
  ({ id, day }) => tx(id, 'holder_merge', day(), { fromId: 'bo', toId: 'ada', fromName: 'Bo Example' }),
];
/** How many of the kinds are ordinary, dated entries. */
const DATED = 10;

/** A void or replacement of any earlier entry, a correction included. */
function newCorrection(/** @type {Choice} */ { id, day, random }, /** @type {any[]} */ ledger) {
  const target = ledger[random(ledger.length)];
  const body = { ...target, shares: 1 + random(120), date: day() };
  return random(2) || ['correction', 'holder_merge'].includes(target.type)
    ? tx(id, 'correction', day(), { targetId: target.id, action: 'void', reason: 'x' })
    : tx(id, 'correction', day(), { targetId: target.id, action: 'replace', reason: 'x', entry: body });
}

/** An invented ledger of the kinds above and corrections of them. */
function randomLedger(/** @type {number} */ seed, kinds = KINDS.length) {
  const choose = chooser(seed);
  const data = company({ classes, pools: [{ id: 'plan', name: 'Plan', classId: 'common' }] });
  const terms = { holderId: 'bo', poolId: 'plan', shares: 10000, strike: 1, vestStart: '2023-01-01', months: 1 };
  /** @type {any[]} */
  const ledger = [
    tx('g', 'grant', '2023-02-01', { ...terms, label: 'ES-1' }),
    tx('r', 'grant', '2023-02-01', { ...terms, months: 24, awardType: 'RSU', label: 'RSU-1' }),
  ];
  for (let i = 0; i < 30; i += 1) {
    const makers = ledger.filter((e) => ['issue', 'transfer'].includes(e.type));
    const c = { ...choose, id: 'e' + i, from: makers[choose.random(makers.length || 1)] };
    // a third of the draws are corrections; the rest one of the kinds, or a first issue when there is nothing to act on
    const kind = choose.random(kinds + 5);
    if (kind >= kinds) ledger.push(newCorrection(c, ledger));
    else ledger.push((c.from ? KINDS[kind] : newIssue)(c));
    // as the server would: an entry that leaves any entry unable to take effect is not saved
    /** @type {any[]} */
    const problems = [];
    deriveState({ ...data, ledger }, '9999-12-31', { problems, labels: UNNUMBERED });
    if (problems.length) ledger.pop();
  }
  return { ...data, numberedFrom: undefined, ledger };
}
{
  let differing = 0;
  for (let seed = 1; seed <= 300; seed += 1) {
    // Without sales, new vesting terms and merges: those act on earlier entries from anywhere in an old ledger, where
    // no released version wrote corrections beside them. The test below covers them as entries are added.
    const data = randomLedger(seed, DATED);
    const want = replayedAround(data);
    const got = labels(data);
    const wrong = Object.keys(got).filter((id) => got[id] !== want.get(id));
    if (wrong.length) {
      differing += 1;
      if (differing < 3) console.error('seed', seed, wrong.map((id) => `${id} ${got[id]} not ${want.get(id)}`));
    }
  }
  assert(!differing, `300 invented ledgers number as a full replay would (${differing} differ)`);
}

// ---------- numbers stay as entries are added, whatever their dates ----------
{
  let moved = 0;
  let checked = 0;
  for (let seed = 1; seed <= 600; seed += 1) {
    const data = randomLedger(seed);
    const marker = seed % 3 ? seed % data.ledger.length : 0;
    /** @type {Map<string, string>} */
    const shown = new Map();
    /** @type {Map<string, string>} */
    const owner = new Map();
    let before = {};
    for (let k = marker; k <= data.ledger.length; k += 1) {
      const now = labels({ ...data, numberedFrom: marker, ledger: data.ledger.slice(0, k) });
      const wrong = Object.entries(now).filter(([id, label]) => (
        (shown.has(id) && shown.get(id) !== label) || (owner.has(label) && owner.get(label) !== id)
      ));
      for (const [id, label] of Object.entries(now)) {
        shown.set(id, label);
        owner.set(label, id);
      }
      if (wrong.length) {
        moved += 1;
        const e = data.ledger[k - 1];
        if (moved < 4) console.error('seed', seed, 'marker', marker, 'entry', k - 1, e.type, wrong, before);
        break;
      }
      checked += 1;
      before = now;
    }
  }
  assert(!moved && checked > 3000, `numbers already shown stay (${moved} ledgers moved one, ${checked} steps)`);
}

// ---------- cost of corrections ----------
{
  const ledger = Array.from({ length: 1000 }, (_, i) => {
    const date = `2024-${String(1 + Math.floor(i / 90)).padStart(2, '0')}-01`;
    return [
      tx('g' + i, 'grant', date, {
        holderId: 'ada', poolId: 'plan', shares: 100, strike: 1, vestStart: '2023-01-01', months: 1, label: 'ES' + i,
      }),
      tx('x' + i, 'exercise', date, { grantId: 'g' + i, shares: 10 }),
      issue('i' + i, date, { holderId: 'bo', shares: 5 }),
      tx('t' + i, 'transfer', date, { certId: 'i' + i, toHolderId: 'ada', shares: 2 }),
      tx('s' + i, 'safe', date, { holderId: 'bo', amount: 5 }),
    ];
  }).flat();
  const plain = company({ classes, ledger });
  const fixes = Array.from({ length: 100 }, (_, i) => tx('c' + i, 'correction', '2025-01-01', {
    targetId: ledger[i * 47].id, action: 'replace', reason: 'x', entry: { ...ledger[i * 47], note: 'n' },
  }));
  const corrected = withEntries(plain, fixes);
  const fastest = (/** @type {any} */ data) => Math.min(...[1, 2, 3, 4, 5].map(() => {
    const start = performance.now();
    deriveState(data);
    return performance.now() - start;
  }));
  const [base, slow] = [fastest(plain), fastest(corrected)];
  // about 3x in practice. The generous limit only catches a replay per correction, which was over 30x.
  assert(slow < base * 8 + 200, `100 corrections: ${Math.round(slow)} ms against ${Math.round(base)} ms without`);
  assert(effectiveLedger(corrected).length === 5000, 'all of them applied');
}
