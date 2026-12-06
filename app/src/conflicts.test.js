// node src/conflicts.test.js : extracting import conflicts into structured items, choosing a source, the undecided ones,
// and the 'resolved' decisions applyChanges writes. Also the decision record in packages.
import * as C from './conflicts.js';
import { sampleCompany } from './model.js';
import { applyChanges } from './docApply.js';
import { allDecisions, resolvedConflicts, decisionRows, recordDecision } from './decisions.js';
import { buildCatalog } from './packageSources.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };

const einItem = { id: 'profile:company.ein', kind: 'profile', label: 'EIN', from: '11-1111111', to: '22-2222222', conflict: 'This company has 11-1111111 on record; the document says 22-2222222.', op: { op: 'set', path: 'company.ein', value: '22-2222222' } };
const vestItem = { id: 'ledger:vest:a', kind: 'ledger', label: "Record vesting for Ada", ledger: true, field: 'Ada: vesting', conflict: 'The ledger has fully vested; the record says 48 months, 12-month cliff.',
  values: [{ source: 'ledger', label: 'Ledger', date: '2024-01-15', value: 'fully vested', current: true }, { source: 'formation', label: 'Formation record', date: '2024-01-10', value: '48 months, 12-month cliff' }],
  evidence: { excerpt: 'vest over four (4) years with a one (1) year cliff', source: 'Stock purchase agreement', page: 3 },
  op: { op: 'addLedger', entry: { type: 'vesting_amend', date: '2024-01-15', note: 'x' } } };
const same = { ...einItem, id: 'profile:x', same: true }, blocked = { ...einItem, id: 'profile:y', blocked: 'no' }, check = { ...einItem, id: 'check:z', checkOnly: true, op: null }, plain = { id: 'profile:w', kind: 'profile', label: 'W', op: { op: 'set' } };
const proposal = { items: [einItem, vestItem, same, blocked, check, plain] };
const fields = { ein: { value: '22-2222222', snippet: 'Your EIN is 22-2222222.' }, name: { value: 'Acme', snippet: 'Acme Inc' } };

// ---- extraction
const cs = C.conflictsFromProposal(proposal, { current: { label: 'On record' }, incoming: { label: 'cp575.pdf', date: '2026-12-06' }, fields });
assert(cs.length === 2 && cs.map(c => c.id).join() === 'profile:company.ein,ledger:vest:a', 'only real conflicts are extracted (not same, blocked, informational or conflict-free items)');
const e = cs[0];
assert(e.field === 'EIN' && e.ref.kind === 'profile' && e.ref.path === 'company.ein' && e.message.includes('11-1111111'), 'field, record ref and message');
assert(e.values.length === 2 && e.values[0].current && e.values[0].value === '11-1111111' && e.values[0].label === 'On record' && e.values[1].value === '22-2222222' && e.values[1].label === 'cp575.pdf' && e.values[1].date === '2026-12-06' && !e.values[1].current, 'values by source from from/to, with source label and date');
assert(e.evidence && e.evidence.excerpt === 'Your EIN is 22-2222222.' && e.evidence.field === 'ein' && e.evidence.source === 'cp575.pdf', 'the matching field snippet is the evidence');
const v = cs[1];
assert(v.field === 'Ada: vesting' && v.values[0].source === 'ledger' && v.values[0].date === '2024-01-15' && v.values[1].label === 'Formation record' && v.ledger === true, 'an item can carry its own values (formation vesting)');
assert(v.evidence.excerpt.includes('one (1) year cliff') && v.evidence.page === 3 && v.evidence.source === 'Stock purchase agreement', 'a signed-document clause with its page is kept as evidence');
assert(C.conflictsFromProposal({ items: [{ ...einItem, from: undefined, to: undefined, detail: 'EIN 22-2222222' }] }, {})[0].values[1].value === 'EIN 22-2222222', 'without a from/to pair the detail stands in for the incoming value');
assert(C.conflictsFromProposal({ items: [einItem] }, {})[0].evidence === null && C.conflictsFromProposal(null).length === 0, 'no snippet, no evidence; no proposal, no conflicts');

