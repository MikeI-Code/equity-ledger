// Import conflicts as structured items. An import review (a scanned document, a signed envelope, a formation record)
// proposes changes; one that disagrees with what the company already has carries a `conflict` message. This turns each
// into { id, field, ref, values by source, evidence } so the review can show the sources side by side, the document's own
// words as the evidence, and let the person choose which source wins. Pure and browser-safe.
//   conflictsFromProposal(proposal, ctx)   ctx = { current: { label, date }, incoming: { label, date }, fields }
//        values   [{ source, label, date, value, current }]  exactly one value is the current one (what the company has now)
//        evidence { excerpt, source, page?, field? } | null   the clause or snippet the incoming value was read from
//        An item can carry its own `values` and `evidence` (the formation import does); otherwise from/to and the field
//        snippets are used.
//   includeFor(conflict, chosen)           whether choosing that source applies the proposed change (anything but the current one)
//   unresolved(conflicts, resolved)        the conflicts nobody chose for; resolved is a Map of conflict id -> source
//   resolutionList(conflicts, resolved)    one entry per conflict for the decision record; the undecided keep the current value
//   diffTokens(a, b)                       the words of `a` that `b` does not have, for emphasis
// Nothing is applied here: docApply.applyChanges writes the 'resolved' decisions together with the change.

import { maskEinsInText } from './docSensitive.js';

const str = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const norm = (s) => str(s).toLowerCase().replace(/\s+/g, ' ').trim();
export const CURRENT = 'current', INCOMING = 'incoming';

function valuesOf(i, ctx) {
  const cur = ctx.current || {}, inc = ctx.incoming || {};
  const label = (s, d) => s || d;
  if (Array.isArray(i.values) && i.values.length >= 2) return i.values.map((v, n) => ({ source: v.source || (v.current ? CURRENT : 'source' + n), label: v.label || v.source || 'Source', date: v.date || '', value: str(v.value), current: !!v.current }));
  const hasPair = i.from !== undefined && i.to !== undefined;
  return [
    { source: CURRENT, label: label(cur.label, 'On record'), date: cur.date || '', value: hasPair ? str(i.from) : '', current: true },
    { source: INCOMING, label: label(inc.label, 'Document'), date: inc.date || '', value: hasPair ? str(i.to) : str(i.detail), current: false },
  ];
}
function evidenceOf(i, ctx) {
  if (i.evidence?.excerpt) return { excerpt: str(i.evidence.excerpt), source: i.evidence.source || ctx.incoming?.label || '', page: i.evidence.page ?? null, field: i.evidence.field || '' };
  const fields = ctx.fields || {}, to = norm(i.to), hay = norm(`${i.to ?? ''} ${i.detail || ''} ${i.label || ''}`);
  let hit = null;
  for (const [name, f] of Object.entries(fields)) {
    if (!f || !f.snippet || f.value == null || f.value === '') continue;
    const v = norm(f.value);
    if (to && v === to) { hit = [name, f]; break; }
    if (!hit && v.length > 1 && hay.includes(v)) hit = [name, f];
  }
  return hit ? { excerpt: hit[1].snippet, source: ctx.incoming?.label || '', page: hit[1].page ?? null, field: hit[0] } : null;
}
const refOf = (i) => { const [kind, ...rest] = String(i.id).split(':'); return { kind, key: rest.join(':'), path: i.op?.path || '' }; };

export function conflictsFromProposal(proposal, ctx = {}) {
  const out = [];
  for (const i of proposal?.items || []) {
    if (!i.conflict || i.same || i.blocked || i.checkOnly || !i.op) continue; // an informational check has nothing to choose
    out.push({ id: i.id, itemId: i.id, field: i.field || i.label, ref: i.ref || refOf(i), message: String(i.conflict), values: valuesOf(i, ctx), evidence: evidenceOf(i, ctx), ledger: !!i.ledger });
  }
  return out;
}
export const isResolvable = (i) => !!(i.conflict && !i.same && !i.blocked && !i.checkOnly && i.op);

export const currentSource = (c) => (c.values.find((v) => v.current) || c.values[0]).source;
export const includeFor = (c, chosen) => { const v = c.values.find((x) => x.source === chosen); return !!v && !v.current; };
export const unresolved = (conflicts, resolved) => conflicts.filter((c) => !(resolved && resolved.has(c.id)));
export function resolutionList(conflicts, resolved) {
  return conflicts.map((c) => { const explicit = !!(resolved && resolved.has(c.id)); const chosen = explicit && c.values.some((v) => v.source === resolved.get(c.id)) ? resolved.get(c.id) : currentSource(c); return { conflict: c, chosen, explicit }; });
}
// The stored form: what the decision record keeps, enough to show the same side-by-side view later.
// Tax IDs are masked here, so a decision (which is exported and put in packages) never carries a whole EIN.
export function resolutionRecord({ conflict: c, chosen, explicit }) {
  const v = c.values.find((x) => x.source === chosen);
  return { conflictId: c.id, field: c.field, chosen, chosenLabel: v?.label || chosen, kept: !!v?.current, explicit: !!explicit,
    values: c.values.map((x) => ({ ...x, value: maskEinsInText(x.value) })), evidence: c.evidence ? { ...c.evidence, excerpt: maskEinsInText(c.evidence.excerpt) } : null };
}

export function diffTokens(a, b) {
  const tok = (s) => str(s).split(/(\s+|[,;:()/])/).filter((t) => t !== '');
  const other = new Set(tok(b).map((t) => t.toLowerCase()));
  return tok(a).map((t) => ({ t, diff: /\S/.test(t) && !/^[,;:()/]$/.test(t) && !other.has(t.toLowerCase()) }));
}
