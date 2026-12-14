// Reading a document with an AI model, the parts that do not call it. Pure and browser-safe; the server
// (api/_lib/aiExtract.js) uses these around the model call, and the tests run them without a model.
//
//   prepareText(text)                    the text sent to the model: OCR-normalized, whitespace collapsed, and every
//                                        EIN- or Social-Security-shaped number replaced, so they never leave the server
//   allowedFields(type)                  the field names the model may fill for a document type ('profile' = the
//                                        company profile forms; 'unknown' = every field of every type)
//   outputSchema(type)                   the JSON schema the model's answer must follow
//   checkAiAnswer(sentText, type, raw)   -> { type, fields, dropped }. Keeps a value only when its quote is text that
//                                        is really in the document and the value can be read from that quote. Nothing
//                                        the model says is used otherwise.
//   mergeFields(own, ai)                 the pattern reader's fields win; AI fields only fill gaps
//
// An AI field looks like a pattern field ({ value, snippet, confidence }) plus source: 'ai'. Its confidence is under
// LOW_CONFIDENCE, so the review table highlights it for checking.
import { EXPECTED_FIELDS, TYPE_IDS, STATES, fieldKind, fieldLabel, parseDate, datesIn, LOW_CONFIDENCE } from './docTypes.js';
import { normalizeOcrText } from './ocrText.js';

export const AI_CONFIDENCE = Math.min(0.65, LOW_CONFIDENCE - 0.05);
export const MAX_AI_TEXT = 150000; // characters; longer documents are refused, never cut short
// the company profile forms: Details and Registered agent
export const PROFILE_FIELDS = ['name', 'entityType', 'state', 'fileNumber', 'incorporatedOn', 'principalAddress', 'phone', 'agentName', 'agentAddress'];
// never asked of the model, never accepted from it
const NEVER = new Set(['ein', 'responsibleParty']);

const EIN_LIKE = /(?<![0-9A-Za-z])[0-9OolI]{2}\s?[-–—]\s?[0-9OolI]{7}(?![0-9])/g;
const SSN_LIKE = /(?<![0-9])\d{3}\s?[-–—]\s?\d{2}\s?[-–—]\s?\d{4}(?![0-9])/g;
const digitsIn = (s) => (s.match(/\d/g) || []).length;
export function prepareText(text) {
  return normalizeOcrText(String(text || ''))
    .replace(SSN_LIKE, '[number withheld]')
    .replace(EIN_LIKE, (m) => (digitsIn(m) >= 5 ? '[number withheld]' : m))
    .replace(/\s+/g, ' ').trim();
}

export function allowedFields(type) {
  const list = type === 'profile' ? PROFILE_FIELDS
    : type === 'unknown' || !EXPECTED_FIELDS[type] ? [...new Set(Object.values(EXPECTED_FIELDS).flat())]
      : EXPECTED_FIELDS[type];
  return list.filter((n) => !NEVER.has(n));
}
// the type list the model may answer with: only asked for when the pattern reader did not recognise the document
const typeChoices = () => TYPE_IDS;

export function outputSchema(type) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'fields'],
    properties: {
      type: { type: 'string', enum: type === 'unknown' ? typeChoices() : [type] },
      fields: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'value', 'quote'],
          properties: { name: { type: 'string', enum: allowedFields(type) }, value: { type: 'string' }, quote: { type: 'string' } },
        },
      },
    },
  };
}