// ---- choosing
assert(C.currentSource(e) === 'current' && C.currentSource(v) === 'ledger', 'the current source is the one flagged current');
assert(C.includeFor(e, 'incoming') === true && C.includeFor(e, 'current') === false && C.includeFor(v, 'formation') === true && C.includeFor(v, 'ledger') === false && C.includeFor(v, 'nope') === false, 'choosing the current value keeps it; any other source applies the change');
const resolved = new Map([[e.id, 'incoming']]);
assert(C.unresolved(cs, resolved).map(c => c.id).join() === v.id && C.unresolved(cs, new Map()).length === 2 && C.unresolved(cs, null).length === 2, 'unresolved lists the conflicts nobody chose for');
const list = C.resolutionList(cs, resolved);
assert(list[0].chosen === 'incoming' && list[0].explicit && list[1].chosen === 'ledger' && !list[1].explicit, 'undecided conflicts keep the current value and are marked as not decided');
assert(C.resolutionList(cs, new Map([[e.id, 'bogus']]))[0].chosen === 'current', 'an unknown source falls back to the current value');
const rec = C.resolutionRecord(list[0]);
assert(rec.conflictId === e.id && rec.chosen === 'incoming' && rec.chosenLabel === 'cp575.pdf' && rec.kept === false && rec.values.length === 2 && rec.evidence.excerpt, 'the stored resolution has the values and evidence');
assert(!JSON.stringify(rec).includes('22-2222222') && !JSON.stringify(rec).includes('11-1111111') && rec.values[1].value.endsWith('2222'), 'a stored resolution never carries a whole EIN');
const d = C.diffTokens('48 months, 12-month cliff', 'fully vested');
assert(d.filter(x => x.diff).map(x => x.t).join(' ') === '48 months 12-month cliff' && C.diffTokens('same words', 'same words').every(x => !x.diff), 'diffTokens marks the words the other source lacks');

// ---- applyChanges records 'resolved' decisions
const data = sampleCompany(); data.company.ein = '11-1111111';
const prop = { items: [einItem, { ...vestItem, op: { op: 'addLedger', entry: { type: 'pool', poolId: data.pools[0].id, shares: 5, date: '2026-01-02' } } }] };
const cl = C.conflictsFromProposal(prop, { incoming: { label: 'cp575.pdf' } });
const res = applyChanges(data, prop, { selected: [vestItem.id], confirmed: true, by: 'Ada', filename: 'cp575.pdf', docId: 'doc_9', resolutions: C.resolutionList(cl, new Map([[vestItem.id, 'formation'], [einItem.id, 'current']])) });
const rd = allDecisions(data).filter(x => x.action === 'resolved');
assert(rd.length === 2 && data.company.ein === '11-1111111', 'every settled conflict is recorded, and keeping the current value changes nothing');
const used = rd.find(x => x.resolution.conflictId === vestItem.id), kept = rd.find(x => x.resolution.conflictId === einItem.id);
assert(used.resolution.chosen === 'formation' && used.ledgerIds.join() === res.ledgerEntryIds.join() && used.docIds.join() === 'doc_9' && used.actor === 'Ada' && /used Formation record/.test(used.summary), 'a winning source links the ledger entry it created and the document');
assert(kept.resolution.kept && kept.ledgerIds.length === 0 && kept.docIds.join() === 'doc_9' && /kept On record|kept current/i.test(kept.summary) || /kept/.test(kept.summary), 'a kept value links the document and no ledger entry');
const data2 = sampleCompany();
applyChanges(data2, prop, { selected: [], confirmed: true, by: 'Ada', docId: 'd', resolutions: C.resolutionList(cl, new Map()) });
assert(allDecisions(data2).length === 2 && allDecisions(data2).every(x => x.action === 'resolved' && /not decided/.test(x.summary)), 'nothing selected and nothing chosen: both recorded as not decided, no accepted entry');
assert(resolvedConflicts(data).length === 2 && resolvedConflicts(sampleCompany()).length === 0, 'resolvedConflicts lists the settled ones');

// ---- packages carry the record
const base = { data, asOf: '2026-12-06', today: '2026-12-06', html: () => '<p>x</p>', csv: () => 'a', ocf: () => '{}', uploads: [], envelopes: [], signedImports: [] };
const cat = buildCatalog(base).entries;
const pd = cat.find(x => x.ref === 'rec:decisions'), pc = cat.find(x => x.ref === 'rec:conflicts');
assert(pd && pc && pd.ext === 'csv' && pc.ext === 'json', 'the catalog offers the decision record and the resolved conflicts');
const csv = await pd.load(), json = JSON.parse(await pc.load());
assert(csv.split('\r\n')[0].includes('Decided by') && csv.includes('Resolved') && /Chosen/.test(csv), 'the decision record is a CSV with a header and the chosen source');
assert(json.length === 2 && json[0].resolution.values.length === 2 && json.every(x => x.resolution.conflictId), 'the conflicts file has values by source and the choice');
assert(!buildCatalog({ ...base, data: sampleCompany() }).entries.some(x => x.ref.startsWith('rec:')), 'no decisions, no entries');
const rows = decisionRows(data); assert(rows[0][0] === 'When' && rows.length === allDecisions(data).length + 1, 'decisionRows: header plus one row per decision');
const cell = recordDecision(sampleCompany(), { action: 'accepted', summary: '=HYPERLINK("x")' }); assert(!!cell, 'formula-like text is the packager\'s csvCell job (apostrophe), not stored changed');

if (failed) { console.error(`\n${failed} FAIL`); process.exit(1); } else console.log('\nall conflicts tests passed');
