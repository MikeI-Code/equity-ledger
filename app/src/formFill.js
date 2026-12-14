// "Fill from a document" on the company profile forms, the part that decides what goes where. Pure; fillFromDoc.js
// is the drawer around it.
//
//   fillRows(kind, docType, fields, { current, companyState })  -> rows, one per form input the document has a value for
//     kind: 'agent' for the Registered agent form, 'company' for every form about the company itself (Details, Settings)
//     fields: { name: { value, snippet, confidence, source? } } from analyzeDocument, merged with AI fields
//     current: { inputName: value now in the form }
//   A row is { input, label, value, display, snippet, source, on, same, note }. `on` is the default tick: a value goes in
//   by default only where the form field is empty. A value that differs from what the form holds starts unticked, so
//   nothing typed by a person is replaced without a choice.
import { maskEin } from './docSensitive.js';

// form input -> the document fields that can fill it, best first
const COMPANY = [
  ['name', 'Legal name', ['name', 'legalName', 'company', 'taxpayerName']],
  ['entityType', 'Entity type', ['entityType']],
  ['state', 'State of incorporation', ['state']],
  ['fileNumber', 'State file number', ['fileNumber']],
  ['incorporated', 'Incorporated', ['incorporatedOn', 'filingDate']],
  ['ein', 'Federal tax ID (EIN)', ['ein']],
  ['phone', 'Company phone', ['phone']],
  ['address', 'Company address', ['principalAddress']],
];
const AGENT = [
  ['name', 'Agent name', ['agentName']],
  ['address', 'Agent address', ['agentAddress']],
];
// documents whose `state` is the state of incorporation (an agent change or annual report can be from another state)
const HOME_STATE_TYPES = new Set(['charter', 'charter_amendment', 'good_standing']);
// a charter's filing date is the incorporation date; an amendment's is not
const INCORPORATION_DATE_TYPES = new Set(['charter']);

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function entityTypeOption(v) {
  const s = String(v || '');
  if (/limited liability|\bL\.?L\.?C\b/i.test(s)) return 'LLC';
  if (/\bS[ -]?corp/i.test(s)) return 'S corporation';
  if (/public benefit/i.test(s)) return 'Public benefit corporation';
  if (/corporation|\bcorp\b|\bC[ -]?corp/i.test(s)) return 'C corporation';
  return '';
}

export function fillRows(kind, docType, fields, { current = {}, companyState = '' } = {}) {
  const f = fields || {};
  const docState = f.state?.value || '';
  const otherState = !!docState && !!companyState && norm(docState) !== norm(companyState);
  const rows = [];
  for (const [input, label, sources] of kind === 'agent' ? AGENT : COMPANY) {
    if (!(input in current)) continue; // this form has no such input
    let src = null, from = '';
    for (const n of sources) {
      const x = f[n]; if (!x || x.value === undefined || x.value === null || x.value === '') continue;
      if (n === 'state' && !(x.source === 'ai' || HOME_STATE_TYPES.has(docType))) continue;
      if (n === 'filingDate' && !INCORPORATION_DATE_TYPES.has(docType)) continue;
      if (n === 'fileNumber' && docType === 'annual_report' && otherState && x.source !== 'ai') continue;
      src = x; from = n; break;
    }
    if (!src) continue;
    let value = String(src.value).trim();
    if (input === 'entityType') { value = entityTypeOption(value); if (!value) continue; }
    if (input === 'ein' && !/^\d{2}-\d{7}$/.test(value)) continue;
    const cur = String(current[input] ?? '').trim();
    const same = !!cur && norm(cur) === norm(value);
    let note = same ? 'Already in the form' : cur ? `Replaces ${input === 'ein' ? maskEin(cur) : cur}` : '';
    let on = !same && !cur;
    if (kind === 'agent' && docType === 'annual_report' && otherState) {
      on = false;
      note = `This report was filed in ${docState}. Its agent is the ${docState} agent, not the registered agent in ${companyState}.`;
    }
    rows.push({ input, label, from, value, display: input === 'ein' ? maskEin(value) : value, snippet: src.snippet || '', source: src.source === 'ai' ? 'ai' : 'pattern', on, same, note });
  }
  return rows;
}