// what each field means, for the prompt
export const fieldGuide = (type) => allowedFields(type).map((n) => `- ${n}: ${(type === 'profile' && PROFILE_HINTS[n]) || fieldLabel(n)}${KIND_HINT[fieldKind(n)] || ''}`).join('\n');
// what the profile fields mean, more exactly than their labels
const PROFILE_HINTS = {
  name: 'The company\'s exact legal name',
  entityType: 'The kind of entity (corporation, S corporation, LLC, public benefit corporation)',
  state: 'The state the company is incorporated or formed in. Leave it out if the document only shows a state the company does business in.',
  fileNumber: 'The file, entity or registration number the state of incorporation gave the company',
  incorporatedOn: 'The date the company was incorporated or formed',
  principalAddress: 'The company\'s principal office or business address (not the agent\'s)',
  phone: 'The company\'s phone number',
  agentName: 'The registered agent (also called resident agent, statutory agent or agent for service of process)',
  agentAddress: 'The registered agent\'s address (the registered office)',
};
const KIND_HINT = { date: ' (YYYY-MM-DD)', number: ' (digits only, no commas or currency signs)', bool: ' ("true" or "false")' };

// ---------------------------------------------------------------------------------------------- checking the answer
// lower case, straight quotes, single spaces: the same length as the input, so an index maps back to the original
const fold = (s) => String(s).toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
const squash = (s) => fold(s).replace(/\s+/g, ' ').trim();
const STATE_BY_NAME = Object.fromEntries(Object.entries(STATES).map(([ab, n]) => [n.toLowerCase(), ab]));

// -> the value as the review table holds it, or undefined when the quote does not support it
function readValue(name, value, quote) {
  const kind = fieldKind(name), v = String(value ?? '').trim(), q = squash(quote);
  if (!v) return undefined;
  if (/•|\[number withheld\]/.test(v)) return undefined;
  if (kind === 'date') { const d = parseDate(v); return d && datesIn(quote).includes(d) ? d : undefined; }
  if (kind === 'number') {
    const n = Number(v.replace(/[$,\s]/g, '')); if (!Number.isFinite(n)) return undefined;
    const qn = q.replace(/[$,\s]/g, '');
    return qn.includes(String(n)) || qn.includes(v.replace(/[$,\s]/g, '')) ? n : undefined;
  }
  if (kind === 'bool') return v === 'true' ? true : v === 'false' ? false : undefined;
  if (name === 'state') {
    const full = Object.values(STATES).find((s) => s.toLowerCase() === v.toLowerCase()) || STATES[v.toUpperCase()];
    if (!full) return undefined;
    return q.includes(full.toLowerCase()) || new RegExp(`\\b${STATE_BY_NAME[full.toLowerCase()].toLowerCase()}\\b`).test(q) ? full : undefined;
  }
  return q.includes(squash(v)) ? v.replace(/\s+/g, ' ') : undefined;
}

// sentText is exactly what was sent (prepareText's output). raw is the parsed model answer.
export function checkAiAnswer(sentText, type, raw) {
  const t = String(sentText || ''), ft = fold(t);
  const dropped = [];
  let outType = type;
  if (type === 'unknown') outType = TYPE_IDS.includes(raw?.type) ? raw.type : 'unknown';
  const allowed = new Set(type === 'unknown' ? (outType === 'unknown' ? [] : allowedFields(outType)) : allowedFields(type));
  const fields = {};
  for (const f of Array.isArray(raw?.fields) ? raw.fields : []) {
    const name = String(f?.name || '');
    if (!allowed.has(name) || NEVER.has(name) || fields[name]) { if (name) dropped.push(name); continue; }
    const quote = squash(f?.quote || '');
    const at = quote.length >= 2 ? ft.indexOf(quote) : -1;
    if (at < 0) { dropped.push(name); continue; }
    const snippet = t.slice(at, at + quote.length);
    const value = readValue(name, f.value, snippet);
    if (value === undefined) { dropped.push(name); continue; }
    fields[name] = { value, snippet: snippet.length > 260 ? snippet.slice(0, 260) : snippet, confidence: AI_CONFIDENCE, source: 'ai' };
  }
  return { type: outType, fields, dropped };
}

export function mergeFields(own, ai) {
  const out = { ...(own || {}) };
  for (const [n, f] of Object.entries(ai || {})) if (!out[n] || out[n].value === undefined || out[n].value === '') out[n] = f;
  return out;
}
