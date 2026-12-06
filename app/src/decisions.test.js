// node src/decisions.test.js : the decision record helpers (append, backward compatibility, lookup, filters) and the
// places that write to it (OCF merge, applied document changes, signed and formation sources).
import { recordDecision, decisionsFor, allDecisions, filterDecisions, decisionDay, actorOf, DECISION_SOURCES } from './decisions.js';
import { sampleCompany, normalizeData } from './model.js';
import { applyDraftToData } from './pendingImport.js';
import { applyChanges } from './docApply.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };

// ---- append and shape ----
const d = sampleCompany();
assert(allDecisions(d).length === 0, 'a file saved before decisions existed reads as empty');
const e = recordDecision(d, { actor: 'Ada', action: 'accepted', source: 'ocf', summary: 'Imported cap.json', ledgerIds: ['tx_1', 'tx_1', 'tx_2'], docIds: ['doc_1'] });
assert(Array.isArray(d.decisions) && d.decisions.length === 1 && d.decisions[0] === e, 'recordDecision creates the array and appends');
assert(/^dec_/.test(e.id) && !isNaN(new Date(e.at)) && e.kind === 'human' && e.actor === 'Ada' && e.action === 'accepted' && e.source === 'ocf', 'entry has id, ISO time, kind, actor, action and source');
assert(JSON.stringify(e.ledgerIds) === '["tx_1","tx_2"]' && JSON.stringify(e.docIds) === '["doc_1"]', 'linked ids are de-duplicated');
const blank = recordDecision(d, { action: 'rejected', kind: 'robot', source: 'nope' });
assert(blank.actor === 'local' && blank.kind === 'system' && blank.source === 'manual' && blank.summary === '' && blank.ledgerIds.length === 0, 'missing actor is local; unknown kind and source fall back');
let threw = false; try { recordDecision(d, {}); } catch { threw = true; }
assert(threw, 'a decision without an action is refused');
assert(recordDecision(null, { action: 'accepted' }) === null, 'no data, no entry');
assert(actorOf({ name: 'Ada L', email: 'a@x.test' }) === 'Ada L' && actorOf({ email: 'a@x.test' }) === 'a@x.test' && actorOf(null) === 'local', 'actorOf prefers the name, then the email, then local');
assert(DECISION_SOURCES.includes('draft-set') && DECISION_SOURCES.includes('scan'), 'the documented sources exist');
assert(Array.isArray(normalizeData(sampleCompany()).decisions), 'normalizeData gives older files an empty decisions array');

// ---- lookup ----
const d2 = sampleCompany();
recordDecision(d2, { actor: 'A', action: 'accepted', source: 'scan', ledgerIds: ['tx_a'], docIds: ['doc_a'], at: '2026-03-01T10:00:00.000Z' });
recordDecision(d2, { actor: 'B', action: 'issued', source: 'draft-set', ledgerIds: ['tx_a', 'tx_b'], at: '2026-04-01T10:00:00.000Z' });
recordDecision(d2, { actor: 'C', action: 'rejected', source: 'signed', at: '2026-05-01T10:00:00.000Z' });
assert(allDecisions(d2).map(x => x.actor).join('') === 'CBA', 'newest first');
assert(decisionsFor(d2, { ledgerId: 'tx_a' }).map(x => x.actor).join('') === 'BA' && decisionsFor(d2, { ledgerId: 'tx_b' }).length === 1, 'decisionsFor finds entries by ledger id');
assert(decisionsFor(d2, { docId: 'doc_a' }).length === 1 && decisionsFor(d2, { docId: 'nope' }).length === 0 && decisionsFor(d2, {}).length === 0, 'decisionsFor finds by document id and never matches on nothing');
assert(decisionsFor({}, { ledgerId: 'x' }).length === 0, 'decisionsFor on data without decisions');

// ---- filters ----
const all = allDecisions(d2);
assert(filterDecisions(all, { source: 'scan' }).length === 1 && filterDecisions(all, { action: 'rejected' })[0].actor === 'C', 'filter by source and by action');
assert(filterDecisions(all, { source: 'scan', action: 'rejected' }).length === 0, 'filters combine with AND');
const mid = decisionDay(all[1]);
assert(filterDecisions(all, { from: mid }).length === 2 && filterDecisions(all, { to: mid }).length === 2 && filterDecisions(all, { from: mid, to: mid }).length === 1, 'the date range is inclusive at both ends');
assert(filterDecisions(all, {}).length === 3 && filterDecisions(all).length === 3, 'no filter keeps everything');

// ---- the writers ----
const d3 = sampleCompany();
const draft = { stakeholders: [], classes: [], plans: [], fmvs: [], entries: [{ id: 'tx_imp1', type: 'pool', poolId: d3.pools[0].id, shares: 10, date: '2026-01-02' }] };
applyDraftToData(d3, draft, { files: ['cap.json'], report: { mapped: 1, skipped: [], reconciliation: { mismatches: 0 } } }, { by: 'ada@x.test', format: 'ocf' });
const imp = d3.decisions.at(-1);
assert(imp && imp.source === 'ocf' && imp.action === 'accepted' && imp.actor === 'ada@x.test' && imp.ledgerIds.includes('tx_imp1') && /cap\.json/.test(imp.summary), 'an accepted OCF import writes a decision linking its ledger entries');

const d4 = sampleCompany();
const prop = { items: [
  { id: 'profile:company.ein', kind: 'profile', label: 'EIN', detail: '12-3456789', op: { path: 'company.ein', value: '12-3456789' } },
  { id: 'ledger:1', kind: 'ledger', label: 'Pool top-up', detail: '10 shares', ledger: true, op: { entry: { type: 'pool', poolId: d4.pools[0].id, shares: 10, date: '2026-01-02' } } },
] };
const sel = prop.items.map(i => i.id);
const res = applyChanges(d4, prop, { selected: sel, confirmed: true, by: 'ada@x.test', filename: 'cp575.pdf', docId: 'doc_77' });
const sc = d4.decisions.at(-1);
assert(sc && sc.source === 'scan' && sc.action === 'accepted' && sc.docIds.includes('doc_77') && sc.ledgerIds.join() === res.ledgerEntryIds.join() && sc.ledgerIds.length === 1, 'applied document changes write a scan decision linking the document and its ledger entries');
applyChanges(d4, prop, { selected: ['profile:company.ein'], confirmed: true, by: 'ada@x.test', filename: 'x', docId: 'doc_78', source: 'signed' });
assert(d4.decisions.at(-1).source === 'signed', 'the caller can name the source (signed documents, formation)');
applyChanges(d4, prop, { selected: [], confirmed: true, by: 'ada@x.test' });
assert(d4.decisions.length === 2, 'applying nothing writes no decision');
const before = d4.decisions?.length || 0;
try { applyChanges(d4, prop, { selected: sel, confirmed: false }); } catch { /* not confirmed */ }
assert((d4.decisions?.length || 0) === before, 'a refused apply writes nothing');

if (failed) { console.error(`\n${failed} FAIL`); process.exit(1); } else console.log('\nall decisions tests passed');
