// Decision record: an append-only log of who accepted or rejected what, kept in data.decisions. Every import (OCF,
// formation, signed documents, a scanned document) and every issued draft set writes one entry, so a reviewer can
// answer "who decided this, and when" without reading the ledger. Pure and browser-safe; nothing here saves.
//   recordDecision(data, o)          appends one entry (creates data.decisions when an older file has none) and returns it
//   decisionsFor(data, { ledgerId, docId })  entries that name one ledger entry or document, newest first
//   filterDecisions(list, filter)    by source, action and an inclusive date range (YYYY-MM-DD)
//   resolvedConflicts(data)          the 'resolved' entries with their side-by-side values (for packages)
//   decisionRows(data)               the whole record as rows for a spreadsheet
//   actorOf(user)                    the name to record for the signed-in person ('local' without one)
// Backward compatible: files saved before this existed have no array, and every helper treats that as empty.
import { uid } from './model.js';

export const DECISION_KINDS = ['human', 'rule', 'system'];
export const DECISION_ACTIONS = ['accepted', 'rejected', 'issued', 'resolved'];
export const DECISION_SOURCES = ['ocf', 'formation', 'signed', 'scan', 'draft-set', 'manual'];
export const SOURCE_LABEL = { ocf: 'OCF import', formation: 'Formation import', signed: 'Signed documents', scan: 'Scanned document', 'draft-set': 'Draft set', manual: 'Manual' };
export const ACTION_LABEL = { accepted: 'Accepted', rejected: 'Rejected', issued: 'Issued', resolved: 'Resolved' };

export const actorOf = (user) => String(user?.name || user?.email || '').trim() || 'local';
const ids = (list) => [...new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x))];

export function recordDecision(data, { actor, kind = 'human', action, source = 'manual', summary = '', ledgerIds = [], docIds = [], at, resolution = null } = {}) {
  if (!data) return null;
  if (!action) throw new Error('A decision needs an action.');
  const entry = {
    id: uid('dec'), at: at || new Date().toISOString(), actor: String(actor || '').trim() || 'local',
    kind: DECISION_KINDS.includes(kind) ? kind : 'system', action: String(action), source: DECISION_SOURCES.includes(source) ? source : 'manual',
    summary: String(summary || ''), ledgerIds: ids(ledgerIds), docIds: ids(docIds),
  };
  if (resolution && typeof resolution === 'object') entry.resolution = JSON.parse(JSON.stringify(resolution)); // an import conflict that was settled (conflicts.js)
  if (!Array.isArray(data.decisions)) data.decisions = [];
  data.decisions.push(entry);
  return entry;
}

const byNewest = (a, b) => String(b.at).localeCompare(String(a.at));
export const allDecisions = (data) => (Array.isArray(data?.decisions) ? [...data.decisions].sort(byNewest) : []);

export function decisionsFor(data, { ledgerId = '', docId = '' } = {}) {
  return allDecisions(data).filter((d) => (ledgerId && (d.ledgerIds || []).includes(ledgerId)) || (docId && (d.docIds || []).includes(docId)));
}

// The day a decision was made, in the viewer's time zone, so a date filter matches what the table shows.
export function decisionDay(d) {
  const t = new Date(d.at); if (isNaN(t)) return String(d.at || '').slice(0, 10);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
export function filterDecisions(list, { source = '', action = '', from = '', to = '' } = {}) {
  return list.filter((d) => (!source || d.source === source) && (!action || d.action === action) && (!from || decisionDay(d) >= from) && (!to || decisionDay(d) <= to));
}

export const resolvedConflicts = (data) => allDecisions(data).filter((d) => d.action === 'resolved' && d.resolution);
// Oldest first, one row per decision, the way a reviewer reads a log.
export function decisionRows(data) {
  const head = ['When', 'Decided by', 'Kind', 'Action', 'Source', 'Summary', 'Chosen', 'Ledger entries', 'Documents'];
  const rows = [...allDecisions(data)].reverse().map((d) => [d.at, d.actor, d.kind, ACTION_LABEL[d.action] || d.action, SOURCE_LABEL[d.source] || d.source, d.summary, d.resolution ? `${d.resolution.field}: ${d.resolution.chosenLabel}` : '', (d.ledgerIds || []).join(' '), (d.docIds || []).join(' ')]);
  return [head, ...rows];
}
