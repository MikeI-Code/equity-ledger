// @ts-check
// node src/corrections.test.js : voiding and replacing saved entries, merged stakeholders, and certificate
// numbers.
import { activeCorrections, effectiveLedger, entryHistory, isVoided, lastUndoable, mergedName } from './corrections.js';
import { deriveState, capTable, mergeStakeholders, sampleCompany, stakeholderRefs } from './model.js';
import { previewEntries } from './ledgerCheck.js';

let failed = 0;
const assert = (/** @type {unknown} */ c, /** @type {string} */ m) => {
  if (!c) {
    failed += 1;
    console.error('FAIL', m);
  } else console.log('ok', m);
};
const ASOF = '2026-06-01';
/** @typedef {import('./types.js').RawEntry} Entry */
/** @typedef {import('./types.js').RawData} Data */

const issue = (/** @type {string} */ id, /** @type {string} */ date, /** @type {string} */ holderId,
  /** @type {number} */ shares) => (
  { id, type: 'issue', date, holderId, classId: 'common', shares, price: 1 }
);
/** @type {() => any} */
const company = () => ({
  company: { name: 'Acme Test Inc.' },
  stakeholders: [{ id: 'ada', name: 'Ada Example' }, { id: 'bo', name: 'Bo Example' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000 }],
  pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
  ledger: [issue('a', '2024-01-01', 'ada', 100), issue('b', '2024-02-01', 'ada', 200), issue('c', '2024-03-01',
    'bo', 300)],
});
/** @type {(id: string, targetId: string, action: string, entry?: Entry) => Entry} */
const fix = (id, targetId, action, entry) => (
  { id, type: 'correction', date: ASOF, targetId, action, entry, reason: 'typo' }
);
/** @type {(data: any, ...entries: Entry[]) => any} */
const add = (data, ...entries) => ({ ...data, ledger: [...data.ledger, ...entries] });
const holding = (/** @type {any} */ data, /** @type {string} */ id) => (
  capTable(data, deriveState(data, ASOF)).rows.find((r) => r.holderId === id)?.shares || 0
);
const labels = (/** @type {any} */ data) => (
  deriveState(data, ASOF).certs.map((c) => `${c.id}=${c.label}`).sort().join()
);

const base = company();
assert(effectiveLedger(base) === base.ledger, 'a ledger with no corrections is read as it is');

const voided = add(base, fix('v', 'b', 'void'));
assert(holding(voided, 'ada') === 100, 'a voided entry no longer counts');
assert(voided.ledger.length === 4 && voided.ledger[1].shares === 200,
  'the original stays in the stored ledger');
assert(isVoided(voided, 'b') && !isVoided(voided, 'a'), 'the voided entry is marked');
assert(stakeholderRefs(add(base, fix('v', 'c', 'void')), 'bo') === 1,
  'history keeps a voided holder from being deleted');
assert(labels(voided) === 'a=CS-1,c=CS-3', 'voiding a certificate does not renumber the later ones');

const changed = add(base, fix('r', 'b',
  'replace', { ...base.ledger[1], shares: 250, id: 'other', type: 'pool' }));
assert(holding(changed, 'ada') === 350, 'a replacement gives the new numbers');
const replaced = effectiveLedger(changed)[1];
assert(replaced.id === 'b' && replaced.type === 'issue' && replaced.correctedBy === 'r',
  'id and kind cannot be replaced');
assert(entryHistory(changed, 'b').map((e) => e.id).join() === 'b,r',
  'history shows the original and the correction');

const twice = add(changed, fix('r2', 'b', 'replace', { ...base.ledger[1], shares: 275 }));
assert(holding(twice, 'ada') === 375, 'the latest correction of an entry wins');
assert(holding(add(twice, fix('u', 'r2', 'void')), 'ada') === 350,
  'voiding a correction brings back the one before');
assert(holding(add(voided, fix('u', 'v', 'void')), 'ada') === 300, 'voiding a void restores the entry');
assert(holding(add(voided, fix('u', 'v', 'void'), fix('uu', 'u', 'void')), 'ada') === 100,
  'and that can be undone too');
const redone = add(changed, fix('rr', 'r',
  'replace', { action: 'replace', entry: { ...base.ledger[1], shares: 222 } }));
assert(holding(redone, 'ada') === 322, 'a correction can itself be replaced');
assert(entryHistory(redone, 'b').map((e) => e.id).join() === 'b,r,rr',
  'history follows corrections of corrections');

const looped = add(base, fix('x', 'y', 'void'), fix('y', 'x', 'void'), fix('z', 'z', 'void'));
assert(activeCorrections(looped.ledger).size === 1,
  'only an earlier entry can be corrected, so there are no cycles');
assert(holding(looped, 'ada') === 300, 'a reference forwards does nothing');

assert(lastUndoable(base)?.id === 'c', 'undo takes the last entry');
assert(lastUndoable(add(base, fix('v', 'c', 'void')))?.id === 'b',
  'undoing again goes further back, not forward');
assert(lastUndoable(changed)?.id === 'r', 'undoing a correction comes before undoing what it corrected');

// dependent entries
const grant = {
  id: 'g', type: 'grant', date: '2024-04-01', label: 'ES-1', holderId: 'bo', poolId: 'plan', shares: 100, strike: 1,
  vestStart: '2023-01-01', months: 12,
};
const withPool = add(base, { id: 'p', type: 'pool', date: '2024-01-01', poolId: 'plan', shares: 1000 }, grant,
  { id: 'x', type: 'exercise', date: '2025-05-01', grantId: 'g', shares: 40 });
let conflicts = previewEntries(withPool, [fix('v', 'g', 'void')]);
assert(conflicts.some((p) => p.entryId === 'x'), 'voiding a grant lists the exercise that depends on it');
conflicts = previewEntries(withPool, [fix('r', 'g', 'replace', { ...grant, shares: 30 })]);
assert(conflicts.length === 1 && conflicts[0].code === 'exercise_over' && conflicts[0].entryId === 'x',
  'shrinking a grant below what was exercised is a conflict');
assert(!previewEntries(withPool, [fix('r', 'g', 'replace', { ...grant, shares: 40 })]).length,
  'enough left: no conflict');
assert(!previewEntries(withPool, [fix('v1', 'x', 'void'), fix('v2', 'g', 'void')]).length,
  'voiding the dependent entry in the same save clears the conflict');

// merged stakeholders: saved entries keep the old id, everything reads as the kept person
const merged = mergeStakeholders(base, 'ada', 'bo', { by: 'owner@example.test' });
assert(merged.ledger.slice(0, 3).every((/** @type {Entry} */ e, /** @type {number} */ i) => e === base.ledger[i]),
  'a merge does not rewrite saved entries');
assert(merged.ledger[3].type === 'holder_merge' && merged.ledger[3].by === 'owner@example.test',
  'the merge is recorded');
assert(holding(merged, 'ada') === 600 && holding(merged, 'bo') === 0, 'holdings read under the kept record');
assert(mergedName(merged, 'bo') === 'Bo Example' && stakeholderRefs(merged, 'bo') === 0,
  'the old name can still be shown');
assert(!previewEntries(base, []).length && base.stakeholders.length === 2, 'the input is left alone');

const sample = sampleCompany();
const last = /** @type {Entry} */ (lastUndoable(sample));
const undone = add(sample, fix('v', last.id, 'void'));
assert(deriveState(undone, ASOF).asOf === ASOF && effectiveLedger(undone).length === sample.ledger.length - 1,
  'the sample company derives with a voided entry');

process.exit(failed ? 1 : 0);
